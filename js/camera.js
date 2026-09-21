// Mouse look-around input layer. Provides smoothed yaw/pitch offsets
// that the main render loop (in DeckScene) applies on top of the
// scroll-driven camera orientation. Also writes CSS custom properties
// to body for the HTML-layer parallax effects (.camera perspective).
//
// Owns NO render loop of its own: DeckScene.loop() calls update() once per
// frame, so the whole scene runs on a single consolidated rAF. start()/stop()
// only manage the mouse listener.

const MOUSE_DAMPING = 0.08;
const MAX_YAW = 0.15;
const MAX_PITCH = 0.08;

export class SceneCamera {
  constructor({ sensitivity = 1 } = {}) {
    this.sensitivity = sensitivity;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.target = { x: 0, y: 0 };
    this.current = { x: 0, y: 0 };
    this.yaw = 0;
    this.pitch = 0;
    this.running = false;

    this.onMouseMove = (e) => {
      this.target.x = (e.clientX / window.innerWidth - 0.5) * 2;
      this.target.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
  }

  start() {
    if (this.reduced || this.running) return;
    this.running = true;
    window.addEventListener('mousemove', this.onMouseMove, { passive: true });
  }

  stop() {
    this.running = false;
    window.removeEventListener('mousemove', this.onMouseMove);
  }

  // One frame of damping. Called by DeckScene.loop() — not self-scheduled.
  update() {
    if (!this.running) return;
    const t = this.target, c = this.current;
    c.x += (t.x - c.x) * MOUSE_DAMPING;
    c.y += (t.y - c.y) * MOUSE_DAMPING;
    this.yaw = c.x * MAX_YAW * this.sensitivity;
    this.pitch = c.y * MAX_PITCH * this.sensitivity;

    // At rest the values settle: skip the DOM write entirely so no descendant
    // style recalc happens. yaw/pitch stay live for the render loops above.
    if (Math.abs(c.x - (this._lx || 0)) < 0.0005 && Math.abs(c.y - (this._ly || 0)) < 0.0005) return;
    this._lx = c.x; this._ly = c.y;
    const s = document.body.style;
    s.setProperty('--camRX', `${(c.y * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camRY', `${(c.x * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camN', c.x.toFixed(3));
    s.setProperty('--camPX', `${(50 + c.x * 12).toFixed(2)}%`);
    s.setProperty('--camPY', `${(50 + c.y * 12).toFixed(2)}%`);
  }
}
