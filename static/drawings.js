/* User drawing tools: SVG overlay anchored in (time, price). Relies on app.js globals:
   chart, priceSeries, lastBars, activeId, cachedSignals, xForTime. */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const TWO = { trend: 1, ray: 1, rect: 1, fib: 1, measure: 1 };
  const TOOLS = [
    ["cursor", "Cursor (Esc)", '<path d="M4 2l9 6-4 1 2 5-2 1-2-5-3 3z" fill="currentColor"/>'],
    ["trend", "Trend line", '<path d="M3 13L13 3" stroke="currentColor" stroke-width="1.5"/><circle cx="3" cy="13" r="1.6" fill="currentColor"/><circle cx="13" cy="3" r="1.6" fill="currentColor"/>'],
    ["ray", "Extended ray", '<path d="M3 13L15 1" stroke="currentColor" stroke-width="1.5" stroke-dasharray="0"/><circle cx="3" cy="13" r="1.6" fill="currentColor"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/>'],
    ["hline", "Horizontal line", '<path d="M1 8h14" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/>'],
    ["rect", "Zone / rectangle", '<rect x="2.5" y="4.5" width="11" height="7" rx="1" fill="currentColor" fill-opacity=".2" stroke="currentColor" stroke-width="1.3"/>'],
    ["fib", "Fib retracement", '<path d="M2 3h12M2 6.5h12M2 9.5h12M2 13h12" stroke="currentColor" stroke-width="1.2"/><path d="M3 13L13 3" stroke="currentColor" stroke-width="1" stroke-dasharray="2 1.5"/>'],
    ["text", "Text note", '<path d="M3 3h10M8 3v10M6 13h4" stroke="currentColor" stroke-width="1.6" fill="none"/>'],
    ["measure", "Measure", '<path d="M2 12l8-8 3 3-8 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 9l1 1M7 7l1 1M9 5l1 1" stroke="currentColor"/>'],
    ["eraser", "Eraser (click a drawing)", '<path d="M9 2l5 5-6 6H4l-2-2z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 7l5 5" stroke="currentColor" stroke-width="1.3"/>'],
  ];

  let tool = "cursor";
  let color = "#5b8cff";
  let shapes = [];
  let key = "";
  let visible = true;
  let selId = null;
  let pending = null; // shape being created
  let drag = null; // {id, part, start, orig}
  let svg = null, bar = null, attached = false, rafId = 0;

  const store = (k) => "sd.drawings.v1." + k;
  function symKey () {
    const r = (typeof cachedSignals !== "undefined" && cachedSignals.find ((x) => x.id === activeId)) || {};
    return r.symbol || r.display_symbol || (document.getElementById ("pSymbol") || {}).textContent || "";
  }
  function load () {
    key = symKey ();
    try { shapes = JSON.parse (localStorage.getItem (store (key)) || "[]") || []; } catch (_) { shapes = []; }
    if (!Array.isArray (shapes)) shapes = [];
    selId = null; pending = null;
  }
  function save () { try { localStorage.setItem (store (key), JSON.stringify (shapes)); } catch (_) {} }
  try { visible = localStorage.getItem ("sd.drawings.visible") !== "0"; } catch (_) {}

  // ---- coordinate mapping ----
  function step () {
    const n = lastBars.length;
    return n > 1 ? (lastBars[n - 1].time - lastBars[n - 2].time) || 1 : 86400;
  }
  function toPx (a) {
    if (!a || !priceSeries) return null;
    const x = a.t != null ? xForTime (a.t) : 0;
    const y = priceSeries.priceToCoordinate (a.p);
    return x == null || y == null ? null : { x, y };
  }
  function fromPx (x, y) {
    const ts = chart.timeScale ();
    const n = lastBars.length;
    let lg = ts.coordinateToLogical (x);
    if (lg == null || !n) return null;
    lg = Math.round (lg);
    let t;
    if (lg < 0) t = lastBars[0].time + lg * step ();
    else if (lg > n - 1) t = lastBars[n - 1].time + (lg - n + 1) * step ();
    else t = lastBars[lg].time;
    const p = priceSeries.coordinateToPrice (y);
    return p == null ? null : { t, p: +p.toFixed (6) };
  }
  function plotW () {
    const cw = document.getElementById ("chart").clientWidth;
    let pw = 0;
    try { pw = chart.priceScale ("right").width (); } catch (_) {}
    return Math.max (0, cw - (pw || 76));
  }
  function fmt (p) { const a = Math.abs (p); return p.toFixed (a >= 1000 ? 1 : a >= 1 ? 2 : 4); }

  // ---- DOM ----
  function el (tag, attrs, parent) {
    const e = document.createElementNS (NS, tag);
    for (const k in attrs) e.setAttribute (k, attrs[k]);
    if (parent) parent.appendChild (e);
    return e;
  }
  function buildToolbar (stack) {
    bar = document.createElement ("div");
    bar.className = "drawBar";
    bar.setAttribute ("role", "toolbar");
    bar.setAttribute ("aria-label", "Drawing tools");
    let collapsed = true;
    try { collapsed = localStorage.getItem ("sd.drawbar.open") !== "1"; } catch (_) {}
    bar.classList.toggle ("collapsed", collapsed);
    let h = '<button type="button" class="drawBtn drawToggle" data-act="toggle" title="Drawing tools" aria-label="Toggle drawing tools" aria-expanded="' + !collapsed + '"><svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 13l1-3 7-7 2 2-7 7-3 1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg></button>';
    h += TOOLS.map (([id, t, ic]) =>
      `<button type="button" class="drawBtn" data-tool="${id}" title="${t}" aria-label="${t}"><svg viewBox="0 0 16 16" width="15" height="15">${ic}</svg></button>`
    ).join ("");
    h += '<span class="drawSep"></span>';
    h += '<label class="drawBtn drawColor" title="Color"><input type="color" id="drawColor" value="' + color + '" aria-label="Drawing color"><i></i></label>';
    h += '<button type="button" class="drawBtn" data-act="vis" title="Hide / show my drawings" aria-label="Toggle drawings"><svg viewBox="0 0 16 16" width="15" height="15"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg></button>';
    h += '<button type="button" class="drawBtn danger" data-act="clear" title="Clear all drawings" aria-label="Clear all drawings"><svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 4h10M6 4V2.5h4V4M4.5 4l.7 9.5h5.6l.7-9.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg></button>';
    bar.innerHTML = h;
    stack.appendChild (bar);
    bar.addEventListener ("click", (ev) => {
      const b = ev.target.closest ("button");
      if (!b) return;
      if (b.dataset.act === "toggle") {
        const c = bar.classList.toggle ("collapsed");
        b.setAttribute ("aria-expanded", String (!c));
        try { localStorage.setItem ("sd.drawbar.open", c ? "0" : "1"); } catch (_) {}
        return;
      }
      if (b.dataset.tool) setTool (b.dataset.tool);
      else if (b.dataset.act === "clear") {
        if (selId) { del (selId); return; }
        if (shapes.length && confirm ("Delete all your drawings on " + key + "?")) { shapes = []; selId = null; save (); render (); }
      } else if (b.dataset.act === "vis") {
        visible = !visible;
        try { localStorage.setItem ("sd.drawings.visible", visible ? "1" : "0"); } catch (_) {}
        render ();
      }
    });
    const ci = bar.querySelector ("#drawColor");
    ci.addEventListener ("input", () => {
      color = ci.value;
      bar.style.setProperty ("--draw-c", color);
      const s = shapes.find ((x) => x.id === selId);
      if (s) { s.color = color; save (); render (); }
    });
    bar.style.setProperty ("--draw-c", color);
  }
  function setTool (t) {
    tool = t; pending = null;
    if (t !== "cursor") selId = null;
    render ();
  }

  function attach () {
    if (attached || typeof chart === "undefined" || !chart) return;
    attached = true;
    const stack = document.getElementById ("chartStack");
    svg = el ("svg", { class: "drawLayer", "aria-hidden": "true" });
    stack.appendChild (svg);
    buildToolbar (stack);
    chart.timeScale ().subscribeVisibleLogicalRangeChange (() => {
      render ();
      cancelAnimationFrame (rafId); // price autoscale settles a frame later
      rafId = requestAnimationFrame (() => requestAnimationFrame (render));
      clearTimeout (render._t1); clearTimeout (render._t2);
      render._t1 = setTimeout (render, 80); render._t2 = setTimeout (render, 250);
    });
    chart.timeScale ().subscribeSizeChange && chart.timeScale ().subscribeSizeChange (() => render ());
    window.addEventListener ("resize", () => render ());
    const cel = document.getElementById ("chart");
    // Price-axis drags / wheel don't emit range events reliably: redraw on input.
    cel.addEventListener ("pointermove", (e) => { if (e.buttons) render (); });
    cel.addEventListener ("wheel", () => requestAnimationFrame (render), { passive: true });
    cel.addEventListener ("pointerdown", () => { if (selId && tool === "cursor") { selId = null; render (); } });
    svg.addEventListener ("pointerdown", onDown);
    svg.addEventListener ("pointermove", onMove);
    window.addEventListener ("pointerup", onUp);
    svg.addEventListener ("dblclick", (e) => {
      const s = shapes.find ((x) => x.id === hitId (e));
      if (s && s.type === "text") { const v = prompt ("Edit note", s.text); if (v != null) { s.text = v; save (); render (); } }
    });
    document.addEventListener ("keydown", (e) => {
      const t = e.target;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test (t.tagName))) return;
      if (e.key === "Escape") { if (pending || tool !== "cursor") setTool ("cursor"); else if (selId) { selId = null; render (); } }
      else if ((e.key === "Delete" || e.key === "Backspace") && selId) { del (selId); e.preventDefault (); e.stopPropagation (); }
    });
  }
  function blurField () {
    const a = document.activeElement;
    if (a && a !== document.body && a.blur) a.blur ();
  }
  function del (id) { shapes = shapes.filter ((s) => s.id !== id); if (selId === id) selId = null; save (); render (); }

  function local (e) {
    const r = svg.getBoundingClientRect ();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function hitId (e) { const g = e.target.closest && e.target.closest ("[data-id]"); return g ? g.dataset.id : null; }

  function onDown (e) {
    if (e.button !== 0) return;
    const dx = e.target.closest && e.target.closest ("[data-del]");
    if (dx) { del (dx.dataset.del); e.preventDefault (); e.stopPropagation (); return; }
    const { x, y } = local (e);
    const id = hitId (e);
    if (tool === "eraser") { if (id) del (id); e.preventDefault (); return; }
    if (tool === "cursor") {
      if (!id) return;
      selId = id;
      blurField ();
      const s = shapes.find ((v) => v.id === id);
      const part = e.target.dataset.part || "body";
      drag = { id, part, start: fromPx (x, y), orig: JSON.parse (JSON.stringify (s)) };
      svg.setPointerCapture && svg.setPointerCapture (e.pointerId);
      e.preventDefault (); e.stopPropagation ();
      render ();
      return;
    }
    const a = fromPx (x, y);
    if (!a) return;
    e.preventDefault ();
    if (pending) { pending.b = a; finish (); return; }
    const s = { id: Math.random ().toString (36).slice (2, 9), type: tool, a, color };
    if (tool === "hline") { shapes.push (s); selId = s.id; save (); setTool ("cursor"); return; }
    if (tool === "text") {
      const v = prompt ("Note text");
      if (v) { s.text = v; shapes.push (s); selId = s.id; save (); }
      setTool ("cursor");
      return;
    }
    if (TWO[tool]) { s.b = { ...a }; pending = s; render (); }
  }
  function finish () {
    const s = pending; pending = null;
    if (s.a.t === s.b.t && s.a.p === s.b.p) { render (); return; }
    if (s.type !== "measure") { shapes.push (s); selId = s.id; save (); }
    else { shapes.push (s); selId = s.id; save (); }
    setTool ("cursor");
  }
  function onMove (e) {
    const { x, y } = local (e);
    if (pending) { const b = fromPx (x, y); if (b) { pending.b = b; render (); } return; }
    if (!drag) return;
    const cur = fromPx (x, y);
    if (!cur || !drag.start) return;
    const s = shapes.find ((v) => v.id === drag.id);
    if (!s) return;
    const o = drag.orig;
    if (drag.part === "a") s.a = s.type === "hline" ? { ...o.a, p: cur.p } : cur;
    else if (drag.part === "b") s.b = cur;
    else {
      const dt = cur.t - drag.start.t, dp = cur.p - drag.start.p;
      s.a = { t: o.a.t + dt, p: o.a.p + dp };
      if (o.b) s.b = { t: o.b.t + dt, p: o.b.p + dp };
    }
    render ();
  }
  function onUp () { if (drag) { drag = null; save (); render (); } }

  // ---- render ----
  function render () {
    if (!svg || !chart || !priceSeries) return;
    const k = symKey ();
    if (k !== key) load ();
    const cel = document.getElementById ("chart");
    const W = plotW (), H = cel.clientHeight - 26; // minus time axis
    Object.assign (svg.style, { left: cel.offsetLeft + "px", top: cel.offsetTop + "px", width: W + "px", height: Math.max (0, H) + "px" });
    svg.setAttribute ("viewBox", `0 0 ${W} ${Math.max (1, H)}`);
    svg.classList.toggle ("drawing", tool !== "cursor");
    svg.classList.toggle ("erasing", tool === "eraser");
    svg.textContent = "";
    if (bar) {
      bar.querySelectorAll ("[data-tool]").forEach ((b) => b.classList.toggle ("active", b.dataset.tool === tool));
      const vb = bar.querySelector ('[data-act="vis"]');
      vb.classList.toggle ("off", !visible);
      const cb = bar.querySelector ('[data-act="clear"]');
      cb.disabled = !shapes.length;
      cb.title = selId ? "Delete selected drawing (Del)" : "Clear all drawings";
      cb.classList.toggle ("hasSel", !!selId);
    }
    if (tool !== "cursor") el ("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent", class: "drawCatch" }, svg);
    const list = visible ? shapes.slice () : [];
    if (pending) list.push (pending);
    for (const s of list) drawShape (s, W, H);
  }

  function drawShape (s, W, H) {
    const g = el ("g", { "data-id": s.id, class: "dShape" + (s.id === selId ? " sel" : "") }, svg);
    const c = s.color || color;
    const A = toPx (s.a); const B = s.b ? toPx (s.b) : null;
    if (!A || (s.b && !B)) return;
    const line = (x1, y1, x2, y2, extra) => {
      el ("line", { x1, y1, x2, y2, class: "hit" }, g);
      return el ("line", Object.assign ({ x1, y1, x2, y2, stroke: c, "stroke-width": 1.6 }, extra || {}), g);
    };
    const label = (x, y, txt, anchor, fill) => {
      const t = el ("text", { x, y, fill: fill || c, "text-anchor": anchor || "start", class: "dLabel" }, g);
      t.textContent = txt;
      return t;
    };
    switch (s.type) {
      case "trend": line (A.x, A.y, B.x, B.y); break;
      case "ray": {
        const dx = B.x - A.x, dy = B.y - A.y;
        let ex = B.x, ey = B.y;
        if (Math.abs (dx) > 0.01) { ex = dx > 0 ? W : 0; ey = A.y + dy * (ex - A.x) / dx; }
        else { ey = dy > 0 ? H : 0; }
        line (A.x, A.y, ex, ey);
        break;
      }
      case "hline": {
        line (0, A.y, W, A.y);
        const t = label (W - 4, A.y - 4, fmt (s.a.p), "end");
        t.setAttribute ("class", "dLabel strong");
        break;
      }
      case "rect": {
        const x = Math.min (A.x, B.x), y = Math.min (A.y, B.y);
        el ("rect", { x, y, width: Math.abs (B.x - A.x), height: Math.abs (B.y - A.y), fill: c, "fill-opacity": 0.12, stroke: c, "stroke-width": 1.2, class: "body" }, g);
        break;
      }
      case "fib": {
        const x1 = Math.min (A.x, B.x), x2 = Math.max (A.x, B.x, x1 + 40);
        line (A.x, A.y, B.x, B.y, { "stroke-dasharray": "4 3", "stroke-opacity": 0.6, "stroke-width": 1 });
        FIB.forEach ((lv, i) => {
          const p = s.b.p + (s.a.p - s.b.p) * lv;
          const y = priceSeries.priceToCoordinate (p);
          if (y == null) return;
          if (i < FIB.length - 1) {
            const y2 = priceSeries.priceToCoordinate (s.b.p + (s.a.p - s.b.p) * FIB[i + 1]);
            if (y2 != null) el ("rect", { x: x1, y: Math.min (y, y2), width: x2 - x1, height: Math.abs (y2 - y), fill: c, "fill-opacity": i % 2 ? 0.05 : 0.09, class: "body" }, g);
          }
          el ("line", { x1, y1: y, x2, y2: y, stroke: c, "stroke-width": 1, "stroke-opacity": lv === 0.5 || lv === 0.618 ? 1 : 0.7 }, g);
          label (x1 + 4, y - 3, `${lv} (${fmt (p)})`);
        });
        break;
      }
      case "text": {
        const t = label (A.x, A.y, s.text || "", "start");
        t.setAttribute ("class", "dLabel note");
        const bb = t.getBBox ();
        const r = el ("rect", { x: bb.x - 6, y: bb.y - 3, width: bb.width + 12, height: bb.height + 6, rx: 5, fill: "rgba(16,20,28,.88)", stroke: c, "stroke-width": 1, class: "body" }, g);
        g.insertBefore (r, t);
        break;
      }
      case "measure": {
        const up = s.b.p >= s.a.p;
        const mc = up ? "#22c55e" : "#ef4444";
        const x = Math.min (A.x, B.x), y = Math.min (A.y, B.y);
        el ("rect", { x, y, width: Math.abs (B.x - A.x), height: Math.abs (B.y - A.y), fill: mc, "fill-opacity": 0.12, stroke: mc, "stroke-opacity": 0.5, class: "body" }, g);
        el ("line", { x1: A.x, y1: A.y, x2: B.x, y2: B.y, stroke: mc, "stroke-width": 1.3, "stroke-dasharray": "3 3" }, g);
        const ts = chart.timeScale ();
        const bars = Math.round ((ts.coordinateToLogical (B.x) || 0) - (ts.coordinateToLogical (A.x) || 0));
        const d = s.b.p - s.a.p;
        const pct = s.a.p ? (d / s.a.p) * 100 : 0;
        const txt = `${d >= 0 ? "+" : ""}${fmt (d)}  (${pct >= 0 ? "+" : ""}${pct.toFixed (2)}%)  ·  ${bars} bars`;
        const ly = up ? y - 8 : y + Math.abs (B.y - A.y) + 16;
        const t = label ((A.x + B.x) / 2, ly, txt, "middle", "#fff");
        t.setAttribute ("class", "dLabel strong");
        const bb = t.getBBox ();
        g.insertBefore (el ("rect", { x: bb.x - 6, y: bb.y - 3, width: bb.width + 12, height: bb.height + 6, rx: 5, fill: mc, "fill-opacity": 0.9 }), t);
        break;
      }
    }
    if (s.id === selId && s !== pending) {
      const hs = s.type === "hline" ? [["a", Math.min (W - 40, 40), A.y]] : [["a", A.x, A.y]].concat (B ? [["b", B.x, B.y]] : []);
      for (const [part, x, y] of hs) el ("circle", { cx: x, cy: y, r: 5, class: "handle", stroke: c, "data-part": part }, g);
      if (!drag) {
        const bx = Math.max (10, Math.min (W - 10, Math.max (...hs.map ((h) => h[1])) + 14));
        const by = Math.max (10, Math.min (H - 10, Math.min (...hs.map ((h) => h[2])) - 14));
        const xb = el ("g", { class: "dDel", "data-del": s.id, transform: `translate(${bx},${by})` }, svg);
        el ("title", {}, xb).textContent = "Delete drawing";
        el ("circle", { r: 8 }, xb);
        el ("path", { d: "M-3,-3L3,3M3,-3L-3,3" }, xb);
      }
    }
  }

  window.drawingsRefresh = function () { attach (); render (); };
}) ();
