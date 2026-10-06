/* Trace width calculator (P5e §7.5) — IPC-2221-style current-density
   estimate, live unit conversions, animated board preview: trace stroke
   width follows the computed result; "current pulses" travel the trace with
   speed + density from the input current. Copy result with clipboard shim
   safety. Idempotent per Barba visit. */
import { animate } from 'motion/mini';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* IPC-2221 classic: I = K · ΔT^0.44 · A^0.725, A in mil² */
const K = { ext: 0.048, int: 0.024 };
const OZ_TO_MIL = 1.378;            // 1 oz copper ≈ 35 µm
const MIL_PER_MM = 39.3701;

function ramp(current, dT, layer, oz) {
  const A = Math.pow(current / (K[layer] * Math.pow(dT, 0.44)), 1 / 0.725); // mil²
  const widthMil = A / (oz * OZ_TO_MIL);
  return { A, widthMil, widthMm: widthMil / MIL_PER_MM };
}

function sig(x) { return x >= 10 ? x.toFixed(2) : x >= 1 ? x.toFixed(2) : x.toFixed(3); }

export function init(container) {
  if (container.dataset.twMounted) return;
  container.dataset.twMounted = '1';
  const $ = (s) => container.querySelector(s);

  const state = { i: 2, dT: 10, oz: 1, layer: 'ext', unit: 'mm' };
  const iIn = $('#vt-i');
  const outMm = $('#vt-out-mm');
  const outMil = $('#vt-out-mil');
  const outArea = $('#vt-out-area');
  const outHead = $('#vt-out-head');
  const warnChip = $('#vt-out-warn-chip');
  const resultP = $('#vt-result');
  const trace = $('#vt-trace');
  const glow = $('#vt-trace-glow');
  const pulses = $('#vt-pulses');
  const wLabel = $('#vt-w-label');
  const iLabel = $('#vt-i-label');
  const copyBtn = $('#vt-copy');

  function seg(key, btn) {
    container.querySelectorAll(`[data-${key}]`).forEach((b) => b.classList.toggle('active', b === btn));
  }

  function copy() {
    const t = resultCopy();
    const finish = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(finish).catch(() => { copyBtn.textContent = 'Select & copy manually'; });
    } else {
      copyBtn.textContent = 'Select & copy manually';
      copyBtn.blur();
    }
  }

  function resultCopy() {
    const { A, widthMil, widthMm } = ramp(state.i, state.dT, state.layer, state.oz);
    return `Trace width ${sig(state.unit === 'mm' ? widthMm : widthMil)} ${state.unit} (${sig(widthMm)} mm / ${sig(widthMil)} mil) — ${state.i} A, ΔT ${state.dT} °C, ${state.oz} oz copper, ${state.layer === 'ext' ? 'external' : 'internal'} layer, IPC-2221-style estimate (${sig(A)} mil²).`;
  }

  function render() {
    const { A, widthMil, widthMm } = ramp(state.i, state.dT, state.layer, state.oz);
    if (outMm) outMm.textContent = sig(widthMm) + ' mm';
    if (outMil) outMil.textContent = sig(widthMil);
    if (outArea) outArea.textContent = sig(A);
    const headroom = widthMm <= 2.5 ? 'ok' : widthMm <= 4.5 ? 'tight' : 'reroute';
    outHead.textContent = headroom.toUpperCase();
    if (warnChip) warnChip.dataset.state = headroom;
    resultP.textContent = resultCopy();
    // animated schematic: trace width stroke follows the computed width
    const w = Math.min(26, 2.5 + widthMm * 7);
    if (!REDUCED()) {
      animate(trace, { strokeWidth: [parseFloat(getComputedStyle(trace).strokeWidth) || 2.5, w] }, { type: 'spring', stiffness: 120, damping: 18 });
      animate(glow, { strokeWidth: [parseFloat(getComputedStyle(glow).strokeWidth) || 6, w * 2.4] }, { type: 'spring', stiffness: 120, damping: 20 });
    } else {
      trace.style.strokeWidth = String(w);
      glow.style.strokeWidth = String(w * 2.4);
    }
    // travel speed: current-scaled (km per second of screen time)
    const dur = Math.max(0.5, 3.2 - state.i * 0.28);
    pulses.style.animationDuration = `${dur}s`;
    pulses.style.strokeDashoffset = '0';
    wLabel.textContent = `${sig(widthMm)} mm wide`;
    iLabel.textContent = `${state.i} A · ΔT ${state.dT} °C · ${state.layer === 'ext' ? 'ext' : 'int'} · ${state.oz} oz`;
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'trace-width', i: state.i, dT: state.dT, layer: state.layer, oz: state.oz });
  }

  iIn.addEventListener('input', () => {
    const v = parseFloat(iIn.value);
    if (Number.isFinite(v) && v > 0) { state.i = Math.min(15, Math.max(0.05, v)); render(); }
  });
    container.querySelectorAll('[data-dt]').forEach((b) => b.addEventListener('click', () => { state.dT = parseFloat(b.dataset.dt); seg('dt', b); render(); }));
  container.querySelectorAll('[data-oz]').forEach((b) => b.addEventListener('click', () => { state.oz = parseFloat(b.dataset.oz); seg('oz', b); render(); }));
  container.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => { state.layer = b.dataset.layer; seg('layer', b); render(); }));
  container.querySelectorAll('[data-unit]').forEach((b) => b.addEventListener('click', () => { state.unit = b.dataset.unit; seg('unit', b); render(); }));
  copyBtn.addEventListener('click', copy);
  render();
}
