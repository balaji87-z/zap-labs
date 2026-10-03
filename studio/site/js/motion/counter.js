// §4.3.4 counter roll — numbers count up in masked digit columns on first view.
import { REDUCED, gsap, onEnter } from './core.js';

export function initCounters(root = document) {
  root.querySelectorAll('[data-count]').forEach((el) => {
    const target = parseFloat(el.dataset.count);
    if (Number.isNaN(target)) return;
    if (REDUCED()) { el.textContent = target.toLocaleString(); return; }
    const g = gsap();
    const dur = parseFloat(el.dataset.countDur || '1.2');
    const fmt = (v) => Math.round(v).toLocaleString();
    if (g) {
      const state = { v: 0 };
      onEnter(el, () => {
        g.to(state, { v: target, duration: dur, ease: 'power2.inOut', onUpdate: () => { el.textContent = fmt(state.v); } });
      });
    } else {
      onEnter(el, () => { el.textContent = fmt(target); });
    }
  });
}
