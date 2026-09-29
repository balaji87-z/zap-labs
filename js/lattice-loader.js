// Vanilla port of React Bits' LatticeLoader (orbit 3x3 only — the pattern the
// tutor uses; no React). A wave of dots while working, freezing into a check
// or cross on done/error, with a live stopwatch and screen-reader announcements.
//
//   const loader = createLatticeLoader(el, { label: 'Thinking', glow: true });
//   loader.setStatus('working' | 'done' | 'error');
//   loader.destroy();
const CELLS_3 = [0, 1, 2, 7, null, 3, 6, 5, 4]; // orbit
const LOOP_3 = 8;
const SCALE_3 = 1.2;
const MARKS_3 = { done: [2, 3, 5, 7], error: [0, 2, 4, 6, 8] };

// Pure — unit-tested. Delay step index per cell for the orbit wave.
export function orbitDelays() { return [...CELLS_3]; }
export function orbitCycleMs(step = 90) { return Math.round(LOOP_3 * step * SCALE_3); }
export function formatElapsed(ds) {
  return ds < 600 ? `${(ds / 10).toFixed(1)}s` : `${Math.floor(ds / 600)}m ${((ds % 600) / 10).toFixed(1)}s`;
}

export function createLatticeLoader(mount, opts = {}) {
  const {
    label = 'Thinking',
    doneLabel = 'Done in',
    errorLabel = 'Failed after',
    pattern = 'orbit',
    shape = 'round',
    color = 'currentColor',
    doneColor = '#22c55e',
    errorColor = '#ef4444',
    cellSize = 6,
    gap = 2,
    fontSize = 14,
    step = 90,
    idleOpacity = 0.15,
    glow = false,
    glowColor = '',
    showTimer = true,
  } = opts;

  void pattern; // only orbit-3x3 is ported; the param is accepted for API parity
  const d = step * SCALE_3;
  const cycle = Math.round(LOOP_3 * d);
  let status = 'working';
  let ds = 0;
  let timerId = 0;
  let startedAt = 0;

  const root = document.createElement('span');
  root.className = 'lattice-loader';
  root.setAttribute('role', 'status');
  root.dataset.status = status;
  root.dataset.shape = shape;
  if (glow) root.dataset.glow = '';
  root.style.setProperty('--ll-n', '3');
  root.style.setProperty('--ll-cell', `${cellSize}px`);
  root.style.setProperty('--ll-gap', `${gap}px`);
  root.style.setProperty('--ll-font', `${fontSize}px`);
  root.style.setProperty('--ll-color', color);
  root.style.setProperty('--ll-mark', doneColor);
  root.style.setProperty('--ll-idle', idleOpacity);
  root.style.setProperty('--ll-glow', glowColor || color);
  root.style.setProperty('--ll-mark-glow', glowColor || doneColor);
  root.style.setProperty('--ll-cycle', `${cycle}ms`);
  root.innerHTML = `
    <span class="lattice-loader__grid" aria-hidden="true">
      <span class="lattice-loader__layer lattice-loader__run">
        ${CELLS_3.map((unit) => (unit == null
          ? '<span class="lattice-loader__cell" data-hole></span>'
          : `<span class="lattice-loader__cell" style="animation-delay:${Math.round(unit * d)}ms"></span>`)).join('')}
      </span>
      <span class="lattice-loader__layer lattice-loader__mark">
        ${CELLS_3.map(() => '<span class="lattice-loader__cell"></span>').join('')}
      </span>
    </span>
    <span class="lattice-loader__label" aria-hidden="true">
      <span class="lattice-loader__text" data-active="">${escapeHtml(label)}</span>
      <span class="lattice-loader__text">${escapeHtml(doneLabel)}</span>
      <span class="lattice-loader__text">${escapeHtml(errorLabel)}</span>
    </span>
    ${showTimer ? '<span class="lattice-loader__timer" aria-hidden="true">0.0s</span>' : ''}
    <span class="lattice-loader__sr"></span>`;
  mount.appendChild(root);

  const timerEl = root.querySelector('.lattice-loader__timer');
  const srEl = root.querySelector('.lattice-loader__sr');
  const texts = [...root.querySelectorAll('.lattice-loader__text')];
  const markCells = [...root.querySelectorAll('.lattice-loader__mark .lattice-loader__cell')];

  function paint() {
    if (timerEl) timerEl.textContent = formatElapsed(ds);
  }
  function announce(msg) { if (srEl) srEl.textContent = msg; }
  function showMark(kind) {
    const on = MARKS_3[kind] || [];
    markCells.forEach((c, i) => c.toggleAttribute('data-on', on.includes(i)));
    root.style.setProperty('--ll-mark', kind === 'error' ? errorColor : doneColor);
    root.style.setProperty('--ll-mark-glow', glowColor || (kind === 'error' ? errorColor : doneColor));
    texts.forEach((t, i) => {
      const active = (kind === 'done' && i === 1) || (kind === 'error' && i === 2);
      if (active) t.setAttribute('data-active', '');
      else t.removeAttribute('data-active');
    });
  }

  function stopClock() {
    if (timerId) { clearInterval(timerId); timerId = 0; }
  }
  function setStatus(next) {
    status = next === 'done' || next === 'error' ? next : 'working';
    root.dataset.status = status;
    if (status === 'working') {
      texts.forEach((t, i) => (i === 0 ? t.setAttribute('data-active', '') : t.removeAttribute('data-active')));
      announce(`${label}, in progress`);
      ds = 0;
      paint();
      startedAt = performance.now();
      stopClock();
      timerId = setInterval(() => {
        ds = Math.floor((performance.now() - startedAt) / 100);
        paint();
      }, 100);
    } else {
      stopClock();
      showMark(status);
      const spoken = ds < 600
        ? `${(ds / 10).toFixed(1)} seconds`
        : `${Math.floor(ds / 600)} minutes ${((ds % 600) / 10).toFixed(1)} seconds`;
      announce(`${status === 'done' ? doneLabel : errorLabel} ${spoken}`);
    }
  }

  setStatus('working');
  return {
    setStatus,
    destroy() { stopClock(); root.remove(); },
  };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
