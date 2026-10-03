// Magnetic hover (§5.2 site CTA) — buttons ≥ M drift up to 6px toward the
// cursor inside a 40px radius. Fine pointers only, disabled in reduced motion.
import { REDUCED, FINE_POINTER, gsap } from './core.js';

export function initMagnetic(root = document) {
  if (REDUCED() || !FINE_POINTER()) return;
  const g = gsap();
  if (!g || !g.quickTo) return;
  root.querySelectorAll('[data-magnetic]').forEach((el) => {
    const qx = g.quickTo(el, 'x', { duration: 0.4, ease: 'power3' });
    const qy = g.quickTo(el, 'y', { duration: 0.4, ease: 'power3' });
    const RADIUS = 40, MAX = 6;
    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = e.clientX - cx, dy = e.clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < RADIUS + Math.max(r.width, r.height) / 2) {
        qx(Math.max(-MAX, Math.min(MAX, dx * 0.18)));
        qy(Math.max(-MAX, Math.min(MAX, dy * 0.18)));
      } else { qx(0); qy(0); }
    };
    const onLeave = () => { qx(0); qy(0); };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
  });
}
