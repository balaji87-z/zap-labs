/* Voltage divider calculator (P5e §7.5) — Vin/R1/R2 → Vout with E-series
   snap, current + dissipation warnings, presets, animated schematic (tap
   node sized + coloured by Vout; current flow speed follows I). Clipboard
   shim-safe Copy. Idempotent per Barba visit. */
import { animate } from 'motion/mini';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* E24 preferred numbers */
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
function snapE24(r) {
  if (!(r > 0)) return r;
  const decade = Math.floor(Math.log10(r));
  const base = r / Math.pow(10, decade);
  let best = E24[0];
  let bd = Infinity;
  for (const v of E24) {
    const d = Math.abs(v - base);
    if (d < bd) { bd = d; best = v; }
  }
  // allow crossing decades too (e.g., 9.8 vs 10)
  const prevDec = E24[E24.length - 1] * Math.pow(10, decade - 1);
  const nextDec = E24[0] * Math.pow(10, decade + 1);
  if (Math.abs(prevDec - r) < bd * Math.pow(10, decade)) { return prevDec; }
  if (Math.abs(nextDec - r) < bd * Math.pow(10, decade)) { return nextDec; }
  return best * Math.pow(10, decade);
}

const PRESETS = {
  '5→3.3': { vin: 5, r1: 5100, r2: 10000 },
  '3.3→1.8': { vin: 3.3, r1: 6800, r2: 8200 },
  '12→5 sense': { vin: 12, r1: 15000, r2: 10700 },
  'LiPo 4.2→2.5 sense': { vin: 4.2, r1: 13000, r2: 20000 },
};

function fmtR(r) { return r >= 1000 ? `${(r / 1000).toFixed(2)} kΩ` : `${r.toFixed(1)} Ω`; }
function sig(x) { return x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(2) : x < 0.01 ? x.toFixed(4) : x.toFixed(3); }

export function init(container) {
  if (container.dataset.vdMounted) return;
  container.dataset.vdMounted = '1';
  const $ = (s) => container.querySelector(s);

  const state = { vin: 5, r1: 5100, r2: 10000, snap: false };
  const vinIn = $('#vd-vin');
  const r1In = $('#vd-r1');
  const r2In = $('#vd-r2');
  const outEl = $('#vd-out');
  const outMA = $('#vd-out-ma');
  const outP = $('#vd-out-p');
  const tapDot = $('#vd-tap');
  const tapLabel = $('#vd-tap-label');
  const copyBtn = $('#vd-copy');
  const snapBtn = $('#vd-snap');
  const r1Text = $('#vd-r1-text');
  const r2Text = $('#vd-r2-text');
  const vinText = $('#vd-vin-text');

  function calc() {
    const vin = state.vin; const r1 = state.r1; const r2 = state.r2;
    const vout = (r1 + r2) > 0 ? vin * (r2 / (r1 + r2)) : 0;
    const i = (r1 + r2) > 0 ? vin / (r1 + r2) : 0;   // Ω → A
    const pR1 = i * i * r1; const pR2 = i * i * r2;
    return { vout, i, pR1, pR2 };
  }
  function resultCopy() {
    const { vout, i, pR1, pR2 } = calc();
    return `Vout ${sig(vout)} V — divider: Vin ${state.vin} V, R1 ${fmtR(state.r1)}, R2 ${fmtR(state.r2)}; I ${(i * 1000).toFixed(2)} mA; P_R1 ${sig(pR1)} W, P_R2 ${sig(pR2)} W`;
  }
  function render() {
    const { vout, i, pR1, pR2 } = calc();
    const ratio = (state.r1 + state.r2) > 0 ? state.r2 / (state.r1 + state.r2) : 0;
    outEl.textContent = `${sig(vout)} V`;
    outMA.textContent = `${(i * 1000).toFixed(2)} mA through the pair`;
    outP.textContent = `P: R1 ${sig(pR1)} W · R2 ${sig(pR2)} W`;
    $('#vd-result').textContent = resultCopy();
    warnCheckIfNeeded(vout);
    copyBtn.textContent = 'Copy result';
    tapLabel.textContent = `${sig(vout)} V`;
    vinText.textContent = `${sig(state.vin)} V`;
    r1Text.textContent = fmtR(state.r1);
    r2Text.textContent = fmtR(state.r2);
    const targetR = 8 + ratio * 26;
    const nowR = parseFloat(tapDot.getAttribute('r') || '8');
    if (!REDUCED()) animate(tapDot, { r: [nowR, targetR] }, { type: 'spring', stiffness: 140, damping: 20 });
    else tapDot.setAttribute('r', String(targetR));
    tapDot.setAttribute('class', ratio > 0.66 ? 'vd-tap-cool' : ratio > 0.4 ? 'vd-tap-mid' : 'vd-tap-hot');
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'voltage-divider', vin: state.vin, r1: state.r1, r2: state.r2 });
  }
  function warnCheckIfNeeded(vout) {
    if (vout > state.vin) { $('#vd-warn').textContent = 'Vout exceeds Vin — check the resistor order.'; return; }
    if (state.vin > 0 && vout <= 0) { $('#vd-warn').textContent = 'Vout is zero — R2 is effectively dead.'; return; }
    const { pR1, pR2 } = calc();
    if (pR1 > 0.25 || pR2 > 0.25) { $('#vd-warn').textContent = 'Dissipation above ¼ W — bump the values or the package.'; return; }
    $('#vd-warn').textContent = '';
  }

  const num = (el) => parseFloat(el.value);
  const onIn = (el, key) => el.addEventListener('input', () => {
    const v = num(el);
    if (Number.isFinite(v) && v >= 0) {
      state[key] = v;
      if (state.snap && key !== 'vin') { const r = key === 'r1' ? r1In : r2In; r.value = Number(snapE24(v)) || v; state[key] = parseFloat(r.value); }
      render();
    }
  });
  onIn(vinIn, 'vin'); onIn(r1In, 'r1'); onIn(r2In, 'r2');

  snapBtn.addEventListener('click', () => {
    state.snap = !state.snap;
    snapBtn.setAttribute('aria-pressed', String(state.snap));
    if (state.snap) {
      const nr1 = snapE24(state.r1); const nr2 = snapE24(state.r2);
      if (nr1 !== state.r1) { state.r1 = nr1; r1In.value = nr1; }
      if (nr2 !== state.r2) { state.r2 = nr2; r2In.value = nr2; }
      render();
    }
  });

  container.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    const p = PRESETS[b.dataset.preset];
    if (!p) return;
    Object.assign(state, p);
    vinIn.value = p.vin; r1In.value = p.r1; r2In.value = p.r2;
    if (!REDUCED()) animate(b, { scale: [1, 0.92, 1] }, { type: 'spring', stiffness: 520, damping: 18 });
    render();
  }));

  copyBtn.addEventListener('click', () => {
    const t = resultCopy();
    const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => { copyBtn.textContent = 'Select & copy manually'; });
    else copyBtn.textContent = 'Select & copy manually';
  });

  render();
}
