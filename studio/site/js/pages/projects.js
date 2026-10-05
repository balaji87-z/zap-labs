/* Projects gallery (P5b §7.2) — search + hash-chip multi-select + Reset,
   CSS-grid masonry (3/2/1), promo card every ~12, back-to-top, infinite
   scroll with a Load-more affordance, dotLottie empty state.

   Data: GET /api/studio/public/projects (server filters by q/tags — AND).
   Filtering is keyed-reconciled in the DOM so surviving cards morph to their
   new spots with GSAP Flip; fresh batches rise in with motion-mini springs.
   Both collapse to instant under prefers-reduced-motion. Barba re-inits this
   module on every visit, so init() is idempotent per container. */
import { animate } from 'motion/mini';
import { SYMBOLS, symbolFor, miniScale } from '../viewer/schematic.mjs';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ROW_PX = 8;          // matches .proj-grid grid-auto-rows
const GAP_PX = 20;         // matches .proj-grid gap
const PAGE = 24;           // gallery page size (server caps at 48)
const PROMO_EVERY = 12;

/* Deterministic motif hash (mirrors the app's DesignThumb seeding). */
function hashString(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
const TW = 120; const TH = 76; const TPAD = 10;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RELTIME = (iso) => {
  const d = new Date(iso).getTime();
  if (!Number.isFinite(d)) return 'some time ago';
  const mins = Math.max(1, Math.round((Date.now() - d) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h}h ago`;
  const days = Math.round(h / 24);
  if (days < 60) return `${days}d ago`;
  return `${Math.round(days / 30)}mo ago`;
};

/* DesignThumb port: placed comps as pads + net polylines over a 120×76 sheet;
   empty designs get the deterministic copper-trace motif. */
function thumbSVG(card) {
  const comps = card.thumb?.components || [];
  const nets = card.thumb?.nets || [];
  let inner = '';
  if (comps.length) {
    const xs = comps.map((c) => c.x); const ys = comps.map((c) => c.y);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    const spanX = maxX - minX; const spanY = maxY - minY;
    const s = (x, y) => ({
      x: spanX < 1 ? TW / 2 : TPAD + ((x - minX) / spanX) * (TW - TPAD * 2),
      y: spanY < 1 ? TH / 2 : TPAD + ((y - minY) / spanY) * (TH - TPAD * 2),
    });
    const byId = new Map(comps.map((c) => [c.id, c]));
    nets.forEach((n) => {
      const pts = (n.connections || []).map((cn) => byId.get(cn.componentId)).filter(Boolean)
        .map((c) => s(c.x, c.y));
      for (let k = 1; k < pts.length; k++) {
        inner += `<line class="thumb-net" x1="${pts[k - 1].x.toFixed(1)}" y1="${pts[k - 1].y.toFixed(1)}" x2="${pts[k].x.toFixed(1)}" y2="${pts[k].y.toFixed(1)}"/>`;
      }
    });
    comps.forEach((c) => {
      const p = s(c.x, c.y);
      const symId = symbolFor(c);
      const def = SYMBOLS[symId] || SYMBOLS.generic;
      const sc = miniScale(symId, 26);
      const rot = Number(c.rotation) || 0;
      inner += `<g class="thumb-sym" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${rot}) scale(${sc.toFixed(3)})">`
        + def.paths.map((pt) => `<path d="${pt.d}" class="${pt.fill ? 'thumb-sym-fill' : 'thumb-sym-line'}"/>`).join('')
        + '</g>';
    });
  } else {
    const h = hashString(card.id || card.name);
    [0, 1, 2].forEach((i) => {
      const bendY = TPAD + 10 + i * 14 + ((h >> (i * 5)) % 7);
      const mid = 60 + ((h >> (i * 7)) % 14);
      const endY = bendY + ((h >> (i * 3)) % 9) - 4;
      inner += `<g class="thumb-empty-run"><circle class="thumb-pad" cx="${TPAD - 3}" cy="${bendY}" r="2.2"/>`
        + `<path class="thumb-net" d="M ${TPAD - 3} ${bendY} H ${mid} L ${TW - TPAD + 3} ${endY}"/>`
        + `<circle class="thumb-pad" cx="${TW - TPAD + 3}" cy="${endY}" r="2.2"/></g>`;
    });
  }
  return `<svg class="thumb" viewBox="0 0 ${TW} ${TH}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Board layout preview">${inner}</svg>`;
}

function cardEl(p) {
  const el = document.createElement('article');
  el.className = 'gcard';
  el.dataset.cardId = p.id;
  const tags = (p.tags || []).slice(0, 4)
    .map((t) => `<span class="gcard-tag mono">#${esc(t)}</span>`).join('');
  el.innerHTML = `
    <a class="gcard-link" href="/projects/${encodeURIComponent(p.id)}" data-track="gallery_card_open" data-name="${esc(p.name)}">
      <span class="gcard-thumb">${thumbSVG(p)}</span>
      <span class="gcard-body">
        <span class="gcard-name">${esc(p.name)}</span>
        ${p.description ? `<span class="gcard-desc">${esc(p.description)}</span>` : ''}
        <span class="gcard-stats mono">${esc(p.targetPlatform)} · ${p.stats.parts} part${p.stats.parts === 1 ? '' : 's'} · ${p.stats.nets} net${p.stats.nets === 1 ? '' : 's'} · rev ${p.revision} · ${RELTIME(p.updatedAt)}</span>
        ${tags ? `<span class="gcard-tags">${tags}</span>` : ''}
      </span>
      <span class="gcard-cta" aria-hidden="true">Open board →</span>
    </a>`;
  return el;
}

function promoEl(i) {
  const el = document.createElement('article');
  el.className = 'gcard gcard-promo';
  el.dataset.cardId = `promo-${i}`;
  el.innerHTML = `
    <a class="gcard-link" href="/app/new" data-studio-link data-barba-prevent data-track="gallery_promo">
      <span class="gcard-body">
        <span class="gcard-promo-mark" aria-hidden="true">
          <svg viewBox="0 0 100 100"><rect x="4" y="4" width="92" height="92" rx="22" fill="currentColor" opacity=".12"/><path d="M30 30 h40 l-26 40 h26" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <span class="gcard-name">Your board could sit here.</span>
        <span class="gcard-desc">Describe it in plain language — the agent drafts the schematic while you steer.</span>
      </span>
      <span class="gcard-cta">Open the studio →</span>
    </a>`;
  return el;
}

export function init(container) {
  if (container.dataset.mounted) return;
  container.dataset.mounted = '1';

  const grid = container.querySelector('#proj-grid');
  const chipsEl = container.querySelector('#proj-chips');
  const qEl = container.querySelector('#proj-q');
  const resetBtn = container.querySelector('#proj-reset');
  const countEl = container.querySelector('#proj-count');
  const moreBtn = container.querySelector('#proj-more');
  const sentinel = container.querySelector('#proj-sentinel');
  const emptyEl = container.querySelector('#proj-empty');
  const emptyTagsEl = container.querySelector('#proj-empty-tags');
  const emptyReset = container.querySelector('#proj-empty-reset');
  const emptyAnim = container.querySelector('#proj-empty-anim');
  const topBtn = container.querySelector('#proj-top');

  const state = {
    q: '', tags: new Set(), offset: 0, total: 0, hasMore: false,
    loading: false, popular: [], lottie: null, err: false, cards: [],
  };

  /* Deep links: /projects.html?tag=led&q=dht */
  try {
    const sp = new URLSearchParams(location.search);
    if (sp.get('q')) qEl.value = sp.get('q');
    state.q = qEl.value.trim().toLowerCase();
    (sp.get('tag') || '').split(',').forEach((t) => { if (/^[a-z0-9-]{1,24}$/.test(t)) state.tags.add(t); });
  } catch { /* search params are optional */ }

  if (window.gsap && window.Flip) gsap.registerPlugin(window.Flip);

  /* ── rendering ── */
  const relayout = (() => {
    let raf = 0;
    const calc = () => {
      raf = 0;
      grid.querySelectorAll('.gcard').forEach((el) => {
        if (el.style.display === 'none') return;
        // scrollHeight = natural content height even while the previous span
        // clips the card (overflow:hidden); offsetHeight would be the already-
        // shrunken grid-area height and the span would ratchet to nothing.
        const h = el.scrollHeight;
        el.style.gridRowEnd = `span ${Math.max(1, Math.ceil((h + GAP_PX) / (ROW_PX + GAP_PX)))}`;
      });
    };
    return () => { if (!raf) raf = requestAnimationFrame(calc); };
  })();

  function orderNodes(ids) {
    // Interleave a promo tile after every PROMO_EVERY cards.
    const out = [];
    let promoCount = 0;
    ids.forEach((id, i) => {
      if (i > 0 && i % PROMO_EVERY === 0) { promoCount += 1; out.push(`promo-${promoCount}`); }
      out.push(id);
    });
    return out;
  }

  function renderChips() {
    const mk = (host) => {
      host.innerHTML = '';
      state.popular.forEach(({ tag, count }) => {
        const on = state.tags.has(tag);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `chip chip-filter${on ? ' chip-on' : ''}`;
        b.setAttribute('aria-pressed', String(on));
        b.innerHTML = `<span class="chip-hash" aria-hidden="true">#</span>${esc(tag)} <span class="chip-count" aria-hidden="true">${count}</span>`;
        b.addEventListener('click', () => {
          if (state.tags.has(tag)) state.tags.delete(tag); else state.tags.add(tag);
          if (!REDUCED() && window.gsap) animate(b, { scale: [1, 0.9, 1] }, { type: 'spring', stiffness: 520, damping: 18 });
          applyFilters(true);
        });
        host.appendChild(b);
      });
      resetBtn.hidden = !(state.q || state.tags.size);
    };
    mk(chipsEl);
    mk(emptyTagsEl);
  }

  function renderChips() {
    const mk = (host) => {
      host.innerHTML = '';
      state.popular.forEach(({ tag, count }) => {
        const on = state.tags.has(tag);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `chip chip-filter${on ? ' chip-on' : ''}`;
        b.setAttribute('aria-pressed', String(on));
        b.innerHTML = `<span class="chip-hash" aria-hidden="true">#</span>${esc(tag)} <span class="chip-count" aria-hidden="true">${count}</span>`;
        b.addEventListener('click', () => {
          if (state.tags.has(tag)) state.tags.delete(tag); else state.tags.add(tag);
          if (!REDUCED() && window.gsap) animate(b, { scale: [1, 0.9, 1] }, { type: 'spring', stiffness: 520, damping: 18 });
          applyFilters();
        });
        host.appendChild(b);
      });
      resetBtn.hidden = !(state.q || state.tags.size);
    };
    mk(chipsEl);
    mk(emptyTagsEl);
  }

  function reconcile(projects, { animateReveal }) {
    const wanted = orderNodes(projects.map((p) => p.id));
    const wantedSet = new Set(wanted);
    const flipOn = window.gsap && window.Flip && !REDUCED();
    const els = Array.from(grid.querySelectorAll('.gcard'));
    const stateFlip = flipOn && els.length ? window.Flip.getState(els) : null;
    const byId = new Map(els.map((el) => [el.dataset.cardId, el]));
    const fresh = [];
    // Order: walk wanted ids, append (reorders trailing), reuse by id.
    wanted.forEach((id) => {
      let el = byId.get(id);
      if (!el) {
        el = id.startsWith('promo-') ? promoEl(id.slice(6)) : cardEl(projects.find((p) => p.id === id));
        if (!el) return;
        fresh.push(el);
      }
      el.style.display = '';
      grid.appendChild(el);
    });
    els.forEach((el) => { if (!wantedSet.has(el.dataset.cardId)) el.style.display = 'none'; });
    relayout();
    if (stateFlip) {
      window.Flip.from(stateFlip, {
        targets: Array.from(grid.querySelectorAll('.gcard')),
        duration: 0.45, ease: 'power2.inOut', absolute: true, scale: false,
        onEnter: (nodes) => gsap.fromTo(nodes, { opacity: 0, scale: 0.94, y: 12 }, { opacity: 1, scale: 1, y: 0, duration: 0.4, ease: 'power2.out' }),
        onLeave: (nodes) => gsap.to(nodes, { opacity: 0, scale: 0.94, duration: 0.28 }),
      });
    } else if (animateReveal && fresh.length && !REDUCED()) {
      // mini has no stagger() export — per-index delay is the same thing.
      fresh.forEach((el, i) => animate(el,
        { opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0)'] },
        { duration: 0.35, delay: i * 0.05, easing: 'ease-out' }));
    }
    relayout();
  }

  /* ── data ── */
  async function loadPage({ reset } = {}) {
    if (state.loading) return;
    state.loading = true;
    state.err = false;
    moreBtn.disabled = true;
    if (reset) state.offset = 0;
    try {
      const qs = new URLSearchParams();
      if (state.q) qs.set('q', state.q);
      if (state.tags.size) qs.set('tags', [...state.tags].join(','));
      qs.set('offset', String(state.offset));
      qs.set('limit', String(PAGE));
      const r = await fetch(`/api/studio/public/projects?${qs}`, { credentials: 'same-origin' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);

      state.popular = d.tags || [];
      state.total = d.total;
      state.hasMore = d.hasMore;
      state.offset = d.offset + d.projects.length;
      state.empty = d.total === 0;
      state.cards = reset ? d.projects : state.cards.concat(d.projects);

      emptyEl.hidden = !state.empty;
      grid.style.display = state.empty ? 'none' : '';
      moreBtn.hidden = state.empty || !state.hasMore;
      countEl.textContent = state.empty
        ? ''
        : `${d.total} board${d.total === 1 ? '' : 's'}${state.tags.size ? ` · ${[...state.tags].map((t) => `#${t}`).join(' ')}` : ''}${state.q ? ` · “${state.q}”` : ''}`;

      renderChips();
      if (!state.empty) reconcile(state.cards, { animateReveal: true });
      if (state.empty) showEmpty();
    } catch (e) {
      state.err = true;
      countEl.textContent = 'Couldn’t load boards — check your connection.';
      moreBtn.hidden = false;
      moreBtn.disabled = false;
      moreBtn.textContent = 'Retry';
    } finally {
      state.loading = false;
      if (!state.err) { moreBtn.disabled = false; moreBtn.textContent = 'Load more boards'; }
    }
  }

  function applyFilters() {
    state.q = qEl.value.trim().toLowerCase();
    window.zsTrack('gallery_filter', { q: state.q || undefined, tags: [...state.tags].join(',') || undefined });
    loadPage({ reset: true });
  }

  /* Lazy dotLottie: player + hand-authored loop, only when the empty state
     first shows. Reduced motion freezes on the fully-drawn frame. */
  function showEmpty() {
    if (state.lottie || !emptyAnim) {
      if (state.lottie && REDUCED()) state.lottie.goToAndStop(48, true);
      return;
    }
    import('/vendor/lottie_light.min.js')
      .then(() => {
        if (!window.lottie) return;
        state.lottie = window.lottie.loadAnimation({
          container: emptyAnim, renderer: 'svg', loop: true,
          autoplay: !REDUCED(), path: '/img/lottie/board-empty.json',
        });
        if (REDUCED()) state.lottie.goToAndStop(48, true);
      })
      .catch(() => { /* decoration only */ });
  }

  /* ── wiring ── */
  let debounce = 0;
  qEl.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(applyFilters, 250);
  });
  resetBtn.addEventListener('click', () => {
    qEl.value = ''; state.tags.clear();
    applyFilters();
  });
  emptyReset.addEventListener('click', () => {
    qEl.value = ''; state.tags.clear();
    applyFilters();
  });
  moreBtn.addEventListener('click', () => loadPage());

  const io = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !state.loading && state.hasMore && !state.empty) loadPage();
    }, { rootMargin: '900px 0px' })
    : null;
  if (io) io.observe(sentinel);

  /* masonry spans: relayout when columns change width or fonts swap in */
  if ('ResizeObserver' in window) new ResizeObserver(relayout).observe(grid);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);

  /* back-to-top: spring in past 700px of scroll, Lenis-aware on click */
  let topShown = false;
  const onScroll = () => {
    const show = window.scrollY > 700;
    if (show === topShown) return;
    topShown = show;
    topBtn.hidden = !show;
    if (show && !REDUCED()) animate(topBtn, { scale: [0.6, 1], opacity: [0, 1] }, { type: 'spring', stiffness: 380, damping: 22 });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  topBtn.addEventListener('click', () => {
    window.zsTrack('gallery_top', {});
    if (window.zsScrollTo && !REDUCED()) window.zsScrollTo(0, { smooth: true });
    else window.scrollTo({ top: 0, behavior: REDUCED() ? 'instant' : 'smooth' });
    topBtn.blur();
  });

  /* Card-expand (P5c): capture the thumbnail so the Barba transition can
     morph it into the viewer hero. */
  grid.addEventListener('click', (e) => {
    const link = e.target && e.target.closest ? e.target.closest('.gcard-link') : null;
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = link.getAttribute('href') || '';
    if (!/^\/projects\/[0-9a-fA-F-]{36}$/.test(href)) return;
    const thumb = link.querySelector('.gcard-thumb');
    if (!thumb) return;
    const r = thumb.getBoundingClientRect();
    window.__zsExpand = {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      html: thumb.innerHTML,
    };
  });

  loadPage({ reset: true });
}
