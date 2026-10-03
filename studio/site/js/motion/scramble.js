// §4.3.3 Scramble-to-resolve — silkscreen labels cycle A–Z0–9 then settle
// left→right. aria-label holds the final text so screen readers skip the noise.
import { REDUCED, onEnter } from './core.js';

const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';

export function initScrambles(root = document) {
  root.querySelectorAll('[data-scramble]').forEach((el) => {
    const final = el.textContent;
    if (!final) return;
    el.setAttribute('aria-label', final);
    if (REDUCED()) return;
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    el.textContent = '';
    el.appendChild(span);
    onEnter(el, () => {
      const start = performance.now();
      const dur = 600;
      const settleStep = dur / Math.max(1, final.length);
      const tick = (now) => {
        const elapsed = now - start;
        let out = '';
        for (let i = 0; i < final.length; i++) {
          out += elapsed > i * settleStep + 240 ? final[i]
            : final[i] === ' ' ? ' '
              : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
        }
        span.textContent = out;
        if (elapsed < dur + 240) requestAnimationFrame(tick);
        else span.textContent = final;
      };
      requestAnimationFrame(tick);
    });
  });
}
