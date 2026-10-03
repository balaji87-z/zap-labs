// ZapLabs site motion primitives — guards + shared helpers.
// gsap arrives via a classic <script> (window.gsap); ESM deps come from the import map.
export const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const FINE_POINTER = () => window.matchMedia('(pointer: fine)').matches;
export const gsap = () => window.gsap;

// Fire a callback when the element enters the viewport (once), or immediately.
export function onEnter(el, cb, { rootMargin = '0px 0px -12% 0px', once = true } = {}) {
  if (!('IntersectionObserver' in window)) { cb(); return () => {}; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      cb();
      if (once) io.disconnect();
    });
  }, { rootMargin });
  io.observe(el);
  return () => io.disconnect();
}
