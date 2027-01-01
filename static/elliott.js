// ---- Elliott tab: the Elliott Wave 2 / Wave 4 scan (data/elliott.json, built by build_static.py) ----
// Sections follow the report (In zone now, Zone approaching, Possible completion, Nearing, Developing).
// Clicking a row opens an interactive chart: candles, EMA 50/200, volume, RSI, wave labels + zigzag,
// Fib levels, invalidation / swing high, the final-leg zone band and triangle lines.
(function () {
  const REPORT_URL = "https://github.com/kunalm01/swingscan/blob/reports-elliott/latest/summary.md";
  const $e = (id) => document.getElementById (id);
  const esc = (s) => String (s ?? "").replace (/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const num = (v, d = 2) => (v == null || v === "" || !isFinite (v) ? "—" : (+v).toLocaleString ("en-IN", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
  const FIB_COLORS = { "0.236": "#14b8a6", "0.382": "#f59e0b", "0.5": "#a855f7", "0.618": "#3b82f6", "0.786": "#22c55e" };
  const WAVE_COLOR = "#60a5fa", LEG_COLOR = "#f87171";

  let data = null, loaded = false, showAlt = false;
  let sort = { key: null, dir: -1 };
  let cur = null; // { chart, rsi, series, ... }

  const COLS = [
    ["symbol", "Symbol", (c) => `<b>${esc (c.symbol)}</b>${c.primary ? "" : ' <span class="ewAlt">alt</span>'}`],
    ["wave", "Wave", (c) => c.wave],
    ["status", "Status", (c) => esc (c.status)],
    ["pattern", "Pattern", (c) => esc (c.pattern) + (c.cz_leg && c.section !== "developing" ? "" : "")],
    ["score", "Score", (c) => `<b>${num (c.score, 0)}</b> <span class="ewMuted">${esc (c.confidence || "")}</span>`],
    ["close", "Close", (c) => num (c.close)],
    ["cz_lo", "Zone", (c) => (c.cz_lo != null ? `${esc (c.cz_leg || "C")} ${num (c.cz_lo)}–${num (c.cz_hi)}` : "—")],
    ["cz_entry", "Entry", (c) => num (c.cz_entry)],
    ["cz_stop", "Stop", (c) => num (c.cz_stop)],
    ["t1", "T1", (c) => num ((c.cz_targets || [])[0])],
    ["cz_rr", "R:R", (c) => num (c.cz_rr, 1)],
    ["invalidation", "Invalid.", (c) => num (c.invalidation)],
    ["retrace_now", "Retrace", (c) => (c.retrace_now != null ? `${Math.round (c.retrace_now * 100)}%` : "—")],
    ["sector_name", "Sector · alignment", (c) => esc ([c.sector_name || c.industry, c.alignment].filter (Boolean).join (" · ") || "—")],
  ];
  const sortVal = (c, k) => (k === "t1" ? (c.cz_targets || [])[0] : c[k]);

  let reports = null;
  let hasHistory = false;
  async function load (file) {
    if (loaded && !file) return;
    loaded = true;
    if (!reports) {
      let meta = {};
      try { meta = await (await fetch ("data/elliott_meta.json", { cache: "no-cache" })).json (); } catch (_) { meta = {}; }
      reports = meta.reports || [];
      hasHistory = (meta.history || 0) > 0;
      const sel = $e ("ewDate");
      sel.innerHTML = reports.map ((r) => `<option value="${esc (r.file)}">${esc (r.label)}</option>`).join ("") +
        '<option value="__history">History (every count flagged)</option>';
      
      if (!file && !reports.length && hasHistory) { file = "__history"; sel.value = "__history"; }
    }
    destroy (); $e ("ewPanel").classList.add ("hidden");
    if (file === "__history") return loadHistory ();
    hist = null;
    try {
      file = file || (reports[0] && reports[0].file) || "data/elliott.json";
      const r = await fetch (file, { cache: "no-cache" });
      if (!r.ok) throw new Error (r.status);
      data = await r.json ();
    } catch (_) {
      $e ("ewMeta").textContent = window.STATIC_MODE ? "No Elliott data in this build." : "The Elliott tab is available on the published static site.";
      return;
    }
    data.isLatest = file === "data/elliott.json";
    $e ("ewMeta").innerHTML = (data.isLatest ? "" : `<b>Report as of ${esc (data.asof)}</b> (charts show what happened after the dashed marker) · `) + `Last updated <b>${esc (data.asof)}</b> · ${(data.candidates || []).filter ((c) => c.primary).length} primary counts · <a href="${REPORT_URL}" target="_blank" rel="noopener">Full report</a>`;
    render ();
  }

  // ---------- History view (data/elliott_history.json, from history.csv + the dated reports) ----------
  let hist = null, hf = { status: "", outcome: "", pattern: "", from: "", to: "" };
  async function loadHistory () {
    try { hist = await (await fetch ("data/elliott_history.json", { cache: "no-cache" })).json (); } catch (_) { hist = { rows: [] }; }
    $e ("ewMeta").innerHTML = `<b>History</b> · ${hist.rows.length} counts flagged in the last ${hist.days || 60} days (as of ${esc (hist.asof || "")}) · outcomes: % from the flag / zone date to now and the max / min within ${hist.outcome_sessions} sessions`;
    renderHistory ();
  }
  const pct = (v) => (v == null ? "—" : `<span class="${v >= 0 ? "ewUp" : "ewDn"}">${v >= 0 ? "+" : ""}${num (v, 1)}%</span>`);
  const histStatus = (h) => (h.invalidated_date ? "invalidated" : h.completed_date ? "completed" : h.zone_date ? "in zone" : h.approaching_date ? "approaching" : "flagged");
  function renderHistory () {
    const rows = hist.rows || [];
    const opts = (vals, cur, all) => `<option value="">${all}</option>` + [...new Set (vals.filter (Boolean))].sort ().map ((v) => `<option ${v === cur ? "selected" : ""}>${esc (v)}</option>`).join ("");
    const f = rows.filter ((h) => (!hf.status || histStatus (h) === hf.status) && (!hf.outcome || h.outcome === hf.outcome) &&
      (!hf.pattern || h.pattern === hf.pattern) && (!hf.from || h.first_seen >= hf.from) && (!hf.to || h.first_seen <= hf.to));
    const d = (v) => (v ? esc (v) : "—");
    const html = [`<div class="ewFilters" id="ewHF">
      <select data-hf="status" class="sortSel">${opts (rows.map (histStatus), hf.status, "All statuses")}</select>
      <select data-hf="outcome" class="sortSel">${opts (rows.map ((h) => h.outcome), hf.outcome, "All outcomes")}</select>
      <select data-hf="pattern" class="sortSel">${opts (rows.map ((h) => h.pattern), hf.pattern, "All patterns")}</select>
      <label>From <input type="date" data-hf="from" value="${esc (hf.from)}"></label> <label>To <input type="date" data-hf="to" value="${esc (hf.to)}"></label>
      <span class="ewCount">${f.length}</span></div>`];
    html.push ('<div class="ewTableWrap"><table class="hTable ewTable"><thead><tr><th>Symbol</th><th>Wave</th><th>Pattern</th><th>First flagged</th><th>Status then → last</th><th>Approaching</th><th>Zone entered</th><th>Completed</th><th>Invalidated</th><th>Outcome</th><th>Flag→now</th><th>Flag max / min</th><th>Zone→now</th><th>Zone max / min</th></tr></thead><tbody>');
    for (const h of f) {
      const i = rows.indexOf (h), ff = h.from_flag || {}, fz = h.from_zone || {};
      html.push (`<tr data-ewh="${i}" class="${cur && cur.id === "h" + i ? "active" : ""}"><td><b>${esc (h.symbol)}</b></td><td>${h.wave}</td><td>${esc (h.pattern)}</td><td>${d (h.first_seen)}</td>` +
        `<td>${esc (h.first_status)} → ${esc (h.last_status)}</td><td>${d (h.approaching_date)}</td><td>${d (h.zone_date)}</td><td>${d (h.completed_date)}</td>` +
        `<td>${d (h.invalidated_date)}</td><td>${esc (h.outcome)}${h.resolved_date ? ` <span class="ewMuted">${esc (h.resolved_date)}</span>` : ""}</td>` +
        `<td>${pct (ff.now)}</td><td>${pct (ff.max)} / ${pct (ff.min)}</td><td>${pct (fz.now)}</td><td>${fz.max == null ? "—" : `${pct (fz.max)} / ${pct (fz.min)}`}</td></tr>`);
    }
    html.push ("</tbody></table></div>");
    $e ("ewSections").innerHTML = html.join ("");
  }
  async function openHistory (i) {
    const h = hist.rows[i], id = "h" + i;
    destroy (); cur = { id }; renderHistory ();
    const c = Object.assign ({ symbol: h.symbol, wave: h.wave, invalidation: h.invalidation, swing_high: h.swing_high }, h.chart || {});
    c.__mark = h.first_seen;
    c.__flags = [[h.first_seen, "flagged", "#facc15"], [h.approaching_date, "approaching", "#38bdf8"], [h.zone_date, "in zone", "#22c55e"],
      [h.completed_date, "completed", "#a855f7"], [h.next_impulse_date, "broke out", "#22c55e"], [h.invalidated_date, "invalidated", "#ef4444"]].filter ((x) => x[0]);
    $e ("ewPanel").classList.remove ("hidden");
    $e ("ewTitle").innerHTML = `${esc (h.symbol)} <span class="ewMuted">· ${esc (c.company || "")}</span>`;
    $e ("ewSub").textContent = `Wave ${h.wave} · ${h.pattern} · flagged ${h.first_seen} (${h.first_status}) · outcome ${h.outcome}`;
    $e ("ewTv").href = `https://www.tradingview.com/chart/?symbol=NSE:${encodeURIComponent (h.symbol)}`;
    $e ("ewInfo").innerHTML = `<dl class="grid attrGrid ewGrid">${c.__flags.map (([dt, l]) => `<div><dt>${l}</dt><dd>${esc (dt)}</dd></div>`).join ("")}</dl>`;
    $e ("ewPanel").scrollIntoView ({ behavior: "smooth", block: "start" });
    let bars = [];
    try { bars = (await (await fetch (`data/elliott_bars/${String (h.symbol).replace (/[^A-Za-z0-9._-]/g, "_")}.json`)).json ()).bars || []; } catch (_) {}
    if (!cur || cur.id !== id) return;
    if (!bars.length) { $e ("ewChart").innerHTML = '<div class="ewNone">No price data for this symbol.</div>'; return; }
    draw (c, bars);
  }

  function render () {
    if (hist) return renderHistory ();
    const all = (data.candidates || []).filter ((c) => showAlt || c.primary);
    const html = [];
    for (const s of data.sections || []) {
      let rows = all.filter ((c) => c.section === s.key);
      if (sort.key) rows = rows.slice ().sort ((a, b) => {
        const x = sortVal (a, sort.key), y = sortVal (b, sort.key);
        if (x == null) return 1; if (y == null) return -1;
        return (typeof x === "string" ? x.localeCompare (y) : x - y) * sort.dir;
      });
      html.push (`<section class="ewSection"><h3>${esc (s.title)} <span class="ewCount">${rows.length}</span></h3><div class="ewNote">${esc (s.note)}</div>`);
      if (!rows.length) { html.push ('<div class="ewNone">None today.</div></section>'); continue; }
      html.push ('<div class="ewTableWrap"><table class="hTable ewTable"><thead><tr>');
      for (const [k, lbl] of COLS) html.push (`<th data-sort="${k}" class="${sort.key === k ? "sorted" : ""}">${lbl}${sort.key === k ? (sort.dir > 0 ? " ▲" : " ▼") : ""}</th>`);
      html.push ("</tr></thead><tbody>");
      for (const c of rows) {
        const id = `${c.symbol}|${c.wave}|${data.candidates.indexOf (c)}`;
        html.push (`<tr data-ew="${esc (id)}" class="${cur && cur.id === id ? "active" : ""}">${COLS.map (([, , f]) => `<td>${f (c)}</td>`).join ("")}</tr>`);
      }
      html.push ("</tbody></table></div></section>");
    }
    $e ("ewSections").innerHTML = html.join ("");
  }

  // ---------- chart ----------
  const ema = (vals, n) => { const k = 2 / (n + 1); let e = null; return vals.map ((v) => (e = e == null ? v : v * k + e * (1 - k))); };
  function rsi (vals, n = 14) {
    const out = Array (vals.length).fill (null); let g = 0, l = 0;
    for (let i = 1; i < vals.length; i++) {
      const d = vals[i] - vals[i - 1], up = Math.max (d, 0), dn = Math.max (-d, 0);
      if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    }
    return out;
  }
  const tkey = (t) => (typeof t === "string" ? t : t && t.year ? `${t.year}-${String (t.month).padStart (2, "0")}-${String (t.day).padStart (2, "0")}` : t);
  const posOf = (dates, d) => { let lo = 0, hi = dates.length - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] <= d) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
  const theme = () => ({
    layout: { background: { color: "transparent" }, textColor: "#8b95a7", fontFamily: "Inter, system-ui, sans-serif" },
    grid: { vertLines: { color: "#151a24" }, horzLines: { color: "#151a24" } },
    timeScale: { borderColor: "#1e2430" }, rightPriceScale: { borderColor: "#1e2430" },
    crosshair: { mode: 0 },
  });

  function destroy () {
    if (!cur) return;
    try { cur.chart && cur.chart.remove (); cur.rsi && cur.rsi.remove (); } catch (_) {}
    if (cur.ro) cur.ro.disconnect ();
    cur = null;
  }

  async function open (id) {
    const c = data.candidates[+id.split ("|")[2]];
    destroy ();
    cur = { id };
    render ();
    const panel = $e ("ewPanel");
    panel.classList.remove ("hidden");
    $e ("ewTitle").innerHTML = `${esc (c.symbol)} <span class="ewMuted">· ${esc (c.company || "")}</span>`;
    $e ("ewSub").textContent = `Wave ${c.wave} · ${c.status} · ${c.pattern}${c.stage ? ` (${c.stage})` : ""} · score ${num (c.score, 0)} ${c.confidence || ""}`;
    $e ("ewTv").href = c.tv_link || "#";
    $e ("ewInfo").innerHTML = info (c);
    panel.scrollIntoView ({ behavior: "smooth", block: "start" });
    let bars = [];
    try {
      const r = await fetch (`data/elliott_bars/${String (c.symbol).replace (/[^A-Za-z0-9._-]/g, "_")}.json`);
      bars = (await r.json ()).bars || [];
    } catch (_) {}
    if (!cur || cur.id !== id) return;
    if (!bars.length) { $e ("ewChart").innerHTML = '<div class="ewNone">No price data for this symbol.</div>'; return; }
    draw (c, bars);
  }

  function info (c) {
    const row = (k, v) => (v == null || v === "" || v === "—" ? "" : `<div><dt>${k}</dt><dd>${v}</dd></div>`);
    const tg = (c.cz_targets || []).map ((t) => num (t)).join (" / ");
    const pts = Object.entries (c.points || {}).concat (Object.entries (c.legs || {})).map (([k, p]) => `${k} ${num (p.price)} (${p.date})`).join (" · ");
    return `<dl class="grid attrGrid ewGrid">
      ${row ("Final-leg zone", c.cz_lo != null ? `${esc (c.cz_leg || "C")} ${num (c.cz_lo)}–${num (c.cz_hi)} (leg=1x ${num (c.cz_c100)})` : "")}
      ${row ("Confluence", (c.cz_levels || []).join (", "))}
      ${row ("Entry", num (c.cz_entry))}${row ("Stop", num (c.cz_stop))}${row ("Targets", tg)}${row ("R:R (T1)", num (c.cz_rr, 1))}
      ${row ("Close · low", `${num (c.close)} · ${num (c.low)} (${esc (c.low_date || "")})`)}
      ${row ("Retrace low / now", c.retrace_low != null ? `${Math.round (c.retrace_low * 100)}% / ${Math.round ((c.retrace_now || 0) * 100)}%` : "")}
      ${row ("Swing high to break", num (c.swing_high))}${row ("Invalidation", num (c.invalidation))}
      ${row ("RSI now · at low", `${num (c.rsi_now, 0)} · ${num (c.rsi_at_low, 0)}${c.divergence ? " · divergence" : ""}`)}
      ${row ("Reversal", esc ([c.reversal_candle, c.reversal_volume ? "volume" : ""].filter (Boolean).join (", ")))}
      ${row ("Market", esc (c.market_regime))}
      ${row ("Sector", esc ([c.sector_name, c.sector_stage, c.sector_transition, c.sector_breadth && `breadth ${c.sector_breadth}`].filter (Boolean).join (" · ") || c.sector_strength))}
      ${row ("Alignment", esc (c.alignment))}${row ("Relative strength", esc (c.rs_label))}
      ${row ("Overall", c.overall_score != null ? `${num (c.overall_score, 0)} <span class="ewMuted">${esc (c.overall_note || "")}</span>` : "")}
      <div class="span2">${row ("Wave points", esc (pts))}</div>
      <div class="span2">${row ("Why", esc ((c.why || []).join ("; ")))}</div>
      <div class="span2">${row ("Alternates", esc ((c.alt || []).concat (c.alt_summary ? [c.alt_summary] : []).join ("; ")))}</div>
    </dl>`;
  }

  function draw (c, raw) {
    const el = $e ("ewChart"), rel = $e ("ewRsi");
    el.innerHTML = ""; rel.innerHTML = "";
    const dates = raw.map ((b) => b[0]), closes = raw.map ((b) => b[4]);
    const chart = LightweightCharts.createChart (el, { ...theme (), layout: { ...(theme ().layout || {}), attributionLogo: false }, width: el.clientWidth, height: el.clientHeight || 420 });
    const rch = LightweightCharts.createChart (rel, { ...theme (), layout: { ...(theme ().layout || {}), attributionLogo: false }, width: rel.clientWidth, height: rel.clientHeight || 120, timeScale: { visible: false, borderColor: "#1e2430" } });
    cur.chart = chart; cur.rsi = rch;
    const candles = chart.addCandlestickSeries ({ upColor: "#22c55e", downColor: "#ef4444", borderVisible: false, wickUpColor: "rgba(34,197,94,0.75)", wickDownColor: "rgba(239,68,68,0.75)" });
    candles.setData (raw.map ((b) => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4] })));
    const vol = chart.addHistogramSeries ({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale ("vol").applyOptions ({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData (raw.map ((b) => ({ time: b[0], value: b[5] || 0, color: b[4] >= b[1] ? "rgba(34,197,94,0.28)" : "rgba(239,68,68,0.28)" })));
    for (const [n, col] of [[50, "#fb8c00"], [200, "#a855f7"]]) {
      const s = chart.addLineSeries ({ color: col, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: `EMA ${n}` });
      s.setData (ema (closes, n).map ((v, i) => ({ time: dates[i], value: v })));
    }
    const rv = rsi (closes);
    const rs = rch.addLineSeries ({ color: "#a78bfa", lineWidth: 1, priceLineVisible: false, title: "RSI 14" });
    rs.setData (rv.map ((v, i) => (v == null ? { time: dates[i] } : { time: dates[i], value: v })));
    for (const y of [30, 50, 70]) rs.createPriceLine ({ price: y, color: "#334155", lineWidth: 1, lineStyle: y === 50 ? 2 : 1, axisLabelVisible: false });
    rch.priceScale ("right").applyOptions ({ autoScale: false, scaleMargins: { top: 0.05, bottom: 0.05 } });
    rs.applyOptions ({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 10, maxValue: 90 } }) });

    // Fib levels (bold = nearest), invalidation, swing high
    for (const f of c.fib_levels || []) {
      const key = c.nearest_fib != null && Math.abs (f.ratio - c.nearest_fib) < 1e-6;
      candles.createPriceLine ({ price: f.price, color: FIB_COLORS[String (+f.ratio)] || "#757575", lineWidth: key ? 2 : 1, lineStyle: 0, axisLabelVisible: true, title: `${+(f.ratio * 100).toFixed (1)}%` });
    }
    if (c.invalidation != null) candles.createPriceLine ({ price: c.invalidation, color: "#ef4444", lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: "invalidation" });
    if (c.swing_high != null) candles.createPriceLine ({ price: c.swing_high, color: "#94a3b8", lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: "swing high to break" });

    // wave labels + zigzag through 0-1-(2-3) and the corrective legs
    const marks = [];
    for (const [lab, p] of Object.entries (c.points || {})) marks.push ({ lab, p, col: WAVE_COLOR, wave: true });
    for (const [lab, p] of Object.entries (c.legs || {})) marks.push ({ lab, p, col: LEG_COLOR, wave: false });
    marks.forEach ((m) => { m.i = posOf (dates, m.p.date); });
    marks.sort ((a, b) => a.i - b.i || (a.wave ? 0 : 1) - (b.wave ? 0 : 1));
    const labelAt = {};
    const mk = marks.map ((m) => {
      const b = raw[m.i], hi = Math.abs (m.p.price - b[2]) <= Math.abs (m.p.price - b[3]);
      (labelAt[dates[m.i]] = labelAt[dates[m.i]] || []).push (`${m.lab} ${num (m.p.price)}`);
      return { time: dates[m.i], position: hi ? "aboveBar" : "belowBar", color: m.col, shape: hi ? "arrowDown" : "arrowUp", text: m.lab, size: 0.6 };
    });
    for (const [dt, l, col] of c.__flags || []) {
      const i = posOf (dates, dt);
      (labelAt[dates[i]] = labelAt[dates[i]] || []).push (l);
      mk.push ({ time: dates[i], position: "belowBar", color: col, shape: "circle", text: l, size: 0.8 });
    }
    mk.sort ((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    candles.setMarkers (mk);
    const path = [];
    for (const m of marks) { const t = dates[m.i]; if (path.length && path[path.length - 1].time === t) path[path.length - 1].value = m.p.price; else path.push ({ time: t, value: m.p.price }); }
    if (path.length >= 2) {
      const zz = chart.addLineSeries ({ color: "rgba(203,213,225,0.75)", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, pointMarkersVisible: true });
      zz.setData (path);
    }
    // triangle boundaries, extended to the last bar
    for (const ln of c.lines || []) {
      const [a, b] = ln; if (!a || !b) continue;
      const i1 = posOf (dates, a.date), i2 = posOf (dates, b.date), xe = dates.length - 1;
      if (i1 === i2) continue;
      const ye = a.price + (b.price - a.price) * (xe - i1) / (i2 - i1);
      const s = chart.addLineSeries ({ color: "#14b8a6", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData ([{ time: dates[i1], value: a.price }, { time: dates[xe], value: ye }]);
    }
    // final-leg zone band (shaded overlay kept in sync with the price scale)
    const band = $e ("ewBand");
    const hasZone = c.cz_lo != null && c.cz_hi != null;
    band.classList.toggle ("hidden", !hasZone);
    if (hasZone) band.querySelector ("span").textContent = `${c.cz_leg || "C"} zone ${num (c.cz_lo)}–${num (c.cz_hi)}`;
    let placeBand = () => {
      if (!hasZone || !cur || cur.chart !== chart) return;
      const y1 = candles.priceToCoordinate (c.cz_hi), y2 = candles.priceToCoordinate (c.cz_lo);
      if (y1 == null || y2 == null) { band.style.display = "none"; return; }
      const w = chart.timeScale ().width ();
      band.style.display = "";
      Object.assign (band.style, { top: `${Math.min (y1, y2)}px`, height: `${Math.max (2, Math.abs (y2 - y1))}px`, width: `${w}px` });
    };

    // visible range: from just before wave point 0 to the last bar (+ room on the right)
    const p0 = marks.length ? marks[0].i : c.__mark ? posOf (dates, c.__mark) - 60 : dates.length - 160;
    const from = Math.max (0, Math.min (p0 - 15, dates.length - 120));
    const range = { from, to: dates.length + Math.max (8, Math.round ((dates.length - from) * 0.08)) };
    chart.timeScale ().setVisibleLogicalRange (range);
    let syncing = false;
    chart.timeScale ().subscribeVisibleLogicalRangeChange ((r) => { if (r && !syncing) { syncing = true; rch.timeScale ().setVisibleLogicalRange (r); syncing = false; } requestAnimationFrame (placeBand); });
    rch.timeScale ().subscribeVisibleLogicalRangeChange ((r) => { if (r && !syncing) { syncing = true; chart.timeScale ().setVisibleLogicalRange (r); syncing = false; } });
    rch.timeScale ().setVisibleLogicalRange (range);

    // report-date marker (dashed): bars after it are what happened next; History charts mark the first-flag date
    const vl = $e ("ewVline");
    const md = c.__mark || (data && data.asof);
    const rd = md ? dates[posOf (dates, md)] : null;
    const placeV = () => {
      const x = rd ? chart.timeScale ().timeToCoordinate (rd) : null;
      if (x == null) { vl.classList.add ("hidden"); return; }
      vl.classList.remove ("hidden"); vl.style.left = `${x}px`;
      vl.querySelector ("span").textContent = c.__mark ? `flagged ${md}` : `report ${md}`;
    };
    const pb = placeBand;
    placeBand = () => { pb (); placeV (); };
    // crosshair tooltip: date, OHLC, RSI, wave label
    const tip = $e ("ewTip");
    const idx = Object.fromEntries (dates.map ((d, i) => [d, i]));
    const onMove = (p) => {
      placeBand ();
      const k = p && p.time != null ? tkey (p.time) : null;
      const i = k != null ? idx[k] : undefined;
      if (i == null) { tip.classList.add ("hidden"); return; }
      const b = raw[i];
      const lab = labelAt[k];
      tip.innerHTML = `<div class="ewTipD">${k}</div>O ${num (b[1])} H ${num (b[2])} L ${num (b[3])} C ${num (b[4])}` +
        `<div>RSI ${num (rv[i], 1)}${b[5] ? ` · Vol ${num (b[5], 0)}` : ""}</div>` + (lab ? `<div class="ewTipW">Wave ${esc (lab.join (", "))}</div>` : "");
      tip.classList.remove ("hidden");
      if (p.point) {
        const W = el.clientWidth, x = p.point.x + 14;
        tip.style.left = `${x + 170 > W ? Math.max (0, p.point.x - 180) : x}px`;
        tip.style.top = `${Math.max (0, p.point.y - 70)}px`;
      }
    };
    chart.subscribeCrosshairMove (onMove);
    rch.subscribeCrosshairMove ((p) => { if (p && p.time != null) { onMove ({ ...p, point: p.point ? { x: p.point.x, y: el.clientHeight - 80 } : null }); } else tip.classList.add ("hidden"); });

    cur.ro = new ResizeObserver (() => {
      chart.applyOptions ({ width: el.clientWidth, height: el.clientHeight });
      rch.applyOptions ({ width: rel.clientWidth });
      requestAnimationFrame (placeBand);
    });
    cur.ro.observe (el);
    cur.candles = candles; cur.labelAt = labelAt; cur.dates = dates; cur.raw = raw;
    setTimeout (placeBand, 50);
  }

  document.addEventListener ("DOMContentLoaded", () => {
    const tabs = $e ("viewTabs"), view = $e ("elliottView");
    if (!tabs || !view) return;
    tabs.addEventListener ("click", (ev) => {
      const b = ev.target.closest ("[data-view]");
      if (!b) return;
      const on = b.dataset.view === "elliott";
      view.classList.toggle ("hidden", !on);
      if (on) {
        ["signalsView", "sectorsView", "historyView"].forEach ((v) => $e (v) && $e (v).classList.add ("hidden"));
        tabs.querySelectorAll ("[data-view]").forEach ((x) => x.classList.toggle ("active", x === b));
        load ();
      }
    }, true);
    $e ("ewSections").addEventListener ("click", (ev) => {
      const th = ev.target.closest ("th[data-sort]");
      if (th && hist) return;
      if (th) { const k = th.dataset.sort; sort = { key: k, dir: sort.key === k ? -sort.dir : (k === "symbol" || k === "status" || k === "pattern" ? 1 : -1) }; render (); return; }
      const trh = ev.target.closest ("tr[data-ewh]");
      if (trh) { openHistory (trh.dataset.ewh); return; }
      const tr = ev.target.closest ("tr[data-ew]");
      if (tr) open (tr.dataset.ew);
    });
    const onHF = (ev) => { const k = ev.target.dataset && ev.target.dataset.hf; if (k && hist) { hf[k] = ev.target.value; renderHistory (); } };
    $e ("ewSections").addEventListener ("change", onHF);
    $e ("ewDate").addEventListener ("change", (ev) => load (ev.target.value));
    $e ("ewAltToggle").addEventListener ("change", (ev) => { showAlt = ev.target.checked; render (); });
    const closePanel = () => { if ($e ("ewPanel").classList.contains ("hidden")) return; destroy (); $e ("ewPanel").classList.add ("hidden"); hist ? renderHistory () : render (); };
    $e ("ewClose").addEventListener ("click", closePanel);
    document.addEventListener ("keydown", (ev) => { if (ev.key === "Escape" && !$e ("elliottView").classList.contains ("hidden")) closePanel (); });
    if (location.hash === "#elliott") tabs.querySelector ('[data-view="elliott"]').click ();
  });
  window.__elliott = { get cur () { return cur; } };
})();
