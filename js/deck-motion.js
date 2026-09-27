// ================================================================
// DECK MOTION — scene-forward foreground motion.
// The WebGL scene (three-bg.js) is the star; content stays light glass
// with a subtle scroll reveal + elastic "magnetic" hover on interactive
// cards/buttons (the trending tactile micro-interaction).
// GSAP + ScrollTrigger are loaded globally in app.html.
// ================================================================

const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const gsap = () => window.gsap;

let pageCtx = null; // gsap.context for the current page (reverted on nav)

// Elastic follow-the-cursor. Subtle (small strength) so it reads as tactile,
// not gimmicky. quickTo interpolates, so no debounce is needed.
export function magnetize(el, strength = 0.16) {
  const g = gsap();
  // FlipCard back-face actions and console toolbar tabs must never
  // magnetize: a drifting button differs per card/tab (hovered ones carry
  // GSAP inline transforms, others don't). They keep :hover/:active CSS.
  if (!g || el.dataset.magnet || el.closest?.('.flip-card') || el.classList.contains('secondary-tab')) return;
  el.dataset.magnet = '1';
  const xTo = g.quickTo(el, 'x', { duration: 0.5, ease: 'elastic.out(1, 0.4)' });
  const yTo = g.quickTo(el, 'y', { duration: 0.5, ease: 'elastic.out(1, 0.4)' });
  el.addEventListener('mousemove', (e) => {
    const r = el.getBoundingClientRect();
    xTo((e.clientX - r.left - r.width / 2) * strength);
    yTo((e.clientY - r.top - r.height / 2) * strength);
  });
  el.addEventListener('mouseleave', () => { xTo(0); yTo(0); });
}

// One-time hover polish for persistent chrome (sidebar) — not torn down.
export function initChromeMotion() {
  if (reduce() || !gsap()) return;
  document.querySelectorAll('.nav-item').forEach((el) => magnetize(el, 0.25));
}

// Per-page: an entrance that ALWAYS completes (never scroll-gated, so content
// can never be stranded invisible), a safe scrub parallax (starts at the
// natural position → also never hides anything), and magnetic hover.
// Called after each render; reverts the previous page's context first.
export function initMotion(root) {
  teardownMotion();
  const g = gsap();
  if (reduce() || !g) return;
  const ST = window.ScrollTrigger;
  if (ST) g.registerPlugin(ST);

  pageCtx = g.context(() => {
    // Staggered entrance — a plain tween (no ScrollTrigger gate) that runs to
    // completion on every render, so the glass content is guaranteed visible.
    const items = root.querySelectorAll(
      '.hero-id, .gyro, .console-slot, .deck-telemetry .holo, .token, .labs-catalog, .mini-card, .machine-card, .lab-row, .page-header, .leaderboard-wrapper, .settings-item'
    );
    if (items.length) {
      g.from(items, {
        opacity: 0, y: 34, filter: 'blur(6px)',
        duration: 0.6, ease: 'power3.out', stagger: 0.04, clearProps: 'filter',
      });
    }

    // Depth parallax: sections drift as you scroll. Uses `to` from the natural
    // position, so at any scroll offset the element is only translated, never
    // hidden — safe even if a trigger misbehaves.
    if (ST) {
      root.querySelectorAll('.deck-section[data-depth]').forEach((el) => {
        const depth = parseFloat(el.dataset.depth) || 0.5;
        g.to(el, {
          yPercent: -6 * depth, ease: 'none',
          scrollTrigger: { trigger: el, start: 'top bottom', end: 'bottom top', scrub: 0.6 },
        });
      });
    }

    // Magnetic hover on the tactile elements — except FlipCard back-face
    // actions: a magnetized OPEN CATEGORY button drifts under the cursor
    // (GSAP inline transform), so flipped cards end up with moved buttons
    // while unflipped ones don't. The button keeps its :hover/:active CSS.
    root.querySelectorAll('.hud-btn:not(.zap-category-open), .token, .logout-btn, .start-btn').forEach((el) => magnetize(el));
  }, root);
}

export function teardownMotion() {
  pageCtx?.revert();
  pageCtx = null;
}
