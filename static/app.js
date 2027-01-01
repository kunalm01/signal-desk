// ---- Static mode (GitHub Pages build, see dashboard/build_static.py) ----
// window.STATIC_MODE is injected by the build. API calls are answered from
// pre-rendered JSON under data/; drawings/stars stay in localStorage.
if (window.STATIC_MODE) {
  const realFetch = window.fetch.bind (window);
  const staticSafe = (s) => String (s).replace (/[^A-Za-z0-9._-]/g, "_");
  const jsonResp = (obj, status = 200) =>
    new Response (JSON.stringify (obj), { status, headers: { "Content-Type": "application/json" } });
  const getJson = async (rel) => {
    const r = await realFetch (rel);
    if (!r.ok) throw new Error (`${rel}: ${r.status}`);
    return r.json ();
  };
  const expandBars = (d) => {
    d.bars = (d.bars || []).map ((b) => (Array.isArray (b) ? { time: b[0], open: b[1], high: b[2], low: b[3], close: b[4] } : b));
    return d;
  };
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.startsWith ("/api/")) return realFetch (input, init);
    const u = new URL (url, "http://x");
    const q = (k) => u.searchParams.get (k) || "";
    try {
      if (u.pathname.startsWith ("/api/backtests/")) {
        try { return jsonResp (await getJson (`data/backtests/${staticSafe (decodeURIComponent (u.pathname.slice (15)))}.json`)); }
        catch (_) { return jsonResp ({ error: "not found" }, 404); }
      }
      switch (u.pathname) {
        case "/api/backtests":
          try { return jsonResp (await getJson ("data/backtests/index.json")); }
          catch (_) { return jsonResp ({ backtests: [] }); }
        case "/api/sector-intel":
          try { return jsonResp (await getJson ("data/sector_intel.json")); }
          catch (_) { return jsonResp ({ error: "not found" }, 404); }
        case "/api/status": case "/api/signals": case "/api/sectors": case "/api/journal":
          return jsonResp (await getJson (`data/${u.pathname.slice (5)}.json`));
        case "/api/signal":
          try { return jsonResp (await getJson (`data/signal/${staticSafe (q ("id"))}.json`)); }
          catch (_) { return jsonResp ({ error: "not found" }, 404); }
        case "/api/chart": {
          const d = await getJson (`data/chart/${staticSafe (q ("id"))}_${staticSafe (q ("interval") || "1d")}.json`);
          if (d.bars_ref) d.bars = (await getJson (`data/bars/${staticSafe (d.bars_ref)}.json`)).bars;
          return jsonResp (expandBars (d));
        }
        case "/api/ohlcv":
          return jsonResp (expandBars (await getJson (`data/bars/${staticSafe (q ("symbol"))}_${staticSafe (q ("interval") || "1d")}.json`)));
        case "/api/explain":
          return jsonResp ({ ok: true, explanations: {}, count: 0 });
        default:
          return jsonResp ({ error: "not available in the static copy" }, 501);
      }
    } catch (e) {
      // 200 + error makes the chart fall back / render empty instead of reloading the list.
      return jsonResp ({ error: String (e && e.message || e), bars: [] });
    }
  };
  document.addEventListener ("DOMContentLoaded", () => {
    const rb = document.getElementById ("rescanBtn");
    if (rb) rb.style.display = "none";
    const tfs = window.STATIC_MODE.tfs || ["1d", "1wk"];
    document.querySelectorAll ("#chartTfBar [data-chart-tf]").forEach ((el) => {
      if (!tfs.includes (el.dataset.chartTf)) el.style.display = "none";
    });
  });
}

let chart = null;
let priceSeries = null;
let rsiChart = null;
let rsiSeries = null;
let overlaySeries = [];
let rsiOverlaySeries = [];
let activeId = null;
let bandFilter = "all";
let hzFilter = "all";
function hzChip (s) {
  const h = (s && (s.horizon || (s.exit_plan || {}).horizon) || "").toLowerCase ();
  if (!h) return "";
  const lbl = h === "medium" ? "Medium · ≤2 mo" : "Short · ≤2 wk";
  const md = s.expected_median_hold_days ?? (s.exit_plan || {}).median_hold_days;
  const tip = `Max hold ${s.max_hold_label || (s.exit_plan || {}).max_hold_label || ""}${md != null ? ` · typical ${md} days` : ""}`;
  return `<span class="hzChip ${h}" title="${escHtml (tip)}">${lbl}</span>`;
}
function addTradingDays (unixSec, n, weekly) {
  const d = new Date (unixSec * 1000);
  if (weekly) { d.setDate (d.getDate () + 7 * n); return d; }
  let k = 0;
  while (k < n) { d.setDate (d.getDate () + 1); const w = d.getDay (); if (w !== 0 && w !== 6) k++; }
  return d;
}
/** When true, list sorted by profit % desc; otherwise likelihood desc. */
let maxProfitOn = false;
/** Chart view TF — weekly is instructor default (chap9 sweet spot). */
const CHART_TF_OPTIONS = ["1h", "1d", "1wk", "1mo"];
let chartTf = "1d";
let chartType = "candles";
try { const ct = localStorage.getItem ("chartType.v2"); if (ct === "line" || ct === "candles") chartType = ct; } catch (_) { /* ignore */ }
let viewMode = "signals";
let sectorsLoaded = false;
let chartTfLoading = false;
let openSeq = 0;
/** Legend closed by default — reopen from top-left chip. */
let legendCollapsed = true;
let cachedSignals = [];
let cachedMeta = {};
let divOnly = false;
const explainCache = {};
const BATCH = 5;
let explainQueueStarted = false;
let rescanInFlight = false;
let stanceDismissed = false;

/** Last chart payload — used to redraw when toggles change. */
let lastBars = [];
let lastOverlays = null;
let lastTradeLevels = { entry: null, stop: null, target: null };
/** Trendline ids the user unchecked in the "Trend lines" checklist. */
let tlOff = new Set ();
let tlMenuOpen = false;
let tlDefaultPending = true;
/** Signal id whose details are currently shown in the panel header. */
let panelId = null;
function tlVisible (tl) {
  return !(tl && tl.id != null && tlOff.has (String (tl.id)));
}
function escHtml (v) {
  return String (v == null ? "" : v).replace (/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
let layerOn = {
  trade: true,
  fib: true,
  div: true,
  wave: true,
  trendlines: true,
  levels: true,
  rsi: true,
};

const CROSSHAIR = {
  mode: 0,
  vertLine: { color: "rgba(148,163,184,0.45)", width: 1, style: 3, labelBackgroundColor: "#262d3b" },
  horzLine: { color: "rgba(148,163,184,0.45)", width: 1, style: 3, labelBackgroundColor: "#262d3b" },
};
const LAYER_META = {
  trade: { label: "E / S / T", full: "Entry · Stop · Target" },
  fib: { label: "Fib", full: "Fibonacci block (bounded levels)" },
  div: { label: "Div", full: "Divergence arrows + trendlines" },
  wave: { label: "Wave", full: "Elliott Wave count" },
  trendlines: { label: "TL", full: "Trend lines (all on/off)" },
  levels: { label: "Levels", full: "S/R · volume profile · SFP · liquidity" },
};

const LEGEND_FULL = {
  E: "Entry",
  S: "Stop loss",
  T: "Target",
  VAH: "Value Area High",
  VAL: "Value Area Low",
  POC: "Point of Control",
  SFP: "Swing Failure Pattern",
  Liq: "Liquidity (prior extreme)",
  GP: "Golden Pocket (0.618–0.65)",
  "S/R": "Support / Resistance",
  OB: "Overbought (RSI 70)",
  OS: "Oversold (RSI 30)",
  "TL high": "Resistance trendline (swing highs)",
  "TL low": "Support trendline (swing lows)",
  TBFE: "Trend-Based Fib Extension",
  Impulse: "Impulse leg (Fib anchors)",
  Band: "Fib touch band",
  Wave: "Elliott Wave path",
  Div: "RSI divergence (type + why below chart)",
  Ext: "Fibonacci extension",
  "1.618": "Fib extension 1.618",
  "1.0": "Fib extension 1.0",
  "0.5": "Fib 0.5 mid-level",
  Fib: "Fibonacci tool (ray + levels)",
};

function $ (id) {
  return document.getElementById (id);
}

function displayName (s) {
  return s.display_symbol || s.symbol || "—";
}

let _crosshairBound = false;
let _rangeBound = false;
let _syncingRange = false;
let _syncingCrosshair = false;

function rsiVisible () {
  return !$ ("rsiWrap").classList.contains ("hidden");
}

const PRICE_SCALE_WIDTH = 76;

// Programmatic zoom: lightweight-charts reports the new range only after a paint, so keep our own
// target and apply it to both charts at once; range sync is muted briefly to stop stale echoes.
let _viewTarget = null;
const _ownRange = new Set (); // charts whose next range-change callback is our own set
function curRange () {
  // Until the chart has applied our last set (callback fired), its getter is stale.
  if (_viewTarget && _ownRange.has (chart)) return _viewTarget;
  return chart.timeScale ().getVisibleLogicalRange ();
}
function applyRange (r) {
  _viewTarget = { from: r.from, to: r.to };
  for (const c of [chart, rsiChart && rsiVisible () ? rsiChart : null]) {
    if (!c) continue;
    _ownRange.add (c);
    try { c.timeScale ().setVisibleLogicalRange (_viewTarget); } catch (_) { _ownRange.delete (c); }
  }
}

function syncVisibleLogicalRange (fromChart, toChart) {
  if (_ownRange.delete (fromChart)) return; // echo of our own applyRange: both charts already set
  if (_syncingRange || !fromChart || !toChart || !rsiVisible ()) return;
  const range = fromChart.timeScale ().getVisibleLogicalRange ();
  if (!range || range.from == null || range.to == null) return;
  _syncingRange = true;
  try {
    toChart.timeScale ().setVisibleLogicalRange (range);
  } catch (_) { /* ignore */ }
  _syncingRange = false;
}

function syncPriceAndRsi () {
  if (!chart || !rsiChart || !rsiVisible ()) return;
  // Logical range keeps bar columns locked even when axis label widths differ.
  syncVisibleLogicalRange (chart, rsiChart);
}

function closeAtTime (time) {
  for (const b of lastBars) {
    if (b.time === time) return b.close;
  }
  return lastBars.length ? lastBars[lastBars.length - 1].close : 0;
}

function rsiAtTime (time) {
  const pts = lastOverlays && lastOverlays.rsi && lastOverlays.rsi.points;
  if (!pts) return null;
  for (const p of pts) {
    if (p.time === time && p.value != null) return p.value;
  }
  return null;
}

let _fibLabelBound = false;

function wireFibLabelRefresh () {
  if (_fibLabelBound || !chart) return;
  _fibLabelBound = true;
  // Price autoscale settles a frame after the range change: re-render then too.
  let raf = 0;
  const redraw = () => {
    renderTrendZones ();
    if (layerOn.fib !== false && lastOverlays && (lastOverlays.fib_levels || []).length) {
      renderFibLabels (lastOverlays.fib_levels || []);
    }
    if (layerOn.wave !== false && lastOverlays && (lastOverlays.elliott_labels || []).length) {
      renderWaveLabels (lastOverlays.elliott_labels || []);
    }
    if (layerOn.div !== false && lastOverlays && lastOverlays.divergence) {
      renderDivArrows (lastOverlays.divergence, "price");
      if (rsiVisible ()) renderDivArrows (lastOverlays.divergence, "rsi");
    }
  };
  chart.timeScale ().subscribeVisibleLogicalRangeChange (() => {
    redraw ();
    cancelAnimationFrame (raf);
    raf = requestAnimationFrame (() => requestAnimationFrame (redraw));
    clearTimeout (redraw._t1); clearTimeout (redraw._t2);
    redraw._t1 = setTimeout (redraw, 80); redraw._t2 = setTimeout (redraw, 250);
  });
}

function wireRangeSync () {
  if (_rangeBound || !chart || !rsiChart) return;
  _rangeBound = true;
  chart.timeScale ().subscribeVisibleLogicalRangeChange (() => {
    syncVisibleLogicalRange (chart, rsiChart);
  });
  rsiChart.timeScale ().subscribeVisibleLogicalRangeChange (() => {
    syncVisibleLogicalRange (rsiChart, chart);
  });
}

function wireCrosshairSync () {
  if (_crosshairBound || !chart || !rsiChart) return;
  _crosshairBound = true;

  chart.subscribeCrosshairMove ((param) => {
    if (_syncingCrosshair || !rsiVisible () || !rsiSeries) return;
    _syncingCrosshair = true;
    try {
      if (!param || param.time == null) {
        rsiChart.clearCrosshairPosition ();
      } else {
        // seriesData only has series on *this* chart — look up RSI by shared time.
        let rsiVal = rsiAtTime (param.time);
        if (rsiVal == null && param.seriesData && typeof param.seriesData.get === "function") {
          const row = param.seriesData.get (rsiSeries);
          if (row && row.value != null) rsiVal = row.value;
        }
        rsiChart.setCrosshairPosition (rsiVal != null ? rsiVal : 50, param.time, rsiSeries);
      }
    } catch (_) { /* ignore */ }
    _syncingCrosshair = false;
  });

  rsiChart.subscribeCrosshairMove ((param) => {
    if (_syncingCrosshair || !priceSeries) return;
    _syncingCrosshair = true;
    try {
      if (!param || param.time == null) {
        chart.clearCrosshairPosition ();
      } else {
        // seriesData only has RSI here — price Y comes from aligned lastBars.
        const px = closeAtTime (param.time);
        chart.setCrosshairPosition (px != null ? px : 0, param.time, priceSeries);
      }
    } catch (_) { /* ignore */ }
    _syncingCrosshair = false;
  });
}

function clearOverlaySeries () {
  for (const s of overlaySeries) {
    try { chart.removeSeries (s); } catch (_) { /* ignore */ }
  }
  overlaySeries = [];
  clearRsiOverlaySeries ();
  clearFibLabels ();
  clearWaveLabels ();
  clearDivArrows ();
  clearTrendZones ();
}

function clearTrendZones () {
  const box = $ ("tlZones");
  if (box) box.innerHTML = "";
}

/** x for a time; falls back to the logical index of that bar when off-screen. */
function xForTime (t) {
  const ts = chart.timeScale ();
  const x = ts.timeToCoordinate (t);
  if (x != null) return x;
  if (!lastBars.length) return null;
  let lo = 0;
  let hi = lastBars.length - 1;
  if (t <= lastBars[0].time) lo = 0;
  else if (t >= lastBars[hi].time) {
    // Extrapolate beyond last bar using median spacing.
    const step = lastBars.length > 1 ? (lastBars[hi].time - lastBars[hi - 1].time) || 1 : 1;
    return ts.logicalToCoordinate (hi + (t - lastBars[hi].time) / step);
  } else {
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lastBars[mid].time < t) lo = mid + 1; else hi = mid;
    }
  }
  return ts.logicalToCoordinate (lo);
}

/** Trendline zones: SVG band between (t1,v1±w) and (t2,v2±w) plus center line. */
function renderTrendZones () {
  const box = $ ("tlZones");
  if (!box) return;
  box.innerHTML = "";
  if (!chart || !priceSeries || !lastOverlays || layerOn.trendlines === false) return;
  const items = (lastOverlays.trendlines || []).filter (
    (tl) => tl && tlVisible (tl) && tl.width != null && Number (tl.width) > 0 && (tl.points || []).length >= 2
  );
  if (!items.length) return;
  box.style.height = `${$ ("chart").clientHeight || 320}px`;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS (ns, "svg");
  for (const tl of items) {
    const p1 = tl.points[0];
    const p2 = tl.points[tl.points.length - 1];
    const w = Number (tl.width);
    const x1 = xForTime (p1.time);
    const x2 = xForTime (p2.time);
    const v1 = Number (p1.value);
    const v2 = Number (p2.value);
    const ys = [v1 + w, v2 + w, v2 - w, v1 - w, v1, v2].map ((v) => priceSeries.priceToCoordinate (v));
    if (x1 == null || x2 == null || ys.some ((y) => y == null)) continue;
    const poly = document.createElementNS (ns, "polygon");
    poly.setAttribute ("points", `${x1},${ys[0]} ${x2},${ys[1]} ${x2},${ys[2]} ${x1},${ys[3]}`);
    poly.setAttribute ("fill", tl.fill || "rgba(120,140,160,0.15)");
    poly.setAttribute ("stroke", "none");
    svg.appendChild (poly);
    const ln = document.createElementNS (ns, "line");
    ln.setAttribute ("x1", x1); ln.setAttribute ("y1", ys[4]);
    ln.setAttribute ("x2", x2); ln.setAttribute ("y2", ys[5]);
    ln.setAttribute ("stroke", tl.color || "#8a94a6");
    ln.setAttribute ("stroke-width", "1");
    svg.appendChild (ln);
  }
  box.appendChild (svg);
}

function clearRsiOverlaySeries () {
  if (!rsiChart) {
    rsiOverlaySeries = [];
    return;
  }
  for (const s of rsiOverlaySeries) {
    try { rsiChart.removeSeries (s); } catch (_) { /* ignore */ }
  }
  rsiOverlaySeries = [];
}

function addOverlayLine (points, opts) {
  if (!chart || !points || points.length < 2) return null;
  const series = chart.addLineSeries ({
    color: opts.color || "#8a94a6",
    lineWidth: opts.lineWidth || 1,
    lineStyle: opts.lineStyle != null ? opts.lineStyle : 2,
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
    title: opts.title || "",
  });
  series.setData (points.map ((p) => ({ time: p.time, value: p.value })));
  overlaySeries.push (series);
  return series;
}

function addRsiOverlayLine (points, opts) {
  if (!rsiChart || !points || points.length < 2) return null;
  const series = rsiChart.addLineSeries ({
    color: opts.color || "#d4554c",
    lineWidth: opts.lineWidth || 2,
    lineStyle: opts.lineStyle != null ? opts.lineStyle : 0,
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
    title: opts.title || "",
  });
  series.setData (points.map ((p) => ({ time: p.time, value: p.value })));
  rsiOverlaySeries.push (series);
  return series;
}

function clearFibLabels () {
  const box = $ ("fibLabels");
  if (box) box.innerHTML = "";
}

function clearWaveLabels () {
  const box = $ ("waveLabels");
  if (box) box.innerHTML = "";
}

/** Chap11 frame style: (0)(1)(2)(3)(4)(5) then (a)(b)(c) on the zigzag pivots. */
function renderWaveLabels (labels) {
  const box = $ ("waveLabels");
  if (!box || !chart || !priceSeries) return;
  box.innerHTML = "";
  box.style.height = `${$ ("chart").clientHeight || 320}px`;
  if (!labels || !labels.length || layerOn.wave === false) return;
  for (const w of labels) {
    const x = chart.timeScale ().timeToCoordinate (w.time);
    const y = priceSeries.priceToCoordinate (Number (w.price));
    if (x == null || y == null) continue;
    const el = document.createElement ("div");
    const lab = String (w.label || "");
    const isAbc = lab === "a" || lab === "b" || lab === "c";
    el.className = "waveLabel" + (isAbc ? " abc" : "");
    el.textContent = `(${lab})`;
    // Nudge above highs / below lows like TradingView wave tool.
    const dy = w.kind === "L" ? 12 : -12;
    el.style.left = `${x}px`;
    el.style.top = `${y + dy}px`;
    box.appendChild (el);
  }
}

function clearDivArrows (which) {
  if (which === "rsi" || which == null) {
    const r = $ ("rsiArrows");
    if (r) r.innerHTML = "";
  }
  if (which === "price" || which == null) {
    const p = $ ("divArrows");
    if (p) p.innerHTML = "";
  }
}

/** Chap6/TV: straight arrow = shaft + tip pointing along the line toward the 2nd hinge. */
function drawStraightArrow (box, x1, y1, x2, y2, color) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS (ns, "svg");
  const uid = `ah-${Math.random ().toString (36).slice (2, 9)}`;

  const defs = document.createElementNS (ns, "defs");
  const marker = document.createElementNS (ns, "marker");
  marker.setAttribute ("id", uid);
  marker.setAttribute ("viewBox", "0 0 10 10");
  marker.setAttribute ("refX", "9");
  marker.setAttribute ("refY", "5");
  marker.setAttribute ("markerWidth", "8");
  marker.setAttribute ("markerHeight", "8");
  marker.setAttribute ("orient", "auto-start-reverse");
  const tip = document.createElementNS (ns, "path");
  tip.setAttribute ("d", "M 0 0 L 10 5 L 0 10 z");
  tip.setAttribute ("fill", color);
  marker.appendChild (tip);
  defs.appendChild (marker);
  svg.appendChild (defs);

  // Shorten shaft slightly so the tip sits on the end hinge, not past it.
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot (dx, dy) || 1;
  // Marker refX=9 puts the tip point exactly on the shaft end, so no cut:
  // scale 1x ends on hinge 2; other scales extend/shorten from hinge 1.
  const sc = divArrowScale;
  const sx2 = x1 + dx * sc;
  const sy2 = y1 + dy * sc;
  void len;

  const line = document.createElementNS (ns, "line");
  line.setAttribute ("x1", String (x1));
  line.setAttribute ("y1", String (y1));
  line.setAttribute ("x2", String (sx2));
  line.setAttribute ("y2", String (sy2));
  line.setAttribute ("stroke", color);
  line.setAttribute ("stroke-width", "2.5");
  line.setAttribute ("stroke-linecap", "round");
  line.setAttribute ("marker-end", `url(#${uid})`);
  svg.appendChild (line);
  box.appendChild (svg);

  // Type / why stay in the red callout box only — no text on the chart.
}

function renderDivCallout (divergence) {
  const el = $ ("divCallout");
  if (!el) return;
  if (!divergence || layerOn.div === false) {
    el.classList.add ("hidden");
    el.innerHTML = "";
    return;
  }
  const title = divergence.title || "Divergence";
  const structure = divergence.structure || "";
  const why = divergence.why || "";
  el.classList.remove ("hidden");
  el.innerHTML =
    `<div class="divTitle">${title}</div>` +
    (structure ? `<div class="divStruct">${structure}</div>` : "") +
    (why ? `<div>${why}</div>` : "");
}

let divArrowScale = 1;
try {
  const v = parseFloat (localStorage.getItem ("divArrowScale"));
  if (v >= 0.5 && v <= 2) divArrowScale = v;
} catch (_) {}
function setDivArrowScale (v) {
  divArrowScale = Math.max (0.5, Math.min (2, Math.round (v * 4) / 4));
  try { localStorage.setItem ("divArrowScale", String (divArrowScale)); } catch (_) {}
  const lab = $ ("divScaleVal");
  if (lab) lab.textContent = `${divArrowScale}x`;
  if (lastOverlays && lastOverlays.divergence && layerOn.div !== false) {
    renderDivArrows (lastOverlays.divergence, "price");
    renderDivArrows (lastOverlays.divergence, "rsi");
  }
}

function renderDivArrows (divergence, which) {
  if (!divergence) return;
  // Frame bible: solid red straight arrows on price + RSI.
  const color = divergence.color || "#ef5350";
  // Line chart plots closes, so hinge on the close there; candles use body extreme.
  const pts = which === "rsi"
    ? (divergence.rsi || [])
    : ((chartType === "line" && divergence.price_close) ? divergence.price_close : (divergence.price || []));
  if (pts.length < 2) return;

  if (which === "price" && chart && priceSeries) {
    const box = $ ("divArrows");
    if (!box) return;
    box.innerHTML = "";
    box.style.height = `${$ ("chart").clientHeight || 320}px`;
    const x1 = chart.timeScale ().timeToCoordinate (pts[0].time);
    const y1 = priceSeries.priceToCoordinate (Number (pts[0].value));
    const x2 = chart.timeScale ().timeToCoordinate (pts[1].time);
    const y2 = priceSeries.priceToCoordinate (Number (pts[1].value));
    if (x1 == null || y1 == null || x2 == null || y2 == null) return;
    drawStraightArrow (box, x1, y1, x2, y2, color);
  }

  if (which === "rsi" && rsiChart && rsiSeries) {
    const box = $ ("rsiArrows");
    if (!box) return;
    box.innerHTML = "";
    const x1 = rsiChart.timeScale ().timeToCoordinate (pts[0].time);
    const y1 = rsiSeries.priceToCoordinate (Number (pts[0].value));
    const x2 = rsiChart.timeScale ().timeToCoordinate (pts[1].time);
    const y2 = rsiSeries.priceToCoordinate (Number (pts[1].value));
    if (x1 == null || y1 == null || x2 == null || y2 == null) return;
    drawStraightArrow (box, x1, y1, x2, y2, color);
  }
}

function renderFibLabels (levels) {
  const box = $ ("fibLabels");
  if (!box || !chart || !priceSeries) return;
  box.innerHTML = "";
  if (!levels || !levels.length) return;

  // Place TV-style labels just to the right of the fib start (left of the tool).
  for (const lv of levels) {
    if (lv.price == null || !lv.label) continue;
    const t = lv.label_time;
    if (t == null) continue;
    const x = chart.timeScale ().timeToCoordinate (t);
    const y = priceSeries.priceToCoordinate (Number (lv.price));
    if (x == null || y == null) continue;
    const el = document.createElement ("div");
    el.className = "fibLabel";
    el.textContent = lv.label;
    el.style.left = `${Math.max (4, x + 6)}px`;
    el.style.top = `${y}px`;
    box.appendChild (el);
  }
}

function addFibBand (band) {
  if (!chart || !band || band.top == null || band.bottom == null) return null;
  const top = Number (band.top);
  const bottom = Number (band.bottom);
  if (!(top > bottom)) return null;
  const from = band.from;
  const to = band.to;
  if (from == null || to == null) return null;
  const series = chart.addBaselineSeries ({
    baseValue: { type: "price", price: bottom },
    topLineColor: "transparent",
    topFillColor1: band.fill || "rgba(120,140,160,0.1)",
    topFillColor2: band.fill || "rgba(120,140,160,0.1)",
    bottomLineColor: "transparent",
    bottomFillColor1: "transparent",
    bottomFillColor2: "transparent",
    lineWidth: 0,
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
  });
  // Fill across the fib span using bar times already loaded.
  const pts = [];
  for (const b of lastBars) {
    if (b.time < from) continue;
    if (b.time > to) break;
    pts.push ({ time: b.time, value: top });
  }
  if (pts.length < 2) {
    pts.length = 0;
    pts.push ({ time: from, value: top }, { time: to, value: top });
  }
  series.setData (pts);
  overlaySeries.push (series);
  return series;
}

function ensureChart () {
  const el = $ ("chart");
  if (!chart) {
    chart = LightweightCharts.createChart (el, {
      layout: {
        background: { color: "#0b0e14" },
        textColor: "#8b95a7",
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: "rgba(148,163,184,0.05)" }, horzLines: { color: "rgba(148,163,184,0.07)" } },
      rightPriceScale: {
        borderColor: "#1e2430",
        minimumWidth: PRICE_SCALE_WIDTH,
      },
      leftPriceScale: { visible: false },
      timeScale: { borderColor: "#1e2430", rightOffset: 4, minBarSpacing: 0.01 },
      crosshair: CROSSHAIR,
      handleScroll: true,
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      width: el.clientWidth,
      height: window.innerWidth < 640 ? 300 : 400,
    });
    window.addEventListener ("resize", () => {
      if (chart) chart.applyOptions ({ width: $ ("chart").clientWidth });
      if (rsiChart) rsiChart.applyOptions ({ width: $ ("rsiChart").clientWidth });
      syncPriceAndRsi ();
      if (layerOn.fib !== false && lastOverlays) {
        renderFibLabels (lastOverlays.fib_levels || []);
      }
      renderTrendZones ();
    });
    wireFibLabelRefresh ();
  }
  clearOverlaySeries ();
  if (priceSeries) {
    chart.removeSeries (priceSeries);
  }
  priceSeries = chartType === "line" ? chart.addLineSeries ({
    color: "#5b8cff",
    lineWidth: 2,
    lastValueVisible: false,
    priceLineVisible: false,
  }) : chart.addCandlestickSeries ({
    upColor: "#22c55e",
    downColor: "#ef4444",
    borderVisible: false,
    wickUpColor: "rgba(34,197,94,0.75)",
    wickDownColor: "rgba(239,68,68,0.75)",
    // Hide auto last-price tag — it stacked with Entry/Target axis labels.
    lastValueVisible: false,
    priceLineVisible: false,
  });
}

function ensureRsiChart () {
  const el = $ ("rsiChart");
  if (!rsiChart) {
    rsiChart = LightweightCharts.createChart (el, {
      layout: {
        background: { color: "#0b0e14" },
        textColor: "#8b95a7",
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: "rgba(148,163,184,0.05)" }, horzLines: { color: "rgba(148,163,184,0.07)" } },
      rightPriceScale: {
        borderColor: "#1e2430",
        minimumWidth: PRICE_SCALE_WIDTH,
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      leftPriceScale: { visible: false },
      timeScale: { borderColor: "#1e2430", rightOffset: 4, minBarSpacing: 0.01 },
      crosshair: CROSSHAIR,
      handleScroll: true,
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
      width: el.clientWidth,
      height: 130,
    });
  }
  if (rsiSeries) {
    rsiChart.removeSeries (rsiSeries);
  }
  rsiSeries = rsiChart.addLineSeries ({
    color: "#c9a227",
    lineWidth: 2,
    lastValueVisible: true,
    priceLineVisible: false,
    title: "",
  });
  wireRangeSync ();
  wireCrosshairSync ();
}

function availableLayers (overlays) {
  const avail = { trade: true };
  if (!overlays) return avail;
  if (
    (overlays.fib_levels || []).length ||
    (overlays.fib_anchors || []).length ||
    overlays.fib_ray ||
    (overlays.fib_bands || []).length
  ) {
    avail.fib = true;
  }
  if (overlays.divergence && overlays.divergence.price) avail.div = true;
  if ((overlays.elliott_labels || []).length || (overlays.wave_path || []).length) {
    avail.wave = true;
  }
  if ((overlays.trendlines || []).length) avail.trendlines = true;
  if ((overlays.horizontals || []).length) avail.levels = true;
  // RSI always available — not listed as a clutter toggle.
  return avail;
}

function legendKey (title) {
  if (!title) return "";
  const t = String (title);
  if (LEGEND_FULL[t]) return t;
  if (/^GP\b/.test (t)) return "GP";
  if (/^0\.618/.test (t) || /^0\.65/.test (t)) return "GP";
  if (/^\d+(\.\d+)?★?$/.test (t)) return t; // fib ratio
  return t;
}

function legendFull (abbr) {
  if (LEGEND_FULL[abbr]) return LEGEND_FULL[abbr];
  if (/^\d+(\.\d+)?★?$/.test (abbr)) {
    return abbr.includes ("★")
      ? `Fibonacci ${abbr.replace ("★", "")} (signal level)`
      : `Fibonacci ${abbr}`;
  }
  if (/^GP\b/.test (abbr)) return LEGEND_FULL.GP;
  return abbr;
}

function collectLegendItems (overlays, on) {
  const items = [];
  const seen = new Set ();
  const push = (abbr) => {
    const key = legendKey (abbr);
    if (!key || seen.has (key)) return;
    seen.add (key);
    items.push ({ abbr: key, full: legendFull (key) });
  };
  if (on.trade) {
    if (lastTradeLevels.entry != null) push ("E");
    if (lastTradeLevels.stop != null) push ("S");
    if (lastTradeLevels.target != null) push ("T");
  }
  if (!overlays) return items;
  if (on.fib) push ("Fib");
  if (on.div && overlays.divergence) push ("Div");
  if (on.levels) {
    for (const lv of overlays.horizontals || []) push (lv.title);
  }
  if (on.trendlines) {
    for (const tl of overlays.trendlines || []) if (tlVisible (tl)) push (tl.label);
  }
  if (on.wave && ((overlays.elliott_labels || []).length || (overlays.wave_path || []).length)) push ("Wave");
  // RSI is always visible — OB/OS stay in the RSI pane, not the legend clutter.
  return items;
}

function renderOverlayChrome (overlays) {
  const avail = availableLayers (overlays);
  const box = $ ("overlayToggles");
  const keys = Object.keys (LAYER_META).filter ((k) => avail[k]);
  if (!keys.length) {
    box.hidden = true;
    box.innerHTML = "";
  } else {
    box.hidden = false;
    const ICON = { trade: "E/S/T", fib: "Fib", div: "Div", wave: "Wave", trendlines: "TL", levels: "Levels" };
    box.innerHTML = '<div class="seg toggles">' + keys.map ((k) => {
      const on = layerOn[k] !== false;
      const meta = LAYER_META[k];
      const chip = `<button type="button" class="segBtn toggleChip ${on ? "on" : ""}" data-layer="${k}" aria-pressed="${on}" title="${meta.full}">${ICON[k] || meta.label}</button>`;
      if (k === "div") {
        return `<span class="divScale">${chip}<span class="stepper" title="Divergence arrow length"><button type="button" class="stepBtn" data-divscale="-0.25" title="Shorter divergence arrows">−</button><span id="divScaleVal">${divArrowScale}x</span><button type="button" class="stepBtn" data-divscale="0.25" title="Longer divergence arrows">+</button></span></span>`;
      }
      if (k !== "trendlines") return chip;
      const tls = (overlays.trendlines || []).filter ((tl) => tl && tl.id != null);
      const nOn = tls.filter ((tl) => tlVisible (tl)).length;
      const rows = tls.map ((tl) => `<label class="tlRow"><input type="checkbox" data-tl="${escHtml (tl.id)}" ${tlVisible (tl) ? "checked" : ""}><span class="tlSwatch" style="background:${escHtml (tl.color || "#8a94a6")}"></span><span>${escHtml (tl.label || tl.id)}</span></label>`).join ("");
      return `<span class="tlPick">${chip}<button type="button" class="segBtn tlMenuBtn ${tlMenuOpen ? "open" : ""}" data-tlmenu="1" title="Choose trend lines" aria-expanded="${tlMenuOpen}"><span class="tlCount">${nOn}/${tls.length}</span><svg viewBox="0 0 10 10" width="9" height="9"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>`
        + `<div class="tlMenu" ${tlMenuOpen ? "" : "hidden"}><div class="tlMenuHead"><span>Trend lines</span><span><button type="button" class="linkBtn" data-tlall="1">All</button><button type="button" class="linkBtn" data-tlnone="1">None</button></span></div>${rows || '<div class="tlRow muted">No trend lines</div>'}</div></span>`;
    }).join ("") + "</div>";
  }

  const legend = $ ("chartLegend");
  let reopen = $ ("legendReopen");
  if (!reopen) {
    reopen = document.createElement ("button");
    reopen.type = "button";
    reopen.id = "legendReopen";
    reopen.className = "chip legendReopen";
    reopen.textContent = "Legend";
    reopen.hidden = true;
    reopen.setAttribute ("aria-label", "Show legend");
    const stack = $ ("chartStack");
    if (stack) stack.appendChild (reopen);
    reopen.addEventListener ("click", () => {
      legendCollapsed = false;
      renderOverlayChrome (lastOverlays);
    });
  }
  const items = collectLegendItems (overlays, {
    trade: layerOn.trade !== false && avail.trade,
    fib: layerOn.fib !== false && avail.fib,
    div: layerOn.div !== false && avail.div,
    wave: layerOn.wave !== false && avail.wave,
    trendlines: layerOn.trendlines !== false && avail.trendlines,
    levels: layerOn.levels !== false && avail.levels,
  });
  if (!items.length) {
    legend.hidden = true;
    legend.innerHTML = "";
    reopen.hidden = true;
    return;
  }
  if (legendCollapsed) {
    legend.hidden = true;
    legend.innerHTML = "";
    reopen.hidden = false;
    return;
  }
  reopen.hidden = true;
  legend.hidden = false;
  legend.innerHTML =
    `<div class="legHead">` +
      `<div class="legTitle">Legend</div>` +
      `<button type="button" class="legClose" id="legendCloseBtn" aria-label="Hide legend" title="Hide legend">×</button>` +
    `</div>` +
    items.map ((it) =>
      `<div class="legRow"><span class="legAbbr">${it.abbr}</span><span>${it.full}</span></div>`
    ).join ("");
  const closeBtn = $ ("legendCloseBtn");
  if (closeBtn) {
    closeBtn.addEventListener ("click", (ev) => {
      ev.preventDefault ();
      ev.stopPropagation ();
      legendCollapsed = true;
      renderOverlayChrome (lastOverlays);
    });
  }
}

function applyDrawingOverlays (overlays, on) {
  if (!overlays || !priceSeries) return;
  on = on || layerOn;

  if (on.fib !== false) {
    // Bounded color blocks (start→end) — never full-width price lines.
    for (const band of overlays.fib_bands || []) {
      addFibBand (band);
    }
    if (overlays.fib_ray && overlays.fib_ray.points) {
      addOverlayLine (overlays.fib_ray.points, {
        color: overlays.fib_ray.color || "#787b86",
        lineWidth: overlays.fib_ray.lineWidth || 1,
        lineStyle: overlays.fib_ray.lineStyle != null ? overlays.fib_ray.lineStyle : 2,
        title: "",
      });
    }
    for (const lv of overlays.fib_levels || []) {
      if (lv.price == null || lv.from == null || lv.to == null) continue;
      addOverlayLine (
        [
          { time: lv.from, value: Number (lv.price) },
          { time: lv.to, value: Number (lv.price) },
        ],
        {
          color: lv.color || "#787b86",
          lineWidth: lv.lineWidth || 1,
          lineStyle: lv.lineStyle != null ? lv.lineStyle : 0,
          title: "",
        }
      );
    }
    renderFibLabels (overlays.fib_levels || []);
  } else {
    clearFibLabels ();
  }

  // Div is drawn as SVG straight arrows (shaft + tip) — matches chap6 frames.
  if (on.div !== false && overlays.divergence && overlays.divergence.price) {
    renderDivArrows (overlays.divergence, "price");
    renderDivCallout (overlays.divergence);
  } else {
    clearDivArrows ("price");
    renderDivCallout (null);
  }

  if (on.levels !== false) {
    for (const lv of overlays.horizontals || []) {
      if (lv.price == null) continue;
      priceSeries.createPriceLine ({
        price: Number (lv.price),
        color: lv.color || "#8a94a6",
        lineWidth: lv.lineWidth || 1,
        lineStyle: lv.lineStyle != null ? lv.lineStyle : 2,
        axisLabelVisible: true,
        title: lv.title || "",
      });
    }
  }

  if (on.trendlines !== false) {
    for (const tl of overlays.trendlines || []) {
      if (!tlVisible (tl)) continue;
      if (tl.width != null && Number (tl.width) > 0) continue; // drawn as SVG zone
      const tp = tl.points || [];
      if (tp.length < 2) continue;
      addOverlayLine ([tp[0], tp[tp.length - 1]], {
        color: tl.color,
        lineWidth: tl.lineWidth,
        lineStyle: tl.lineStyle,
        title: tl.label || "",
      });
    }
  }

  if (on.wave !== false && overlays.wave_path && overlays.wave_path.length >= 2) {
    // Solid zigzag like the hand-drawn path in chap11 frames.
    addOverlayLine (overlays.wave_path, {
      color: "#4d8ef0",
      lineWidth: 2,
      lineStyle: 0,
      title: "Wave",
    });
  }
  priceSeries.setMarkers ([]);
  renderWaveLabels (on.wave !== false ? (overlays.elliott_labels || []) : []);
}

function showRecentBars () {
  const n = lastBars.length;
  if (!n) return;
  applyRange (n <= 250 ? { from: -0.5, to: n - 1 + 2 } : { from: n - 250, to: n + 2 });
}

function fitAll () { applyRange ({ from: -0.5, to: lastBars.length - 1 + 2 }); }

function syncRsiNow () {
  if (rsiChart && chart && rsiVisible ()) {
    const r = curRange ();
    if (r) rsiChart.timeScale ().setVisibleLogicalRange (r);
  }
}

function zoomChart (kind) {
  if (!chart || !lastBars.length) return;
  const n = lastBars.length;
  if (kind === "reset") return showRecentBars ();
  if (kind === "fit") return fitAll ();
  const r = curRange ();
  if (!r) return;
  const span = r.to - r.from;
  const f = kind === "in" ? 0.7 : 1 / 0.7;
  const ns = Math.max (10, Math.min (n * 1.5, span * f));
  applyRange ({ from: r.to - ns, to: r.to });
}

function setRangePreset (key) {
  if (!chart || !lastBars.length) return;
  const last = lastBars[lastBars.length - 1].time;
  if (key === "all") return fitAll ();
  const days = { "1m": 31, "3m": 92, "6m": 183, "1y": 366, "5y": 1827 }[key];
  if (!days) return;
  const lastSec = typeof last === "number" ? last : Date.parse (typeof last === "string" ? last : `${last.year}-${last.month}-${last.day}`) / 1000;
  const fromSec = lastSec - days * 86400;
  let idx = lastBars.findIndex ((b) => {
    const t = typeof b.time === "number" ? b.time : Date.parse (typeof b.time === "string" ? b.time : `${b.time.year}-${b.time.month}-${b.time.day}`) / 1000;
    return t >= fromSec;
  });
  if (idx < 0) idx = 0;
  applyRange ({ from: idx - 0.5, to: lastBars.length - 1 + 4 });
}

function paintChart (opts) {
  opts = opts || {};
  if (!lastBars.length) return;
  const keepRange = !opts.fit && chart
    ? chart.timeScale ().getVisibleRange ()
    : null;
  ensureChart ();
  priceSeries.setData (
    chartType === "line" ? lastBars.map ((b) => ({ time: b.time, value: b.close })) : lastBars
  );
  if (opts.fit || !keepRange) {
    showRecentBars ();
  } else {
    try { chart.timeScale ().setVisibleRange (keepRange); } catch (_) {
      showRecentBars ();
    }
  }
  if (layerOn.trade !== false) {
    addTradeLevels (
      lastTradeLevels.entry,
      lastTradeLevels.stop,
      lastTradeLevels.target
    );
  }
  if (lastOverlays) {
    applyDrawingOverlays (lastOverlays, layerOn);
  }
  // RSI is always on (not a filter). Div drawings are optional.
  if (lastOverlays && lastOverlays.rsi && lastOverlays.rsi.points && lastOverlays.rsi.points.length) {
    showRsi (lastOverlays.rsi, lastOverlays.divergence);
  } else {
    hideRsi ();
  }
  renderOverlayChrome (lastOverlays);
  if (window.drawingsRefresh) window.drawingsRefresh ();
  // Reposition HTML overlays after range/layout settles.
  requestAnimationFrame (() => {
    syncPriceAndRsi ();
    renderTrendZones ();
    if (layerOn.fib !== false && lastOverlays && (lastOverlays.fib_levels || []).length) {
      renderFibLabels (lastOverlays.fib_levels || []);
    } else {
      clearFibLabels ();
    }
    if (layerOn.wave !== false && lastOverlays && (lastOverlays.elliott_labels || []).length) {
      renderWaveLabels (lastOverlays.elliott_labels || []);
    } else {
      clearWaveLabels ();
    }
    if (layerOn.div !== false && lastOverlays && lastOverlays.divergence) {
      renderDivArrows (lastOverlays.divergence, "price");
      if (rsiVisible ()) renderDivArrows (lastOverlays.divergence, "rsi");
      renderDivCallout (lastOverlays.divergence);
    } else {
      clearDivArrows ();
      renderDivCallout (null);
    }
    if (window.drawingsRefresh) window.drawingsRefresh ();
    $ ("chartStack").classList.remove ("loading");
  });
}

function hideRsi () {
  $ ("rsiWrap").classList.add ("hidden");
  if (chart) {
    chart.applyOptions ({ timeScale: { visible: true } });
  }
}

function showRsi (overlayRsi, divergence) {
  $ ("rsiWrap").classList.remove ("hidden");
  ensureRsiChart ();
  clearRsiOverlaySeries ();
  // Dates only on the bottom (RSI) pane so it reads as one chart.
  chart.applyOptions ({ timeScale: { visible: false } });
  // Align RSI to the exact candle times so logical indices match 1:1.
  const byTime = new Map ();
  for (const p of overlayRsi.points || []) {
    byTime.set (p.time, p.value);
  }
  const pts = lastBars.map ((b) => {
    const v = byTime.get (b.time);
    return v == null ? { time: b.time } : { time: b.time, value: v };
  });
  if (!pts.length) {
    for (const p of overlayRsi.points || []) {
      pts.push (p.value == null ? { time: p.time } : { time: p.time, value: p.value });
    }
  }
  rsiSeries.setData (pts);
  rsiChart.applyOptions ({
    width: $ ("rsiChart").clientWidth,
    rightPriceScale: { minimumWidth: PRICE_SCALE_WIDTH },
  });
  chart.applyOptions ({
    width: $ ("chart").clientWidth,
    rightPriceScale: { minimumWidth: PRICE_SCALE_WIDTH },
  });
  const ob = overlayRsi.ob != null ? overlayRsi.ob : 70;
  const os = overlayRsi.os != null ? overlayRsi.os : 30;
  rsiSeries.createPriceLine ({
    price: ob,
    color: "#d4554c",
    lineWidth: 1,
    lineStyle: 2,
    axisLabelVisible: true,
    title: "OB",
  });
  rsiSeries.createPriceLine ({
    price: os,
    color: "#1f9d63",
    lineWidth: 1,
    lineStyle: 2,
    axisLabelVisible: true,
    title: "OS",
  });
  rsiSeries.setMarkers ([]);
  if (layerOn.div !== false && divergence) {
    renderDivArrows (divergence, "rsi");
  } else {
    clearDivArrows ("rsi");
  }
  syncPriceAndRsi ();
}

/** True if two prices are far enough apart to deserve separate axis labels. */
function levelsApart (a, b, ref) {
  if (a == null || b == null || Number.isNaN (a) || Number.isNaN (b)) return true;
  const base = Math.max (Math.abs (ref || a || b), 1);
  return Math.abs (Number (a) - Number (b)) / base >= 0.004; // ≥0.4%
}

function addTradeLevels (entry, stop, target) {
  const ref = Number (entry ?? stop ?? target ?? 0);
  const e = entry != null ? Number (entry) : null;
  const s = stop != null ? Number (stop) : null;
  const t = target != null ? Number (target) : null;

  // Prefer clear names over cryptic IN/OUT; skip a level if it sits on another.
  if (s != null) {
    priceSeries.createPriceLine ({
      price: s,
      color: "#d4554c",
      lineWidth: 2,
      lineStyle: 2,
      axisLabelVisible: true,
      title: "S",
    });
  }
  if (e != null) {
    priceSeries.createPriceLine ({
      price: e,
      color: "#4d8ef0",
      lineWidth: 2,
      lineStyle: 0,
      axisLabelVisible: true,
      title: "E",
    });
  }
  // Target only if meaningfully away from entry (avoids 1158/1159 pile-up).
  if (t != null && levelsApart (t, e, ref) && levelsApart (t, s, ref)) {
    priceSeries.createPriceLine ({
      price: t,
      color: "#1f9d63",
      lineWidth: 2,
      lineStyle: 2,
      axisLabelVisible: true,
      title: "T",
    });
  }
}

let sortKey = "prob";
let searchQ = "";
const statusOn = new Set ();
let showClosed = false;
let kbdIdx = -1;
let starred = new Set ();
try { starred = new Set (JSON.parse (localStorage.getItem ("starred.v1") || "[]")); } catch (_) { /* ignore */ }
function saveStars () { try { localStorage.setItem ("starred.v1", JSON.stringify ([...starred])); } catch (_) {} }
function isStarred (s) { return starred.has (s.id) || starred.has (s.symbol); }
function toggleStar (id) {
  const s = cachedSignals.find ((r) => r.id === id);
  if (!s) return;
  if (isStarred (s)) { starred.delete (s.id); starred.delete (s.symbol); } else starred.add (s.symbol);
  saveStars ();
  renderList ();
  syncPanelStar ();
}
function syncPanelStar () {
  const s = cachedSignals.find ((r) => r.id === activeId);
  const b = $ ("pStar");
  if (!b || !s) return;
  const on = isStarred (s);
  b.classList.toggle ("on", on);
  b.textContent = on ? "★" : "☆";
}
const CLOSED = new Set (["stopped", "target", "expired"]);
const ST_LABEL = { waiting: "Waiting", active: "Active", target: "Target hit", stopped: "Stopped", expired: "Expired", unknown: "—" };
function stOf (s) { return (s.trade_status && s.trade_status.status) || "unknown"; }
function statusChip (ts) {
  if (!ts) return "";
  const st = ts.status || "unknown";
  let extra = "";
  if (ts.pnl_pct != null && st !== "expired") {
    const cls = ts.pnl_pct >= 0 ? "pos" : "neg";
    const sg = (v) => { v = Math.abs (v) < 0.005 ? 0 : v; return (v > 0 ? "+" : "") + v; };
    extra = ` <span class="pnl ${cls}">${ts.pnl_r != null ? `${sg (ts.pnl_r)}R` : `${sg (ts.pnl_pct)}%`}</span>`;
  }
  const tips = [];
  if (ts.pnl_pct != null && st !== "expired") tips.push (`Open P&L ${ts.pnl_pct > 0 ? "+" : ""}${ts.pnl_pct}% (R = multiples of entry-to-stop risk)`);
  if (ts.bars != null) tips.push (`${ts.bars} bars since signal`);
  const tip = escHtml (tips.join (" · "));
  return `<span class="stChip ${st}" title="${tip}">${ST_LABEL[st] || st}${extra}</span>`;
}

function filteredSignals () {
  const q = searchQ.trim ().toLowerCase ();
  const rows = cachedSignals.filter ((s) => {
    const band = (s.probability_band || "").toLowerCase ();
    if (band === "low") return false;
    if (bandFilter !== "all" && band !== bandFilter) return false;
    if (hzFilter !== "all" && (s.horizon || "short").toLowerCase () !== hzFilter) return false;
    const st = stOf (s);
    if (!showClosed && CLOSED.has (st)) return false;
    const stF = [...statusOn].filter ((k) => k !== "starred");
    if (stF.length && !stF.includes (st)) return false;
    if (statusOn.has ("starred") && !isStarred (s)) return false;
    if (divOnly && !s.divergence_info) return false;
    if (q) {
      const hay = [s.symbol, s.display_symbol, s.sector, s.pattern].join (" ").toLowerCase ();
      if (!hay.includes (q)) return false;
    }
    return true;
  });
  const num = (v, d) => (v != null && !isNaN (Number (v)) ? Number (v) : d);
  const key = maxProfitOn ? "profit" : sortKey;
  const f = {
    prob: (s) => num (s.probability, 0),
    rr: (s) => num (s.reward_risk, -Infinity),
    profit: (s) => num (s.profit_pct, -Infinity),
    newest: (s) => num (s.bar_time, 0),
  }[key] || ((s) => num (s.probability, 0));
  return rows.slice ().sort ((a, b) => (f (b) - f (a)) || (num (b.probability, 0) - num (a.probability, 0)));
}

function exportCsv () {
  const rows = filteredSignals ();
  const cols = ["symbol", "sector", "trade_type", "probability", "entry_level", "stop_loss", "target", "reward_risk", "profit_pct", "status", "pnl_pct", "pnl_r", "pattern"];
  const esc = (v) => { const x = v == null ? "" : String (v); return /[",\n]/.test (x) ? `"${x.replace (/"/g, '""')}"` : x; };
  const lines = [cols.join (",")];
  for (const s of rows) {
    const ts = s.trade_status || {};
    const o = { ...s, status: ts.status, pnl_pct: ts.pnl_pct, pnl_r: ts.pnl_r };
    lines.push (cols.map ((c) => esc (o[c])).join (","));
  }
  const blob = new Blob ([lines.join ("\n")], { type: "text/csv" });
  const a = document.createElement ("a");
  a.href = URL.createObjectURL (blob);
  a.download = `signals_${new Date ().toISOString ().slice (0, 10)}.csv`;
  a.click ();
  setTimeout (() => URL.revokeObjectURL (a.href), 1000);
}

let curPanel = null;
function renderPanelExtras (s) {
  curPanel = s;
  const st = $ ("pStatus");
  if (s.trade_status) { st.outerHTML = `<div id="pStatus">${statusChip (s.trade_status)}</div>`; }
  else st.classList.add ("hidden");
  const rs = s.rule_stats;
  const bt = $ ("btCard");
  if (rs && rs.trades != null) {
    const wr = rs.win_rate != null ? `${Math.round (rs.win_rate * (rs.win_rate <= 1 ? 100 : 1))}%` : "—";
    const fx = (v, d = 2) => (v != null && !isNaN (v) ? Number (v).toFixed (d) : "—");
    $ ("btBody").innerHTML = `<div><span>Trades</span><b>${rs.trades}</b></div><div><span>Win</span><b>${wr}</b></div><div><span>Avg R</span><b>${fx (rs.avg_r_net)}</b></div><div><span>PF</span><b>${fx (rs.pf)}</b></div>`;
    bt.classList.remove ("hidden");
  } else bt.classList.add ("hidden");
  renderExitPlan (s);
  renderHistLine (s);
  renderSizer ();
  syncPanelStar ();
}
function renderExitPlan (s) {
  const card = $ ("exitCard");
  const p = s.panel || {};
  const xp = s.exit_plan || p.exit_plan;
  if (!xp) { card.classList.add ("hidden"); return; }
  $ ("pHz").innerHTML = hzChip ({ ...s, horizon: s.horizon || xp.horizon });
  $ ("exitText").textContent = xp.text && xp.time_stop && xp.text.includes ("Time stop") ? xp.text : [xp.text, xp.time_stop].filter (Boolean).join (" ");
  const nb = Number (s.max_hold_bars ?? xp.max_hold_bars);
  const fmt = (d) => d.toLocaleDateString ("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const tdate = s.bar_time && nb ? fmt (addTradingDays (Number (s.bar_time), nb, s.timeframe === "1wk")) : "—";
  const ts = s.trade_status || {};
  const trail = ts.trail_stop ?? xp.trail_stop_now;
  const md = s.expected_median_hold_days ?? xp.median_hold_days;
  const cells = [["Time stop", tdate], ["Max hold", xp.max_hold_label || s.max_hold_label || "—"]];
  if (xp.method === "atr_trail") cells.push (["Trail stop", trail != null ? trail : "—"]);
  cells.push (["Typical hold", md != null ? `${md} days` : "—"]);
  $ ("exitGrid").innerHTML = cells.map (([k, v]) => `<div><span>${k}</span><b>${escHtml (String (v))}</b></div>`).join ("");
  card.classList.remove ("hidden");
}
function renderSizer () {
  const s = curPanel;
  const out = $ ("sizeOut");
  if (!s || !out) return;
  const p = s.panel || {};
  const entry = Number (p.entry_level ?? s.entry_level), stop = Number (p.stop_loss ?? s.stop_loss), tgt = Number (p.target ?? s.target);
  const cap = Number ($ ("capIn").value), risk = Number ($ ("riskIn").value);
  const per = Math.abs (entry - stop);
  const inr = (v) => "₹" + Math.round (v).toLocaleString ("en-IN");
  if (!(per > 0) || !(cap > 0) || !(risk > 0)) { out.innerHTML = `<div><span>Qty</span><b>—</b></div>`; return; }
  const qty = Math.floor ((cap * risk / 100) / per);
  out.innerHTML = `<div><span>Qty</span><b>${qty}</b></div><div><span>Capital</span><b>${inr (qty * entry)}</b></div><div><span>Max loss</span><b>${inr (qty * per)}</b></div><div><span>Target P</span><b>${isNaN (tgt) ? "—" : inr (qty * Math.abs (tgt - entry))}</b></div>`;
}

function renderList () {
  const list = $ ("signalList");
  list.innerHTML = "";
  const rows = filteredSignals ();
  if (!rows.length) {
    const msg = rescanInFlight ? "Scanning…" : "No qualifying signals";
    list.innerHTML = `<div class="row" style="color:var(--muted)">${msg}</div>`;
    return;
  }
  for (const s of rows) {
    const btn = document.createElement ("button");
    btn.type = "button";
    btn.className = "row" + (s.id === activeId ? " active" : "");
    btn.dataset.id = s.id;
    const band = (s.probability_band || "").toLowerCase ();
    const bandLabel = band ? band.toUpperCase () : "—";
    const ow = s.oos_win;
    const likepct = ow ? `OOS win ${Math.round (ow.win_rate * 100)}% (${Math.round (ow.lo * 100)}–${Math.round (ow.hi * 100)})` : s.probability != null ? `Win ${Math.round (s.probability * 100)}%` : "—";
    const trade = (s.trade_type || s.side || "").toUpperCase () || "—";
    const profit =
      s.profit_pct != null ? `Upside ${Math.abs (Number (s.profit_pct))}%` : (s.profit_pct_label ? `Upside ${String (s.profit_pct_label).replace (/^[+]/, "")}` : "—");
    const entry = s.entry_level != null ? s.entry_level : "—";
    const stop = s.stop_loss != null ? s.stop_loss : "—";
    const exit = s.target != null ? s.target : "—";
    const side = (s.trade_type || s.side || "").toLowerCase ();
    const pnum = s.probability != null ? Math.round (s.probability * 100) : null;
    const sec = s.sector || "";
    const rr = rrLabel (s.reward_risk);
    btn.innerHTML = `
      <div class="s1">
        <span class="rSym">${escHtml (displayName (s))}</span>
        ${sec ? `<span class="rSec">${escHtml (sec)}</span>` : ""}
        <span class="sideBadge ${escHtml (side)}">${escHtml (trade)}</span>
        <span class="rowStar${isStarred (s) ? " on" : ""}" data-star="${escHtml (s.id)}" title="Star">${isStarred (s) ? "★" : "☆"}</span>
      </div>
      <div class="s1b">${statusChip (s.trade_status)}${hzChip (s)}<span class="likePct band ${band}" title="Historical win rate of this setup (${bandLabel})">${likepct}</span><span class="profit" title="Distance from entry to target">${profit}</span>${divTag (s.divergence_info)}</div>
      <div class="s2"><span class="kv"><b>E</b>${entry}</span><span class="kv"><b>S</b>${stop}</span><span class="kv"><b>T</b>${exit}</span>${rr ? `<span class="kv"><b>R:R</b>${rr}</span>` : ""}${s.remaining_rr != null ? `<span class="kv" title="Reward:risk left from the latest close; signal age in bars"><b>Now</b>${rrLabel (s.remaining_rr)} · ${s.age_bars}b</span>` : ""}${confluenceNote (s.confluence_patterns, s.divergence_info)}</div>`;
    btn.onclick = (ev) => {
      if (ev.target.closest ("[data-star]")) { ev.stopPropagation (); toggleStar (s.id); return; }
      openSignal (s.id);
    };
    list.appendChild (btn);
  }
}

function rrLabel (rr) {
  if (rr == null || rr === "" || Number.isNaN (Number (rr))) return "";
  return Number (rr).toFixed (1);
}

function divTag (di) {
  if (!di || !di.type) return "";
  const up = di.type === "regular_bullish";
  const cls = di.agrees ? "divTag agree" : "divTag info";
  return ` <span class="${cls}" title="Information only — not a trade signal">RSI div ${up ? "↑" : "↓"}${di.agrees ? "" : " · info"}</span>`;
}

function confluenceNote (cp, di) {
  const base = Array.isArray (cp) ? cp.slice (1) : [];
  if (di && di.agrees) base.push ("RSI divergence (info)");
  if (!base.length) return "";
  const n = base.length;
  const names = base.map ((x) => String (x).replace (/\s*\(?\b(?:per\s+)?ch\d+[a-z]?-\d{3}\b\)?/gi, "").trim ()).filter (Boolean);
  return ` <span class="confl" title="Agreeing setups: ${escHtml (names.join (", "))}">+${n} agreeing setup${n === 1 ? "" : "s"}</span>`;
}

function fmtRunAt (v) {
  const d = new Date (String (v).replace (" ", "T"));
  if (isNaN (d)) return String (v);
  const m = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth ()];
  const p = (x) => String (x).padStart (2, "0");
  return `${d.getDate ()} ${m} ${d.getFullYear ()}, ${p (d.getHours ())}:${p (d.getMinutes ())}`;
}

function updateMeta () {
  const n = filteredSignals ().length;
  const total = cachedSignals.filter (
    (s) => (s.probability_band || "").toLowerCase () !== "low"
  ).length;
  const countLabel = (bandFilter === "all" && hzFilter === "all" && !divOnly) ? `${total} signals` : `${n} / ${total} signals`;
  const parts = [countLabel];
  const ran = cachedMeta.run_at || cachedMeta.scanned_at;
  if (ran) parts.push (`scanned ${fmtRunAt (ran)}`);
  if (cachedMeta.shorts_excluded) parts.push (`${cachedMeta.shorts_excluded} short signal(s) hidden: needs F&O (cash shorts are intraday only)`);
  $ ("scanMeta").textContent = parts.join (" · ");

  const banner = $ ("stanceBanner");
  if (cachedMeta.suppressed_count && cachedMeta.stance_note) {
    $ ("stanceText").textContent = cachedMeta.stance_note;
    banner.classList.toggle ("hidden", stanceDismissed);
  } else if (cachedMeta.suppressed_count) {
    $ ("stanceText").textContent = `${cachedMeta.suppressed_count} stock(s) hidden because they don't meet the history requirement.`;
    banner.classList.toggle ("hidden", stanceDismissed);
  } else {
    banner.classList.add ("hidden");
  }
}

function looksLikeTemplateWhy (text) {
  if (!text) return true;
  return (
    text.includes ("look to buy.")
    || text.includes ("look to sell.")
    || text.includes ("look to short.")
    || text.includes ("setup flagged.")
    || (text.includes ("Likelihood ") && text.includes ("graded, not a yes/no"))
  );
}

async function postExplain (ids, { force = false } = {}) {
  const need = ids
    .filter ((id) => {
      if (!id) return false;
      if (force) return true;
      const have = explainCache[id];
      if (!have) return true;
      // Re-fetch template composer text so Groq can replace it.
      return looksLikeTemplateWhy (have);
    })
    .slice (0, BATCH);
  if (!need.length) return {};
  const res = await fetch ("/api/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify ({ ids: need, force: true }),
  });
  if (!res.ok) return {};
  const data = await res.json ();
  const map = data.explanations || {};
  Object.assign (explainCache, map);
  if (activeId && explainCache[activeId] && $ ("pAiWhy")) {
    $ ("pAiWhy").textContent = explainCache[activeId];
  }
  return map;
}

function startExplainBatches (ids) {
  if (explainQueueStarted) return;
  explainQueueStarted = true;
  const first = ids.slice (0, BATCH);
  const second = ids.slice (BATCH, BATCH * 2);
  postExplain (first).then (() => {
    if (second.length) {
      setTimeout (() => { postExplain (second); }, 50);
    }
  });
}

async function ensureExplainFor (id) {
  if (explainCache[id]) return explainCache[id];
  const rows = filteredSignals ();
  const idx = rows.findIndex ((s) => s.id === id);
  const start = idx >= 0 ? Math.floor (idx / BATCH) * BATCH : 0;
  const batch = rows.slice (start, start + BATCH).map ((s) => s.id);
  await postExplain (batch.length ? batch : [id]);
  return explainCache[id] || null;
}

async function loadList () {
  explainQueueStarted = false;
  const res = await fetch ("/api/signals");
  const data = await res.json ();
  cachedSignals = data.signals || [];
  cachedMeta = {
    scanned_at: data.scanned_at,
    data_as_of: data.data_as_of,
    run_at: data.run_at,
    suppressed_count: data.suppressed_count || 0,
    shorts_excluded: data.shorts_excluded || 0,
    stance_note: data.stance_note,
    divergence_only: data.divergence_only || [],
  };
  { const c = $ ("divFilterBtn"); if (c) c.title = `Show only signals with a recent RSI divergence. Information only — not a trade signal.${cachedMeta.divergence_only.length ? ` ${cachedMeta.divergence_only.length} other stock(s) have a divergence but no signal: ${cachedMeta.divergence_only.map ((d) => `${d.symbol} ${d.type === "regular_bullish" ? "↑" : "↓"}`).join (", ")}` : ""}`; }
  for (const s of cachedSignals) {
    if (s.ai_why) explainCache[s.id] = s.ai_why;
  }
  updateMeta ();
  renderList ();
  const rows = filteredSignals ();
  if (!rows.length) {
    $ ("emptyState").classList.remove ("hidden");
    $ ("signalPanel").classList.add ("hidden");
    return;
  }
  startExplainBatches (rows.map ((s) => s.id));
  const keep = rows.find ((s) => s.id === activeId);
  openSignal (keep ? keep.id : rows[0].id);
}

function syncChartTfChips () {
  const bar = $ ("chartTfBar");
  if (!bar) return;
  [...bar.querySelectorAll ("[data-chart-tf]")].forEach ((el) => {
    el.classList.toggle ("active", el.dataset.chartTf === chartTf);
    el.disabled = chartTfLoading;
  });
}

function tfChipLabel (tf) {
  if (tf === "1h") return "1H";
  if (tf === "1d") return "1D";
  if (tf === "1wk") return "1W";
  if (tf === "1mo") return "1M";
  return tf;
}

async function loadChartFor (id, symbol, tradeLevels, seq) {
  $ ("chartStack").classList.add ("loading");
  let bars = [];
  let overlays = null;
  let label = tfChipLabel (chartTf);
  try {
    const cr = await fetch (
      `/api/chart?id=${encodeURIComponent (id)}&interval=${encodeURIComponent (chartTf)}`
    );
    if (seq !== openSeq) return;
    if (cr.ok) {
      const cd = await cr.json ();
      if (cd.error) throw new Error (cd.error);
      if (cd.bars && cd.bars.length) bars = cd.bars;
      overlays = cd.overlays || null;
      if (cd.timeframe_label) label = cd.timeframe_label;
    } else if (cr.status === 404) {
      await loadList ();
      return;
    }
  } catch (_) { /* ohlcv fallback */ }

  if (seq !== openSeq) return;

  if (!bars.length && symbol) {
    try {
      const o = await fetch (
        `/api/ohlcv?symbol=${encodeURIComponent (symbol)}&interval=${encodeURIComponent (chartTf)}`
      );
      if (seq !== openSeq) return;
      const od = await o.json ();
      bars = od.bars || [];
      if (od.timeframe_label) label = od.timeframe_label;
    } catch (_) { /* empty chart */ }
  }

  if (seq !== openSeq) return;

  lastBars = bars.map ((b) => ({
    time: b.time,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
  }));
  lastOverlays = overlays;
  if (tlDefaultPending) {
    tlDefaultPending = false;
    // Declutter: show only the strongest support, resistance and horizontal by default.
    const seen = new Set ();
    const touches = (tl) => { const m = /\((\d+) touch/.exec (tl.label || ""); return m ? Number (m[1]) : 0; };
    const tls = ((overlays && overlays.trendlines) || []).slice ().sort ((a, b) => touches (b) - touches (a));
    for (const tl of tls) {
      const k = tl.kind || "other";
      if (seen.has (k)) tlOff.add (String (tl.id)); else seen.add (k);
    }
  }
  const lv = (overlays && overlays.levels) || {};
  lastTradeLevels = {
    entry: lv.entry != null ? lv.entry : tradeLevels.entry,
    stop: lv.stop != null ? lv.stop : tradeLevels.stop,
    target: lv.target != null ? lv.target : tradeLevels.target,
  };
  paintChart ({ fit: true });
}

async function openSignal (id, opts) {
  const keepLayers = !!(opts && opts.keepLayers);
  const seq = ++openSeq;
  activeId = id;
  renderList ();
  {
    // Show the clicked symbol right away so header never lags the list/chart.
    const row = cachedSignals.find ((r) => r.id === id);
    if (row && panelId !== id) $ ("pSymbol").textContent = row.display_symbol || displayName (row);
  }

  const res = await fetch (`/api/signal?id=${encodeURIComponent (id)}`);
  if (seq !== openSeq) return;
  if (!res.ok) {
    if (res.status === 404) await loadList ();
    return;
  }
  const s = await res.json ();
  const p = s.panel || {};

  $ ("emptyState").classList.add ("hidden");
  $ ("signalPanel").classList.remove ("hidden");

  const shown = s.display_symbol || p.display_symbol || displayName (s);
  $ ("pSymbol").textContent = shown;
  {
    const row0 = cachedSignals.find ((r) => r.id === id) || {};
    const sec = s.sector || p.sector || row0.sector || "";
    $ ("pSector").textContent = sec;
    $ ("pSector").classList.toggle ("hidden", !sec);
    const ag = s.confluence_details || [];
    $ ("pAgree").innerHTML = ag.length
      ? `<ul class="agreeList">${ag.map ((a) => `<li>${escHtml (a.name)}${a.meaning ? `<div class="agreeWhy">${escHtml (a.meaning)}</div>` : ""}</li>`).join ("")}</ul>`
      : "";
    $ ("pAgreeRow").classList.toggle ("hidden", !ag.length);
  }
  panelId = id;
  syncChartTfChips ();

  const side = (p.trade_type || p.side || s.trade_type || s.side || "").toLowerCase ();
  const badge = $ ("pSide");
  badge.textContent = side || "—";
  badge.className = `sideBadge ${side}`;

  const band = (p.probability_band || s.probability_band || "low").toLowerCase ();
  const prob = p.probability != null ? p.probability : s.probability;
  const pct = prob != null ? Math.round (prob * 100) : null;
  const pctLabel = pct != null ? `Win ${pct}%` : "—";
  // Badge keeps HIGH/MED; Likelihood field is % only.
  $ ("pProb").textContent = pct != null ? `${band.toUpperCase ()} · Win ${pct}%` : "—";
  $ ("pProb").className = `probBadge ${band}`;
  $ ("pProbDetail").textContent = pctLabel;

  $ ("pTradeType").textContent = side || "—";
  $ ("pEntry").textContent = p.entry_level != null ? String (p.entry_level) : "—";
  $ ("pStop").textContent = p.stop_loss != null ? String (p.stop_loss) : "—";
  const target = p.target != null ? p.target : p.exit_level;
  $ ("pTarget").textContent = target != null ? String (target) : "—";
  {
    const pp =
      p.profit_pct != null ? p.profit_pct
        : s.profit_pct != null ? s.profit_pct
          : null;
    $ ("pProfit").textContent =
      pp != null ? `Upside ${Math.abs (Number (pp))}%` : (p.profit_pct_label || s.profit_pct_label || "—");
  }

  {
    const row = cachedSignals.find ((r) => r.id === id) || {};
    const rr = p.reward_risk != null ? p.reward_risk : (s.reward_risk != null ? s.reward_risk : row.reward_risk);
    const cp = p.confluence_patterns || s.confluence_patterns || row.confluence_patterns;
    const di = s.divergence_info || row.divergence_info;
    $ ("pRR").innerHTML = (rrLabel (rr) || "—") + confluenceNote (cp, di) + divTag (di);
    renderPanelExtras (s);
  }

  const whyEl = $ ("pAiWhy");
  const cachedWhy = explainCache[id] || p.ai_why || s.ai_why;
  if (cachedWhy) {
    explainCache[id] = cachedWhy;
    whyEl.textContent = cachedWhy;
  } else {
    whyEl.innerHTML = '<span class="skel"></span><span class="skel"></span><span class="skel short"></span><span class="sr">Writing explanation…</span>';
    ensureExplainFor (id).then ((text) => {
      if (activeId === id) {
        whyEl.textContent = text || "Explanation unavailable — try Rescan.";
      }
    }).catch (() => {
      if (activeId === id) whyEl.textContent = "Explanation unavailable — try Rescan.";
    });
  }

  if (!keepLayers) {
  hideRsi ();
  tlOff = new Set ();
  tlDefaultPending = true;
  tlMenuOpen = false;
  layerOn = {
    trade: true,
    fib: true,
    div: true,
    wave: true,
    trendlines: true,
    levels: true,
    rsi: true,
  };
  }
  await loadChartFor (
    id,
    s.symbol,
    { entry: p.entry_level, stop: p.stop_loss, target },
    seq
  );
}

$ ("overlayToggles").addEventListener ("click", (ev) => {
  const cb = ev.target.closest ("input[data-tl]");
  if (cb) {
    if (cb.checked) tlOff.delete (cb.dataset.tl); else tlOff.add (cb.dataset.tl);
    if (cb.checked) layerOn.trendlines = true;
    paintChart ({ fit: false });
    return;
  }
  if (ev.target.closest (".tlRow")) return;
  const ds = ev.target.closest ("[data-divscale]");
  if (ds) { setDivArrowScale (divArrowScale + Number (ds.dataset.divscale)); return; }
  if (ev.target.closest ("[data-tlmenu]")) {
    tlMenuOpen = !tlMenuOpen;
    paintChart ({ fit: false });
    return;
  }
  if (ev.target.closest ("[data-tlall]") || ev.target.closest ("[data-tlnone]")) {
    const none = !!ev.target.closest ("[data-tlnone]");
    tlOff = new Set ();
    if (none) for (const tl of (lastOverlays && lastOverlays.trendlines) || []) tlOff.add (String (tl.id));
    else layerOn.trendlines = true;
    paintChart ({ fit: false });
    return;
  }
  const btn = ev.target.closest ("[data-layer]");
  if (!btn) return;
  const key = btn.dataset.layer;
  layerOn[key] = !(layerOn[key] !== false);
  paintChart ({ fit: false });
});

function applyListFilter () {
  updateMeta ();
  renderList ();
  const rows = filteredSignals ();
  if (!rows.length) {
    $ ("emptyState").classList.remove ("hidden");
    $ ("signalPanel").classList.add ("hidden");
    return;
  }
  explainQueueStarted = false;
  startExplainBatches (rows.map ((s) => s.id));
  const keep = rows.find ((s) => s.id === activeId);
  openSignal (keep ? keep.id : rows[0].id);
}

async function runRescan () {
  if (rescanInFlight) return;
  rescanInFlight = true;
  const btn = $ ("rescanBtn");
  btn.disabled = true;
  btn.classList.add ("busy");
  btn.querySelector (".lbl").textContent = "Scanning…";
  try {
    // Scan stays on weekly (his primary); chart TF is independent view.
    const res = await fetch ("/api/rescan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify ({ interval: "1d" }),
    });
    if (!res.ok) throw new Error ("rescan failed");
    activeId = null;
    for (const k of Object.keys (explainCache)) delete explainCache[k];
    sectorsLoaded = false;
    histData = null;
    await loadList ();
    if (viewMode === "sectors") loadSectors ();
  } finally {
    rescanInFlight = false;
    btn.disabled = false;
    btn.classList.remove ("busy");
    btn.querySelector (".lbl").textContent = "Rescan";
  }
}

$ ("bandFilters").addEventListener ("click", (ev) => {
  const btn = ev.target.closest ("[data-band]");
  if (!btn) return;
  bandFilter = btn.dataset.band;
  [...$ ("bandFilters").querySelectorAll (".chip")].forEach ((el) => {
    el.classList.toggle ("active", el.dataset.band === bandFilter);
  });
  applyListFilter ();
});

$ ("horizonFilters").addEventListener ("click", (ev) => {
  const btn = ev.target.closest ("[data-hz]");
  if (!btn) return;
  hzFilter = btn.dataset.hz;
  [...$ ("horizonFilters").querySelectorAll (".chip")].forEach ((el) => el.classList.toggle ("active", el.dataset.hz === hzFilter));
  applyListFilter ();
});

$ ("divFilterBtn").addEventListener ("click", () => {
  divOnly = !divOnly;
  const b = $ ("divFilterBtn");
  b.classList.toggle ("active", divOnly);
  b.setAttribute ("aria-pressed", divOnly ? "true" : "false");
  applyListFilter ();
});

$ ("maxProfitBtn").addEventListener ("click", () => {
  maxProfitOn = !maxProfitOn;
  const btn = $ ("maxProfitBtn");
  btn.classList.toggle ("active", maxProfitOn);
  btn.setAttribute ("aria-pressed", maxProfitOn ? "true" : "false");
  applyListFilter ();
});

$ ("chartTfBar").addEventListener ("click", async (ev) => {
  const btn = ev.target.closest ("[data-chart-tf]");
  if (!btn || chartTfLoading) return;
  const next = btn.dataset.chartTf;
  if (!CHART_TF_OPTIONS.includes (next) || next === chartTf) return;
  chartTf = next;
  syncChartTfChips ();
  if (!activeId) return;
  chartTfLoading = true;
  syncChartTfChips ();
  try {
    // Re-open through openSignal so header, list highlight and chart stay paired
    // (a bare chart reload could race an in-flight openSignal for another id).
    await openSignal (activeId, { keepLayers: panelId === activeId });
  } finally {
    chartTfLoading = false;
    syncChartTfChips ();
  }
});

$ ("rescanBtn").onclick = () => runRescan ();

function syncChartTypeChips () {
  const bar = $ ("chartTypeBar");
  if (!bar) return;
  [...bar.querySelectorAll ("[data-chart-type]")].forEach ((el) => {
    el.classList.toggle ("active", el.dataset.chartType === chartType);
  });
}

$ ("chartTypeBar").addEventListener ("click", (ev) => {
  const btn = ev.target.closest ("[data-chart-type]");
  if (!btn) return;
  const next = btn.dataset.chartType;
  if (next === chartType || (next !== "line" && next !== "candles")) return;
  chartType = next;
  try { localStorage.setItem ("chartType.v2", chartType); } catch (_) { /* ignore */ }
  syncChartTypeChips ();
  if (lastBars.length) paintChart ({ fit: false });
});

/* ---------- Sectors view ---------- */

function escHtml (v) {
  return String (v == null ? "" : v).replace (/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function sparkSvg (spark, side) {
  const vals = (spark || []).map ((p) => Number (p && p.value)).filter ((v) => Number.isFinite (v));
  if (vals.length < 2) return '<svg class="spark" viewBox="0 0 100 30"></svg>';
  const min = Math.min (...vals);
  const max = Math.max (...vals);
  const span = max - min || 1;
  const pts = vals.map ((v, i) =>
    `${((i / (vals.length - 1)) * 100).toFixed (2)},${(28 - ((v - min) / span) * 26).toFixed (2)}`
  ).join (" ");
  const up = vals[vals.length - 1] >= vals[0];
  const color = up ? "#22c55e" : "#ef4444";
  const gid = `sg${Math.random ().toString (36).slice (2, 8)}`;
  return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0.28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><polygon points="0,30 ${pts} 100,30" fill="url(#${gid})"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

async function loadSectors () {
  const grid = $ ("sectorGrid");
  grid.innerHTML = '<div class="sectorEmpty">Loading sectors…</div>';
  try {
    const res = await fetch ("/api/sectors");
    if (!res.ok) throw new Error ("bad");
    const data = await res.json ();
    const sectors = data.sectors || [];
    if (!sectors.length) {
      grid.innerHTML = '<div class="sectorEmpty">No sector data</div>';
      return;
    }
    grid.innerHTML = sectors.map ((sec) => {
      const rows = (sec.signals || []).slice (0, 5).map ((r) => {
        const side = (r.trade_type || "").toLowerCase ();
        const pct = r.probability != null ? `${Math.round (r.probability * 100)}%` : "—";
        const rr = rrLabel (r.reward_risk);
        const f = (v) => (v != null ? escHtml (v) : "—");
        return `<button type="button" class="secRow" data-id="${escHtml (r.id)}">
          <div class="secRowTop">
            <span class="secSym">${escHtml (r.display_symbol || r.symbol || "")}</span>
            <span class="sideBadge ${escHtml (side)}">${escHtml (side || "—")}</span>
            <span class="secPct">${pct}</span>
          </div>
          <div class="secHz">${hzChip (r)}</div>
          ${sparkSvg (r.spark, side)}
          <div class="secRowBot">E ${f (r.entry_level)} · S ${f (r.stop_loss)} · T ${f (r.target)}${rr ? ` · R:R ${rr}` : ""}</div>
        </button>`;
      }).join ("");
      return `<section class="sectorCard"><h3>${escHtml (sec.name || "Other")}<span>${(sec.signals || []).length}</span></h3>${rows || '<div class="sectorEmpty">No signals</div>'}</section>`;
    }).join ("");
    sectorsLoaded = true;
  } catch (_) {
    grid.innerHTML = '<div class="sectorEmpty">Sectors unavailable</div>';
  }
}

function setView (mode) {
  viewMode = mode;
  [...$ ("viewTabs").querySelectorAll ("[data-view]")].forEach ((el) => {
    el.classList.toggle ("active", el.dataset.view === mode);
  });
  $ ("signalsView").classList.toggle ("hidden", mode !== "signals");
  $ ("sectorsView").classList.toggle ("hidden", mode !== "sectors");
  $ ("historyView").classList.toggle ("hidden", mode !== "history");
  $ ("backtestView").classList.toggle ("hidden", mode !== "backtest");
  if (mode === "history") loadHistory ();
  if (mode === "backtest") btOpen ();
  if (mode === "sectors") siRefresh ();
  if (mode === "signals" && chart) {
    requestAnimationFrame (() => {
      chart.applyOptions ({ width: $ ("chart").clientWidth });
      if (rsiChart) rsiChart.applyOptions ({ width: $ ("rsiChart").clientWidth });
      if (lastBars.length) paintChart ({ fit: false });
    });
  }
}

$ ("viewTabs").addEventListener ("click", (ev) => {
  const btn = ev.target.closest ("[data-view]");
  if (btn) setView (btn.dataset.view);
});

/* ---------- Sector Intelligence (data: /api/sector-intel, or data/sector_intel.json on the static site) ---------- */
let siData = null, siPromise = null;
let siMode = "intel", siTab = "sectors";
let siSort = { key: "score", dir: -1 };
let siOpen = new Set ();
const siAl = { q: "", sector: "", key: "align_score", dir: -1, limit: 200 };
const SI_STAGES = ["Early Markup", "Established Markup", "Reaccumulation", "Accumulation", "Redistribution", "Distribution", "Markdown"];
const siSlug = (s) => String (s || "na").toLowerCase ().replace (/[^a-z]+/g, "-");
const siNum = (v) => (v != null && v !== "" && Number.isFinite (Number (v)));
const siPct = (v, d = 1) => (siNum (v) ? `<span class="${Number (v) >= 0 ? "pos" : "neg"}">${Number (v) >= 0 ? "+" : ""}${Number (v).toFixed (d)}%</span>` : '<span class="siDim">—</span>');
const siTxt = (v) => (v == null || v === "" ? '<span class="siDim">—</span>' : escHtml (v));
const siStageBadge = (st) => (st ? `<span class="stBadge st-${siSlug (st)}">${escHtml (st)}</span>` : '<span class="siDim">—</span>');
const siAlPill = (a) => (a ? `<span class="alPill al-${siSlug (a)}">${escHtml (a)}</span>` : '<span class="siDim">—</span>');
const siArrow = (t) => (t === "Rising" ? '<span class="pos" title="Rising">▲</span>' : t === "Falling" ? '<span class="neg" title="Falling">▼</span>' : t ? '<span class="siDim" title="Sideways">►</span>' : "");
function siLoad () {
  if (!siPromise) {
    siPromise = fetch ("/api/sector-intel").then ((r) => (r.ok ? r.json () : null)).then ((j) => {
      siData = j && !j.error ? j : null;
      if (!siData) siPromise = null;
      return siData;
    }).catch (() => { siPromise = null; return null; });
  }
  return siPromise;
}
window.sectorIntel = siLoad;
window.sectorIntelIndex = (d) => {
  const by = {};
  ((d && d.sectors) || []).forEach ((s) => { by[s.name] = s; });
  return by;
};

function siRefresh () {
  if (siMode === "charts") { if (!sectorsLoaded) loadSectors (); return; }
  const body = $ ("siBody");
  if (!siData) body.innerHTML = '<div class="sectorEmpty">Loading sector intelligence…</div>';
  siLoad ().then (() => siRender ());
}

function siMarketCard (m, d) {
  if (!m) return "";
  const sc = siNum (m.score) ? Math.max (0, Math.min (100, Number (m.score))) : null;
  const cls = sc == null ? "" : sc >= 60 ? "good" : sc >= 40 ? "mid" : "bad";
  const stat = (k, v) => (v == null ? "" : `<div><dt>${k}</dt><dd>${escHtml (v)}</dd></div>`);
  const pc = (v) => (siNum (v) ? `${Number (v).toFixed (0)}%` : null);
  return `<div class="card siMarket">
    <div class="siMktHead"><div><div class="siMktLbl">Market condition</div><div class="siMktName">${escHtml (m.label || "—")} ${siArrow (m.trend)}</div></div>
      <div class="siGauge ${cls}" role="img" aria-label="Market score ${sc == null ? "n/a" : sc} of 100"><div class="siGaugeNum">${sc == null ? "—" : Math.round (sc)}</div><div class="siGaugeBar"><span style="width:${sc == null ? 0 : sc}%"></span></div></div></div>
    <dl class="siStats">${stat ("Above 20d", pc (m.pct_above_20))}${stat ("Above 50d", pc (m.pct_above_50))}${stat ("Above 200d", pc (m.pct_above_200))}${stat ("Adv / dec", siNum (m.adv_dec) ? Number (m.adv_dec).toFixed (2) : null)}${stat ("New highs", m.new_highs)}${stat ("New lows", m.new_lows)}</dl>
    ${(m.reasons || []).length ? `<ul class="siReasons">${m.reasons.map ((r) => `<li>${escHtml (r)}</li>`).join ("")}</ul>` : ""}
    <div class="siAsof">As of ${escHtml (d.asof || "—")}${d.generated_at ? ` · generated ${escHtml (d.generated_at)}` : ""}</div>
  </div>`;
}

function siAlerts (alerts) {
  const a = (alerts || []).slice (0, 15);
  if (!a.length) return "";
  return `<div class="card siAlerts"><div class="cardHead">Alerts <span class="cardSub">latest ${a.length}</span></div><ul class="siAlertList">${a.map ((x) =>
    `<li><span class="siAlDate">${escHtml (x.date || "")}</span><span class="siAlType">${escHtml ((x.type || "").replace (/_/g, " "))}</span><span>${escHtml (x.text || [x.sector, x.symbol].filter (Boolean).join (" "))}</span></li>`).join ("")}</ul></div>`;
}

function siSectorTable (d) {
  const rows = (d.sectors || []).slice ();
  const val = {
    name: (s) => s.name || "",
    stage: (s) => { const i = SI_STAGES.indexOf (s.stage); return i < 0 ? 99 : i; },
    transition: (s) => (s.transition ? (s.transition_date || "0") : ""),
    breadth: (s) => (s.breadth || {}).above50_change20,
    rs: (s) => (s.rs || {}).m3,
    score: (s) => s.score,
  }[siSort.key] || ((s) => s.score);
  rows.sort ((a, b) => {
    const x = val (a), y = val (b);
    const xe = x == null || x === "", ye = y == null || y === "";
    if (xe && ye) return 0; if (xe) return 1; if (ye) return -1;
    const c = typeof x === "string" ? x.localeCompare (y) : x - y;
    return c * siSort.dir;
  });
  const th = (k, l) => `<th data-si-sort="${k}" class="${siSort.key === k ? "sorted" : ""}" tabindex="0">${l}${siSort.key === k ? (siSort.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
  const out = [`<div class="siTableWrap"><table class="hTable siTable"><thead><tr>${th ("name", "Sector")}${th ("stage", "Stage")}<th>Previous</th>${th ("transition", "Transition")}${th ("breadth", "Breadth (&gt;50d)")}${th ("rs", "RS 3m vs Nifty")}<th>Alignment</th>${th ("score", "Score")}</tr></thead><tbody>`];
  for (const s of rows) {
    const b = s.breadth || {}, rs = s.rs || {};
    const open = siOpen.has (s.name);
    const kind = s.transition_kind || "neutral";
    const arrow = kind === "positive" ? '<span class="pos">▲</span> ' : kind === "negative" ? '<span class="neg">▼</span> ' : s.transition ? '<span class="siDim">►</span> ' : "";
    const a50 = siNum (b.above50) ? Math.max (0, Math.min (100, Number (b.above50))) : null;
    out.push (`<tr class="siRow ${open ? "open" : ""}" data-si-row="${escHtml (s.name)}" tabindex="0" aria-expanded="${open}">
      <td class="hName"><b>${escHtml (s.name)}</b></td><td>${siStageBadge (s.stage)}</td><td>${siStageBadge (s.previous_stage)}</td>
      <td class="hName">${s.transition ? `${arrow}${escHtml (s.transition)}${s.transition_date ? ` <span class="siDim">${escHtml (s.transition_date)}</span>` : ""}` : '<span class="siDim">—</span>'}</td>
      <td>${a50 == null ? '<span class="siDim">—</span>' : `<span class="siBar" title="${a50.toFixed (0)}% above 50d"><span style="width:${a50}%"></span></span> ${a50.toFixed (0)}% ${siArrow (b.trend)}${siNum (b.above50_change20) ? ` <span class="siDim">${Number (b.above50_change20) >= 0 ? "+" : ""}${Number (b.above50_change20).toFixed (0)}</span>` : ""}`}</td>
      <td>${siPct (rs.m3)} <span class="siDim">${escHtml (rs.label || "")}</span></td>
      <td>${siAlPill (s.alignment)}</td><td><b>${siNum (s.score) ? Math.round (s.score) : "—"}</b> ${siArrow (s.trend)}</td></tr>`);
    if (open) {
      const hist = (s.history || []).slice (-12);
      const f = (v) => (siNum (v) ? v : "—");
      out.push (`<tr class="siDetail"><td colspan="8"><div class="siDetailBox">
        ${s.interpretation ? `<p class="siInterp">${escHtml (s.interpretation)}</p>` : ""}
        ${(s.reasons || []).length ? `<ul class="siReasons">${s.reasons.map ((r) => `<li>${escHtml (r)}</li>`).join ("")}</ul>` : ""}
        <dl class="siStats">
          <div><dt>Stocks</dt><dd>${f (b.n)}</dd></div><div><dt>&gt;20d / 50d / 200d</dt><dd>${f (b.above20)} / ${f (b.above50)} / ${f (b.above200)}</dd></div>
          <div><dt>HH / HL</dt><dd>${f (b.hh)} / ${f (b.hl)}</dd></div><div><dt>52w high / low</dt><dd>${f (b.high52)} / ${f (b.low52)}</dd></div>
          <div><dt>Adv / dec</dt><dd>${f (b.adv)} / ${f (b.dec)}</dd></div><div><dt>RS 1m / 3m / 6m</dt><dd>${siPct (rs.m1)} ${siPct (rs.m3)} ${siPct (rs.m6)}</dd></div>
          <div><dt>RS 3m vs Nifty 500</dt><dd>${siPct (rs.vs500_m3)}</dd></div><div><dt>Alignment</dt><dd>${escHtml (s.alignment || "—")}</dd></div>
        </dl>
        ${hist.length ? `<div class="siHistLbl">Stage history (last ${hist.length} weeks)</div><div class="siHist">${hist.map ((h) => `<span class="siHistCell st-${siSlug (h.stage)}" title="${escHtml ((h.date || "") + " · " + (h.stage || ""))}"></span>`).join ("")}</div>` : ""}
        ${(s.stocks != null) ? `<div class="siAsof">${Array.isArray (s.stocks) ? s.stocks.length : escHtml (s.stocks)} stocks tracked</div>` : ""}
      </div></td></tr>`);
    }
  }
  out.push ("</tbody></table></div>");
  return out.join ("");
}

function siAlignTable (d) {
  const st = d.stocks || {};
  let rows = Object.entries (st).map (([sym, s]) => ({ sym, s: s || {} }));
  const sectors = [...new Set (rows.map ((r) => r.s.sector).filter (Boolean))].sort ();
  const q = siAl.q.trim ().toLowerCase ();
  rows = rows.filter ((r) => (!siAl.sector || r.s.sector === siAl.sector) && (!q || r.sym.toLowerCase ().includes (q) || String (r.s.sector || "").toLowerCase ().includes (q)));
  const key = siAl.key;
  const val = (r) => (key === "sym" ? r.sym : key === "sector" ? r.s.sector : key === "stage" ? SI_STAGES.indexOf (r.s.sector_stage) : key === "nifty" ? (r.s.vs_nifty || {}).m3 : key === "vsec" ? (r.s.vs_sector || {}).m3 : r.s.align_score);
  rows.sort ((a, b) => {
    const x = val (a), y = val (b);
    if (x == null || x === "") return 1; if (y == null || y === "") return -1;
    return (typeof x === "string" ? x.localeCompare (y) : x - y) * siAl.dir;
  });
  const total = rows.length, shown = rows.slice (0, siAl.limit);
  const th = (k, l) => `<th data-al-sort="${k}" class="${siAl.key === k ? "sorted" : ""}" tabindex="0">${l}${siAl.key === k ? (siAl.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
  const html = [`<div class="siFilters"><input type="search" id="siAlQ" class="siInput" placeholder="Search stock or sector" value="${escHtml (siAl.q)}" aria-label="Search stocks" />
    <select id="siAlSec" class="sortSel" aria-label="Sector filter"><option value="">All sectors</option>${sectors.map ((x) => `<option ${x === siAl.sector ? "selected" : ""}>${escHtml (x)}</option>`).join ("")}</select>
    <span class="siDim">${total} stocks</span></div>`];
  html.push (`<div class="siTableWrap"><table class="hTable siTable"><thead><tr>${th ("sym", "Stock")}${th ("sector", "Sector")}${th ("stage", "Sector stage")}${th ("nifty", "vs Nifty 3m")}${th ("vsec", "vs Sector 3m")}${th ("align_score", "Alignment")}</tr></thead><tbody>`);
  for (const { sym, s } of shown) {
    html.push (`<tr class="alRow" data-al-sym="${escHtml (sym)}"><td class="hName"><b>${escHtml (sym.replace (/\.NS$/, ""))}</b></td><td class="hName">${siTxt (s.sector)}</td><td>${siStageBadge (s.sector_stage)}</td>
      <td>${siPct ((s.vs_nifty || {}).m3)} <span class="siDim">${escHtml (s.label_nifty || "")}</span></td><td>${siPct ((s.vs_sector || {}).m3)}${s.outperforming_sector === true ? ' <span class="pos" title="Outperforming sector">●</span>' : ""}</td>
      <td>${siAlPill (s.align_label || s.sector_alignment)}${siNum (s.align_score) ? ` <span class="siDim">${Math.round (s.align_score)}</span>` : ""}</td></tr>`);
  }
  html.push ("</tbody></table></div>");
  if (total > shown.length) html.push (`<button type="button" class="chip siMore" id="siMore">Show more (${total - shown.length} remaining)</button>`);
  return html.join ("");
}

function siRender () {
  const body = $ ("siBody");
  if (!siData) { body.innerHTML = '<div class="sectorEmpty">Sector intel not available yet</div>'; return; }
  const d = siData;
  if (siTab === "sectors") {
    body.innerHTML = siMarketCard (d.market, d) + siAlerts (d.alerts) +
      ((d.sectors || []).length ? siSectorTable (d) : '<div class="sectorEmpty">No sector data</div>') +
      ((d.notes || []).length ? `<ul class="siNotes">${d.notes.map ((n) => `<li>${escHtml (n)}</li>`).join ("")}</ul>` : "");
  } else {
    const hadFocus = document.activeElement && document.activeElement.id === "siAlQ";
    body.innerHTML = siAlignTable (d);
    if (hadFocus) { const i = $ ("siAlQ"); i.focus (); i.setSelectionRange (i.value.length, i.value.length); }
  }
}

$ ("siSwitch").addEventListener ("click", (ev) => {
  const b = ev.target.closest ("[data-si-mode]");
  if (!b) return;
  siMode = b.dataset.siMode;
  $ ("siSwitch").querySelectorAll ("[data-si-mode]").forEach ((x) => x.classList.toggle ("active", x === b));
  $ ("siIntel").classList.toggle ("hidden", siMode !== "intel");
  $ ("sectorGrid").classList.toggle ("hidden", siMode !== "charts");
  siRefresh ();
});
$ ("siTabs").addEventListener ("click", (ev) => {
  const b = ev.target.closest ("[data-si-tab]");
  if (!b) return;
  siTab = b.dataset.siTab;
  $ ("siTabs").querySelectorAll ("[data-si-tab]").forEach ((x) => x.classList.toggle ("active", x === b));
  siRender ();
});
const siBodyAct = (ev) => {
  const t = ev.target;
  const sh = t.closest ("[data-si-sort]");
  if (sh) { const k = sh.dataset.siSort; siSort = { key: k, dir: siSort.key === k ? -siSort.dir : (k === "name" || k === "stage" ? 1 : -1) }; siRender (); return; }
  const ah = t.closest ("[data-al-sort]");
  if (ah) { const k = ah.dataset.alSort; siAl.dir = siAl.key === k ? -siAl.dir : (k === "sym" || k === "sector" || k === "stage" ? 1 : -1); siAl.key = k; siAl.limit = 200; siRender (); return; }
  const r = t.closest ("[data-si-row]");
  if (r) { const n = r.dataset.siRow; siOpen.has (n) ? siOpen.delete (n) : siOpen.add (n); siRender (); return; }
  if (t.closest ("#siMore")) { siAl.limit += 200; siRender (); return; }
  const al = t.closest ("[data-al-sym]");
  if (al) {
    const sym = al.dataset.alSym, base = sym.replace (/\.NS$/, "");
    const sig = cachedSignals.find ((x) => x.symbol === sym || x.symbol === base || x.display_symbol === base);
    if (sig) { setView ("signals"); openSignal (sig.id); }
  }
};
$ ("siBody").addEventListener ("click", siBodyAct);
$ ("siBody").addEventListener ("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches ("tr,th")) siBodyAct (ev); });
$ ("siBody").addEventListener ("input", (ev) => { if (ev.target.id === "siAlQ") { siAl.q = ev.target.value; siAl.limit = 200; siRender (); } });
$ ("siBody").addEventListener ("change", (ev) => { if (ev.target.id === "siAlSec") { siAl.sector = ev.target.value; siAl.limit = 200; siRender (); } });

$ ("sectorGrid").addEventListener ("click", (ev) => {
  const btn = ev.target.closest ("[data-id]");
  if (!btn) return;
  setView ("signals");
  openSignal (btn.dataset.id);
});

$ ("zoomBar").addEventListener ("click", (ev) => {
  const b = ev.target.closest ("[data-zoom]");
  if (b) zoomChart (b.dataset.zoom);
});
$ ("rangeBar").addEventListener ("click", (ev) => {
  const b = ev.target.closest ("[data-range]");
  if (!b) return;
  [...$ ("rangeBar").querySelectorAll ("[data-range]")].forEach ((el) => el.classList.toggle ("active", el === b));
  setRangePreset (b.dataset.range);
});
$ ("stanceClose").addEventListener ("click", () => {
  stanceDismissed = true;
  $ ("stanceBanner").classList.add ("hidden");
});
document.addEventListener ("keydown", (ev) => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const t = ev.target;
  if (viewMode === "signals") {
    const inField = t && /^(INPUT|TEXTAREA|SELECT)$/.test (t.tagName);
    if (ev.key === "/" && !inField) { ev.preventDefault (); $ ("searchBox").focus (); return; }
    if (ev.key === "Escape" && t === $ ("searchBox")) { t.blur (); return; }
    if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && (!inField || t === $ ("searchBox"))) {
      const rows = [...$ ("signalList").querySelectorAll ("[data-id]")];
      if (!rows.length) return;
      ev.preventDefault ();
      if (kbdIdx < 0) kbdIdx = rows.findIndex ((r) => r.dataset.id === activeId);
      kbdIdx = Math.max (0, Math.min (rows.length - 1, kbdIdx + (ev.key === "ArrowDown" ? 1 : -1)));
      rows.forEach ((r, i) => r.classList.toggle ("kbd", i === kbdIdx));
      rows[kbdIdx].scrollIntoView ({ block: "nearest" });
      return;
    }
    if (ev.key === "Enter" && kbdIdx >= 0 && (!inField || t === $ ("searchBox"))) {
      const rows = [...$ ("signalList").querySelectorAll ("[data-id]")];
      if (rows[kbdIdx]) { ev.preventDefault (); const id = rows[kbdIdx].dataset.id; kbdIdx = -1; openSignal (id); }
      return;
    }
  }
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test (t.tagName))) return;
  if (viewMode !== "signals" || !chart) return;
  if (ev.key === "+" || ev.key === "=") { zoomChart ("in"); ev.preventDefault (); }
  else if (ev.key === "-" || ev.key === "_") { zoomChart ("out"); ev.preventDefault (); }
  else if (ev.key === "0") { zoomChart ("reset"); ev.preventDefault (); }
  else if (ev.key === "Escape" && tlMenuOpen) { tlMenuOpen = false; paintChart ({ fit: false }); }
});
document.addEventListener ("click", (ev) => {
  if (tlMenuOpen && !ev.target.closest (".tlPick")) { tlMenuOpen = false; if (lastBars.length) paintChart ({ fit: false }); }
});

$ ("searchBox").addEventListener ("input", (ev) => { searchQ = ev.target.value; kbdIdx = -1; renderList (); });
$ ("sortSel").addEventListener ("change", (ev) => { sortKey = ev.target.value; maxProfitOn = false; kbdIdx = -1; renderList (); });
$ ("exportBtn").addEventListener ("click", exportCsv);
$ ("pStar").addEventListener ("click", () => { if (activeId) toggleStar (activeId); });
$ ("statusFilters").addEventListener ("click", (ev) => {
  const b = ev.target.closest ("[data-sf]");
  if (!b) return;
  const k = b.dataset.sf;
  if (k === "closed") showClosed = !showClosed;
  else if (statusOn.has (k)) statusOn.delete (k); else statusOn.add (k);
  b.classList.toggle ("active", k === "closed" ? showClosed : statusOn.has (k));
  kbdIdx = -1;
  renderList ();
});
{
  let cap = "", risk = "1";
  try { cap = localStorage.getItem ("sizer.capital") || "500000"; risk = localStorage.getItem ("sizer.risk") || "1"; } catch (_) { cap = "500000"; }
  $ ("capIn").value = cap; $ ("riskIn").value = risk;
  for (const [id, k] of [["capIn", "sizer.capital"], ["riskIn", "sizer.risk"]]) {
    $ (id).addEventListener ("input", (ev) => { try { localStorage.setItem (k, ev.target.value); } catch (_) {} renderSizer (); });
  }
}

syncChartTypeChips ();

syncChartTfChips ();
loadList ();


/* ---------- History view (auto-logged signals) ---------- */
let histData = null;
let hChart = null;
const OUT_LABEL = { played: "Played out", failed: "Failed", open: "Open", not_triggered: "Not triggered" };
const OUT_CLS = { played: "target", failed: "stopped", open: "active", not_triggered: "expired" };
const sgn = (v, d = 2) => (v == null || isNaN (v) ? "—" : (v > 0 ? "+" : "") + Number (v).toFixed (d));
const pctS = (v) => (v == null ? "—" : `${Math.round (v * 100)}%`);

async function fetchHistory () {
  if (histData) return histData;
  const r = await fetch ("/api/journal");
  histData = await r.json ();
  return histData;
}

async function renderHistLine (s) {
  const el = $ ("pHist");
  if (!el) return;
  el.classList.add ("hidden");
  try {
    const d = await fetchHistory ();
    const rule = (s.panel && s.panel.pattern) || s.pattern;
    const g = d.by_rule && d.by_rule[rule];
    if (curPanel !== s || !g) return;
    const parts = [`${g.total} logged`];
    if (g.closed) parts.push (`${g.played} played out · ${g.failed} failed`, `Win ${pctS (g.win_rate)}`, `avg ${sgn (g.avg_r)}R`);
    if (g.open) parts.push (`${g.open} open`);
    el.innerHTML = `<span>History for this setup</span> ${escHtml (parts.join (" · "))}`;
    el.classList.remove ("hidden");
  } catch (_) {}
}

function histFiltered () {
  const v = (id) => $ (id).value;
  return (histData.entries || []).filter ((e) =>
    (!v ("hfBand") || e.band === v ("hfBand")) &&
    (!v ("hfRule") || e.rule === v ("hfRule")) &&
    (!v ("hfHz") || e.horizon === v ("hfHz")) &&
    (!v ("hfOut") || e.outcome === v ("hfOut")) &&
    (!v ("hfFrom") || (e.signal_date || "") >= v ("hfFrom")) &&
    (!v ("hfTo") || (e.signal_date || "") <= v ("hfTo")));
}

function groupStats (rows) {
  const closed = rows.filter ((e) => e.r_multiple != null && CLOSED.has (e.status));
  const rs = closed.map ((e) => e.r_multiple);
  const wins = rs.filter ((x) => x > 0);
  const gw = wins.reduce ((a, b) => a + b, 0), gl = -rs.filter ((x) => x <= 0).reduce ((a, b) => a + b, 0);
  const avg = (a) => (a.length ? a.reduce ((x, y) => x + y, 0) / a.length : null);
  return {
    total: rows.length, closed: closed.length,
    open: rows.filter ((e) => e.outcome === "open").length,
    played: rows.filter ((e) => e.outcome === "played").length,
    failed: rows.filter ((e) => e.outcome === "failed").length,
    nt: rows.filter ((e) => e.outcome === "not_triggered").length,
    win_rate: rs.length ? wins.length / rs.length : null,
    avg_r: avg (rs), total_r: rs.reduce ((a, b) => a + b, 0),
    pf: gl ? gw / gl : (wins.length ? Infinity : null),
    exp_wr: avg (closed.filter ((e) => e.win_rate != null).map ((e) => e.win_rate)),
    exp_r: avg (closed.filter ((e) => e.expected_avg_r != null).map ((e) => e.expected_avg_r)),
  };
}

function breakdown (rows, key) {
  const groups = {};
  rows.forEach ((e) => { const k = e[key] || "—"; (groups[k] = groups[k] || []).push (e); });
  const body = Object.entries (groups).sort ((a, b) => b[1].length - a[1].length).map (([k, rs]) => {
    const g = groupStats (rs);
    return `<tr><td class="hName" title="${escHtml (k)}">${escHtml (key === "band" ? k.charAt (0).toUpperCase () + k.slice (1) : k)}</td><td>${g.total}</td><td>${g.played}/${g.failed}/${g.open}/${g.nt}</td><td>Win ${pctS (g.win_rate)} <span class="dimT">vs ${pctS (g.exp_wr)}</span></td><td>${sgn (g.avg_r)}R <span class="dimT">vs ${sgn (g.exp_r)}R</span></td><td>${sgn (g.total_r)}R</td></tr>`;
  }).join ("");
  return `<table class="hMini"><thead><tr><th></th><th>n</th><th title="Played out / Failed / Open / Not triggered">P/F/O/N</th><th>Win (backtest)</th><th>Avg R (backtest)</th><th>Total</th></tr></thead><tbody>${body || '<tr><td colspan="6" class="dimT">No signals</td></tr>'}</tbody></table>`;
}

function equitySvg (rows) {
  const closed = rows.filter ((e) => e.r_multiple != null && CLOSED.has (e.status))
    .sort ((a, b) => (a.exit_date || "").localeCompare (b.exit_date || ""));
  if (!closed.length) return '<div class="dimT hEmpty">No closed trades yet — the curve fills in as signals resolve.</div>';
  let c = 0;
  const pts = [0, ...closed.map ((e) => (c += e.r_multiple))];
  const mn = Math.min (0, ...pts), mx = Math.max (0, ...pts), sp = mx - mn || 1;
  const W = 300, H = 90;
  const xy = pts.map ((v, i) => `${(i / Math.max (1, pts.length - 1) * W).toFixed (1)},${(H - 4 - (v - mn) / sp * (H - 8)).toFixed (1)}`);
  const y0 = (H - 4 - (0 - mn) / sp * (H - 8)).toFixed (1);
  const col = c >= 0 ? "var(--buy)" : "var(--sell)";
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="eqSvg"><line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="var(--line2)" stroke-dasharray="3 3"/><polyline fill="none" stroke="${col}" stroke-width="1.8" points="${xy.join (" ")}"/></svg><div class="dimT">${closed.length} closed · ${sgn (c)}R total</div>`;
}

function fillSel (id, vals, first) {
  const el = $ (id), cur = el.value;
  el.innerHTML = `<option value="">${first}</option>` + vals.map ((v) => `<option value="${escHtml (v)}">${escHtml (id === "hfBand" ? v.charAt (0).toUpperCase () + v.slice (1) : v)}</option>`).join ("");
  el.value = vals.includes (cur) ? cur : "";
}

function renderHistory () {
  if (!histData) return;
  const all = histData.entries || [];
  const uniq = (k) => [...new Set (all.map ((e) => e[k]).filter (Boolean))].sort ();
  fillSel ("hfBand", uniq ("band"), "All bands");
  fillSel ("hfRule", uniq ("rule"), "All setups");
  fillSel ("hfHz", uniq ("horizon"), "All horizons");
  const rows = histFiltered ();
  const g = groupStats (rows);
  const card = (k, v, sub) => `<div class="hCard"><span>${k}</span><b>${v}</b>${sub ? `<em>${sub}</em>` : ""}</div>`;
  $ ("hCards").innerHTML = [
    card ("Signals", g.total, `${g.open} open · ${g.nt} not triggered`),
    card ("Closed", g.closed, `${g.played} played out · ${g.failed} failed`),
    card ("Win rate", pctS (g.win_rate), `backtest ${pctS (g.exp_wr)}`),
    card ("Avg R", sgn (g.avg_r), `backtest ${sgn (g.exp_r)}`),
    card ("Total R", sgn (g.total_r)),
    card ("Profit factor", g.pf == null ? "—" : g.pf === Infinity ? "∞" : g.pf.toFixed (2)),
  ].join ("");
  $ ("hSub").textContent = `Every surfaced signal is logged on each scan and tracked from its logged entry / stop / target. R is net of ${histData.cost_roundtrip_pct}% round-trip costs.`;
  $ ("hEquity").innerHTML = equitySvg (rows);
  $ ("hByBand").innerHTML = breakdown (rows, "band");
  $ ("hByHz").innerHTML = breakdown (rows, "horizon");
  $ ("hByRule").innerHTML = breakdown (rows, "rule");
  $ ("hRows").innerHTML = rows.map ((e) => {
    const side = (e.side || "").toLowerCase ();
    const pc = (v) => (v == null ? "" : v >= 0 ? "pos" : "neg");
    const tip = [e.exit_reason, e.fill_date && `filled ${e.fill_date}`].filter (Boolean).join (" · ");
    return `<tr data-hid="${escHtml (e.id)}"><td>${escHtml (e.signal_date || "")}</td><td><b>${escHtml (hSym (e))}</b></td><td><span class="sideBadge ${side}">${escHtml (side.toUpperCase ())}</span></td><td class="hName" title="${escHtml (e.rule)}">${escHtml (e.rule)}</td><td>${escHtml (e.band || "—")}</td><td>${hzChip ({ horizon: e.horizon, max_hold_bars: e.max_hold_bars })}</td><td>${e.entry ?? "—"}</td><td>${e.stop ?? "—"}</td><td>${e.target ?? "—"}</td><td><span class="stChip ${OUT_CLS[e.outcome] || "unknown"}" title="${escHtml (tip)}">${OUT_LABEL[e.outcome] || "—"}</span></td><td title="${escHtml (e.exit_reason || "")}">${escHtml (e.exit_date || "")}${e.exit_price != null ? ` @ ${e.exit_price}` : ""}</td><td class="${pc (e.r_multiple)}">${sgn (e.r_multiple)}</td><td class="${pc (e.pnl_pct)}">${e.pnl_pct == null ? "—" : sgn (e.pnl_pct) + "%"}</td><td>${e.bars_held ?? "—"}</td></tr>`;
  }).join ("") || '<tr><td colspan="14" class="dimT">No signals match these filters.</td></tr>';
}

async function loadHistory () {
  try { await fetchHistory (); renderHistory (); }
  catch (_) { $ ("hRows").innerHTML = '<tr><td colspan="14">History unavailable</td></tr>'; }
}

async function openHistChart (e) {
  $ ("hChartWrap").classList.remove ("hidden");
  $ ("hChartTitle").textContent = `${hSym (e)} · ${e.signal_date} · ${e.rule}`;
  const el = $ ("hChart");
  if (hChart) { hChart.remove (); hChart = null; }
  hChart = LightweightCharts.createChart (el, {
    width: el.clientWidth, height: 300,
    layout: { background: { color: "transparent" }, textColor: "#8b95a7", attributionLogo: false },
    grid: { vertLines: { color: "#151a24" }, horzLines: { color: "#151a24" } },
    timeScale: { borderColor: "#1e2430" }, rightPriceScale: { borderColor: "#1e2430" },
  });
  const ser = hChart.addCandlestickSeries ({ upColor: "#22c55e", downColor: "#ef4444", borderVisible: false, wickUpColor: "rgba(34,197,94,0.75)", wickDownColor: "rgba(239,68,68,0.75)" });
  const r = await fetch (`/api/ohlcv?symbol=${encodeURIComponent (e.symbol)}&interval=${encodeURIComponent (e.timeframe || "1d")}`);
  const d = await r.json ();
  const bars = d.bars || [];
  ser.setData (bars);
  const line = (price, color, title) => price != null && ser.createPriceLine ({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title });
  line (e.entry, "#5b8cff", "Entry"); line (e.stop, "#ef4444", "Stop"); line (e.target, "#22c55e", "Target");
  const marks = [];
  if (e.bar_time) marks.push ({ time: e.bar_time, position: "aboveBar", color: "#5b8cff", shape: "arrowDown", text: "Signal" });
  if (e.exit_date) {
    const t = bars.find ((b) => new Date (b.time * 1000).toISOString ().slice (0, 10) >= e.exit_date);
    if (t) marks.push ({ time: t.time, position: "belowBar", color: e.r_multiple > 0 ? "#22c55e" : "#ef4444", shape: "arrowUp", text: e.exit_reason || "Exit" });
  }
  ser.setMarkers (marks.sort ((a, b) => a.time - b.time));
  const i = bars.findIndex ((b) => b.time >= e.bar_time);
  if (i >= 0) hChart.timeScale ().setVisibleLogicalRange ({ from: Math.max (0, i - 60), to: Math.min (bars.length + 5, i + 60) });
  $ ("hChartWrap").scrollIntoView ({ behavior: "smooth", block: "nearest" });
}

["hfBand", "hfRule", "hfHz", "hfOut", "hfFrom", "hfTo"].forEach ((id) => $ (id).addEventListener ("change", renderHistory));
$ ("hRows").addEventListener ("click", (ev) => {
  const tr = ev.target.closest ("[data-hid]");
  const e = tr && (histData.entries || []).find ((x) => x.id === tr.dataset.hid);
  if (e) openHistChart (e);
});
$ ("hChartClose").addEventListener ("click", () => { $ ("hChartWrap").classList.add ("hidden"); if (hChart) { hChart.remove (); hChart = null; } });
$ ("hCsv").addEventListener ("click", () => {
  const cols = ["signal_date", "symbol", "side", "rule", "band", "horizon", "max_hold_bars", "win_rate", "entry", "stop", "target", "outcome", "status", "fill_date", "fill_price", "exit_date", "exit_price", "exit_reason", "r_multiple", "pnl_pct", "bars_held", "sector", "logged_at"];
  const q = (v) => { v = v == null ? "" : String (v); return /[",\n]/.test (v) ? `"${v.replace (/"/g, '""')}"` : v; };
  const csv = [cols.join (","), ...histFiltered ().map ((e) => cols.map ((c) => q (e[c])).join (","))].join ("\n");
  const a = document.createElement ("a");
  a.href = URL.createObjectURL (new Blob ([csv], { type: "text/csv" }));
  a.download = "signal_history.csv"; a.click ();
  setTimeout (() => URL.revokeObjectURL (a.href), 1000);
});
function hSym (e) { return (e.symbol || "—").replace (/\.(NS|BO)$/, ""); }


/* ---------- Backtest view (list backtests: /api/backtests, /api/list-backtest; data/backtests/ on the static site) ---------- */
let btIndex = null, btCur = null, btCurId = null, btUnsaved = null;
let btMode = "next_open", btSort = { key: "outcome", dir: 1 };
const BT_MODE_SHORT = { next_open: "Next open", limit: "Limit at entry", bottom: "Bottom (hindsight)" };
const BT_OUT = { target: ["Target", "target"], stop: ["Stop", "stopped"], open: ["Still open", "active"], unfilled: ["Unfilled", "expired"] };
const BT_FEAT = {
  divergence: "Bullish RSI divergence", reversal_volume: "Reversal-day volume", reversal_candle: "Reversal candle",
  "vol_ratio>=1.5": "Volume ratio", "score>=median": "Score", "rsi_at_low<35": "RSI at the low",
  "retrace_low_pct>=61.8": "Retracement depth", status: "Status", pattern: "Pattern", sector_stage: "Sector stage", confidence: "Confidence",
};
const btPct = (v, d = 1) => (v == null || isNaN (v) ? "—" : `${(+v).toFixed (d)}%`);
const btSgn = (v, d = 2) => (v == null || isNaN (v) ? "—" : `${v > 0 ? "+" : ""}${(+v).toFixed (d)}%`);
const btNum = (v) => (v == null || isNaN (v) ? "—" : String (+(+v).toFixed (2)));

async function btLoadIndex (force) {
  if (btIndex && !force) return btIndex;
  try {
    const r = await fetch ("/api/backtests");
    btIndex = ((await r.json ()) || {}).backtests || [];
  } catch (_) { btIndex = []; }
  return btIndex;
}

function btRenderList () {
  const items = (btIndex || []).map ((b) => `<button type="button" class="btItem${b.id === btCurId ? " active" : ""}" data-btid="${escHtml (b.id)}"><b>${escHtml (b.title)}</b><span>${escHtml (b.asof || "per-row dates")} → ${escHtml (b.end || "")} · ${btNum (b.target)}% / ${btNum (b.stop)}%${b.stocks ? ` · ${b.stocks} stocks` : ""}</span></button>`);
  if (btUnsaved) items.unshift (`<button type="button" class="btItem${btCurId === null && btCur === btUnsaved ? " active" : ""}" data-btid=""><b>Current run (unsaved)</b><span>${escHtml (btUnsaved.params.asof || "per-row dates")} → ${escHtml (btUnsaved.params.end)} · ${btNum (btUnsaved.params.target)}% / ${btNum (btUnsaved.params.stop)}%</span></button>`);
  $ ("btList").innerHTML = items.join ("") || '<div class="dimT">No saved results yet.</div>';
}

async function btOpen () {
  const isStatic = !!window.STATIC_MODE;
  $ ("btNewBtn").classList.toggle ("hidden", isStatic);
  $ ("btStaticNote").classList.toggle ("hidden", !isStatic);
  if (!$ ("btEnd").value) $ ("btEnd").value = new Date ().toISOString ().slice (0, 10);
  await btLoadIndex ();
  btRenderList ();
  if (!btCur && btIndex.length) btSelect (btIndex[0].id);
  else if (!btCur) {
    $ ("btResult").innerHTML = '<div class="card dimT">No saved backtests. Use “Run a new backtest” to test a list.</div>';
    if (!isStatic) $ ("btForm").classList.remove ("hidden");
  }
}

async function btSelect (id) {
  if (!id) { if (btUnsaved) { btCur = btUnsaved; btCurId = null; btRenderList (); btRender (); } return; }
  btCurId = id; btRenderList ();
  $ ("btResult").innerHTML = '<div class="card dimT">Loading…</div>';
  try {
    const r = await fetch (`/api/backtests/${encodeURIComponent (id)}`);
    const d = await r.json ();
    if (d.error) throw new Error (d.error);
    if (btCurId !== id) return;
    btCur = d;
    $ ("btSaveBar").classList.add ("hidden");
    btRender ();
  } catch (e) {
    $ ("btResult").innerHTML = `<div class="card dimT">Could not load this result (${escHtml (e.message || e)}).</div>`;
  }
}

function btModeCard (s, target, stop) {
  const tag = s.hindsight ? '<span class="btTag hind">hindsight, best case</span>' : '<span class="btTag real">realistic</span>';
  if (!s.n) return `<div class="card btModeCard${s.hindsight ? " hind" : ""}"><div class="btModeHead"><b>${escHtml (s.label || BT_MODE_SHORT[s.mode])}</b>${tag}</div><div class="dimT">No trades${s.mode === "limit" ? " (no entry prices in the list, or none filled)" : ""}.</div></div>`;
  const row = (k, v, cls = "") => `<div class="btStat"><span>${k}</span><b class="${cls}">${v}</b></div>`;
  const extra = s.mode === "limit" ? `<div class="dimT btModeNote">${s.unfilled || 0} never reached the entry price${s.no_limit_price ? ` · ${s.no_limit_price} had no entry price` : ""}</div>` : "";
  return `<div class="card btModeCard${s.hindsight ? " hind" : ""}">
    <div class="btModeHead"><b>${escHtml (s.label || BT_MODE_SHORT[s.mode])}</b>${tag}</div>
    ${row ("Trades", s.n)}
    ${row (`Hit ${btNum (target)}% target`, `${s.target} <em>${btPct (s.success_pct)}</em>`, "pos")}
    ${row (`Hit ${btNum (stop)}% stop`, `${s.stop} <em>${btPct (s.failure_pct)}</em>`, "neg")}
    ${s.still_open ? row ("Still open at end", s.still_open) : ""}
    ${row (`Bounced 5%–${btNum (target)}%, no target`, s.bounce_5_to_6_not_target)}
    ${row ("Bounced ≥5% then stopped", s.bounced_5pct_then_stopped)}
    ${row ("Median days to target / stop", `${s.median_days_to_target ?? "—"} / ${s.median_days_to_stop ?? "—"}`)}
    ${row ("Avg net per trade", btSgn (s.avg_net_pct_per_trade), s.avg_net_pct_per_trade >= 0 ? "pos" : "neg")}
    ${extra}</div>`;
}

function btNiftyCard (n) {
  if (!n) return '<div class="card"><div class="cardHead">Nifty context</div><div class="dimT">Nifty data unavailable.</div></div>';
  const fmt = (v) => (v == null ? "—" : Number (v).toLocaleString ("en-IN", { maximumFractionDigits: 0 }));
  const yn = (b) => (b ? '<b class="pos">above</b>' : '<b class="neg">below</b>');
  return `<div class="card btNifty"><div class="cardHead">Nifty context</div>
    <div>On ${escHtml (n.asof)}: Nifty <b>${fmt (n.close_asof)}</b>, ${yn (n.above_50dma)} its 50-day average (${fmt (n.dma50)}) and ${yn (n.above_200dma)} its 200-day (${fmt (n.dma200)}), ${btPct (Math.abs (n.off_52w_high_pct))} off its 52-week high.</div>
    ${n.drawdown_date ? `<div>Afterwards its deepest point was ${fmt (n.drawdown_low)} on ${escHtml (n.drawdown_date)} (<span class="neg">${btSgn (n.max_drawdown_after_pct, 1)}</span>); by ${escHtml (n.end_date)} it was at ${fmt (n.end_close)} (<span class="${n.return_to_end_pct >= 0 ? "pos" : "neg"}">${btSgn (n.return_to_end_pct, 1)}</span> vs the as-of close).</div>` : ""}
  </div>`;
}

function btPatternsCard (pats) {
  if (!pats || !pats.length) return '<div class="card"><div class="cardHead">Patterns</div><div class="dimT">No pattern columns in this list (or no group with at least 4 trades).</div></div>';
  const rows = new Map ();
  pats.forEach ((p) => p.groups.forEach ((g) => {
    const k = `${p.feature}\u0000${g.value}`;
    if (!rows.has (k)) rows.set (k, { feature: p.feature, value: g.value });
    rows.get (k)[p.mode] = g;
  }));
  const cell = (g) => (g ? `<td>${g.n}</td><td class="${g.win_pct >= 30 ? "pos" : g.win_pct < 10 ? "neg" : ""}">${btPct (g.win_pct, 0)}</td>` : '<td class="dimT">—</td><td class="dimT">—</td>');
  let last = null;
  const body = [...rows.values ()].map ((r) => {
    const f = r.feature !== last ? escHtml (BT_FEAT[r.feature] || r.feature) : "";
    last = r.feature;
    return `<tr${f ? ' class="btGrpStart"' : ""}><td class="hName">${f}</td><td class="hName" title="${escHtml (r.value)}">${escHtml (r.value)}</td>${cell (r.next_open)}${cell (r.limit)}</tr>`;
  }).join ("");
  return `<div class="card"><div class="cardHead">Patterns <span class="cardSub">small samples - hints only · win % = hit the target · groups under 4 trades hidden</span></div>
    <div class="btTblWrap"><table class="hMini btPat"><thead><tr><th>Feature</th><th>Value</th><th>n</th><th>Win % (next open)</th><th>n</th><th>Win % (limit)</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function btTrades () {
  const ord = { target: 0, open: 1, stop: 2, unfilled: 3 };
  const rows = ((btCur && btCur.trades) || []).filter ((t) => t.mode === btMode);
  const k = btSort.key, d = btSort.dir;
  return rows.sort ((a, b) => {
    let x = a[k], y = b[k];
    if (k === "outcome") { x = ord[x] ?? 9; y = ord[y] ?? 9; if (x === y) return (b.mfe ?? -1) - (a.mfe ?? -1); }
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === "string" ? x.localeCompare (y) : x - y) * d;
  });
}

function btRenderTrades () {
  const el = $ ("btTrades");
  if (!el) return;
  const rows = btTrades ();
  const dated = btCur.params && btCur.params.per_row_dates;
  const arrow = (k) => (btSort.key === k ? (btSort.dir > 0 ? " ▲" : " ▼") : "");
  const th = (k, l) => `<th data-btsort="${k}" class="sortable">${l}${arrow (k)}</th>`;
  el.innerHTML = `<table class="hTable btTable"><thead><tr>${th ("symbol", "Stock")}${dated ? th ("asof", "List date") : ""}${th ("entry_date", "Entry date")}${th ("entry", "Entry ₹")}${th ("outcome", "Result")}${th ("days", "Days")}${th ("mfe", "Max bounce %")}${th ("exit_date", "Exit date")}</tr></thead><tbody>${
    rows.map ((t) => {
      const o = BT_OUT[t.outcome] || [t.outcome, "unknown"];
      const extra = t.outcome === "open" && t.open_pnl != null ? ` ${btSgn (t.open_pnl, 1)}` : "";
      return `<tr><td class="hName" title="${escHtml (t.company || "")}"><b>${escHtml (t.symbol)}</b></td>${dated ? `<td>${escHtml (t.asof || "")}</td>` : ""}<td>${escHtml (t.entry_date || "—")}</td><td>${btNum (t.entry)}</td><td><span class="stChip ${o[1]}">${o[0]}${extra}</span></td><td>${t.days ?? "—"}</td><td>${t.mfe == null ? "—" : btNum (t.mfe)}</td><td>${escHtml (t.exit_date || "—")}</td></tr>`;
    }).join ("") || `<tr><td colspan="8" class="dimT">No trades in this mode.</td></tr>`
  }</tbody></table>`;
  document.querySelectorAll ("#btModeSeg [data-btmode]").forEach ((b) => b.classList.toggle ("active", b.dataset.btmode === btMode));
}

function btRender () {
  const r = btCur;
  if (!r) return;
  const p = r.params || {};
  const sk = (p.skipped || []).length;
  $ ("btMeta").textContent = `${r.title || "Unsaved result"} · ${p.asof ? `entries after ${p.asof}` : `entries after each row's date (from ${p.first_date})`} · prices to ${p.end} · ${btNum (p.target)}% target / ${btNum (p.stop)}% stop · ${p.tested ?? p.stocks} stocks${sk ? ` · ${sk} skipped` : ""} · ${btNum (p.cost ?? 0.2)}% costs`;
  const sum = r.summary || [];
  $ ("btResult").innerHTML = `
    <div class="btModes">${sum.map ((s) => btModeCard (s, p.target, p.stop)).join ("")}</div>
    <div class="btGrid2">${btNiftyCard (r.nifty)}${sk ? `<div class="card"><div class="cardHead">Skipped</div><div class="dimT btSkipped">${(p.skipped || []).map ((x) => `${escHtml (x.symbol)} (${escHtml (x.reason)})`).join (", ")}</div></div>` : ""}</div>
    ${btPatternsCard (r.patterns)}
    <div class="card"><div class="cardHead btTradesHead"><span>Per stock</span>
      <span class="btTradesTools"><span class="seg" id="btModeSeg">${["next_open", "limit", "bottom"].map ((m) => `<button type="button" class="chip${m === btMode ? " active" : ""}" data-btmode="${m}">${BT_MODE_SHORT[m]}</button>`).join ("")}</span>
      <button type="button" class="iconBtn" id="btCsvBtn" title="Export this table to CSV">CSV</button></span></div>
      <div class="btTblWrap" id="btTrades"></div></div>`;
  btRenderTrades ();
}

function btCsvExport () {
  const cols = ["symbol", "company", "asof", "mode", "entry_date", "entry", "outcome", "days", "exit_date", "mfe", "open_pnl"];
  const q = (v) => { v = v == null ? "" : String (v); return /[",\n]/.test (v) ? `"${v.replace (/"/g, '""')}"` : v; };
  const csv = [cols.join (","), ...btTrades ().map ((t) => cols.map ((c) => q (t[c])).join (","))].join ("\n");
  const a = document.createElement ("a");
  a.href = URL.createObjectURL (new Blob ([csv], { type: "text/csv" }));
  a.download = `backtest_${(btCurId || "unsaved").replace (/[^A-Za-z0-9._-]/g, "_")}_${btMode}.csv`;
  a.click ();
  setTimeout (() => URL.revokeObjectURL (a.href), 1000);
}

async function btRun (ev) {
  ev.preventDefault ();
  const btn = $ ("btRun"), msg = $ ("btFormMsg");
  const csv = $ ("btCsv").value;
  if (!csv.trim ()) { msg.textContent = "Paste a CSV or choose a file first."; return; }
  btn.disabled = true; btn.classList.add ("busy"); btn.querySelector (".lbl").textContent = "Running…";
  msg.textContent = "Fetching prices and walking each trade…";
  try {
    const r = await fetch ("/api/list-backtest", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify ({ csv, asof: $ ("btAsof").value, end: $ ("btEnd").value, target: $ ("btTarget").value, stop: $ ("btStop").value }),
    });
    const d = await r.json ();
    if (d.error) throw new Error (d.error);
    btUnsaved = btCur = d; btCurId = null;
    msg.textContent = `Done: ${d.params.tested} stocks tested.`;
    $ ("btTitle").value = "";
    $ ("btSaveMsg").textContent = "";
    $ ("btSaveBar").classList.remove ("hidden");
    btRenderList ();
    btRender ();
  } catch (e) {
    msg.textContent = `Error: ${e.message || e}`;
  } finally {
    btn.disabled = false; btn.classList.remove ("busy"); btn.querySelector (".lbl").textContent = "Run";
  }
}

async function btSave () {
  const title = $ ("btTitle").value.trim (), m = $ ("btSaveMsg");
  if (!btUnsaved) return;
  if (!title) { m.textContent = "Add a title first."; return; }
  m.textContent = "Saving…";
  try {
    const r = await fetch ("/api/backtests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify ({ title, result: btUnsaved }) });
    const d = await r.json ();
    if (d.error) throw new Error (d.error);
    btUnsaved = null;
    $ ("btSaveBar").classList.add ("hidden");
    await btLoadIndex (true);
    btSelect (d.id);
  } catch (e) { m.textContent = `Error: ${e.message || e}`; }
}

$ ("btNewBtn").addEventListener ("click", () => { const f = $ ("btForm"); f.classList.toggle ("hidden"); if (!f.classList.contains ("hidden")) $ ("btCsv").focus (); });
$ ("btForm").addEventListener ("submit", btRun);
$ ("btFile").addEventListener ("change", (ev) => {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  const rd = new FileReader ();
  rd.onload = () => { $ ("btCsv").value = String (rd.result || ""); $ ("btFormMsg").textContent = `Loaded ${f.name}.`; };
  rd.readAsText (f);
});
$ ("btSave").addEventListener ("click", btSave);
$ ("btList").addEventListener ("click", (ev) => { const b = ev.target.closest ("[data-btid]"); if (b) btSelect (b.dataset.btid); });
$ ("btResult").addEventListener ("click", (ev) => {
  const m = ev.target.closest ("[data-btmode]");
  if (m) { btMode = m.dataset.btmode; btRenderTrades (); return; }
  const th = ev.target.closest ("[data-btsort]");
  if (th) { const k = th.dataset.btsort; btSort = { key: k, dir: btSort.key === k ? -btSort.dir : (k === "mfe" || k === "days" ? -1 : 1) }; btRenderTrades (); return; }
  if (ev.target.closest ("#btCsvBtn")) btCsvExport ();
});
if (location.hash === "#backtest") setView ("backtest");
