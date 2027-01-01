// ---- Bottoms tab (data/w2b.json, built by dashboard/w2b_build.py) ----
// Two views: Wave 2 Bottom Detection and Wave 4 Bottom Detection (separate engines, same five statuses on daily closes).
// The main list has nine columns only; everything else (Fib levels, projections, supports, evidence, context, Elliott scores, swing points,
// status history, staged entry) is in the detail view. The staged-entry layer is a SEPARATE list below the main one.
// Presentation only: the engine's status letters are mapped to five names here, nothing is recalculated.
// A stock inside a zone is NOT a buy signal: the point is to track it and wait for reversal evidence.
(function () {
  const $w = (id) => document.getElementById (id);
  const esc = (s) => String (s ?? "").replace (/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const num = (v, d = 2) => (v == null || v === "" || !isFinite (v) ? "—" : (+v).toLocaleString ("en-IN", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
  const pct = (v, d = 1) => (v == null || !isFinite (v) ? "—" : `${v >= 0 ? "+" : ""}${(+v).toFixed (d)}%`);
  const FIB_COLORS = { "0.236": "#94a3b8", "0.382": "#f59e0b", "0.5": "#a855f7", "0.618": "#3b82f6", "0.786": "#22c55e" };

  // the five statuses of the main report, in display order; engine letters A B C D E are mapped onto them (C has sub-statuses C1-C3, detail view only)
  const STATUS = [
    { key: "forming", name: "Possible Bottom Forming" },
    { key: "inside", name: "Inside Potential Bottom Zone" },
    { key: "approaching", name: "Approaching Bottom Zone" },
    { key: "confirmed", name: "Bottom Confirmed" },
    { key: "failed", name: "Bottom Zone Failed / Wave Count Invalidated" },
  ];
  const BY_KEY = Object.fromEntries (STATUS.map ((s, i) => [s.key, { ...s, order: i }]));
  const ENGINE_TO_KEY = { A: "approaching", B: "inside", C: "forming", D: "confirmed", E: "failed", "-": "none" };
  const COLS = ["Stock", "Wave", "Correction Pattern", "Bottom Status", "Potential Bottom Zone", "Current Price", "Confirmation Level", "Invalidation Level", "What to Watch"];

  let data = null, loaded = false, wave = "2", filter = "all", q = "", showNoZone = false, showStopped = false, cur = null;

  const keyOf = (r) => ENGINE_TO_KEY[r.status] || "none";
  const statusName = (r) => (keyOf (r) === "none" ? "No zone in play" : BY_KEY[keyOf (r)].name);
  const patternOf = (r) => { const p = r.pattern || "—"; return r.triangle && !/triangle/i.test (p) ? `${p} (triangle)` : p; };
  const nameOf = (r) => r.company || r.symbol;

  // ---------- one row of the main list (also what the CSV export writes) ----------
  function vm (r, w) {
    const z = r.zone;
    const o = {
      r, w, key: keyOf (r), name: nameOf (r), symbol: r.symbol, wave: w, pattern: patternOf (r),
      status: statusName (r), zone: z ? `${num (z.lo)}-${num (z.hi)}` : "",
      price: r.close, confirm: r.confirm_level, inval: r.invalidation,
    };
    o.watch = watchLine (o);
    o.why = whyListed (o);
    return o;
  }

  function watchLine (o) {
    const r = o.r, zt = r.zone ? `${num (r.zone.lo)}-${num (r.zone.hi)}` : "";
    const c = o.confirm != null ? num (o.confirm) : null, inv = num (o.inval);
    const lvl = r.triangle_info && r.triangle_info.usable ? "upper boundary" : "swing high";
    const fail = o.w === "4" ? `Count fails on a close below the Wave 1 high ${inv} (overlap).` : `Count fails on a close below ${inv}.`;
    switch (o.key) {
      case "approaching": return `Close is ${num (r.zone_dist_pct, 1)}% above the zone; wait for it to reach ${zt}.`;
      case "inside": return `Inside the zone, no reversal evidence yet. Watch for a bullish reaction candle or a slowing decline. ${fail}`;
      case "forming":
        if (r.sub === "C3") return `Closed above the ${lvl} ${c}; waiting for a retest that holds and a fresh upward move.`;
        if (r.sub === "C2") return `Closed above the reaction-candle high; next test is the ${lvl} ${c}. ${fail}`;
        return `Reversal evidence (${(r.signs || []).join (", ") || "see detail"}); not confirmed. ${fail}`;
      case "confirmed": return `Broke ${c}, retest held, fresh upward move followed; watch that it keeps holding. ${fail}`;
      case "failed": return o.w === "4" ? "Wave 1 high overlapped on a close: count invalid (unless it is a diagonal), wait for a recount." : "Wave 1 origin broken on a close: the count is invalid, wait for a recount.";
      default: return "No zone in play; nothing to watch yet.";
    }
  }

  function whyListed (o) {
    const r = o.r;
    if (o.w === "4") return `Elliott Wave 4 count (${o.pattern}${r.stage ? `, ${r.stage}` : ""}, Elliott status "${r.elliott_status || "—"}"). Engine: ${r.reason || "—"}.`;
    return `Elliott Wave 2 count (${o.pattern}, Wave 1 ${pct (r.wave1_gain_pct, 0)}). Engine: ${r.reason || "—"}.`;
  }

  // ---------- data ----------
  async function load () {
    if (loaded) return;
    loaded = true;
    try {
      const r = await fetch ("data/w2b.json", { cache: "no-cache" });
      if (!r.ok) throw new Error (r.status);
      data = await r.json ();
    } catch (_) {
      $w ("w2bMeta").textContent = window.STATIC_MODE ? "No Bottoms data in this build." : "No Bottoms data yet: run  python dashboard/w2b_build.py  in signal_desk, then reload.";
      return;
    }
    data.rows4 = data.rows4 || [];
    data.staged = data.staged || [];
    const zoned = data.rows.filter ((r) => keyOf (r) !== "none").length;
    $w ("w2bMeta").innerHTML = `Elliott list of <b>${esc (data.asof_report)}</b> · prices to <b>${esc (data.bars_to)}</b> (latest daily close) · ${data.rows.length} Wave-2 counts, ${zoned} with a zone${(data.skipped_short_history || []).length ? ` (${data.skipped_short_history.length} hidden: under 2 years of data)` : ""} · ${data.rows4.length} Wave-4 counts${data.w4_alt_hidden ? ` (${data.w4_alt_hidden} alternative counts not shown)` : ""} · statuses are on daily closes`;
    $w ("w2bN2").textContent = data.rows.length;
    $w ("w2bN4").textContent = data.rows4.length;
    renderBacktest (); renderChips (); render (); renderStaged ();
  }

  function renderBacktest () {
    const bt = data.backtest || {};
    if (!bt.headline) { $w ("w2bBt").classList.add ("hidden"); return; }
    const tables = (bt.tables || []).map ((t) => `<h5>${esc (t.title)}</h5>` + (t.note ? `<p>${esc (t.note)}</p>` : "") +
      `<div class="ewTableWrap"><table class="hTable w2bMini"><thead><tr>${t.head.map ((h) => `<th>${esc (h)}</th>`).join ("")}</tr></thead><tbody>` +
      t.rows.map ((r) => `<tr>${r.map ((c) => `<td>${esc (c)}</td>`).join ("")}</tr>`).join ("") + "</tbody></table></div>").join ("");
    $w ("w2bBtBody").innerHTML = `<p><b>${esc (bt.headline)}</b></p>` +
      `<ul class="w2bList">${(bt.points || []).map ((p) => `<li>${esc (p)}</li>`).join ("")}</ul>` + tables +
      `<p>${esc (bt.protocol || "")} Full report: ${esc (data.backtest_report || "backtest/w2b2_report.md")}.</p>`;
  }

  const rowsOf = (w) => (w === "4" ? data.rows4 : data.rows);
  const visible = (w) => rowsOf (w).filter ((r) => showNoZone || keyOf (r) !== "none");

  function renderChips () {
    const box = $w ("w2bChips");
    const base = visible (wave);
    const n = (k) => (k === "all" ? base.length : base.filter ((r) => keyOf (r) === k).length);
    const list = [["all", "All"], ...STATUS.map ((s) => [s.key, s.name])];
    box.innerHTML = list.map (([k, l]) => `<button type="button" class="chip ${filter === k ? "active" : ""}" data-f="${k}">${esc (l)} <span class="ewCount">${n (k)}</span></button>`).join ("");
  }

  const hit = (r) => !q || (r.symbol + " " + (r.company || "")).toLowerCase ().includes (q);
  const alpha = (a, b) => a.name.localeCompare (b.name) || a.symbol.localeCompare (b.symbol);

  // rows of one view as currently shown (status order, then alphabetical; no score anywhere)
  function shown (w) {
    if (!data) return [];
    const ord = (o) => (o.key === "none" ? 99 : BY_KEY[o.key].order);
    return visible (w).filter ((r) => (filter === "all" || keyOf (r) === filter) && hit (r)).map ((r) => vm (r, w)).sort ((a, b) => ord (a) - ord (b) || alpha (a, b));
  }

  const statusBadge = (o) => `<span class="w2bStatus w2bs-${o.key}">${esc (o.status)}</span>`;

  function zoneCell (o) {
    const z = o.r.zone;
    return z ? `${num (z.lo)} – ${num (z.hi)}` : "—";
  }

  function render () {
    const rows = shown (wave);
    if (!rows.length) { $w ("w2bList").innerHTML = '<div class="ewNone">No counts match.</div>'; return; }
    const html = ['<div class="ewTableWrap"><table class="hTable ewTable w2bTable"><thead><tr>' + COLS.map ((h) => `<th>${h}</th>`).join ("") + "</tr></thead><tbody>"];
    for (const o of rows) {
      html.push (`<tr data-s="${esc (o.symbol)}" class="${cur && cur.symbol === o.symbol && cur.w === wave ? "active" : ""}" title="${esc (o.why)}">` +
        `<td><b>${esc (o.name)}</b><div class="ewMuted w2bCo">${esc (o.symbol)}</div></td><td>${o.wave}</td><td>${esc (o.pattern)}</td>` +
        `<td>${statusBadge (o)}</td><td>${zoneCell (o)}</td><td>${num (o.price)}</td><td>${num (o.confirm)}</td><td>${num (o.inval)}</td>` +
        `<td class="w2bWatch">${esc (o.watch)}</td></tr>`);
    }
    html.push ("</tbody></table></div>");
    $w ("w2bList").innerHTML = html.join ("");
  }

  // ---------- CSV export: the nine columns plus why-listed, for the rows currently shown ----------
  const csvCell = (v) => { const s = String (v ?? ""); return /[",\n\r]/.test (s) ? `"${s.replace (/"/g, '""')}"` : s; };
  const csvNum = (v) => (v == null || !isFinite (v) ? "" : (+v).toFixed (2));
  function exportCsv (w) {
    if (!data) return;
    const lines = [[...COLS, "Why Listed"].map (csvCell).join (",")];
    for (const o of shown (w)) {
      lines.push ([`${o.name} (${o.symbol})`, o.wave, o.pattern, o.status, o.r.zone ? `${csvNum (o.r.zone.lo)}-${csvNum (o.r.zone.hi)}` : "", csvNum (o.price), csvNum (o.confirm), csvNum (o.inval), o.watch, o.why].map (csvCell).join (","));
    }
    const text = lines.join ("\r\n") + "\r\n";
    const name = `wave${w}_bottoms_${data.bars_to || data.asof_report || "latest"}.csv`;
    const url = URL.createObjectURL (new Blob ([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement ("a");
    a.href = url; a.download = name; document.body.appendChild (a); a.click (); a.remove ();
    setTimeout (() => URL.revokeObjectURL (url), 1500);
    window.__w2bLastCsv = { name, text };
  }

  // ---------- staged entries triggered (separate list, own CSV) ----------
  const stagedRows = () => (data.staged || []).filter ((x) => showStopped || !x.stopped);
  const fillOf = (x, n) => (x.fills || []).find ((f) => f.stage === n);
  const lastTrigger = (x) => (x.fills || []).reduce ((m, f) => (f.date > m ? f.date : m), "");

  function renderStaged () {
    const rows = stagedRows ().slice ().sort ((a, b) => lastTrigger (b).localeCompare (lastTrigger (a)) || a.symbol.localeCompare (b.symbol));
    const all = (data.staged || []).length, open_ = (data.staged || []).filter ((x) => !x.stopped).length;
    $w ("w2bStagedN").textContent = `${open_} open${all > open_ ? ` · ${all - open_} stopped out` : ""}`;
    if (!rows.length) { $w ("w2bStagedList").innerHTML = '<div class="ewNone">No stock has met a staged-entry condition.</div>'; return; }
    const cell = (x, n) => { const f = fillOf (x, n); return f ? `${esc (f.date)}<div class="ewMuted">${num (f.price)}</div>` : "—"; };
    const head = ["Stock", "Wave", "Stage reached", "Stage 1 (25%)", "Stage 2 (50%)", "Stage 3 (25%)", "Blended entry", "Initial stop", "Risk to stop", "Bottom status now", "Volume expansion (stage 3, preferred)"];
    const body = rows.map ((x) => `<tr data-st="${esc (x.symbol)}" data-sw="${x.wave}" class="${x.stopped ? "w2bStopped" : ""}"><td><b>${esc (x.company || x.symbol)}</b><div class="ewMuted w2bCo">${esc (x.symbol)}${x.listed === false ? " · no longer in the Elliott list" : ""}</div></td><td>${x.wave}</td>` +
      `<td>${esc (x.state)}</td><td>${cell (x, 1)}</td><td>${cell (x, 2)}</td><td>${cell (x, 3)}</td><td>${num (x.avg_entry)}</td><td>${num (x.stop)}</td><td>${num (x.risk_pct, 1)}%</td>` +
      `<td>${esc (x.bottom_status || "—")}</td><td>${x.stage >= 3 ? (x.vol_expansion ? "yes" : "no") : "—"}</td></tr>`).join ("");
    $w ("w2bStagedList").innerHTML = `<div class="ewTableWrap"><table class="hTable ewTable w2bTable w2bStagedTable"><thead><tr>${head.map ((h) => `<th>${h}</th>`).join ("")}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  function exportStaged () {
    if (!data) return;
    const head = ["Stock", "Symbol", "Wave", "State", "Stopped out", "Stage 1 date", "Stage 1 price", "Stage 2 date", "Stage 2 price", "Stage 3 date", "Stage 3 price",
      "Blended average entry", "Initial stop", "Risk per share", "Risk % of entry", "Volume expansion at stage 3 (preferred, not required)", "Bottom status now", "Still in the Elliott list"];
    const lines = [head.map (csvCell).join (",")];
    for (const x of stagedRows ()) {
      const f = (n) => fillOf (x, n) || {};
      lines.push ([x.company || x.symbol, x.symbol, x.wave, x.state, x.stopped ? `yes (${x.stop_date || ""})` : "no", f (1).date, csvNum (f (1).price), f (2).date, csvNum (f (2).price), f (3).date, csvNum (f (3).price),
        csvNum (x.avg_entry), csvNum (x.stop), csvNum (x.risk_per_share), csvNum (x.risk_pct), x.stage >= 3 ? (x.vol_expansion ? "yes" : "no") : "", x.bottom_status || "", x.listed === false ? "no" : "yes"].map (csvCell).join (","));
    }
    const text = lines.join ("\r\n") + "\r\n";
    const name = `staged_entries_${data.bars_to || "latest"}.csv`;
    const url = URL.createObjectURL (new Blob ([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement ("a");
    a.href = url; a.download = name; document.body.appendChild (a); a.click (); a.remove ();
    setTimeout (() => URL.revokeObjectURL (url), 1500);
    window.__w2bLastCsv = { name, text };
  }

  // ---------- chart ----------
  const theme = () => ({
    layout: { background: { color: "transparent" }, textColor: "#8b95a7", fontFamily: "Inter, system-ui, sans-serif", attributionLogo: false },
    grid: { vertLines: { color: "#151a24" }, horzLines: { color: "#151a24" } },
    timeScale: { borderColor: "#1e2430" }, rightPriceScale: { borderColor: "#1e2430" }, crosshair: { mode: 0 },
  });
  const posOf = (dates, d) => { let lo = 0, hi = dates.length - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] <= d) { r = m; lo = m + 1; } else hi = m - 1; } return r; };

  function destroy () {
    if (!cur) return;
    try { cur.chart && cur.chart.remove (); } catch (_) {}
    if (cur.ro) cur.ro.disconnect ();
    $w ("w2bBands").innerHTML = "";
    cur = null;
  }

  async function open (sym) {
    const r = rowsOf (wave).find ((x) => x.symbol === sym);
    if (!r) return;
    destroy ();
    cur = { symbol: sym, row: r, w: wave };
    const o = vm (r, wave);
    render ();
    $w ("w2bPanel").classList.remove ("hidden");
    $w ("w2bTitle").innerHTML = `${esc (r.company || r.symbol)} <span class="ewMuted">· ${esc (r.symbol)}</span> ${statusBadge (o)}`;
    $w ("w2bSub").textContent = `Wave ${wave} · ${o.pattern}${wave === "2" ? ` · Wave 1 ${pct (r.wave1_gain_pct, 0)}` : ""}`;
    $w ("w2bTv").href = r.tv_link || `https://www.tradingview.com/chart/?symbol=NSE:${encodeURIComponent (r.symbol)}`;
    $w ("w2bInfo").innerHTML = wave === "2" ? info2 (r, o) : info4 (r, o);
    $w ("w2bPanel").scrollIntoView ({ behavior: "smooth", block: "start" });
    let bars = [];
    try { bars = (await (await fetch (`data/w2b_bars/${String (sym).replace (/[^A-Za-z0-9._-]/g, "_")}.json`)).json ()).bars || []; } catch (_) {}
    if (!cur || cur.symbol !== sym) return;
    if (!bars.length) { $w ("w2bChart").innerHTML = '<div class="ewNone">No price data for this symbol.</div>'; return; }
    wave === "2" ? draw2 (r, bars) : draw4 (r, bars);
  }

  // ---------- detail view ----------
  const kv = (k, v) => (v == null || v === "" || v === "—" ? "" : `<div><dt>${k}</dt><dd>${v}</dd></div>`);
  const sec = (title, body) => `<section class="w2bSec"><h4>${title}</h4>${body}</section>`;
  const tbl = (head, rows) => `<div class="ewTableWrap"><table class="hTable w2bMini"><thead><tr>${head.map ((h) => `<th>${h}</th>`).join ("")}</tr></thead><tbody>${rows.map ((r) => `<tr>${r.map ((c) => `<td>${c}</td>`).join ("")}</tr>`).join ("")}</tbody></table></div>`;

  function sectionStatus (r, o, w) {
    const lines = [kv ("Bottom status (on daily closes)", `<span class="w2bStatus w2bs-${o.key}">${esc (o.status)}</span>`)];
    lines.push (kv ("Status since", r.status_since ? `${esc (r.status_since)} <span class="ewMuted">(see the history below)</span>` : ""));
    if (r.sub) lines.push (kv (`Finer detail ${r.sub}`, esc (r.sub_text || "")));
    if ((r.signs || []).length) lines.push (kv ("Reversal evidence behind it", esc (r.signs.join ("; "))));
    lines.push (kv ("Engine reading", esc (r.reason)));
    if (w === "4") lines.push (kv ("Elliott status", esc (`${r.elliott_status || "—"}${r.stage ? ` (${r.stage})` : ""}`)));
    lines.push (kv ("First listed by the Elliott scan", esc (r.first_listed || "")));
    lines.push (kv ("Why it is listed", esc (o.why)), kv ("What to watch", esc (o.watch)));
    return sec ("Status and why it is listed", `<dl class="grid attrGrid ewGrid">${lines.join ("")}</dl>`);
  }

  function historyBlock (r) {
    const h = r.history || [];
    if (!h.length) return '<div class="ewMuted">No status history recorded yet.</div>';
    const rows = h.slice ().reverse ().map ((x) => [esc (x[0]), esc (x[1] || "first record"), esc (x[2]), x[3] === "backfill" ? '<span class="ewMuted">backfilled</span>' : "recorded daily"]);
    return tbl (["Date (daily close)", "From", "To", "Basis"], rows) +
      '<div class="ewMuted w2bFoot">Append-only: one row per status change, kept by date (data/journal/bottoms/status_history.csv). "Backfilled" rows were reconstructed with the same engine session by session from the start of the correction (each session sees only its own and earlier bars) using the count as listed today; later rows are recorded as the sessions arrive.</div>';
  }

  function wave4Rules (r) {
    const ev = r.engine_evidence || {};
    const items = [
      `<li><b>Overlap rule (invalidation).</b> A Wave 4 must not trade inside Wave 1's territory: a daily close below the Wave 1 high (${num (r.invalidation)}) invalidates the count. ${esc (r.diagonal_caveat || "")}</li>`,
      ev.wick_breach ? "<li>An intraday low went under the Wave 1 high without a close under it: noted, the count is not failed.</li>" : "",
      ...(r.guidelines || []).map ((g) => `<li>${esc (g)} <span class="ewMuted">(guideline, not a filter)</span></li>`),
      ...(r.triangle_warnings || []).map ((g) => `<li>${esc (g)}</li>`),
    ].filter (Boolean);
    return `<ul class="w2bList">${items.join ("")}</ul>`;
  }

  function triangleBlock (r) {
    const t = r.triangle_info;
    if (!t) return "";
    if (!t.usable) return sec ("ABCDE triangle reading", `<div class="ewMuted">${esc (t.note || "")}</div>`);
    const lines = [kv ("Pattern", esc (t.name)), kv ("Legs found", esc (t.legs.join (" "))),
      kv ("Upper boundary (B-D) now", num (t.upper_now)), kv ("Lower boundary (A-C) now", num (t.lower_now)),
      kv ("Width vs first leg", `${(t.convergence * 100).toFixed (0)}%`),
      kv ("Apex", t.apex_bars == null ? "boundaries do not converge" : `${t.apex_bars >= 0 ? "about " + Math.round (t.apex_bars) + " bars ahead" : "passed " + Math.round (-t.apex_bars) + " bars ago"}`),
      kv ("E band (0.618-0.786 of C-D below D)", t.e_band ? `${num (t.e_band[0])} – ${num (t.e_band[1])}` : ""),
      kv ("E formed / looks complete", `${t.e_formed ? "yes" : "no"} / ${t.e_complete ? "yes" : "no"}`),
      kv ("Nearing completion", `${t.nearing ? "yes" : "no"}: ${esc ((t.reasons || []).join ("; "))}`)];
    return sec ("ABCDE triangle reading (no Wave-C projection applies)", `<dl class="grid attrGrid ewGrid">${lines.join ("")}</dl>` +
      `<div class="ewMuted w2bFoot">The potential completion zone is built from the lower boundary at the bar E forms, the E band and the Wave 4 Fib / support levels. The confirmation level is the upper boundary (B-D line): a close above it after E, a retest that holds, then a fresh upward move.</div>`);
  }

  function stagedBlock (r) {
    const s = r.staged || { stage: 0 };
    const head = '<div class="ewMuted w2bFoot">This is a separate layer from the bottom status above. It only reports which of the staged-entry rules have been met; it is not a recommendation.</div>';
    if (!s.stage) {
      const wl = r.reaction_high != null && isFinite (r.reaction_high) && keyOf (r) !== "failed" && keyOf (r) !== "approaching" && keyOf (r) !== "none"
        ? `Stage 1 would need the first close above the high of the bullish reaction candle (${num (r.reaction_high)}, ${esc (r.reaction_date)}).` : "Stage 1 needs a bullish reaction candle near the zone, then the first close above its high.";
      return `<dl class="grid attrGrid ewGrid">${kv ("State", "No entry condition met")}${kv ("Entry / stop / risk", "none shown: no stage has triggered")}${kv ("Watch", wl)}</dl>` + head;
    }
    const fills = (s.fills || []).map ((f) => [`Stage ${f.stage} (${Math.round (f.fraction * 100)}%)`, esc (f.date), num (f.price)]);
    const lines = [kv ("State", esc (s.state)), kv ("Position filled", `${s.filled_pct}% of the planned size`), kv ("Blended average entry (reference)", num (s.avg_entry)),
      kv ("Initial stop (below the reaction candle)", `${num (s.stop)} (candle low ${num (s.reaction_low)}, ${esc (s.reaction_date)})`),
      kv ("Risk to the stop", `${num (s.risk_per_share)} per share (${num (s.risk_pct, 1)}% of the average entry)`),
      kv ("Level for stages 2-3", `${esc (s.level_kind)} ${num (s.level_at_trigger)}${s.break_date ? `; broke ${esc (s.break_date)}` : ""}${s.retest_date ? `, retest ${esc (s.retest_date)}` : ""}`),
      s.stage >= 3 ? kv ("Volume expansion at stage 3", `${s.vol_expansion ? "yes" : "no"} <span class="ewMuted">(preferred, not required)</span>`) : "",
      s.stopped ? kv ("Stopped out", `${esc (s.stop_date)} at about ${num (s.stop_price)}`) : "",
      s.earlier_attempts ? kv ("Earlier attempts on this count", `${s.earlier_attempts} (each ended at its stop)`) : ""];
    return `<dl class="grid attrGrid ewGrid">${lines.join ("")}</dl>` + tbl (["Stage", "Trigger date", "Reference price (trigger close)"], fills) +
      '<div class="ewMuted w2bFoot">Rules: stage 1 (25%) the first close above the bullish reaction candle\'s high; stage 2 (50%) the swing high broken, retested and the retest held; stage 3 (25%) a later close above the post-break high (breaks above the level again), volume expansion preferred. Prices are the trigger-day closes; the next open is the realistic fill. No target or reward-to-risk is computed.</div>' + head;
  }

  function fibTable (r, w) {
    const z = r.zone, near = r.nearest_fib;
    const rows = (r.fibs || []).map ((f) => {
      const inz = f.used !== false && z && f.price >= z.lo * 0.995 && f.price <= z.hi * 1.005;
      const notes = [f.note || "", inz ? "inside the potential zone" : "", near != null && Math.abs (near - f.ratio) < 1e-6 ? "nearest to the correction low" : ""].filter (Boolean).join ("; ");
      return [`${+(f.ratio * 100).toFixed (1)}%`, num (f.price), notes || "—"];
    });
    const base = w === "2" ? `Retracement of Wave 1 (${num (r.w0.price)} to ${num (r.w1.price)})` : `Retracement of Wave 3 (start ${num ((r.points["2"] || {}).price)}, end ${num (r.corr_start)})`;
    return `<p class="ewMuted">${esc (base)}</p>` + (rows.length ? tbl (["Level", "Price", "Note"], rows) : '<div class="ewMuted">No Fib levels in the data.</div>');
  }

  function projTable (r, w) {
    if (r.triangle || (r.triangle_info && r.family === "triangle")) return '<div class="ewMuted">This is an ABCDE triangle count: Wave C projections (C = k x A) do not apply to it and are not shown. See the triangle reading.</div>';
    const p = r.projections || [];
    if (!p.length) {
      if (w === "4") return `<div class="ewMuted">${(r.legs || {}).C && r.family === "abc" ? `Wave C already formed at ${num (r.legs.C.price)} (${esc (r.legs.C.date)}); the A and B legs were not available for a projection.` : "No usable legs to project from in this count."}</div>`;
      return `<div class="ewMuted">${r.a && r.b ? "A and B are not usable for a projection in this count." : "This count has no A and B legs, so there is no Wave C projection."}</div>`;
    }
    if (w === "4") return tbl (["Projection", "Calculation", "Level", "Note"], p.map ((x) => [esc (x.label), esc (x.calc), `<b>${num (x.price)}</b>`,
      !x.usable ? "below the Wave 1 high: not used" : x.in_play ? "used in zones" : "not used yet (price has not left the start pivot by 3%)"]));
    return tbl (["Ratio", "Calculation (from B)", "Level", "Note"], p.map ((x) => [`C = ${x.k} x A`, esc (x.calc), `<b>${num (x.price)}</b>`, x.in_play ? "used in zones" : "not used yet (price has not moved 3% below B)"]));
  }

  function supportsBlock (r) {
    const lv = (r.levels || []).filter ((l) => l.kind === "swing" || l.kind === "cons");
    const out = [];
    if (lv.length) out.push (`<div><dt>Earlier supports and consolidations (engine)</dt><dd>${lv.map ((l) => `${esc (l.label)}${l.hi > l.lo ? ` (${num (l.lo)}-${num (l.hi)})` : ""}`).join ("<br>")}</dd></div>`);
    if ((r.supports || []).length) out.push (kv ("Supports named by the Elliott scan", esc (r.supports.join ("; "))));
    return out.length ? `<dl class="grid attrGrid ewGrid">${out.join ("")}</dl>` : '<div class="ewMuted">No supports listed.</div>';
  }

  function evidenceBlock (r, w) {
    const ev = (w === "2" ? r.evidence : r.engine_evidence) || {}, ex = w === "2" ? (r.evidence_ext || {}) : (r.evidence || {});
    const div = ev.rsi_div || ex.divergence, candle = ev.candle || ex.candle, rv = ev.rev_volume || ex.reversal_volume;
    const rsiLow = ev.rsi_at_low ?? ex.rsi_at_low;
    return `<dl class="grid attrGrid ewGrid">` +
      kv ("Bullish RSI divergence", div ? "yes" : "none seen") + kv ("RSI at the low · now", `${num (rsiLow, 1)} · ${num (ex.rsi_now, 1)}`) +
      kv ("Reversal candle", esc (candle || "none seen")) + kv ("Volume", `${rv ? "reversal volume seen near the low" : "no reversal-volume spike"}${ex.vol_ratio != null ? ` · latest volume ${num (ex.vol_ratio, 2)}x its average` : ""}`) +
      `</dl><div class="ewMuted w2bFoot">Supporting information only; none of it is required for a status.</div>`;
  }

  function contextBlock (r) {
    const c = r.context || {};
    return `<dl class="grid attrGrid ewGrid">` + kv ("Market regime", esc (c.market_regime)) + kv ("Sector", esc ([c.sector_name, c.sector_stage].filter (Boolean).join (" · "))) +
      kv ("Sector transition", esc (c.sector_transition)) + kv ("Sector breadth", esc (c.sector_breadth || r.sector_breadth)) + kv ("Sector alignment", esc (c.alignment)) +
      kv ("Relative strength", esc (c.rs_label)) + kv ("Stock vs Nifty, 3 months", c.stock_vs_nifty_3m != null ? pct (c.stock_vs_nifty_3m) : "") +
      kv ("Stock vs sector, 3 months", c.stock_vs_sector_3m != null ? pct (c.stock_vs_sector_3m) : "") +
      `</dl><div class="ewMuted w2bFoot">Context only. It is not used as a filter or to rank this list.</div>`;
  }

  function scoresBlock (r) {
    const s = r.scores || {};
    const pts = Object.entries (s.pts || {}).map (([k, v]) => kv (`pts_${esc (k)}`, num (v, 1))).join ("");
    return `<details class="w2bSec w2bScores"><summary>Elliott scores <span class="w2bUnval">unvalidated: the backtest showed they do not predict returns</span></summary>` +
      `<dl class="grid attrGrid ewGrid">${kv ("score", num (s.score, 1))}${kv ("confidence", esc (s.confidence))}${kv ("early_score", num (s.early_score, 1))}${kv ("confirmation_score", num (s.confirmation_score, 1))}${kv ("overall_score", num (s.overall_score, 1))}${pts}${kv ("overall_note", esc (s.overall_note))}</dl></details>`;
  }

  const altBlock = (r) => ((r.alt || []).length ? `<ul class="w2bList">${r.alt.map ((x) => `<li>${esc (x)}</li>`).join ("")}</ul>` : '<div class="ewMuted">No alternative count listed.</div>');

  function engineRows (r, levelName) {
    return [
      r.low_close_date ? ["Lowest close of the correction (what the status uses)", esc (r.low_close_date), num (r.low_close)] : null,
      r.confirm_level != null ? [`${levelName} (confirmation level)`, esc (r.confirm_date_level || "—"), num (r.confirm_level)] : null,
      r.reaction_date ? ["Bullish reaction candle: high / low", esc (r.reaction_date), `${num (r.reaction_high)} / ${num (r.reaction_low)}`] : null,
      r.trigger_date ? ["First close above the reaction candle's high", esc (r.trigger_date), "—"] : null,
      r.break_date ? [`First close above the ${levelName.toLowerCase ()}`, esc (r.break_date), "—"] : null,
      r.retest_date ? ["Pullback that retested the level", esc (r.retest_date), "—"] : null,
      r.confirm_date ? ["Fresh upward move after the retest (Bottom Confirmed)", esc (r.confirm_date), "—"] : null];
  }

  function pointsTable2 (r) {
    const p = (label, pt) => (pt ? [label, esc (pt.date), num (pt.price)] : null);
    const rows = [p ("Wave 1 start (0, invalidation)", r.w0), p ("Wave 1 end (1, start of the correction)", r.w1), p ("A", r.a), p ("B", r.b),
      r.low_date ? ["Correction low (intraday)", esc (r.low_date), num (r.low)] : null, ...engineRows (r, "Last corrective swing high")].filter (Boolean);
    return tbl (["Point", "Date", "Price"], rows) + `<div class="ewMuted w2bFoot">Retraced ${r.retrace_low != null ? (r.retrace_low * 100).toFixed (0) : "—"}% of Wave 1 at the low (now ${r.retrace_now != null ? (r.retrace_now * 100).toFixed (0) : "—"}%).</div>`;
  }

  function pointsTable4 (r) {
    const rows = [];
    for (const k of ["0", "1", "2", "3"]) if (r.points[k]) rows.push ([k === "0" ? "Wave 0 (start)" : `Wave ${k} end`, esc (r.points[k].date), num (r.points[k].price)]);
    for (const k of Object.keys (r.legs || {}).sort ()) rows.push ([k, esc (r.legs[k].date), num (r.legs[k].price)]);
    if (r.low_date) rows.push (["Correction low (intraday)", esc (r.low_date), num (r.low)]);
    for (const x of engineRows (r, r.level_kind && /boundary/.test (r.level_kind) ? "Upper triangle boundary" : "Last corrective swing high")) if (x) rows.push (x);
    return tbl (["Point", "Date", "Price"], rows) + `<div class="ewMuted w2bFoot">Retraced ${r.retrace_low != null ? (r.retrace_low * 100).toFixed (0) : "—"}% of Wave 3 at the low (now ${r.retrace_now != null ? (r.retrace_now * 100).toFixed (0) : "—"}%).</div>`;
  }

  function zonesBlock (r) {
    const zs = (r.zones || []).slice ().sort ((a, b) => b.hi - a.hi), act = r.zone;
    const list = zs.length ? zs : act ? [act] : [];
    if (!list.length) return '<div class="ewMuted">No zone in play.</div>';
    return `<dl class="grid attrGrid ewGrid">${list.map ((z) => {
      const isAct = act && Math.abs (z.lo - act.lo) < 1e-6 && Math.abs (z.hi - act.hi) < 1e-6;
      return `<div><dt>${isAct ? "Potential bottom zone" : "Other zone nearby"}</dt><dd>${num (z.lo)} – ${num (z.hi)}<div class="ewMuted w2bFoot">${z.n} levels agree: ${esc ((z.labels || []).join ("; "))}</div></dd></div>`;
    }).join ("")}</dl>`;
  }

  const info2 = (r, o) => `<div class="w2bDetail">` + sectionStatus (r, o, "2") +
    sec ("Status history (by date)", historyBlock (r)) +
    sec ("Staged entry (separate from bottom detection)", stagedBlock (r)) +
    sec ("Potential bottom zone and the levels that agree", zonesBlock (r)) +
    sec ("Fib levels", fibTable (r, "2")) + sec ("Wave C projections", projTable (r, "2")) + sec ("Supports", supportsBlock (r)) +
    sec ("Reversal evidence (RSI divergence, candle, volume)", evidenceBlock (r, "2")) +
    sec ("Market and sector strength", contextBlock (r)) + sec ("Swing points and dates", pointsTable2 (r)) +
    sec ("Alternative wave counts", altBlock (r)) + scoresBlock (r) +
    `<div class="ewMuted w2bFoot">The backtest verdict for these statuses is at the bottom of the tab (collapsed). A stock inside a zone is not a buy signal.</div></div>`;

  const info4 = (r, o) => {
    const ez = r.elliott_zone;
    return `<div class="w2bDetail">` + sectionStatus (r, o, "4") +
      sec ("Status history (by date)", historyBlock (r)) +
      sec ("Staged entry (separate from bottom detection)", stagedBlock (r)) +
      sec ("Wave 4 rules applied (overlap, guidelines)", wave4Rules (r)) +
      sec ("Potential bottom zone and the levels that agree", zonesBlock (r) + (ez ? `<div class="ewMuted w2bFoot">For comparison, the Elliott scan's own final-leg zone: ${num (ez.lo)} – ${num (ez.hi)}${ez.leg ? ` (leg ${esc (ez.leg)})` : ""}. It is not used by the bottom status.</div>` : "")) +
      triangleBlock (r) +
      sec ("Fib levels (retracements of Wave 3)", fibTable (r, "4")) + sec (r.family === "wxy" || r.family === "wxyxz" ? "Final-leg projections (Y / Z)" : "Wave C projections", projTable (r, "4")) + sec ("Supports", supportsBlock (r)) +
      sec ("Reversal evidence (RSI divergence, candle, volume)", evidenceBlock (r, "4")) +
      sec ("Market and sector strength", contextBlock (r)) + sec ("Swing points and dates", pointsTable4 (r)) +
      sec ("Alternative wave counts", altBlock (r)) + scoresBlock (r) +
      `<div class="ewMuted w2bFoot">Wave 4 counts are few, so the backtest cannot say how reliable these statuses are (see the collapsed backtest panel). A stock inside a zone is not a buy signal.</div></div>`;
  };

  // ---------- chart drawing ----------
  function base (raw) {
    const el = $w ("w2bChart");
    el.innerHTML = "";
    const dates = raw.map ((b) => b[0]);
    const chart = LightweightCharts.createChart (el, { ...theme (), width: el.clientWidth, height: el.clientHeight || 440 });
    cur.chart = chart;
    const candles = chart.addCandlestickSeries ({ upColor: "#22c55e", downColor: "#ef4444", borderVisible: false, wickUpColor: "rgba(34,197,94,0.75)", wickDownColor: "rgba(239,68,68,0.75)" });
    candles.setData (raw.map ((b) => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4] })));
    const vol = chart.addHistogramSeries ({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale ("vol").applyOptions ({ scaleMargins: { top: 0.84, bottom: 0 } });
    vol.setData (raw.map ((b) => ({ time: b[0], value: b[5] || 0, color: b[4] >= b[1] ? "rgba(34,197,94,0.25)" : "rgba(239,68,68,0.25)" })));
    const line = (pts, color, width, style) => {
      const s = chart.addLineSeries ({ color, lineWidth: width, lineStyle: style || 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, pointMarkersVisible: true });
      const out = [];
      for (const p of pts) { const t = dates[posOf (dates, p.date)]; if (out.length && out[out.length - 1].time === t) out[out.length - 1].value = p.price; else out.push ({ time: t, value: p.price }); }
      s.setData (out);
      return s;
    };
    const mk = [];
    const add = (p, text, color, shape, pos) => { if (p && p.date) mk.push ({ time: dates[posOf (dates, p.date)], position: pos, color, shape, text, size: 0.8 }); };
    return { el, dates, chart, candles, line, mk, add };
  }

  function finish (B, startDate, place, legend) {
    B.mk.sort ((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    B.candles.setMarkers (B.mk);
    const { chart, dates, el } = B;
    const from = Math.max (0, Math.min (posOf (dates, startDate) - 15, dates.length - 120));
    chart.timeScale ().setVisibleLogicalRange ({ from, to: dates.length + Math.max (8, Math.round ((dates.length - from) * 0.08)) });
    cur.place = place;
    chart.timeScale ().subscribeVisibleLogicalRangeChange (() => requestAnimationFrame (place));
    chart.subscribeCrosshairMove (place);
    cur.ro = new ResizeObserver (() => { chart.applyOptions ({ width: el.clientWidth, height: el.clientHeight }); requestAnimationFrame (place); });
    cur.ro.observe (el);
    $w ("w2bLegend").innerHTML = legend;
    setTimeout (place, 60);
  }

  const bandPlacer = (B, zonesFn, labelFn) => () => {
    if (!cur || cur.chart !== B.chart) return;
    const bands = $w ("w2bBands");
    const w = B.chart.timeScale ().width ();
    bands.innerHTML = "";
    for (const z of zonesFn ()) {
      const y1 = B.candles.priceToCoordinate (z.hi), y2 = B.candles.priceToCoordinate (z.lo);
      if (y1 == null || y2 == null) continue;
      const d = document.createElement ("div");
      d.className = "w2bBand" + (z.act ? " act" : "");
      Object.assign (d.style, { top: `${Math.min (y1, y2)}px`, height: `${Math.max (2, Math.abs (y2 - y1))}px`, width: `${w}px` });
      d.innerHTML = `<span>${labelFn (z)}</span>`;
      d.title = (z.labels || []).join ("; ");
      bands.appendChild (d);
    }
  };

  // staged-entry markers and the initial stop (only when a stage has triggered)
  function stagedOverlay (r, B) {
    const s = r.staged;
    if (!s || !s.stage) return;
    for (const f of s.fills || []) B.add ({ date: f.date }, `S${f.stage}`, "#f472b6", "arrowUp", "belowBar");
    if (s.stopped) B.add ({ date: s.stop_date }, "stop", "#ef4444", "arrowDown", "aboveBar");
    else B.candles.createPriceLine ({ price: s.stop, color: "#f472b6", lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "initial stop" });
  }
  const STAGED_LG = '<span class="w2bLg" style="--c:#f472b6">staged entry S1-S3 / initial stop (separate layer)</span>';

  function draw2 (r, raw) {
    const B = base (raw), { candles, line, add } = B;
    line ([r.w0, r.w1], "#60a5fa", 2);
    const path = [r.w1, r.a, r.b, { date: r.low_date, price: r.low }].filter (Boolean).sort ((x, y) => (x.date < y.date ? -1 : 1));
    if (path.length > 1) line (path, "rgba(248,113,113,0.8)", 1, 2);
    for (const f of r.fibs || []) candles.createPriceLine ({ price: f.price, color: FIB_COLORS[String (+f.ratio)] || "#94a3b8", lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: `${+(f.ratio * 100).toFixed (1)}%` });
    candles.createPriceLine ({ price: r.invalidation, color: "#ef4444", lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: "invalidation" });
    if (r.confirm_level != null) candles.createPriceLine ({ price: r.confirm_level, color: "#e2e8f0", lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: "confirmation level" });
    if (r.reaction_high != null) candles.createPriceLine ({ price: r.reaction_high, color: "#38bdf8", lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: "reaction high" });
    add (r.w0, "0", "#60a5fa", "arrowUp", "belowBar"); add (r.w1, "1", "#60a5fa", "arrowDown", "aboveBar");
    add (r.a, "A", "#f87171", "arrowUp", "belowBar"); add (r.b, "B", "#f87171", "arrowDown", "aboveBar");
    add ({ date: r.low_date }, "low", "#facc15", "arrowUp", "belowBar");
    if (r.reaction_date) add ({ date: r.reaction_date }, "reaction", "#38bdf8", "circle", "belowBar");
    if (r.trigger_date) add ({ date: r.trigger_date }, "crossed", "#22c55e", "circle", "belowBar");
    if (r.break_date) add ({ date: r.break_date }, "broke", "#a3e635", "circle", "belowBar");
    if (r.retest_date) add ({ date: r.retest_date }, "retest", "#fbbf24", "circle", "belowBar");
    stagedOverlay (r, B);
    const act = r.zone;
    const isAct = (z) => act && Math.abs (z.lo - act.lo) < 1e-6 && Math.abs (z.hi - act.hi) < 1e-6;
    const place = bandPlacer (B, () => (r.zones || []).filter ((z) => $w ("w2bAllZones").checked || isAct (z)).map ((z) => ({ ...z, act: isAct (z) })),
      (z) => `${z.act ? (keyOf (r) === "approaching" ? "zone approached" : "zone with the low") : "zone"} ${num (z.lo)}–${num (z.hi)} · ${z.n} levels`);
    finish (B, r.w0.date, place,
      '<span class="w2bLg" style="--c:#60a5fa">Wave 1 (0→1)</span><span class="w2bLg" style="--c:#f87171">correction path</span>' +
      '<span class="w2bLg" style="--c:#f59e0b">Fib 38.2</span><span class="w2bLg" style="--c:#a855f7">50</span><span class="w2bLg" style="--c:#3b82f6">61.8</span><span class="w2bLg" style="--c:#22c55e">78.6</span>' +
      '<span class="w2bLg" style="--c:#fbbf24">shaded = potential bottom zone</span><span class="w2bLg" style="--c:#ef4444">invalidation</span><span class="w2bLg" style="--c:#e2e8f0">confirmation level</span>' + STAGED_LG);
  }

  function draw4 (r, raw) {
    const B = base (raw), { candles, line, add } = B;
    const P = r.points, L = r.legs || {};
    const imp = ["0", "1", "2", "3"].map ((k) => P[k]).filter (Boolean);
    if (imp.length > 1) line (imp, "#60a5fa", 2);
    const corr = [P["3"], ...Object.keys (L).sort ().map ((k) => L[k])].filter (Boolean).sort ((x, y) => (x.date < y.date ? -1 : 1));
    if (corr.length > 1 && r.family !== "triangle") line (corr, "rgba(248,113,113,0.8)", 1, 2);
    if (r.family === "triangle") {                  // path through A-E plus both boundaries extended to the last bar
      if (corr.length > 1) line (corr, "rgba(248,113,113,0.8)", 1, 2);
      const lastD = B.dates[B.dates.length - 1], lastI = B.dates.length - 1;
      for (const seg of r.triangle_lines || []) {
        const [p1, p2] = seg, i1 = posOf (B.dates, p1.date), i2 = posOf (B.dates, p2.date);
        if (i2 === i1) continue;
        const slope = (p2.price - p1.price) / (i2 - i1);
        line ([p1, p2, { date: lastD, price: p2.price + slope * (lastI - i2) }], "rgba(251,191,36,0.9)", 1, 0);
      }
    }
    for (const f of r.fibs || []) if (f.used !== false) candles.createPriceLine ({ price: f.price, color: FIB_COLORS[String (+f.ratio)] || "#94a3b8", lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: `${+(f.ratio * 100).toFixed (1)}%` });
    if (r.invalidation != null) candles.createPriceLine ({ price: r.invalidation, color: "#ef4444", lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: "invalidation (Wave 1 high)" });
    if (r.confirm_level != null && r.family !== "triangle") candles.createPriceLine ({ price: r.confirm_level, color: "#e2e8f0", lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: "confirmation level" });
    if (r.reaction_high != null) candles.createPriceLine ({ price: r.reaction_high, color: "#38bdf8", lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: "reaction high" });
    for (const k of ["0", "1", "2", "3"]) add (P[k], k, "#60a5fa", k === "0" || k === "2" ? "arrowUp" : "arrowDown", k === "0" || k === "2" ? "belowBar" : "aboveBar");
    for (const k of Object.keys (L)) add (L[k], k, "#f87171", ["A", "C", "E", "W", "Y", "Z"].includes (k) ? "arrowUp" : "arrowDown", ["A", "C", "E", "W", "Y", "Z"].includes (k) ? "belowBar" : "aboveBar");
    if (r.reaction_date) add ({ date: r.reaction_date }, "reaction", "#38bdf8", "circle", "belowBar");
    if (r.trigger_date) add ({ date: r.trigger_date }, "crossed", "#22c55e", "circle", "belowBar");
    if (r.break_date) add ({ date: r.break_date }, "broke", "#a3e635", "circle", "belowBar");
    if (r.retest_date) add ({ date: r.retest_date }, "retest", "#fbbf24", "circle", "belowBar");
    stagedOverlay (r, B);
    const act = r.zone;
    const isAct = (z) => act && Math.abs (z.lo - act.lo) < 1e-6 && Math.abs (z.hi - act.hi) < 1e-6;
    const place = bandPlacer (B, () => (r.zones || []).filter ((z) => $w ("w2bAllZones").checked || isAct (z)).map ((z) => ({ ...z, act: isAct (z) })),
      (z) => `${z.act ? (keyOf (r) === "approaching" ? "zone approached" : "zone with the low") : "zone"} ${num (z.lo)}–${num (z.hi)} · ${z.n} levels`);
    finish (B, (P["0"] || P["1"]).date, place,
      '<span class="w2bLg" style="--c:#60a5fa">Waves 0-1-2-3</span><span class="w2bLg" style="--c:#f87171">correction legs</span>' +
      '<span class="w2bLg" style="--c:#94a3b8">Fib 23.6</span><span class="w2bLg" style="--c:#f59e0b">38.2</span><span class="w2bLg" style="--c:#a855f7">50</span><span class="w2bLg" style="--c:#3b82f6">61.8</span><span class="w2bLg" style="--c:#22c55e">78.6</span>' +
      '<span class="w2bLg" style="--c:#fbbf24">shaded = potential bottom zone</span>' + (r.family === "triangle" ? '<span class="w2bLg" style="--c:#fbbf24">triangle boundaries</span>' : "") +
      '<span class="w2bLg" style="--c:#ef4444">invalidation</span><span class="w2bLg" style="--c:#e2e8f0">confirmation level</span>' + STAGED_LG);
  }

  function closePanel () {
    if ($w ("w2bPanel").classList.contains ("hidden")) return;
    destroy ();
    $w ("w2bPanel").classList.add ("hidden");
    if (data) render ();
  }

  function setWave (w) {
    if (w === wave) return;
    closePanel ();
    wave = w;
    filter = "all";
    $w ("w2bSubTabs").querySelectorAll ("[data-w]").forEach ((x) => x.classList.toggle ("active", x.dataset.w === w));
    if (data) { renderChips (); render (); }
  }

  document.addEventListener ("DOMContentLoaded", () => {
    const tabs = $w ("viewTabs"), view = $w ("w2bView");
    if (!tabs || !view) return;
    tabs.addEventListener ("click", (ev) => {
      const b = ev.target.closest ("[data-view]");
      if (!b) return;
      const on = b.dataset.view === "bottoms";
      view.classList.toggle ("hidden", !on);
      if (on) {
        ["signalsView", "sectorsView", "historyView", "backtestView", "elliottView"].forEach ((v) => $w (v) && $w (v).classList.add ("hidden"));
        tabs.querySelectorAll ("[data-view]").forEach ((x) => x.classList.toggle ("active", x === b));
        load ();
        if (cur && cur.chart) requestAnimationFrame (() => { cur.chart.applyOptions ({ width: $w ("w2bChart").clientWidth }); cur.place && cur.place (); });
      }
    });
    $w ("w2bSubTabs").addEventListener ("click", (ev) => { const b = ev.target.closest ("[data-w]"); if (b) setWave (b.dataset.w); });
    $w ("w2bChips").addEventListener ("click", (ev) => { const b = ev.target.closest ("[data-f]"); if (b) { filter = b.dataset.f; renderChips (); render (); } });
    $w ("w2bQ").addEventListener ("input", (ev) => { q = ev.target.value.trim ().toLowerCase (); render (); });
    $w ("w2bNoZone").addEventListener ("change", (ev) => { showNoZone = ev.target.checked; renderChips (); render (); });
    $w ("w2bExport2").addEventListener ("click", () => exportCsv ("2"));
    $w ("w2bExport4").addEventListener ("click", () => exportCsv ("4"));
    $w ("w2bExportStaged").addEventListener ("click", exportStaged);
    $w ("w2bShowStopped").addEventListener ("change", (ev) => { showStopped = ev.target.checked; renderStaged (); });
    $w ("w2bStagedList").addEventListener ("click", (ev) => {
      const tr = ev.target.closest ("tr[data-st]");
      if (!tr || !data) return;
      const row = (tr.dataset.sw === "4" ? data.rows4 : data.rows).find ((x) => x.symbol === tr.dataset.st);
      if (!row) return;                              // no longer in the Elliott list: nothing to open
      if (tr.dataset.sw !== wave) setWave (tr.dataset.sw);
      open (tr.dataset.st);
    });
    $w ("w2bList").addEventListener ("click", (ev) => { const tr = ev.target.closest ("tr[data-s]"); if (tr) open (tr.dataset.s); });
    $w ("w2bAllZones").addEventListener ("change", () => cur && cur.place && cur.place ());
    $w ("w2bClose").addEventListener ("click", closePanel);
    document.addEventListener ("keydown", (ev) => { if (ev.key === "Escape" && !view.classList.contains ("hidden")) closePanel (); });
    if (location.hash === "#bottoms") tabs.querySelector ('[data-view="bottoms"]').click ();
  });
  window.__w2b = { get cur () { return cur; }, shown: (w) => shown (w || wave).map ((o) => ({ symbol: o.symbol, status: o.status, zone: o.zone })), staged: () => stagedRows () };
})();
