/* Public board viewer (P5c §7.7) — read-only schematic rendered from the
   published design JSONB via the shared schematic core (same geometry the
   editor will draw): symbols with real pins, wires leaving each pin sideways
   and bending with rounded corners, junction dots, layer toggles, BOM, and
   the "Open a copy in the studio" fork handoff (signed-out → /login → auto
   fork retry). Card-expand morph is coordinated with site.js via
   window.__zsExpand. Idempotent per container for Barba re-visits. */
import { SYMBOLS, symbolFor, pinLayout, pinWorld, routeNet, wirePath, PART_W, PART_H } from '../viewer/schematic.mjs';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
    : '';
};

const PREFIX = [
  [/resistor/i, 'R'], [/capacitor/i, 'C'], [/diode|led/i, 'D'],
  [/supply|regulator|battery/i, 'V'], [/gnd/i, 'GND'],
];
function refdesMap(comps) {
  const sorted = [...comps].sort((a, b) => (a.y - b.y) || (a.x - b.x) || String(a.id).localeCompare(String(b.id)));
  const counters = new Map(); const out = new Map();
  for (const c of sorted) {
    const hay = `${c.type} ${c.name}`;
    let p = 'U';
    for (const [re, pre] of PREFIX) if (re.test(hay)) { p = pre; break; }
    const n = (counters.get(p) || 0) + 1;
    counters.set(p, n);
    out.set(c.id, p === 'GND' ? 'GND' : `${p}${n}`);
  }
  return out;
}

const SYM_LABELS = {
  cpu: 'MCU / dev board', thermo: 'Temperature sensor', gauge: 'Sensor module',
  display: 'Display', led: 'LED', resistor: 'Resistor', capacitor: 'Capacitor',
  button: 'Button', speaker: 'Buzzer / speaker', dial: 'Trimmer', power: 'Power',
  ground: 'Ground', generic: 'Module',
};

export function init(container) {
  if (container.dataset.pvMounted) return;
  container.dataset.pvMounted = '1';

  const $ = (sel) => container.querySelector(sel);
  const svgEl = $('#pv-svg');
  const previewEl = $('#pv-preview');
  const loadingEl = $('#pv-loading');
  const errorEl = $('#pv-error');
  const zoomEl = $('#pv-zoom');
  const pctEl = $('#pv-pct');
  const forkBtn = $('#pv-fork');
  const forkNote = $('#pv-fork-note');
  const statusEl = $('#pv-status');

  const boardId = (location.pathname.match(/\/projects\/([0-9a-fA-F-]{36})/) || [])[1]
    || (window.__ZS_BOARD && window.__ZS_BOARD.id);

  const state = {
    board: null, view: { cx: 0, cy: 0, k: 1 }, bounds: { x: 0, y: 0, w: 400, h: 260 },
    refdes: new Map(), pinNames: new Map(), layers: { symbols: true, copper: true, labels: true, grid: true },
    layerEls: {}, dragging: null, panned: false, lottie: null,
  };

  /* ── loading animation (reuses the hand-authored board lottie) ── */
  function startLoading() {
    if (state.lottie || !loadingEl) return;
    import('/vendor/lottie_light.min.js').then(() => {
      if (!window.lottie || container.dataset.pvMounted !== '1') return;
      state.lottie = window.lottie.loadAnimation({
        container: loadingEl, renderer: 'svg', loop: true,
        autoplay: !REDUCED(), path: '/img/lottie/board-empty.json',
      });
      if (REDUCED()) state.lottie.goToAndStop(48, true);
    }).catch(() => { /* decoration only */ });
  }
  function stopLoading() {
    if (state.lottie) { state.lottie.destroy(); state.lottie = null; }
    if (loadingEl) loadingEl.hidden = true;
  }
  startLoading();
  if (previewEl && !previewEl.innerHTML.trim()) previewEl.hidden = true;

  /* ── header meta ── */
  function renderHead(p) {
    document.title = `${p.name} · ZapLabs Studio`;
    $('#pv-title').textContent = p.name;
    $('#pv-crumb').textContent = p.name;
    const desc = $('#pv-desc');
    if (p.description) { desc.textContent = p.description; desc.hidden = false; }
    const meta = $('#pv-meta');
    const chips = [];
    (p.tags || []).slice(0, 6).forEach((t) => chips.push(`<a class="chip c-chip-sm chip-filter" href="/projects.html?tag=${encodeURIComponent(t)}">#${esc(t)}</a>`));
    chips.push(`<span class="chip c-chip-sm mono">${esc(p.targetPlatform)}</span>`);
    chips.push(`<span class="chip c-chip-sm mono">${p.stats.parts} part${p.stats.parts === 1 ? '' : 's'}</span>`);
    chips.push(`<span class="chip c-chip-sm mono">${p.stats.nets} net${p.stats.nets === 1 ? '' : 's'}</span>`);
    chips.push(`<span class="chip c-chip-sm mono">rev ${p.revision}</span>`);
    if (p.updatedAt) chips.push(`<span class="chip c-chip-sm mono">updated ${fmtDate(p.updatedAt)}</span>`);
    meta.innerHTML = chips.join('');
  }

  /* ── canvas ── */
  function computeBounds(d) {
    const xs = []; const ys = [];
    const add = (x, y) => { xs.push(x); ys.push(y); };
    for (const c of d.components) { add(c.x - PART_W / 2, c.y - PART_H / 2); add(c.x + PART_W / 2, c.y + PART_H / 2); }
    for (const w of d.wires) for (let i = 0; i + 1 < w.points.length; i += 2) add(w.points[i], w.points[i + 1]);
    for (const net of d.nets) for (const cn of net.connections) {
      const p = pinWorld(compById(cn.componentId), cn.pinId, state.pinNames.get(cn.componentId) || []);
      if (p) add(p.x, p.y);
    }
    if (!xs.length) return { x: -60, y: -40, w: 320, h: 200 };
    const pad = 46;
    const minX = Math.min(...xs) - pad; const minY = Math.min(...ys) - pad;
    return { x: minX, y: minY, w: Math.max(240, Math.max(...xs) + pad - minX), h: Math.max(160, Math.max(...ys) + pad - minY) };
  }
  let compsById = new Map();
  const compById = (id) => compsById.get(id);

  function buildPinIndex(d) {
    const names = new Map();
    for (const net of d.nets) for (const cn of net.connections) {
      if (!names.has(cn.componentId)) names.set(cn.componentId, new Set());
      names.get(cn.componentId).add(cn.pinId);
    }
    state.pinNames = new Map([...names].map(([k, v]) => [k, [...v]]));
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const el = (name, attrs = {}) => {
    const n = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };

  function buildSvg(p) {
    const d = p.design || {};
    svgEl.innerHTML = '';
    const bounds = computeBounds(d);
    state.bounds = bounds;
    state.view = { cx: bounds.x + bounds.w / 2, cy: bounds.y + bounds.h / 2, k: 1 };

    const defs = el('defs');
    const pattern = el('pattern', { id: 'pv-gridp', width: 40, height: 40, patternUnits: 'userSpaceOnUse' });
    pattern.appendChild(el('path', { d: 'M40 0 H0 V40', fill: 'none', class: 'pv-gridline' }));
    defs.appendChild(pattern);
    svgEl.appendChild(defs);

    const mkLayer = (key, cls) => { const g = el('g', { class: cls }); svgEl.appendChild(g); state.layerEls[key] = g; return g; };
    const grid = mkLayer('grid', 'pv-layer pv-layer-grid');
    grid.appendChild(el('rect', { x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h, fill: 'url(#pv-gridp)' }));
    const copper = mkLayer('copper', 'pv-layer pv-layer-copper');
    const syms = mkLayer('symbols', 'pv-layer pv-layer-symbols');
    const labels = mkLayer('labels', 'pv-layer pv-layer-labels');

    /* copper: nets (pin→pin, routed) + stored wires (as drawn) */
    const pinPts = new Map(); // compId → [{x,y}…] for hover
    for (const net of d.nets) {
      const pts = net.connections
        .map((cn) => {
          const c = compById(cn.componentId);
          if (!c) return null;
          if (cn.pinId) return pinWorld(c, cn.pinId, state.pinNames.get(cn.componentId) || []);
          // Component-level (pinless) connection: body center, side resolved below.
          return { x: c.x, y: c.y, side: 'left', loose: true };
        })
        .filter(Boolean);
      if (pts.length) {
        const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        for (const p of pts) if (p.loose) p.side = p.x <= cx ? 'right' : 'left';
      }
      if (pts.length < 2) continue;
      const { d: path, junctions, pts: chain } = routeNet(pts);
      const g = el('g', { class: 'pv-net' });
      g.appendChild(el('path', { d: path, class: 'pv-trace', 'vector-effect': 'non-scaling-stroke', stroke: net.color || '' }));
      if (junctions.length) g.appendChild(el('path', {
        d: junctions.map((j) => `M${j.x - 3.4},${j.y} a3.4,3.4 0 1 0 6.8,0 a3.4,3.4 0 1 0 -6.8,0`).join(' '),
        class: 'pv-junction', 'vector-effect': 'non-scaling-stroke', stroke: net.color || '',
      }));
      copper.appendChild(g);
      // label at the mid elbow
      const mid = chain[Math.floor(chain.length / 2)];
      if (net.name && mid) {
        const t = el('text', { x: mid.x + 5, y: mid.y - 5, class: 'pv-netlabel' });
        t.textContent = net.name;
        labels.appendChild(t);
      }
      for (const cn of net.connections) {
        if (!pinPts.has(cn.componentId)) pinPts.set(cn.componentId, new Set());
        const wp = pinWorld(compById(cn.componentId), cn.pinId, state.pinNames.get(cn.componentId) || []);
        if (wp) pinPts.get(cn.componentId).add(`${wp.x},${wp.y}`);
      }
    }
    for (const w of d.wires) {
      if (w.points.length < 4) continue;
      copper.appendChild(el('path', { d: wirePath(w.points), class: 'pv-trace pv-wire', 'vector-effect': 'non-scaling-stroke' }));
    }

    /* symbols with pins + refdes */
    const refdes = state.refdes;
    for (const c of d.components) {
      const symId = symbolFor(c);
      const def = SYMBOLS[symId] || SYMBOLS.generic;
      const g = el('g', { class: 'pv-part', transform: `translate(${c.x} ${c.y}) rotate(${Number(c.rotation) || 0})` });
      for (const pth of def.paths) {
        g.appendChild(el('path', { d: pth.d, class: pth.fill ? 'pv-sym-fill' : 'pv-sym', 'vector-effect': 'non-scaling-stroke' }));
      }
      // pins: curated def pins always draw (symbol reads whole); auto pins
      // appear when a net names them.
      const map = pinLayout(symId, state.pinNames.get(c.id) || []);
      for (const [name, pin] of Object.entries(map)) {
        const v = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] }[pin.side] || [0, 0];
        g.appendChild(el('path', {
          d: `M${pin.x},${pin.y} l${v[0] * 6},${v[1] * 6}`,
          class: 'pv-pinlead', 'vector-effect': 'non-scaling-stroke',
        }));
        const dot = el('circle', { cx: pin.x, cy: pin.y, r: 2.4, class: 'pv-pin' });
        dot.dataset.pin = name;
        g.appendChild(dot);
      }
      syms.appendChild(g);

      const rl = el('text', { x: c.x, y: c.y - PART_H / 2 - 8, class: 'pv-ref' });
      rl.textContent = refdes.get(c.id) || c.name || '';
      labels.appendChild(rl);
      if (c.value) {
        const vl = el('text', { x: c.x, y: c.y + PART_H / 2 + 14, class: 'pv-value' });
        vl.textContent = c.value;
        labels.appendChild(vl);
      }
    }

    for (const t of d.texts || []) {
      const tx = el('text', { x: t.x, y: t.y, class: 'pv-text' });
      tx.textContent = t.text;
      labels.appendChild(tx);
    }

    svgEl.removeAttribute('hidden');
    fitView();
    setLayerVisibility();
    // crossfade preview → live canvas
    if (previewEl && !previewEl.hidden) {
      if (REDUCED()) { previewEl.hidden = true; }
      else gsap.to(previewEl, { opacity: 0, duration: 0.24, onComplete: () => { previewEl.hidden = true; } });
    }
    zoomEl.hidden = false;
  }

  function applyView() {
    const rect = svgEl.getBoundingClientRect();
    const vw = Math.max(80, rect.width || 640); const vh = Math.max(80, rect.height || 420);
    const { cx, cy, k } = state.view;
    svgEl.setAttribute('viewBox', `${cx - vw / 2 / k} ${cy - vh / 2 / k} ${vw / k} ${vh / k}`);
    if (pctEl) pctEl.textContent = `${Math.round(k * 100)}%`;
  }
  function fitView() {
    const b = state.bounds;
    const rect = svgEl.getBoundingClientRect();
    const vw = Math.max(80, rect.width || 640); const vh = Math.max(80, rect.height || 420);
    const k = Math.min(vw / b.w, vh / b.h);
    state.view = { cx: b.x + b.w / 2, cy: b.y + b.h / 2, k };
    applyView();
  }
  function zoomBy(f, clientX, clientY) {
    const rect = svgEl.getBoundingClientRect();
    const px = clientX != null ? clientX - rect.left : rect.width / 2;
    const py = clientY != null ? clientY - rect.top : rect.height / 2;
    const { cx, cy, k } = state.view;
    const wx = cx + (px - rect.width / 2) / k;
    const wy = cy + (py - rect.height / 2) / k;
    const nk = Math.max(0.25, Math.min(4, k * f));
    // keep the cursor point stationary
    state.view = { cx: wx - (px - rect.width / 2) / nk, cy: wy - (py - rect.height / 2) / nk, k: nk };
    applyView();
  }

  function setLayerVisibility() {
    for (const [key, g] of Object.entries(state.layerEls)) g.style.display = state.layers[key] ? '' : 'none';
  }

  /* ── panels ── */
  function renderBom(p) {
    const wrap = $('#pv-panel-bom');
    const comps = p.design.components || [];
    if (!comps.length) {
      wrap.innerHTML = '<p class="pv-panel-empty">This board has no placed parts yet — open a copy and start sketching.</p>';
      return;
    }
    const groups = new Map();
    for (const c of comps) {
      const sym = symbolFor(c);
      const key = [sym, c.value || '', c.footprint || '', c.partNumber || ''].join('|');
      if (!groups.has(key)) groups.set(key, { sym, value: c.value || '', footprint: c.footprint || '', partNumber: c.partNumber || '', refs: [] });
      groups.get(key).refs.push(state.refdes.get(c.id) || c.name || '—');
    }
    const rows = [...groups.values()].sort((a, b) => a.refs[0].localeCompare(b.refs[0], undefined, { numeric: true }));
    wrap.innerHTML = `
      <table class="pv-bom">
        <caption class="sr-only">Bill of materials, ${comps.length} parts</caption>
        <thead><tr><th scope="col">Refs</th><th scope="col">Qty</th><th scope="col">Value</th><th scope="col">Type</th><th scope="col">Footprint</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td class="mono">${esc(r.refs.join(', '))}</td>
          <td class="mono">${r.refs.length}</td>
          <td>${esc(r.value) || '<span class="pv-dim">—</span>'}</td>
          <td>${esc(SYM_LABELS[r.sym] || r.sym)}</td>
          <td class="mono pv-dim">${esc(r.footprint) || '—'}</td>
        </tr>`).join('')}</tbody>
      </table>`;
  }
  function renderDetails(p) {
    const dt = $('#pv-details');
    const rows = [
      ['Platform', p.targetPlatform], ['Power', p.powerSource], ['Mode', p.mode.replace('_', ' ')],
      ['Revision', `rev ${p.revision}`], ['Updated', fmtDate(p.updatedAt)],
      ['Parts', String(p.stats.parts)], ['Nets', String(p.stats.nets)],
      ['Published', 'Community gallery — fork a copy to edit'],
    ];
    dt.innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  }

  /* ── fork handoff ── */
  async function fork() {
    const p = state.board;
    if (!p) return;
    forkBtn.disabled = true;
    forkNote.textContent = 'Copying to your boards…';
    try {
      const r = await fetch('/api/studio/projects', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${p.name} (copy)`,
          description: p.description || '',
          mode: p.mode, targetPlatform: p.targetPlatform, powerSource: p.powerSource,
          design: p.design,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) {
        location.href = `/login?next=${encodeURIComponent(location.pathname + '?fork=1')}`;
        return;
      }
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      window.zsTrack && window.zsTrack('board_fork', { id: p.id });
      forkNote.textContent = 'Opening your copy…';
      location.href = `/app/p/${d.project.id}`;
    } catch (e) {
      forkNote.textContent = e.message || 'Could not copy the board — try again.';
      forkBtn.disabled = false;
    }
  }

  /* tabs */
  const tabs = [...container.querySelectorAll('.pv-tab')];
  const selectTab = (btn) => {
    tabs.forEach((b) => {
      const on = b === btn;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      const panel = container.querySelector('#' + b.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => selectTab(b));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      selectTab(next); next.focus();
    });
  });

  container.querySelectorAll('input[data-layer]').forEach((cb) => {
    cb.addEventListener('change', () => { state.layers[cb.dataset.layer] = cb.checked; setLayerVisibility(); });
  });

  svgEl.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY); }, { passive: false });
  svgEl.addEventListener('pointerdown', (e) => {
    svgEl.setPointerCapture(e.pointerId);
    state.dragging = { x: e.clientX, y: e.clientY, cx: state.view.cx, cy: state.view.cy };
    svgEl.classList.add('grabbing');
  });
  svgEl.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    const k = state.view.k;
    state.view.cx = state.dragging.cx - (e.clientX - state.dragging.x) / k;
    state.view.cy = state.dragging.cy - (e.clientY - state.dragging.y) / k;
    applyView();
  });
  const endDrag = (e) => { state.dragging = null; svgEl.classList.remove('grabbing'); try { svgEl.releasePointerCapture(e.pointerId); } catch { /* already released */ } };
  svgEl.addEventListener('pointerup', endDrag);
  svgEl.addEventListener('pointercancel', endDrag);
  svgEl.addEventListener('keydown', (e) => {
    const step = 60 / state.view.k;
    if (e.key === 'ArrowLeft') { state.view.cx -= step; }
    else if (e.key === 'ArrowRight') { state.view.cx += step; }
    else if (e.key === 'ArrowUp') { state.view.cy -= step; }
    else if (e.key === 'ArrowDown') { state.view.cy += step; }
    else if (e.key === '+' || e.key === '=') zoomBy(1.15);
    else if (e.key === '-') zoomBy(1 / 1.15);
    else if (e.key === '0') fitView();
    else return;
    e.preventDefault(); applyView();
  });
  zoomEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-z]');
    if (!b) return;
    if (b.dataset.z === 'in') zoomBy(1.25);
    else if (b.dataset.z === 'out') zoomBy(1 / 1.25);
    else if (b.dataset.z === 'fit') fitView();
    else { state.view.k = 1; applyView(); }
  });
  if ('ResizeObserver' in window) new ResizeObserver(() => applyView()).observe(svgEl);

  forkBtn.addEventListener('click', fork);

  /* ── load ── */
  async function load() {
    if (!boardId) { showError('No board was specified.'); return; }
    try {
      const r = await fetch(`/api/studio/public/projects/${encodeURIComponent(boardId)}`, { credentials: 'same-origin' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'Board not found');
      state.board = d.project;
      compsById = new Map((d.project.design.components || []).map((c) => [c.id, c]));
      state.refdes = refdesMap(d.project.design.components || []);
      buildPinIndex(d.project.design);
      renderHead(d.project);
      buildSvg(d.project);
      renderBom(d.project);
      renderDetails(d.project);
      stopLoading();
      forkBtn.disabled = false;
      statusEl.textContent = `Board loaded — ${d.project.stats.parts} parts, ${d.project.stats.nets} nets.`;
      window.zsTrack && window.zsTrack('board_view', { id: boardId });
      if (new URLSearchParams(location.search).has('fork')) {
        history.replaceState({}, '', location.pathname);
        fork();
      }
    } catch (e) {
      showError(e.message === 'Board not found' ? 'It may have been unpublished by its author.' : 'Check your connection and try again.');
    }
  }
  function showError(msg) {
    stopLoading();
    if (svgEl) svgEl.setAttribute('hidden', '');
    if (previewEl) previewEl.hidden = true;
    $('#pv-error-msg').textContent = msg;
    errorEl.hidden = false;
    forkBtn.disabled = true;
    const t = $('#pv-title'); if (t) t.textContent = 'Board not available';
  }

  load();
}
