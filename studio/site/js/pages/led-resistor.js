/* LED resistor calculator (P6 §7.5) — (Vs − Vf)/I rounded UP to E24, actual
   current through the chosen stock value, dissipation + package warning,
   colour presets, animated glow rays scaled to current. Idempotent. */
import { animate } from 'motion/mini';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];

function roundUpE24(r) {
  if (!(r > 0)) return r;
  const decade = Math.floor(Math.log10(r));
  const base = r / Math.pow(10, decade);
  for (const v of E24) if (v >= base - 1e-9) return v * Math.pow(10, decade);
  return E24[0] * Math.pow(10, decade + 1);
}
function fmtR(r) { return r >= 1e6 ? `${+(r / 1e6).toPrecision(3)} MΩ` : r >= 1e3 ? `${+(r / 1e3).toPrecision(3)} kΩ` : `${+r.toPrecision(4)} Ω`; }
function sig(x) { return x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x < 0.01 ? x.toFixed(4) : x.toFixed(2); }

export function init(container) {
  if (container.dataset.lrMounted) return;
  container.dataset.lrMounted = '1';
  const $ = (s) => container.querySelector(s);

  const state = { vs: 5, vf: 2, i: 10 };   // V, V, mA
  const vsIn = $('#lr-vs'); const vfIn = $('#lr-vf'); const iIn = $('#lr-i');
  const rays = $('#lr-rays'); const tri = $('#lr-tri');

  function calc() {
    const vd = state.vs - state.vf;
    const rIdeal = vd > 0 ? (vd * 1000) / state.i : Infinity;  // Ω
    const rE24 = Number.isFinite(rIdeal) ? roundUpE24(rIdeal) : Infinity;
    const iActual = Number.isFinite(rE24) ? (vd / rE24) * 1000 : 0;  // mA
    const p = Number.isFinite(rE24) ? Math.pow(vd / rE24, 2) * rE24 : 0;  // W
    return { vd, rIdeal, rE24, iActual, p };
  }
  function resultCopy() {
    const { rIdeal, rE24, iActual } = calc();
    if (!(state.vs > state.vf)) return 'Vs must exceed Vf — no headroom across the resistor.';
    const vd = state.vs - state.vf;
    return `R ${fmtR(rE24)} (ideal ${sig(rIdeal)} Ω) — Vs ${state.vs} V, Vf ${state.vf} V, target ${state.i} mA → actual ${sig(iActual)} mA (${sig(vd)} V across R)`;
  }
  function render() {
    const { rIdeal, rE24, iActual, p } = calc();
    $('#lr-out').textContent = Number.isFinite(rIdeal) ? sig(rIdeal) + ' Ω' : '—';
    $('#lr-out-e24').textContent = Number.isFinite(rE24) ? fmtR(rE24) : '—';
    $('#lr-out-i').textContent = `${sig(iActual)} mA`;
    $('#lr-out-p').textContent = `${sig(p * 1000)} mW`;
    $('#lr-result').textContent = resultCopy();
    const warn = $('#lr-warn');
    if (!(state.vs > state.vf)) warn.textContent = 'Vs ≤ Vf — the LED never conducts; raise the supply or pick a lower-Vf colour.';
    else if (p > 0.25) warn.textContent = 'Resistor dissipates above ¼ W — use a bigger package or split the drop.';
    else if (iActual > 20) warn.textContent = 'Actual current above 20 mA — most 5 mm LEDs age fast here.';
    else warn.textContent = '';
    // rays + fill scale with actual current (2–20 mA → opacity .25–1)
    const glow = Math.max(0.2, Math.min(1, iActual / 20));
    rays.style.opacity = String(glow);
    tri.style.opacity = String(0.55 + glow * 0.45);
    if (!REDUCED()) animate(rays, { opacity: [0.1, glow] }, { duration: 0.35, easing: 'ease-out' });
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'led-resistor', vs: state.vs, vf: state.vf, i: state.i });
  }

  const bind = (el, key) => el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    if (Number.isFinite(v) && v > 0) { state[key] = v; render(); }
  });
  bind(vsIn, 'vs'); bind(vfIn, 'vf'); bind(iIn, 'i');

  container.querySelectorAll('[data-vf]').forEach((b) => b.addEventListener('click', () => {
    vfIn.value = b.dataset.vf;
    state.vf = parseFloat(b.dataset.vf);
    if (!REDUCED()) animate(b, { scale: [1, 0.92, 1] }, { type: 'spring', stiffness: 520, damping: 18 });
    render();
  }));

  $('#lr-copy').addEventListener('click', () => {
    const t = resultCopy();
    const btn = $('#lr-copy');
    const done = () => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => { btn.textContent = 'Select & copy manually'; });
    else btn.textContent = 'Select & copy manually';
  });

  render();
}
