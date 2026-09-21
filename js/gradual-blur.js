// Vanilla port of React Bits' GradualBlur (JS + CSS variant) — same layered
// backdrop-filter math, no React, no dependencies (the original imports none).
// Mounts N stacked blur layers with gradient masks for a smooth edge fade.
//
// mountGradualBlur(container, opts) — container is positioned by the caller
// (or use target:'page' for a fixed page-level fade). Returns a destroy fn.
export const CURVE_FUNCTIONS = {
  linear: (p) => p,
  bezier: (p) => p * p * (3 - 2 * p),
  'ease-in': (p) => p * p,
  'ease-out': (p) => 1 - Math.pow(1 - p, 2),
  'ease-in-out': (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2),
};

export const PRESETS = {
  top: { position: 'top', height: '6rem' },
  bottom: { position: 'bottom', height: '6rem' },
  left: { position: 'left', height: '6rem' },
  right: { position: 'right', height: '6rem' },
  subtle: { height: '4rem', strength: 1, opacity: 0.8, divCount: 3 },
  intense: { height: '10rem', strength: 4, divCount: 8, exponential: true },
  smooth: { height: '8rem', curve: 'bezier', divCount: 10 },
  sharp: { height: '5rem', curve: 'linear', divCount: 4 },
  header: { position: 'top', height: '8rem', curve: 'ease-out' },
  footer: { position: 'bottom', height: '8rem', curve: 'ease-out' },
  sidebar: { position: 'left', height: '6rem', strength: 2.5 },
  'page-header': { position: 'top', height: '10rem', target: 'page', strength: 3 },
  'page-footer': { position: 'bottom', height: '10rem', target: 'page', strength: 3 },
};

const DEFAULTS = {
  position: 'bottom',
  strength: 2,
  height: '6rem',
  divCount: 5,
  exponential: false,
  zIndex: 1000,
  opacity: 1,
  curve: 'linear',
  target: 'parent',
  className: '',
};

const GRADIENT_DIR = { top: 'to top', bottom: 'to bottom', left: 'to left', right: 'to right' };

// Pure layer math (exported for unit tests): [{ blurRem, mask }]
export function computeLayers({ divCount, strength, curve = 'linear', exponential = false, position = 'bottom' }) {
  const curveFunc = CURVE_FUNCTIONS[curve] || CURVE_FUNCTIONS.linear;
  const increment = 100 / divCount;
  const direction = GRADIENT_DIR[position] || 'to bottom';
  const layers = [];
  for (let i = 1; i <= divCount; i++) {
    const progress = curveFunc(i / divCount);
    const blurValue = exponential
      ? Math.pow(2, progress * 4) * 0.0625 * strength
      : 0.0625 * (progress * divCount + 1) * strength;
    const p1 = Math.round((increment * i - increment) * 10) / 10;
    const p2 = Math.round(increment * i * 10) / 10;
    const p3 = Math.round((increment * i + increment) * 10) / 10;
    const p4 = Math.round((increment * i + increment * 2) * 10) / 10;
    let gradient = `transparent ${p1}%, black ${p2}%`;
    if (p3 <= 100) gradient += `, black ${p3}%`;
    if (p4 <= 100) gradient += `, transparent ${p4}%`;
    layers.push({ blurRem: Number(blurValue.toFixed(3)), mask: `linear-gradient(${direction}, ${gradient})` });
  }
  return layers;
}

export function mountGradualBlur(container, props = {}) {
  const preset = props.preset && PRESETS[props.preset] ? PRESETS[props.preset] : {};
  const config = { ...DEFAULTS, ...preset, ...props };
  const isVertical = ['top', 'bottom'].includes(config.position);
  const isPage = config.target === 'page';

  const root = document.createElement('div');
  root.className = `gradual-blur ${isPage ? 'gradual-blur-page' : 'gradual-blur-parent'}${config.className ? ` ${config.className}` : ''}`;
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, {
    position: isPage ? 'fixed' : 'absolute',
    pointerEvents: 'none',
    zIndex: String(isPage ? config.zIndex + 100 : config.zIndex),
  });
  if (isVertical) {
    Object.assign(root.style, {
      height: config.height, width: config.width || '100%',
      left: '0', right: '0', [config.position]: '0',
    });
  } else {
    Object.assign(root.style, {
      width: config.width || config.height, height: '100%',
      top: '0', bottom: '0', [config.position]: '0',
    });
  }

  const inner = document.createElement('div');
  inner.className = 'gradual-blur-inner';
  for (const layer of computeLayers(config)) {
    const div = document.createElement('div');
    Object.assign(div.style, {
      position: 'absolute', inset: '0',
      maskImage: layer.mask,
      WebkitMaskImage: layer.mask,
      backdropFilter: `blur(${layer.blurRem}rem)`,
      WebkitBackdropFilter: `blur(${layer.blurRem}rem)`,
      opacity: String(config.opacity),
    });
    inner.appendChild(div);
  }
  root.appendChild(inner);
  container.appendChild(root);
  return () => root.remove();
}
