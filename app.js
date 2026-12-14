/* The screen. It asks the local server for stored data and draws it.
   It never calculates or changes a number: formatting only.

   To add a function later: write a draw function and register it in
   RENDERERS at the bottom, under the same code used in app/functions/. */

const $ = (id) => document.getElementById(id);
const cmd = $("cmd"), view = $("view"), drawer = $("drawer"), context = $("context");

const state = {
  meta: { companies: [], functions: [] },
  ticker: null, fn: null,
  fa: { stmt: "IS", view: "A", basis: null, vintage: "LATEST", show: "VAL" },
  canvas: { view: "Q" },   // CANVAS: Q recent quarters, A fiscal years
  splc: "MAP",             // SPLC opens as the picture when one is stored; LIST shows every fact
  nav: [],                 // rows of focusable elements, for arrow keys
  cursor: { r: 0, c: 0 },
  history: [], historyAt: -1,
};

/* ---------- small helpers ------------------------------------------------ */

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "onclick") node.addEventListener("click", v);
    else node.setAttribute(k, v);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function link(url, text) {
  return el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function day(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/* Numbers are shown the way statements print them: thousands separators,
   negatives in parentheses. `scale` only moves the decimal point (USD shown
   in thousands); the exact filed value is always in the source panel. */
function fmt(value, unit, scale) {
  if (value === null || value === undefined) return "";
  let v = value, digits = 0;
  if (unit === "%" || unit === "points") {
    const t = Math.abs(value).toFixed(1) + (unit === "%" ? "%" : " pts");
    return value < 0 ? `(${t})` : t;
  }
  if (unit === "x") return value.toFixed(1) + "x";
  if (unit === "days") return value < 0 ? `(${Math.round(-value)})` : String(Math.round(value));
  if (isMoney(unit)) v = value / (scale || 1);
  else if (unit && unit.includes("/")) digits = 2;
  else if (unit === "pure") digits = Number.isInteger(value) ? 0 : 3;
  if (isMoney(unit) && scale > 1 && !Number.isInteger(v)) digits = 1;
  const text = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return v < 0 ? `(${text})` : text;
}

/* A money amount is tagged with a three-letter currency code (USD, EUR ...). */
function isMoney(unit) { return /^[A-Z]{3}$/.test(unit || ""); }

function exact(value, unit) {
  if (value === null || value === undefined) return "";
  const text = value.toLocaleString("en-US", { maximumFractionDigits: 6 });
  return `${text} ${unit && unit !== "pure" ? unit : ""}`.trim();   // "pure" = a plain number
}

function say(text) { $("message").textContent = text || ""; }

/* ---------- colour scheme -------------------------------------------------

   Three schemes: AMBER (black screen, amber figures), and two built for
   comfort, DAY for a lit room and NIGHT for a dark one. The choice is kept
   in this browser only; if the browser will not store it, the page starts
   in amber each time. (The attribute is called data-scheme because the page
   that hosts the online version uses data-theme for its own purposes.) */
const SCHEMES = ["amber", "day", "night"];
function setScheme(name) {
  if (!SCHEMES.includes(name)) name = "amber";
  document.documentElement.dataset.scheme = name;
  document.querySelectorAll("#schemes button").forEach((b) => b.classList.toggle("on", b.dataset.scheme === name));
  try { localStorage.setItem("terminal-scheme", name); } catch (problem) { /* not stored: fine */ }
}
function nextScheme() { setScheme(SCHEMES[(SCHEMES.indexOf(document.documentElement.dataset.scheme) + 1) % SCHEMES.length]); }
(function startScheme() {
  let saved = null;
  try { saved = localStorage.getItem("terminal-scheme"); } catch (problem) { /* no storage */ }
  setScheme(saved || "amber");
  document.querySelectorAll("#schemes button").forEach((b) => b.addEventListener("click", () => setScheme(b.dataset.scheme)));
})();

/* ---------- command bar --------------------------------------------------- */

const FA_WORDS = {
  IS: ["stmt", "IS"], CI: ["stmt", "CI"], BS: ["stmt", "BS"], CF: ["stmt", "CF"], SEG: ["stmt", "SEG"],
  A: ["view", "A"], Q: ["view", "Q"],
  YTD: ["basis", "YTD"], QTR: ["basis", "QTR"],
  LATEST: ["vintage", "LATEST"], ORIG: ["vintage", "ORIG"],
  PCT: ["show", "PCT"], VAL: ["show", "VAL"], GRW: ["show", "GRW"],
};

function runCommand(text) {
  const words = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  say("");
  if (words[0] === "HELP" || words[0] === "?") return showHelp();
  if (words[0] === "THEME") return nextScheme();
  if (SCHEMES.includes(words[0].toLowerCase())) return setScheme(words[0].toLowerCase());

  const tickers = state.meta.companies.map((c) => c.ticker);
  const codes = state.meta.functions.map((f) => f.code);
  let ticker = state.ticker, fn = state.fn, rest = words;

  if (tickers.includes(words[0])) { ticker = words[0]; rest = words.slice(1); if (!rest.length) fn = fn || "DES"; }
  if (rest.length && codes.includes(rest[0])) { fn = rest[0]; rest = rest.slice(1); }
  else if (rest.length && !(fn === "FA" && rest.every((w) => FA_WORDS[w]))
           && !(fn === "SPLC" && rest.every((w) => w === "MAP" || w === "LIST"))
           && !(fn === "CANVAS" && rest.every((w) => w === "A" || w === "Q"))) {
    return say(`Unknown command "${words.join(" ")}". Type HELP.`);
  }
  if (!ticker) return say(`Start with a ticker, for example: ${tickers[0] || "BBW"} FA`);
  if (!fn) fn = "DES";

  if (fn === "SPLC" && rest.length && rest.every((w) => w === "MAP" || w === "LIST")) {
    state.splc = rest[rest.length - 1]; rest = [];
  }
  if (fn === "CANVAS") {
    for (const w of rest) {
      if (w !== "A" && w !== "Q") return say(`"${w}" is not a CANVAS option. Use Q or A.`);
      state.canvas.view = w;
    }
    rest = [];
  }
  if (fn === "FA") {
    for (const w of rest) {
      if (!FA_WORDS[w]) return say(`"${w}" is not an FA option. Type HELP.`);
      state.fa[FA_WORDS[w][0]] = FA_WORDS[w][1];
    }
  } else if (rest.length) {
    return say(`${fn} takes no options.`);
  }
  load(ticker, fn);
}

function faArgs() {
  const f = state.fa;
  return [f.stmt, f.view, f.basis, f.vintage].filter(Boolean);
}

/* ---------- where the data comes from --------------------------------------

   On your computer the page asks the local server (terminal.py), which
   builds each view on request. The online version has no server: every view
   was built in advance by export_site.py with the same code and saved in one
   file per company, which the page downloads once and keeps in memory. */

const ONLINE = !!document.querySelector('meta[name="site-mode"][content="static"]');
const bundles = {};

/* In the saved files each filing and each tagged figure is written once and
   referred to by its number; this puts the full details back wherever they
   are used. In a cell's history, -(n+1) means figure n, given only rounded. */
function restoreFilings(node, filings, sources) {
  if (Array.isArray(node)) { node.forEach((child) => restoreFilings(child, filings, sources)); return; }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if ((key === "filing" || key === "label_filing") && typeof value === "string") node[key] = filings[value] || { accn: value, urls: {} };
    else if (key === "source" && typeof value === "number") node[key] = sources[value];
    else if (key === "history" && Array.isArray(value) && typeof value[0] === "number")
      node[key] = value.map((n) => (n < 0 ? { ...sources[-n - 1], rounded: true } : { ...sources[n], rounded: false }));
    else restoreFilings(value, filings, sources);
  }
}

async function getBundle(ticker) {
  if (!bundles[ticker]) {
    const bundle = await (await fetch(`data/${ticker}.json`)).json();
    restoreFilings(bundle.sources || [], bundle.filings, []);
    restoreFilings(bundle.views, bundle.filings, bundle.sources || []);
    bundles[ticker] = bundle;
  }
  return bundles[ticker];
}

async function getPayload(ticker, fn, args) {
  if (!ONLINE) {
    const url = `/api/run?ticker=${encodeURIComponent(ticker)}&fn=${encodeURIComponent(fn)}&args=${encodeURIComponent(args.join(","))}`;
    return (await fetch(url)).json();
  }
  if (!state.meta.companies.some((c) => c.ticker === ticker)) return { error: `No stored data for ${ticker}.` };
  const bundle = await getBundle(ticker);
  let key = fn;
  if (fn === "FA") {
    const f = state.fa, view = f.view === "Q" ? "quarterly" : "annual";
    const list = bundle.statements[view];
    const statement = list.find((s) => s.id === f.stmt) || list[0];
    if (!statement) return { error: view === "quarterly"
      ? "This company files no tagged interim reports with the SEC, so there is no quarterly view. Tap A for the annual statements."
      : "No statements are stored for this company." };
    const basis = view === "quarterly" && statement.type === "duration"
      ? (f.basis || (statement.default_quarter_basis === "ytd" ? "YTD" : "QTR")) : "-";
    key = ["FA", statement.id, f.view, basis, f.vintage].join("/");
  }
  if (fn === "CANVAS") key = `CANVAS/${state.canvas.view}`;
  const stored = bundle.views[key];
  if (stored && stored.same_as) {
    // "As first filed" is saved as the cells that differ from "latest": rebuild the full view once.
    const full = structuredClone(bundle.views[stored.same_as]);
    full.args = stored.args; full.result.vintage = "original";
    for (const [where, cell] of Object.entries(stored.cells)) {
      const [r, c] = where.split(",").map(Number);
      full.result.rows[r].cells[c] = cell;
    }
    for (const [r, list] of Object.entries(stored.year_earlier || {})) full.result.rows[Number(r)].year_earlier = list;
    if (stored.percent_base) full.result.percent_base = stored.percent_base;
    bundle.views[key] = full;
  }
  return bundle.views[key] || { error: `This view was not prepared: ${key}` };
}

async function load(ticker, fn) {
  state.ticker = ticker; state.fn = fn;
  const args = fn === "FA" ? faArgs() : fn === "CANVAS" ? [state.canvas.view] : [];
  let payload;
  try {
    payload = await getPayload(ticker, fn, args);
  } catch (problem) {
    payload = { error: ONLINE ? "The data file for this company could not be loaded."
                              : "The local server did not answer. Is terminal.py still running?" };
  }
  closeDrawer();
  view.replaceChildren(); context.replaceChildren();
  state.nav = []; state.cursor = { r: 0, c: 0 };
  location.hash = [ticker, fn, ...args].join("-");
  drawNav();
  $("where").replaceChildren(el("b", {}, ticker), ` ${payload.company || ""} · ${fn} ${payload.title || ""}`);
  if (payload.error) { view.append(el("div", { class: "error" }, payload.error)); return; }
  if (payload.result.error) { view.append(el("div", { class: "error" }, payload.result.error)); return; }
  (RENDERERS[fn] || drawUnknown)(payload.result, payload);
  moveCursor(0, 0);
  view.scrollTop = 0;
}

/* ---------- company and function buttons (for touch screens) -------------- */

function drawNav() {
  const nav = $("nav");
  const picker = el("select", { "aria-label": "Company" },
    state.meta.companies.map((c) => el("option", { value: c.ticker, selected: c.ticker === state.ticker ? "" : null }, c.ticker)));
  picker.addEventListener("change", () => load(picker.value, state.fn || "DES"));
  nav.replaceChildren(picker, ...state.meta.functions
    .filter((f) => RENDERERS[f.code] && f.code !== "GP")
    .map((f) => button(f.code, f.code === state.fn, () => load(state.ticker, f.code), f.title)));
}

/* ---------- cursor and source drawer ------------------------------------- */

function moveCursor(dr, dc) {
  if (!state.nav.length) return;
  document.querySelectorAll(".cursor").forEach((n) => n.classList.remove("cursor"));
  const r = Math.max(0, Math.min(state.nav.length - 1, state.cursor.r + dr));
  const row = state.nav[r];
  const c = Math.max(0, Math.min(row.length - 1, state.cursor.c + dc));
  state.cursor = { r, c };
  row[c].classList.add("cursor");
  row[c].scrollIntoView({ block: "nearest", inline: "nearest" });
  if (!drawer.hidden) row[c].click();
}

function focusCell(node) {
  state.nav.forEach((row, r) => row.forEach((n, c) => { if (n === node) state.cursor = { r, c }; }));
  document.querySelectorAll(".cursor").forEach((n) => n.classList.remove("cursor"));
  node.classList.add("cursor");
}

function openDrawer(...children) {
  children.unshift(el("button", { class: "close", onclick: closeDrawer }, "Close"));
  drawer.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  drawer.hidden = false; drawer.scrollTop = 0; grip.hidden = false;
}
function closeDrawer() { drawer.hidden = true; grip.hidden = true; drawer.replaceChildren(); }

/* The panel's width is the reader's: drag its left edge, or focus the edge
   and use the left and right arrow keys; double-click puts the usual width
   back. The width is remembered in this browser only. */
const grip = $("grip");
const DRAWER_KEY = "terminal-drawer-width", DRAWER_MIN = 300;
function setDrawerWidth(width, keep) {
  const widest = Math.max(DRAWER_MIN, window.innerWidth - 220);      // always leave some of the screen behind it
  const px = Math.round(Math.max(DRAWER_MIN, Math.min(widest, width)));
  document.documentElement.style.setProperty("--drawer", px + "px");
  grip.setAttribute("aria-valuenow", px);
  if (keep) { try { localStorage.setItem(DRAWER_KEY, String(px)); } catch (problem) { /* not stored: fine */ } }
}
function resetDrawerWidth() {
  document.documentElement.style.removeProperty("--drawer");
  try { localStorage.removeItem(DRAWER_KEY); } catch (problem) { /* nothing stored */ }
}
(function startGrip() {
  let saved = null;
  try { saved = parseInt(localStorage.getItem(DRAWER_KEY), 10); } catch (problem) { /* no storage */ }
  if (saved) setDrawerWidth(saved, false);
  let dragging = false, from = 0, moved = false;
  const widthAt = (event) => window.innerWidth - event.clientX;      // the panel sits against the right edge
  grip.addEventListener("pointerdown", (event) => {
    dragging = true; moved = false; from = event.clientX; grip.setPointerCapture(event.pointerId);
    grip.classList.add("dragging"); document.body.classList.add("resizing");
  });
  grip.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    if (Math.abs(event.clientX - from) > 3) moved = true;            // a click on the edge is not a drag
    if (moved) setDrawerWidth(widthAt(event), false);
  });
  const stop = (event) => {
    if (!dragging) return;
    dragging = false; grip.classList.remove("dragging"); document.body.classList.remove("resizing");
    if (moved) setDrawerWidth(widthAt(event), true);
  };
  grip.addEventListener("pointerup", stop);
  grip.addEventListener("pointercancel", stop);
  grip.addEventListener("dblclick", resetDrawerWidth);
  grip.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    setDrawerWidth(drawer.getBoundingClientRect().width + (event.key === "ArrowLeft" ? 40 : -40), true);
    event.preventDefault(); event.stopPropagation();                 // not a move of the cursor in the table
  });
  window.addEventListener("resize", () => { if (!drawer.hidden && document.documentElement.style.getPropertyValue("--drawer")) setDrawerWidth(drawer.getBoundingClientRect().width, false); });
})();

function filingBlock(filing) {
  if (!filing) return [];
  const u = filing.urls || {};
  return [
    el("dl", {},
      el("dt", {}, "Filing"), el("dd", {}, `${filing.form || "?"} filed ${day(filing.filed)}`),
      el("dt", {}, "Period of report"), el("dd", {}, day(filing.report_date) || "—"),
      el("dt", {}, "Accession no."), el("dd", {}, filing.accn)),
    el("div", { class: "links" },
      u.inline_viewer && link(u.inline_viewer, "Open in SEC viewer"),
      u.document && link(u.document, "Document"),
      u.folder && link(u.folder, "Filing folder")),
  ];
}

function periodText(src) {
  return src.start ? `${day(src.start)} to ${day(src.end)}` : `at ${day(src.end)}`;
}

function taggedBlock(src) {
  if (src.market) return [el("dl", {},
    el("dt", {}, "Price"), el("dd", {}, exact(src.value, src.unit)),
    el("dt", {}, "Date"), el("dd", {}, day(src.end)),
    el("dt", {}, "What it is"), el("dd", {}, src.concept),
    el("dt", {}, "Source"), el("dd", {}, `${src.source_name || "price source"}, downloaded ${day(src.retrieved)}. Not from a filing; a free source that can be wrong.`))];
  return [
    el("dl", {},
      el("dt", {}, "As filed"), el("dd", {}, exact(src.value, src.unit)),
      el("dt", {}, "Period"), el("dd", {}, periodText(src)),
      el("dt", {}, "Tag"), el("dd", {}, src.concept),
      src.dims && el("dt", {}, "Breakdown"),
      src.dims && el("dd", {}, Object.entries(src.dims).map(([axis, member]) => `${axis} = ${member}`).join(", ")),
      // a readable name only: some filings give the tag itself as its name
      src.concept_label && src.concept_label.includes(" ") && el("dt", {}, "Tag name"),
      src.concept_label && src.concept_label.includes(" ") && el("dd", {}, src.concept_label)),
    filingBlock(src.filing),
  ];
}

/* ---------- FA ------------------------------------------------------------ */

function button(label, on, action, title) {
  return el("button", { class: on ? "on" : "", onclick: action, title }, label);
}

function drawFA(data) {
  const f = state.fa;
  const set = (key, value) => () => { state.fa[key] = value; load(state.ticker, "FA"); };
  const duration = data.statement.type === "duration";
  const base = data.percent_base || { available: false, reason: "Not available." };
  const canvas = !!data.canvas;
  const pct = !canvas && f.show === "PCT" && base.available;
  const grw = !canvas && f.show === "GRW";
  const setCanvas = (value) => () => { state.canvas.view = value; load(state.ticker, "CANVAS"); };
  const groups = canvas ? [
    el("div", { class: "group" }, el("span", {}, "Periods"),
      button("Q", data.view === "quarterly", setCanvas("Q"), "Single quarters, as far back as the stored filings go"),
      button("A", data.view === "annual", setCanvas("A"), "Fiscal years")),
    el("div", { class: "group" }, button("COPY", false, copyTable, "Copy this table, to paste into a spreadsheet")),
  ] : [
    el("div", { class: "group" }, el("span", {}, "Statement"),
      data.statements.map((s) => button(s.id, s.id === data.statement.id, set("stmt", s.id), s.title))),
    el("div", { class: "group" }, el("span", {}, "Periods"),
      button("A", data.view === "annual", set("view", "A"), "Fiscal years"),
      button("Q", data.view === "quarterly", set("view", "Q"), "Recent quarters")),
    data.view === "quarterly" && duration && el("div", { class: "group" }, el("span", {}, "Quarter figures"),
      button("QTR", data.basis === "quarter", set("basis", "QTR"), "Single quarters (derived where the filing only gives year-to-date)"),
      button("YTD", data.basis === "ytd", set("basis", "YTD"), "Year-to-date, as reported")),
    el("div", { class: "group" }, el("span", {}, "If filings differ, show"),
      button("LATEST", data.vintage === "latest", set("vintage", "LATEST"), "Most recently filed value"),
      button("ORIG", data.vintage === "original", set("vintage", "ORIG"), "Value as first filed")),
    el("div", { class: "group" }, el("span", {}, "Show"),
      button("VAL", !pct && !grw, set("show", "VAL"), "Amounts as reported"),
      button("PCT", pct, set("show", "PCT"), base.available ? `Each line as a percentage of ${base.label}` : base.reason),
      button("GRW", grw, set("show", "GRW"), "Change from the same period a year earlier")),
    el("div", { class: "group" }, button("COPY", false, copyTable, "Copy this table, to paste into a spreadsheet")),
  ];
  context.append(...groups.filter(Boolean));
  if (!canvas) f.basis = data.basis === "ytd" ? "YTD" : data.basis === "quarter" ? "QTR" : f.basis;

  const head = el("tr", {}, el("th", { class: "label" },
    data.statement.title, el("span", { class: "detail" },
      pct ? `% of ${base.label}, calculated from two reported figures`
        : grw ? "Change from the same period a year earlier, calculated" : unitsNote(data))));
  if (!canvas && f.show === "PCT" && !base.available) view.append(el("div", { class: "notice" }, base.reason));
  for (const col of data.columns) {
    const h = col.header;
    const th = el("th", { class: "period", title: "Select to see how this period is defined" },
      el("span", { class: "top" }, h.top), h.bottom, el("span", { class: "detail" }, h.detail || " "));
    th.addEventListener("click", () => showPeriod(col, data));
    head.append(th);
  }
  const body = el("tbody");
  for (const row of data.rows) {
    if (row.heading) {
      // The name stays in the fixed first column, so it is still there after scrolling sideways.
      body.append(el("tr", { class: "heading" },
        el("th", { class: "label", style: `padding-left:${14 + 14 * row.indent}px` }, row.heading),
        el("td", { class: "filler", colspan: data.columns.length })));
      continue;
    }
    const about = canvas
      ? [row.label, row.calculated ? "Calculated from the lines above. Select a figure to see the two it uses."
          : `Tags looked for: ${row.concepts.join(", ")}`,
         row.company_label && `The company's own name for this line: ${row.company_label}`,
         row.by_printed_name && `None of the usual tags has a figure, so this is the line of the company's own statement named "${row.by_printed_name}", under the company's own tag.`,
         row.mixed_tags && `‡ The figures in this row come from more than one tag (${row.mixed_tags.join(", ")}). They may not mean exactly the same thing in every period: select a figure to see its tag.`].filter(Boolean)
      : [row.label, `Tag: ${row.concepts.join("  |  earlier tag: ")}`];
    if (row.dims) about.push(`Breakdown: ${Object.entries(row.dims).map(([a, m]) => `${a} = ${m}`).join(", ")}`);
    if (row.label_filing) about.push(`Line name from the ${row.label_filing.form} filed ${day(row.label_filing.filed)}`);
    if (row.label_tagged) about.push(`Name as printed on the page. The filing's label file calls this line: ${row.label_tagged}`);
    if (!row.in_latest) about.push("This line is not in the newest filing.");
    if (row.negated) about.push("Shown with the sign reversed, as on the printed statement.");
    const tr = el("tr", { class: row.total ? "total" : "" },
      // a line for two classes at once has a long name whose end tells the lines apart: let it wrap
      el("th", { class: row.dims && Object.keys(row.dims).length > 1 ? "label wrap" : "label", title: about.join("\n"),
                 style: `padding-left:${14 + 14 * row.indent}px` },
         row.label, !row.in_latest && el("span", { class: "old", title: "Not in the newest filing" }, " †"),
         row.mixed_tags && el("span", { class: "old" }, " ‡"),
         // the canvas uses one standard name per line; under it, the filing's own name for the line it found
         canvas && row.company_label && row.company_label !== row.label && el("span", { class: "filing-name" }, `filing: ${row.company_label}`),
         canvas && row.none_tagged && el("span", { class: "filing-name" },
           row.calculated ? "not calculated: an input is missing (select a cell to see which)" : "no tagged figure in this company's filings")));
    const navRow = [];
    row.cells.forEach((cell, i) => {
      const share = pct ? percentOf(row, cell, base.cells[i]) : grw ? changeFrom(cell, (row.year_earlier || [])[i]) : null;
      const text = cell.kind === "blank" ? "—" : (pct || grw) ? (share === null ? "—" : share) : fmt(shown(row, cell.value), cell.unit, data.scale);
      const why = pct ? "Not a money amount, or the base figure is missing for this period"
        : "The same period a year earlier is not on file for this line";
      const td = el("td", {
        class: [(pct || grw) && text !== "—" ? "pct" : cell.kind, cell.restated ? "changed" : ""].join(" ").trim(),
        title: cell.kind === "blank" ? cell.reason : ((pct || grw) && share === null ? why : ""),
      }, text);
      td.addEventListener("click", () => { focusCell(td); showCell(row, data.columns[i], cell, data); });
      tr.append(td); navRow.push(td);
    });
    body.append(tr); state.nav.push(navRow);
  }
  view.append(el("table", { class: "grid" }, el("thead", {}, head), body));
  view.append(el("div", { class: "legend" },
    el("span", {}, "1,234  reported in a filing"),
    el("span", { class: "derived" }, "1,234  derived by subtraction from two reported figures"),
    el("span", {}, el("span", { class: "dot" }), "filings report different values for this period"),
    el("span", {}, "—  no value: select the cell to see why"),
    !canvas && el("span", {}, "†  line not in the newest filing"),
    canvas && el("span", { class: "derived" }, "12.3%  ·  45 (days)  ·  6.7 pts  comparison calculated from the lines above"),
    canvas && el("span", {}, "‡  row uses more than one tag across periods"),
    pct && el("span", { class: "pct" }, `12.3%  share of ${base.label}, calculated`),
    grw && el("span", { class: "pct" }, "12.3%  change from a year earlier, calculated; n.m. = not meaningful")));
  if (canvas) {
    drawCanvasNotes(data);
    // Open on the newest periods: they are the last columns.
    // The first column stays fixed, so room is added on the right until a
    // whole period, not half of one, is the first thing after it.
    requestAnimationFrame(() => {
      const table = view.querySelector("table.grid"), label = table.querySelector("thead th.label");
      view.scrollLeft = view.scrollWidth;
      const edge = label.getBoundingClientRect().right;
      const cut = [...table.querySelectorAll("thead th.period")].map((th) => th.getBoundingClientRect())
        .find((r) => r.left < edge - 1 && r.right > edge + 1);
      if (cut) { table.style.marginRight = `${Math.ceil(cut.right - edge)}px`; view.scrollLeft = view.scrollWidth; }
    });
  }
}

/* Under the canvas: what the company does not tag, so an absent row is never
   mistaken for a zero. */
function drawCanvasNotes(data) {
  const box = el("div", { class: "section canvas-notes" },
    el("h2", {}, "How to read this screen"),
    el("div", {}, "Sections A to E are figures as tagged in the filings, under the tags companies most often use for each line; "
      + "amounts are shown with the sign the company's own statement prints. Section F is arithmetic on those figures and nothing else: "
      + "no adjustment, no estimate, no opinion. A single quarter marked as derived is a year-to-date figure minus the previous one."));
  box.append(el("h2", {}, "Lines with no figure"),
    el("div", {}, `${data.not_tagged.length} of the lines above have no tagged figure in this company's filings. Every line is shown for every company, `
      + "so the same inputs are always in the same place. \"No tagged figure\" means the company's data files hold nothing under the tags this line looks for "
      + "(select a cell to see them). It usually means the company does not report that item separately; it can also mean the amount is reported under a tag "
      + "of the company's own or only in a sentence, in which case it is in FA or in the SCION form's passages."));
  view.append(box);
}

/* Percentage view: a line's amount divided by the base figure of the same
   column (revenue, or total assets). It is arithmetic on two reported
   figures, shown to one decimal; nothing is stored. Returns null when the
   line is not money (per-share, share counts) or the base is missing. */
function percentOf(row, cell, baseCell) {
  if (!baseCell || baseCell.kind === "blank" || cell.kind === "blank") return null;
  if (!isMoney(cell.unit) || cell.unit !== baseCell.unit || !baseCell.value) return null;
  const share = (shown(row, cell.value) / baseCell.value) * 100;
  const text = Math.abs(share).toFixed(1) + "%";
  return share < 0 ? `(${text})` : text;
}

/* Growth view: this period against the same period a year earlier, both as
   stored. Returns null when either is missing; "n.m." (not meaningful) when
   the earlier figure is zero or negative, where a percentage misleads. */
function changeFrom(cell, earlier) {
  if (!earlier || earlier.kind === "blank" || cell.kind === "blank" || cell.unit !== earlier.unit) return null;
  if (earlier.value <= 0) return "n.m.";
  const change = ((cell.value - earlier.value) / earlier.value) * 100;
  const text = Math.abs(change).toFixed(1) + "%";
  return change < 0 ? `(${text})` : text;
}

/* Copies the table on screen as tab-separated text. */
function copyTable() {
  const lines = [...document.querySelectorAll("table.grid tr")].map((tr) =>
    [...tr.children].map((c) => c.innerText.replace(/\s*\n\s*/g, " ").trim()).join("\t"));
  const done = () => say("Table copied.");
  try { navigator.clipboard.writeText(lines.join("\n")).then(done, () => say("Copying is not allowed here.")); }
  catch (problem) { say("Copying is not allowed here."); }
}

/* "USD in thousands": the currency comes from the numbers themselves. */
function unitsNote(data) {
  const currencies = new Set();
  for (const row of data.rows) for (const cell of row.cells || []) if (isMoney(cell.unit)) currencies.add(cell.unit);
  const money = [...currencies].join(" / ") || "Amounts";
  const scale = { 1: "", 1000: " in thousands", 1000000: " in millions" }[data.scale] ?? ` divided by ${data.scale}`;
  return `${money}${scale}, except per-share and share counts`;
}

/* Some lines are printed with the opposite sign to the tagged number (a cash
   outflow is tagged as a positive payment). Display follows the printed
   statement; the source panel always gives the number as tagged. */
function shown(row, value) { return row.negated ? -value : value; }

function showPeriod(col, data) {
  const named = (data.fiscal_year_names || {})[col.end];
  const parts = [el("h3", {}, `${col.header.top} ${col.header.bottom}`),
    el("div", { class: "sub" }, col.header.detail || ""),
    el("dl", {}, el("dt", {}, "Period"), el("dd", {}, col.start ? `${day(col.start)} to ${day(col.end)}` : `to ${day(col.end)}`))];
  if (named) {
    parts.push(el("h4", {}, "The company's name for this year"), el("div", {}, named.name), el("blockquote", {}, named.quote));
    const ref = data.columns.map((c) => c.filing).find((f) => f && f.accn === named.accn);
    if (ref) parts.push(filingBlock(ref)); else parts.push(el("div", { class: "sub" }, `Filing ${named.accn}`));
  } else if (col.kind === "FY") {
    parts.push(el("h4", {}, "The company's name for this year"),
      el("div", {}, "— Not stored. The column is labelled by its end date only."));
  }
  if (col.filing) {
    parts.push(el("h4", {}, col.kind === "FY" ? "Annual report for this year" : "Report for this period"), filingBlock(col.filing));
    if (col.declared_fy) parts.push(el("div", { class: "sub" },
      `This filing's own data labels itself fiscal year ${col.declared_fy}, period ${col.declared_fp}. ` +
      `That label can differ from the name used in the text; the text is what the column heading follows.`));
  }
  openDrawer(parts);
}

function showCell(row, col, cell, data) {
  const title = [el("h3", {}, row.label),
    el("div", { class: "sub" }, `${col.header.top} ${col.header.bottom}${col.header.detail ? " · " + col.header.detail : ""}`)];
  if (cell.kind === "blank") {
    return openDrawer(title, el("div", { class: "big" }, "—"), el("h4", {}, "Why this is empty"), el("div", {}, cell.reason),
      row.concepts.length ? [el("h4", {}, "Tags looked for"), el("div", {}, row.concepts.join(", "))] : []);
  }
  const parts = [title, el("div", { class: `big ${cell.kind}` }, fmt(shown(row, cell.value), cell.unit, data.scale)),
    el("div", { class: "sub" }, exact(cell.value, cell.unit) + (cell.kind === "derived" ? "  ·  DERIVED, not reported" : "  ·  as tagged")),
    row.negated && el("div", { class: "sub" }, "Shown with the sign reversed, as this line is printed on the statement.")];
  const base = data.percent_base, baseCell = base && base.available ? base.cells[data.columns.indexOf(col)] : null;
  const share = baseCell ? percentOf(row, cell, baseCell) : null;
  const earlier = (row.year_earlier || [])[data.columns.indexOf(col)];
  const change = changeFrom(cell, earlier);
  if (change !== null) {
    parts.push(el("h4", {}, "Change from a year earlier"),
      el("div", {}, `${change}  from ${fmt(shown(row, earlier.value), earlier.unit, data.scale)} to ${fmt(shown(row, cell.value), cell.unit, data.scale)}`),
      el("div", { class: "sub" }, "Calculated, not reported."
        + (earlier.source ? ` The earlier figure is from the ${earlier.source.filing.form} filed ${day(earlier.source.filing.filed)}.` : " The earlier figure is itself derived.")));
  }
  if (share !== null) {
    parts.push(el("h4", {}, `Share of ${base.label}`),
      el("div", {}, `${share}  =  ${fmt(shown(row, cell.value), cell.unit, data.scale)} ÷ ${fmt(baseCell.value, baseCell.unit, data.scale)}`),
      el("div", { class: "sub" }, `Calculated, not reported. ${base.label} is ${baseCell.kind === "derived" ? "itself calculated from reported figures" : "as tagged"} (${base.concept}).`));
  }

  if (cell.kind === "derived") {
    parts.push(el("h4", {}, "How it was derived"), el("div", {}, cell.formula));
    if (cell.note) parts.push(el("div", { class: "sub" }, cell.note));
    for (const input of cell.inputs) parts.push(inputBlock(input, cell, input === cell.inputs[0]));
    if (cell.restated) parts.push(el("div", { class: "warn" },
      "At least one of the two figures is reported differently in another filing. Open that figure in year-to-date view to compare."));
  } else {
    parts.push(el("h4", {}, "Source"), taggedBlock(cell.source));
    if (cell.history.length > 1) {
      parts.push(el("h4", {}, "The same period in every filing"));
      if (cell.restated) parts.push(el("div", { class: "warn" },
        "Filings do not agree on this figure. This can be a restatement, a reclassification or a tagging error; the tool does not judge which."));
      const table = el("table");
      for (const h of cell.history) {
        table.append(el("tr", { class: h.filing.accn === cell.source.filing.accn ? "chosen" : "" },
          el("td", { class: "num" }, fmt(shown(row, h.value), h.unit, data.scale) + (h.rounded ? " ≈" : "")),
          el("td", {}, h.filing.form), el("td", {}, `filed ${day(h.filing.filed)}`),
          el("td", {}, h.filing.urls.inline_viewer ? link(h.filing.urls.inline_viewer, "open") : "")));
      }
      parts.push(table, el("div", { class: "sub" }, "Highlighted: the filing whose value is shown in the table."
        + (cell.history.some((h) => h.rounded) ? " ≈ marks a filing that only gives the figure rounded." : "")));
    }
  }
  openDrawer(parts);
}

/* One figure used in a calculation. When that figure is itself derived (a
   fourth quarter, say), the figures behind it are listed underneath. */
function inputBlock(input, cell, first) {
  const word = input.word || (input.sign === "-" ? "minus" : first ? "start with" : "plus");
  return el("div", { class: "input" }, el("div", {}, `${word}: ${input.label}`),
    input.source ? taggedBlock(input.source)
      : [el("div", {}, exact(input.value, input.unit || cell.unit) + "  ·  itself derived" + (input.formula ? `: ${input.formula}` : "")),
         (input.inputs || []).map((inner, i) => inputBlock(inner, input, i === 0))]);
}

/* ---------- DES and SPLC --------------------------------------------------- */

function itemValue(item) {
  if (item.value === null || item.value === undefined) return "—";
  if (typeof item.value === "number") return exact(item.value, item.unit) + (item.as_of ? `  (${day(item.as_of)})` : "");
  return item.value;
}

function showItem(section, item) {
  const src = item.source || {};
  const parts = [el("h3", {}, item.label), el("div", { class: "sub" }, section.title),
    el("div", { class: "big" }, itemValue(item))];
  if (item.value === null || item.value === undefined) parts.push(el("h4", {}, "Why this is empty"), el("div", {}, item.reason || ""));
  parts.push(el("h4", {}, "Source"));
  for (const part of [].concat(src.quote || [])) parts.push(el("blockquote", {}, part));
  if (src.where) parts.push(el("div", { class: "sub" }, src.where));
  if (src.concept) parts.push(el("dl", {}, el("dt", {}, "Tag"), el("dd", {}, src.concept),
    el("dt", {}, "Period"), el("dd", {}, periodText(src))));
  if (src.filing) parts.push(filingBlock(src.filing));
  if (src.url) parts.push(el("div", {}, src.kind, src.retrieved ? `, retrieved ${day(src.retrieved)}` : ""),
    el("div", { class: "links" }, link(src.url, "Open on sec.gov")));
  if (src.note) parts.push(el("div", {}, src.note));
  if (src.screen) parts.push(el("div", { class: "links" },
    el("a", { href: "#", onclick: (e) => { e.preventDefault(); runCommand(`${state.ticker} ${src.screen}`); } }, `Open ${src.screen}`)));
  if (!src.quote && !src.filing && !src.url && !src.note && !(src.where)) parts.push(el("div", {}, "No source stored."));
  openDrawer(parts);
}

function drawSections(data) {
  for (const section of data.sections) {
    const box = el("div", { class: "section" }, el("h2", {}, section.title),
      section.note ? el("div", { class: "section-note" }, section.note) : null);
    if (!section.items.length) box.append(el("div", { class: "empty" }, `— ${section.blank_reason || "Nothing stored."}`));
    for (const item of section.items) {
      const blank = item.value === null || item.value === undefined;
      const node = el("div", { class: "item", title: blank ? item.reason : "" },
        el("div", { class: "k" }, item.label), el("div", { class: blank ? "v blank" : "v" }, itemValue(item)));
      node.addEventListener("click", () => { focusCell(node); showItem(section, item); });
      box.append(node); state.nav.push([node]);
    }
    if (section.notes_key) box.append(notesBox(section.notes_key));
    view.append(box);
  }
  if (data.filings) {
    const table = el("table", { class: "filings" });
    for (const f of data.filings) {
      table.append(el("tr", {}, el("td", {}, f.form), el("td", {}, `period ${day(f.report_date)}`),
        el("td", { class: "dim" }, `filed ${day(f.filed)}`),
        el("td", {}, f.urls.inline_viewer ? link(f.urls.inline_viewer, "SEC viewer") : ""),
        el("td", {}, f.urls.document ? link(f.urls.document, "document") : ""),
        el("td", { class: "dim" }, f.accn)));
    }
    view.append(el("div", { class: "section" }, el("h2", {}, "Recent annual and quarterly filings"), table));
  }
}

/* A place for the reader's own notes under a section of the research form.
   Kept in this browser only (it is not sent anywhere and not on other devices). */
function notesBox(key) {
  const name = `notes:${state.ticker}:${key}`;
  let saved = "", works = true;
  try { saved = localStorage.getItem(name) || ""; } catch (problem) { works = false; }
  const area = el("textarea", { class: "notes", rows: saved ? Math.min(12, saved.split("\n").length + 1) : 2,
    placeholder: works ? "Your notes on this section (kept in this browser only)" : "Notes cannot be saved in this browser" });
  area.value = saved;
  area.addEventListener("input", () => { try { localStorage.setItem(name, area.value); } catch (problem) { /* not saved */ } });
  return area;
}

function drawGP(data) { view.append(el("div", { class: "section" }, el("div", { class: "empty" }, `— ${data.reason}`))); }
function drawUnknown() { view.append(el("div", { class: "error" }, "The screen does not know how to draw this function yet.")); }

function showHelp() {
  closeDrawer(); context.replaceChildren(); state.nav = []; drawNav();
  const table = el("table");
  for (const f of state.meta.functions) table.append(el("tr", {}, el("td", {}, f.code), el("td", {}, f.title), el("td", {}, f.help)));
  view.replaceChildren(el("div", { class: "help" },
    el("div", { class: "section" }, el("h2", {}, "Commands"), table),
    el("div", { class: "section" }, el("h2", {}, "Stored companies"),
      el("div", {}, state.meta.companies.map((c) => `${c.ticker}  ${c.name}`).join("   ·   ") || "none")),
    el("div", { class: "section" }, el("h2", {}, "Keys"),
      el("div", {}, "AMBER, DAY and NIGHT choose the colour scheme: DAY is for a lit room, NIGHT for a dark one."),
      el("div", {}, "Type anywhere to write a command, Enter to run it. Once a company is open you can type just the function (FA) or just an option (BS, Q, YTD, ORIG)."),
      el("div", {}, "With the command bar empty: arrow keys move the highlight, Enter shows where the highlighted figure comes from, Esc closes the source panel."))));
}

/* ---------- SPLC: the supply-chain map -------------------------------------

   Three columns: what the company buys (left), the company and who it
   competes with (middle), what it sells (right). Lines run from each group
   on the left into the company and from the company out to each group on
   the right. A bar is drawn only where the filing gives a share: either a
   stated percentage, or an amount and its total (then marked "calc."). */

function drawSPLC(data, payload) {
  const map = data.map || { available: false };
  const choose = (name) => () => { state.splc = name; load(state.ticker, "SPLC"); };
  const showMap = state.splc === "MAP" && map.available;
  context.append(el("div", { class: "group" }, el("span", {}, "View"),
    button("MAP", showMap, choose("MAP"), map.available ? "The supply chain as a picture" : "No picture is stored for this company yet"),
    button("LIST", !showMap, choose("LIST"), "Every stored fact, with its source")));
  if (!showMap) {
    if (state.splc === "MAP" && !map.available) view.append(el("div", { class: "note" },
      "No supply-chain picture is stored for this company yet. Showing the list."));
    return drawSections(data);
  }

  const nameOf = (party) => party.in_terminal
    ? el("a", { href: "#", title: `Open ${party.ticker}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); load(party.ticker, "SPLC"); } }, `${party.name} ›`)
    : party.name;
  const partyRow = (group, party) => {
    const name = nameOf(party);
    const within = party.part_of || party.inside;
    const row = el("div", { class: within ? "party part" : "party",
        title: party.part_of ? `Part of ${party.part_of}` : party.inside ? "Already counted in the lines above: those add up to the total without it" : "" },
      el("span", { class: "who" }, party.part_of ? "of which " : party.inside ? "included above: " : "", name));
    if (party.share !== undefined) {
      const figure = `${party.share}%${party.calculated ? " calc." : ""}`;
      const tip = party.calculated
        ? `Calculated: ${party.amount.toLocaleString("en-US")} of ${party.total.toLocaleString("en-US")} (${party.unit}), ${party.of}`
        : `${party.share}% of ${party.of}, as stated in the filing`;
      row.append(el("span", { class: "track", title: tip }, el("span", { class: "fill", style: `width:${Math.min(100, party.share)}%` })),
        el("span", { class: party.calculated ? "figure calc" : "figure", title: tip }, figure));
    } else if (party.text) {
      row.append(el("span", { class: "figure text" }, party.text));
    }
    return row;
  };
  const card = (group, side) => {
    const of = [...new Set(group.parties.map((p) => p.of).filter(Boolean))];
    const node = el("div", { class: `card ${side}`, title: "Select to see the sentence this comes from" },
      el("div", { class: "card-title" }, group.group),
      // parties with a figure get a row each; plain names sit side by side
      group.parties.filter((p) => p.share !== undefined || p.text).map((p) => partyRow(group, p)),
      group.parties.some((p) => p.share === undefined && !p.text)
        ? el("div", { class: "names" }, group.parties.filter((p) => p.share === undefined && !p.text)
            .map((p) => el("span", { class: "name" }, nameOf(p)))) : null,
      group.excerpt ? el("div", { class: "excerpt" }, group.excerpt) : null,
      group.parties.some((p) => p.inside) ? el("div", { class: "of" },
        "The first lines add up to the total. A line marked \"included above\" is an amount the company also gives, already counted inside them.") : null,
      group.overlap ? el("div", { class: "of warn" }, "These lines add up to more than 100% of the total. Either some are parts of others, or they include sales between the company's own segments, which the total leaves out. The filing's data does not say which.") : null,
      group.caption ? el("div", { class: "of" }, group.caption)
        : of.length ? el("div", { class: "of" }, `share of ${of.join("; ")}`) : null);
    node.addEventListener("click", () => { focusCell(node); showItem({ title: group.item.section }, group.item); });
    state.nav.push([node]);
    return node;
  };
  const column = (side, title, empty) => el("div", { class: `col ${side}` }, el("h2", {}, title),
    map.sides[side].length ? map.sides[side].map((g) => card(g, side)) : el("div", { class: "empty" }, `— ${empty}`));

  const hub = el("div", { class: "hub" }, el("b", {}, payload.ticker), el("span", {}, payload.company || ""));
  const middle = el("div", { class: "col middle" }, hub);
  if (map.sides.peers.length) middle.append(el("h2", {}, "Competitors it names"), ...map.sides.peers.map((g) => card(g, "peers")));
  if (map.named_by.length) {
    middle.append(el("h2", {}, "Named in other companies' filings"));
    for (const mention of map.named_by) {
      const role = { buys: "a supplier", sells: "a customer", peers: "a competitor" }[mention.side];
      const node = el("div", { class: "card peers" },
        el("div", { class: "party" }, el("span", { class: "who" },
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); e.stopPropagation(); load(mention.ticker, "SPLC"); } }, `${mention.ticker} ›`),
          ` names it as ${role}`), mention.text ? el("span", { class: "figure text" }, mention.text) : null),
        el("div", { class: "of" }, `${mention.group}, as “${mention.as}”`));
      node.addEventListener("click", () => { focusCell(node); showItem({ title: `${mention.ticker} · ${mention.item.section}` }, mention.item); });
      state.nav.push([node]);
      middle.append(node);
    }
  }
  const wires = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  wires.setAttribute("class", "wires"); wires.setAttribute("aria-hidden", "true");
  const board = el("div", { class: "map", role: "img",
    "aria-label": `Supply chain of ${payload.company}: what it buys on the left, what it sells on the right` },
    wires, column("buys", "What it buys, and from whom  →", "Nothing with a named party or a stated share is stored."),
    middle, column("sells", "→  What it sells, and to whom", "Nothing with a named party or a stated share is stored."));
  if (map.automatic) view.append(el("div", { class: "note" },
    "This picture was put together automatically: bars come from figures the company tags in its notes, and names "
    + "are stored companies that its annual report mentions. It has not been read by hand, so it can be incomplete."));
  view.append(board, el("div", { class: "legend" },
    el("span", {}, "bar = share stated in the filing"),
    el("span", { class: "pct" }, "calc. = share calculated from an amount and its total, both in the filing"),
    el("span", {}, "› opens that company"),
    el("span", {}, "select a box for its source sentence")));

  /* Lines from each left-hand box into the company, and out to each right-hand box. */
  const draw = () => {
    if (!board.isConnected) return window.removeEventListener("resize", draw);
    const box = board.getBoundingClientRect(), h = hub.getBoundingClientRect();
    wires.setAttribute("viewBox", `0 0 ${box.width} ${board.scrollHeight}`);
    wires.style.height = board.scrollHeight + "px";
    const paths = [];
    const y = (r) => r.top - box.top + r.height / 2;
    board.querySelectorAll(".col.buys .card").forEach((c) => {
      const r = c.getBoundingClientRect();
      paths.push([r.right - box.left, y(r), h.left - box.left, y(h)]);
    });
    board.querySelectorAll(".col.sells .card").forEach((c) => {
      const r = c.getBoundingClientRect();
      paths.push([h.right - box.left, y(h), r.left - box.left, y(r)]);
    });
    wires.innerHTML = `<defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">`
      + `<path d="M0 0 L8 4 L0 8 z" fill="currentColor"/></marker></defs>`
      + paths.map(([x1, y1, x2, y2]) => {
        const mid = (x1 + x2) / 2;
        return `<path d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2 - 2} ${y2}" fill="none" stroke="currentColor" stroke-width="1.2" marker-end="url(#tip)"/>`;
      }).join("");
  };
  requestAnimationFrame(draw);
  window.addEventListener("resize", draw);
}

const RENDERERS = { FA: drawFA, CANVAS: drawFA, SCION: drawSections, DES: drawSections, SPLC: drawSPLC, GP: drawGP };

/* ---------- keyboard ------------------------------------------------------- */

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target && event.target.tagName === "TEXTAREA") return;   // writing notes: keys stay in the box
  const empty = cmd.value === "";
  if (event.key === "Escape") {
    if (!drawer.hidden) closeDrawer(); else cmd.value = "";
    return event.preventDefault();
  }
  if (event.key === "Enter") {
    if (!empty) {
      state.history.unshift(cmd.value); state.historyAt = -1;
      const text = cmd.value; cmd.value = ""; runCommand(text);
    } else if (state.nav.length) {
      state.nav[state.cursor.r][state.cursor.c].click();
    }
    return event.preventDefault();
  }
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (arrows[event.key]) {
    if (empty) { moveCursor(...arrows[event.key]); return event.preventDefault(); }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {   // earlier commands
      state.historyAt = Math.max(-1, Math.min(state.history.length - 1, state.historyAt + (event.key === "ArrowUp" ? 1 : -1)));
      cmd.value = state.historyAt < 0 ? "" : state.history[state.historyAt];
      return event.preventDefault();
    }
    return;
  }
  if (document.activeElement !== cmd) cmd.focus();   // typing always goes to the command bar
});

/* ---------- start ---------------------------------------------------------- */

(async function start() {
  try { state.meta = await (await fetch(ONLINE ? "data/meta.json" : "/api/meta")).json(); }
  catch (problem) { view.append(el("div", { class: "error" }, "The data could not be loaded.")); return; }
  // Put the cursor in the command bar, except on a tablet (the keyboard would
  // pop up) and online (a page inside another page may not take focus itself).
  if (!ONLINE && !("ontouchstart" in window)) cmd.focus();
  const parts = decodeURIComponent(location.hash.slice(1)).split("-").filter(Boolean);
  if (parts.length >= 2) runCommand(parts.join(" "));
  else if (state.meta.companies.length === 1) runCommand(`${state.meta.companies[0].ticker} DES`);
  else showHelp();
})();
