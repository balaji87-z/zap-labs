// §8.1 Trace draw-on — SVG paths with pathLength=1 play dashoffset 1→0 when
// their container enters view. Signal pulses (§8.2) ride the same paths.
import { REDUCED, gsap, onEnter } from './core.js';

export function initTraces(root = document) {
  root.querySelectorAll('[data-trace]').forEach((el) => {
    const paths = el.querySelectorAll('path[data-draw], path');
    paths.forEach((p) => p.setAttribute('pathLength', '1'));
    if (REDUCED()) {
      paths.forEach((p) => { p.style.strokeDasharray = 'none'; p.style.strokeDashoffset = '0'; });
      return;
    }
    const g = gsap();
    const dur = parseFloat(el.dataset.traceDur || '1.4');
    const stagger = parseFloat(el.dataset.traceStagger || '0.12');
    paths.forEach((p) => {
      p.style.strokeDasharray = '1';
      p.style.strokeDashoffset = '1';
    });
    onEnter(el, () => {
      if (g) g.to(paths, { strokeDashoffset: 0, duration: dur, ease: 'power2.inOut', stagger });
      else paths.forEach((p) => { p.style.strokeDashoffset = '0'; });
    });
  });

  // signal pulses: a short gradient dash drifting along the path forever
  root.querySelectorAll('[data-pulse]').forEach((el) => {
    if (REDUCED()) return;
    const g = gsap();
    el.querySelectorAll('path').forEach((p, i) => {
      p.setAttribute('pathLength', '1');
      p.style.strokeDasharray = '.08 .92';
      p.style.strokeDashoffset = '1';
      if (g) g.to(p, { strokeDashoffset: 0, duration: 2.4, ease: 'none', repeat: -1, delay: i * 0.7 });
    });
  });
}
