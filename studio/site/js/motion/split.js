// §4.3.1 Line-mask reveal — SplitType lines+words, overflow-hidden wrappers,
// words rise on enter. Re-splits debounced on resize; .revert() kills it.
import SplitType from 'split-type';
import { REDUCED, gsap, onEnter } from './core.js';

export function initSplits(root = document) {
  const instances = [];
  root.querySelectorAll('[data-split]').forEach((el) => {
    if (REDUCED()) return;
    const g = gsap();
    if (!g) return;
    const split = new SplitType(el, { types: 'lines,words', lineClass: 'zs-line' });
    split.lines.forEach((line) => {
      const mask = document.createElement('span');
      mask.className = 'zs-linemask';
      mask.style.cssText = 'display:block;overflow:hidden;';
      line.replaceWith(mask);
      mask.appendChild(line);
    });
    g.set(split.words, { yPercent: 110 });
    onEnter(el, () => {
      g.to(split.words, { yPercent: 0, duration: 0.9, ease: 'power3.out', stagger: 0.06 });
    });
    let t;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => { split.split(); }, 200);
    };
    window.addEventListener('resize', onResize);
    instances.push({ el, revert: () => { window.removeEventListener('resize', onResize); split.revert(); } });
  });
  return instances;
}
