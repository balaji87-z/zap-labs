/* Home page behaviors (P2): cursor-responsive hero glow + the pinned
   describe→plan→board story (beats activate through the middle band of the
   viewport, frames crossfade). Called by site.js on every visit to "/" with
   the current container — guarded so double-inits are no-ops. */
const FINE = () => window.matchMedia('(pointer: fine)').matches;
const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function heroGlow(root) {
  const board = root.querySelector('.hero-board');
  if (!board || board.dataset.glowBound || !FINE() || REDUCED()) return;
  board.dataset.glowBound = '1';
  const glow = board.querySelector('.hero-glow');
  if (!glow) return;
  board.addEventListener('pointermove', (e) => {
    const r = board.getBoundingClientRect();
    glow.style.setProperty('--mx', `${e.clientX - r.left}px`);
    glow.style.setProperty('--my', `${e.clientY - r.top}px`);
  });
}

function storyBeats(root) {
  const beats = Array.from(root.querySelectorAll('.beat'));
  if (!beats.length) return;
  const frames = Array.from(root.querySelectorAll('.story-frame'));
  const activate = (n) => {
    beats.forEach((b) => b.classList.toggle('active', b.dataset.beat === n));
    frames.forEach((f) => f.classList.toggle('on', f.dataset.beat === n));
  };
  if (!('IntersectionObserver' in window)) { activate(beats[0].dataset.beat); return; }
  // A beat becomes active when it crosses the middle band of the viewport.
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) activate(entry.target.dataset.beat);
    });
  }, { rootMargin: '-45% 0px -45% 0px', threshold: 0 });
  beats.forEach((b) => io.observe(b));
}

export function init(root) {
  heroGlow(root);
  storyBeats(root);
}
