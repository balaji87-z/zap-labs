/* Journal index (P5d §7.3) — search + category chips + sort over the local
   post index, featured post, list, load-more, and the cursor-follow
   thumbnail (≈0.4 s lag lerp, fine pointers + motion allowed only).
   Idempotent per Barba visit. */
import { animate } from 'motion/mini';
import { POSTS, CATEGORIES, motifSVG, dateLabel } from './journal-data.mjs';

const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FINE = () => window.matchMedia('(pointer: fine)').matches;
const PAGE = 4;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function init(container) {
  if (container.dataset.jnMounted) return;
  container.dataset.jnMounted = '1';

  const $ = (s) => container.querySelector(s);
  const qs = new URLSearchParams(location.search);
  const state = {
    q: (qs.get('q') || '').trim().toLowerCase(),
    cat: (qs.get('cat') || '').toLowerCase(),
    sort: 'new',
    shown: PAGE,
  };
  const qEl = $('#jn-q');
  if (state.q) qEl.value = qs.get('q');

  const chipEl = $('#jn-chips');
  const featEl = $('#jn-featured');
  const listEl = $('#jn-list');
  const moreEl = $('#jn-more');
  const emptyEl = $('#jn-empty');

  function matches(p) {
    if (state.cat && p.category.toLowerCase() !== state.cat) return false;
    if (state.q) {
      const hay = `${p.title} ${p.excerpt} ${p.category}`.toLowerCase();
      if (!hay.includes(state.q)) return false;
    }
    return true;
  }
  function results() {
    const out = POSTS.filter(matches);
    out.sort((a, b) => (state.sort === 'new' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)));
    return out;
  }

  function renderChips() {
    chipEl.innerHTML = '';
    for (const cat of CATEGORIES) {
      const on = state.cat === cat.toLowerCase();
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `chip chip-filter${on ? ' chip-on' : ''}`;
      b.setAttribute('aria-pressed', String(on));
      b.textContent = cat;
      b.addEventListener('click', () => {
        state.cat = on ? '' : cat.toLowerCase();
        state.shown = PAGE;
        if (!REDUCED()) animate(b, { scale: [1, 0.92, 1] }, { type: 'spring', stiffness: 520, damping: 18 });
        render();
      });
      chipEl.appendChild(b);
    }
  }

  function rowHtml(p, i) {
    return `<a class="jn-row" role="listitem" href="/journal/${p.slug}.html" data-slug="${p.slug}" data-idx="${i}">
      <span class="jn-row-main">
        <span class="jn-row-cat mono">${esc(p.category)}</span>
        <span class="jn-row-title">${esc(p.title)}</span>
        <span class="jn-row-excerpt">${esc(p.excerpt)}</span>
      </span>
      <span class="jn-row-meta mono">${dateLabel(p.date)} · ${p.readMin} min</span>
    </a>`;
  }

  function render() {
    const all = results();
    const featured = all[0] || null;
    const rest = all.slice(1, state.shown);
    featEl.innerHTML = featured ? `
      <a class="jn-feat-card" href="/journal/${featured.slug}.html" data-slug="${featured.slug}">
        <span class="jn-feat-thumb">${motifSVG(featured)}</span>
        <span class="jn-feat-body">
          <span class="jn-row-cat mono">${esc(featured.category)} · featured</span>
          <span class="jn-feat-title">${esc(featured.title)}</span>
          <span class="jn-row-excerpt">${esc(featured.excerpt)}</span>
          <span class="jn-row-meta mono">${dateLabel(featured.date)} · ${featured.readMin} min read</span>
        </span>
      </a>` : '';
    listEl.innerHTML = rest.map(rowHtml).join('');
    const total = all.length;
    emptyEl.hidden = total > 0;
    moreEl.hidden = !(total > state.shown);
    moreEl.textContent = `Load more posts (${total - state.shown})`;
    if (window.zsTrack) window.zsTrack('journal_filter', { q: state.q || undefined, cat: state.cat || undefined, total });
  }

  /* category deep link (?cat=engineering) sets chips on first render */
  renderChips();
  render();

  let debounce = 0;
  qEl.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      state.q = qEl.value.trim().toLowerCase();
      state.shown = PAGE;
      render();
    }, 220);
  });
  container.querySelectorAll('.jn-sort [data-sort]').forEach((b) => {
    b.addEventListener('click', () => {
      state.sort = b.dataset.sort;
      container.querySelectorAll('.jn-sort [data-sort]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      state.shown = PAGE;
      render();
    });
  });
  moreEl.addEventListener('click', () => { state.shown += PAGE + 2; render(); });
  $('#jn-empty-reset').addEventListener('click', () => {
    state.q = ''; state.cat = ''; qEl.value = ''; state.shown = PAGE;
    renderChips(); render();
  });

  /* ── cursor-follow thumbnail (0.4 s lag) ── */
  const floatEl = $('#jn-float');
  if (floatEl && FINE() && !REDUCED()) {
    let tx = 0; let ty = 0; let x = 0; let y = 0; let raf = 0; let current = null; let visible = false;
    const lerp = () => {
      x += (tx - x) * 0.06;   // ~0.4 s settle at 60 fps
      y += (ty - y) * 0.06;
      floatEl.style.transform = `translate(${x + 18}px, ${y + 14}px) rotate(${(tx - x) * 0.02}deg)`;
      raf = (Math.abs(tx - x) > 0.5 || Math.abs(ty - y) > 0.5) ? requestAnimationFrame(lerp) : 0;
    };
    document.addEventListener('mousemove', (e) => {
      tx = e.clientX; ty = e.clientY;
      const a = e.target && e.target.closest ? e.target.closest('[data-slug]') : null;
      const slug = a ? a.dataset.slug : null;
      if (slug !== current) {
        current = slug;
        if (slug) {
          const post = POSTS.find((p) => p.slug === slug);
          if (post) {
            floatEl.innerHTML = `<span class="jn-float-thumb">${motifSVG(post, 240, 108)}</span>`;
            floatEl.hidden = false;
            visible = true;
            animate(floatEl, { opacity: [0, 1], scale: [0.94, 1] }, { duration: 0.18, easing: 'ease-out' });
          }
        } else if (visible) {
          floatEl.hidden = true;
          visible = false;
        }
      }
      if (visible && !raf) raf = requestAnimationFrame(lerp);
    }, { passive: true });
  }
}
