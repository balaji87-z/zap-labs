/* Resistor colour decoder (P6 §7.5) — band picks → value, tolerance, range
   and tempco, with the SVG band diagram painted live. Chips are generated
   per band from the colour tables. Idempotent per Barba visit. */

const DIGITS = [
  { name: 'Black', hex: '#1A1A1A', v: 0 }, { name: 'Brown', hex: '#7A4A21', v: 1 },
  { name: 'Red', hex: '#C43A31', v: 2 }, { name: 'Orange', hex: '#E07A2F', v: 3 },
  { name: 'Yellow', hex: '#E0B23C', v: 4 }, { name: 'Green', hex: '#3E7C4F', v: 5 },
  { name: 'Blue', hex: '#33628C', v: 6 }, { name: 'Violet', hex: '#7A5AA0', v: 7 },
  { name: 'Grey', hex: '#8A8A8A', v: 8 }, { name: 'White', hex: '#EDEAE4', v: 9 },
];
const TOLS = [
  { name: 'Brown', hex: '#7A4A21', v: 1 }, { name: 'Red', hex: '#C43A31', v: 2 },
  { name: 'Green', hex: '#3E7C4F', v: 0.5 }, { name: 'Blue', hex: '#33628C', v: 0.25 },
  { name: 'Violet', hex: '#7A5AA0', v: 0.1 }, { name: 'Gold', hex: '#C9A227', v: 5 },
  { name: 'Silver', hex: '#B9B9B9', v: 10 },
];
const TCS = [
  { name: 'Brown', hex: '#7A4A21', v: 100 }, { name: 'Red', hex: '#C43A31', v: 50 },
  { name: 'Orange', hex: '#E07A2F', v: 15 }, { name: 'Yellow', hex: '#E0B23C', v: 25 },
  { name: 'Blue', hex: '#33628C', v: 10 }, { name: 'Violet', hex: '#7A5AA0', v: 5 },
];

function chipRow(container, band, items, fmt) {
  const host = container.querySelector(`[data-band="${band}"]`);
  if (!host) return;
  host.innerHTML = items.map((it) => `<button class="chip chip-filter" type="button" data-v="${it.v}" data-hex="${it.hex}"><span class="rc-dot" style="background:${it.hex}"></span>${it.name}${fmt ? ` <span class="mono">${fmt(it)}</span>` : ''}</button>`).join('');
}

function fmtOhms(r) {
  const s = r >= 1e6 ? `${+(r / 1e6).toPrecision(3)} MΩ`
    : r >= 1e3 ? `${+(r / 1e3).toPrecision(3)} kΩ`
      : `${+r.toPrecision(4)} Ω`;
  return s;
}
const digitHex = (v) => (DIGITS.find((d) => d.v === v) || DIGITS[0]).hex;

export function init(container) {
  if (container.dataset.rcMounted) return;
  container.dataset.rcMounted = '1';
  const $ = (s) => container.querySelector(s);

  const state = { count: 5, d1: 1, d2: 0, d3: 0, mult: 2, tol: 1, tc: 100 };

  ['d1', 'd2', 'd3'].forEach((band) => chipRow(container, band, DIGITS, null));
  chipRow(container, 'tol', TOLS, (t) => `±${t.v}%`);
  chipRow(container, 'tc', TCS, (t) => `${t.v} ppm`);

  const bind = (band, key) => container.querySelectorAll(`[data-band="${band}"] .chip`).forEach((b) => {
    b.addEventListener('click', () => {
      container.querySelectorAll(`[data-band="${band}"] .chip`).forEach((x) => x.classList.toggle('active', x === b));
      state[key] = +b.dataset.v;
      render();
    });
  });
  const activate = (band, match) => {
    container.querySelectorAll(`[data-band="${band}"] .chip`).forEach((c) => c.classList.toggle('active', +c.dataset.v === match));
  };

  const paint = (id, hex, show) => {
    const el = $(id);
    if (!el) return;
    el.setAttribute('fill', hex);
    el.style.opacity = show ? '1' : '0';
  };

  function value() {
    const digits = state.count === 4 ? [state.d1, state.d2] : [state.d1, state.d2, state.d3];
    return digits.reduce((acc, d) => acc * 10 + d, 0) * Math.pow(10, state.mult);
  }

  function render() {
    const r = value();
    const tol = state.tol;
    const lo = r * (1 - tol / 100);
    const hi = r * (1 + tol / 100);
    const showTC = state.count === 6;
    $('#rc-out').textContent = fmtOhms(r);
    $('#rc-out-tol').textContent = `±${tol}%`;
    $('#rc-out-range').textContent = `${fmtOhms(lo)} – ${fmtOhms(hi)}`;
    $('#rc-out-tc').textContent = showTC ? `${state.tc} ppm/°C` : '—';

    const tolHex = (TOLS.find((t) => t.v === tol) || TOLS[5]).hex;
    const tcHex = (TCS.find((t) => t.v === state.tc) || TCS[0]).hex;
    // Diagram bands: d1 · d2 · [d3] · multiplier · tolerance · [tempco]
    paint('#rc-b1', digitHex(state.d1), true);
    paint('#rc-b2', digitHex(state.d2), true);
    paint('#rc-b3', state.count === 4 ? digitHex(state.mult) : digitHex(state.d3), true);
    paint('#rc-b4', state.count === 4 ? tolHex : digitHex(state.mult), true);
    paint('#rc-b5', tolHex, state.count >= 4);
    paint('#rc-b6', tcHex, showTC);
    $('#rc-band-labels').textContent = state.count === 4
      ? '1st digit · 2nd digit · multiplier · tolerance'
      : state.count === 5
        ? '1st · 2nd · 3rd digit · multiplier · tolerance'
        : '1st · 2nd · 3rd digit · multiplier · tolerance · tempco';

    const names = (state.count === 4 ? [state.d1, state.d2] : [state.d1, state.d2, state.d3])
      .map((d) => DIGITS[d].name).join(', ');
    $('#rc-result').textContent = `${fmtOhms(r)} ±${tol}% (${lo.toPrecision(4)} – ${hi.toPrecision(4)} Ω)${showTC ? `, ${state.tc} ppm/°C` : ''} — bands: ${names}, ×10^${state.mult}, ±${tol}%${showTC ? `, ${state.tc} ppm` : ''}`;
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'resistor-color', count: state.count, r });
  }

  container.querySelectorAll('[data-count]').forEach((b) => b.addEventListener('click', () => {
    container.querySelectorAll('[data-count]').forEach((x) => x.classList.toggle('active', x === b));
    state.count = +b.dataset.count;
    container.querySelectorAll('[data-band="d3"]').forEach((row) => { row.style.opacity = state.count === 4 ? '.35' : '1'; });
    container.querySelectorAll('[data-band="tc"]').forEach((row) => { row.style.opacity = state.count === 6 ? '1' : '.35'; });
    render();
  }));

  const multIn = $('#rc-mult');
  multIn.addEventListener('input', () => {
    const v = parseInt(multIn.value, 10);
    if (Number.isFinite(v) && v >= 0 && v <= 9) { state.mult = v; render(); }
  });

  bind('d1', 'd1'); bind('d2', 'd2'); bind('d3', 'd3'); bind('tol', 'tol'); bind('tc', 'tc');
  activate('d1', state.d1); activate('d2', state.d2); activate('d3', state.d3);
  activate('tol', state.tol); activate('tc', state.tc);
  container.querySelectorAll('[data-band="d3"]').forEach((row) => { row.style.opacity = '1'; });
  container.querySelectorAll('[data-band="tc"]').forEach((row) => { row.style.opacity = '.35'; });

  const copyBtn = $('#rc-copy');
  copyBtn.addEventListener('click', () => {
    const t = $('#rc-result').textContent;
    const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => { copyBtn.textContent = 'Select & copy manually'; });
    else copyBtn.textContent = 'Select & copy manually';
  });

  render();
}
