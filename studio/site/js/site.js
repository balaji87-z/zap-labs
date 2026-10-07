/* ZapLabs Studio — site runtime (P2). Loads on every marketing page (module,
   head). Responsibilities:
     · Lenis smooth scroll (skipped under prefers-reduced-motion)
     · Barba page visits with the trace-curtain transition + prefetch
     · a11y hooks: scroll reset (or restore on back), focus main, announce title
     · chrome/nav sync after visits (header/footer live OUTSIDE the container)
     · analytics stub window.zsTrack (events on CTAs/submits, P8 wires a sink)
     · delegated behaviors that must survive swaps (accordion, studio curtain)
     · per-page module registry (home/contact init on each visit)
   Editor pages never load this file — the studio app has its own quiet bundle. */
import Lenis from 'lenis';
import barba from '@barba/core';
import prefetch from '@barba/prefetch';
import {
  initTraces, initSplits, initScrambles, initCounters, initMagnetic, initCursor, initMarquees,
} from './motion/index.js';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FINE = () => window.matchMedia('(pointer: fine)').matches;

/* ── analytics ──────────────────────────────────────────────────────────────
   Records events in order for tests/console, pushes a custom event to the
   Cloudflare beacon when one is present, and (P8e) fires a first-party
   beacon of the EVENT NAME ONLY — hrefs/prompts never leave the page.
   Analytics must never break the page, so every step is guarded. */
window.zsTrack = function zsTrack(event, detail) {
  try {
    (window.__zsEvents = window.__zsEvents || []).push({ event, ...detail, at: Date.now() });
    if (window.__cfBeacon && typeof window.__cfBeacon.push === 'function') {
      window.__cfBeacon.push({ event });
    }
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/studio/track',
        new Blob([JSON.stringify({ event })], { type: 'application/json' }));
    }
  } catch (e) { /* analytics must never break the page */ }
};

/* ── trace curtain ──────────────────────────────────────────────────────────
   The signature navigation transition: a copper trace sweeps the screen, the
   dark panel closes behind it, the container swaps under cover, then it opens
   the other way. Transform-only; instant under reduced motion. */
function createCurtain() {
  const el = document.createElement('div');
  el.className = 'zs-curtain';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<span class="panel"></span><span class="line"></span>';
  document.body.appendChild(el);
  const panel = el.querySelector('.panel');
  const line = el.querySelector('.line');
  const gsap = window.gsap;

  const close = () => {
    if (REDUCED()) return Promise.resolve();
    el.classList.add('on');
    if (!gsap) { panel.style.transform = 'scaleX(1)'; return new Promise((r) => setTimeout(r, 240)); }
    return new Promise((done) => {
      gsap.set(panel, { transformOrigin: '0% 50%', scaleX: 0 });
      gsap.set(line, { x: -4, opacity: 1 });
      gsap.timeline({ onComplete: done })
        .to(panel, { scaleX: 1, duration: 0.26, ease: 'power2.inOut' }, 0)
        .to(line, { x: window.innerWidth, duration: 0.26, ease: 'power2.inOut' }, 0);
    });
  };

  const open = () => {
    if (REDUCED()) { el.classList.remove('on'); return Promise.resolve(); }
    if (!gsap) { panel.style.transform = 'scaleX(0)'; el.classList.remove('on'); return Promise.resolve(); }
    return new Promise((done) => {
      gsap.set(panel, { transformOrigin: '100% 50%', scaleX: 1 });
      gsap.set(line, { x: 0, opacity: 0 });
      gsap.timeline({ onComplete: () => { el.classList.remove('on'); done(); } })
        .set(line, { opacity: 1 }, 0)
        .to(panel, { scaleX: 0, duration: 0.3, ease: 'power2.inOut' }, 0)
        .to(line, { x: window.innerWidth, duration: 0.3, ease: 'power2.inOut' }, 0);
    });
  };

  return { close, open };
}

/* ── smooth scroll ────────────────────────────────────────────────────────── */
let lenis = null;
function startLenis() {
  if (REDUCED() || !FINE()) return; // coarse pointers keep native momentum
  try {
    lenis = new Lenis({ duration: 1.05, smoothWheel: true });
    // Native smooth-scroll and Lenis fight over the same scrollTop.
    document.documentElement.style.scrollBehavior = 'auto';
    const raf = (t) => { lenis.raf(t); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
  } catch (e) { lenis = null; }
}

const scrollTo = (y) => {
  if (lenis) lenis.scrollTo(y, { immediate: true, force: true });
  else window.scrollTo({ top: y, left: 0, behavior: 'instant' });
};
/* P5b: page modules (gallery back-to-top) get a smooth variant without
   importing lenis. */
window.zsScrollTo = (y, { smooth } = {}) => {
  if (smooth && lenis) lenis.scrollTo(y);
  else scrollTo(y);
};

/* ── page + motion init ───────────────────────────────────────────────────────
   Element-scoped inits run over a container (first load: document). The custom
   cursor is document-scoped and mounts exactly once. */
const PAGE_MODULES = {
  home: () => import('./pages/home.js'),
  contact: () => import('./pages/contact.js'),
  projects: () => import('./pages/projects.js'),
  project: () => import('./pages/project.js'),
  journal: () => import('./pages/journal.js'),
  article: () => import('./pages/article.js'),
  'trace-width': () => import('./pages/trace-width.js'),
  'voltage-divider': () => import('./pages/voltage-divider.js'),
  'resistor-color': () => import('./pages/resistor-color.js'),
  'led-resistor': () => import('./pages/led-resistor.js'),
  'unit-converter': () => import('./pages/unit-converter.js'),
  'ohms-wheel': () => import('./pages/ohms-wheel.js'),
};

function initMotionIn(root) {
  initTraces(root);
  initSplits(root);
  initScrambles(root);
  initCounters(root);
  initMagnetic(root);
  initMarquees(root);
}

async function initPageIn(root) {
  const page = root.dataset && root.dataset.page;
  const load = page && PAGE_MODULES[page];
  if (load) {
    try {
      const mod = await load();
      if (mod && typeof mod.init === 'function') mod.init(root);
      // Signal that the page module finished init — harnesses (and debugging)
      // can wait for this instead of guessing at import timing.
      if (root.setAttribute) root.setAttribute('data-page-ready', page);
    } catch (e) { console.error('[site] page module failed', page, e); }
  }
}

/* ── nav state (body[data-nav] is not swapped by Barba) ─────────────────────── */
function applyNav(namespace) {
  document.body.dataset.nav = namespace || '';
  document.querySelectorAll('.site-nav .nav-link[data-nav]').forEach((a) => {
    if (a.dataset.nav === namespace) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

/* ── global delegated behaviors (survive container swaps untouched) ─────────── */
function bindDelegates() {
  // In-page anchors (#story, #faq, the skip link, legal TOCs) must scroll, not
  // visit: barba's same-URL test ships disabled, so mark the link prevent-style
  // HERE — this listener runs before barba's (registered later in boot), so the
  // attribute is in place when barba's click handler inspects it.
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (a) a.setAttribute('data-barba-prevent', '');
  });

  // Accordions (FAQ etc.): one open per accordion, aria-driven, no library.
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('.accordion-trigger') : null;
    if (!t) return;
    const open = t.getAttribute('aria-expanded') === 'true';
    const group = t.closest('.accordion');
    if (group) {
      group.querySelectorAll('.accordion-trigger[aria-expanded="true"]').forEach((o) => {
        if (o !== t) o.setAttribute('aria-expanded', 'false');
      });
    }
    t.setAttribute('aria-expanded', String(!open));
  });

  // Analytics: anything marked data-track reports a click with its href.
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-track]') : null;
    if (el) window.zsTrack(el.dataset.track, { href: el.getAttribute('href') || undefined });
  });

  // Studio entry: hard navigation (separate bundle) behind the curtain.
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[data-studio-link]') : null;
    if (!a || e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab etc.
    const href = a.getAttribute('href');
    if (!href || /^(https?:)?\/\//.test(href)) return;
    e.preventDefault();
    window.zsTrack('studio_open', { from: location.pathname });
    curtain.close().then(() => { location.href = href; });
  });
}

/* ── Barba ────────────────────────────────────────────────────────────────── */
const curtain = createCurtain();
const scrollMemory = new Map();
let morphBob = null;       // card-expand overlay (carries the thumbnail)
let morphCurtain = false;  // reduced-motion / missing-data fallback used the curtain

function settleAfterEnter(data) {
  window.ZapChrome?.ribbonOn(false);
  if (lenis) lenis.start();
  applyNav(data.next.namespace);
  const container = data.next.container;
  if (container) {
    initMotionIn(container);
    initPageIn(container);
    // Focus the NEW main directly. getElementById('main') would find the
    // OLD container here — barba removes it after afterEnter, detaching
    // the focus and dropping it on <body>. The container IS the <main>.
    container.focus({ preventScroll: true });
  }
  window.announce?.(document.title);
}

/* Card-expand (P5c v2 delta): gallery thumbnail morphs into the viewer hero.
   A fixed overlay carries the captured SVG from the card's rect to the
   viewer's preview slot (GSAP tween), the page fades in beneath, the live
   canvas replaces the preview when the board JSON lands. Reduced motion or a
   missing capture falls back to the trace curtain. */
function initBarba() {
  if (!document.querySelector('[data-barba="wrapper"]')) return;
  const visited = (url) => scrollMemory.get(url) || 0;

  barba.use(prefetch);
  barba.init({
    transitions: [{
      name: 'card-expand',
      from: { namespace: ['projects'] },
      to: { namespace: ['project'] },
      async leave(data) {
        const exp = window.__zsExpand;
        if (!exp || REDUCED()) {
          morphCurtain = true;
          window.ZapChrome?.ribbonOn(true);
          if (lenis) lenis.stop();
          scrollMemory.set(data.current.url.href, window.scrollY);
          await curtain.close();
          return;
        }
        window.ZapChrome?.ribbonOn(true);
        if (lenis) lenis.stop();
        scrollMemory.set(data.current.url.href, window.scrollY);
        morphBob = document.createElement('div');
        morphBob.className = 'zs-morph';
        morphBob.innerHTML = exp.html;
        Object.assign(morphBob.style, {
          left: `${exp.rect.left}px`, top: `${exp.rect.top}px`,
          width: `${exp.rect.width}px`, height: `${exp.rect.height}px`,
        });
        document.body.appendChild(morphBob);
        document.documentElement.classList.add('zs-expanding');
        await new Promise((r) => setTimeout(r, 90));   // let the fade register
      },
      async enter(data) {
        if (morphCurtain) {
          morphCurtain = false;
          scrollTo(0);
          await curtain.open();
          return;
        }
        const exp = window.__zsExpand;
        const target = data.next.container && data.next.container.querySelector('#pv-preview');
        scrollTo(0);
        if (morphBob && target && exp) {
          target.innerHTML = exp.html;
          target.hidden = false;
          const t = target.getBoundingClientRect();
          await new Promise((resolve) => {
            gsap.to(morphBob, {
              left: t.left, top: t.top, width: t.width, height: t.height,
              duration: 0.46, ease: 'power3.inOut', onComplete: resolve,
            });
          });
          gsap.to(morphBob, { opacity: 0, duration: 0.16, onComplete: () => { morphBob.remove(); morphBob = null; } });
        } else if (morphBob) {
          morphBob.remove(); morphBob = null;
        }
        const container = data.next.container;
        if (container) {
          gsap.set(container, { opacity: 1 });
        }
        document.documentElement.classList.remove('zs-expanding');
      },
      afterEnter(data) {
        window.__zsExpand = null;
        settleAfterEnter(data);
      },
    }, {
      name: 'trace-curtain',
      async leave(data) {
        window.ZapChrome?.ribbonOn(true);
        if (lenis) lenis.stop();
        scrollMemory.set(data.current.url.href, window.scrollY);
        await curtain.close();
      },
      async enter(data) {
        // Container swapped under cover: park the scroll before the reveal
        // (back-nav restores the remembered position instead of the top).
        const y = data.trigger === 'popstate' ? visited(data.next.url.href) : 0;
        scrollTo(y);
        await curtain.open();
      },
      afterEnter: settleAfterEnter,
    }],
  });
}

/* ── boot ─────────────────────────────────────────────────────────────────── */
function boot() {
  startLenis();
  bindDelegates();
  initCursor(document);          // custom cursor: site-only, mounts once
  initMotionIn(document);
  const container = document.querySelector('[data-barba="container"]') || document;
  applyNav(document.body.dataset.nav);
  initPageIn(container);
  initBarba();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
