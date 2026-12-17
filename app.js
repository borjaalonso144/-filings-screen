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
  chart: { on: false, picked: {} },   // FA and CANVAS: lines drawn as a chart, remembered per screen
  gp: "5Y",                // GP: the span of the price chart
  screen: null, universe: null,   // SCREEN: the filters chosen, and the market-wide table once loaded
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
  if (words[0] === "SCREEN") { state.screen = state.screen || freshScreen(); return showScreen(); }
  if (SCHEMES.includes(words[0].toLowerCase())) return setScheme(words[0].toLowerCase());

  const tickers = state.meta.companies.map((c) => c.ticker);
  const codes = state.meta.functions.map((f) => f.code);
  let ticker = state.ticker, fn = state.fn === "SCREEN" ? null : state.fn, rest = words;   // SCREEN is not about one company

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

/* The lines that add up to a total are written once per company (bundle.sums)
   and referred to by number from each row; inside them, titles, tags and
   line names are numbers into bundle.names, and a weight of 1 is left out.
   This puts everything back the way the local server sends it. */
function unpackSums(bundle) {
  const names = bundle.names || [], sums = bundle.sums || [];
  const unpack = (group) => {
    group.where = names[group.where];
    for (const column of Object.keys(group.where_in || {})) group.where_in[column] = names[group.where_in[column]];
    for (const part of group.parts) {
      if (part.weight === undefined) part.weight = 1;
      if (part.concept !== undefined) { part.concept = names[part.concept]; part.label = names[part.label]; }
      (part.adds_up || []).forEach(unpack);
    }
  };
  restoreFilings(sums, bundle.filings, bundle.sources || []);
  sums.forEach(unpack);
  for (const view of Object.values(bundle.views)) {
    for (const row of (view.result && view.result.rows) || []) {
      if (row.adds_up) row.adds_up = row.adds_up.map((n) => sums[n]);
    }
  }
}

/* A tagged figure is saved as a short list (see pack_sources in
   export_site.py): [tag, unit, filing, end, value, start, breakdown], where
   tag, unit, filing and breakdown are positions in the file's own lists.
   This writes each one out in full again. */
function unpackSources(bundle) {
  const tags = bundle.tags || [], units = bundle.units || [], breakdowns = bundle.breakdowns || [];
  const order = Object.keys(bundle.filings || {});
  bundle.sources = (bundle.sources || []).map((row) => (Array.isArray(row) ? {
    concept: tags[row[0]][0], dims: row.length > 6 ? breakdowns[row[6]] : null, concept_label: tags[row[0]][1],
    unit: units[row[1]], start: row.length > 5 ? row[5] : null, end: row[3], value: row[4], filing: order[row[2]],
  } : row));
}

async function getBundle(ticker) {
  if (!bundles[ticker]) {
    const bundle = await (await fetch(`data/${ticker}.json`)).json();
    unpackSources(bundle);
    restoreFilings(bundle.sources || [], bundle.filings, []);
    restoreFilings(bundle.views, bundle.filings, bundle.sources || []);
    unpackSums(bundle);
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
    // The lines that add up to a total are worked out for the latest-filed figures only.
    for (const row of full.result.rows) { delete row.adds_up; delete row.counts_in; }
    delete full.result.counted;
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
  picker.addEventListener("change", () => load(picker.value, RENDERERS[state.fn] ? state.fn : "DES"));
  nav.replaceChildren(picker, ...state.meta.functions
    .filter((f) => RENDERERS[f.code])
    .map((f) => button(f.code, f.code === state.fn, () => load(state.ticker || picker.value, f.code), f.title)),
    // not about one company: the market-wide table
    button("SCREEN", state.fn === "SCREEN", () => runCommand("SCREEN"), "Find companies across the market by what they report"));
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
  // Two ways to set the panel's width: these buttons, or dragging its left edge.
  children.unshift(el("div", { class: "panel-tools" },
    el("button", { title: "Make the panel wider", "aria-label": "Make the panel wider", onclick: () => stepDrawer(+1) }, "◀ wider"),
    el("button", { title: "Make the panel narrower", "aria-label": "Make the panel narrower", onclick: () => stepDrawer(-1) }, "narrower ▶"),
    el("button", { class: "close", onclick: closeDrawer }, "Close")));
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
function stepDrawer(direction) {
  // a quarter of the screen at a time, so three clicks go from the usual width to nearly full screen
  setDrawerWidth(drawer.getBoundingClientRect().width + direction * Math.max(160, Math.round(window.innerWidth / 4)), true);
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
  // The drag is followed on the whole window, not only on the edge itself:
  // some browsers stop sending moves to a thin element once the pointer has
  // left it. Mouse, pen and touch all arrive as pointer events; where a
  // browser has none, plain mouse and touch events do the same.
  const begin = (x, event) => {
    dragging = true; moved = false; from = x;
    grip.classList.add("dragging"); document.body.classList.add("resizing");
    if (event && event.cancelable) event.preventDefault();             // no text selection, no page scroll
  };
  const move = (x) => {
    if (!dragging) return;
    if (Math.abs(x - from) > 3) moved = true;                          // a click on the edge is not a drag
    if (moved) setDrawerWidth(window.innerWidth - x, false);
  };
  const stop = (x) => {
    if (!dragging) return;
    dragging = false; grip.classList.remove("dragging"); document.body.classList.remove("resizing");
    if (moved) setDrawerWidth(window.innerWidth - (x === null ? window.innerWidth - drawer.getBoundingClientRect().width : x), true);
  };
  if (window.PointerEvent) {
    grip.addEventListener("pointerdown", (event) => {
      if (event.button) return;                                         // left button, finger or pen only
      try { grip.setPointerCapture(event.pointerId); } catch (problem) { /* the window listeners below still follow it */ }
      begin(event.clientX, event);
    });
    window.addEventListener("pointermove", (event) => move(event.clientX));
    window.addEventListener("pointerup", (event) => stop(event.clientX));
    window.addEventListener("pointercancel", () => stop(null));
  } else {
    grip.addEventListener("mousedown", (event) => begin(event.clientX, event));
    window.addEventListener("mousemove", (event) => move(event.clientX));
    window.addEventListener("mouseup", (event) => stop(event.clientX));
    grip.addEventListener("touchstart", (event) => begin(event.touches[0].clientX, event), { passive: false });
    window.addEventListener("touchmove", (event) => { if (dragging) move(event.touches[0].clientX); }, { passive: true });
    window.addEventListener("touchend", () => stop(null));
  }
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


/* ---------- charts ---------------------------------------------------------

   Drawn in the page from the figures already on screen: nothing is fetched
   and nothing is estimated. Money amounts are bars, everything else (%,
   days, multiples, per-share figures) is a line, and figures in different
   units get a chart of their own, each with its own scale, so a margin is
   never squeezed flat under a revenue bar. A missing figure is a gap, not a
   zero. */

const SERIES_COLOURS = ["#e8891d", "#3d9be9", "#3fae5a", "#a56de2", "#e0524d", "#2fb5a8", "#c9b037", "#d66fb0"];
const SVG = "http://www.w3.org/2000/svg";
function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false)
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  return node;
}

function unitFamily(unit) {
  if (isMoney(unit)) return unit;                                   // each currency its own chart
  if (unit === "%" || unit === "points") return "%";
  if (unit && unit.includes("/")) return "per share";
  return unit || "number";
}

/* Round steps for an axis: 1, 2 or 5 times a power of ten. */
function axisTicks(low, high, about) {
  if (low === high) { high = high + Math.abs(high || 1); low = Math.min(0, low); }
  const rough = (high - low) / about, power = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough);
  const ticks = [];
  // from the step at or below the lowest figure to the step at or above the highest: nothing is drawn off the chart
  for (let t = Math.floor(low / step + 1e-9) * step; ; t += step) {
    ticks.push(Math.abs(t) < step * 1e-9 ? 0 : t);
    if (t >= high - step * 1e-9) break;
  }
  return ticks;
}

/* series: [{label, unit, colour, values: [number|null], soft: [bool]}]; labels: one per column. */
function drawSeriesChart(box, labels, series, scale, onRemove) {
  box.replaceChildren();
  if (!series.length) {
    box.append(el("div", { class: "chart-empty" }, "Select the name of a line in the table to draw it here. Select it again to take it off."));
    return;
  }
  const families = [...new Set(series.map((s) => unitFamily(s.unit)))];
  const width = Math.max(560, Math.min(view.clientWidth - 44, Math.max(900, labels.length * 96 + 110)));
  const left = 78, right = 14, top = 12, bottom = 26, height = 230;
  const step = (width - left - right) / labels.length;
  for (const family of families) {
    const own = series.filter((s) => unitFamily(s.unit) === family);
    const bars = isMoney(family) || family === "shares";
    const all = own.flatMap((s) => s.values.filter((v) => v !== null));
    if (!all.length) continue;
    const ticks = axisTicks(Math.min(0, ...all), Math.max(0, ...all), 4);
    const low = ticks[0], high = ticks[ticks.length - 1];
    const y = (v) => top + (height - top - bottom) * (1 - (v - low) / (high - low));
    const show = (v) => (bars ? fmt(v, own[0].unit, isMoney(family) ? scale : 1)
      : family === "%" ? `${Number(v.toFixed(1))}%` : family === "x" ? `${Number(v.toFixed(1))}x` : String(Number(v.toFixed(2))));
    const pane = svg("svg", { class: "chart-pane", width, height, viewBox: `0 0 ${width} ${height}`, role: "img",
      "aria-label": `${own.map((s) => s.label).join(", ")} by period` });
    for (const t of ticks) {
      pane.append(svg("line", { x1: left, x2: width - right, y1: y(t), y2: y(t), class: t === 0 ? "axis zero" : "axis" }),
        svg("text", { x: left - 8, y: y(t) + 4, class: "tick", "text-anchor": "end" }, show(t)));
    }
    const every = Math.ceil(labels.length / Math.max(1, Math.floor((width - left - right) / 92)));
    labels.forEach((label, i) => {
      if (i % every === 0) pane.append(svg("text", { x: left + step * (i + 0.5), y: height - 8, class: "tick", "text-anchor": "middle" }, label));
    });
    own.forEach((s, n) => {
      if (bars) {
        const bar = Math.max(3, Math.min(26, (step * 0.78) / own.length));
        s.values.forEach((v, i) => {
          if (v === null) return;                                    // a gap, not a zero
          const x = left + step * (i + 0.5) - (bar * own.length) / 2 + bar * n;
          pane.append(svg("rect", { x, y: Math.min(y(v), y(0)), width: bar - 1, height: Math.max(1, Math.abs(y(v) - y(0))),
            fill: s.colour, opacity: s.soft[i] ? 0.55 : 1, "stroke-dasharray": s.soft[i] ? "3 2" : null, stroke: s.soft[i] ? s.colour : null },
            svg("title", {}, `${s.label} · ${labels[i]}: ${show(v)}${s.soft[i] ? " (calculated)" : ""}`)));
        });
      } else {
        let path = "", pen = false;
        s.values.forEach((v, i) => {
          if (v === null) { pen = false; return; }
          path += `${pen ? "L" : "M"}${left + step * (i + 0.5)},${y(v)}`; pen = true;
        });
        pane.append(svg("path", { d: path, fill: "none", stroke: s.colour, "stroke-width": 2 }));
        s.values.forEach((v, i) => {
          if (v !== null) pane.append(svg("circle", { cx: left + step * (i + 0.5), cy: y(v), r: 3.5, fill: s.colour },
            svg("title", {}, `${s.label} · ${labels[i]}: ${show(v)}`)));
        });
      }
    });
    const words = { 1: "", 1000: " in thousands", 1000000: " in millions" }[scale] || "";
    const caption = isMoney(family) ? `${family}${words}` : family === "%" ? "per cent" : family === "x" ? "times" : family;
    box.append(el("div", { class: "chart-block" },
      el("div", { class: "chart-legend" }, el("span", { class: "chart-unit" }, caption),
        own.map((s) => el("button", { title: "Take this line off the chart", onclick: () => onRemove(s) },
          el("span", { class: "swatch", style: `background:${s.colour}` }), s.label, " ×"))),
      pane));
  }
}

/* The numbers the table shows for one row, as plain numbers for the chart. */
function plotValues(row, data, pct, grw, base) {
  const number = (text) => (text === null || text === "n.m." ? null : (text.startsWith("(") ? -1 : 1) * parseFloat(text.replace(/[(),%]/g, "")));
  return row.cells.map((cell, i) => {
    if (cell.kind === "blank") return null;
    if (pct) return number(percentOf(row, cell, base.cells[i]));
    if (grw) return number(changeFrom(cell, (row.year_earlier || [])[i]));
    return shown(row, cell.value, cell);
  });
}

/* GP: the weekly closes as a line, with a mark on each reporting day. */
function drawGP(data) {
  if (data.blank) { view.append(el("div", { class: "section" }, el("div", { class: "empty" }, `— ${data.reason}`))); return; }
  const spans = [["1Y", 1], ["3Y", 3], ["5Y", 5], ["ALL", 99]];
  const chosen = state.gp || "5Y";
  context.append(el("div", { class: "group" }, el("span", {}, "Span"),
    spans.map(([name]) => button(name, name === chosen, () => { state.gp = name; load(state.ticker, "GP"); }))));
  const last = data.closes[data.closes.length - 1][0];
  const years = spans.find(([name]) => name === chosen)[1];
  const from = `${Number(last.slice(0, 4)) - years}${last.slice(4)}`;
  const closes = data.closes.filter(([d]) => d >= from);
  const box = el("div", { class: "chart", id: "chart" });
  view.append(el("div", { class: "section" }, el("h2", {}, `Share price, ${data.currency || ""} per share, weekly closes`), box,
    el("div", { class: "section-note" }, `${data.note} Source: ${data.source || "price source"}, downloaded ${day(data.retrieved)}.`
      + (data.splits.length ? ` Share splits in the period: ${data.splits.map(([d, r]) => `${day(d)} (${r} for 1)`).join(", ")}.` : ""))));
  // as wide as the section it sits in, so nothing is drawn and then shrunk
  const width = Math.max(560, Math.min(view.clientWidth - 60, 1080)), height = 420, left = 70, right = 16, top = 14, bottom = 44;
  const time = (d) => Date.parse(d), t0 = time(closes[0][0]), t1 = time(last);
  const x = (d) => left + (width - left - right) * ((time(d) - t0) / Math.max(1, t1 - t0));
  const values = closes.map(([, c]) => c);
  const ticks = axisTicks(Math.min(...values) * 0.97, Math.max(...values), 5).filter((t) => t >= 0);
  const low = ticks[0], high = ticks[ticks.length - 1];
  const y = (v) => top + (height - top - bottom) * (1 - (v - low) / (high - low));
  const pane = svg("svg", { class: "chart-pane", width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": "Share price by week" });
  for (const t of ticks) pane.append(svg("line", { x1: left, x2: width - right, y1: y(t), y2: y(t), class: "axis" }),
    svg("text", { x: left - 8, y: y(t) + 4, class: "tick", "text-anchor": "end" }, String(Number(t.toFixed(2)))));
  for (let year = Number(closes[0][0].slice(0, 4)) + 1; year <= Number(last.slice(0, 4)); year++) {
    const at = x(`${year}-01-01`);
    pane.append(svg("line", { x1: at, x2: at, y1: top, y2: height - bottom, class: "axis" }),
      svg("text", { x: at + 4, y: height - bottom + 14, class: "tick" }, String(year)));
  }
  pane.append(svg("path", { d: closes.map(([d, c], i) => `${i ? "L" : "M"}${x(d).toFixed(1)},${y(c).toFixed(1)}`).join(""),
    fill: "none", stroke: SERIES_COLOURS[0], "stroke-width": 1.8 }));
  // each reporting day: a mark under the line; results announcements stand taller
  for (const event of data.events.filter((e) => e.date >= closes[0][0])) {
    const results = event.what.startsWith("Results");
    pane.append(svg("line", { x1: x(event.date), x2: x(event.date), y1: height - bottom + (results ? 18 : 22), y2: height - bottom + 30,
      stroke: results ? SERIES_COLOURS[1] : "currentColor", "stroke-width": results ? 2 : 1, class: "event" },
      svg("title", {}, `${day(event.date)}: ${event.what}`)));
  }
  // the pointer reads the week under it
  const read = svg("text", { x: left + 6, y: top + 12, class: "tick readout" }, `${day(last)}: ${values[values.length - 1]}`);
  const guide = svg("line", { y1: top, y2: height - bottom, class: "axis zero", visibility: "hidden" });
  pane.append(guide, read);
  pane.addEventListener("pointermove", (event) => {
    const at = (event.clientX - pane.getBoundingClientRect().left) * (width / pane.getBoundingClientRect().width);
    let best = closes[0];
    for (const point of closes) if (Math.abs(x(point[0]) - at) < Math.abs(x(best[0]) - at)) best = point;
    guide.setAttribute("x1", x(best[0])); guide.setAttribute("x2", x(best[0])); guide.setAttribute("visibility", "visible");
    const near = data.events.filter((e) => Math.abs(time(e.date) - time(best[0])) <= 4 * 86400000).map((e) => e.what);
    read.textContent = `week to ${day(best[0])}: ${best[1]}${near.length ? "  ·  " + near.join("; ") : ""}`;
  });
  box.append(pane, el("div", { class: "chart-legend" },
    el("span", {}, el("span", { class: "swatch", style: `background:${SERIES_COLOURS[1]}` }), "results announced"),
    el("span", {}, el("span", { class: "swatch thin" }), "annual or interim report filed"),
    el("span", { class: "chart-unit" }, "move the pointer over the chart to read a week")));
}


/* ---------- SCREEN: finding companies ---------------------------------------

   One table of every listed company that reports to the SEC under US rules
   in dollars (fetch_screen.py), filtered and sorted here in the page. Each
   figure is the one the company tagged in its annual report; the ratios are
   plain arithmetic on two of them and say so. No prices: this finds
   companies by what they report.

   Some figures are only a bound (the row's "notes" say which): borrowings
   that leave out the part due within a year are a floor, cash that includes
   restricted cash is a ceiling, and what is calculated from either is a
   bound too. A filter never treats a bound as the exact amount: see
   screenTest. */

const M = 1e6;
const ratio = (a, b) => (a === null || b === null || !b ? null : (a / b) * 100);
const SCREEN_METRICS = [
  ["revenue", "Revenue", "$m", (r) => r.revenue],
  ["revenue_growth", "Revenue growth", "%", (r) => (r.revenue_prior > 0 && r.revenue !== null ? (r.revenue / r.revenue_prior - 1) * 100 : null)],
  ["gross_margin", "Gross profit / revenue", "%", (r) => (r.revenue > 0 ? ratio(r.gross_profit, r.revenue) : null)],
  ["operating_margin", "Operating income / revenue", "%", (r) => (r.revenue > 0 ? ratio(r.operating_income, r.revenue) : null)],
  ["net_margin", "Net income / revenue", "%", (r) => (r.revenue > 0 ? ratio(r.net_income, r.revenue) : null)],
  ["net_income", "Net income", "$m", (r) => r.net_income],
  ["net_income_growth", "Net income growth", "%", (r) => (r.net_income_prior > 0 && r.net_income !== null ? (r.net_income / r.net_income_prior - 1) * 100 : null)],
  ["operating_cash_flow", "Operating cash flow", "$m", (r) => r.operating_cash_flow],
  ["cash_conversion", "Operating cash flow / net income", "%", (r) => (r.net_income > 0 ? ratio(r.operating_cash_flow, r.net_income) : null)],
  // capital expenditure is cash paid out, a positive amount (fetch_screen.py); a negative one is never subtracted
  ["free_cash_flow", "Operating cash flow less capital expenditure", "$m",
    (r) => (r.operating_cash_flow === null || r.capital_expenditure === null || r.capital_expenditure < 0 ? null : r.operating_cash_flow - r.capital_expenditure)],
  ["fcf_margin", "Free cash flow / revenue", "%",
    (r) => (r.revenue > 0 && r.operating_cash_flow !== null && r.capital_expenditure !== null && r.capital_expenditure >= 0
      ? ((r.operating_cash_flow - r.capital_expenditure) / r.revenue) * 100 : null)],
  ["assets", "Total assets", "$m", (r) => r.assets],
  ["equity", "Shareholders' equity", "$m", (r) => r.equity],
  ["roe", "Net income / equity", "%", (r) => (r.equity > 0 ? ratio(r.net_income, r.equity) : null)],
  ["cash", "Cash", "$m", (r) => r.cash],
  ["debt", "Borrowings on the balance sheet", "$m", (r) => r.debt],
  ["net_cash", "Cash less borrowings", "$m", (r) => (r.cash === null || r.debt === null ? null : r.cash - r.debt)],
  ["net_cash_share", "Cash less borrowings / total assets", "%", (r) => (r.assets > 0 && r.cash !== null && r.debt !== null ? ((r.cash - r.debt) / r.assets) * 100 : null)],
  ["liabilities_share", "Liabilities / total assets", "%", (r) => (r.assets > 0 ? ratio(r.liabilities, r.assets) : null)],
];
const SCREEN_SHOWN = ["revenue", "revenue_growth", "gross_margin", "operating_margin", "net_margin", "free_cash_flow", "net_cash", "roe"];
// the stored figures each measure is made of: a note on one of them (why it is a bound, or empty) belongs to the measure too
const SCREEN_USES = {
  revenue: ["revenue"], revenue_growth: ["revenue", "revenue_prior"], gross_margin: ["gross_profit", "revenue"],
  operating_margin: ["operating_income", "revenue"], net_margin: ["net_income", "revenue"], net_income: ["net_income"],
  net_income_growth: ["net_income", "net_income_prior"], operating_cash_flow: ["operating_cash_flow"],
  cash_conversion: ["operating_cash_flow", "net_income"], free_cash_flow: ["operating_cash_flow", "capital_expenditure"],
  fcf_margin: ["operating_cash_flow", "capital_expenditure", "revenue"], assets: ["assets"], equity: ["equity"],
  roe: ["net_income", "equity"], cash: ["cash"], debt: ["debt"], net_cash: ["cash", "debt"],
  net_cash_share: ["cash", "debt", "assets"], liabilities_share: ["liabilities", "assets"],
};
const PARTIAL_DEBT = "At least this much. The balance sheet prints long-term debt without its current portion and no line for borrowings due within a year. "
  + "If part of the debt falls due within a year, it is inside another line and only a note gives it; the notes are not in this table. "
  + "So borrowings may be higher than shown, and cash less borrowings lower.";
const SCREEN_ROWS = 300;

/* The note the table keeps on one stored figure of a company ("floor", "ceiling", or why it is empty), or null. */
function screenNote(r, field) {
  return (r.notes && r.notes[field]) || (field === "debt" && r.debt_partial ? "floor" : null);
}

/* Is a measure of a company only a bound? "min": the true amount is this or more; "max": this or less; null: exact.
   Borrowings marked as a floor are a "min" (the table has three reasons for one: "floor", the part due within a year is
   not on the sheet; "floor_other", another line that reads as money borrowed is not in the sum; "floor_secured", the
   sheet prints repurchase agreements or securitised borrowings, which are left out on purpose). Cash marked as a
   ceiling is a "max". Cash less borrowings (and its share of total assets, which are positive) is a "max" when either
   holds: less cash or more debt only lowers it. No other measure uses cash or borrowings. */
function screenBound(id, r) {
  const floorDebt = /^floor/.test(screenNote(r, "debt") || ""), ceilingCash = screenNote(r, "cash") === "ceiling";
  if (id === "debt") return floorDebt ? "min" : null;
  if (id === "cash") return ceilingCash ? "max" : null;
  if (id === "net_cash" || id === "net_cash_share") return floorDebt || ceilingCash ? "max" : null;
  return null;
}

/* Does a figure meet a filter's limits (low and high, either may be null)? "yes", "no", or "unknown" when the figure
   is only a bound and the limits cannot be decided from it:
     a floor (the true amount is v or more) meets "at least low" when v itself does, and never meets an upper limit;
     a ceiling (v or less) meets "at most high" when v itself does, and never meets a lower limit.
   A bound already on the wrong side (a floor above the upper limit, a ceiling below the lower one) is a plain "no".
   So is everything when the lower limit is above the upper one: no amount is in such a range. */
function screenTest(v, bound, low, high) {
  if (v === null || v === undefined) return "no";
  if (low !== null && high !== null && low > high) return "no";
  if (!bound) return (low === null || v >= low) && (high === null || v <= high) ? "yes" : "no";
  if (bound === "min") {
    if (high !== null && v > high) return "no";
    return high === null && v >= low ? "yes" : "unknown";
  }
  if (low !== null && v < low) return "no";
  return low === null && v <= high ? "yes" : "unknown";
}

function screenNumber(text) {
  const plain = String(text === null || text === undefined ? "" : text).replace(/,/g, "").trim();
  return plain === "" || isNaN(Number(plain)) ? null : Number(plain);
}

/* What is wrong with the limits as typed, in words, one line each (an empty list when nothing is): a limit that is not a
   number is not applied, and the page must say so rather than show every company as if it had passed; a limit typed
   beside no measure filters nothing; "6.000" is six, not six thousand (a point is the decimal mark here). */
function screenLimitProblems(filters) {
  const said = [];
  for (const f of filters) {
    for (const [text, which] of [[f.min, "lower"], [f.max, "upper"]]) {
      const typed = String(text === null || text === undefined ? "" : text).trim();
      if (typed === "") continue;
      if (!f.metric) said.push(`The ${which} limit "${typed}" has no measure chosen beside it, so it filters nothing.`);
      else if (screenNumber(typed) === null) said.push(`"${typed}" is not a number, so that ${which} limit is NOT applied. Type a plain number in USD millions or per cent: 500, 1,000, -25.5.`);
      else if (/^-?\d{1,3}(\.\d{3})+$/.test(typed)) said.push(`"${typed}" is read as ${screenNumber(typed)} (a point is the decimal mark). For thousands write ${typed.replace(/\./g, "")} or ${typed.replace(/\./g, ",")}.`);
    }
  }
  return said;
}

/* USD millions as the SCREEN table prints them: whole millions from 1,000 up, one decimal below that and three below 10,
   so that a company with 1.15 million dollars of cash reads 1.152 and not 1 (and 0.4 million not 0). */
function screenMoney(v) {
  const size = Math.abs(v), digits = size === 0 || size >= 1000 ? 0 : size >= 10 ? 1 : 3;
  const text = size.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return v < 0 ? `(${text})` : text;
}

/* A measure of a company as the table shows it: USD millions or per cent, null when it cannot be worked out. */
function screenValue(m, r) {
  const v = m[3](r);
  return v === null || v === undefined || !isFinite(v) ? null : m[2] === "$m" ? v / M : v;
}

/* The companies that meet every filter, and how many were left out because a figure is only a bound.
   records: the table's rows; filters: [{metric, min, max}] as typed (USD millions or per cent).
   A company with no figure for a measure is left out: its answer is unknown, not zero. A company whose figure is a
   bound that cannot be placed against the limits is left out too, and counted, so that it does not vanish unseen. */
function screenFind(records, filters) {
  const active = [];
  for (const f of filters) {
    const m = f.metric && SCREEN_METRICS.find((x) => x[0] === f.metric), low = screenNumber(f.min), high = screenNumber(f.max);
    if (m && (low !== null || high !== null)) active.push({ m, low, high });
  }
  const found = [], undecided = [];
  for (const r of records) {
    let verdict = "yes";
    for (const f of active) {
      const one = screenTest(screenValue(f.m, r), screenBound(f.m[0], r), f.low, f.high);
      if (one === "no") { verdict = "no"; break; }
      if (one === "unknown") verdict = "unknown";
    }
    if (verdict === "yes") found.push(r);
    else if (verdict === "unknown") undecided.push(r);
  }
  return { found, undecided };
}

async function showScreen() {
  state.fn = "SCREEN";
  closeDrawer(); view.replaceChildren(); context.replaceChildren(); state.nav = []; state.cursor = { r: 0, c: 0 };
  location.hash = "SCREEN"; drawNav();
  $("where").replaceChildren(el("b", {}, "SCREEN"), " Find companies by what they report");
  if (!state.universe) {
    view.append(el("div", { class: "section" }, el("div", { class: "empty" }, "Loading the market-wide table…")));
    try {
      const raw = await (await fetch(ONLINE ? "data/screen.json" : "/api/screen")).json();
      if (raw.error) { view.replaceChildren(el("div", { class: "error" }, raw.error)); return; }
      raw.records = raw.rows.map((row) => Object.fromEntries(raw.fields.map((f, i) => [f, row[i] === undefined ? null : row[i]])));
      state.universe = raw;
    } catch (problem) {
      view.replaceChildren(el("div", { class: "error" }, ONLINE ? "The market-wide table is not part of this copy."
        : "The market-wide table could not be loaded. Run: python3 fetch_screen.py")); return;
    }
  }
  drawScreen();
}

/* What the table says about a note's code ("floor", "split" ...), in words. */
function screenReason(code) {
  const codes = (state.universe && state.universe.codes) || {};
  return codes[code] || (code === "floor" ? PARTIAL_DEBT : `Note in the table: ${code}.`);
}

/* The notes that bear on one measure of a company, in words: why it is a bound, or why there is no figure. */
function screenWhy(id, r) {
  const seen = [];
  for (const field of SCREEN_USES[id] || []) {
    const code = screenNote(r, field);
    if (code && !seen.includes(code)) seen.push(code);
  }
  return seen.map(screenReason).join(" ");
}

function drawScreen() {
  const data = state.universe, s = state.screen;
  const metric = (id) => SCREEN_METRICS.find((m) => m[0] === id);
  const stored = new Set(state.meta.companies.map((c) => c.ticker));
  view.replaceChildren(); state.nav = [];
  const industries = {};
  for (const r of data.records) if (r.sic) industries[r.sic] = (industries[r.sic] || 0) + 1;
  const again = () => { drawScreen(); };
  // Everywhere else on the page a key pressed goes to the command bar. In the boxes of this form it stays in the box
  // (otherwise a limit could not be typed), and Enter applies what was typed.
  const keepKeys = (node) => {
    node.addEventListener("keydown", (event) => { event.stopPropagation(); if (event.key === "Enter" && node.tagName === "INPUT") node.blur(); });
    return node;
  };
  const input = (value, placeholder, on, width) => {
    const node = keepKeys(el("input", { type: "text", value: value ?? "", placeholder, style: `width:${width || 90}px` }));
    node.addEventListener("change", () => { on(node.value.trim()); again(); });
    return node;
  };
  const select = (value, options, on) => {
    const node = keepKeys(el("select", {}, options.map(([v, text]) => el("option", { value: v, selected: v === value ? "" : null }, text))));
    node.addEventListener("change", () => { on(node.value); again(); });
    return node;
  };
  const metricOptions = [["", "—"]].concat(SCREEN_METRICS.map((m) => [m[0], `${m[1]} (${m[2]})`]));
  const storedBox = keepKeys(el("input", { type: "checkbox" }));
  storedBox.checked = s.stored;
  storedBox.addEventListener("change", () => { s.stored = storedBox.checked; again(); });
  const form = el("div", { class: "screen-form" },
    el("label", {}, "Name or ticker ", input(s.q, "any", (v) => { s.q = v; }, 150)),
    el("label", {}, "Industry ", select(s.sic, [["", `all ${Object.keys(industries).length} industries`]].concat(
      Object.keys(industries).sort((a, b) => (data.industries[a] || a).localeCompare(data.industries[b] || b))
        .map((code) => [code, `${data.industries[code] || "code " + code} (${industries[code]})`])), (v) => { s.sic = v; })),
    el("label", {}, storedBox, " only companies stored in the tool"),
    s.filters.map((f, i) => el("div", { class: "screen-filter" },
      select(f.metric, metricOptions, (v) => { f.metric = v; }),
      " from ", input(f.min, "no lower limit", (v) => { f.min = v; }),
      " to ", input(f.max, "no upper limit", (v) => { f.max = v; }),
      f.metric ? el("span", { class: "dim" }, metric(f.metric)[2] === "%" ? " per cent" : " USD millions") : null)),
    el("div", { class: "screen-filter" }, "Sort by ", select(s.sort, SCREEN_METRICS.map((m) => [m[0], m[1]]), (v) => { s.sort = v; }),
      " ", select(s.desc ? "d" : "a", [["d", "largest first"], ["a", "smallest first"]], (v) => { s.desc = v === "d"; }),
      " ", el("button", { onclick: () => { state.screen = freshScreen(); again(); } }, "Clear")));
  const value = screenValue;
  const q = s.q.toUpperCase();
  const named = data.records.filter((r) => (!q || r.ticker === q || (r.name || "").toUpperCase().includes(q) || (q.length <= 5 && (r.ticker || "").startsWith(q)))
    && (!s.sic || r.sic === s.sic) && (!s.stored || stored.has(r.ticker)));
  const { found, undecided } = screenFind(named, s.filters);
  const limitProblems = screenLimitProblems(s.filters);
  const by = metric(s.sort);
  // a bound is sorted by the amount it gives, and keeps its mark in the table
  found.sort((a, b) => { const x = value(by, a), y = value(by, b); return x === null ? 1 : y === null ? -1 : s.desc ? y - x : x - y; });
  const columns = [...new Set(SCREEN_SHOWN.concat(s.sort, s.filters.map((f) => f.metric).filter(Boolean)))].map(metric);
  // companies a filter could not place because their figure is only a bound: counted in the count line, and named above the table
  const leftOut = undecided.length
    ? `${undecided.length.toLocaleString("en-US")} ${undecided.length === 1 ? "company is" : "companies are"} left out of this result because the figure `
      + "filtered on is only a bound (≥ or ≤), so it cannot be said whether the limit is met: "
      + `${undecided.slice(0, 12).map((r) => r.ticker).join(", ")}${undecided.length > 12 ? ", …" : ""}. They are not counted as failing it.`
    : "";
  const head = el("tr", {}, el("th", { class: "label" }, `${found.length.toLocaleString("en-US")} of ${data.records.length.toLocaleString("en-US")} companies`,
    el("span", { class: "detail" }, found.length > SCREEN_ROWS ? `the first ${SCREEN_ROWS} shown: narrow the search to see the rest` : "all shown"),
    leftOut ? el("span", { class: "detail" }, `${undecided.length.toLocaleString("en-US")} more left out: a bound, not an amount`) : null),
    el("th", { class: "period" }, "Industry"), el("th", { class: "period" }, "Year ended"),
    columns.map((m) => el("th", { class: m[0] === s.sort ? "period sorted" : "period", title: `Sort by ${m[1]}` ,
      onclick: () => { if (s.sort === m[0]) s.desc = !s.desc; else { s.sort = m[0]; s.desc = true; } again(); } },
      el("span", { class: "top" }, m[1]), m[2] === "%" ? "%" : "USD m", m[0] === s.sort ? (s.desc ? " ▼" : " ▲") : "")));
  const body = el("tbody");
  for (const r of found.slice(0, SCREEN_ROWS)) {
    const tr = el("tr", { class: stored.has(r.ticker) ? "stored" : "" },
      el("th", { class: "label", title: r.name }, el("b", {}, r.ticker), `  ${r.name}`),
      el("td", { class: "text", title: data.industries[r.sic] || "" }, (data.industries[r.sic] || r.sic || "—").slice(0, 34)),
      el("td", { class: "text" }, day(r.year_end)),
      columns.map((m) => { const v = value(m, r);
        // a figure that is only a bound says so (≥ a floor, ≤ a ceiling); an empty one says why where the table knows
        const bound = v === null ? null : screenBound(m[0], r);
        return el("td", { class: v === null ? "blank" : m[2] === "%" || ["free_cash_flow", "net_cash"].includes(m[0]) ? "derived" : "reported",
                          title: v === null || bound ? screenWhy(m[0], r) : "" },
          v === null ? "—" : (bound === "min" ? "≥ " : bound === "max" ? "≤ " : "") + (m[2] === "%" ? fmt(v, "%") : screenMoney(v))); }));
    tr.addEventListener("click", () => { focusCell(tr.firstChild); showScreenCompany(r, value); });
    body.append(tr); state.nav.push([tr.firstChild]);
  }
  view.append(el("div", { class: "notice plain" }, `${data.about} Built ${day(data.built)}. Ratios are arithmetic on two of those figures (shown in italics). `
    + "A company with no figure for a measure you filter on is left out, not counted as zero. A figure marked ≥ or ≤ is a bound, not the amount: "
    + "it passes a lower limit only as a ≥, an upper limit only as a ≤, and the count line says how many companies were left out for that reason. "
    + "No prices here: this finds companies by what they report."),
    form, limitProblems.length ? el("div", { class: "error", id: "screen-limit-problems" }, limitProblems.join(" ")) : null,
    leftOut ? el("div", { class: "screen-form", id: "screen-left-out" }, leftOut) : null,
    el("table", { class: "grid screen" }, el("thead", {}, head), body));
}

function freshScreen() {
  return { q: "", sic: "", stored: false, sort: "revenue", desc: true,
           filters: [{ metric: "", min: "", max: "" }, { metric: "", min: "", max: "" }, { metric: "", min: "", max: "" }] };
}

function showScreenCompany(r, value) {
  const data = state.universe, isStored = state.meta.companies.some((c) => c.ticker === r.ticker);
  const folder = `https://www.sec.gov/Archives/edgar/data/${r.cik}/${String(r.accn || "").replace(/-/g, "")}/`;
  const list = el("dl", {});
  for (const m of SCREEN_METRICS) {
    const v = value(m, r);
    const bound = v === null ? null : screenBound(m[0], r);
    const why = v === null || bound ? screenWhy(m[0], r) : "";
    list.append(el("dt", {}, m[1]), el("dd", { class: v === null ? "dim" : "", title: why },
      v === null ? (why ? "no figure: see the notes below" : "not tagged, or cannot be calculated")
        : (bound === "min" ? "at least " : bound === "max" ? "at most " : "") + (m[2] === "%" ? fmt(v, "%") : `${screenMoney(v)} USD m`)));
  }
  // every note the table keeps on this company's figures, in words: one line for each reason, naming the figures it bears on
  const fields = Object.keys(r.notes || {});
  if (r.debt_partial && !fields.includes("debt")) fields.push("debt");      // a table written before the notes column
  const named = { debt: "borrowings", revenue_prior: "revenue the year before", net_income_prior: "net income the year before", assets: "total assets",
                  assets_prior: "total assets the year before", equity: "shareholders' equity" };
  const byReason = new Map();
  for (const field of fields) {
    const code = screenNote(r, field);
    byReason.set(code, (byReason.get(code) || []).concat(named[field] || field.replace(/_/g, " ")));
  }
  const notes = [...byReason].map(([code, about]) => {
    const names = about.join(", ");
    return el("div", { class: "sub" }, el("b", {}, `${names.charAt(0).toUpperCase()}${names.slice(1)}: `), screenReason(code));
  });
  openDrawer(el("h3", {}, `${r.ticker}  ${r.name}`),
    el("div", { class: "sub" }, `${data.industries[r.sic] || "industry code " + (r.sic || "not given")} · ${r.exchange || "exchange not given"} · ${r.place || ""}`),
    el("div", { class: "big" }, `Fiscal year ended ${day(r.year_end)}`),
    el("div", { class: "sub" }, "The SEC's file gives the month end nearest the company's own year end."),
    isStored ? el("div", { class: "links" }, el("a", { href: "#", onclick: (e) => { e.preventDefault(); load(r.ticker, "DES"); } }, `Open ${r.ticker} in the tool`))
      : el("div", { class: "sub" }, `Not stored in the tool. To add it: python3 fetch.py ${r.ticker}`),
    el("h4", {}, "As reported, and calculated from it"), list,
    notes.length ? [el("h4", {}, "Notes on these figures"), notes] : null,
    el("h4", {}, "Source"),
    el("div", {}, "Every amount is from one filing, the annual report linked below: the figure on the face of its statements, "
      + "for the company as a whole, as the SEC publishes it for all companies. The year before is that report's own comparative column. "
      + "A later restatement is not in it. Cash is one line of the balance sheet, its line for cash and cash equivalents; the closing balance "
      + "of the cash flow statement is not used in its place, because it adds restricted cash. Capital expenditure is cash paid for property and equipment. "
      + "Borrowings are every borrowing line on the face of the balance sheet, added up "
      + "(short-term borrowings, commercial paper, the part of long-term debt due within a year, long-term debt). "
      + "Where a company uses one of several usual tags, the first it has on its statements is taken: "
      + Object.entries(data.tags).map(([field, tags]) => `${field.replace(/_/g, " ")}: ${tags.join(", ")}`).join("; ") + "."),
    el("div", { class: "links" }, link(folder, "The annual report's folder on sec.gov"),
      link(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${r.cik}&type=10-K`, "All its annual reports")));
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
    el("div", { class: "group" }, button("COPY", false, copyTable, "Copy this table, to paste into a spreadsheet"),
      button("CHART", state.chart.on, () => { state.chart.on = !state.chart.on; load(state.ticker, "CANVAS"); },
        "Draw lines of this table as a chart: select a line's name to add it or take it off")),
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
    el("div", { class: "group" }, button("COPY", false, copyTable, "Copy this table, to paste into a spreadsheet"),
      button("CHART", state.chart.on, () => { state.chart.on = !state.chart.on; load(state.ticker, "FA"); },
        "Draw lines of this table as a chart: select a line's name to add it or take it off")),
  ];
  context.append(...groups.filter(Boolean));
  if (!canvas) f.basis = data.basis === "ytd" ? "YTD" : data.basis === "quarter" ? "QTR" : f.basis;

  const head = el("tr", {}, el("th", { class: "label" },
    data.statement.title, el("span", { class: "detail" },
      pct ? `% of ${base.label}, calculated from two reported figures`
        : grw ? "Change from the same period a year earlier, calculated" : unitsNote(data))));
  if (!canvas && f.show === "PCT" && !base.available) view.append(el("div", { class: "notice" }, base.reason));
  if (data.notice) view.append(el("div", { class: "notice" }, data.notice));     // (a canvas shown by fiscal year because the company files no interim reports)
  for (const col of data.columns) {
    const h = col.header;
    const th = el("th", { class: "period", title: "Select to see how this period is defined" },
      el("span", { class: "top" }, h.top), h.bottom, el("span", { class: "detail" }, h.detail || " "));
    th.addEventListener("click", () => showPeriod(col, data));
    head.append(th);
  }
  // CHART: the lines picked on this screen, drawn above the table from the same figures.
  const charting = state.chart.on;
  const chartKey = canvas ? `CANVAS/${data.view}` : `FA/${data.statement.id}/${data.view}`;
  const rowKey = (row) => `${row.label}|${row.dims ? JSON.stringify(row.dims) : ""}`;
  const numeric = (row) => row.cells.some((cell) => cell.kind !== "blank");
  if (charting && !state.chart.picked[chartKey]) {
    // to begin with: the line percentages are taken of (revenue, total assets), and the first total after it
    const lines = data.rows.filter((row) => !row.heading && numeric(row));
    const first = lines.find((row) => base.available && row.concepts && row.concepts.includes(base.concept)) || lines[0];
    const second = lines.find((row) => row !== first && row.total && isMoney((row.cells.find((c) => c.kind !== "blank") || {}).unit));
    state.chart.picked[chartKey] = [first, second].filter(Boolean).map(rowKey);
  }
  const picked = charting ? state.chart.picked[chartKey] : [];
  const chartBox = charting ? el("div", { class: "chart", id: "chart" }) : null;
  const redraw = () => {
    const labels = data.columns.map((col) => col.header.bottom.replace(/^(ended|at) /, ""));
    const series = picked.map((key, n) => {
      const row = data.rows.find((r) => !r.heading && rowKey(r) === key);
      if (!row) return null;
      const unit = (pct || grw) ? "%" : (row.cells.find((cell) => cell.kind !== "blank") || {}).unit;
      return { key, label: row.label, unit, colour: SERIES_COLOURS[n % SERIES_COLOURS.length],
               values: plotValues(row, data, pct, grw, base), soft: row.cells.map((cell) => cell.kind === "derived" || pct || grw) };
    }).filter(Boolean);
    drawSeriesChart(chartBox, labels, series, data.scale, (s) => toggle(s.key));
    body.querySelectorAll("tr[data-key]").forEach((tr) => {
      const at = picked.indexOf(tr.dataset.key);
      tr.classList.toggle("charted", at >= 0);
      tr.style.setProperty("--series", at >= 0 ? SERIES_COLOURS[at % SERIES_COLOURS.length] : "transparent");
    });
  };
  const toggle = (key) => {
    const at = picked.indexOf(key);
    if (at >= 0) picked.splice(at, 1); else if (picked.length < SERIES_COLOURS.length) picked.push(key);
    else say(`At most ${SERIES_COLOURS.length} lines at a time: take one off first.`);
    redraw();
  };
  if (charting) view.append(chartBox);
  state.cellNodes = new Map();          // each row's cells on screen, so a part of a sum can be opened from the panel
  if (!data.counted) {
    // the other way round: for each line, the totals of this statement it counts toward
    data.counted = true;
    data.rows.forEach((row, at) => (row.adds_up || []).forEach((group) => {
      if (group.on_statement) group.parts.forEach((part) => {
        const line = part.row === undefined ? null : data.rows[part.row];
        if (line) (line.counts_in = line.counts_in || []).push({ row: at, weight: part.weight, columns: group.columns });
      });
    }));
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
         row.read_from && row.read_from.how === "line" && `Read from the company's own statements, filing by filing, as FA reads them: ${row.read_from.lines.map((l) => `"${l.label}" (${l.title || l.statement})`).join("; ")}`,
         row.read_from && row.read_from.how === "notes" && "ⁿ Not a line of the company's statements under these tags: the figures are as tagged in the notes of the filings, and are not used in any subtraction.",
         row.read_from && row.read_from.how === "balance sheet" && "Read from one filing's balance sheet per date: its own borrowing lines, added up. Select a figure to see the lines.",
         row.by_printed_name && `None of the usual tags has a figure, so this is the line of the company's own statement named "${row.by_printed_name}", under the company's own tag.`,
         row.mixed_tags && `‡ The figures in this row come from more than one tag (${row.mixed_tags.join(", ")}). They may not mean exactly the same thing in every period: select a figure to see its tag.`].filter(Boolean)
      : [row.label, `Tag: ${row.concepts.join("  |  earlier tag: ")}`];
    if (row.dims) about.push(`Breakdown: ${Object.entries(row.dims).map(([a, m]) => `${a} = ${m}`).join(", ")}`);
    if (row.label_filing) about.push(`Line name from the ${row.label_filing.form} filed ${day(row.label_filing.filed)}`);
    if (row.label_tagged) about.push(`Name as printed on the page. The filing's label file calls this line: ${row.label_tagged}`);
    if (!row.in_latest) about.push("This line is not in the newest filing.");
    if (row.negated) about.push("Shown with the sign reversed, as on the printed statement.");
    if (row.adds_up) about.push("Σ The filing sets out which lines add up to this one: select a figure to see them.");
    const tr = el("tr", { class: row.total ? "total" : "" },
      // a line for two classes at once has a long name whose end tells the lines apart: let it wrap
      el("th", { class: (row.dims && Object.keys(row.dims).length > 1 ? "label wrap" : "label") + (row.adds_up ? " sums" : ""), title: about.join("\n"),
                 style: `padding-left:${14 + 14 * row.indent}px` },
         row.label, !row.in_latest && el("span", { class: "old", title: "Not in the newest filing" }, " †"),
         row.mixed_tags && el("span", { class: "old" }, " ‡"),
         canvas && row.read_from && row.read_from.how === "notes" && el("span", { class: "old", title: "From the notes, not a line of the statements" }, " ⁿ"),
         // the canvas uses one standard name per line; under it, the filing's own name for the line it found
         canvas && row.company_label && row.company_label !== row.label && el("span", { class: "filing-name" }, `filing: ${row.company_label}`),
         canvas && row.none_tagged && el("span", { class: "filing-name" },
           row.calculated ? "not calculated: an input is missing (select a cell to see which)" : "no tagged figure in this company's filings")));
    const navRow = [];
    row.cells.forEach((cell, i) => {
      const share = pct ? percentOf(row, cell, base.cells[i]) : grw ? changeFrom(cell, (row.year_earlier || [])[i]) : null;
      const text = cell.kind === "blank" ? "—" : (pct || grw) ? (share === null ? "—" : share) : fmt(shown(row, cell.value, cell), cell.unit, data.scale);
      const before = grw ? (row.year_earlier || [])[i] : null;
      const why = pct ? ((base.cells[i] && base.cells[i].kind === "blank" && /^The base/.test(base.cells[i].reason || "") && base.cells[i].reason)
                         || "Not a money amount, or the base figure is missing for this period")
        : (before && before.kind === "blank" && /^Not compared/.test(before.reason || "") ? before.reason
           : "The same period a year earlier is not on file for this line");
      const td = el("td", {
        class: [(pct || grw) && text !== "—" ? "pct" : cell.kind, cell.restated ? "changed" : "",
                // a figure the filing gives in a note, for a period in which no report printed the line on its statement:
                // the mark is drawn by the style sheet, so a copied table holds the bare number
                cell.from_note && !(pct || grw) ? "noted" : ""].join(" ").trim(),
        title: cell.kind === "blank" ? cell.reason : ((pct || grw) && share === null ? why : cell.from_note ? cell.note : ""),
      }, text);
      td.addEventListener("click", () => { focusCell(td); showCell(row, data.columns[i], cell, data); });
      tr.append(td); navRow.push(td);
    });
    if (charting && numeric(row)) {
      tr.dataset.key = rowKey(row);
      tr.firstChild.classList.add("pick");
      tr.firstChild.addEventListener("click", () => toggle(rowKey(row)));
    }
    body.append(tr); state.nav.push(navRow); state.cellNodes.set(row, navRow);
  }
  view.append(el("table", { class: charting ? "grid charting" : "grid" }, el("thead", {}, head), body));
  if (charting) redraw();
  view.append(el("div", { class: "legend" },
    el("span", {}, "1,234  reported in a filing"),
    el("span", { class: "derived" }, "1,234  derived by subtraction from two reported figures"),
    (canvas || data.rows.some((r) => (r.cells || []).some((c) => c.from_note))) &&
      el("span", {}, "ⁿ1,234  not a line of this statement for that period: given in a note, or on another statement (select it)"),
    el("span", {}, el("span", { class: "dot" }), "filings report different values for this period"),
    el("span", {}, "—  no value: select the cell to see why"),
    !canvas && el("span", {}, "†  line not in the newest filing"),
    !canvas && data.rows.some((row) => row.adds_up) && el("span", {}, "Σ  the filing sets out which lines add up to this one: select a figure to see them"),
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
    el("div", {}, "Sections A to E are figures from the filings. A line the company prints on its income statement, cash flow statement or "
      + "balance sheet is read from that statement, filing by filing, exactly as the FA screen reads it, and shown with the sign the statement prints. "
      + "A figure marked ⁿ is not a line of the statement for that period: the filing gives it in a note, where the same tag can cover something "
      + "narrower or wider, so it is shown but never used in a subtraction. Borrowings are added up from one filing's balance sheet per date. "
      + "Section F is arithmetic on those figures and nothing else: no adjustment, no estimate, no opinion. "
      + "A single quarter marked as derived is a year-to-date figure minus the previous one."));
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
  const share = (shown(row, cell.value, cell) / baseCell.value) * 100;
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
function shown(row, value, cell) {
  // a figure printed the other way round from the rest of its row (canvas) carries its own mark
  const reversed = cell && cell.negated !== undefined ? cell.negated : row.negated;
  return reversed ? -value : value;
}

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
  const parts = [title, el("div", { class: `big ${cell.kind}` }, fmt(shown(row, cell.value, cell), cell.unit, data.scale)),
    el("div", { class: "sub" }, exact(cell.value, cell.unit) + (cell.kind === "derived" ? "  ·  DERIVED, not reported" : "  ·  as tagged")),
    row.negated && el("div", { class: "sub" }, "Shown with the sign reversed, as this line is printed on the statement."),
    // a figure from a note says so first, before anything else about it
    cell.from_note && cell.kind !== "derived" && el("div", { class: "warn" }, "ⁿ " + (cell.note || "Given in a note, not a line of the statement for this period."))];
  const base = data.percent_base, baseCell = base && base.available ? base.cells[data.columns.indexOf(col)] : null;
  const share = baseCell ? percentOf(row, cell, baseCell) : null;
  const earlier = (row.year_earlier || [])[data.columns.indexOf(col)];
  const change = changeFrom(cell, earlier);
  if (change === null && earlier && earlier.kind === "blank" && /^Not compared/.test(earlier.reason || "")) {
    parts.push(el("h4", {}, "Change from a year earlier"), el("div", { class: "sub" }, earlier.reason));
  }
  if (change !== null) {
    parts.push(el("h4", {}, "Change from a year earlier"),
      el("div", {}, `${change}  from ${fmt(shown(row, earlier.value, earlier), earlier.unit, data.scale)} to ${fmt(shown(row, cell.value, cell), cell.unit, data.scale)}`),
      el("div", { class: "sub" }, "Calculated, not reported."
        + (earlier.source ? ` The earlier figure is from the ${earlier.source.filing.form} filed ${day(earlier.source.filing.filed)}.` : " The earlier figure is itself derived.")));
  }
  if (share !== null) {
    parts.push(el("h4", {}, `Share of ${base.label}`),
      el("div", {}, `${share}  =  ${fmt(shown(row, cell.value, cell), cell.unit, data.scale)} ÷ ${fmt(baseCell.value, baseCell.unit, data.scale)}`),
      el("div", { class: "sub" }, `Calculated, not reported. ${base.label} is ${baseCell.kind === "derived" ? "itself calculated from reported figures" : "as tagged"} (${base.concept}).`));
  }

  const at = data.columns.indexOf(col);
  parts.push(sumBlocks(row, cell, at, col, data, { label: row.label, open: () => showCell(row, col, cell, data) }));
  if (data.vintage === "original" && !data.canvas) parts.push(el("div", { class: "sub" },
    "Which lines add up to a total is shown in the LATEST view, for the latest-filed figures."));
  const into = (row.counts_in || []).filter((entry) => entry.columns.includes(at) && data.rows[entry.row]);
  if (into.length) parts.push(el("h4", {}, "Counts toward"), into.map((entry) => el("div", {},
    entry.weight < 0 ? "subtracted in  " : "added in  ", partLink(data.rows[entry.row].label, () => openRowCell(data.rows[entry.row], at)))));

  if (cell.kind === "derived") {
    parts.push(el("h4", {}, "How it was derived"), el("div", {}, cell.formula));
    if (cell.note) parts.push(el("div", { class: cell.from_note ? "warn" : "sub" }, (cell.from_note ? "ⁿ " : "") + cell.note));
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
      const otherTag = cell.history.some((h) => h.concept !== cell.source.concept);
      for (const h of cell.history) {
        table.append(el("tr", { class: h.filing.accn === cell.source.filing.accn ? "chosen" : "" },
          el("td", { class: "num" }, fmt(shown(row, h.value, cell), h.unit, data.scale) + (h.rounded ? " ≈" : "") + (h.elsewhere ? " ◦" : "")),
          el("td", {}, h.filing.form), el("td", {}, `filed ${day(h.filing.filed)}`),
          el("td", {}, h.filing.urls.inline_viewer ? link(h.filing.urls.inline_viewer, "open") : ""),
          otherTag ? el("td", { class: "sub" }, h.concept === cell.source.concept ? "" : `tag: ${h.concept.split(":").pop()}`) : null));
      }
      parts.push(table, el("div", { class: "sub" }, "Highlighted: the filing whose value is shown in the table."
        + (cell.history.some((h) => h.rounded) ? " ≈ marks a filing that gives the figure less exactly than its own statements do, or only rounded; such a figure is not the one shown when another filing states it." : "")
        + (cell.history.some((h) => h.elsewhere) ? " ◦ marks a filing that gives a figure for this date somewhere other than its balance sheet (the opening balance of a cash flow statement, a statement of equity, a note). The table does not use it: the other lines of that balance sheet were not restated with it." : "")
        + (otherTag ? " The company tagged this same printed line differently in some filings; the tag is given where it differs." : "")));
    }
  }
  openDrawer(parts);
}

/* ---------- how a total adds up ---------------------------------------------

   Every filing comes with the company's own statement of which lines add up
   to which total (its calculation file). Where the filing behind a figure
   sets such a sum out, the panel lists its lines with their figures for the
   same period, adds them, and says whether they come to the reported figure.
   Each line can be selected in turn, down to lines that appear only in a
   note. The tool does no adding up of its own beyond that check, and never
   changes a figure to make a sum work. */

function filingOf(cell) {
  // the filing a figure comes from; for a derived figure, that of the figure it starts from
  for (let i = 0; cell && i < 4; i++) {
    if (cell.source) return cell.source.filing;
    cell = (cell.inputs || [])[0];
  }
  return null;
}

function partLink(text, open, title) {
  return el("a", { href: "#", title, onclick: (event) => { event.preventDefault(); open(); } }, text);
}

function openRowCell(row, at) {
  const cells = state.cellNodes && state.cellNodes.get(row);
  if (!cells || !cells[at]) return;
  cells[at].scrollIntoView({ block: "nearest", inline: "nearest" });
  cells[at].click();
}

/* owner: a row of the table, or a part of a sum that is not on the table.
   back: { label, open } of the figure this panel is about.
   Every figure of a sum is the one in the filing that sets the sum out, for
   the same period as the total. For a part that is a row of the table that
   is normally the table's own figure; where it is not (a later filing
   restated the line, or the table reads the line under another tag),
   part.own gives that filing's figure. */
function sumBlocks(owner, shownTotal, at, col, data, back) {
  const sums = (owner.adds_up || []).filter((group) => group.columns.includes(at));
  if (!sums.length || !shownTotal || shownTotal.kind === "blank") return [];
  const out = [el("h4", {}, "How this total adds up")];
  let reversed = !!owner.negated;
  sums.forEach((group, n) => {
    // the sum is taken from the filing behind the table's figure, or (totals) from the newest filing whose lines add up
    const elsewhere = (group.totals || {})[at], total = elsewhere || shownTotal, filing = filingOf(total);
    const slot = group.columns.indexOf(at), derived = total.kind === "derived";
    const lines = group.parts.map((part) => {
      const row = part.row === undefined ? null : data.rows[part.row];
      if (!row) return { part, row, label: part.label, value: part.values[slot] ?? null, tableShows: null };
      const inTable = row.cells[at], shown = inTable && inTable.kind !== "blank" ? inTable.value : null;
      const own = !!part.own && at in part.own;
      return { part, row, label: row.label, value: own ? part.own[at] : shown, tableShows: own && shown !== null ? inTable : null };
    });
    const times = {};
    lines.forEach((line) => { times[line.label] = (times[line.label] || 0) + 1; });
    let sum = 0, missing = 0;
    const table = el("table", { class: "sum" });
    for (const line of lines) {
      const weight = line.part.weight, factor = Math.abs(weight) === 1 ? "" : ` × ${Math.abs(weight)}`;
      if (line.value !== null) sum += weight * line.value; else missing++;
      if (line.row && line.row.negated) reversed = true;
      const tag = line.row ? line.row.concepts[0] : line.part.concept;
      // a line without a figure in a column worked out from several filings: which report does not print it
      const why = line.value === null ? (line.part.no_figure || {})[at] || "" : "";
      const open = line.row ? () => openRowCell(line.row, at)
        : () => showPart(line.part, line.value, total, at, col, data, back);
      table.append(el("tr", {},
        el("td", { class: "sign" }, weight < 0 ? "−" : "+"),
        el("td", { class: "name" }, partLink(line.label + factor, open, line.row ? `Tag: ${tag}` : `Tag: ${tag}\nNot a line of this table: it is in the place named above.`),
          // two lines of one sum with the same name: the tag tells them apart
          times[line.label] > 1 && el("span", { class: "tag" }, tag.split(":").pop()),
          !line.row && line.part.adds_up && line.part.adds_up.some((g) => g.columns.includes(at)) && el("span", { class: "more", title: "This line is itself a sum: select it to see its lines" }, " Σ"),
          line.tableShows && el("span", { class: "tag" }, `the table shows ${fmt(line.tableShows.value, line.tableShows.unit, data.scale)} for this line, from another filing or tag`),
          why && el("span", { class: "tag" }, why)),
        el("td", { class: "num" + (derived && line.value !== null ? " derived" : ""),
                   title: line.value !== null ? "" : why || "No figure is tagged for this line and period on its own in this filing." },
          line.value !== null ? fmt(line.value, total.unit, data.scale) : "—")));
    }
    table.append(el("tr", { class: "rule" }, el("td", { class: "sign" }, "="), el("td", { class: "name" }, "These lines together"),
      el("td", { class: "num" }, fmt(sum, total.unit, data.scale))));
    table.append(el("tr", {}, el("td", {}, ""), el("td", { class: "name" }, `${back.label}, as ${derived ? "derived" : "reported"}`),
      el("td", { class: "num" }, fmt(total.value, total.unit, data.scale))));
    const gap = total.value - sum, exactly = Math.abs(gap) <= 1e-9 * Math.max(1, Math.abs(total.value));
    // In a column worked out from several filings each filing rounds its own figures: `rounding` is the
    // difference their rounding allows together (given only where each filing's own lines come to its own total).
    const byFilings = (group.rounding || {})[at] || 0;
    const small = !exactly && !missing && isMoney(total.unit) && Math.abs(gap) <= Math.max(2 * (data.scale || 1), byFilings);
    const none = missing ? `${missing === 1 ? "One line has" : missing + " lines have"} no figure of ${missing === 1 ? "its" : "their"} own for this period (shown as —) and ${missing === 1 ? "is" : "are"} left out of the sum. ` : "";
    const tableFiling = filingOf(shownTotal) || {};
    out.push(n ? el("div", { class: "sub also" }, "The same total is also set out in another place:") : null,
      el("div", { class: "sub" }, `As set out in the calculation file of the ${filing ? `${filing.form} filed ${day(filing.filed)}` : "filing"}, under “${(group.where_in || {})[at] || group.where}”`
        + (group.on_statement ? "." : ", a table in the notes.") + (derived ? " Each figure below is derived the same way as the total." : " Every figure below is from that filing.")),
      elsewhere && el("div", { class: "sub" }, `The table's figure for this period, ${fmt(shownTotal.value, shownTotal.unit, data.scale)}, is from the `
        + `${tableFiling.form || "filing"} filed ${day(tableFiling.filed)}`
        + (shownTotal.value === total.value ? ", which repeats the total without lines that add up to it. The lines are from the newest filing that gives them."
          : `. That filing does not give lines that add up to it; the newest filing whose lines do add up reports ${fmt(total.value, total.unit, data.scale)}, and that sum is shown.`)),
      table,
      exactly && !missing ? el("div", { class: "adds" }, "✓ The lines add up to the figure exactly.")
        : exactly ? el("div", { class: "adds" }, none + "✓ The lines that have a figure add up to the total.")
        : el("div", { class: "warn" }, none + `The lines add up to ${fmt(sum, total.unit, data.scale)}, the figure is ${fmt(total.value, total.unit, data.scale)}: `
            + `a difference of ${fmt(Math.abs(gap), total.unit, data.scale)}.`),
      !exactly && el("div", { class: "sub" }, small && Math.abs(gap) > 2 * (data.scale || 1)
          ? `This is rounding. Each report this column is worked out from rounds its own figures, and in each of them its own lines come to its own total within that rounding; together they allow a difference of up to ${fmt(byFilings, total.unit, data.scale)} here. Nothing is adjusted.`
        : small ? "A difference this small is usually rounding in the filing itself. Nothing is adjusted."
        : derived ? "Nothing is adjusted. This column is worked out by subtraction from more than one filing, and so is each line here. "
            + "A line that one of those filings does not show has no figure, and where the filings group lines differently the lines do not add up to the total."
        : "Nothing is adjusted. The filing may give a line only for a class (one segment, one kind of entity) or under another tag, or its own figures may not add up."));
  });
  if (reversed) out.push(el("div", { class: "sub" },
    "Figures here are as tagged, so that the arithmetic can be followed: + is added, − is subtracted. The table prints some of these lines with the sign reversed."));
  return out;
}

/* A line of a sum that is not on the table (it is printed in a note).
   total: the total of the sum it belongs to, in the filing that sets the sum
   out. The line's figure is in that same filing, for the same period. */
function showPart(part, value, total, at, col, data, back) {
  const here = { label: part.label, open: () => showPart(part, value, total, at, col, data, back) };
  const parts = [el("h3", {}, part.label),
    el("div", { class: "sub" }, `${col.header.top} ${col.header.bottom} · not a line of this table: part of ${back.label}`)];
  if (value === null || value === undefined) {
    parts.push(el("div", { class: "big" }, "—"), el("h4", {}, "Why this is empty"),
      el("div", {}, "No figure is tagged for this line and period on its own in the filing that sets out the sum. The filing may give it only for a class (one country, one segment)."),
      el("h4", {}, "Tag looked for"), el("div", {}, part.concept));
  } else {
    const derived = total.kind === "derived";
    // the figure as a cell of its own: same filing, period and class as the total, under this line's tag
    const cell = { kind: total.kind, value, unit: total.unit, inputs: total.inputs,
                   source: total.source ? { ...total.source, concept: part.concept, concept_label: null, value } : undefined };
    parts.push(el("div", { class: `big ${cell.kind}` }, fmt(value, cell.unit, data.scale)),
      el("div", { class: "sub" }, exact(value, cell.unit) + (derived ? "  ·  DERIVED, not reported" : "  ·  as tagged")),
      sumBlocks(part, cell, at, col, data, here));
    if (cell.source) parts.push(el("h4", {}, "Source"), taggedBlock(cell.source));
    else parts.push(el("h4", {}, "How it was derived"),
      el("div", {}, `The same way as ${back.label}: ${total.formula || "by subtraction from reported figures"}, each taken for this line.`),
      el("div", { class: "sub" }, `Tag: ${part.concept}`));
  }
  parts.push(el("div", { class: "links back" }, partLink(`← Back to ${back.label}`, back.open)));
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
    el("dt", {}, "Period"), el("dd", {}, periodText(src)),
    src.value !== undefined && src.value !== item.value && el("dt", {}, "As filed"),
    src.value !== undefined && src.value !== item.value && el("dd", {}, exact(src.value, src.unit)),
    src.dims && el("dt", {}, "Tagged for"),
    src.dims && el("dd", {}, Object.entries(src.dims).map(([axis, member]) => `${axis} = ${member}`).join(", "))));
  if (src.filing) parts.push(filingBlock(src.filing));
  if (src.url) parts.push(el("div", {}, src.kind, src.retrieved ? `, retrieved ${day(src.retrieved)}` : ""),
    el("div", { class: "links" }, link(src.url, "Open on sec.gov")));
  if (src.note) parts.push(el("div", {}, src.note));
  if (src.screen) parts.push(el("div", { class: "links" },
    el("a", { href: "#", onclick: (e) => { e.preventDefault(); runCommand(`${src.ticker || state.ticker} ${src.screen}`); } },
      `Open ${src.ticker ? src.ticker + " " : ""}${src.screen}`)));
  if (!src.quote && !src.filing && !src.url && !src.note && !(src.where)) parts.push(el("div", {}, "No source stored."));
  openDrawer(parts);
}

function drawSections(data) {
  for (const section of data.sections) {
    const box = el("div", { class: "section" }, el("h2", {}, section.title),
      section.note ? el("div", { class: "section-note" }, section.note) : null);
    if (section.table) box.append(sectionTable(section));
    else if (!section.items.length) box.append(el("div", { class: "empty" }, `— ${section.blank_reason || "Nothing stored."}`));
    for (const item of section.items) {
      const blank = item.value === null || item.value === undefined;
      const node = el("div", { class: "item", title: blank ? item.reason : "" },
        el("div", { class: "k" }, item.label), el("div", { class: blank ? "v blank" : "v" }, itemValue(item)));
      node.addEventListener("click", () => { focusCell(node); showItem(section, item); });
      box.append(node); state.nav.push([node]);
    }
    if (section.notes_key) box.append(notesBox(section.notes_key, section.notes_placeholder, section.notes_rows));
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

/* A small table inside a section (what falls due year by year; each
   borrowing with its amount and rate). Every figure opens its own source. */
function sectionTable(section) {
  const t = section.table;
  const units = new Set();
  const body = el("tbody");
  for (const row of t.rows) {
    const tr = el("tr", {}, el("th", { class: "label wrap", title: row.label }, row.label));
    const navRow = [];
    row.cells.forEach((cell, i) => {
      const blank = !cell || cell.value === null || cell.value === undefined;
      if (!blank && isMoney(cell.unit)) units.add(cell.unit);
      // an interest rate keeps its decimals (4.75%, not 4.8%)
      const text = blank ? "—" : typeof cell.value !== "number" ? cell.value
        : cell.unit === "%" ? `${Number(cell.value.toFixed(3))}%` : fmt(cell.value, cell.unit, isMoney(cell.unit) ? t.scale || 1 : 1);
      const td = el("td", { class: blank ? "blank" : cell.calculated ? "derived" : "reported", title: blank ? "No figure" : "" }, text);
      if (!blank) {
        // a cell's own source, or its row's (one filing behind a whole row) with what the column adds
        const source = cell.source || { ...(row.source || {}),
          note: [row.source && row.source.note, t.column_notes && t.column_notes[i]].filter(Boolean).join(" ") };
        td.addEventListener("click", () => { focusCell(td); showItem(section, { ...cell, source, label: `${row.label} · ${t.columns[i]}` }); });
        navRow.push(td);
      }
      tr.append(td);
    });
    body.append(tr);
    if (navRow.length) state.nav.push(navRow);
  }
  const words = { 1: "", 1000: " in thousands", 1000000: " in millions" }[t.scale || 1] || "";
  const head = el("tr", {}, el("th", { class: "label" }, el("span", { class: "detail" },
    units.size ? `${[...units].join(", ")}${words}` : "")), t.columns.map((c) => el("th", { class: "period" }, c)));
  return el("div", { class: "inset" }, el("table", { class: "grid" }, el("thead", {}, head), body));
}

/* COMPS: one column per company, one row per line of the canvas. */
function drawCOMPS(data) {
  view.append(el("div", { class: "notice plain" }, data.note));
  if (data.none_stored) view.append(el("div", { class: "notice" },
    "None of this company's competitors is stored in the tool yet, so it stands alone here."
    + (data.not_stored.length ? ` Its report names: ${data.not_stored.join(", ")}.` : "")));
  else if (data.not_stored.length) view.append(el("div", { class: "notice plain" },
    `Named in the report but not stored in the tool: ${data.not_stored.join(", ")}.`));
  const head = el("tr", {}, el("th", { class: "label" }, "Newest fiscal year of each",
    el("span", { class: "detail" }, "money in millions of each company's own currency")));
  for (const col of data.columns) {
    const th = el("th", { class: "period", title: `${col.name}: ${col.how}. Select to open this company.` },
      el("span", { class: "top" }, col.ticker), col.year_end ? `FY to ${day(col.year_end)}` : "no annual report",
      el("span", { class: "detail" }, `${col.currency || ""}${col.ticker === state.ticker ? "" : col.how.startsWith("named") ? " · named" : col.how.startsWith("its") ? " · names it" : " · same industry"}`));
    th.addEventListener("click", () => load(col.ticker, "COMPS"));
    head.append(th);
  }
  const body = el("tbody");
  for (const row of data.rows) {
    if (row.heading) {
      body.append(el("tr", { class: "heading" }, el("th", { class: "label" }, row.heading),
        el("td", { class: "filler", colspan: data.columns.length })));
      continue;
    }
    const tr = el("tr", {}, el("th", { class: "label", title: row.label }, row.label));
    const navRow = [];
    row.cells.forEach((cell, i) => {
      const col = data.columns[i];
      const text = cell ? fmt(cell.value, cell.unit, isMoney(cell.unit) ? data.scale : 1) : "—";
      const td = el("td", { class: cell ? (cell.calculated ? "derived" : "reported") : "blank",
                            title: cell ? "" : "No figure on this company's canvas for its newest fiscal year" }, text);
      if (cell) {
        td.addEventListener("click", () => {
          focusCell(td);
          showItem({ title: `${col.ticker} ${col.name || ""}` }, {
            label: row.label, value: cell.value, unit: cell.unit, as_of: col.year_end,
            source: { note: `${cell.calculated ? "Calculated on" : "A tagged figure, shown on"} ${col.ticker}'s CANVAS screen as the line "${row.label}", `
              + `for the fiscal year ended ${day(col.year_end)}. Open that screen and select the figure to see the filing behind it.`,
              screen: "CANVAS A", ticker: col.ticker } });
        });
        navRow.push(td);
      }
      tr.append(td);
    });
    body.append(tr);
    if (navRow.length) state.nav.push(navRow);
  }
  view.append(el("table", { class: "grid" }, el("thead", {}, head), body));
}

/* A place for the reader's own notes under a section of the research form.
   Kept in this browser only (it is not sent anywhere and not on other devices). */
function notesBox(key, placeholder, rows) {
  const name = `notes:${state.ticker}:${key}`;
  let saved = "", works = true;
  try { saved = localStorage.getItem(name) || ""; } catch (problem) { works = false; }
  const least = rows || 2;                       // a box meant for a pasted transcript starts taller
  const area = el("textarea", { class: "notes", rows: saved ? Math.max(least, Math.min(rows ? 24 : 12, saved.split("\n").length + 1)) : least,
    placeholder: works ? (placeholder || "Your notes on this section (kept in this browser only)") : "Notes cannot be saved in this browser" });
  area.value = saved;
  const full = el("div", { class: "notes-warning", hidden: true },
    "This browser has no room left to keep what you typed: it is on screen now but will not be there next time. Copy it somewhere safe.");
  area.addEventListener("input", () => {
    try { localStorage.setItem(name, area.value); full.hidden = true; } catch (problem) { full.hidden = !works; }
  });
  return rows ? el("div", {}, area, full) : area;
}

function drawUnknown() { view.append(el("div", { class: "error" }, "The screen does not know how to draw this function yet.")); }

function showHelp() {
  closeDrawer(); context.replaceChildren(); state.nav = []; drawNav();
  const table = el("table");
  for (const f of state.meta.functions) table.append(el("tr", {}, el("td", {}, f.code), el("td", {}, f.title), el("td", {}, f.help)));
  view.replaceChildren(el("div", { class: "help" },
    el("div", { class: "section" }, el("h2", {}, "Commands"), table),
    el("div", { class: "section" }, el("h2", {}, "Stored companies"),
      el("div", {}, state.meta.companies.map((c) => `${c.ticker}  ${c.name}`).join("   ·   ") || "none")),
    // The online copy says which version of the repository it was built from, so that it can be checked against it.
    state.meta.built ? el("div", { class: "section" }, el("h2", {}, "This copy"),
      el("div", {}, `Built ${day(state.meta.built)}` + (state.meta.version ? ` from version ${state.meta.version} of the repository.`
        : ". The version of the repository it was built from was not recorded."))) : null,
    el("div", { class: "section" }, el("h2", {}, "Keys"),
      el("div", {}, "AMBER, DAY and NIGHT choose the colour scheme: DAY is for a lit room, NIGHT for a dark one."),
      el("div", {}, "Type anywhere to write a command, Enter to run it. Once a company is open you can type just the function (FA) or just an option (BS, Q, YTD, ORIG)."),
      el("div", {}, "With the command bar empty: arrow keys move the highlight, Enter shows where the highlighted figure comes from, Esc closes the source panel."),
      el("div", {}, "On FA, a line marked Σ is a total the filing itself breaks down: select one of its figures to see the lines that add up to it, and select any of those to go on down."))));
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

const RENDERERS = { FA: drawFA, CANVAS: drawFA, SCION: drawSections, DES: drawSections, DEBT: drawSections, OWN: drawSections, COMPS: drawCOMPS,
                    SPLC: drawSPLC, GP: drawGP };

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
  if (parts[0] === "SCREEN") runCommand("SCREEN");
  else if (parts.length >= 2) runCommand(parts.join(" "));
  else if (state.meta.companies.length === 1) runCommand(`${state.meta.companies[0].ticker} DES`);
  else showHelp();
})();
