/* Ohm's wheel (P6 §7.5) — any two of V, I, R, P determine the rest.
   FIFO input replacement (the oldest known value yields when a third is
   typed), the used formula is shown, and the four quadrants highlight the
   solved pair. Idempotent per Barba visit. */
import { animate } from 'motion/mini';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sig = (x) => !Number.isFinite(x) ? '—'
  : Math.abs(x) >= 1000 ? x.toExponential(3)
    : Math.abs(x) >= 100 ? x.toFixed(0)
      : Math.abs(x) >= 1 ? x.toFixed(3)
        : x.toFixed(5);

export function init(container) {
  if (container.dataset.owMounted) return;
  container.dataset.owMounted = '1';
  const $ = (s) => container.querySelector(s);

  const inputs = {
    v: $('#ow-v'), i: $('#ow-i'), r: $('#ow-r'), p: $('#ow-p'),
  };
  const order = [];                 // FIFO of keys the user typed, most recent last
  const chips = { v: $('#ow-out-v'), i: $('#ow-out-i'), r: $('#ow-out-r'), p: $('#ow-out-p') };
  const quads = { v: $('#ow-qv'), i: $('#ow-qi'), r: $('#ow-qr'), p: $('#ow-qp') };

  function knowns() {
    const out = {};
    for (const k of ['v', 'i', 'r', 'p']) {
      const v = parseFloat(inputs[k].value);
      if (Number.isFinite(v) && inputs[k].value !== '') out[k] = v;
    }
    return out;
  }

  function solve(k) {
    const n = knowns();
    const has = (x) => Object.prototype.hasOwnProperty.call(n, x);
    // Six formulas; first that fits returns { value, formula }.
    if (k === 'v' && has('i') && has('r')) return { value: n.i * n.r, formula: 'V = I · R' };
    if (k === 'v' && has('p') && has('i')) return { value: n.p / n.i, formula: 'V = P / I' };
    if (k === 'v' && has('p') && has('r')) return { value: Math.sqrt(n.p * n.r), formula: 'V = √(P · R)' };
    if (k === 'i' && has('v') && has('r')) return { value: n.v / n.r, formula: 'I = V / R' };
    if (k === 'i' && has('p') && has('v')) return { value: n.p / n.v, formula: 'I = P / V' };
    if (k === 'i' && has('p') && has('r')) return { value: Math.sqrt(n.p / n.r), formula: 'I = √(P / R)' };
    if (k === 'r' && has('v') && has('i')) return { value: n.v / n.i, formula: 'R = V / I' };
    if (k === 'r' && has('p') && has('i')) return { value: n.p / (n.i * n.i), formula: 'R = P / I²' };
    if (k === 'r' && has('v') && has('p')) return { value: (n.v * n.v) / n.p, formula: 'R = V² / P' };
    if (k === 'p' && has('v') && has('i')) return { value: n.v * n.i, formula: 'P = V · I' };
    if (k === 'p' && has('i') && has('r')) return { value: n.i * n.i * n.r, formula: 'P = I² · R' };
    if (k === 'p' && has('v') && has('r')) return { value: (n.v * n.v) / n.r, formula: 'P = V² / R' };
    return null;
  }

  function render() {
    let n = knowns();
    // FIFO: if three are known, drop the oldest.
    const keys = Object.keys(n);
    if (keys.length > 2) {
      const drop = order.find((k) => keys.includes(k));
      if (drop) { inputs[drop].value = ''; n = knowns(); }
    }
    const solved = {};
    let formula = '—';
    for (const k of ['v', 'i', 'r', 'p']) {
      if (n[k] !== undefined) { chips[k].textContent = sig(n[k]); continue; }
      const s = solve(k);
      if (s) { solved[k] = s; chips[k].textContent = sig(s.value); if (formula === '—') formula = s.formula; }
      else chips[k].textContent = '—';
    }
    const solvedKeys = Object.keys(solved);
    $('#ow-used').textContent = solvedKeys.length ? formula : 'fill any two';
    $('#ow-given').textContent = `known: ${Object.keys(n).map((k) => k.toUpperCase()).join(', ') || 'nothing yet'}`;
    $('#ow-result').textContent = solvedKeys.length
      ? solvedKeys.map((k) => `${k.toUpperCase()} = ${sig(solved[k].value)}`).join(' · ') + `   [${formula}]`
      : '';
    const warn = $('#ow-warn');
    if (n.p !== undefined && n.v !== undefined && n.i !== undefined) warn.textContent = '';
    else if (solved.p !== undefined && solved.p.value > 0.25) warn.textContent = 'That\'s above ¼ W — mind the package rating.';
    else if (keys.length > 2) warn.textContent = 'Three knowns — the oldest input was cleared.';
    else warn.textContent = '';
    // quadrant highlight: solved ones get the accent
    for (const k of ['v', 'i', 'r', 'p']) {
      const el = quads[k];
      if (!el) continue;
      const on = solved[k] !== undefined;
      const was = el.classList.contains('ow-on');
      el.classList.toggle('ow-on', on);
      if (on && !was && !REDUCED()) animate(el, { scale: [1.25, 1] }, { type: 'spring', stiffness: 400, damping: 18 });
    }
    if (window.zsTrack) window.zsTrack('tool_calc', { tool: 'ohms-wheel', known: Object.keys(n).join('+') });
  }

  for (const k of ['v', 'i', 'r', 'p']) {
    inputs[k].addEventListener('input', () => {
      const idx = order.indexOf(k);
      if (idx >= 0) order.splice(idx, 1);
      if (inputs[k].value !== '') order.push(k);
      render();
    });
  }
  // seed the FIFO with the inputs the HTML ships pre-filled (i, r)
  for (const k of ['v', 'i', 'r', 'p']) if (inputs[k].value !== '') order.push(k);

  $('#ow-copy').addEventListener('click', () => {
    const t = $('#ow-result').textContent;
    const btn = $('#ow-copy');
    const done = () => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy result'; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(() => { btn.textContent = 'Select & copy manually'; });
    else btn.textContent = 'Select & copy manually';
  });

  render();
}
