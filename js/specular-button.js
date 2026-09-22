// Vanilla port of React Bits' SpecularButton (JS + CSS variant) — a WebGL
// specular edge highlight that steers toward the cursor, over any button
// background. Uses the vendored `ogl` build (importmap "ogl"). No React.
//
// attachSpecular(btn, opts) — mounts the fx canvas inside an existing button
// element, wires prop updates + cleanup. Returns a destroy fn. Skips boot
// (leaving the button's CSS look) under reduced motion.
import { Renderer, Program, Mesh, Triangle, Color } from 'ogl';

// Bleed around the button the glow may occupy. The fx layer lives in the
// button's positioned wrapper (see .login-btn-wrap), NOT inside the button —
// overflow:hidden there would chop the bleed and skew the anchor.

const VERT = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uCenter;
uniform vec2 uHalfSize;
uniform vec2 uCursor;
uniform float uCursorMix;
uniform float uRadius;
uniform float uAngle;
uniform float uPx;
uniform vec3 uLineColor;
uniform vec3 uBaseColor;
uniform float uIntensity;
uniform float uShineSize;
uniform float uShineFade;
uniform float uThickness;
uniform float uBaseWidth;

out vec4 fragColor;

float sdRoundedRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float shapeSDF(vec2 p) { return sdRoundedRect(p, uHalfSize, uRadius); }

float gaussianLine(float d, float sigma) {
  float x = d / (sigma + 1e-6);
  float k = mix(1.0, 1.6, smoothstep(0.0, 1.5, x));
  return exp(-k * x * x);
}

void main() {
  vec2 p = gl_FragCoord.xy - uCenter;
  float d = shapeSDF(p);
  vec2 L = vec2(cos(uAngle), sin(uAngle));

  float base = (1.0 - smoothstep(0.0, uBaseWidth, abs(d))) * 0.45;

  vec2 nEll = normalize(p / (uHalfSize * uHalfSize) + 1e-6);
  float phi = acos(clamp(abs(dot(nEll, L)), 0.0, 1.0));
  float rim = 1.0 - smoothstep(uShineSize - uShineFade, uShineSize + uShineFade + 1e-4, phi);
  float line = gaussianLine(d, uThickness);
  float edgeClamp = 1.0 - smoothstep(0.5 * uPx, 3.0 * uPx, abs(d));
  float hi = line * rim * edgeClamp * uIntensity;
  // Cursor pool: concentrate the streak around the pointer so it tracks
  // instead of sitting on the diagonal. uCursor is button-space device px.
  float cd = length(p - uCursor);
  float sig = 150.0 * uPx;
  hi *= mix(1.0, exp(-cd * cd / (2.0 * sig * sig)), uCursorMix);

  vec3 col = uBaseColor * base + uLineColor * hi;
  float a = clamp(base + hi, 0.0, 1.0);
  fragColor = vec4(col, a);
}
`;

const DEFAULTS = {
  radius: 5,
  lineColor: '#ffffff',
  baseColor: '#052e1b',
  intensity: 1.1,
  shineSize: 10,
  shineFade: 40,
  thickness: 1,
  speed: 0.35,
  followMouse: true,
  proximity: 250,
  autoAnimate: false,
};

export function attachSpecular(btn, props = {}) {
  const config = { ...DEFAULTS, ...props };
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {};

  const fx = document.createElement('span');
  fx.className = 'specular-button__fx';
  fx.setAttribute('aria-hidden', 'true');
  // Host is the positioned wrapper when present (see .login-btn-wrap): the
  // button itself clips overflow for its sheen sweep, which would chop this
  // layer's bleed and skew its anchor.
  const host = btn.closest('.login-btn-wrap') || btn;
  host.appendChild(fx);

  const dpr = window.devicePixelRatio || 1;
  const renderer = new Renderer({ alpha: true, premultipliedAlpha: true, antialias: true, dpr });
  const gl = renderer.gl;
  gl.clearColor(0, 0, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const geometry = new Triangle(gl);
  if (geometry.attributes.uv) delete geometry.attributes.uv;

  const program = new Program(gl, {
    vertex: VERT,
    fragment: FRAG,
    uniforms: {
      uCenter: { value: [0, 0] },
      uHalfSize: { value: [1, 1] },
      uCursor: { value: [99999, 99999] },
      uCursorMix: { value: 0 },
      uRadius: { value: 0 },
      uAngle: { value: 2.4 },
      uPx: { value: dpr },
      uLineColor: { value: [1, 1, 1] },
      uBaseColor: { value: [0.32, 0.32, 0.32] },
      uIntensity: { value: 1 },
      uShineSize: { value: 0.17 },
      uShineFade: { value: 0.7 },
      uThickness: { value: 1 },
      uBaseWidth: { value: dpr },
    },
  });

  const mesh = new Mesh(gl, { geometry, program });
  fx.appendChild(gl.canvas);

  const BLEED = 24;
  const sizeRef = { w: 1, h: 1 };
  let geomRect = null;
  const resize = () => {
    // Canvas covers button + bleed; the SDF rim is drawn for the button rect
    // centered in it. Host box == button box (margin lives on the host), so
    // centers coincide exactly — no drift, no uneven clipping (host clips
    // nothing).
    const rect = btn.getBoundingClientRect();
    geomRect = rect;
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    sizeRef.w = w;
    sizeRef.h = h;
    renderer.setSize(w + BLEED * 2, h + BLEED * 2);
    program.uniforms.uCenter.value = [(w / 2 + BLEED) * dpr, (h / 2 + BLEED) * dpr];
    program.uniforms.uHalfSize.value = [(w / 2) * dpr, (h / 2) * dpr];
  };
  const onScroll = () => { geomRect = btn.getBoundingClientRect(); };
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  const ro = new ResizeObserver(resize);
  ro.observe(btn);
  resize();

  let pointerAngle = null;
  let proximityT = 0;
  let lastClientX = -99999;
  let lastClientY = -99999;
  const onPointerMove = (e) => {
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    const rect = btn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = Math.max(rect.left - e.clientX, 0, e.clientX - rect.right);
    const dy = Math.max(rect.top - e.clientY, 0, e.clientY - rect.bottom);
    const dist = Math.hypot(dx, dy);
    // Aim the light from the button center straight at the cursor (GL y-up
    // via the flipped term), inside or outside: the bright spot lands where
    // the pointer is instead of sitting on a fixed diagonal.
    pointerAngle = Math.atan2(cy - e.clientY, e.clientX - cx);
    const t = Math.max(0, 1 - dist / Math.max(config.proximity, 1));
    proximityT = t * t * (3 - 2 * t);
  };
  window.addEventListener('pointermove', onPointerMove);

  let angle = 2.4;
  let idleAngle = 2.4;
  let bright = 0;
  let cursorMix = 0;
  let cursorLX = 99999;
  let cursorLY = 99999;
  let last = performance.now();
  let raf = 0;
  let alive = true;

  const lineC = new Color();
  const baseC = new Color();

  // TEMP-DEBUG (remove before commit): expose live state for verification.

  const update = (now) => {
    if (!alive) return;
    raf = requestAnimationFrame(update);
    if (document.hidden) return;
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    idleAngle += config.speed * dt;
    const steer = config.followMouse && pointerAngle != null && (!config.autoAnimate || proximityT > 0);
    const target = steer ? pointerAngle : idleAngle;
    const diff = ((target - angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    angle += diff * (1 - Math.exp(-dt * 7));

    const brightTarget = config.autoAnimate ? 1 : proximityT;
    bright += (brightTarget - bright) * (1 - Math.exp(-dt * 8));

    // Track the cursor relative to the button center in device px (GL y-up).
    // Center-relative math is bleed-independent; geomRect is cached
    // (resize/scroll) — no layout read per frame.
    const crect = geomRect || { left: 0, top: 0, width: sizeRef.w, height: sizeRef.h };
    const cxp = (lastClientX - crect.left - crect.width / 2) * dpr;
    const cyp = (crect.height / 2 - (lastClientY - crect.top)) * dpr;
    cursorLX += (cxp - cursorLX) * (1 - Math.exp(-dt * 10));
    cursorLY += (cyp - cursorLY) * (1 - Math.exp(-dt * 10));
    const mixTarget = config.autoAnimate ? 0 : proximityT;
    cursorMix += (mixTarget - cursorMix) * (1 - Math.exp(-dt * 8));

    lineC.set(config.lineColor);
    baseC.set(config.baseColor);
    program.uniforms.uAngle.value = angle;
    program.uniforms.uRadius.value = Math.min(config.radius, Math.min(sizeRef.w, sizeRef.h) / 2) * dpr;
    program.uniforms.uLineColor.value = [lineC.r, lineC.g, lineC.b];
    program.uniforms.uBaseColor.value = [baseC.r, baseC.g, baseC.b];
    program.uniforms.uIntensity.value = config.intensity * bright;
    program.uniforms.uCursor.value = [cursorLX, cursorLY];
    program.uniforms.uCursorMix.value = cursorMix;
    program.uniforms.uShineSize.value = (config.shineSize * Math.PI) / 180;
    program.uniforms.uShineFade.value = (config.shineFade * Math.PI) / 180;
    program.uniforms.uThickness.value = config.thickness * dpr;
    renderer.render({ scene: mesh });
  };
  raf = requestAnimationFrame(update);

  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    ro.disconnect();
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('scroll', onScroll, { capture: true });
    if (gl.canvas.parentNode === fx) fx.removeChild(gl.canvas);
    fx.remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
}
