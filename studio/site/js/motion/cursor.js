// Custom cursor (§8.11, site-only decision): 10px dot tracks exactly,
// 32px ring lags (quickTo .25s). Ring expands with a label on interactive
// hover and crosshairs over [data-cursor-scope] areas (hero board).
// Native cursor stays for text inputs; never appears on touch/reduced-motion.
import { REDUCED, FINE_POINTER, gsap } from './core.js';

export function initCursor(root = document) {
  if (REDUCED() || !FINE_POINTER()) return () => {};
  const g = gsap();
  if (!g || !g.quickTo) return () => {};

  const dot = document.createElement('div');
  dot.className = 'cursor-dot';
  const ring = document.createElement('div');
  ring.className = 'cursor-ring';
  ring.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'c-label';
  ring.appendChild(label);
  document.body.append(dot, ring);

  const dx = g.quickTo(dot, 'x', { duration: 0.08, ease: 'power2' });
  const dy = g.quickTo(dot, 'y', { duration: 0.08, ease: 'power2' });
  const rx = g.quickTo(ring, 'x', { duration: 0.25, ease: 'power2' });
  const ry = g.quickTo(ring, 'y', { duration: 0.25, ease: 'power3' });

  let started = false;
  const onMove = (e) => {
    if (!started) { started = true; dot.classList.add('on'); ring.classList.add('on'); }
    dx(e.clientX); dy(e.clientY); rx(e.clientX); ry(e.clientY);
  };
  const setLook = (t) => {
    const host = t.closest('a, button, [role="button"], input, select, textarea, [data-tip]');
    const scope = t.closest('[data-cursor-scope]');
    if (scope) {
      ring.classList.add('crosshair');
      ring.classList.remove('big');
      label.textContent = '';
      return;
    }
    ring.classList.remove('crosshair');
    if (host) {
      ring.classList.add('big');
      label.textContent = host.getAttribute('data-cursor-label') || (host.tagName === 'A' ? 'Open' : '');
    } else {
      ring.classList.remove('big');
      label.textContent = '';
    }
  };
  const onOver = (e) => setLook(e.target);

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerover', onOver, { passive: true });
  return () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerover', onOver);
    dot.remove(); ring.remove();
  };
}
