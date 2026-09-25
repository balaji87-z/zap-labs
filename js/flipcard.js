// Vanilla port of the official React Bits FlipCard-JS-CSS interaction model
// (click-to-flip on the Y axis, mouse-only tilt <= 8deg, pointer-tracked
// glare, hoverScale 1.02, keyboard Enter/Space, aria-pressed + inert faces,
// reduced-motion instant swap). The spring runtime (motion) is replaced by a
// CSS transition on .flip-card__rotor because this project has no React or
// build pipeline — deliberately, per project constraints. draggable is
// always off here: this is dashboard navigation, dragging would fight
// scrolling and clicking.
const TILT_MAX = 8;
const HOVER_SCALE = 1.02;
const PERSPECTIVE = 1000;

const reduceMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function paint(card, state) {
  const rotor = card.querySelector('.flip-card__rotor');
  if (!rotor) return;
  if (state.reduce) return; // data-fade CSS owns the swap, no inline transform
  const flip = state.flipped ? 180 : 0;
  rotor.style.transform =
    `perspective(${PERSPECTIVE}px) scale(${state.lift}) ` +
    `rotateX(${state.tx}deg) rotateY(${flip + state.ty}deg)`;
}

function setFlipped(card, state, flipped) {
  state.flipped = flipped;
  card.classList.toggle('is-flipped', flipped);
  card.setAttribute('aria-pressed', String(flipped));
  if (state.reduce) card.setAttribute('data-fade', flipped ? 'back' : 'front');
  const front = card.querySelector('.flip-card__face--front');
  const back = card.querySelector('.flip-card__face--back');
  // Mirror the official component: the hidden face is inert + aria-hidden so
  // its controls (OPEN CATEGORY) leave the tab order until shown.
  if (front) { front.setAttribute('aria-hidden', String(flipped)); front.inert = flipped; }
  if (back) { back.setAttribute('aria-hidden', String(!flipped)); back.inert = !flipped; }
  paint(card, state);
}

function resetTilt(card, state) {
  state.tx = 0; state.ty = 0; state.lift = 1;
  card.style.setProperty('--fc-sheen', '0');
  paint(card, state);
}

// Bind every .flip-card under scope. Idempotent per element (re-renders
// replace markup, so no stale listeners survive).
export function bindFlipCards(scope = document) {
  const reduce = reduceMotion();
  scope.querySelectorAll('.flip-card').forEach((card) => {
    if (card.dataset.fcBound) return;
    card.dataset.fcBound = 'true';
    const state = { flipped: false, tx: 0, ty: 0, lift: 1, reduce };
    setFlipped(card, state, false);
    // Neutralize leftovers from any path (e.g. a magnetic pass that ran
    // before this bind): the OPEN button must never carry GSAP drift, or
    // flipped/hovered cards end up with moved buttons while others don't.
    card.querySelectorAll('.zap-category-open').forEach((btn) => {
      delete btn.dataset.magnet;
      btn.style.transform = '';
      btn.style.translate = '';
    });

    // Click (or tap) anywhere except the inner OPEN CATEGORY button flips.
    card.addEventListener('click', (e) => {
      if (e.target.closest('.zap-category-open')) return;
      setFlipped(card, state, !state.flipped);
    });

    // Keyboard parity with the official onKeyDown: Enter/Space flip, but
    // never when focus sits on the inner button (it handles its own keys).
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('.zap-category-open')) return;
      e.preventDefault();
      if (!e.repeat) setFlipped(card, state, !state.flipped);
    });

    if (reduce) return; // no tilt, no glare, no lift — instant fade only

    // Tilt + glare follow the mouse only (official skips touch too).
    card.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch') return;
      state.lift = HOVER_SCALE;
      paint(card, state);
    });
    card.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = card.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const px = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const py = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      state.tx = (0.5 - py) * 2 * TILT_MAX;
      state.ty = (px - 0.5) * 2 * TILT_MAX;
      card.style.setProperty('--fc-gx', `${px * 100}%`);
      card.style.setProperty('--fc-gy', `${py * 100}%`);
      card.style.setProperty('--fc-sheen', '1');
      paint(card, state);
    });
    card.addEventListener('pointerleave', () => resetTilt(card, state));
  });
}
