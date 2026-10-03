// §4.3.1 Line-mask reveal — SplitType lines+words, overflow-hidden masks per
// line, words rise on enter. Two hard-won rules from P2 debugging:
//   1. Split ONLY after document.fonts.ready — with webfonts still loading the
//      fallback metrics split every word onto its own line (6 masks for a
//      3-line headline), stacking the words vertically.
//   2. Force text-wrap:wrap (headings default to text-wrap:balance in
//      base.css) — balance re-flows during SplitType's line measurement and
//      garbles the grouping. Stays off permanently: the masks would clip text
//      if lines re-flowed after the fact.
// A trailing space per line keeps textContent readable for screen readers and
// search ("…it. Zap it." vs "…it.Zap it.") without changing rendering.
// Resize = full revert + rebuild (masks die with the old lines).
import SplitType from 'split-type';
import { REDUCED, gsap, onEnter } from './core.js';

export function initSplits(root = document) {
  const instances = [];

  root.querySelectorAll('[data-split]').forEach((el) => {
    if (REDUCED()) return;
    if (!gsap()) return;

    let current = null;
    let t = 0;

    const build = () => {
      if (current) { current.off(); current.split.revert(); current = null; }
      const g = gsap();
      if (!g || REDUCED()) return;
      el.style.textWrap = 'wrap';
      const split = new SplitType(el, { types: 'lines,words', lineClass: 'zs-line' });
      split.lines.forEach((line) => {
        line.appendChild(document.createTextNode(' '));
        const mask = document.createElement('span');
        mask.className = 'zs-linemask';
        mask.style.cssText = 'display:block;overflow:hidden;';
        line.replaceWith(mask);
        mask.appendChild(line);
      });
      g.set(split.words, { yPercent: 110 });
      const off = onEnter(el, () => {
        g.to(split.words, { yPercent: 0, duration: 0.9, ease: 'power3.out', stagger: 0.06 });
      });
      current = { split, off };
    };

    // Webfonts must be final before line geometry is measured (preload links
    // make this fast; fonts.ready resolves immediately once loaded).
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(build).catch(build);
    } else {
      build();
    }

    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(build, 200);
    };
    window.addEventListener('resize', onResize);
    instances.push({
      el,
      revert: () => {
        clearTimeout(t);
        window.removeEventListener('resize', onResize);
        if (current) { current.off(); current.split.revert(); current = null; }
      },
    });
  });

  return instances;
}
