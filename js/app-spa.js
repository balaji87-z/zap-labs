import { supabase } from './supabase.js';
import { logger } from './logger.js';
import { LABS, MACHINES, MODULES, SECURITY_DESCRIPTIONS, QUIZZES, getTotalPoints } from './labs-data.js';

// Auto-include cookies for all same-origin fetch calls (cookie-based auth)
const _originalFetch = window.fetch;
window.fetch = async (url, options = {}) => {
  if (typeof url === 'string' && url.startsWith('/')) {
    options.credentials = 'include';
  }
  return _originalFetch(url, options);
};
import { SceneCamera } from './camera.js';
import { getRank, getNextRankInfo, getLevel, getStreak, countUp, celebrate, checkLevelUp, takeNewBadges } from './gamification.js';
import { DashboardDeck } from './deck.js';
import { moduleIcon, badgeIcon, icon } from './icons.js';
import { initMotion, initChromeMotion, teardownMotion } from './deck-motion.js';
import { bindFlipCards } from './flipcard.js';
import { escHtml, mdToHtml, sanitizeRichHtml } from './markdown.js';
import { AssistantPanel } from './assistant-ui.js';
import { renderLineChart, weeklyPoints, renderRadarChart } from './charts.js';

// Coin cost to unlock a lab's full walkthrough. Display-only default — the server
// (server/coins.js WALKTHROUGH_COST) is authoritative on the actual charge and echoes
// the real cost back in unlock/solution responses.
const WALKTHROUGH_COST = 50;

// ================================================================
// NOTIFICATION SYSTEM
// ================================================================
const TOAST_ICONS = {
  success: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l6 6L20 6"/></svg>',
  error: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="7.5" r="0.5" fill="currentColor"/></svg>',
};

class Notifications {
  constructor() {
    this.container = document.createElement('div');
    this.container.className = 'toast-container';
    document.body.appendChild(this.container);
  }

  show(message, type = 'info', duration = 3000) {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const iconSpan = document.createElement('span');
    iconSpan.className = 'toast-icon';
    iconSpan.innerHTML = TOAST_ICONS[type] || TOAST_ICONS.info; // trusted inline SVG
    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-message';
    msgSpan.textContent = message; // untrusted (server/user text) → text node, never parsed as HTML
    toast.append(iconSpan, msgSpan);
    this.container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }
}

// ================================================================
// CHART TOOLTIP — shared floating tooltip, appended to <body> so it
// isn't clipped by .card-3d's overflow:hidden shimmer mask.
// ================================================================
class ChartTooltip {
  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'chart-tooltip';
    this.el.hidden = true;
    document.body.appendChild(this.el);

    // The mark (chart bar / dot) the tooltip is currently anchored to. If that
    // element ever leaves the DOM — a page nav, an in-place dashboard re-render,
    // a labs filter — the tooltip must vanish with it, even if the mouse never
    // moves. A MutationObserver watches for removals and hides on detach. The
    // callback is a cheap connectivity check and a no-op while nothing is shown.
    this.mark = null;
    this.observer = new MutationObserver(() => {
      if (this.mark && !this.mark.isConnected) this.hide();
    });
    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  show(mark, x, y, label, value) {
    this.mark = mark || null;
    this.el.textContent = '';
    const val = document.createElement('strong');
    val.textContent = value;
    const lab = document.createElement('span');
    lab.textContent = label;
    this.el.append(val, lab);
    this.el.style.left = `${x}px`;
    this.el.style.top = `${y}px`;
    this.el.hidden = false;
  }

  hide() {
    this.mark = null;
    this.el.hidden = true;
  }
}

// ================================================================
// PAGE TRANSITIONS — camera-style dolly between SPA pages.
// dir: -1/0/+1 from nav order, flips the yaw so going "back" pans the
// opposite way. Runs on #mainContent, not the .camera rig, so it composes
// with the scene parallax transform instead of fighting it.
// ================================================================
const PAGE_ORDER = ['onboarding', 'dashboard', 'labs', 'notes', 'leaderboard', 'challenges', 'clans', 'profile'];
let navDir = 0; // set by SPA.loadPage before each render dispatch

function transitionPage(container, html, callback, dir = navDir) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !container.animate) {
    container.innerHTML = html;
    if (callback) callback();
    return;
  }
  if (container.__pageAnim) { try { container.__pageAnim.cancel(); } catch (_) {} }
  const exit = container.animate(
    [
      { opacity: 1, transform: 'translateZ(0) rotateY(0)' },
      { opacity: 0, transform: `translateZ(70px) rotateY(${dir * 5}deg)` },
    ],
    { duration: 160, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' }
  );
  container.__pageAnim = exit;
  exit.onfinish = () => {
    container.innerHTML = html;
    const enter = container.animate(
      [
        { opacity: 0, transform: `translateZ(-90px) rotateY(${dir * -5}deg)`, filter: 'blur(3px)' },
        { opacity: 1, transform: 'translateZ(0) rotateY(0)', filter: 'blur(0)' },
      ],
      { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    );
    container.__pageAnim = enter;
    enter.onfinish = () => { exit.cancel(); container.__pageAnim = null; }; // release fill:forwards
    if (callback) callback();
  };
}

// Chart helpers (renderLineChart, weeklyPoints) live in ./charts.js — pure + unit-tested.

// Probe WebGL on a throwaway canvas — never #bgCanvas, since a canvas is
// permanently bound to the first context type requested from it.
function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

// ================================================================
// SPA CONTROLLER
// ================================================================
class SPA {
  constructor() {
    this.currentPage = 'dashboard';
    this.user = null;
    this.progress = [];
    this.catalog = {}; // id -> { points, hasContainer } from the server (single source of truth)
    this.wallet = { coins: null, unlocks: new Set() }; // ZAP coins + owned walkthroughs
    this.achievements = { earned: [], catalog: [] };   // badge wall (server-evaluated)
    this.season = { board: [], season: null };         // current-season leaderboard
    this.seasonResults = [];                            // past season champions (hall of fame)
    this.firstBloods = null;                            // lazy-loaded global first-blood feed
    this.targets = [];                                  // my live lab instances (attacker-console targets)
    this.consoleVariant = 'terminal';                   // 'terminal' (ttyd) or 'desktop' (noVNC GUI)
    this.consoleImages = { terminal: false, desktop: false }; // which console images are built
    this.securityLevel = localStorage.getItem('security_level') || 'low';
    this.quizScores = {};
    this.notifications = new Notifications();
    this._notifBellBound = false; // notification bell listeners bind exactly once
    this.chartTooltip = new ChartTooltip();
    this._fetchCache = new Map(); // key → timestamp of last fetch
    this.init();
  }

  // Returns true if the given cache key was fetched less than `ttl` ms ago.
  _isFresh(key, ttl = 5000) {
    const ts = this._fetchCache.get(key);
    return ts !== undefined && (Date.now() - ts) < ttl;
  }
  _markFetched(key) { this._fetchCache.set(key, Date.now()); }

  async init() {
    // Remove the HTML fallback so it never overlaps with SPA content
    document.getElementById('initFallback')?.remove();
    logger.info('SPA initializing');
    // Independent steps run concurrently — sequential awaits here added every
    // round trip to time-to-interactive. Each step stays individually guarded.
    const settle = async (steps) => {
      const results = await Promise.allSettled(steps.map((s) => s.fn()));
      results.forEach((r, i) => {
        if (r.status === 'rejected') console.warn(`[spa] ${steps[i].name}:`, r.reason);
      });
    };
    await settle([
      { name: 'initBackground', fn: () => this.initBackground() },
      { name: 'checkAuth', fn: () => this.checkAuth() },
    ]);
    await settle([
      { name: 'loadCatalog', fn: () => this.loadCatalog() },
      { name: 'loadUserProfile', fn: () => this.loadUserProfile() },
      { name: 'loadDaily', fn: () => this.loadDaily() },
      { name: 'loadQuizScores', fn: () => this.loadQuizScores() },
    ]);
    try { this.renderNotifDropdown(); } catch(e) { console.warn('[spa] renderNotifDropdown:', e); }
    try { this.setupNavigation(); } catch(e) { console.warn('[spa] setupNavigation:', e); }
    try { this.setupTilt(); } catch(e) { console.warn('[spa] setupTilt:', e); }
    try { this.mouseCamera = new SceneCamera(); } catch(e) { console.warn('[spa] SceneCamera:', e); }
    if (this.bg && this.mouseCamera) {
      this.bg.mouseCamera = this.mouseCamera;
      this.mouseCamera.start();
      try { this.setupRailScroll(); } catch(e) { console.warn('[spa] setupRailScroll:', e); }
    }
    try { this.setupChartTooltips(); } catch(e) { console.warn('[spa] setupChartTooltips:', e); }
    try { this._setupDrag(); } catch(e) { console.warn('[spa] _setupDrag:', e); }
    try { this.setupAssistant(); } catch(e) { console.warn('[spa] setupAssistant:', e); }
    try { initChromeMotion(); } catch(e) { console.warn('[spa] initChromeMotion:', e); }
    // ALWAYS render the page — this must never be skipped.
    const hashPage = this.pageFromHash();
    if (!this.userProfile?.onboarded && hashPage !== 'onboarding') {
      // Initial redirect only: replace (don't push) so the browser gains no
      // history item the user never asked for — otherwise back/forward skips
      // entries and Chrome flags the phantom navigation.
      history.replaceState(null, '', '#/onboarding');
      this.loadPage('onboarding');
    } else {
      this.loadPage(hashPage);
    }
    logger.info('SPA ready');
  }

  // Background fallback chain: reduced-motion → static paint; WebGL
  // available → Three.js abyss scene (dynamic import so a CDN failure is
  // a catchable rejection); anything else → the same static paint.
  async initBackground() {
    let stored = null;
    try { stored = localStorage.getItem('zaplabs_motion'); } catch { stored = null; }
    if (stored === 'reduced' || (stored !== 'full' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      document.body.classList.add('motion-reduced');
      console.info('[bg] motion preference is reduced → static 2D backdrop (by design).');
      this.renderStaticBg();
      return;
    }
    if (!webglAvailable()) {
      console.warn('[bg] WebGL is NOT available in this browser → static 2D backdrop. '
        + 'Enable hardware acceleration (chrome://settings → System) or check chrome://gpu, '
        + 'then verify at https://get.webgl.org/. The 3D scene needs WebGL.');
      this.renderStaticBg();
      return;
    }
    try {
      const { DeckScene } = await import('./three-bg.js');
      this.bg = new DeckScene('bgCanvas');
      await this.bg.setupBloom(); // resilient: no-op if the addon CDN is down
      this.bg.start();
      console.info(`[bg] WebGL 3D scene active — bloom ${this.bg.composer ? 'ON' : 'off'}.`);
      return;
    } catch (err) {
      console.error('[bg] Three.js scene failed to load (likely CDN/module error) → static 2D backdrop:', err);
      logger.warn('Three.js background failed, using static backdrop', { error: err.message });
    }
    this.renderStaticBg();
  }

  // One-time 2d paint (no animation loop): deep-space gradient, dim
  // cold-hued stars, and a faint grid horizon — matches the WebGL scene.
  renderStaticBg() {
    const canvas = document.getElementById('bgCanvas');
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;

    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#04050c');
    sky.addColorStop(0.65, '#060a14');
    sky.addColorStop(1, '#020308');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(w * 0.35, h * 0.55, 0, w * 0.35, h * 0.55, w * 0.4);
    glow.addColorStop(0, 'rgba(58, 34, 120, 0.22)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 220; i++) {
      ctx.fillStyle = `rgba(140, 175, 255, ${0.06 + Math.random() * 0.22})`;
      const r = Math.random() * 1.4 + 0.3;
      ctx.beginPath();
      ctx.arc(Math.random() * w, Math.random() * h * 0.85, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Grid horizon: converging vertical lines + widening horizontal bands
    ctx.strokeStyle = 'rgba(29, 79, 122, 0.28)';
    ctx.lineWidth = 1;
    const horizon = h * 0.82;
    for (let i = 0; i <= 20; i++) {
      const x = (i / 20) * w;
      ctx.beginPath();
      ctx.moveTo(w / 2 + (x - w / 2) * 0.25, horizon);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let i = 0; i < 7; i++) {
      const y = horizon + Math.pow(i / 6, 1.7) * (h - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  async checkAuth() {
    // Cookie session (httpOnly): the memory-only Supabase client starts empty
    // every page load, so the server is the source of truth here.
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!data || !data.ok || !data.authenticated || !data.user) {
        window.location.href = '/';
        return;
      }
      // Shape-compatible with the old Supabase session.user (id / email /
      // user_metadata.username are all the UI reads).
      this.user = { id: data.user.id, email: data.user.email, user_metadata: { username: data.user.username } };
    } catch {
      window.location.href = '/';
    }
  }

  setupNavigation() {
    document.querySelectorAll('.nav-item, .dock-item[data-page]').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        this.navigate(item.dataset.page);
      });
    });
    // Hash routing: the URL (#/profile) is the source of truth, so pages are
    // bookmarkable/shareable and browser back/forward work between views.
    window.addEventListener('hashchange', () => this.loadPage(this.pageFromHash()));
  }

  // Parse the current location hash into a valid page id (defaults to
  // dashboard). The first path segment is the page; anything after it (e.g.
  // #/labs/xss) is a page-specific deep link, ignored here.
  pageFromHash() {
    const page = (location.hash.replace(/^#\/?/, '').split('/')[0] || 'dashboard');
    return PAGE_ORDER.includes(page) ? page : 'dashboard';
  }

  // The category deep-link segment of a #/labs/<module> hash, if any.
  labCatFromHash() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    return parts[0] === 'labs' ? (parts[1] || '') : '';
  }

  // The username segment of a #/profile/<username> hash, if any.
  profileUsernameFromHash() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    return parts[0] === 'profile' && parts[1] ? decodeURIComponent(parts[1]) : '';
  }

  // Set the URL hash; hashchange then drives loadPage. If the hash is already
  // current (no event fires), load directly so clicks still work.
  navigate(page) {
    const target = `#/${page}`;
    if (location.hash === target) this.loadPage(page);
    else location.hash = target;
  }

  // Feed real document scroll position to the rail camera:
  // t = scrollY / maxScroll. DeckScene damps currentT toward this, so the
  // camera dollies along the curve as the page scrolls. Passive — never
  // intercepts or blocks the scroll itself.
  setupRailScroll() {
    // Thin cyberpunk HUD progress bar mirroring how far the flythrough runs.
    const progress = document.createElement('div');
    progress.className = 'scroll-progress';
    document.body.appendChild(progress);
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const t = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      this.bg?.setScrollT(t);
      progress.style.setProperty('--p', t);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    onScroll();
  }

  // No-op: tilt removed — 3D interaction now handled by rail camera system.
  setupTilt() {
    // Free `transform` back to the cascade once the entrance animation ends.
    document.addEventListener('animationend', (e) => {
      if (e.animationName === 'cardEntrance') e.target.classList.add('entered');
    });
  }

  // Delegated hover/focus tooltip for chart marks (.chart-bar-fill, .line-chart-dot).
  // Delegated so it keeps working after transitionPage()/filterLabs() re-render charts.
  setupChartTooltips() {
    const markSelector = '.chart-bar-fill, .line-chart-dot, .bar3d';

    const showFor = (mark, clientX, clientY) => {
      const { label, value } = mark.dataset;
      this.chartTooltip.show(mark, clientX + 14, clientY + 14, label, value);
    };

    // Cursor-only: iOS synthesizes mousemove after a tap, which would pin the
    // tooltip at the tap point; and hiding on scroll covers synthetic moves on
    // any platform. Touch users get values in the chart legend/labels instead.
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
    if (finePointer.matches) {
      document.addEventListener('mousemove', (e) => {
        const mark = e.target.closest(markSelector);
        if (mark) showFor(mark, e.clientX, e.clientY);
        else this.chartTooltip.hide();
      });
    }

    document.addEventListener('mouseleave', () => this.chartTooltip.hide());

    // Scroll/blur away = pointer is no longer on the mark — hide any pinned
    // tooltip (also covers touch where mouseleave never fires).
    window.addEventListener('scroll', () => this.chartTooltip.hide(), { passive: true });
    window.addEventListener('blur', () => this.chartTooltip.hide());

    // Keyboard-focus parity: same tooltip content, positioned at the mark itself.
    document.addEventListener('focusin', (e) => {
      const mark = e.target.closest(markSelector);
      if (!mark) return;
      const rect = mark.getBoundingClientRect();
      showFor(mark, rect.left + rect.width / 2, rect.top);
    });

    document.addEventListener('focusout', (e) => {
      if (e.target.closest(markSelector)) this.chartTooltip.hide();
    });
  }

  loadPage(page) {
    navDir = Math.sign(PAGE_ORDER.indexOf(page) - PAGE_ORDER.indexOf(this.currentPage));
    this.chartTooltip?.hide(); // clear any hover tooltip (e.g. a chart bar's) so it can't strand across pages
    this.bg?.setPage?.(PAGE_ORDER.indexOf(page)); // drives the Three.js camera pose (Phase 2)
    // Each page starts at the rail origin so the camera dolly restarts cleanly.
    window.scrollTo(0, 0);
    this.bg?.setScrollT(0);
    this.deck?.destroy();
    this.deck = null;
    if (this._dailyTimerInterval) { clearInterval(this._dailyTimerInterval); this._dailyTimerInterval = null; }
    this.avatar?.dispose(); // tear down the profile's interactive character
    this.avatar = null;
    teardownMotion(); // revert previous page's scroll reveals / triggers
    this.currentPage = page;
    document.querySelectorAll('.nav-item, .dock-item[data-page]').forEach(item => {
      const isActive = item.dataset.page === page;
      item.classList.toggle('active', isActive);
      if (isActive) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    const main = document.getElementById('mainContent');
    try {
      switch (page) {
        case 'onboarding': this.renderOnboarding(main); break;
        case 'dashboard': this.renderDashboard(main); break;
        case 'labs': this.renderLabs(main); break;
        case 'notes': this.renderNotesPage(main); break;
        case 'leaderboard': this.renderLeaderboard(main); break;
        case 'challenges': this.renderChallenges(main); break;
        case 'clans': this.renderClans(main); break;
        case 'profile': this.renderProfile(main, this.profileUsernameFromHash()); break;
      }
    } catch (err) {
      console.error(`[spa] render ${page} failed:`, err);
      main.innerHTML = `<div class="deck"><section class="deck-section"><h1 class="hero-name" style="color:var(--error)">Page Error</h1><p class="hero-meta">${escHtml(err.message || String(err))}</p></section></div>`;
    }
    // Move screen-reader focus to the freshly-rendered page region so the
    // next Tab starts inside the new content, not back at the sidebar.
    main.setAttribute('tabindex', '-1');
    main.focus({ preventScroll: true });
    // Update document title for accessibility and browser tab context
    const titles = { dashboard: 'Dashboard', labs: 'Web Security Labs', notes: 'Lab Notes', leaderboard: 'Leaderboard', profile: 'Profile' };
    document.title = `${titles[page] || 'ZAP-LABS'} — ZAP-LABS`;
  }

  // ================================================================
  // DASHBOARD
  // ================================================================
  async renderDashboard(container) {
    if (!container.innerHTML) container.innerHTML = this.renderDashboardSkeleton();
    const cacheKey = 'dashboard';
    if (!this._isFresh(cacheKey, 5000)) {
      await Promise.all([this.loadProgress(), this.loadWallet(), this.loadAchievements(), this.loadSeason(), this.loadSeasonResults(), this.loadUserProfile(), this.loadDaily(), this.loadQuizScores()]);
      this._markFetched(cacheKey);
    }
    if (this.currentPage !== 'dashboard') return;
    const completed = this.progress.filter(p => p.status === 'completed');
    const totalPoints = this.progress.reduce((sum, p) => sum + (p.score || 0), 0);

    // Module progress data
    const moduleData = MODULES.map(m => ({
      label: m.name,
      completed: completed.filter(p => { const lab = LABS.find(l => l.id === p.lab_id); return lab?.module === m.id; }).length,
      total: LABS.filter(l => l.module === m.id).length,
    }));

    // Weekly points trend
    const weeklyData = this.getWeeklyPoints();

    const lvl = getLevel(totalPoints);
    const streak = getStreak(this.progress);
    const rankInfo = getNextRankInfo(totalPoints);
    const earnedBadges = this.getEarnedBadges(completed);
    const coins = this.wallet?.coins;
    const name = this.user.user_metadata?.username || this.user.email?.split('@')[0] || 'Hacker';
    const xpCells = 12;
    const cellsOn = Math.round((lvl.pct / 100) * xpCells);

    // Push live gamification state to the 3D reactor / rank insignia / streak
    // core / badge medallions (three-bg.js presentation layer). Discrete
    // milestones (level:up, badge:unlock) arrive separately via the event bus.
    this.bg?.setGamificationState({
      xpPct: lvl.pct,
      level: lvl.level,
      rank: getRank(totalPoints),
      streak,
      earnedCount: earnedBadges.length,
    });

    transitionPage(container, `
      <div class="deck">

        <header class="deck-section deck-hero" data-nav="OVERVIEW" data-depth="1">
          <div class="hero-id">
            <div class="glitch-title" data-text="// OPERATIVE PROFILE">// OPERATIVE PROFILE</div>
            <h1 class="hero-name">${escHtml(name)}</h1>
            ${this.userProfile?.title ? (() => { const t = this.achievements?.titles?.find(x => x.key === this.userProfile.title); return t ? `<span class="hero-title">${escHtml(t.title)}</span>` : ''; })() : ''}
            <p class="hero-meta"><span class="meta-chip">clearance <b>LVL ${lvl.level}</b></span><span class="meta-sep" aria-hidden="true">//</span><span class="meta-chip">global rank <b>#${getRank(totalPoints)}</b></span><span class="meta-sep" aria-hidden="true">//</span><span class="meta-chip"><b>${streak}</b>-day streak ${streak > 0 ? `<span class="streak-flame" aria-hidden="true">${icon('flame')}</span>` : ''}</span></p>
            <div class="hero-coins" title="ZAP coins — earn by solving levels (low +10, medium +20, high +30), spend 50 to unlock a lab's walkthrough. Separate from points.">${icon('zap')} <b>${coins ?? '—'}</b> <span>ZAP coins</span></div>
            <div class="hero-xp">
              <div class="xp-cells">${Array.from({ length: xpCells }, (_, i) =>
                `<span class="xp-cell ${i < cellsOn ? 'on' : ''}" style="--i:${i}"></span>`).join('')}</div>
              <div class="xp-readout"><b>${lvl.xpInto} / ${lvl.xpNeed}</b> XP → LEVEL ${lvl.level + 1}</div>
            </div>
          </div>
          <div class="gyro" role="img" aria-label="Level ${lvl.level}">
            <div class="gyro-ring r1"></div>
            <div class="gyro-ring r2"></div>
            <div class="gyro-ring r3"></div>
            <div class="gyro-core">
              <span class="gyro-level" data-count="${lvl.level}">${lvl.level}</span>
              <span class="gyro-label">LEVEL</span>
            </div>
          </div>
        </header>

        ${completed.length === 0 ? `
        <section class="deck-section">
          <article class="holo onboard" id="onboardBanner" ${this.onboardDismissed() ? 'hidden' : ''}>
            <div class="onboard-badge" aria-hidden="true">${icon('zap')}</div>
            <div class="onboard-copy">
              <div class="holo-kicker">FIRST RUN</div>
              <h2 class="onboard-title">Welcome, ${escHtml(name)}. Your record is clean.</h2>
              <p class="onboard-sub">No targets breached yet. Clear your first lab to earn XP, climb the global ranks, and unlock your first badge.</p>
            </div>
            <button class="onboard-cta" id="startFirstLab" type="button">${icon('target')} START FIRST LAB</button>
            <button class="onboard-dismiss" id="onboardDismiss" type="button" aria-label="Dismiss welcome banner">✕</button>
          </article>
          <article class="holo onboard-check" id="onboardChecklist" ${this.onboardDismissed() ? '' : 'hidden'}>
            <div class="holo-kicker">FIRST BLOOD CHECKLIST</div>
            <ol class="check-list">
              ${this.renderChecklist(completed)}
            </ol>
            <button class="onboard-cta" id="startChecklist" type="button">${icon('target')} CONTINUE</button>
          </article>
        </section>
        ` : ''}

        <section class="deck-section deck-console" data-nav="STATS" data-depth="0.9">
          <h2 class="sr-only">Progress overview</h2>
          <div class="console-slot" style="--ry:7deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('zap')}</span>
              <div class="holo-kicker">Total Points</div>
              <div class="stat-big" data-count="${totalPoints}" aria-live="polite">${totalPoints}</div>
              <div class="stat-track"><i style="--p:${(totalPoints / getTotalPoints()).toFixed(4)}"></i></div>
              <div class="stat-note">${getTotalPoints()} in catalog</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:2.5deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('target')}</span>
              <div class="holo-kicker">Labs Cleared</div>
              <div class="stat-big" data-count="${completed.length}" aria-live="polite">${completed.length}</div>
              <div class="stat-track"><i style="--p:${(completed.length / LABS.length).toFixed(4)}"></i></div>
              <div class="stat-note">${(() => {
                const withTime = completed.filter(p => p.time_taken > 0);
                if (!withTime.length) return `of ${LABS.length} total`;
                const avg = Math.round(withTime.reduce((s, p) => s + p.time_taken, 0) / withTime.length);
                const m = Math.floor(avg / 60), s = avg % 60;
                return `avg ${m}m ${s}s · of ${LABS.length} total`;
              })()}</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:-2.5deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('trophy')}</span>
              <div class="holo-kicker">Global Rank</div>
              <div class="stat-big" aria-live="polite">#${getRank(totalPoints)}</div>
              <div class="stat-track"><i style="--p:${(rankInfo.pct / 100).toFixed(4)}"></i></div>
              <div class="stat-note">${rankInfo.next ? `${rankInfo.ptsToNext} pts to rank #${rankInfo.next}` : 'top rank achieved'}</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:-7deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('medal')}</span>
              <div class="holo-kicker">Badges</div>
              <div class="stat-big" data-count="${earnedBadges.length}" aria-live="polite">${earnedBadges.length}</div>
              <div class="stat-track"><i style="--p:${(earnedBadges.length / 4).toFixed(4)}"></i></div>
              <div class="stat-note">of 4 earned</div>
            </article>
          </div>
        </section>

        <section class="deck-section deck-telemetry" data-nav="TELEMETRY" data-depth="0.9">
          <h2 class="sr-only">Telemetry</h2>
          <figure class="holo bars-panel">
            <div class="holo-kicker">Module Sweep</div>
            <figcaption class="sr-only">Module progress: ${moduleData.map(d => `${d.label} ${d.completed} of ${d.total}`).join(', ') || 'no modules'}</figcaption>
            <p class="chart-headline" aria-hidden="true">${(() => {
              const touched = moduleData.filter(d => d.completed > 0).length;
              const solved = moduleData.reduce((s, d) => s + d.completed, 0);
              return touched ? `${touched} of ${moduleData.length} modules touched · ${solved} labs solved` : 'No modules touched yet — launch a lab to start the sweep';
            })()}</p>
            <div class="bars3d-stage" role="img" aria-label="Module progress: ${moduleData.map(d => `${d.label} ${d.completed} of ${d.total}`).join(', ')}">
              <div class="bars3d">${moduleData.map((d, i) => {
                const pct = d.total > 0 ? (d.completed / d.total) * 100 : 0;
                const mod = MODULES[i];
                return `<div class="bar-col">
                  <div class="bar3d ${pct === 0 ? 'zero' : ''}" style="--pct:${pct};--i:${i}" tabindex="0" data-label="${d.label}" data-value="${d.completed}/${d.total}" aria-label="${d.label}: ${d.completed} of ${d.total} completed"></div>
                  <span class="bar-ico" aria-hidden="true">${moduleIcon(mod.id)}</span>
                </div>`;
              }).join('')}</div>
            </div>
            <details class="chart-data">
              <summary>View module data as table</summary>
              <table>
                <caption class="sr-only">Module completion by module</caption>
                <thead><tr><th scope="col">Module</th><th scope="col">Solved</th><th scope="col">Total</th></tr></thead>
                <tbody>${moduleData.map(d => `<tr><th scope="row">${escHtml(d.label)}</th><td>${d.completed}</td><td>${d.total}</td></tr>`).join('')}</tbody>
              </table>
            </details>
          </figure>
          <figure class="holo wave-panel">
            <div class="holo-kicker">Points / 7 Days</div>
            <figcaption class="sr-only">Weekly points: ${weeklyData.map((d) => `${d.label} ${d.value} points`).join(', ')} — ${weeklyData.reduce((s, d) => s + d.value, 0)} total</figcaption>
            <p class="chart-headline" aria-hidden="true">${(() => {
              const total = weeklyData.reduce((s, d) => s + d.value, 0);
              if (!total) return 'No points yet — solve a level to start the trend';
              const best = weeklyData.reduce((a, b) => (b.value > a.value ? b : a), weeklyData[0]);
              return `+${total} pts this week · best day ${best.label}`;
            })()}</p>
            <div role="img" aria-label="Weekly points trend: ${weeklyData.map((d) => `${d.label} ${d.value} points`).join(', ')}">
              ${renderLineChart(weeklyData)}
            </div>
            <details class="chart-data">
              <summary>View weekly points as table</summary>
              <table>
                <caption class="sr-only">Points per day, last 7 days</caption>
                <thead><tr><th scope="col">Day</th><th scope="col">Points</th></tr></thead>
                <tbody>${weeklyData.map((d) => `<tr><th scope="row">${escHtml(d.label)}</th><td>${d.value}</td></tr>`).join('')}</tbody>
              </table>
            </details>
          </figure>
        </section>

        <section class="deck-section" data-nav="BADGES" data-depth="0.85">
          <h2 class="sr-only">Badges</h2>
          <div class="token-grid">${this.renderBadges(completed)}</div>
        </section>

        <section class="deck-section deck-achievements" data-nav="ACHIEVEMENTS" data-depth="0.85">
          <h2 class="sr-only">Achievements & season</h2>
          <article class="holo ach-panel">
            <div class="holo-kicker">Achievements <span class="ach-count">${this.achievements.earned.length}/${this.achievements.catalog.length || '—'}</span></div>
            <div class="ach-grid">${this.renderAchievements()}</div>
          </article>
          <article class="holo season-panel">
            <div class="holo-kicker">Weekly Season ${this.season.season ? `<span class="season-id">${escHtml(this.season.season.id)}</span>` : ''}</div>
            <div class="season-board">${this.renderSeasonBoard()}</div>
            <div class="season-note">Top the board when the week ends to win ${icon('crown')} <b>Season Champion</b> + 100 coins.</div>
            ${this.renderSeasonChampions()}
          </article>
        </section>

        <section class="deck-section" data-nav="LOG" data-depth="0.85">
          <h2 class="sr-only">Activity log</h2>
          <article class="holo terminal">
            <div class="term-head"><i aria-hidden="true"></i> tail -f /var/log/zap/activity.log
              <div class="term-tabs" role="tablist" aria-label="Activity feed filter">
                <button class="term-tab" role="tab" aria-selected="true" data-feed="all" type="button">MY SOLVES</button>
                <button class="term-tab" role="tab" aria-selected="false" data-feed="bloods" type="button">FIRST BLOODS</button>
              </div>
            </div>
            <div class="term-body" id="termBody" role="tabpanel">${this.renderActivity('all')}</div>
          </article>
        </section>

      </div>
    `, () => this.animateDashboard(container, lvl));
  }

  // Post-render deck choreography: 3D scroll scene + HUD rail, counters,
  // token-reveal bursts, and the once-per-level level-up overlay.
  animateDashboard(container, lvl) {
    this.deck = new DashboardDeck(container);
    this.deck.init(this.bg);
    if (this.bg) this.bg.setDeck(this.deck);

    // First-run CTA → jump straight into the Labs page.
    container.querySelector('#startFirstLab')?.addEventListener('click', () => this.navigate('labs'));
    container.querySelector('#startChecklist')?.addEventListener('click', () => this.navigate('labs'));
    container.querySelector('#startChecklist')?.addEventListener('click', () => this.navigate('labs'));
    container.querySelector('#onboardDismiss')?.addEventListener('click', () => {
      try { localStorage.setItem(this.onboardKey(), '1'); } catch { /* ignore */ }
      document.getElementById('onboardBanner')?.remove();
      document.getElementById('onboardChecklist')?.removeAttribute('hidden');
    });

    // Activity feed tabs: my solves vs global first bloods (lazy-loaded).
    container.querySelectorAll('.term-tab').forEach(tab => {
      tab.addEventListener('click', async () => {
        container.querySelectorAll('.term-tab').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        const body = document.getElementById('termBody');
        if (!body) return;
        if (tab.dataset.feed === 'bloods') await this.loadFirstBloods();
        body.innerHTML = this.renderActivity(tab.dataset.feed);
      });
    });

    // Waypoint focus no longer pops a HUD panel — the flythrough speaks for
    // itself and the transient popup read as an unwanted toast on scroll.
    if (this.bg) this.bg.onWaypointChange = null;

    container.querySelectorAll('[data-count]').forEach(el => {
      countUp(el, parseInt(el.dataset.count, 10));
    });

    // Newly earned badge tokens: particle burst once the reveal spin lands.
    container.querySelectorAll('.token.revealing').forEach((token, i) => {
      setTimeout(() => {
        const r = token.getBoundingClientRect();
        celebrate(r.left + r.width / 2, r.top + r.height / 2, 40);
      }, 900 + i * 300);
    });

    checkLevelUp(lvl.level, this.notifications);
    initMotion(container);

    // Notification Bell: refresh content each render, but bind listeners once.
    // #notifBell/#notifDropdown are persistent (static app.html markup), so
    // re-binding here stacked handlers per dashboard render — an even stack
    // toggled 'open' twice per click and the dropdown never opened.
    this.renderNotifDropdown();
    this.setupNotifBell();
  }

  setupNotifBell() {
    if (this._notifBellBound) return; // persistent elements → bind exactly once
    const bell = document.getElementById('notifBell');
    const dropdown = document.getElementById('notifDropdown');
    if (!bell || !dropdown) return;
    this._notifBellBound = true;
    bell.addEventListener('click', (e) => {
      e.stopPropagation();
      this.renderNotifDropdown();
      dropdown.classList.toggle('open');
      bell.setAttribute('aria-expanded', String(dropdown.classList.contains('open')));
    });
    document.addEventListener('click', (e) => {
      if (!dropdown.contains(e.target) && !bell.contains(e.target)) {
        dropdown.classList.remove('open');
        bell.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        dropdown.classList.remove('open');
        bell.setAttribute('aria-expanded', 'false');
      }
    });
  }

  renderNotifDropdown() {
    const dropdown = document.getElementById('notifDropdown');
    const badge = document.getElementById('notifBadge');
    if (!dropdown) return;

    const items = [];
    if (this.daily && !this.daily.solved) {
      items.push({
        type: 'daily',
        title: 'Daily Challenge',
        desc: `${escHtml(this.daily.title)} — ${escHtml(this.daily.module.toUpperCase())} / ${this.daily.difficulty.toUpperCase()} / ${this.daily.points} PTS · 2X coins today`,
        show2x: true,
        action: { label: 'ACCEPT', labId: this.daily.labId },
        countdown: true,
        timeRemaining: this.daily.timeRemaining,
      });
    }

    // Quiz notifications: completed labs missing quiz scores
    const completed = this.progress?.filter(p => p.status === 'completed') || [];
    for (const p of completed) {
      if (!QUIZZES[p.lab_id]) continue;
      if (this.quizScores?.[p.lab_id]) continue;
      const lab = LABS.find(l => l.id === p.lab_id);
      if (!lab) continue;
      items.push({
        type: 'quiz',
        title: 'Quiz Available',
        desc: `${lab.title} — 5 questions, +25 coins possible`,
        action: { label: 'TAKE QUIZ', labId: p.lab_id },
      });
    }

    if (badge) {
      badge.textContent = items.length;
      badge.classList.toggle('active', items.length > 0);
    }

    if (!items.length) {
      dropdown.innerHTML = `<div class="notif-empty">No new notifications</div>`;
      return;
    }

    dropdown.innerHTML = `
      <div class="notif-header">
        <span>NOTIFICATIONS</span>
        <button class="notif-clear" id="notifClearAll">CLEAR ALL</button>
      </div>
      ${items.map((n, i) => `
        <div class="notif-item" data-notif-type="${n.type}">
          <div class="notif-icon ${n.type}">
            ${n.type === 'daily' ? icon('bolt') : ''}
            ${n.type === 'quiz' ? icon('flag') : ''}
          </div>
          <div class="notif-body">
            <div class="notif-title-row">
              <span class="notif-title">${escHtml(n.title)}</span>
              ${n.show2x ? '<span class="notif-2x">2X</span>' : ''}
            </div>
            <div class="notif-desc">${n.desc}</div>
            <div class="notif-footer">
              ${n.countdown ? `<span class="notif-timer" id="notifTimer">${icon('clock')} <span id="notifTimerValue">--:--:--</span></span>` : ''}
              ${n.action ? `<button class="notif-accept" data-action="${n.type}" data-lab-id="${n.action.labId}">${escHtml(n.action.label)}</button>` : ''}
            </div>
          </div>
        </div>
      `).join('')}
    `;

    // Accept / Take Quiz buttons
    dropdown.querySelectorAll('.notif-accept').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const labId = Number(btn.dataset.labId);
        const action = btn.dataset.action;
        const lab = LABS.find(l => l.id === labId);
        if (!lab) return;
        dropdown.classList.remove('open');
        if (action === 'quiz') {
          this.showPostLabQuiz(labId, lab.title);
        } else {
          this.launchLab(lab);
        }
      });
    });

    // Clear all
    dropdown.querySelector('#notifClearAll')?.addEventListener('click', () => {
      dropdown.classList.remove('open');
    });

    // Countdown timer
    if (items[0]?.countdown) {
      if (this._dailyTimerInterval) clearInterval(this._dailyTimerInterval);
      const timerEl = dropdown.querySelector('#notifTimerValue');
      if (timerEl) {
        const updateTimer = () => {
          const ms = items[0].timeRemaining - (Date.now() - (this._dailyFetchedAt || Date.now()));
          if (ms <= 0) { timerEl.textContent = '00:00:00'; return; }
          const h = Math.floor(ms / 3600000);
          const m = Math.floor((ms % 3600000) / 60000);
          const s = Math.floor((ms % 60000) / 1000);
          timerEl.textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        };
        this._dailyFetchedAt = Date.now();
        updateTimer();
        this._dailyTimerInterval = setInterval(updateTimer, 1000);
      }
    }
  }

  async showPostLabQuiz(labId, labTitle) {
    const questions = QUIZZES[labId];
    if (!questions || !questions.length) return;

    // Check if already taken
    let existing = null;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/labs/${labId}/quiz`, { headers: { Authorization: `Bearer ${session?.access_token || ''}` } });
      const data = await res.json();
      if (data.ok && data.score) {
        existing = data.score;
        this.quizScores[labId] = existing;
        this.renderNotifDropdown();
      }
    } catch { /* show quiz anyway */ }

    const overlay = document.createElement('div');
    overlay.className = 'quiz-overlay';
    document.body.appendChild(overlay);

    const close = () => { overlay.remove(); };

    if (existing) {
      overlay.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-header">
            <div class="quiz-title">${icon('bolt')} POST-LAB QUIZ</div>
            <button class="quiz-close" id="quizClose">CLOSE</button>
          </div>
          <div class="quiz-result">
            <div class="quiz-result-score">${existing.score} / ${existing.total}</div>
            <div class="quiz-result-label">QUIZ ALREADY COMPLETED</div>
            <button class="quiz-result-done" id="quizDone">DONE</button>
          </div>
        </div>`;
      overlay.querySelector('#quizClose')?.addEventListener('click', close);
      overlay.querySelector('#quizDone')?.addEventListener('click', close);
      return;
    }

    const state = { current: 0, answers: new Array(questions.length).fill(-1), submitted: false };

    const render = () => {
      if (state.submitted) return;
      const q = questions[state.current];
      overlay.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-header">
            <div class="quiz-title">${icon('bolt')} POST-LAB QUIZ</div>
            <button class="quiz-close" id="quizClose">SKIP</button>
          </div>
          <div class="quiz-progress">QUESTION <b>${state.current + 1}</b> OF <b>${questions.length}</b></div>
          <div class="quiz-q-block">
            <div class="quiz-q-text">${escHtml(q.q)}</div>
            <div class="quiz-opts">
              ${q.opts.map((opt, i) => `
                <div class="quiz-opt ${state.answers[state.current] === i ? 'selected' : ''}" data-idx="${i}">
                  <span class="quiz-opt-marker">${String.fromCharCode(65 + i)}</span>
                  <span>${escHtml(opt)}</span>
                </div>
              `).join('')}
            </div>
          </div>
          <div class="quiz-actions">
            <button class="quiz-skip" id="quizPrev" ${state.current === 0 ? 'disabled style="opacity:0.3"' : ''}>PREV</button>
            ${state.current < questions.length - 1
              ? '<button class="quiz-submit" id="quizNext">NEXT</button>'
              : `<button class="quiz-submit" id="quizSubmit" ${state.answers.includes(-1) ? 'disabled' : ''}>SUBMIT</button>`
            }
          </div>
        </div>`;

      overlay.querySelector('#quizClose')?.addEventListener('click', close);
      overlay.querySelector('#quizPrev')?.addEventListener('click', () => {
        if (state.current > 0) { state.current--; render(); }
      });
      overlay.querySelector('#quizNext')?.addEventListener('click', () => {
        if (state.current < questions.length - 1) { state.current++; render(); }
      });
      overlay.querySelectorAll('.quiz-opt').forEach(el => {
        el.addEventListener('click', () => {
          state.answers[state.current] = Number(el.dataset.idx);
          render();
        });
      });
      overlay.querySelector('#quizSubmit')?.addEventListener('click', async () => {
        if (state.answers.includes(-1)) return;
        state.submitted = true;
        overlay.querySelector('.quiz-card').innerHTML = `
          <div class="quiz-header">
            <div class="quiz-title">${icon('bolt')} POST-LAB QUIZ</div>
          </div>
          <div class="quiz-result">
            <div class="quiz-result-label">SUBMITTING…</div>
          </div>`;
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const res = await fetch(`/api/labs/${labId}/quiz`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
            body: JSON.stringify({ answers: state.answers }),
          });
          const data = await res.json();
          console.log('[quiz] POST response:', res.status, data);
          if (data.ok) {
            // Optimistically mark quiz as taken so notification clears immediately
            this.quizScores[labId] = { score: data.score, total: data.total };
            console.log('[quiz] quizScores updated:', JSON.stringify(this.quizScores));
            this.renderNotifDropdown();
            console.log('[quiz] renderNotifDropdown called');
            if (typeof data.coins === 'number') { this.wallet.coins = data.coins; this.updateCoinHud(); }
            const coinMsg = data.coinsAwarded > 0 ? `+${data.coinsAwarded} coins earned` : 'No coins earned';
            overlay.querySelector('.quiz-card').innerHTML = `
              <div class="quiz-header">
                <div class="quiz-title">${icon('bolt')} POST-LAB QUIZ</div>
              </div>
              <div class="quiz-result">
                <div class="quiz-result-score">${data.score} / ${data.total}</div>
                <div class="quiz-result-label">QUESTIONS CORRECT</div>
                <div class="quiz-result-coins">${icon('zap')} ${coinMsg}</div>
                <button class="quiz-result-done" id="quizDone">DONE</button>
              </div>`;
            overlay.querySelector('#quizDone')?.addEventListener('click', close);
          } else {
            close();
          }
        } catch {
          close();
        }
      });
    };
    render();
  }

  renderDashboardSkeleton() {
    return `
      <div class="deck-skel">
        <div class="holo"><div class="skeleton-block" style="width:40%;height:44px;margin-bottom:16px;"></div><div class="skeleton-block" style="width:65%;height:12px;"></div></div>
        <div class="holo"><div class="skeleton-block" style="width:100%;height:120px;"></div></div>
        <div class="holo"><div class="skeleton-block" style="width:100%;height:180px;"></div></div>
      </div>
    `;
  }

  renderLeaderboardSkeletonRows(n = 5) {
    return Array.from({ length: n }).map(() => `
      <tr>
        <td><div class="skeleton-block" style="width:22px;height:16px;"></div></td>
        <td><div class="skeleton-block" style="width:120px;height:16px;"></div></td>
        <td><div class="skeleton-block" style="width:50px;height:16px;"></div></td>
      </tr>
    `).join('');
  }

  getWeeklyPoints() {
    return weeklyPoints(this.progress);
  }

  // ================================================================
  // ONBOARDING (skippable first-time tutorial)
  // ================================================================
  async renderOnboarding(container) {
    let step = 0;
    const totalSteps = 4;

    const steps = [
      {
        title: 'WELCOME, OPERATIVE',
        icon: 'zap',
        body: `<p>Your record is clean. Your mission: master web security through hands-on labs.</p>
               <p>This platform hosts 20 vulnerable web applications across 10 attack categories. Solve them to earn points, coins, and climb the leaderboard.</p>`,
        cta: 'GET STARTED',
      },
      {
        title: 'PICK YOUR FIRST TARGET',
        icon: 'target',
        body: `<p>Each lab is a real vulnerable web application. Choose a difficulty level and find the hidden flag to prove you compromised it.</p>
               <div class="onboard-lab-preview">
                 <div class="onboard-lab-card"><span class="onboard-mod">AUTH</span>Credential Stuffing<span class="onboard-diff easy">EASY</span></div>
                 <div class="onboard-lab-card"><span class="onboard-mod">SQLI</span>UNION Injection<span class="onboard-diff easy">EASY</span></div>
                 <div class="onboard-lab-card"><span class="onboard-mod">XSS</span>Reflected XSS<span class="onboard-diff easy">EASY</span></div>
               </div>`,
        cta: 'NEXT',
      },
      {
        title: 'LAUNCH & EXPLOIT',
        icon: 'terminal',
        body: `<p>Click <strong>ENGAGE</strong> on any lab to open the launch modal. From there:</p>
               <ol>
                 <li>Select difficulty (LOW is easiest)</li>
                 <li>Click <strong>LAUNCH TARGET</strong> to spin up a container</li>
                 <li>Open the in-browser terminal or desktop GUI</li>
                 <li>Find and submit the flag</li>
               </ol>`,
        cta: 'NEXT',
      },
      {
        title: "YOU'RE IN",
        icon: 'flag',
        body: `<p>You're ready to start. Complete labs to earn:</p>
               <ul>
                 <li><strong>Points</strong> — climb the global leaderboard</li>
                 <li><strong>ZAP Coins</strong> — unlock walkthrough solutions</li>
                 <li><strong>Badges</strong> — prove your skills</li>
               </ul>
               <p class="onboard-tip">Tip: Check the Notes page to document your methodology as you go.</p>`,
        cta: 'START HACKING',
      },
    ];

    const render = () => {
      const s = steps[step];
      container.innerHTML = `
        <div class="onboard-wrap">
          <div class="onboard-card holo">
            <div class="onboard-icon">${icon(s.icon)}</div>
            <div class="onboard-title">${s.title}</div>
            <div class="onboard-body">${s.body}</div>
            <div class="onboard-progress">
              ${steps.map((_, i) => `<span class="onboard-dot${i === step ? ' active' : ''}${i < step ? ' done' : ''}"></span>`).join('')}
            </div>
            <div class="onboard-actions">
              ${step > 0 ? '<button class="hud-btn onboard-back" type="button">BACK</button>' : ''}
              <button class="hud-btn onboard-next" type="button">${s.cta}</button>
              ${step < totalSteps - 1 ? '<button class="hud-btn onboard-skip" type="button">Skip Tutorial</button>' : ''}
            </div>
          </div>
        </div>`;

      // Wire buttons
      container.querySelector('.onboard-next')?.addEventListener('click', () => {
        if (step < totalSteps - 1) { step++; render(); }
        else finish(false);
      });
      container.querySelector('.onboard-back')?.addEventListener('click', () => {
        if (step > 0) { step--; render(); }
      });
      container.querySelector('.onboard-skip')?.addEventListener('click', () => finish(true));
    };

    const finish = async (skipped) => {
      // Mark onboarding as completed server-side
      try {
        const { data: { session } } = await supabase.auth.getSession();
        await fetch('/api/users/me/onboarded', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${session?.access_token || ''}` },
        });
      } catch { /* continue even if server fails */ }
      this.userProfile = { ...this.userProfile, onboarded: true };
      this.navigate('dashboard');
    };

    render();
  }

  // ================================================================
  // LABS with search/filter — three views driven by the hash (the existing
  // router re-renders on hashchange, so no second routing system):
  //   #/labs              → catalog (Web Security + Machine covers)
  //   #/labs/categories   → 10 vulnerability category FlipCards
  //   #/labs/<module>     → existing individual labs for that category
  // (pre-existing deep-link format — old bookmarks now land on the
  // category view instead of an expanded card).
  // ================================================================
  async renderLabs(container) {
    // Paint immediately from cached progress so the page appears in the same
    // frame as the navigation; refresh the pwned count when fresh data lands.
    const progressReady = !this._isFresh('labs-progress', 5000)
      ? this.loadProgress().then(() => this._markFetched('labs-progress'))
      : null;
    if (this.currentPage !== 'labs') return;
    const pwned = this.progress.filter(p => p.status === 'completed').length;
    const seg = this.labCatFromHash();
    let view = 'catalog';
    let mod = null;
    if (seg === 'categories') view = 'categories';
    else if (seg === 'machines') view = 'machines';
    else if (seg && MODULES.some(m => m.id === seg)) {
      view = 'category';
      mod = MODULES.find(m => m.id === seg);
    }
    transitionPage(container, `
      <div class="deck deck-labs">

        <header class="deck-section labs-brief" data-nav="BRIEF" data-depth="1">
          <div class="glitch-title" data-text="// MISSION CATALOG">// MISSION CATALOG</div>
          <h1 class="hero-name">Security Labs</h1>
          <p class="hero-meta"><span class="meta-chip"><b>${LABS.length}</b> targets</span><span class="meta-sep" aria-hidden="true">//</span><span class="meta-chip"><b id="labsPwnedCount">${pwned}</b> pwned</span><span class="meta-sep" aria-hidden="true">//</span><span class="meta-chip">difficulty chosen at launch</span></p>
        </header>

        ${view === 'catalog' ? this.labsCatalogHTML(pwned) : ''}
        ${view === 'categories' ? this.labsCategoriesHTML(pwned) : ''}
        ${view === 'category' && mod ? this.labsCategoryHTML(mod) : ''}
        ${view === 'machines' ? this.labsMachinesHTML() : ''}
      </div>
    `, () => {
      this._labsContainer = container; // reused to refresh rows after a flag solve
      this.setupLabsEvents(container, view, mod);
      this.deck = new DashboardDeck(container);
      this.deck.init(this.bg);
      if (this.bg) this.bg.setDeck(this.deck);
      initMotion(container);
      // New view → start at the top (instant under reduced motion).
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      // Fresh progress landed after paint — correct the pwned count in place.
      if (progressReady) {
        progressReady.then(() => {
          if (this.currentPage !== 'labs') return;
          const el = container.querySelector('#labsPwnedCount');
          if (el) el.textContent = String(this.progress.filter(p => p.status === 'completed').length);
        });
      }
    });
  }

  // LEVEL 1 — catalog: two compact cards side by side, same type, bold,
  // no flip. Web Security navigates to the FlipCard grid; Machine Labs
  // navigates to its own view (same VM cards + buttons, no toggle).
  labsCatalogHTML(pwned) {
    return `
        <section class="deck-section" data-nav="CATALOG" data-depth="0.8">
          <h2 class="sr-only">Lab catalog</h2>
          <div class="mini-grid">
            <button class="mini-card" id="labsToggle" type="button" data-goto="#/labs/categories" aria-label="Open Web Security Labs categories">
              <span class="mini-ico" aria-hidden="true">${icon('target')}</span>
              <span class="mini-kicker">CATEGORY</span>
              <span class="mini-title">Web Security Labs</span>
              <span class="mini-sub"><b>${LABS.length}</b> targets · <b>${pwned}</b> pwned</span>
              <span class="mini-cta" aria-hidden="true">OPEN →</span>
            </button>
            <button class="mini-card" type="button" data-goto="#/labs/machines" aria-label="Open Machine Labs">
              <span class="mini-ico" aria-hidden="true">${icon('server')}</span>
              <span class="mini-kicker">CATEGORY</span>
              <span class="mini-title">Machine Labs</span>
              <span class="mini-sub"><b>${MACHINES.length}</b> virtual machines · coming soon</span>
              <span class="mini-cta" aria-hidden="true">OPEN →</span>
            </button>
            <button class="mini-card" id="hardwareLabCard" type="button" onclick="window.open(location.hostname === 'zaplabs.me' ? 'https://studio.zaplabs.me' : 'http://studio.zaplabs.me:3000', '_blank')" aria-label="Open Hardware Lab (Studio)">
              <span class="mini-ico" aria-hidden="true">${icon('cpu')}</span>
              <span class="mini-kicker">CATEGORY</span>
              <span class="mini-title">Hardware Lab</span>
              <span class="mini-sub">IoT & electronics design · ESP32 · Arduino</span>
              <span class="mini-cta" aria-hidden="true">OPEN →</span>
            </button>
          </div>
        </section>`;
  }

  // MACHINE LABS — its own view: the same 4 VM cards + buttons, BACK TO LABS.
  labsMachinesHTML() {
    return `
        <section class="deck-section" data-nav="MACHINES" data-depth="0.8">
          <button type="button" class="labs-back-btn back-to-labs" data-goto="#/labs">← BACK TO LABS</button>
          <header class="websec-header">
            <div class="holo-kicker">// MACHINE LABS</div>
            <h2>Machine Labs</h2>
            <p><b>${MACHINES.length}</b> virtual machines // coming soon</p>
          </header>
          <p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:var(--text2)">Machine labs (full VMs — Kali, VulnHub, Windows AD) are on the roadmap and can't be deployed yet. The web-app labs above are live.</p>
          <div class="machine-grid">${MACHINES.map(m => this.renderMachineRow(m)).join('')}</div>
        </section>`;
  }

  // LEVEL 2 — the 10 vulnerability category FlipCards.
  labsCategoriesHTML(pwned) {
    return `
        <section class="deck-section" data-nav="CATEGORIES" data-depth="0.8">
          <button type="button" class="labs-back-btn back-to-labs" data-goto="#/labs">← BACK TO LABS</button>
          <header class="websec-header">
            <div class="holo-kicker">// WEB SECURITY LABS</div>
            <h2>Web Security Labs</h2>
            <p><b>${LABS.length}</b> targets // <b>${pwned}</b> pwned</p>
          </header>
          <div class="hud-controls labs-filters">
            <div class="hud-search">
              <label for="labSearch" class="sr-only">Search categories</label>
              <span class="hud-search-prefix" aria-hidden="true">$</span>
              <input type="text" id="labSearch" class="hud-input" enterkeyhint="search" autocapitalize="none" autocorrect="off" placeholder="grep categories…">
            </div>
          </div>
          <div class="category-grid" id="categoryGrid">${this.categoryCardsHTML('')}</div>
        </section>`;
  }

  // LEVEL 3 — existing individual labs for one category, reusing renderLabRow.
  labsCategoryHTML(mod) {
    const items = LABS.filter(l => l.module === mod.id);
    const done = items.filter(l => this.isLabPwned(l.id)).length;
    return `
        <section class="deck-section" data-nav="CATEGORY" data-depth="0.8">
          <button type="button" class="labs-back-btn back-to-categories" data-goto="#/labs/categories">← BACK TO CATEGORIES</button>
          <header class="websec-header">
            <div class="holo-kicker">// ${escHtml(mod.name.toUpperCase())}</div>
            <h2>${escHtml(mod.name)}</h2>
            <p><b id="labsCount" aria-live="polite">${items.length}</b> targets // <b>${done}</b> pwned</p>
          </header>
          <div class="hud-controls labs-filters">
            <div class="hud-search">
              <label for="labSearch" class="sr-only">Search ${escHtml(mod.name)} labs</label>
              <span class="hud-search-prefix" aria-hidden="true">$</span>
              <input type="text" id="labSearch" class="hud-input" enterkeyhint="search" autocapitalize="none" autocorrect="off" placeholder="grep labs…">
            </div>
          </div>
          <div class="labs-list" id="labsGrid">${items.map((lab, i) => this.renderLabRow(lab, i)).join('')}</div>
        </section>`;
  }

  // Existing completion state, single lookup both faces share.
  isLabPwned(labId) {
    return this.progress.some(p => p.lab_id === labId && p.status === 'completed');
  }

  categoryLabs(modId) {
    return LABS.filter(l => l.module === modId);
  }

  // FlipCard grid for the categories view, optionally filtered by search.
  // Counts derive from LABS + progress every render — never hardcoded.
  categoryCardsHTML(search = '') {
    const q = search.toLowerCase();
    const groups = MODULES
      .map(mod => ({ mod, items: this.categoryLabs(mod.id) }))
      .filter(g => g.items.length)
      .filter(g => !q
        || g.mod.name.toLowerCase().includes(q)
        || (g.mod.desc || '').toLowerCase().includes(q)
        || g.items.some(l => l.title.toLowerCase().includes(q)
          || l.description.toLowerCase().includes(q)
          || (l.scenario || '').toLowerCase().includes(q)));
    if (!groups.length) return '<div class="category-empty">// no categories match — widen the sweep</div>';
    return groups.map(({ mod, items }) => {
      const done = items.filter(l => this.isLabPwned(l.id)).length;
      return this.flipCardHTML(mod, items, done);
    }).join('');
  }

  flipCardHTML(mod, items, done) {
    // Density adapts the back face to the lab count (never the card size):
    // 2 labs spacious, 3 medium, 4+ dense. Data-driven — no per-module cases.
    const density = items.length >= 4 ? 'is-dense' : items.length === 3 ? 'is-medium' : 'is-normal';
    // Back preview renders EVERY lab in the category (no slice, no cap) —
    // rows are compact so the tallest category (4 labs) still fits the
    // fixed card with the button bottom-pinned.
    const preview = items.map(lab => {
      const pwned = this.isLabPwned(lab.id);
      return `
            <div class="zap-category-lab-preview">
              <span class="lab-status${pwned ? ' pwned' : ''}" aria-hidden="true">${pwned ? '✓' : '○'}</span>
              <span class="lab-preview-name">${escHtml(lab.title)}</span>
              <span class="lab-preview-meta">${escHtml(lab.difficulty.toUpperCase())} · ${this.labPoints(lab)} PTS</span>
            </div>`;
    }).join('');
    return `
      <div class="flip-card zap-flip" role="button" tabindex="0" aria-pressed="false"
        aria-label="${escHtml(mod.name)} security labs — activate to flip" data-module="${mod.id}" data-axis="y">
        <span class="flip-card__shadow" aria-hidden="true"></span>
        <div class="flip-card__rotor">
          <div class="flip-card__face flip-card__face--front" aria-hidden="false">
            <div class="zap-category-face zap-category-front">
              <div class="zap-category-kicker">// MODULE</div>
              <div class="zap-category-icon" aria-hidden="true">${moduleIcon(mod.id)}</div>
              <h3 class="zap-category-title">${escHtml(mod.name)}</h3>
              <p class="zap-category-description">${escHtml(mod.desc || '')}</p>
              <div class="zap-category-stats">
                <span>${items.length} LABS</span>
                <span>${done} PWNED</span>
              </div>
              <div class="zap-category-hint" aria-hidden="true">CLICK TO FLIP ↻</div>
            </div>
            <span class="flip-card__glare" aria-hidden="true"></span>
          </div>
          <div class="flip-card__face flip-card__face--back" aria-hidden="true">
            <div class="zap-category-face zap-category-back ${density}">
              <div class="zap-category-back-header">
                <div class="zap-category-kicker">// CATEGORY</div>
                <h3>${escHtml(mod.name)}</h3>
              </div>
              <div class="zap-category-back-stats">
                <span>${items.length} LABS</span>
                <span>${done} PWNED</span>
              </div>
              <div class="zap-category-preview">${preview}</div>
              <button type="button" class="zap-category-open hud-btn" data-open-category="${mod.id}" aria-label="Open ${escHtml(mod.name)} labs">OPEN CATEGORY →</button>
            </div>
            <span class="flip-card__glare" aria-hidden="true"></span>
          </div>
        </div>
      </div>`;
  }

  // Call after anything changes the page height (expand/collapse a card,
  // filter the list). Recomputes the GSAP ScrollTrigger positions, rebinds the
  // deck rail, and resyncs the background rail camera to the new scroll range —
  // otherwise the scroll parallax/camera drift out of alignment.
  afterLayoutChange() {
    this.deck?.refresh();
    window.ScrollTrigger?.refresh();
    window.dispatchEvent(new Event('scroll')); // re-map bg camera t = scrollY / maxScroll
  }

  setupLabsEvents(container, view, mod) {
    // Hash-driven back buttons (BACK TO LABS / BACK TO CATEGORIES).
    container.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => { location.hash = btn.dataset.goto; });
    });
    // LEVEL 1 mini cards + back buttons navigate by hash (bound above).
    // LEVEL 2 search filters the FlipCard grid; LEVEL 3 search filters that
    // category's rows.
    const searchInput = container.querySelector('#labSearch');
    if (view === 'categories') {
      searchInput?.addEventListener('input', () => this.filterCategories(container));
      bindFlipCards(container);
    } else if (view === 'category') {
      searchInput?.addEventListener('input', () => this.filterLabs(container, mod));
    }

    // OPEN CATEGORY → on the back face: navigate (the flip binder ignores
    // clicks from this button so the card doesn't flip underneath it).
    container.querySelector('#categoryGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-category]');
      if (btn) location.hash = `#/labs/${btn.dataset.openCategory}`;
    });

    // Start buttons (labs) + deploy buttons (machines). Bound ONCE per
    // render: a second pass over the same nodes would stack duplicate
    // click listeners and open the launch modal twice per ENGAGE click.
    this.bindStartButtons(container);

    // Machine labs have no orchestration yet (VMs need Proxmox + console/VPN — a later phase).
    // Be honest rather than faking a deploy: no celebration, no "deploying" — just say it's coming.
    container.querySelectorAll('.machine-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.notifications.show('Machine labs (Kali, VulnHub, Windows AD) are on the roadmap — not available yet.', 'info');
      });
    });
  }

  // Re-render the FlipCard grid for the current search. Counts recompute
  // from LABS + progress, so a flag solved elsewhere reflects here too.
  filterCategories(container) {
    const search = container.querySelector('#labSearch')?.value || '';
    const grid = container.querySelector('#categoryGrid');
    if (!grid) return;
    grid.innerHTML = this.categoryCardsHTML(search);
    bindFlipCards(grid);
    this.afterLayoutChange();
  }

  bindStartButtons(scope) {
    scope.querySelectorAll('.start-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const lab = LABS.find(l => l.id === parseInt(btn.dataset.labId));
        if (lab) this.launchLab(lab);
      });
    });
    scope.querySelectorAll('.quiz-badge[data-lab-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const labId = parseInt(btn.dataset.labId);
        const lab = LABS.find(l => l.id === labId);
        if (lab) this.showPostLabQuiz(labId, lab.title);
      });
    });
  }

  // Engage a lab: pick the difficulty for this session, then submit the flag you
  // captured. The flag is validated server-side (control plane) which writes
  // progress with the service role — so a completion can't be faked client-side.
  async launchLab(lab) {
    // One modal at a time: a second ENGAGE while the launch dialog exists
    // (including its 200ms close fade, or a rapid double-click) is ignored
    // instead of stacking a duplicate overlay + backdrop + listeners.
    if (document.querySelector('.launch-overlay')) return;
    // Paint the modal shell FIRST (same frame as the click) so ENGAGE feels
    // instant. Progress/wallet fill in just below, in parallel, and patch the
    // per-level + walkthrough rows when they land.
    const dataReady = [];
    if (!this._isFresh('labs-progress', 5000)) {
      dataReady.push(this.loadProgress().then(() => this._markFetched('labs-progress')));
    }
    if (!this._isFresh('launch-wallet', 5000)) {
      dataReady.push(this.loadWallet().then(() => this._markFetched('launch-wallet')));
    }
    let selected = ['low', 'medium', 'high'].includes(this.securityLevel) ? this.securityLevel : 'low';
    // Per-level state for this lab: which levels are already solved, and the points
    // each level is worth (low/medium = 3, high = the remainder). A pre-per-level
    // "completed" row (no levels recorded) counts as all three done.
    // NOTE: computed inside paintMeta() so the shell can render before data arrives.
    const totalPts = this.labPoints(lab);
    const hasContainer = this.labHasContainer(lab.id);
    const levelPts = { low: 3, medium: 3, high: Math.max(0, totalPts - 6) };
    const solvedFor = () => {
      const prog = this.progress.find(p => p.lab_id === lab.id);
      return new Set(
        Array.isArray(prog?.levels) && prog.levels.length ? prog.levels
        : (prog?.status === 'completed' ? ['low', 'medium', 'high'] : [])
      );
    };
    const walkLabelFor = (owned) => owned ? 'Full walkthrough' : `Unlock walkthrough (${WALKTHROUGH_COST} coins)`;
    const modName = (MODULES.find(m => m.id === lab.module)?.name || lab.module || '').toUpperCase();
    const overlay = document.createElement('div');
    overlay.className = 'launch-overlay';
    overlay.innerHTML = `
      <div class="launch-modal" role="dialog" aria-modal="true" aria-labelledby="launchTitle">
        <button class="launch-close" type="button" aria-label="Close">${icon('chevron')}</button>
        <div class="holo-kicker">ENGAGE TARGET</div>
        <h3 class="launch-title" id="launchTitle">${escHtml(lab.title)}</h3>
        <p class="launch-meta">${escHtml(modName)} · ${escHtml(lab.difficulty.toUpperCase())} · ${totalPts} PTS</p>
        <div class="launch-primary">
          <div class="launch-primary-left">
            <div class="holo-kicker">MISSION</div>
            ${lab.scenario ? `<p class="launch-scenario"><span class="lab-scenario-tag">SITE</span> ${escHtml(lab.scenario)}</p>` : ''}
            <p class="lab-brief">${escHtml(lab.description)}</p>
            <div class="launch-instance" id="instancePanel">
              <div class="holo-kicker">TARGET INSTANCE</div>
              <div class="inst-idle">
                <p class="inst-hint">Launch a private container for this lab, then open it and capture the flag.</p>
                <button class="onboard-cta" id="instLaunch" type="button">LAUNCH TARGET</button>
              </div>
              <div class="inst-live" hidden>
                <div class="inst-row">
                  <span class="inst-links">
                    <a class="inst-url" id="instDirectUrl" href="#" target="_blank" rel="noopener" hidden>open lab ↗</a>
                    <a class="inst-url inst-fallback" id="instUrl" href="#" target="_blank" rel="noopener">open target ↗</a>
                  </span>
                  <span class="inst-timer" id="instTimer" title="time left">--:--</span>
                </div>
                <div class="inst-actions">
                  <button class="hud-btn accent" id="instConsole" type="button" title="Open an in-browser terminal (curl, sqlmap, nmap…) pointed at this target" aria-label="Open terminal">${icon('terminal')} Terminal</button>
                  <button class="hud-btn accent" id="instConsoleDesktop" type="button" title="Open a full Linux desktop GUI (Burp CE · ZAP · Firefox) pointed at this target" aria-label="Open desktop GUI">${icon('crown')} Desktop GUI</button>
                  <button class="hud-btn" id="instTutor" type="button" title="Ask the AI tutor for a hint on this lab" aria-label="Ask tutor">✦ Tutor</button>
                  <button class="hud-btn" id="instExtend" type="button">+15 min</button>
                  <button class="hud-btn danger" id="instTerminate" type="button">Terminate</button>
                </div>
              </div>
              <div class="launch-msg" id="instMsg" role="status" aria-live="polite"></div>
            </div>
          </div>
          <div class="launch-primary-right">
            <div class="holo-kicker">DIFFICULTY</div>
            <div class="launch-levels" role="radiogroup" aria-label="Difficulty">
          ${['low', 'medium', 'high', 'impossible'].map(l => {
            const isImp = l === 'impossible';
            const s = isImp ? (lab.security.impossible || { label: 'Secure reference build' }) : lab.security[l];
            const c = SECURITY_DESCRIPTIONS[l].color;
            const solved = false; // patched by paintMeta() once progress lands
            const foot = isImp ? 'study · no flag' : `+${levelPts[l]} pts`;
            return `<button class="launch-level ${l === selected ? 'sel' : ''} ${solved ? 'solved' : ''} ${isImp ? 'impossible' : ''}" data-level="${l}" role="radio" aria-checked="${l === selected}">
              <span class="launch-level-name" style="color:${c}">${l.toUpperCase()}</span>
              <span class="launch-level-desc">${escHtml(s?.label || '')}</span>
              <span class="launch-level-prot">${foot}</span>
            </button>`;
          }).join('')}
        </div>
          <div class="holo-kicker lab-actions-kicker">LAB ACTIONS</div>
          <p class="launch-sub">Solve all 3 levels to complete this lab — each awards its own points. <b>Impossible</b> is the secure build: study-only, no flag.</p>
          <div class="launch-flag">
            <label class="holo-kicker" for="flagInput">SUBMIT FLAG</label>
            <div class="flag-row">
              <input id="flagInput" class="hud-input" autocapitalize="none" autocorrect="off" placeholder="launch a target first" autocomplete="off" spellcheck="false" disabled>
              <button class="onboard-cta" id="flagSubmit" type="button" disabled>SUBMIT</button>
            </div>
            <div class="launch-msg" id="flagMsg" role="status" aria-live="polite"></div>
          </div>
        </div>
        </div>
        <section class="mission-attacker-console" aria-label="Attacker console">
          <div id="labsConsoleCard">${this.renderConsolePanel()}</div>
        </section>
        <div class="holo-kicker utilities-kicker">MISSION UTILITIES</div>
        <div class="lab-secondary-panel" id="labSecondaryPanel" hidden>
          <div class="lab-secondary-header">
            <span id="labSecondaryTitle">// INTEL</span>
            <button id="labSecondaryClose" type="button" aria-label="Close panel">×</button>
          </div>
          <div class="lab-secondary-content" id="labSecondaryContent">
            <section data-spage="intel">
              <p class="intel-lead">Stuck? Hints are free. The full step-by-step walkthrough costs <b>${WALKTHROUGH_COST} coins</b> per lab — solve it yourself first to keep your coins.</p>
              <ol class="intel-hints" id="intelHints"></ol>
              <div class="intel-actions">
                <button class="hud-btn" id="hintBtn" type="button">Show a hint</button>
                <button class="hud-btn" id="walkBtn" type="button">${walkLabelFor(this.walletUnlocked(lab.id))}</button>
              </div>
              <p class="intel-coins" id="intelCoins">Balance: <b>${this.wallet?.coins ?? '—'}</b> ZAP coins${this.walletUnlocked(lab.id) ? ' · walkthrough owned ✓' : ''}</p>
            </section>
            <section data-spage="walkthrough" hidden>
              <div class="intel-walk" id="intelWalk" hidden></div>
              <p class="intel-empty" id="intelWalkEmpty">The walkthrough lives here once unlocked — grab it from the INTEL tab.</p>
            </section>
            <section data-spage="discussion" hidden>
              <div class="discussion-list" id="discussionList"></div>
              <div class="comment-input-wrap">
                <textarea class="comment-input" id="commentInput" placeholder="Add a comment... (use [spoiler] for spoilers)" rows="3" maxlength="2000"></textarea>
                <div class="comment-input-actions">
                  <span class="comment-char-count"><span id="commentCharCount">0</span>/2000</span>
                  <button class="hud-btn" id="commentPost" type="button">POST</button>
                </div>
                <div class="comment-replying" id="commentReplying" hidden>
                  <span>Replying to <b id="replyingTo"></b></span>
                  <button class="comment-reply-cancel" id="commentReplyCancel" type="button">CANCEL</button>
                </div>
              </div>
            </section>
            <section data-spage="challenge" hidden>
              <div class="holo-kicker">CHALLENGE A FRIEND</div>
              <div class="challenge-create-form">
                <div class="challenge-search-wrap">
                  <input id="challengeUserSearch" class="hud-input challenge-search" enterkeyhint="search" autocapitalize="none" autocorrect="off" placeholder="Search by username..." autocomplete="off" spellcheck="false">
                  <div class="challenge-search-results" id="challengeSearchResults" hidden></div>
                </div>
                <div class="challenge-preview" id="challengePreview" hidden>
                  <span>Race <b id="challengeTarget"></b> on this lab</span>
                  <button class="btn btn-accent btn-sm" id="challengeSendBtn" type="button">SEND CHALLENGE</button>
                </div>
              </div>
            </section>
          </div>
        </div>
        <div class="lab-secondary-toolbar" role="group" aria-label="Lab extras">
          <button type="button" class="secondary-tab hud-btn" data-secondary="intel">INTEL</button>
          <button type="button" class="secondary-tab hud-btn" data-secondary="walkthrough">WALKTHROUGH</button>
          <button type="button" class="secondary-tab hud-btn" data-secondary="discussion">DISCUSSION</button>
          <button type="button" class="secondary-tab hud-btn" data-secondary="challenge">CHALLENGE</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    let instTimerId = null;
    const close = () => {
      if (instTimerId) { clearInterval(instTimerId); instTimerId = null; }
      overlay.classList.remove('show');
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onDocClick);
      setTimeout(() => overlay.remove(), 200);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      // ESC hierarchy: secondary panel first, then the whole console.
      const panel = overlay.querySelector('#labSecondaryPanel');
      if (panel && !panel.hidden) { closeSecondary(); return; }
      close();
    };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.launch-close').addEventListener('click', close);

    // ── Secondary panel: ONE overlay reusing all four extras. Tabs swap
    //    the visible page + title; nodes (and their state/handlers) persist.
    const secPanel = overlay.querySelector('#labSecondaryPanel');
    const secTitle = overlay.querySelector('#labSecondaryTitle');
    const secContent = overlay.querySelector('#labSecondaryContent');
    const secTabs = [...overlay.querySelectorAll('.secondary-tab')];
    let secReduced = false;
    const TITLES = { intel: '// INTEL', walkthrough: '// WALKTHROUGH', discussion: '// DISCUSSION', challenge: '// CHALLENGE A FRIEND' };
    const paintDiscTitle = () => {
      if (secTitle.dataset.sec === 'discussion') secTitle.textContent = `// DISCUSSION${discTotal ? ` (${discTotal})` : ''}`;
    };
    function openSecondary(type) {
      secReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      secTitle.dataset.sec = type;
      secTitle.textContent = TITLES[type] || type;
      secContent.querySelectorAll('[data-spage]').forEach(pg => { pg.hidden = pg.dataset.spage !== type; });
      secTabs.forEach(t => t.classList.toggle('is-active', t.dataset.secondary === type));
      if (type === 'discussion') { paintDiscTitle(); loadDiscussion(); }
      if (type === 'walkthrough') {
        overlay.querySelector('#intelWalkEmpty').hidden = walkLoaded;
        if (walkOwnedNow && !walkLoaded) fetchAndShow();
      }
      if (secPanel.hidden) {
        secPanel.hidden = false;
        if (!secReduced) requestAnimationFrame(() => requestAnimationFrame(() => secPanel.classList.add('open')));
        else secPanel.classList.add('open');
      }
    }
    function closeSecondary() {
      if (secPanel.hidden) return;
      secPanel.classList.remove('open');
      secTabs.forEach(t => t.classList.remove('is-active'));
      if (secReduced) { secPanel.hidden = true; return; }
      setTimeout(() => { if (!secPanel.classList.contains('open')) secPanel.hidden = true; }, 200);
    }
    secTabs.forEach(t => t.addEventListener('click', () => {
      // Same tab → toggle closed; another tab → swap content in place.
      if (!secPanel.hidden && secTitle.dataset.sec === t.dataset.secondary) closeSecondary();
      else openSecondary(t.dataset.secondary);
    }));
    overlay.querySelector('#labSecondaryClose').addEventListener('click', (e) => { e.stopPropagation(); closeSecondary(); });
    // Clicks on the console behind the panel dismiss the panel only.
    overlay.querySelector('.launch-modal').addEventListener('click', (e) => {
      if (!secPanel.hidden && !secPanel.contains(e.target) && !e.target.closest('.lab-secondary-toolbar')) closeSecondary();
    });

    // Difficulty selection (scored levels are remembered as the default; the
    // unscored "impossible" study build is not remembered).
    overlay.querySelectorAll('.launch-level').forEach(btn => {
      btn.addEventListener('click', () => {
        selected = btn.dataset.level;
        if (selected !== 'impossible') { this.securityLevel = selected; localStorage.setItem('security_level', selected); }
        overlay.querySelectorAll('.launch-level').forEach(b => {
          const on = b === btn;
          b.classList.toggle('sel', on);
          b.setAttribute('aria-checked', String(on));
        });
        const fm = overlay.querySelector('#flagMsg');
        if (selected === 'impossible') { fm.className = 'launch-msg'; fm.textContent = 'Secure build — there is no flag to capture; study the fix.'; }
        else if (fm.textContent.startsWith('Secure build')) fm.textContent = '';
      });
    });

    // ── Intel: progressive hints (client-side, no spoilers of the exact flag) and
    //    the full walkthrough (fetched from the lab's SOLUTION.md, gated by a confirm).
    const hints = Array.isArray(lab.hints) ? lab.hints : [];
    const hintsEl = overlay.querySelector('#intelHints');
    const hintBtn = overlay.querySelector('#hintBtn');
    const walkBtn = overlay.querySelector('#walkBtn');
    const walkEl = overlay.querySelector('#intelWalk');
    let hintsShown = 0;
    if (!hints.length) { hintBtn.disabled = true; hintBtn.textContent = 'No hints yet'; }
    hintBtn.addEventListener('click', () => {
      if (hintsShown >= hints.length) return;
      const li = document.createElement('li');
      li.textContent = hints[hintsShown];
      hintsEl.appendChild(li);
      hintsShown++;
      if (hintsShown >= hints.length) { hintBtn.disabled = true; hintBtn.textContent = 'All hints shown'; }
      else hintBtn.textContent = `Show hint ${hintsShown + 1} of ${hints.length}`;
    });
    let walkLoaded = false;
    let walkOwnedNow = this.walletUnlocked(lab.id);
    const coinsEl = overlay.querySelector('#intelCoins');
    const paintBalance = () => {
      coinsEl.innerHTML = `Balance: <b>${this.wallet?.coins ?? '—'}</b> ZAP coins${walkOwnedNow ? ' · walkthrough owned ✓' : ''}`;
    };
    // Fetch the (now unlocked) walkthrough and render it. The /solution endpoint is
    // server-gated, so it needs the auth header just like submit.
    const fetchAndShow = async () => {
      walkBtn.disabled = true; walkBtn.textContent = 'Loading…';
      try {
        const res = await fetch(`/api/labs/${lab.id}/solution`, { headers: await authHeaders() });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'unavailable');
        walkEl.innerHTML = mdToHtml(data.markdown);
        walkEl.hidden = false;
        walkLoaded = true;
        walkBtn.disabled = false; walkBtn.textContent = 'Hide walkthrough';
        overlay.querySelector('#intelWalkEmpty').hidden = true;
        // Bought (or already owned) from INTEL → land on the result.
        openSecondary('walkthrough');
      } catch {
        walkEl.innerHTML = '<p class="intel-empty">Walkthrough not available for this lab yet.</p>';
        walkEl.hidden = false;
        walkBtn.disabled = false; walkBtn.textContent = walkOwnedNow ? 'Full walkthrough' : walkLabelFor(walkOwnedNow);
      }
    };
    walkBtn.addEventListener('click', async () => {
      if (walkLoaded) { // toggle visibility once fetched
        walkEl.hidden = !walkEl.hidden;
        walkBtn.textContent = walkEl.hidden ? 'Full walkthrough' : 'Hide walkthrough';
        return;
      }
      if (walkOwnedNow) { await fetchAndShow(); return; } // already bought → just show it
      // Not owned: confirm the spend, buy it (server-authoritative), then reveal.
      if (!confirm(`Unlock the full step-by-step walkthrough for this lab for ${WALKTHROUGH_COST} coins? You keep it forever — but try solving it yourself first.`)) return;
      walkBtn.disabled = true; walkBtn.textContent = 'Unlocking…';
      try {
        const res = await fetch(`/api/labs/${lab.id}/unlock`, { method: 'POST', headers: await authHeaders() });
        const data = await res.json();
        if (res.ok && data.ok) {
          walkOwnedNow = true;
          this.wallet.unlocks.add(lab.id);
          if (typeof data.coins === 'number') this.wallet.coins = data.coins;
          paintBalance(); this.updateCoinHud();
          this.notifications.show(`Walkthrough unlocked (−${data.cost ?? WALKTHROUGH_COST} coins)`, 'success', 3000);
          await fetchAndShow();
        } else if (res.status === 402 || data.insufficient) {
          if (typeof data.coins === 'number') { this.wallet.coins = data.coins; paintBalance(); this.updateCoinHud(); }
          walkBtn.disabled = false; walkBtn.textContent = walkLabelFor(false);
          this.notifications.show(data.error || 'Not enough coins.', 'error', 4000);
        } else {
          throw new Error(data.error || 'unlock failed');
        }
      } catch {
        walkBtn.disabled = false; walkBtn.textContent = walkLabelFor(false);
        this.notifications.show('Could not unlock — is the server running and configured?', 'error', 4000);
      }
    });

    // ── Discussion / Comments (lives in the secondary panel; lazy-loads
    //    on first open of the DISCUSSION tab, never touching primary layout)
    const discList = overlay.querySelector('#discussionList');
    const commentInput = overlay.querySelector('#commentInput');
    const commentCharCount = overlay.querySelector('#commentCharCount');
    const commentPost = overlay.querySelector('#commentPost');
    const commentReplying = overlay.querySelector('#commentReplying');
    const replyingTo = overlay.querySelector('#replyingTo');
    const commentReplyCancel = overlay.querySelector('#commentReplyCancel');
    let commentsData = [];
    let replyingToId = null;
    let discLoaded = false;
    let discTotal = 0;

    const renderComments = () => {
      const topLevel = commentsData.filter(c => !c.parentId);
      const repliesMap = {};
      commentsData.filter(c => c.parentId).forEach(c => {
        if (!repliesMap[c.parentId]) repliesMap[c.parentId] = [];
        repliesMap[c.parentId].push(c);
      });
      const timeAgo = (d) => {
        const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return `${Math.floor(s/60)}m ago`;
        if (s < 86400) return `${Math.floor(s/3600)}h ago`;
        return `${Math.floor(s/86400)}d ago`;
      };
      const renderOne = (c, isReply = false) => {
        const myId = this.user?.id;
        const isOwn = c.userId === myId;
        const content = escHtml(c.content)
          .replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/g, '<span class="spoiler" onclick="this.classList.toggle(\'revealed\')">$1</span>');
        return `
          <div class="comment-card${isReply ? ' comment-reply' : ''}" data-comment-id="${c.id}">
            <div class="comment-head">
              <span class="comment-avatar">${escHtml((c.username || '?')[0].toUpperCase())}</span>
              <span class="comment-user">${escHtml(c.username)}</span>
              <span class="comment-time">${timeAgo(c.createdAt)}</span>
            </div>
            <div class="comment-body">${content}</div>
            <div class="comment-actions">
              <button class="comment-upvote${c.userUpvoted ? ' upvoted' : ''}" data-comment-id="${c.id}" type="button">
                ▲ ${c.upvotes || ''}
              </button>
              ${!isReply ? `<button class="comment-reply-btn" data-comment-id="${c.id}" data-username="${escHtml(c.username)}" type="button">Reply</button>` : ''}
              ${isOwn ? `<button class="comment-delete-btn" data-comment-id="${c.id}" type="button">Delete</button>` : ''}
            </div>
            ${!isReply && repliesMap[c.id] ? `<div class="comment-replies">${repliesMap[c.id].map(r => renderOne(r, true)).join('')}</div>` : ''}
          </div>`;
      };
      discList.innerHTML = topLevel.length
        ? topLevel.map(c => renderOne(c)).join('')
        : '<div class="comment-empty">No comments yet. Be the first to share tips or ask for help.</div>';
      // Bind upvote buttons
      discList.querySelectorAll('.comment-upvote').forEach(btn => {
        btn.addEventListener('click', async () => {
          const cid = btn.dataset.commentId;
          try {
            const res = await fetch(`/api/labs/${lab.id}/comments/${cid}/upvote`, { method: 'POST', headers: await authHeaders() });
            const data = await res.json();
            if (data.ok) {
              const c = commentsData.find(x => x.id === cid);
              if (c) { c.userUpvoted = data.userUpvoted; c.upvotes = data.upvotes; }
              renderComments();
            }
          } catch {}
        });
      });
      // Bind reply buttons
      discList.querySelectorAll('.comment-reply-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          replyingToId = btn.dataset.commentId;
          replyingTo.textContent = btn.dataset.username;
          commentReplying.hidden = false;
          commentInput.focus();
        });
      });
      // Bind delete buttons
      discList.querySelectorAll('.comment-delete-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this comment?')) return;
          const cid = btn.dataset.commentId;
          try {
            const res = await fetch(`/api/labs/${lab.id}/comments/${cid}`, { method: 'DELETE', headers: await authHeaders() });
            const data = await res.json();
            if (data.ok) {
              commentsData = commentsData.filter(c => c.id !== cid && c.parentId !== cid);
              renderComments();
              discTotal = commentsData.length;
              paintDiscTitle();
            }
          } catch {}
        });
      });
    };

    async function loadDiscussion() {
      if (discLoaded) return;
      discLoaded = true;
      discList.innerHTML = '<div class="comment-loading">Loading…</div>';
      let serverTotal = null;
      try {
        const res = await fetch(`/api/labs/${lab.id}/comments`, { headers: await authHeaders() });
        const data = await res.json();
        if (data.ok) commentsData = data.comments || [];
        if (typeof data?.total === 'number') serverTotal = data.total;
      } catch { commentsData = []; }
      renderComments();
      // Server total (paged reads): the title counts the thread, not just the page.
      discTotal = serverTotal ?? commentsData.length;
      paintDiscTitle();
    }

    commentInput.addEventListener('input', () => {
      commentCharCount.textContent = commentInput.value.length;
    });

    commentPost.addEventListener('click', async () => {
      const content = commentInput.value.trim();
      if (!content) return;
      commentPost.disabled = true;
      try {
        const res = await fetch(`/api/labs/${lab.id}/comments`, {
          method: 'POST',
          headers: { ...(await authHeaders()), 'content-type': 'application/json' },
          body: JSON.stringify({ content, parent_id: replyingToId }),
        });
        const data = await res.json();
        if (data.ok) {
          commentsData.push(data.comment);
          commentInput.value = '';
          commentCharCount.textContent = '0';
          replyingToId = null;
          commentReplying.hidden = true;
          renderComments();
          discTotal = commentsData.length;
          paintDiscTitle();
        } else {
          this.showToast(data.error || 'Failed to post comment.', 'error');
        }
      } catch { this.showToast('Network error.', 'error'); }
      finally { commentPost.disabled = false; }
    });

    commentReplyCancel.addEventListener('click', () => {
      replyingToId = null;
      commentReplying.hidden = true;
    });

    // ── Challenge a Friend ──
    const challengeSearch = overlay.querySelector('#challengeUserSearch');
    const challengeResults = overlay.querySelector('#challengeSearchResults');
    const challengePreview = overlay.querySelector('#challengePreview');
    const challengeTarget = overlay.querySelector('#challengeTarget');
    const challengeSendBtn = overlay.querySelector('#challengeSendBtn');
    let challengeTargetId = null;
    let challengeTargetUsername = '';
    let challengeSearchTimeout = null;

    challengeSearch.addEventListener('input', () => {
      clearTimeout(challengeSearchTimeout);
      const q = challengeSearch.value.trim();
      if (q.length < 2) { challengeResults.hidden = true; return; }
      challengeSearchTimeout = setTimeout(async () => {
        try {
          const h = await authHeaders();
          const r = await fetch(`/api/users/search?q=${encodeURIComponent(q)}&limit=8`, { headers: h });
          const data = await r.json();
          if (!data.ok || !data.users?.length) { challengeResults.hidden = true; return; }
          challengeResults.innerHTML = data.users.map(u =>
            `<div class="challenge-search-item" data-uid="${u.id}" data-uname="${escHtml(u.username)}">${escHtml(u.username)}</div>`
          ).join('');
          challengeResults.hidden = false;
        } catch { challengeResults.hidden = true; }
      }, 300);
    });

    challengeResults.addEventListener('click', (e) => {
      const item = e.target.closest('.challenge-search-item');
      if (!item) return;
      challengeTargetId = item.dataset.uid;
      challengeTargetUsername = item.dataset.uname;
      challengeTarget.textContent = item.dataset.uname;
      challengePreview.hidden = false;
      challengeResults.hidden = true;
      challengeSearch.value = item.dataset.uname;
    });

    challengeSendBtn.addEventListener('click', async () => {
      if (!challengeTargetId) return;
      challengeSendBtn.disabled = true;
      try {
        const h = await authHeaders();
        const r = await fetch('/api/challenges', {
          method: 'POST', headers: h,
          body: JSON.stringify({ lab_id: lab.id, opponent_username: challengeTargetUsername }),
        });
        const data = await r.json();
        if (data.ok) {
          this.notifications.show('Challenge sent!', 'success', 2000);
          challengePreview.hidden = true;
          challengeSearch.value = '';
          challengeTargetId = null;
          challengeTargetUsername = '';
        } else {
          this.notifications.show(data.error || 'Failed', 'error', 3000);
        }
      } catch {
        this.notifications.show('Network error', 'error', 3000);
      } finally {
        challengeSendBtn.disabled = false;
      }
    });

    // Dismiss the user-search dropdown on outside click. Named (not
    // anonymous) so close() removes it — otherwise every modal open would
    // stack another document-level listener.
    const onDocClick = (e) => {
      if (!challengeResults.hidden && !challengeResults.contains(e.target) && e.target !== challengeSearch) {
        challengeResults.hidden = true;
      }
    };
    document.addEventListener('click', onDocClick);

    // Attacker console lives in this modal (moved off the Labs page — one
    // instance, no duplicates): bind now for instant response, then refresh
    // once live targets + image status load (re-renders the card, rebinds).
    this.bindConsolePanel(overlay);
    this.refreshLabsConsole(overlay);

    // ── Target instance lifecycle (launch → open → extend/terminate) ──
    const instMsg = overlay.querySelector('#instMsg');
    const idleView = overlay.querySelector('.inst-idle');
    const liveView = overlay.querySelector('.inst-live');
    const urlEl = overlay.querySelector('#instUrl');
    const directEl = overlay.querySelector('#instDirectUrl');
    const timerEl = overlay.querySelector('#instTimer');
    const launchBtn = overlay.querySelector('#instLaunch');
    let expiresAt = 0;
    let liveUrl = null; // the running target's URL — passed to the attacker console as its target

    const authHeaders = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      return { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` };
    };
    const fmtLeft = (ms) => {
      const s = Math.max(0, Math.floor(ms / 1000));
      return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    const stopTimer = () => { if (instTimerId) { clearInterval(instTimerId); instTimerId = null; } };
    const tick = () => {
      const left = expiresAt - Date.now();
      timerEl.textContent = fmtLeft(left);
      timerEl.classList.toggle('low', left < 60000);
      if (left <= 0) showIdle('Instance expired.');
    };
    // The flag box is only usable while a target is live — you can't submit a
    // captured flag once the box (instance) is gone (terminated / expired). The
    // server enforces this too; this just keeps the UI honest.
    const flagInput = overlay.querySelector('#flagInput');
    const flagBtn = overlay.querySelector('#flagSubmit');
    const setFlagEnabled = (on) => {
      flagInput.disabled = !on;
      flagBtn.disabled = !on;
      flagInput.placeholder = on ? 'FLAG{...}' : 'launch a target first';
    };
    const showLive = (inst) => {
      expiresAt = inst.expiresAt;
      liveUrl = inst.url;
      urlEl.href = inst.url;
      urlEl.textContent = `${inst.url} ↗`;
      // Direct public hostname (traefik mode only) alongside the same-origin
      // proxy link. Hidden in port mode where no direct route exists.
      if (inst.directUrl) {
        directEl.href = inst.directUrl;
        directEl.textContent = `${inst.directUrl} ↗`;
        directEl.hidden = false;
      } else {
        directEl.hidden = true;
      }
      idleView.hidden = true; liveView.hidden = false;
      instMsg.className = 'launch-msg'; instMsg.textContent = '';
      setFlagEnabled(true);
      stopTimer(); tick(); instTimerId = setInterval(tick, 1000);
      // Show floating overlay with timer + notes (only once per lab session)
      if (!this._foEl || this._foLabId !== lab.id) this._showFloatingOverlay(lab, inst);
      this.refreshLabsConsole(overlay); // console targets changed → update the in-modal list
    };
    const showIdle = (note) => {
      stopTimer();
      liveView.hidden = true; idleView.hidden = false;
      setFlagEnabled(false);
      if (note) { instMsg.className = 'launch-msg'; instMsg.textContent = note; }
      this.refreshLabsConsole(overlay); // console targets changed → update the in-modal list
    };

    // A GET /instances/current that swallows transient network aborts. Starting a
    // lab container makes Docker create a veth/bridge interface on the host, which
    // Chrome sees as a network change and uses to abort in-flight requests
    // (net::ERR_NETWORK_CHANGED). So the fetch that TRIGGERS the launch is exactly
    // the one most likely to be killed — even though the container came up fine.
    // Reads /current, returning both the instance (if up) and any server-recorded
    // background-launch failure. Swallows transient network aborts (returns nulls).
    const readCurrent = async () => {
      try {
        const res = await fetch(`/api/labs/${lab.id}/instances/current`, { headers: await authHeaders() });
        const data = await res.json();
        return {
          instance: (data.ok && data.instance) ? data.instance : null,
          failure: (data.ok && data.failure) ? data.failure : null,
        };
      } catch { return { instance: null, failure: null }; }
    };
    const getCurrentInstance = async () => (await readCurrent()).instance;
    // When the launch request is aborted mid-flight, the container was very likely
    // still created server-side (the POST reached the server). Poll /current a few
    // times to recover it. Returns { instance } once it's up, { failure } if the
    // server reports the background launch failed (stop early, show why), or {} on
    // timeout after all attempts.
    const recoverInstance = async (attempts = 12, delayMs = 1000) => {
      for (let i = 0; i < attempts; i++) {
        await new Promise((r) => setTimeout(r, delayMs));
        const { instance, failure } = await readCurrent();
        if (instance) return { instance };
        if (failure) return { failure };
      }
      return {};
    };

    launchBtn.addEventListener('click', async () => {
      launchBtn.disabled = true;
      instMsg.className = 'launch-msg'; instMsg.textContent = 'Launching target…';
      try {
        const res = await fetch(`/api/labs/${lab.id}/instances`, {
          method: 'POST', headers: await authHeaders(), body: JSON.stringify({ level: selected }),
        });
        const data = await res.json();
        if (data.ok && data.instance) {
          // Reused a running target — returned synchronously.
          showLive(data.instance);
          this.notifications.show(data.instance.reused ? 'Resumed running target' : 'Target launched', 'success');
        } else if (data.ok && data.status === 'starting') {
          // New target: the server ACKed (202) and is creating the container in the
          // background to avoid holding this request open across the network churn.
          // Poll /current until it's up.
          instMsg.className = 'launch-msg'; instMsg.textContent = 'Starting target…';
          const { instance, failure } = await recoverInstance();
          if (instance) {
            showLive(instance);
            this.notifications.show('Target launched', 'success');
          } else {
            instMsg.className = 'launch-msg err';
            instMsg.textContent = failure
              ? failure.error
              : 'Target is taking longer than expected — click LAUNCH again to check.';
          }
        } else {
          instMsg.className = 'launch-msg err'; instMsg.textContent = data.error || 'Launch failed';
        }
      } catch {
        // Likely ERR_NETWORK_CHANGED from Docker churning the host network as the
        // container started — the box is probably up. Recover it before erroring.
        instMsg.className = 'launch-msg'; instMsg.textContent = 'Connection interrupted while the target started — recovering…';
        const { instance, failure } = await recoverInstance();
        if (instance) {
          showLive(instance);
          this.notifications.show('Target launched', 'success');
        } else {
          instMsg.className = 'launch-msg err';
          instMsg.textContent = failure
            ? failure.error
            : 'Launch was interrupted and no running target was found — click LAUNCH again to retry.';
        }
      } finally { launchBtn.disabled = false; }
    });
    overlay.querySelector('#instExtend').addEventListener('click', async () => {
      try {
        const res = await fetch(`/api/labs/${lab.id}/instances/current/extend`, { method: 'POST', headers: await authHeaders() });
        const data = await res.json();
        if (data.ok && data.instance) showLive(data.instance);
      } catch { /* ignore */ }
    });
    overlay.querySelector('#instTerminate').addEventListener('click', async () => {
      try {
        await fetch(`/api/labs/${lab.id}/instances/current`, { method: 'DELETE', headers: await authHeaders() });
      } catch {
        // Removing the container churns the host network too, so the DELETE can be
        // aborted (ERR_NETWORK_CHANGED) even though it took effect server-side.
        // Confirm by polling: if no running instance remains, the terminate worked.
        const stillUp = await getCurrentInstance();
        if (stillUp) {
          // Genuinely still running — one retry.
          try { await fetch(`/api/labs/${lab.id}/instances/current`, { method: 'DELETE', headers: await authHeaders() }); } catch { /* ignore */ }
        }
      }
      showIdle('Instance terminated.');
      this._hideFloatingOverlay();
    });
    overlay.querySelector('#instConsole').addEventListener('click', () => this.openAttackConsole(liveUrl, lab, 'terminal'));
    overlay.querySelector('#instConsoleDesktop').addEventListener('click', () => this.openAttackConsole(liveUrl, lab, 'desktop'));
    overlay.querySelector('#instTutor').addEventListener('click', () => this.askTutor(lab.id));

    // Labs with no container yet: disable launch, explain, and skip the resume
    // check (there can be no instance). Prevents a dead-end 404 on launch.
    if (!hasContainer) {
      launchBtn.disabled = true;
      launchBtn.textContent = 'COMING SOON';
      overlay.querySelector('.inst-hint').textContent = "This lab's target isn't available yet — check back soon.";
    } else {
      // Resume an already-running instance when reopening the modal.
      (async () => {
        const inst = await getCurrentInstance();
        if (inst) showLive(inst);
      })();
    }

    const input = overlay.querySelector('#flagInput');
    const subBtn = overlay.querySelector('#flagSubmit');
    const msg = overlay.querySelector('#flagMsg');
    const submit = () => this.submitFlag(lab, selected, input.value, { subBtn, msg, close });
    subBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

    requestAnimationFrame(() => {
      overlay.classList.add('show');
      document.body.classList.add('modal-open');
      input.focus();
    });

    // Patch per-level solved marks + walkthrough state once the background
    // data lands. No-op if the modal closed first.
    if (dataReady.length) {
      Promise.allSettled(dataReady).then(() => {
        if (!overlay.isConnected) return;
        const solved = solvedFor();
        overlay.querySelectorAll('.launch-level[data-level]').forEach((btn) => {
          const l = btn.dataset.level;
          if (l === 'impossible') return;
          if (solved.has(l)) {
            btn.classList.add('solved');
            const prot = btn.querySelector('.launch-level-prot');
            if (prot) prot.textContent = 'solved ✓';
          }
        });
        walkOwnedNow = this.walletUnlocked(lab.id);
        // Don't clobber an in-flight walkthrough fetch ('Loading…') or a
        // shown walkthrough ('Hide walkthrough').
        if (!walkLoaded && !walkBtn.disabled) walkBtn.textContent = walkLabelFor(walkOwnedNow);
        paintBalance();
      });
    }
  }

  // Validate a captured flag through the control plane. On success the server
  // has already recorded the completion; we refresh the UI to reflect it.
  async submitFlag(lab, level, rawFlag, ui) {
    const flag = (rawFlag || '').trim();
    if (!flag) { ui.msg.className = 'launch-msg err'; ui.msg.textContent = 'Enter a flag.'; return; }
    ui.msg.className = 'launch-msg'; ui.msg.textContent = 'Verifying…';
    ui.subBtn.disabled = true;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/labs/${lab.id}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
        body: JSON.stringify({ flag, level }),
      });
      const data = await res.json();
      if (data.ok) {
        // Keep the local wallet in sync with the server's post-solve balance.
        if (typeof data.coins === 'number') { this.wallet.coins = data.coins; this.updateCoinHud(); }
        // Already-solved level: no points/coins, keep the modal open with a note.
        if (data.already) {
          ui.msg.className = 'launch-msg';
          ui.msg.textContent = `You already solved the ${data.level} level.`;
          await this.loadProgress();
          if (this._labsContainer) this.filterLabs(this._labsContainer);
          return;
        }
        const r = ui.subBtn.getBoundingClientRect();
        celebrate(r.left + r.width / 2, r.top + r.height / 2, data.labCompleted ? 80 : 40);
        const left = (data.remaining || []).length;
        const coinBit = data.coinsAwarded > 0 ? ` · +${data.coinsAwarded} coins` : '';
        const msg = data.labCompleted
          ? `Lab complete: ${lab.title} (+${data.awarded} pts${coinBit})`
          : `${String(data.level || level).toUpperCase()} solved (+${data.awarded} pts${coinBit}) — ${left} level${left === 1 ? '' : 's'} left`;
        this.notifications.show(msg, 'success', 4000);
        // First blood: this player was the FIRST to solve this level of this lab.
        if (data.firstBlood) {
          celebrate(window.innerWidth / 2, 120, 90);
          setTimeout(() => this.notifications.show(`🩸 FIRST BLOOD — you're the first to solve the ${String(data.level || level).toUpperCase()} level of ${lab.title}!`, 'success', 6000), 500);
        }
        // Newly-unlocked achievements (server-evaluated).
        (data.newAchievements || []).forEach((a, i) => {
          setTimeout(() => this.notifications.show(`🏅 Achievement unlocked — ${a.name}: ${a.desc}`, 'success', 6000), 1000 + i * 900);
        });
        ui.close();
        await this.loadProgress();
        await this.loadAchievements();
        if (this._labsContainer) this.filterLabs(this._labsContainer);
        // Post-lab quiz: show after lab completion (all 3 levels solved)
        if (data.labCompleted && QUIZZES[lab.id]) {
          this.showPostLabQuiz(lab.id, lab.title);
        }
      } else {
        ui.msg.className = 'launch-msg err';
        ui.msg.textContent = data.error || 'Incorrect flag';
      }
    } catch {
      ui.msg.className = 'launch-msg err';
      ui.msg.textContent = 'Network error — is the server running?';
    } finally {
      ui.subBtn.disabled = false;
    }
  }

  // Completion hook for when real lab backends land: celebrate, then
  // re-derive level/badges from fresh progress on next dashboard render.
  async onLabCompleted(lab) {
    await this.loadProgress();
    this.notifications.show(`Completed: ${lab.title} (+${lab.points} pts)`, 'success', 4000);
    celebrate(window.innerWidth / 2, window.innerHeight / 2, 80);
    // Points include partial per-level progress (every row's score), not just
    // fully-completed labs — so solving one level shows up immediately.
    const totalPoints = this.progress.reduce((sum, p) => sum + (p.score || 0), 0);
    checkLevelUp(getLevel(totalPoints).level, this.notifications);
  }

  // LEVEL 3 search: filter one category's rows, reusing renderLabRow.
  // `mod` comes from the view; the post-solve refresh path derives it from
  // the hash instead. Called in the categories view, it re-renders the grid
  // so pwned counts refresh after a solve.
  filterLabs(container, mod = null) {
    if (container.querySelector('#categoryGrid')) { this.filterCategories(container); return; }
    const grid = container.querySelector('#labsGrid');
    if (!grid) return;
    const cat = mod?.id || this.labCatFromHash();
    const search = container.querySelector('#labSearch')?.value.toLowerCase() || '';
    const items = LABS.filter(lab => lab.module === cat && (!search
      || lab.title.toLowerCase().includes(search)
      || lab.description.toLowerCase().includes(search)
      || (lab.scenario || '').toLowerCase().includes(search)));

    grid.innerHTML = items.length
      ? items.map((lab, i) => this.renderLabRow(lab, i)).join('')
      : '<div class="labs-empty">// no targets match — widen the sweep</div>';
    const count = container.querySelector('#labsCount');
    if (count) count.textContent = items.length;
    this.bindStartButtons(grid);
    this.afterLayoutChange(); // row count changed → resync scroll systems
  }

  // One lab presented as a single row inside a category view.
  // Difficulty (low/medium/high) is chosen at launch, not shown fixed here.
  renderLabRow(lab, i = 0) {
    const p = this.progress.find(x => x.lab_id === lab.id);
    const done = p?.status === 'completed';
    const levelsDone = done ? 3 : (Array.isArray(p?.levels) ? p.levels.length : 0);
    const available = this.labHasContainer(lab.id);
    const pts = this.labPoints(lab);
    const state = done ? '✓ PWNED' : `${levelsDone}/3 LEVELS`;
    const mastery = p?.mastery || null;
    const masteryBadge = mastery ? `<span class="mastery-badge mastery-${mastery}" title="${mastery.charAt(0).toUpperCase() + mastery.slice(1)} mastery">${mastery === 'gold' ? '🥇' : mastery === 'silver' ? '🥈' : '🥉'}</span>` : '';
    const hasQuiz = QUIZZES[lab.id];
    const quizTaken = this.quizScores?.[lab.id];
    const quizBadge = done && hasQuiz && !quizTaken
      ? `<button class="quiz-badge" data-lab-id="${lab.id}" title="Take quiz for +25 coins">📝 QUIZ</button>`
      : done && hasQuiz && quizTaken
      ? `<span class="quiz-badge taken" title="Quiz completed: ${quizTaken.score}/${quizTaken.total}">✓ QUIZ ${quizTaken.score}/${quizTaken.total}</span>`
      : '';
    const btn = available
      ? `<button class="hud-btn start-btn" data-lab-id="${lab.id}" aria-label="${done ? 'Retry' : 'Engage'} ${escHtml(lab.title)}">${done ? 'RETRY' : 'ENGAGE'}</button>`
      : `<button class="hud-btn start-btn" data-lab-id="${lab.id}" disabled title="Target not available yet" aria-label="${escHtml(lab.title)} — coming soon">SOON</button>`;
    return `
      <div class="lab-row ${done ? 'pwned' : ''} ${available ? '' : 'soon'}" style="--i:${i}">
        <span class="lab-row-ico" aria-hidden="true">${moduleIcon(lab.module)}</span>
        <div class="lab-row-main">
          <div class="lab-row-head">
            <h3 class="lab-name">${lab.title}</h3>${masteryBadge}${quizBadge}
            <span class="diff-chip ${lab.difficulty}" aria-label="Difficulty: ${lab.difficulty}">${lab.difficulty === 'easy' ? '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><polygon points="8,2 14,14 2,14" fill="currentColor"/></svg>' : lab.difficulty === 'medium' ? '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="2" y="2" width="12" height="12" fill="currentColor"/></svg>' : '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><polygon points="8,1 15,6 12,15 4,15 1,6" fill="currentColor"/></svg>'}${lab.difficulty.toUpperCase()}</span>
            ${available ? '' : '<span class="soon-chip">SOON</span>'}
          </div>
          ${lab.scenario ? `<p class="lab-scenario"><span class="lab-scenario-tag">SITE</span> ${escHtml(lab.scenario)}</p>` : ''}
          <p class="lab-brief">${lab.description}</p>
          <div class="lab-sec">
            <span class="lab-sec-key">LEVELS</span>
            <span class="lab-sec-val">LOW · MEDIUM · HIGH</span>
            <span class="lab-sec-prot">${levelsDone}/3 solved</span>
          </div>
        </div>
        <div class="lab-row-end">
          <span class="lab-pts">${pts} PTS</span>
          <span class="lab-state">${state}</span>
          ${btn}
        </div>
      </div>
    `;
  }

  // One virtual machine presented as a card inside the "Machine Labs"
  // section. Same data attributes, button classes, and handlers the rows
  // had — only the layout changed (rows → card grid).
  renderMachineRow(m) {
    return `
      <div class="machine-card">
        <span class="machine-card-ico" aria-hidden="true">${icon(m.icon)}</span>
        <div class="machine-card-head">
          <h3 class="lab-name">${m.name}</h3>
          <span class="diff-chip role-${m.role}">${m.role.toUpperCase()}</span>
          <span class="lab-row-mod">${m.os}</span>
        </div>
        <p class="lab-brief">${m.desc}</p>
        <div class="lab-sec">
          <span class="lab-sec-key">SPECS</span>
          <span class="lab-sec-val">${m.specs}</span>
        </div>
        <div class="machine-card-foot">
          <span class="lab-state">○ ROADMAP</span>
          <button class="hud-btn machine-btn" data-machine-id="${m.id}" aria-disabled="true" aria-label="${escHtml(m.name)} — coming soon">COMING SOON</button>
        </div>
      </div>
    `;
  }

  // ================================================================
  // LEADERBOARD
  // ================================================================
  async renderLeaderboard(container) {
    const html = `
      <div class="deck">
        <header class="deck-section">
          <div class="glitch-title" data-text="// LEADERBOARD">// LEADERBOARD</div>
          <h1 class="hero-name">Leaderboard</h1>
          <p class="hero-meta">Top hackers</p>
        </header>
        <section class="deck-section">
          <div class="leaderboard-wrapper"><table class="leaderboard-table"><thead><tr><th>RANK</th><th>PLAYER</th><th>POINTS</th></tr></thead><tbody id="lbBody">${this.renderLeaderboardSkeletonRows()}</tbody></table></div>
        </section>
      </div>
    `;
    transitionPage(container, html, async () => {
      try {
        await this.loadSeason();
        const board = this.season?.board || [];
        const me = (this.user?.user_metadata?.username || this.user?.email?.split('@')[0] || '').toLowerCase();
        const body = document.getElementById('lbBody');
        if (!body) return;
        if (!board.length) {
          body.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:48px 24px;color:var(--text2);font-size:13px;line-height:1.7">No scores this week yet — clear a lab to claim the board.<br><button class="start-btn" id="lbStart" type="button" style="max-width:280px;margin:16px auto 0">START A LAB</button></td></tr>`;
          document.getElementById('lbStart')?.addEventListener('click', () => this.navigate('labs'));
          return;
        }
        body.innerHTML = board.map((row) => `<tr class="${row.username.toLowerCase() === me ? 'is-me' : ''}"><td><span class="lb-rank">${row.rank === 1 ? `<span class="lb-medal" aria-label="1st place">${icon('medal')}</span>` : `#${row.rank}`}</span></td><td><a href="#/profile/${encodeURIComponent(row.username)}" class="lb-username">${escHtml(row.username)}</a></td><td style="color:var(--accent)">${row.points}</td></tr>`).join('');
      } catch {
        const body = document.getElementById('lbBody');
        if (body) body.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:48px 24px;color:var(--text2);font-size:13px;line-height:1.7">Couldn&apos;t load the standings — check your connection.<br><button class="start-btn" id="lbRetry" type="button" style="max-width:280px;margin:16px auto 0">TRY AGAIN</button></td></tr>`;
        document.getElementById('lbRetry')?.addEventListener('click', () => this.renderLeaderboard(container));
      }
      initMotion(container);
    });
  }

  // ================================================================
  // CHALLENGES
  // ================================================================

  async renderChallenges(container) {
    container.innerHTML = `
      <div class="deck">
        <header class="deck-section">
          <div class="glitch-title" data-text="// CHALLENGES">// CHALLENGES</div>
          <h1 class="hero-name">Challenge a Friend</h1>
          <p class="hero-meta">Race head-to-head on any lab. First to finish wins 50 coins.</p>
        </header>
        <section class="deck-section">
          <div class="challenges-page" id="challengesPage">
            <div class="challenges-section" id="chPending">
              <h3>Pending</h3>
              <div id="pendingList" class="challenge-cards"></div>
            </div>
            <div class="challenges-section" id="chActive">
              <h3>Active</h3>
              <div id="activeList" class="challenge-cards"></div>
            </div>
            <div class="challenges-section" id="chCompleted">
              <h3>Completed</h3>
              <div id="completedList" class="challenge-cards"></div>
            </div>
          </div>
        </section>
      </div>`;

    await this._loadChallenges();

    // Poll every 5s for updates
    this._chPoll = setInterval(() => this._loadChallenges(), 5000);
    container.addEventListener('disconnect', () => { clearInterval(this._chPoll); });
    if (typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver((_, o) => { o.disconnect(); clearInterval(this._chPoll); });
      obs.observe(container, { childList: true, subtree: true });
    }
  }

  async _loadChallenges() {
    try {
      const h = await this._authHeaders();
      const r = await fetch('/api/challenges', { headers: h });
      const data = await r.json();
      if (!data.ok) return;

      const pending = (data.challenges || []).filter(c => c.status === 'pending');
      const active = (data.challenges || []).filter(c => c.status === 'active');
      const completed = (data.challenges || []).filter(c => c.status === 'completed');

      this._renderChallengeList('pendingList', pending, 'pending');
      this._renderChallengeList('activeList', active, 'active');
      this._renderChallengeList('completedList', completed, 'completed');
    } catch (e) {
      console.error('Failed to load challenges:', e);
    }
  }

  _renderChallengeList(containerId, challenges, status) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const section = el.closest('.challenges-section');
    if (section) section.style.display = challenges.length ? '' : 'none';

    const userId = this.user?.id;
    const labById = id => (typeof LABS !== 'undefined' ? LABS.find(l => l.id === id) : null);

    el.innerHTML = challenges.map(ch => {
      const lab = labById(ch.labId);
      const labTitle = lab ? lab.title : ch.labId;
      const isChallenger = ch.challengerId === userId;
      const opponent = isChallenger ? ch.opponentName : ch.challengerName;
      const oppTime = isChallenger ? ch.opponentTime : ch.challengerTime;
      const myTime = isChallenger ? ch.challengerTime : ch.opponentTime;

      let actions = '';
      if (status === 'pending' && !isChallenger) {
        actions = `
          <button class="hud-btn accent challenge-accept-btn" data-challenge-id="${ch.id}" type="button">Accept</button>
          <button class="hud-btn challenge-decline-btn" data-challenge-id="${ch.id}" type="button">Decline</button>`;
      } else if (status === 'active') {
        const expiresAt = ch.startedAt ? new Date(new Date(ch.startedAt).getTime() + 600000) : null;
        const timeLeft = expiresAt ? Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) : 0;
        const min = Math.floor(timeLeft / 60);
        const sec = timeLeft % 60;
        actions = `<span class="challenge-timer">${timeLeft > 0 ? min + ':' + String(sec).padStart(2, '0') : 'EXPIRED'}</span>`;
      } else if (status === 'completed') {
        const won = ch.winnerId === userId;
        const bothDone = ch.challengerTime != null && ch.opponentTime != null;
        actions = bothDone
          ? `<span class="challenge-result ${won ? 'won' : 'lost'}">${won ? 'WON' : 'LOST'}</span>`
          : '<span class="challenge-result timed-out">TIMEOUT</span>';
      }

      return `<div class="challenge-card">
        <div class="challenge-card-header">
          <span class="challenge-vs">${isChallenger ? 'You' : escHtml(opponent || '???')} vs ${isChallenger ? escHtml(opponent || '???') : 'You'}</span>
          <span class="challenge-lab">${escHtml(String(labTitle))}</span>
        </div>
        <div class="challenge-card-body">
          ${status !== 'pending' ? `<span class="challenge-time">${myTime != null ? myTime + 's' : '--'}</span> vs <span class="challenge-time">${oppTime != null ? oppTime + 's' : '--'}</span>` : ''}
          ${actions}
        </div>
      </div>`;
    }).join('');

    // Event delegation for accept/decline buttons
    el.onclick = (e) => {
      const acceptBtn = e.target.closest('.challenge-accept-btn');
      const declineBtn = e.target.closest('.challenge-decline-btn');
      if (acceptBtn) this.acceptChallenge(acceptBtn.dataset.challengeId);
      else if (declineBtn) this.declineChallenge(declineBtn.dataset.challengeId);
    };
  }

  async acceptChallenge(id) {
    const h = await this._authHeaders();
    await fetch(`/api/challenges/${id}/accept`, { method: 'POST', headers: h });
    this._loadChallenges();
  }

  async declineChallenge(id) {
    const h = await this._authHeaders();
    await fetch(`/api/challenges/${id}/decline`, { method: 'POST', headers: h });
    this._loadChallenges();
  }

  // ================================================================
  // CLANS
  // ================================================================

  async renderClans(container) {
    container.innerHTML = `
      <div class="deck">
        <header class="deck-section">
          <div class="glitch-title" data-text="// CLANS">// CLANS</div>
          <h1 class="hero-name">Clans</h1>
          <p class="hero-meta">Join or create a clan. Your lab completions contribute to your clan's score.</p>
        </header>
        <section class="deck-section">
          <div class="clans-page" id="clansPage">
            <div class="clans-my" id="clansMy" hidden>
              <div class="clan-collapsible">
                <button class="clan-collapsible-toggle" id="clanToggle" type="button">
                  <span class="clan-toggle-icon" id="clanToggleIcon">▸</span>
                  <span class="clan-toggle-info" id="clanToggleInfo"></span>
                </button>
                <div class="clan-action-bar" id="clanActionBar" hidden></div>
                <div class="clan-collapsible-body" id="clanBody" hidden>
                  <div class="clan-member-chips" id="clanMembers"></div>
                  <div class="clan-forum" id="clanForum" hidden>
                    <div class="clan-forum-header">
                      <h4>Clan Forum</h4>
                      <span class="clan-unread-badge" id="clanUnreadBadge" hidden></span>
                    </div>
                    <div class="clan-forum-messages" id="clanForumMessages"></div>
                    <div class="clan-typing-indicator" id="clanTypingIndicator" hidden></div>
                    <div class="clan-forum-input-wrap">
                      <textarea id="clanForumInput" class="clan-forum-input" placeholder="Type a message... (use [spoiler]text[/spoiler] for spoilers)" maxlength="2000" rows="2"></textarea>
                      <div class="clan-forum-input-actions">
                        <span class="clan-char-count" id="clanCharCount">0/2000</span>
                        <button class="hud-btn accent" id="clanForumSend" type="button">Send</button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div class="clans-browse" id="clansBrowse">
              <button class="clan-browse-toggle" id="clanBrowseToggle" type="button">
                <span class="clan-toggle-icon" id="clanBrowseIcon">▸</span>
                Browse All Clans
              </button>
              <div class="clan-collapsible-body" id="clanBrowseBody" hidden>
                <div id="clanList" class="clan-cards"></div>
              </div>
            </div>
            <div class="clans-create" id="clansCreate" hidden>
              <button class="hud-btn accent" id="createClanBtn" type="button">${icon('shield')} Create a Clan</button>
            </div>
          </div>
        </section>
      </div>
      <div class="clan-create-modal" id="clanCreateModal" hidden>
        <div class="clan-create-form">
          <h3>Create Clan</h3>
          <input id="clanNameInput" class="hud-input" autocapitalize="none" autocorrect="off" placeholder="Clan name (max 30)" maxlength="30">
          <input id="clanTagInput" class="hud-input" autocapitalize="none" autocorrect="off" placeholder="Tag (max 6)" maxlength="6">
          <textarea id="clanDescInput" class="hud-input" placeholder="Description (optional)" rows="2" maxlength="200"></textarea>
          <div class="clan-create-actions">
            <button class="hud-btn accent" id="clanCreateSubmit" type="button">CREATE</button>
            <button class="hud-btn" id="clanCreateCancel" type="button">CANCEL</button>
          </div>
        </div>
      </div>`;

    await this._loadClans();
    this._setupClanEvents(container);
    // Cleanup forum polling on page disconnect
    container.addEventListener('disconnect', () => { this._stopForumPolling(); });
    const obs = new MutationObserver((_, o) => { o.disconnect(); this._stopForumPolling(); });
    obs.observe(container, { childList: true });
  }

  async _loadClans() {
    try {
      const h = await this._authHeaders();
      const [clansRes, myRes] = await Promise.all([
        fetch('/api/clans', { headers: h }),
        fetch('/api/clans/my', { headers: h }),
      ]);
      const clansData = await clansRes.json();
      const myData = await myRes.json();

      const mySection = document.getElementById('clansMy');
      const createBtn = document.getElementById('clansCreate');
      const forum = document.getElementById('clanForum');
      const toggleInfo = document.getElementById('clanToggleInfo');
      const actionBar = document.getElementById('clanActionBar');
      const clanBody = document.getElementById('clanBody');
      const toggleIcon = document.getElementById('clanToggleIcon');

      if (myData.clan) {
        mySection.hidden = false;
        createBtn.hidden = true;
        const c = myData.clan;
        const m = c.members || [];
        const isLeader = c.myRole === 'leader';
        const otherMembers = m.filter(mem => mem.userId !== this.user?.id);
        const canLeave = !isLeader;

        // Compact toggle info
        toggleInfo.innerHTML = `<span class="clan-tag">[${escHtml(c.tag)}]</span> <span class="clan-name">${escHtml(c.name)}</span> <span class="clan-sep">·</span> <span class="clan-score">${c.score} pts</span> <span class="clan-sep">·</span> <span class="clan-labs">${c.labs} labs</span> <span class="clan-sep">·</span> <span class="clan-members">${m.length} members</span>`;

        // Action bar (always visible below toggle)
        const leader = m.find(mem => mem.role === 'leader');
        const leaderName = leader ? leader.username : '???';
        actionBar.hidden = false;
        actionBar.innerHTML = `
          <span class="clan-leader-name">Leader: ${escHtml(leaderName)}</span>
          <span class="clan-role-tag">${c.myRole}</span>
          ${isLeader && otherMembers.length ? `<button class="hud-btn-sm" id="transferLeaderBtn" type="button">Transfer</button>` : ''}
          ${isLeader ? `<button class="hud-btn-sm danger" id="deleteClanBtn" type="button">Delete</button>` : ''}
          <button class="hud-btn-sm danger" id="leaveClanBtn" type="button" ${!canLeave ? 'disabled title="Transfer leadership first"' : ''}>Leave</button>
          ${isLeader && otherMembers.length ? `
          <div class="clan-transfer-dropdown" id="transferDropdown" hidden>
            <div class="clan-transfer-title">Transfer leadership to:</div>
            <div class="clan-transfer-members">
              ${otherMembers.map(mem => `<button class="hud-btn transfer-member-btn" data-user-id="${mem.userId}" type="button">${escHtml(mem.username)}</button>`).join('')}
            </div>
            <button class="hud-btn" id="transferCancelBtn" type="button">Cancel</button>
          </div>` : ''}`;

        // Member chips in expanded body
        const membersEl = document.getElementById('clanMembers');
        membersEl.innerHTML = m.map(mem =>
          `<span class="clan-member-chip${mem.userId === this.user?.id ? ' is-me' : ''}">${escHtml(mem.username)}</span>`
        ).join('');

        // Leave handler
        document.getElementById('leaveClanBtn')?.addEventListener('click', async () => {
          if (!confirm('Leave this clan?')) return;
          const r = await fetch(`/api/clans/${c.id}/leave`, { method: 'POST', headers: h });
          const d = await r.json();
          if (d.ok) { this.notifications.show('Left clan', 'success', 2000); this._loadClans(); }
          else { this.notifications.show(d.error || 'Failed', 'error', 3000); }
        });
        // Delete handler
        document.getElementById('deleteClanBtn')?.addEventListener('click', async () => {
          if (!confirm('Delete this clan? This cannot be undone.')) return;
          const r = await fetch(`/api/clans/${c.id}`, { method: 'DELETE', headers: h });
          const d = await r.json();
          if (d.ok) { this.notifications.show('Clan deleted', 'success', 2000); this._loadClans(); }
          else { this.notifications.show(d.error || 'Failed', 'error', 3000); }
        });
        // Transfer leadership handlers
        document.getElementById('transferLeaderBtn')?.addEventListener('click', () => {
          document.getElementById('transferDropdown')?.toggleAttribute('hidden');
        });
        document.getElementById('transferCancelBtn')?.addEventListener('click', () => {
          document.getElementById('transferDropdown')?.setAttribute('hidden', '');
        });
        document.querySelectorAll('.transfer-member-btn').forEach(btn => {
          btn.addEventListener('click', async () => {
            const targetId = btn.dataset.userId;
            if (!confirm(`Transfer leadership to ${btn.textContent}?`)) return;
            const r = await fetch(`/api/clans/${c.id}/transfer-leader`, {
              method: 'POST',
              headers: h,
              body: JSON.stringify({ new_leader_id: targetId }),
            });
            const d = await r.json();
            if (d.ok) { this.notifications.show('Leadership transferred', 'success', 2000); this._loadClans(); }
            else { this.notifications.show(d.error || 'Failed', 'error', 3000); }
          });
        });

        // ── Forum ──
        this._clanId = c.id;
        this._clanIsLeader = isLeader;
        this._forumMessages = [];
        this._forumEditing = null;
        this._forumTypingTimer = null;
        forum.hidden = false;
        await this._loadForumMessages();
        this._setupForumEvents();
        this._startForumPolling();

        // Toggle collapsible
        document.getElementById('clanToggle')?.addEventListener('click', () => {
          const expanded = !clanBody.hidden;
          clanBody.hidden = expanded;
          toggleIcon.textContent = expanded ? '▸' : '▾';
          toggleIcon.classList.toggle('open', !expanded);
        });
      } else {
        mySection.hidden = true;
        createBtn.hidden = false;
        forum.hidden = true;
        actionBar.hidden = true;
        clanBody.hidden = true;
        toggleIcon.textContent = '▸';
        toggleIcon.classList.remove('open');
        this._clanId = null;
        this._stopForumPolling();
      }

      // Toggle "Browse All Clans" collapsible
      const browseBody = document.getElementById('clanBrowseBody');
      const browseIcon = document.getElementById('clanBrowseIcon');
      document.getElementById('clanBrowseToggle')?.addEventListener('click', () => {
        const expanded = !browseBody.hidden;
        browseBody.hidden = expanded;
        browseIcon.textContent = expanded ? '▸' : '▾';
        browseIcon.classList.toggle('open', !expanded);
      });

      // Render all clans
      const list = document.getElementById('clanList');
      const clans = clansData.clans || [];
      list.innerHTML = clans.length ? clans.map(c => `
        <div class="clan-card">
          <div class="clan-card-header">
            <span class="clan-tag">[${escHtml(c.tag)}]</span>
            <span class="clan-name">${escHtml(c.name)}</span>
          </div>
          <div class="clan-card-body">
            <span class="clan-score">${c.score} pts</span>
            <span class="clan-labs">${c.labs} labs</span>
            <span class="clan-leader">Leader: ${escHtml(c.leaderName)}</span>
            <span class="clan-members">${c.memberCount} members</span>
            ${!myData.clan ? `<button class="hud-btn accent join-clan-btn" data-clan-id="${c.id}" type="button">JOIN</button>` : ''}
          </div>
        </div>
      `).join('') : '<p class="clan-empty">No clans yet. Be the first to create one!</p>';

      // Join buttons
      list.querySelectorAll('.join-clan-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const r = await fetch(`/api/clans/${btn.dataset.clanId}/join`, { method: 'POST', headers: h });
          const d = await r.json();
          if (d.ok) { this.notifications.show('Joined!', 'success', 2000); this._loadClans(); }
          else { this.notifications.show(d.error || 'Failed', 'error', 3000); btn.disabled = false; }
        });
      });
    } catch (e) {
      console.error('Failed to load clans:', e);
    }
  }

  _setupClanEvents(container) {
    const modal = document.getElementById('clanCreateModal');
    const createBtn = document.getElementById('createClanBtn');
    const cancelBtn = document.getElementById('clanCreateCancel');
    const submitBtn = document.getElementById('clanCreateSubmit');

    const resetForm = () => {
      document.getElementById('clanNameInput').value = '';
      document.getElementById('clanTagInput').value = '';
      document.getElementById('clanDescInput').value = '';
    };

    createBtn?.addEventListener('click', () => { resetForm(); modal.hidden = false; });
    cancelBtn?.addEventListener('click', () => { modal.hidden = true; resetForm(); });
    submitBtn?.addEventListener('click', async () => {
      const name = document.getElementById('clanNameInput').value.trim();
      const tag = document.getElementById('clanTagInput').value.trim();
      const desc = document.getElementById('clanDescInput').value.trim();
      if (!name || !tag) { this.notifications.show('Name and tag required', 'error', 2000); return; }
      submitBtn.disabled = true;
      try {
        const h = await this._authHeaders();
        const r = await fetch('/api/clans', {
          method: 'POST', headers: h,
          body: JSON.stringify({ name, tag, description: desc }),
        });
        const d = await r.json();
        if (d.ok) { this.notifications.show('Clan created!', 'success', 2000); modal.hidden = true; resetForm(); this._loadClans(); }
        else { this.notifications.show(d.error || 'Failed', 'error', 3000); }
      } catch { this.notifications.show('Network error', 'error', 3000); }
      finally { submitBtn.disabled = false; }
    });
  }

  // ── Clan Forum Methods ──

  async _loadForumMessages() {
    if (!this._clanId) return;
    try {
      const h = await this._authHeaders();
      const r = await fetch(`/api/clans/${this._clanId}/messages`, { headers: h });
      const data = await r.json();
      if (!data.ok) return;
      this._forumMessages = data.messages || [];
      this._forumTotal = typeof data.total === 'number' ? data.total : this._forumMessages.length;
      this._clanIsLeader = data.isLeader;
      this._renderForumMessages();
      // Update unread badge
      const badge = document.getElementById('clanUnreadBadge');
      const navBadge = document.getElementById('clanNavBadge');
      if (data.unreadCount > 0) {
        badge.textContent = data.unreadCount;
        badge.hidden = false;
        navBadge.textContent = data.unreadCount;
        navBadge.hidden = false;
      } else {
        badge.hidden = true;
        navBadge.hidden = true;
      }
    } catch (e) {
      console.error('Failed to load forum messages:', e);
    }
  }

  _renderForumMessages() {
    const container = document.getElementById('clanForumMessages');
    if (!container) return;
    const myId = this.user?.id;
    if (!this._forumMessages.length) {
      container.innerHTML = '<div class="clan-forum-empty">No messages yet. Start the conversation!</div>';
      return;
    }
    // Paged reads: say so honestly when the thread exceeds the page.
    const truncatedNote = (typeof this._forumTotal === 'number' && this._forumTotal > this._forumMessages.length)
      ? `<div class="clan-forum-truncated">Showing ${this._forumMessages.length} of ${this._forumTotal} messages</div>`
      : '';
    const timeAgo = (dateStr) => {
      const s = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
      if (s < 60) return 'just now';
      if (s < 3600) return `${Math.floor(s / 60)}m ago`;
      if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
      return `${Math.floor(s / 86400)}d ago`;
    };
    container.innerHTML = truncatedNote + this._forumMessages.map(m => {
      const isOwn = m.userId === myId;
      const isPinned = m.pinned;
      const isEditing = this._forumEditing === m.id;
      const content = escHtml(m.content)
        .replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/g, '<span class="spoiler" onclick="this.classList.toggle(\'revealed\')">$1</span>');
      const editedTag = m.editedAt ? ' <span class="clan-msg-edited">(edited)</span>' : '';
      return `
        <div class="clan-msg${isPinned ? ' clan-msg-pinned' : ''}" data-msg-id="${m.id}">
          ${isPinned ? '<div class="clan-msg-pin-badge">📌 Pinned</div>' : ''}
          <div class="clan-msg-head">
            <span class="clan-msg-avatar">${escHtml((m.username || '?')[0].toUpperCase())}</span>
            <span class="clan-msg-user">${escHtml(m.username)}</span>
            <span class="clan-msg-time">${timeAgo(m.createdAt)}</span>
          </div>
          ${isEditing
            ? `<div class="clan-msg-edit">
                <textarea class="clan-msg-edit-input" maxlength="2000" rows="2">${escHtml(m.content)}</textarea>
                <div class="clan-msg-edit-actions">
                  <button class="hud-btn accent clan-msg-edit-save" data-msg-id="${m.id}" type="button">Save</button>
                  <button class="hud-btn clan-msg-edit-cancel" data-msg-id="${m.id}" type="button">Cancel</button>
                </div>
              </div>`
            : `<div class="clan-msg-body">${content}${editedTag}</div>`
          }
          <div class="clan-msg-actions">
            ${isOwn && !isEditing ? `<button class="clan-msg-action clan-msg-edit-btn" data-msg-id="${m.id}" type="button">Edit</button>` : ''}
            ${(isOwn || this._clanIsLeader) && !isEditing ? `<button class="clan-msg-action clan-msg-delete-btn" data-msg-id="${m.id}" type="button">Delete</button>` : ''}
            ${this._clanIsLeader && !isEditing ? `<button class="clan-msg-action clan-msg-pin-btn" data-msg-id="${m.id}" data-pinned="${isPinned}" type="button">${isPinned ? 'Unpin' : 'Pin'}</button>` : ''}
          </div>
        </div>`;
    }).join('');
    container.scrollTop = container.scrollHeight;
    // Bind message actions
    container.querySelectorAll('.clan-msg-edit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this._forumEditing = btn.dataset.msgId;
        this._renderForumMessages();
      });
    });
    container.querySelectorAll('.clan-msg-edit-cancel').forEach(btn => {
      btn.addEventListener('click', () => {
        this._forumEditing = null;
        this._renderForumMessages();
      });
    });
    container.querySelectorAll('.clan-msg-edit-save').forEach(btn => {
      btn.addEventListener('click', async () => {
        const msgId = btn.dataset.msgId;
        const input = container.querySelector(`.clan-msg-edit[data-msg-id="${msgId}"] .clan-msg-edit-input`);
        const content = input?.value?.trim();
        if (!content) return;
        const h = await this._authHeaders();
        const r = await fetch(`/api/clans/${this._clanId}/messages/${msgId}`, {
          method: 'PATCH', headers: h,
          body: JSON.stringify({ content }),
        });
        const d = await r.json();
        if (d.ok) { this._forumEditing = null; await this._loadForumMessages(); }
        else { this.notifications.show(d.error || 'Failed to edit', 'error', 2000); }
      });
    });
    container.querySelectorAll('.clan-msg-delete-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this message?')) return;
        const h = await this._authHeaders();
        const r = await fetch(`/api/clans/${this._clanId}/messages/${btn.dataset.msgId}`, { method: 'DELETE', headers: h });
        const d = await r.json();
        if (d.ok) await this._loadForumMessages();
        else { this.notifications.show(d.error || 'Failed', 'error', 2000); }
      });
    });
    container.querySelectorAll('.clan-msg-pin-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const h = await this._authHeaders();
        const r = await fetch(`/api/clans/${this._clanId}/messages/${btn.dataset.msgId}/pin`, { method: 'POST', headers: h });
        const d = await r.json();
        if (d.ok) await this._loadForumMessages();
        else { this.notifications.show(d.error || 'Failed', 'error', 2000); }
      });
    });
  }

  _setupForumEvents() {
    const input = document.getElementById('clanForumInput');
    const sendBtn = document.getElementById('clanForumSend');
    const charCount = document.getElementById('clanCharCount');
    if (!input || !sendBtn) return;

    // Char count
    input.addEventListener('input', () => {
      charCount.textContent = `${input.value.length}/2000`;
      // Typing indicator — debounce 3s
      if (this._forumTypingTimer) clearTimeout(this._forumTypingTimer);
      this._forumTypingTimer = setTimeout(async () => {
        if (input.value.trim() && this._clanId) {
          const h = await this._authHeaders();
          fetch(`/api/clans/${this._clanId}/messages/typing`, { method: 'POST', headers: h }).catch(() => {});
        }
      }, 3000);
    });

    // Send message
    const sendMessage = async () => {
      const content = input.value.trim();
      if (!content) return;
      sendBtn.disabled = true;
      try {
        const h = await this._authHeaders();
        const r = await fetch(`/api/clans/${this._clanId}/messages`, {
          method: 'POST', headers: h,
          body: JSON.stringify({ content }),
        });
        const d = await r.json();
        if (d.ok) {
          input.value = '';
          charCount.textContent = '0/2000';
          await this._loadForumMessages();
          // Mark as read
          fetch(`/api/clans/${this._clanId}/messages/read`, { method: 'POST', headers: h }).catch(() => {});
        } else {
          this.notifications.show(d.error || 'Failed to send', 'error', 2000);
        }
      } catch { this.notifications.show('Network error', 'error', 2000); }
      finally { sendBtn.disabled = false; }
    };
    sendBtn.addEventListener('click', sendMessage);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    });

    // Mark as read on view
    if (this._clanId) {
      const h = this._authHeaders();
      h.then(hdr => fetch(`/api/clans/${this._clanId}/messages/read`, { method: 'POST', headers: hdr }).catch(() => {}));
    }
  }

  _startForumPolling() {
    this._stopForumPolling();
    if (!this._clanId) return;
    this._forumPoll = setInterval(async () => {
      await this._loadForumMessages();
      // Also fetch typing indicator
      try {
        const h = await this._authHeaders();
        const tr = await fetch(`/api/clans/${this._clanId}/messages/typing`, { headers: h });
        const td = await tr.json();
        const indicator = document.getElementById('clanTypingIndicator');
        if (td.ok && td.typing?.length) {
          const names = td.typing.map(t => escHtml(t.username)).join(', ');
          indicator.textContent = td.typing.length === 1 ? `${names} is typing...` : `${names} are typing...`;
          indicator.hidden = false;
        } else {
          indicator.hidden = true;
        }
      } catch {}
    }, 5000);
    // Cleanup on page disconnect
    const main = document.getElementById('mainContent');
    if (main) {
      const obs = new MutationObserver((_, o) => { o.disconnect(); this._stopForumPolling(); });
      obs.observe(main, { childList: true });
    }
  }

  _stopForumPolling() {
    if (this._forumPoll) { clearInterval(this._forumPoll); this._forumPoll = null; }
    if (this._forumTypingTimer) { clearTimeout(this._forumTypingTimer); this._forumTypingTimer = null; }
  }

  // ================================================================
  // PROFILE
  // ================================================================
  async renderProfile(container, viewUsername = '') {
    // Determine if viewing own profile or someone else's
    const myUsername = this.user?.user_metadata?.username || this.user?.email?.split('@')[0] || '';
    const isOwn = !viewUsername || viewUsername.toLowerCase() === myUsername.toLowerCase();

    if (isOwn) {
      return this._renderOwnProfile(container);
    }

    // ── Public profile view ───────────────────────────────────────────
    let pubUser = null, pubStats = null;
    try {
      const [uRes, pRes] = await Promise.all([
        fetch(`/api/users/${encodeURIComponent(viewUsername)}`),
        fetch(`/api/users/${encodeURIComponent(viewUsername)}/progress`),
      ]);
      const uData = await uRes.json();
      const pData = await pRes.json();
      if (uData.ok) pubUser = uData.user;
      if (pData.ok) pubStats = pData.stats;
    } catch { /* show error below */ }
    if (this.currentPage !== 'profile') return;

    if (!pubUser) {
      container.innerHTML = `
        <div class="deck">
          <div class="holo" style="text-align:center;padding:60px 20px">
            <div class="holo-kicker">OPERATIVE NOT FOUND</div>
            <p style="margin:12px 0 0;font-size:13px;color:var(--text2)">No operative with username "${escHtml(viewUsername)}" exists.</p>
            <a href="#/leaderboard" class="notif-accept" style="display:inline-block;margin-top:20px;text-decoration:none">BACK TO LEADERBOARD</a>
          </div>
        </div>`;
      return;
    }

    const name = pubUser.username || 'Unknown';
    const joined = pubUser.createdAt ? new Date(pubUser.createdAt).toLocaleDateString() : '—';
    const s = pubStats || {};
    const lvl = getLevel(s.totalPoints || 0);
    const rank = getRank(s.totalPoints || 0);

    const stat = (kicker, value, note) =>
      `<div class="holo"><div class="holo-kicker">${kicker}</div><div class="stat-big">${value}</div><div class="stat-note">${note}</div></div>`;
    const row = (k, v) =>
      `<div class="settings-item"><span class="settings-item-label">${k}</span><span class="settings-item-value">${escHtml(String(v))}</span></div>`;

    const radarData = (s.radar || []).map(r => {
      const mod = MODULES.find(m => m.id === r.module);
      return {
        label: mod ? mod.name : r.module,
        value: r.total > 0 ? r.solved / r.total : 0,
        solved: r.solved,
        total: r.total,
      };
    });

    const html = `
      <div class="deck">
        <header class="deck-section" style="margin-bottom:36px">
          <div class="glitch-title" data-text="// OPERATIVE PROFILE">// OPERATIVE PROFILE</div>
          <h1 class="hero-name">${escHtml(name)}</h1>
          <p class="hero-meta"><span class="meta-chip"><b>LEVEL ${lvl.level}</b></span><span class="meta-sep" aria-hidden="true">·</span><span class="meta-chip">GLOBAL RANK <b>#${rank}</b></span></p>
          <div class="holo" style="display:flex;align-items:center;gap:26px;flex-wrap:wrap;margin-top:20px">
            <div class="avatar-3d">
              <div class="profile-avatar avatar-letter">${escHtml(name[0].toUpperCase())}</div>
            </div>
            <div style="min-width:0">
              ${pubUser.title ? `<span class="hero-title" style="font-size:12px">${escHtml(pubUser.title)}</span>` : ''}
            </div>
          </div>
        </header>

        <section class="deck-section" style="margin-bottom:36px">
          <h2 class="sr-only">Statistics</h2>
          <div class="profile-stats-hud">
            ${stat('POINTS', s.totalPoints || 0, 'total score')}
            ${stat('LABS PWNED', s.labsCompleted || 0, (() => {
              if (!s.avgSolveTime) return `of ${s.totalLabs || LABS.length} targets`;
              const m = Math.floor(s.avgSolveTime / 60), sec = s.avgSolveTime % 60;
              return `avg ${m}m ${sec}s per lab`;
            })())}
            ${(() => {
              const g = s.gold || 0, si = s.silver || 0, b = s.bronze || 0;
              const total = g + si + b;
              return stat('MASTERY', total > 0 ? `${g}🥇 ${si}🥈 ${b}🥉` : '—', 'gold · silver · bronze');
            })()}
          </div>
        </section>

        ${radarData.length ? `
        <section class="deck-section" style="margin-bottom:36px">
          <h2 class="sr-only">Skill Radar</h2>
          <div class="holo">
            <div class="holo-kicker">SKILL RADAR</div>
            ${renderRadarChart(radarData)}
            <p class="chart-headline" aria-hidden="true">${(() => {
              const touched = radarData.filter(r => r.solved > 0).length;
              return touched ? `${touched} of ${radarData.length} modules touched` : 'No modules touched yet';
            })()}</p>
            <details class="chart-data">
              <summary>View skill data as table</summary>
              <table>
                <caption class="sr-only">Solved labs per module</caption>
                <thead><tr><th scope="col">Module</th><th scope="col">Solved</th><th scope="col">Total</th></tr></thead>
                <tbody>${radarData.map(r => `<tr><th scope="row">${escHtml(r.label)}</th><td>${r.solved}</td><td>${r.total}</td></tr>`).join('')}</tbody>
              </table>
            </details>
          </div>
        </section>` : ''}

        <section class="deck-section" style="margin-bottom:36px">
          <div class="holo">
            <h2 class="holo-kicker">ACCOUNT</h2>
            <div class="settings-group" style="margin-bottom:0">
              ${row('Member Since', joined)}
            </div>
          </div>
        </section>
      </div>
    `;
    transitionPage(container, html, () => { initMotion(container); });
  }

  // ── Own profile (private, editable) ────────────────────────────────
  async _renderOwnProfile(container) {
    await Promise.all([this.loadProgress(), this.loadUserProfile()]);
    if (this.currentPage !== 'profile') return;
    const u = this.user;
    const name = u.user_metadata?.username || u.email?.split('@')[0] || 'Hacker';
    const completed = this.progress.filter(p => p.status === 'completed');
    const points = this.progress.reduce((sum, p) => sum + (p.score || 0), 0);
    const lvl = getLevel(points);
    const rank = getRank(points);
    const badges = this.getEarnedBadges(completed).length;
    const joined = u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—';
    const earnedTitles = this.achievements?.titles || [];
    const activeTitle = this.userProfile?.title || null;

    const stat = (kicker, value, note) =>
      `<div class="holo"><div class="holo-kicker">${kicker}</div><div class="stat-big">${value}</div><div class="stat-note">${note}</div></div>`;
    const row = (k, v, extra = '') =>
      `<div class="settings-item"><span class="settings-item-label">${k}</span><span class="settings-item-value"${extra}>${escHtml(v)}</span></div>`;

    const html = `
      <div class="deck">

        <header class="deck-section" style="margin-bottom:36px">
          <div class="glitch-title" data-text="// OPERATIVE PROFILE">// OPERATIVE PROFILE</div>
          <div class="holo" style="display:flex;align-items:center;gap:26px;flex-wrap:wrap">
            <div class="avatar-3d" id="avatarStage">
              <canvas id="avatarCanvas" aria-hidden="true"></canvas>
              <div class="profile-avatar avatar-letter">${escHtml(name[0].toUpperCase())}</div>
              <span class="avatar-hint">click me</span>
            </div>
            <div style="min-width:0">
              <h1 class="hero-name" style="font-size:clamp(28px,4vw,40px);margin:0">${escHtml(name)}</h1>
              ${activeTitle ? (() => { const t = earnedTitles.find(x => x.key === activeTitle); return t ? `<span class="hero-title" style="font-size:12px">${escHtml(t.title)}</span>` : ''; })() : ''}
              <div class="hero-meta"><span class="meta-chip">${escHtml(u.email)}</span><span class="meta-sep" aria-hidden="true">·</span><span class="meta-chip"><b>LEVEL ${lvl.level}</b></span><span class="meta-sep" aria-hidden="true">·</span><span class="meta-chip">GLOBAL RANK <b>#${rank}</b></span></div>
            </div>
          </div>
        </header>

        <section class="deck-section" style="margin-bottom:36px">
          <h2 class="sr-only">Statistics</h2>
          <div class="profile-stats-hud">
            ${stat('POINTS', points, 'total score')}
            ${stat('LABS PWNED', completed.length, (() => {
              const withTime = completed.filter(p => p.time_taken > 0);
              if (!withTime.length) return `of ${LABS.length} targets`;
              const avg = Math.round(withTime.reduce((s, p) => s + p.time_taken, 0) / withTime.length);
              const m = Math.floor(avg / 60), s = avg % 60;
              return `avg ${m}m ${s}s per lab`;
            })())}
            ${stat('BADGES', badges, 'unlocked')}
            ${(() => {
              const gold = this.progress.filter(p => p.mastery === 'gold').length;
              const silver = this.progress.filter(p => p.mastery === 'silver').length;
              const bronze = this.progress.filter(p => p.mastery === 'bronze').length;
              const total = gold + silver + bronze;
              return stat('MASTERY', total > 0 ? `${gold}🥇 ${silver}🥈 ${bronze}🥉` : '—', 'gold · silver · bronze');
            })()}
          </div>
        </section>

        <section class="deck-section" style="margin-bottom:36px">
          <h2 class="sr-only">Skill Radar</h2>
          <div class="holo">
            <div class="holo-kicker">SKILL RADAR</div>
            ${renderRadarChart(MODULES.map(m => {
              const modLabs = LABS.filter(l => l.module === m.id);
              const solved = modLabs.filter(l => completed.some(p => p.lab_id === l.id)).length;
              return {
                label: m.name,
                value: modLabs.length > 0 ? solved / modLabs.length : 0,
                solved,
                total: modLabs.length,
              };
            }))}
            <p class="chart-headline" aria-hidden="true">${(() => {
              const touched = MODULES.filter(m => LABS.filter(l => l.module === m.id).some(l => completed.some(p => p.lab_id === l.id))).length;
              return touched ? `${touched} of ${MODULES.length} modules touched` : 'No modules touched yet';
            })()}</p>
            <details class="chart-data">
              <summary>View skill data as table</summary>
              <table>
                <caption class="sr-only">Solved labs per module</caption>
                <thead><tr><th scope="col">Module</th><th scope="col">Solved</th><th scope="col">Total</th></tr></thead>
                <tbody>${MODULES.map(m => {
                  const modLabs = LABS.filter(l => l.module === m.id);
                  const solved = modLabs.filter(l => completed.some(p => p.lab_id === l.id)).length;
                  return `<tr><th scope="row">${escHtml(m.name)}</th><td>${solved}</td><td>${modLabs.length}</td></tr>`;
                }).join('')}</tbody>
              </table>
            </details>
          </div>
        </section>

        <section class="deck-section" style="margin-bottom:36px">
          <div class="holo">
            <h2 class="holo-kicker">TITLES</h2>
            <p style="margin:0 0 12px;font-size:11px;color:var(--text2)">Select a title to display on your profile and leaderboard.</p>
            <div class="title-grid">
              ${earnedTitles.length ? earnedTitles.map(t => `
                <button class="title-chip${activeTitle === t.key ? ' active' : ''}" data-title="${escHtml(t.key)}" type="button">
                  <span class="title-chip-name">${escHtml(t.title)}</span>
                  <span class="title-chip-desc">${escHtml(t.desc)}</span>
                </button>
              `).join('') : '<p style="margin:0;font-size:12px;color:var(--text2)">No titles unlocked yet. Complete labs to earn titles.</p>'}
            </div>
          </div>
        </section>

        <section class="deck-section" style="margin-bottom:36px">
          <div class="holo">
            <h2 class="holo-kicker">ACCOUNT</h2>
            <div class="settings-group" style="margin-bottom:0">
              ${row('Email', u.email)}
              <div class="settings-item">
                <span class="settings-item-label">Username</span>
                <span class="settings-item-value" id="usernameDisplay">${escHtml(name)}</span>
                <button class="settings-edit-btn" id="editUsernameBtn" aria-label="Edit username">EDIT</button>
              </div>
              <div class="settings-item" id="usernameEditRow" hidden>
                <span class="settings-item-label">Username</span>
                <span class="settings-item-value">
                  <input id="usernameInput" type="text" class="settings-input" autocapitalize="none" autocorrect="off" value="${escHtml(name)}" minlength="3" maxlength="24" pattern="[A-Za-z0-9_.\\-]{3,24}" autocomplete="off">
                  <button class="settings-save-btn" id="saveUsernameBtn">SAVE</button>
                  <button class="settings-cancel-btn" id="cancelUsernameBtn">CANCEL</button>
                </span>
              </div>
              ${row('Member Since', joined)}
              ${row('Default Security', this.securityLevel)}
              ${row('Two-Factor Auth', 'Coming soon')}
              <div class="settings-item">
                <span class="settings-item-label">Motion</span>
                <span class="settings-item-value">
                  <button class="settings-edit-btn" id="motionToggle" aria-pressed="false" aria-label="Reduce background motion">FULL</button>
                </span>
              </div>
            </div>
          </div>
        </section>

        <section class="deck-section">
          <div class="holo">
            <h2 class="holo-kicker">DANGER ZONE</h2>
            <button class="logout-btn" id="logoutBtn">LOGOUT</button>
          </div>
        </section>

      </div>
    `;
    transitionPage(container, html, () => {
      document.getElementById('logoutBtn')?.addEventListener('click', async () => {
        try { await fetch('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
        // Wipe this account's tutor threads so the next user on this machine
        // never opens the tutor onto someone else's conversation.
        try { new AssistantPanel().purgeStored(); } catch { /* ignore */ }
        window.location.href = '/';
      });

      // Motion preference: manual override over OS setting, pauses 3D bg
      const motionBtn = document.getElementById('motionToggle');
      const applyMotion = (mode) => {
        const reduced = mode === 'reduced';
        document.body.classList.toggle('motion-reduced', reduced);
        if (motionBtn) {
          motionBtn.textContent = reduced ? 'REDUCED' : 'FULL';
          motionBtn.setAttribute('aria-pressed', String(reduced));
        }
        try {
          if (reduced) this.bg?.stop();
          else if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) this.bg?.start();
        } catch { /* bg not ready */ }
      };
      if (motionBtn) {
        const stored = (() => { try { return localStorage.getItem('zaplabs_motion'); } catch { return null; } })();
        const initial = stored || (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full');
        applyMotion(initial);
        motionBtn.addEventListener('click', () => {
          const next = document.body.classList.contains('motion-reduced') ? 'full' : 'reduced';
          try { localStorage.setItem('zaplabs_motion', next); } catch { /* ignore */ }
          applyMotion(next);
        });
      }

      // Username edit toggle
      const editBtn = document.getElementById('editUsernameBtn');
      const display = document.getElementById('usernameDisplay');
      const editRow = document.getElementById('usernameEditRow');
      const input = document.getElementById('usernameInput');
      const saveBtn = document.getElementById('saveUsernameBtn');
      const cancelBtn = document.getElementById('cancelUsernameBtn');
      if (editBtn && display && editRow && input) {
        editBtn.addEventListener('click', () => {
          display.parentElement.hidden = true;
          editBtn.hidden = true;
          editRow.hidden = false;
          input.focus();
          input.select();
        });
        cancelBtn?.addEventListener('click', () => {
          editRow.hidden = true;
          display.parentElement.hidden = false;
          editBtn.hidden = false;
          input.value = name;
        });
        saveBtn?.addEventListener('click', async () => {
          const val = input.value.trim();
          if (!val || val.length < 3 || val.length > 24) { this.showToast('Username must be 3–24 characters', 'error'); return; }
          if (!/^[A-Za-z0-9_.-]+$/.test(val)) { this.showToast('Username: letters/numbers/_.- only', 'error'); return; }
          saveBtn.disabled = true;
          try {
            const { data: { session } } = await supabase.auth.getSession();
            const res = await fetch('/api/users/username', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
              body: JSON.stringify({ username: val }),
            });
            const data = await res.json();
            if (!data.ok) { this.showToast(data.error || 'Update failed', 'error'); return; }
            await supabase.auth.updateUser({ data: { username: val } });
            display.textContent = val;
            editRow.hidden = true;
            display.parentElement.hidden = false;
            editBtn.hidden = false;
            this.showToast('Username updated', 'success');
          } catch { this.showToast('Network error', 'error'); }
          finally { saveBtn.disabled = false; }
        });
      }

      // Title chip click → set active title
      container.querySelectorAll('.title-chip').forEach(chip => {
        chip.addEventListener('click', async () => {
          const titleKey = chip.dataset.title;
          const newTitle = activeTitle === titleKey ? null : titleKey;
          try {
            const { data: { session } } = await supabase.auth.getSession();
            const res = await fetch('/api/users/title', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
              body: JSON.stringify({ title: newTitle }),
            });
            const data = await res.json();
            if (data.ok) {
              this.userProfile.title = newTitle;
              container.querySelectorAll('.title-chip').forEach(c => c.classList.toggle('active', c.dataset.title === newTitle));
              this.showToast(newTitle ? 'Title updated.' : 'Title removed.', 'success');
            } else {
              this.showToast(data.error || 'Could not update title.', 'error');
            }
          } catch { this.showToast('Network error.', 'error'); }
        });
      });

      this.initAvatar();
      initMotion(container);
    });
  }

  // Interactive 3D character on the profile (idles, waves on hover, reacts on
  // click). Skipped when WebGL is unavailable — the letter avatar stays as the
  // fallback. Lazy-imported so it never affects other pages.
  initAvatar() {
    const canvas = document.getElementById('avatarCanvas');
    const stage = document.getElementById('avatarStage');
    if (!canvas || !stage || !webglAvailable()) return;
    import('./avatar.js').then(({ ProfileAvatar }) => {
      if (this.currentPage !== 'profile') return; // navigated away mid-load
      this.avatar = new ProfileAvatar(canvas);
      this.avatar.load('/models/avatar.glb')
        .then(() => stage.classList.add('avatar-live')) // reveal canvas, hide letter
        .catch((err) => {
          console.warn('[avatar] failed to load, keeping letter fallback', err);
          this.avatar?.dispose();
          this.avatar = null;
        });
    });
  }

  // ================================================================
  // HELPERS
  // ================================================================
  async loadProgress() {
    // Server-read (GET /api/progress): no client JWT needed anymore.
    try {
      const res = await fetch('/api/progress');
      const data = await res.json().catch(() => ({}));
      this.progress = (data && data.ok && Array.isArray(data.progress)) ? data.progress : [];
    } catch { this.progress = []; }
  }

  async loadUserProfile() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/users/me', { headers: { Authorization: `Bearer ${session?.access_token || ''}` } });
      const data = await res.json();
      this.userProfile = data.ok ? data.user : { onboarded: true, username: null, title: null };
    } catch { this.userProfile = { onboarded: true, username: null, title: null }; }
  }

  // Server-authoritative lab catalog: per-lab points (drives level-point display so
  // it can't drift from what the server awards) + whether a container exists.
  async loadCatalog() {
    try {
      const res = await fetch('/api/labs/catalog');
      const data = await res.json();
      this.catalog = {};
      (data.labs || []).forEach((l) => { this.catalog[l.id] = l; });
    } catch { this.catalog = {}; }
  }

  // ZAP-coin wallet: balance + which lab walkthroughs are owned. Server-authoritative
  // (server/wallet.js); the client only reads it for display. coins === null means the
  // coin economy isn't configured (or the user isn't signed in) — the UI shows "—".
  async loadWallet() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/wallet', {
        headers: { Authorization: `Bearer ${session?.access_token || ''}` },
      });
      const data = await res.json();
      if (data.ok) this.wallet = { coins: data.coins, unlocks: new Set(data.unlocks || []) };
    } catch { /* keep the prior wallet on a transient failure */ }
  }

  walletUnlocked(labId) {
    return this.wallet?.unlocks instanceof Set && this.wallet.unlocks.has(labId);
  }

  // Live-patch the coin count in the dashboard hero (when it's on screen) so a
  // purchase/award reflects without a full re-render.
  updateCoinHud() {
    const el = document.querySelector('.hero-coins b');
    if (el && this.wallet?.coins != null) el.textContent = this.wallet.coins;
  }

  // The signed-in user's achievement wall (earned + full catalog). Server-evaluated.
  async loadAchievements() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/achievements', { headers: { Authorization: `Bearer ${session?.access_token || ''}` } });
      const data = await res.json();
      if (data.ok) this.achievements = { earned: data.earned || [], catalog: data.catalog || [], titles: data.titles || [] };
    } catch { /* keep prior on transient failure */ }
  }

  async loadDaily() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/daily', { headers: { Authorization: `Bearer ${session?.access_token || ''}` } });
      const data = await res.json();
      this.daily = data.ok ? data.daily : null;
    } catch { this.daily = null; }
  }

  async loadQuizScores() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/quiz/scores', { headers: { Authorization: `Bearer ${session?.access_token || ''}` } });
      const data = await res.json();
      if (data.ok) {
        this.quizScores = { ...this.quizScores, ...data.scores };
      }
    } catch { /* keep existing scores */ }
  }

  // Current-season leaderboard (public, sanitized to username + points).
  async loadSeason() {
    try {
      const res = await fetch('/api/leaderboard/season');
      const data = await res.json();
      if (data.ok) this.season = { board: data.board || [], season: data.season || null };
    } catch { /* keep prior */ }
  }

  // Past season champions (hall of fame) — populated by the weekly rollover.
  async loadSeasonResults() {
    try {
      const res = await fetch('/api/leaderboard/season/results');
      const data = await res.json();
      if (data.ok) this.seasonResults = data.results || [];
    } catch { /* keep prior */ }
  }

  renderSeasonChampions() {
    if (!this.seasonResults.length) return '';
    const rows = this.seasonResults.slice(0, 4).map(r => `
      <li class="champ-row">
        <span class="champ-crown" aria-hidden="true">${icon('crown')}</span>
        <span class="champ-season">${escHtml(r.seasonId)}</span>
        <span class="champ-name">${escHtml(r.username)}</span>
        <span class="champ-pts">${r.points} pts</span>
      </li>`).join('');
    return `<div class="season-champions"><div class="champ-head">// PAST CHAMPIONS</div><ol class="champ-list">${rows}</ol></div>`;
  }

  // Achievement tiles: earned ones lit, locked ones dimmed with their unlock hint.
  renderAchievements() {
    const cat = this.achievements.catalog;
    if (!cat.length) return '<div class="ach-empty">// achievements load when the server is configured</div>';
    return cat.map(a => `
      <div class="ach-tile ${a.earned ? 'earned' : 'locked'}" title="${escHtml(a.desc)}">
        <span class="ach-ico" aria-hidden="true">${icon(a.icon) || icon('medal')}</span>
        <span class="ach-name">${escHtml(a.name)}</span>
        <span class="ach-desc">${escHtml(a.desc)}</span>
      </div>`).join('');
  }

  // Weekly-season standings; empty state until someone scores this week.
  renderSeasonBoard() {
    const board = this.season.board;
    if (!board.length) return '<div class="ach-empty">// no scores yet this season — solve a level to claim the top spot</div>';
    const me = (this.user?.user_metadata?.username || this.user?.email?.split('@')[0] || '').toLowerCase();
    return `<ol class="season-list">${board.map(row => `
      <li class="season-row ${row.username.toLowerCase() === me ? 'is-me' : ''}">
        <span class="season-rank">#${row.rank}</span>
        <span class="season-name">${escHtml(row.username)}</span>
        <span class="season-pts">${row.points}</span>
      </li>`).join('')}</ol>`;
  }

  // The caller's live lab instances (console targets) + which console images are built.
  async loadTargets() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const auth = { Authorization: `Bearer ${session?.access_token || ''}` };
      const [t, s] = await Promise.all([
        fetch('/api/attacker/targets', { headers: auth }).then(r => r.json()).catch(() => ({})),
        fetch('/api/attacker/status').then(r => r.json()).catch(() => ({})),
      ]);
      if (t.ok) this.targets = t.targets || [];
      if (s.ok && s.images) this.consoleImages = s.images;
    } catch { /* keep prior */ }
  }

  // The attacker-console panel (mode toggle + live targets + bare launch).
  // Rendered once per open mission console — the single instance lives in
  // the modal, so its IDs stay unique and listeners bind exactly once.
  renderConsolePanel() {
    const on = (v) => this.consoleVariant === v;
    return `
      <div class="holo-kicker">${icon('terminal')} Attacker Console</div>
      <p class="console-blurb">Attack a running target from the browser — no local tooling. Launch a lab above, then attack it here.</p>
      <div class="console-mode" role="radiogroup" aria-label="Console mode">
        <button class="console-mode-btn ${on('terminal') ? 'on' : ''}" data-variant="terminal" role="radio" aria-checked="${on('terminal')}" type="button">${icon('terminal')} Terminal <span>curl · nmap · sqlmap</span></button>
        <button class="console-mode-btn ${on('desktop') ? 'on' : ''}" data-variant="desktop" role="radio" aria-checked="${on('desktop')}" type="button">${icon('crown')} Desktop GUI <span>Burp · ZAP · Firefox</span></button>
      </div>
      <div class="console-mode-note" id="consoleModeNote"></div>
      <div class="console-targets">${this.renderConsoleTargets()}</div>
      ${this.targets.length
        ? `<button class="console-bare-link" id="consoleBare" type="button" title="Open a blank console with no target (practice / manual work)">+ open a blank console (no target)</button>`
        : `<button class="hud-btn" id="consoleBare" type="button" title="Open the console with no target attached (practice / try commands)">Open console without a target</button>`}
    `;
  }

  // Wire the console panel's controls (mode toggle + attack/bare launch) within `scope`.
  bindConsolePanel(scope) {
    const modeNote = scope.querySelector('#consoleModeNote');
    const paintMode = () => {
      scope.querySelectorAll('.console-mode-btn').forEach(b => {
        const sel = b.dataset.variant === this.consoleVariant;
        b.classList.toggle('on', sel); b.setAttribute('aria-checked', sel ? 'true' : 'false');
      });
      if (modeNote) {
        if (this.consoleVariant === 'desktop' && !this.consoleImages.desktop) {
          modeNote.className = 'console-mode-note warn';
          modeNote.textContent = 'Desktop image not built yet — run: bash attacker/build-desktop.sh';
        } else if (this.consoleVariant === 'desktop') {
          modeNote.className = 'console-mode-note';
          modeNote.textContent = 'Full Linux desktop (Burp CE · ZAP · Firefox) streamed in the browser. Heavier — takes ~15s to boot.';
        } else {
          modeNote.className = 'console-mode-note'; modeNote.textContent = '';
        }
      }
    };
    scope.querySelectorAll('.console-mode-btn').forEach(b =>
      b.addEventListener('click', () => { this.consoleVariant = b.dataset.variant; paintMode(); }));
    paintMode();
    scope.querySelector('#consoleBare')?.addEventListener('click', () => this.openAttackConsole('', null, this.consoleVariant));
    scope.querySelectorAll('.ct-attack').forEach(btn => btn.addEventListener('click', () => {
      const lab = LABS.find(l => l.id === Number(btn.dataset.labId)) || null;
      this.openAttackConsole(btn.dataset.url, lab, this.consoleVariant);
    }));
  }

  // Load live targets + image status, then (re)render the console card and rebind it.
  async refreshLabsConsole(container) {
    await this.loadTargets();
    const card = container.querySelector('#labsConsoleCard');
    if (card) { card.innerHTML = this.renderConsolePanel(); this.bindConsolePanel(container); }
  }

  // ── Lab Notes ──────────────────────────────────────────────────────────────
  async loadNote(labId) {
    try {
      const res = await fetch(`/api/labs/${labId}/notes`, { headers: await this._authHeaders() });
      const data = await res.json();
      return data.ok ? data.note : null;
    } catch { return null; }
  }

  async saveNote(labId, content) {
    try {
      const res = await fetch(`/api/labs/${labId}/notes`, {
        method: 'PUT', headers: { ...(await this._authHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      return (await res.json()).ok;
    } catch { return false; }
  }

  async _authHeaders() {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      return { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` };
    } catch { return { 'content-type': 'application/json', Authorization: 'Bearer ' }; }
  }

  // Rows of running targets, each with an "Attack" button; empty state when nothing's live.
  renderConsoleTargets() {
    if (!this.targets.length) {
      return '<div class="ach-empty">// no running targets — launch a lab first, then attack it here</div>';
    }
    return this.targets.map(t => {
      const lab = LABS.find(l => l.id === t.labId);
      const title = lab ? lab.title : `Lab ${t.labId}`;
      const left = Math.max(0, Math.floor((t.expiresAt - Date.now()) / 60000));
      return `
        <div class="console-target-row">
          <span class="ct-name">${escHtml(title)}</span>
          <span class="ct-level">${escHtml(t.level || 'low')}</span>
          <span class="ct-left">${left}m left</span>
          <button class="hud-btn accent ct-attack" type="button" data-url="${escHtml(t.url)}" data-lab-id="${t.labId}">${icon('terminal')} Attack</button>
        </div>`;
    }).join('');
  }

  // In-browser attacker console: create a fullscreen overlay on document.body (like the lab
  // launch overlay — covers the entire viewport including sidebar). variant 'terminal' = ttyd;
  // 'desktop' = noVNC GUI.
  async openAttackConsole(target, lab, variant = 'terminal') {
    this.consoleVariant = variant;
    const authHeaders = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        return { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` };
      } catch {
        return { 'content-type': 'application/json', Authorization: 'Bearer ' };
      }
    };

    const embedUrl = (inst) => {
      const proxied = inst.proxied !== false;
      const base = proxied ? `/console/${inst.token}` : inst.url;
      if (inst.variant !== 'desktop') {
        return proxied ? `/console/${inst.token}/` : `${inst.url}/console/${inst.token}/`;
      }
      const wsBase = proxied ? `console/${inst.token}/websockify` : 'websockify';
      const path = inst.token ? `${wsBase}?token=${encodeURIComponent(inst.token)}` : wsBase;
      const pw = inst.token ? `&password=${encodeURIComponent(inst.token)}` : '';
      return `${base}/vnc.html?autoconnect=true&resize=remote&reconnect=true&path=${encodeURIComponent(path)}${pw}`;
    };

    try {
      const res = await fetch('/api/attacker/instance', {
        method: 'POST', headers: await authHeaders(), body: JSON.stringify({ target: target || '', variant }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error(`Console POST ${res.status}: ${text.slice(0, 200)}`);
        this.notifications.show(`Server error ${res.status} starting the console.`, 'error', 3000);
        return;
      }
      const data = await res.json();
      if (data.ok && data.instance) {
        window.open(embedUrl(data.instance), '_blank');
        this._showFloatingOverlay(lab, {
          expiresAt: data.instance.expiresAt,
          variant: data.instance.variant,
          token: data.instance.token,
        });
      } else {
        this.notifications.show(data.error || 'Could not start the console.', 'error', 3000);
      }
    } catch (e) {
      console.error('Console launch failed:', e);
      this.notifications.show(`Network error: ${e.message || 'is the server running?'}`, 'error', 3000);
    }
  }

  labHasContainer(labId) {
    const c = this.catalog?.[labId];
    return c ? !!c.hasContainer : false;
  }
  labPoints(lab) {
    return this.catalog?.[lab.id]?.points ?? lab.points;
  }

  getEarnedBadges(completed) {
    const n = completed.length;
    const badges = [];
    if (n >= 1) badges.push('script_kiddie');
    if (n >= 5) badges.push('hacker');
    if (n >= 10) badges.push('elite');
    if (n >= 20) badges.push('master');
    return badges;
  }

  renderBadges(completed) {
    const earned = this.getEarnedBadges(completed);
    const fresh = takeNewBadges(earned);
    const all = [
      { id: 'script_kiddie', name: 'Script Kiddie', desc: '1 lab', req: 'Complete your first lab' },
      { id: 'hacker', name: 'Hacker', desc: '5 labs', req: 'Complete 5 labs' },
      { id: 'elite', name: 'Elite', desc: '10 labs', req: 'Complete 10 labs' },
      { id: 'master', name: 'Master', desc: 'All 20', req: 'Complete every lab' },
    ];
    // Hex-token flip anatomy: front = badge, back = unlock criteria.
    // Hover/focus rotates .token-inner; .revealing plays the first-earn spin.
    return all.map((b, i) => {
      const isEarned = earned.includes(b.id);
      const date = isEarned ? this.badgeEarnDate(completed, b.id) : null;
      return `<div class="token ${isEarned ? 'earned' : ''} ${fresh.includes(b.id) ? 'revealing' : ''}" tabindex="0">
        <div class="token-inner">
          <div class="token-face front"><span class="token-ico" aria-hidden="true">${badgeIcon(b.id)}</span><span class="token-name">${b.name}</span><span class="token-desc">${b.desc}</span></div>
          <div class="token-face back"><span class="token-req">${b.req}</span><span class="token-state ${isEarned ? 'unlocked' : ''}">${isEarned ? `${icon('check')} UNLOCKED${date ? `<span>${date}</span>` : ''}` : `${icon('lock')} LOCKED`}</span></div>
        </div>
      </div>`;
    }).join('');
  }

  badgeEarnDate(completed, badgeId) {
    const needed = { script_kiddie: 1, hacker: 5, elite: 10, master: 20 }[badgeId];
    const sorted = completed.filter(p => p.completed_at).sort((a, b) => new Date(a.completed_at) - new Date(b.completed_at));
    const nth = sorted[needed - 1];
    return nth ? new Date(nth.completed_at).toLocaleDateString() : null;
  }

  // Terminal-log lines for the deck's LOG section (typed in by CSS).
  // First-run banner dismissal (per user) + the persistent checklist that
  // replaces it: three steps derived from real progress, never aspirational.
  onboardKey() {
    const id = this.user?.id || this.user?.email || 'anon';
    return `zaplabs_onboard_dismissed_${id}`;
  }

  onboardDismissed() {
    try { return localStorage.getItem(this.onboardKey()) === '1'; } catch { return false; }
  }

  renderChecklist(completed) {
    const attempted = this.progress.length > 0;
    const scored = this.progress.some(p => (p.score || 0) > 0);
    const steps = [
      { done: attempted, label: 'Launch a lab', hint: 'pick any target in the catalog' },
      { done: scored, label: 'Score points', hint: 'solve any level' },
      { done: completed.length > 0, label: 'Clear a full lab', hint: 'claim your first badge' },
    ];
    return steps.map(s => `
      <li class="check-row${s.done ? ' done' : ''}">
        <span class="check-box" aria-hidden="true">${s.done ? '✓' : '○'}</span>
        <span class="check-text">${escHtml(s.label)}<small>${escHtml(s.hint)}</small></span>
        <span class="sr-only">${s.done ? 'done' : 'not done yet'}</span>
      </li>`).join('');
  }

  renderActivity(filter = 'all') {    if (filter === 'bloods') return this.renderBloods();
    const recent = this.progress.filter(p => p.completed_at).sort((a, b) => new Date(b.completed_at) - new Date(a.completed_at)).slice(0, 6);
    if (!recent.length) {
      return `<div class="term-line" style="--i:0"><span class="tprefix">&gt;</span> no entries — awaiting first exploit<span class="term-cursor"></span></div>`;
    }
    return recent.map((p, i) => {
      const lab = LABS.find(l => l.id === p.lab_id);
      const date = new Date(p.completed_at).toLocaleDateString();
      const last = i === recent.length - 1;
      return `<div class="term-line ${last ? 'term-cursor' : ''}" style="--i:${i}"><span class="tprefix">&gt;</span> [${date}] pwned: <b>${lab?.title || 'Lab'}</b> +${p.score || 0} pts</div>`;
    }).join('');
  }

  // Global first-blood feed (public /api/first-bloods). Lazy-loaded on first
  // tab select so the dashboard never waits on it; null = not loaded yet.
  async loadFirstBloods() {
    if (this.firstBloods) return this.firstBloods;
    try {
      const res = await fetch('/api/first-bloods');
      const data = await res.json();
      this.firstBloods = data.ok ? (data.firstBloods || []) : [];
    } catch { this.firstBloods = []; }
    return this.firstBloods;
  }

  renderBloods() {
    if (!this.firstBloods) {
      return `<div class="term-line" style="--i:0"><span class="tprefix">&gt;</span> querying blood ledger…<span class="term-cursor"></span></div>`;
    }
    if (!this.firstBloods.length) {
      return `<div class="term-line" style="--i:0"><span class="tprefix">&gt;</span> no bloods recorded yet — be the first<span class="term-cursor"></span></div>`;
    }
    return this.firstBloods.slice(0, 6).map((b, i) => {
      const lab = LABS.find(l => l.id === b.labId);
      const date = b.at ? new Date(b.at).toLocaleDateString() : '';
      const last = i === Math.min(this.firstBloods.length, 6) - 1;
      return `<div class="term-line ${last ? 'term-cursor' : ''}" style="--i:${i}"><span class="tprefix">&gt;</span> [${date}] FIRST BLOOD: <b>${escHtml(b.username || 'anon')}</b> — ${escHtml(lab?.title || b.labId || 'Lab')}</div>`;
    }).join('');
  }

  // ── Floating Overlay (timer + notes, draggable, persists across pages) ─────
  _createFloatingOverlay() {
    if (document.getElementById('floatingOverlay')) return;
    const el = document.createElement('div');
    el.id = 'floatingOverlay';
    el.className = 'floating-overlay';
    el.hidden = true;
    el.innerHTML = `
      <div class="fo-drag-handle" data-drag="floatingOverlay">
        <span class="fo-title">${icon('zap')} LAB SESSION</span>
        <span class="fo-lab-name" id="foLabName"></span>
        <span class="fo-spacer"></span>
        <button class="fo-btn" id="foMinimize" type="button" aria-label="Minimize">—</button>
      </div>
      <div class="fo-body" id="foBody">
        <div class="fo-timer">
          <div class="fo-timer-row">
            <span class="fo-time-left" id="foTimeLeft">--:--</span>
            <span class="fo-time-label">remaining</span>
          </div>
          <div class="fo-timer-bar"><div class="fo-timer-fill" id="foTimerFill"></div></div>
        </div>
        <div class="fo-divider"></div>
        <div class="fo-notes">
          <div class="fo-notes-header">
            <span class="fo-notes-label">${icon('terminal')} NOTES</span>
            <button class="fo-btn fo-expand" id="foExpand" type="button" title="Open full editor">↗</button>
          </div>
          <div class="fo-notes-toolbar">
            <button type="button" data-cmd="bold" title="Bold"><b>B</b></button>
            <button type="button" data-cmd="italic" title="Italic"><i>I</i></button>
            <button type="button" data-cmd="code" title="Code">&lt;/&gt;</button>
            <button type="button" data-cmd="insertUnorderedList" title="List">•</button>
          </div>
          <div class="fo-notes-editor" contenteditable="true" id="foNotes" spellcheck="false"></div>
          <div class="fo-notes-status" id="foNotesStatus"></div>
        </div>
        <div class="fo-actions">
          <button class="hud-btn" id="foExtend" type="button">+15 min</button>
          <button class="hud-btn danger" id="foTerminate" type="button">Terminate</button>
        </div>
      </div>`;
    document.body.appendChild(el);

    // Restore saved position
    try {
      const saved = JSON.parse(localStorage.getItem('fo-pos-floatingOverlay'));
      if (saved && saved.left && saved.top) {
        el.style.left = saved.left;
        el.style.top = saved.top;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
      }
    } catch { /* ignore */ }

    // Minimize toggle
    el.querySelector('#foMinimize').addEventListener('click', () => {
      const body = el.querySelector('#foBody');
      body.hidden = !body.hidden;
      el.querySelector('#foMinimize').textContent = body.hidden ? '□' : '—';
    });

    // Expand to full notes page
    el.querySelector('#foExpand').addEventListener('click', () => this.navigate('notes'));

    this._foEl = el;
    this._foTimerInt = null;
    this._foExpiresAt = 0;
    this._foLabId = null;
    this._foNotesSaveTimeout = null;
  }

  _showFloatingOverlay(lab, instance) {
    this._createFloatingOverlay();
    const el = this._foEl;
    const labName = el.querySelector('#foLabName');
    const timeLeft = el.querySelector('#foTimeLeft');
    const timerFill = el.querySelector('#foTimerFill');
    const notesEl = el.querySelector('#foNotes');
    const notesStatus = el.querySelector('#foNotesStatus');

    this._foLabId = lab?.id || null;
    this._foVariant = instance?.variant || null;
    this._foExpiresAt = instance?.expiresAt || 0;
    labName.textContent = lab?.title || '';
    el.hidden = false;
    el.querySelector('#foBody').hidden = false;
    el.querySelector('#foMinimize').textContent = '—';

    // Timer
    if (this._foTimerInt) clearInterval(this._foTimerInt);
    const tickTimer = () => {
      if (!this._foExpiresAt) { timeLeft.textContent = '--:--'; return; }
      const left = Math.max(0, this._foExpiresAt - Date.now());
      const total = 30 * 60 * 1000; // 30min default TTL
      const pct = Math.min(100, (left / total) * 100);
      const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
      timeLeft.textContent = `${m}:${String(s).padStart(2, '0')}`;
      timeLeft.classList.toggle('low', left < 3 * 60000);
      timerFill.style.width = `${pct}%`;
    };
    tickTimer();
    this._foTimerInt = setInterval(tickTimer, 1000);

    // Extend (+15 min) — attacker console and/or lab container
    el.querySelector('#foExtend').onclick = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const h = { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` };
        let ok = false;
        // Extend attacker console if one was opened
        if (this._foVariant) {
          const r = await fetch('/api/attacker/instance/extend', { method: 'POST', headers: h });
          const d = await r.json();
          if (d.ok && d.instance) { this._foExpiresAt = d.instance.expiresAt; ok = true; }
        }
        // Extend lab container if it exists
        if (this._foLabId) {
          const r = await fetch(`/api/labs/${this._foLabId}/instances/current/extend`, { method: 'POST', headers: h }).catch(() => null);
          if (r) { const d = await r.json().catch(() => ({})); if (d.ok && d.instance) { this._foExpiresAt = d.instance.expiresAt; ok = true; } }
        }
        if (ok) { this.notifications.show('Extended +15 min.', 'success', 2500); tickTimer(); }
        else { this.notifications.show('Could not extend.', 'error', 2500); }
      } catch { this.notifications.show('Could not extend.', 'error', 2500); }
    };

    // Terminate — kill attacker console and/or lab container
    el.querySelector('#foTerminate').onclick = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const h = { Authorization: `Bearer ${session?.access_token || ''}` };
        // Kill attacker console if one was opened
        if (this._foVariant) {
          await fetch('/api/attacker/instance', { method: 'DELETE', headers: h }).catch(() => {});
        }
        // Kill lab container if it exists
        if (this._foLabId) {
          await fetch(`/api/labs/${this._foLabId}/instances/current`, { method: 'DELETE', headers: h }).catch(() => {});
        }
      } catch { /* ignore */ }
      this._hideFloatingOverlay();
      this.notifications.show('Instance terminated.', 'info', 2500);
    };

    // Notes — load existing content, then wire up auto-save.
    if (this._foLabId) {
      const existingContent = notesEl.innerHTML;
      notesStatus.textContent = '';
      let userTouched = !!existingContent.trim();
      let lastValue = existingContent;
      notesEl.oninput = () => {
        userTouched = true;
        lastValue = notesEl.innerHTML;
        if (this._foNotesSaveTimeout) clearTimeout(this._foNotesSaveTimeout);
        notesStatus.textContent = 'Saving…';
        const labId = this._foLabId;
        const toSave = lastValue;
        this._foNotesSaveTimeout = setTimeout(async () => {
          const ok = await this.saveNote(labId, toSave);
          notesStatus.textContent = ok ? 'Saved just now' : 'Save failed';
        }, 800);
      };
      // Toolbar buttons
      el.querySelectorAll('.fo-notes-toolbar button[data-cmd]').forEach(btn => {
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const cmd = btn.dataset.cmd;
          if (cmd === 'code') {
            const sel = window.getSelection();
            if (sel.rangeCount) {
              const range = sel.getRangeAt(0);
              const text = range.toString();
              if (text) {
                range.deleteContents();
                const code = document.createElement('code');
                code.textContent = text;
                range.insertNode(code);
                sel.removeAllRanges();
                const r2 = document.createRange();
                r2.selectNodeContents(code);
                sel.addRange(r2);
              }
            }
          } else {
            document.execCommand(cmd, false, null);
          }
          notesEl.dispatchEvent(new Event('input'));
        });
      });
      if (!existingContent.trim()) {
        this.loadNote(this._foLabId).then(note => {
          if (userTouched) return;
          if (note && note.content) {
            // Sanitize stored HTML before it touches innerHTML: notes persist across
            // sessions, so a planted onerror/onload would be a persistent self-XSS.
            notesEl.innerHTML = sanitizeRichHtml(note.content);
            lastValue = notesEl.innerHTML;
            if (note.updatedAt) notesStatus.textContent = `Last saved: ${this._timeAgo(new Date(note.updatedAt))}`;
          }
        });
      }
    }
  }

  _hideFloatingOverlay() {
    if (!this._foEl) return;
    if (this._foTimerInt) { clearInterval(this._foTimerInt); this._foTimerInt = null; }
    if (this._foNotesSaveTimeout) { clearTimeout(this._foNotesSaveTimeout); this._foNotesSaveTimeout = null; }
    this._foEl.hidden = true;
    this._foLabId = null;
    this._foExpiresAt = 0;
  }

  _setupDrag() {
    let dragEl = null, offsetX = 0, offsetY = 0;
    // Pointer events, not mouse events: this makes the floating panels
    // draggable on touch too. touch-action:none on the handle lets the drag
    // own the gesture instead of scrolling the page underneath; if the browser
    // still claims the gesture, pointercancel ends the drag cleanly.
    document.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('.fo-drag-handle');
      if (!handle || e.target.closest('.fo-btn')) return; // don't drag on button clicks
      dragEl = document.getElementById(handle.dataset.drag);
      if (!dragEl) return;
      const rect = dragEl.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      dragEl.classList.add('dragging');
      e.preventDefault();
    });
    document.addEventListener('pointermove', (e) => {
      if (!dragEl) return;
      const x = Math.max(0, Math.min(window.innerWidth - dragEl.offsetWidth, e.clientX - offsetX));
      const y = Math.max(0, Math.min(window.innerHeight - dragEl.offsetHeight, e.clientY - offsetY));
      dragEl.style.left = x + 'px';
      dragEl.style.top = y + 'px';
      dragEl.style.right = 'auto';
      dragEl.style.bottom = 'auto';
    });
    const endDrag = () => {
      if (dragEl) {
        dragEl.classList.remove('dragging');
        try {
          localStorage.setItem(`fo-pos-${dragEl.id}`, JSON.stringify({ left: dragEl.style.left, top: dragEl.style.top }));
        } catch { /* ignore */ }
        dragEl = null;
      }
    };
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);
  }

  // ── AI Tutor ──────────────────────────────────────────────────────────────
  // Round floating launcher (progressively enhanced — hidden until JS binds it)
  // plus lab-attached entry from the lab overlay.
  setupAssistant() {
    this.assistant = new AssistantPanel();
    // Namespace tutor threads by account — localStorage is per-origin, not per
    // user, so unscoped keys would leak one account's chat into the next.
    this.assistant.setUser(this.user?.id || this.user?.email || null);
    // FAQ launcher is free chat only; hints open solely from inside a lab.
    this.assistant.bindLauncher(document.getElementById('assistantLauncher'), () => null);
    document.getElementById('assistantLauncher')?.removeAttribute('hidden');
  }

  // Open the tutor in hint mode for a lab (called from the lab overlay).
  askTutor(labId) {
    if (!this.assistant) this.setupAssistant();
    this.assistant.toggle(Number(labId));
  }

  // ── Lab Notes Page ────────────────────────────────────────────────────────
  async renderNotesPage(container) {
    const html = `
      <div class="deck">
        <section class="deck-section">
          <div class="glitch-title" data-text="// LAB NOTES">// LAB NOTES</div>
          <h1 class="hero-name">Lab Notes</h1>
          <p class="hero-meta">Document your methodology and findings across all labs.</p>
          <div id="notesContent">
            <div class="holo"><div class="skeleton-block" style="width:100%;height:120px;"></div></div>
          </div>
        </section>
      </div>`;
    transitionPage(container, html, () => this._loadNotesPage(container));
  }

  async _loadNotesPage(container) {
    const el = container.querySelector('#notesContent');
    if (!el) return;
    await this.loadProgress();
    if (this.currentPage !== 'notes') return;

    const noteChecks = await Promise.all(
      LABS.map(async (lab) => {
        const note = await this.loadNote(lab.id);
        return note && note.content ? { lab, note } : null;
      })
    );
    const notes = noteChecks.filter(Boolean);

    if (!notes.length) {
      el.innerHTML = `
        <div class="holo notes-empty">
          <div class="notes-empty-icon">${icon('terminal')}</div>
          <p>No notes yet — open a lab and start documenting your methodology.</p>
          <button class="hud-btn" id="notesGoLabs" type="button">Browse Labs</button>
        </div>`;
      el.querySelector('#notesGoLabs')?.addEventListener('click', () => this.navigate('labs'));
      return;
    }

    const toolbarHtml = `
      <div class="notes-toolbar" role="toolbar" aria-label="Text formatting">
        <button type="button" data-cmd="bold" title="Bold (Ctrl+B)" aria-label="Bold"><b>B</b></button>
        <button type="button" data-cmd="italic" title="Italic (Ctrl+I)" aria-label="Italic"><i>I</i></button>
        <button type="button" data-cmd="code" title="Inline Code" aria-label="Inline Code">&lt;/&gt;</button>
        <button type="button" data-cmd="codeBlock" title="Code Block" aria-label="Code Block">〚〛</button>
        <span class="notes-toolbar-sep" aria-hidden="true"></span>
        <button type="button" data-cmd="h1" title="Heading 1" aria-label="Heading 1">H1</button>
        <button type="button" data-cmd="h2" title="Heading 2" aria-label="Heading 2">H2</button>
        <span class="notes-toolbar-sep" aria-hidden="true"></span>
        <button type="button" data-cmd="insertUnorderedList" title="Bullet List" aria-label="Bullet List">•</button>
        <button type="button" data-cmd="insertOrderedList" title="Numbered List" aria-label="Numbered List">1.</button>
        <span class="notes-toolbar-sep" aria-hidden="true"></span>
        <button type="button" data-cmd="undo" title="Undo (Ctrl+Z)" aria-label="Undo">↩</button>
        <button type="button" data-cmd="redo" title="Redo (Ctrl+Y)" aria-label="Redo">↪</button>
      </div>`;

    el.innerHTML = notes.map(({ lab, note }) => {
      const mod = MODULES.find(m => m.id === lab.module);
      const raw = note.content || '';
      const preview = raw.replace(/<[^>]+>/g, '').split('\n')[0].slice(0, 120);
      const ago = this._timeAgo(new Date(note.updatedAt));
      return `
        <div class="holo note-card" data-lab-id="${lab.id}">
          <div class="note-card-header">
            <span class="note-card-title">${escHtml(lab.title)}</span>
            <span class="note-card-module">${mod ? escHtml(mod.name) : ''}</span>
            <span class="note-card-time">${ago}</span>
          </div>
          <div class="note-card-preview">${escHtml(preview) || '<i>empty</i>'}</div>
          <div class="note-card-editor" hidden>
            ${toolbarHtml}
            <div class="notes-editor" contenteditable="false" spellcheck="false" aria-label="Lab notes editor for ${escHtml(lab.title)}">${sanitizeRichHtml(raw)}</div>
            <div class="notes-status" aria-live="polite"></div>
          </div>
        </div>`;
    }).join('');

    el.querySelectorAll('.note-card').forEach(card => {
      const header = card.querySelector('.note-card-header');
      const editorWrap = card.querySelector('.note-card-editor');
      const editor = card.querySelector('.notes-editor');
      const status = card.querySelector('.notes-status');
      const labId = Number(card.dataset.labId);
      let saveTimeout = null;

      header.addEventListener('click', () => {
        const open = !editorWrap.hidden;
        el.querySelectorAll('.note-card-editor').forEach(e => { e.hidden = true; e.querySelector('.notes-editor').contentEditable = 'false'; });
        el.querySelectorAll('.note-card').forEach(c => c.classList.remove('open'));
        if (!open) {
          editorWrap.hidden = false;
          editor.contentEditable = 'true';
          card.classList.add('open');
          editor.focus();
        }
      });

      editor.addEventListener('input', () => {
        if (saveTimeout) clearTimeout(saveTimeout);
        status.textContent = 'Saving…';
        const html = editor.innerHTML;
        saveTimeout = setTimeout(async () => {
          const ok = await this.saveNote(labId, html);
          status.textContent = ok ? 'Saved just now' : 'Save failed';
        }, 800);
        this._updateWordCount(editor, status);
      });

      editor.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey) {
          if (e.key === 'b') { e.preventDefault(); document.execCommand('bold', false, null); editor.dispatchEvent(new Event('input')); }
          else if (e.key === 'i') { e.preventDefault(); document.execCommand('italic', false, null); editor.dispatchEvent(new Event('input')); }
          else if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); document.execCommand('undo', false, null); }
          else if (e.key === 'z' && e.shiftKey) { e.preventDefault(); document.execCommand('redo', false, null); editor.dispatchEvent(new Event('input')); }
          else if (e.key === 'y') { e.preventDefault(); document.execCommand('redo', false, null); editor.dispatchEvent(new Event('input')); }
          return;
        }
        if (e.key === ' ') {
          const sel = window.getSelection();
          if (sel.rangeCount) {
            const range = sel.getRangeAt(0);
            const node = range.startContainer;
            if (node.nodeType === Node.TEXT_NODE) {
              const text = node.textContent.slice(0, range.startOffset);
              if (text === '#') {
                e.preventDefault();
                node.textContent = node.textContent.slice(range.startOffset);
                document.execCommand('formatBlock', false, 'h1');
                editor.dispatchEvent(new Event('input'));
              } else if (text === '##') {
                e.preventDefault();
                node.textContent = node.textContent.slice(range.startOffset);
                document.execCommand('formatBlock', false, 'h2');
                editor.dispatchEvent(new Event('input'));
              } else if (text === '```') {
                e.preventDefault();
                node.textContent = node.textContent.slice(range.startOffset);
                const pre = document.createElement('pre');
                const code = document.createElement('code');
                code.textContent = 'code';
                pre.appendChild(code);
                range.insertNode(pre);
                editor.dispatchEvent(new Event('input'));
              } else if (text === '- ' || text === '* ') {
                e.preventDefault();
                node.textContent = node.textContent.slice(range.startOffset);
                document.execCommand('insertUnorderedList', false, null);
                editor.dispatchEvent(new Event('input'));
              } else if (/^\d+\.\s$/.test(text)) {
                e.preventDefault();
                node.textContent = node.textContent.slice(range.startOffset);
                document.execCommand('insertOrderedList', false, null);
                editor.dispatchEvent(new Event('input'));
              }
            }
          }
        }
        if (e.key === 'Enter') {
          const sel = window.getSelection();
          if (sel.rangeCount) {
            const range = sel.getRangeAt(0);
            const node = range.startContainer;
            if (node.nodeType === Node.TEXT_NODE && node.textContent === '```') {
              e.preventDefault();
              node.textContent = '';
              const pre = document.createElement('pre');
              const code = document.createElement('code');
              code.textContent = '';
              pre.appendChild(code);
              range.insertNode(pre);
              editor.dispatchEvent(new Event('input'));
            }
          }
        }
      });

      editorWrap.querySelectorAll('.notes-toolbar button[data-cmd]').forEach(btn => {
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const cmd = btn.dataset.cmd;
          if (cmd === 'code') {
            const sel = window.getSelection();
            if (sel.rangeCount) {
              const range = sel.getRangeAt(0);
              const text = range.toString();
              if (text) {
                range.deleteContents();
                const code = document.createElement('code');
                code.textContent = text;
                range.insertNode(code);
                sel.removeAllRanges();
                const r2 = document.createRange();
                r2.selectNodeContents(code);
                sel.addRange(r2);
              }
            }
          } else if (cmd === 'codeBlock') {
            const sel = window.getSelection();
            if (sel.rangeCount) {
              const range = sel.getRangeAt(0);
              const text = range.toString() || 'code';
              range.deleteContents();
              const pre = document.createElement('pre');
              const code = document.createElement('code');
              code.textContent = text;
              pre.appendChild(code);
              range.insertNode(pre);
              editor.dispatchEvent(new Event('input'));
            }
          } else if (cmd === 'h1') {
            document.execCommand('formatBlock', false, 'h1');
          } else if (cmd === 'h2') {
            document.execCommand('formatBlock', false, 'h2');
          } else {
            document.execCommand(cmd, false, null);
          }
          editor.dispatchEvent(new Event('input'));
        });
      });
    });
  }

  _updateWordCount(editor, status) {
    const text = editor.innerText || '';
    const words = text.trim().split(/\s+/).filter(w => w.length > 0).length;
    const currentText = status.textContent.replace(/\d+ words?/, '').trim();
    status.textContent = words > 0 ? `${words} word${words === 1 ? '' : 's'} · ${currentText}` : currentText;
  }

  _timeAgo(date) {
    const secs = Math.floor((Date.now() - date.getTime()) / 1000);
    if (secs < 60) return 'just now';
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }
}

new SPA();
