// Vanilla port of React Bits' StrokeText (JS + CSS variant) — SVG glyph
// outlines that draw on via stroke-dashoffset, then flood with fill (wipe),
// driven by GSAP (vendored). No React.
//
// mountStrokeText(container, opts) — replaces container content with the
// animated wordmark. Returns a destroy fn. Respects reduced motion (jumps to
// end state) and degrades to static filled text when GSAP is unavailable.
const DEFAULTS = {
  text: 'Draw Attention',
  strokeColor: '#44FF82',
  fillColor: '#F8FAFC',
  strokeWidth: 1.4,
  drawDuration: 1.6,
  fillDelay: 0.2,
  stagger: 0.05,
  ease: 'power2.out',
  fillMode: 'wipe',
  fontSize: 128,
  fontWeight: 800,
  letterSpacing: -4,
  reverse: false,
};

let uidCounter = 0;

export function mountStrokeText(container, props = {}) {
  const config = { ...DEFAULTS, ...props };
  const {
    text, strokeColor, fillColor, strokeWidth, drawDuration, fillDelay,
    stagger, ease, fillMode, fontSize, fontWeight, letterSpacing, reverse,
  } = config;
  const chars = Array.from(String(text ?? ''));
  const dash = Math.max(fontSize * 7, 200);
  const wipeId = `stroke-text-wipe-${++uidCounter}`;
  let destroyed = false;
  let timeline = null;
  let boxW = 0;

  container.setAttribute('aria-hidden', 'true');

  const root = document.createElement('span');
  root.className = 'stroke-text';
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.classList.add('stroke-text__svg');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('aria-hidden', 'true');

  const fontStyle = `font-size:${fontSize}px;font-weight:${fontWeight};letter-spacing:${letterSpacing}px;`;

  const strokeText = document.createElementNS(svgNS, 'text');
  strokeText.classList.add('stroke-text__stroke');
  strokeText.setAttribute('x', '0');
  strokeText.setAttribute('y', '0');
  strokeText.setAttribute('fill', 'none');
  strokeText.setAttribute('stroke', strokeColor);
  strokeText.setAttribute('stroke-width', strokeWidth);
  strokeText.setAttribute('stroke-linejoin', 'round');
  strokeText.setAttribute('stroke-linecap', 'round');
  strokeText.setAttribute('style', fontStyle);

  const fillText = document.createElementNS(svgNS, 'text');
  fillText.classList.add('stroke-text__fill');
  fillText.setAttribute('x', '0');
  fillText.setAttribute('y', '0');
  fillText.setAttribute('fill', fillColor);
  fillText.setAttribute('stroke', 'none');
  fillText.setAttribute('style', fontStyle);

  chars.forEach((char, i) => {
    const s = document.createElementNS(svgNS, 'tspan');
    s.setAttribute('data-stroke-char', '');
    s.textContent = char === ' ' ? '\u00A0' : char;
    strokeText.appendChild(s);
    const f = document.createElementNS(svgNS, 'tspan');
    f.setAttribute('data-fill-char', '');
    f.textContent = char === ' ' ? '\u00A0' : char;
    fillText.appendChild(f);
    void i;
  });

  svg.appendChild(strokeText);
  svg.appendChild(fillText);

  // Wipe clip (fill mode): revealed left-to-right after the draw.
  let wipeRect = null;
  const defs = document.createElementNS(svgNS, 'defs');
  const clipPath = document.createElementNS(svgNS, 'clipPath');
  clipPath.setAttribute('id', wipeId);
  clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
  wipeRect = document.createElementNS(svgNS, 'rect');
  wipeRect.setAttribute('width', '0');
  clipPath.appendChild(wipeRect);
  defs.appendChild(clipPath);
  svg.appendChild(defs);

  root.appendChild(svg);
  container.appendChild(root);

  const strokes = [...root.querySelectorAll('[data-stroke-char]')];
  const fills = [...root.querySelectorAll('[data-fill-char]')];
  const staggerConfig = reverse ? { each: stagger, from: 'end' } : stagger;

  const measure = () => {
    let bbox;
    try {
      bbox = strokeText.getBBox();
    } catch (_) {
      return;
    }
    if (!bbox || !bbox.width) return;
    const pad = Math.max(Number(strokeWidth) || 1, fontSize * 0.1);
    boxW = bbox.width + pad * 2;
    // Fit the measured glyphs to the container width instead of stretching
    // each line across it (a 3-letter word would otherwise blow up).
    const avail = container.clientWidth || bbox.width;
    const fit = Math.min(1, avail / bbox.width);
    svg.style.width = `${Math.round(bbox.width * fit)}px`;
    svg.style.height = 'auto';
    svg.setAttribute(
      'viewBox',
      `${bbox.x - pad} ${bbox.y - pad} ${bbox.width + pad * 2} ${bbox.height + pad * 2}`,
    );
    wipeRect.setAttribute('x', String(bbox.x - pad));
    wipeRect.setAttribute('y', String(bbox.y - pad));
    wipeRect.setAttribute('height', String(bbox.height + pad * 2));
    fillText.setAttribute('clip-path', `url(#${wipeId})`);
  };

  const setEnd = () => {
    strokes.forEach((el) => {
      el.style.strokeDasharray = String(dash);
      el.style.strokeDashoffset = '0';
    });
    fills.forEach((el) => { el.style.opacity = fillMode === 'none' ? '0' : '1'; });
    if (fillMode === 'wipe') wipeRect.setAttribute('width', String(boxW));
  };

  const play = () => {
    if (destroyed || !window.gsap) {
      setEnd();
      return;
    }
    const fillDuration = Math.max(0.4, drawDuration * 0.5);
    strokes.forEach((el) => {
      el.style.strokeDasharray = String(dash);
      el.style.strokeDashoffset = String(dash);
    });
    fills.forEach((el) => { el.style.opacity = fillMode === 'wipe' ? '1' : '0'; });
    wipeRect.setAttribute('width', '0');
    const tl = window.gsap.timeline({ paused: true, defaults: { overwrite: 'auto' } });
    tl.to(strokes, { strokeDashoffset: 0, duration: drawDuration, ease, stagger: staggerConfig }, 0);
    if (fillMode === 'wipe') {
      tl.to(
        wipeRect,
        { attr: { width: boxW }, duration: fillDuration, ease: 'power2.inOut' },
        drawDuration + fillDelay,
      );
    } else if (fillMode !== 'none') {
      tl.to(fills, { opacity: 1, duration: fillDuration, ease: 'power2.out', stagger: staggerConfig }, drawDuration + fillDelay);
    }
    timeline = tl;
    tl.play(0);
  };

  measure();
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => { if (!destroyed) measure(); }).catch(() => {});
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced) setEnd();
  else play();

  return () => {
    destroyed = true;
    timeline?.kill();
    root.remove();
  };
}
