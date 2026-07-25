import { supabase } from './supabase.js';
import { logger } from './logger.js';
import { LABS, MACHINES, MODULES, SECURITY_DESCRIPTIONS, getTotalPoints } from './labs-data.js';
import { SceneCamera } from './camera.js';
import { getRank, getNextRankInfo, getLevel, getStreak, countUp, celebrate, checkLevelUp, takeNewBadges } from './gamification.js';
import { DashboardDeck } from './deck.js';
import { moduleIcon, badgeIcon, icon } from './icons.js';
import { initMotion, initChromeMotion, teardownMotion } from './deck-motion.js';
import { escHtml, mdToHtml } from './markdown.js';
import { renderLineChart, weeklyPoints } from './charts.js';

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
const PAGE_ORDER = ['dashboard', 'labs', 'leaderboard', 'profile'];
let navDir = 0; // set by SPA.loadPage before each render dispatch

function transitionPage(container, html, callback, dir = navDir) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !container.animate) {
    container.innerHTML = html;
    if (callback) callback();
    return;
  }
  const exit = container.animate(
    [
      { opacity: 1, transform: 'translateZ(0) rotateY(0)' },
      { opacity: 0, transform: `translateZ(70px) rotateY(${dir * 5}deg)` },
    ],
    { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
  );
  exit.onfinish = () => {
    container.innerHTML = html;
    const enter = container.animate(
      [
        { opacity: 0, transform: `translateZ(-90px) rotateY(${dir * -5}deg)`, filter: 'blur(3px)' },
        { opacity: 1, transform: 'translateZ(0) rotateY(0)', filter: 'blur(0)' },
      ],
      { duration: 320, easing: 'cubic-bezier(0.175, 0.885, 0.32, 1.275)' }
    );
    enter.onfinish = () => exit.cancel(); // release fill:forwards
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
    this.targets = [];                                  // my live lab instances (attacker-console targets)
    this.consoleVariant = 'terminal';                   // 'terminal' (ttyd) or 'desktop' (noVNC GUI)
    this.consoleImages = { terminal: false, desktop: false }; // which console images are built
    this.securityLevel = localStorage.getItem('security_level') || 'low';
    this.notifications = new Notifications();
    this.chartTooltip = new ChartTooltip();
    this.init();
  }

  async init() {
    logger.info('SPA initializing');
    await this.initBackground();
    await this.checkAuth();
    await this.loadCatalog(); // server-authoritative points + which labs have containers
    this.setupNavigation();
    this.setupTilt();
    this.mouseCamera = new SceneCamera();
    // Mouse look-around + scroll-driven rail only exist alongside the WebGL
    // scene. The reduced-motion / no-WebGL paths keep the static backdrop and
    // plain DOM scrolling, satisfying the reduced-motion fallback.
    if (this.bg) {
      this.bg.mouseCamera = this.mouseCamera;
      this.mouseCamera.start();
      this.setupRailScroll();
    }
    this.setupChartTooltips();
    initChromeMotion(); // one-time elastic hover on the persistent sidebar
    this.loadPage(this.pageFromHash()); // honor a deep-linked page on first load
    logger.info('SPA ready');
  }

  // Background fallback chain: reduced-motion → static paint; WebGL
  // available → Three.js abyss scene (dynamic import so a CDN failure is
  // a catchable rejection); anything else → the same static paint.
  async initBackground() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      console.info('[bg] prefers-reduced-motion is ON → static 2D backdrop (by design).');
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
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { window.location.href = '/'; return; }
    this.user = session.user;
  }

  setupNavigation() {
    document.querySelectorAll('.nav-item').forEach(item => {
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

    document.addEventListener('mousemove', (e) => {
      const mark = e.target.closest(markSelector);
      if (mark) showFor(mark, e.clientX, e.clientY);
      else this.chartTooltip.hide();
    });

    document.addEventListener('mouseleave', () => this.chartTooltip.hide());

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
    this.deck?.destroy(); // tear down the dashboard 3D scroll scene + HUD rail
    this.deck = null;
    this.avatar?.dispose(); // tear down the profile's interactive character
    this.avatar = null;
    teardownMotion(); // revert previous page's scroll reveals / triggers
    this.currentPage = page;
    document.querySelectorAll('.nav-item').forEach(item => {
      const isActive = item.dataset.page === page;
      item.classList.toggle('active', isActive);
      if (isActive) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    const main = document.getElementById('mainContent');
    switch (page) {
      case 'dashboard': this.renderDashboard(main); break;
      case 'labs': this.renderLabs(main); break;
      case 'leaderboard': this.renderLeaderboard(main); break;
      case 'profile': this.renderProfile(main); break;
    }
    // Move screen-reader focus to the freshly-rendered page region so the
    // next Tab starts inside the new content, not back at the sidebar.
    main.setAttribute('tabindex', '-1');
    main.focus({ preventScroll: true });
  }

  // ================================================================
  // DASHBOARD
  // ================================================================
  async renderDashboard(container) {
    if (!container.innerHTML) container.innerHTML = this.renderDashboardSkeleton();
    await Promise.all([this.loadProgress(), this.loadWallet(), this.loadAchievements(), this.loadSeason(), this.loadSeasonResults()]);
    if (this.currentPage !== 'dashboard') return; // user navigated away before this resolved
    const completed = this.progress.filter(p => p.status === 'completed');
    // Points include partial per-level progress (every row's score), not just
    // fully-completed labs — so solving one level shows up immediately.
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
            <p class="hero-meta">clearance <b>LVL ${lvl.level}</b> &nbsp;//&nbsp; global rank <b>#${getRank(totalPoints)}</b> &nbsp;//&nbsp; <b>${streak}</b>-day streak ${streak > 0 ? `<span class="streak-flame" aria-hidden="true">${icon('flame')}</span>` : ''}</p>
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
          <article class="holo onboard">
            <div class="onboard-badge" aria-hidden="true">${icon('zap')}</div>
            <div class="onboard-copy">
              <div class="holo-kicker">FIRST RUN</div>
              <h2 class="onboard-title">Welcome, ${escHtml(name)}. Your record is clean.</h2>
              <p class="onboard-sub">No targets breached yet. Clear your first lab to earn XP, climb the global ranks, and unlock your first badge.</p>
            </div>
            <button class="onboard-cta" id="startFirstLab" type="button">${icon('target')} START FIRST LAB</button>
          </article>
        </section>
        ` : ''}

        <section class="deck-section deck-console" data-nav="STATS" data-depth="0.9">
          <h2 class="sr-only">Progress overview</h2>
          <div class="console-slot" style="--ry:7deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('zap')}</span>
              <div class="holo-kicker">Total Points</div>
              <div class="stat-big" data-count="${totalPoints}">${totalPoints}</div>
              <div class="stat-track"><i style="--w:${(totalPoints / getTotalPoints()) * 100}%"></i></div>
              <div class="stat-note">${getTotalPoints()} in catalog</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:2.5deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('target')}</span>
              <div class="holo-kicker">Labs Cleared</div>
              <div class="stat-big" data-count="${completed.length}">${completed.length}</div>
              <div class="stat-track"><i style="--w:${(completed.length / LABS.length) * 100}%"></i></div>
              <div class="stat-note">of ${LABS.length} total</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:-2.5deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('trophy')}</span>
              <div class="holo-kicker">Global Rank</div>
              <div class="stat-big">#${getRank(totalPoints)}</div>
              <div class="stat-track"><i style="--w:${rankInfo.pct}%"></i></div>
              <div class="stat-note">${rankInfo.next ? `${rankInfo.ptsToNext} pts to rank #${rankInfo.next}` : 'top rank achieved'}</div>
            </article>
          </div>
          <div class="console-slot" style="--ry:-7deg">
            <article class="holo stat-readout">
              <span class="stat-ghost" aria-hidden="true">${icon('medal')}</span>
              <div class="holo-kicker">Badges</div>
              <div class="stat-big" data-count="${earnedBadges.length}">${earnedBadges.length}</div>
              <div class="stat-track"><i style="--w:${(earnedBadges.length / 4) * 100}%"></i></div>
              <div class="stat-note">of 4 earned</div>
            </article>
          </div>
        </section>

        <section class="deck-section deck-telemetry" data-nav="TELEMETRY" data-depth="0.9">
          <h2 class="sr-only">Telemetry</h2>
          <article class="holo bars-panel">
            <div class="holo-kicker">Module Sweep</div>
            <div class="bars3d-stage">
              <div class="bars3d">${moduleData.map((d, i) => {
                const pct = d.total > 0 ? (d.completed / d.total) * 100 : 0;
                const mod = MODULES[i];
                return `<div class="bar-col">
                  <div class="bar3d ${pct === 0 ? 'zero' : ''}" style="--pct:${pct};--i:${i}" tabindex="0" data-label="${d.label}" data-value="${d.completed}/${d.total}"></div>
                  <span class="bar-ico" aria-hidden="true">${moduleIcon(mod.id)}</span>
                </div>`;
              }).join('')}</div>
            </div>
          </article>
          <article class="holo wave-panel">
            <div class="holo-kicker">Points / 7 Days</div>
            ${renderLineChart(weeklyData)}
          </article>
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
            <div class="term-head"><i></i> tail -f /var/log/zap/activity.log</div>
            <div class="term-body">${this.renderActivity()}</div>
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
    initMotion(container); // scroll reveals + elastic hover for this page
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
        <td><div class="skeleton-block" style="width:36px;height:16px;"></div></td>
      </tr>
    `).join('');
  }

  getWeeklyPoints() {
    return weeklyPoints(this.progress);
  }

  // ================================================================
  // LABS with search/filter
  // ================================================================
  renderLabs(container) {
    const pwned = this.progress.filter(p => p.status === 'completed').length;
    transitionPage(container, `
      <div class="deck deck-labs">

        <header class="deck-section labs-brief" data-nav="BRIEF" data-depth="1">
          <div class="glitch-title" data-text="// MISSION CATALOG">// MISSION CATALOG</div>
          <h1 class="hero-name">Security Labs</h1>
          <p class="hero-meta"><b>${LABS.length}</b> targets &nbsp;//&nbsp; <b>${pwned}</b> pwned &nbsp;//&nbsp; difficulty chosen at launch</p>
        </header>

        <section class="deck-section" data-nav="CATALOG" data-depth="0.8">
          <h2 class="sr-only">Lab catalog</h2>
          <article class="holo labs-catalog" data-depth="0.6">
            <button class="labs-cover" id="labsToggle" type="button" aria-expanded="false" aria-controls="labsBody">
              <span class="labs-cover-ico" aria-hidden="true">${icon('target')}</span>
              <span class="labs-cover-text">
                <span class="holo-kicker">// CATEGORY</span>
                <span class="labs-cover-title">Web Security Labs</span>
                <span class="labs-cover-sub"><b id="labsCount">${LABS.length}</b> targets · <b>${pwned}</b> pwned</span>
              </span>
              <span class="labs-cover-cta"><span class="labs-cover-cta-txt">OPEN</span><span class="labs-cover-chevron" aria-hidden="true">${icon('chevron')}</span></span>
            </button>

            <div class="labs-catalog-body" id="labsBody" hidden>
              <div class="hud-controls labs-filters">
                <div class="hud-search">
                  <span class="hud-search-prefix" aria-hidden="true">$</span>
                  <input type="text" id="labSearch" class="hud-input" placeholder="grep labs…" aria-label="Search labs">
                </div>
                <div class="chip-row" id="moduleJump" role="group" aria-label="Jump to a category">
                  ${MODULES.map(m => `<button type="button" class="hud-chip mod-chip" data-module="${m.id}"><span class="chip-ico" aria-hidden="true">${moduleIcon(m.id)}</span>${m.name}</button>`).join('')}
                </div>
              </div>
              <div class="labs-groups" id="labsGrid">${this.renderLabGroups(LABS)}</div>
            </div>
          </article>

          <article class="holo labs-catalog" data-depth="0.6">
            <button class="labs-cover" type="button" aria-expanded="false" aria-controls="machineBody">
              <span class="labs-cover-ico" aria-hidden="true">${icon('server')}</span>
              <span class="labs-cover-text">
                <span class="holo-kicker">// CATEGORY</span>
                <span class="labs-cover-title">Machine Labs</span>
                <span class="labs-cover-sub"><b>${MACHINES.length}</b> virtual machines · coming soon</span>
              </span>
              <span class="labs-cover-cta"><span class="labs-cover-cta-txt">OPEN</span><span class="labs-cover-chevron" aria-hidden="true">${icon('chevron')}</span></span>
            </button>
            <div class="labs-catalog-body" id="machineBody" hidden>
              <p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:var(--text2)">Machine labs (full VMs — Kali, VulnHub, Windows AD) are on the roadmap and can't be deployed yet. The web-app labs above are live.</p>
              <div class="labs-list">${MACHINES.map(m => this.renderMachineRow(m)).join('')}</div>
            </div>
          </article>
        </section>

        <section class="deck-section deck-console-launch" data-nav="CONSOLE" data-depth="0.75">
          <h2 class="sr-only">Attacker console</h2>
          <article class="holo console-launch" id="labsConsoleCard">${this.renderConsolePanel()}</article>
        </section>

      </div>
    `, () => {
      this._labsContainer = container; // reused to refresh rows after a flag solve
      this.setupLabsEvents(container);
      this.bindConsolePanel(container);   // works with current data immediately…
      this.refreshLabsConsole(container); // …then loads live targets + image status and rebinds
      this.deck = new DashboardDeck(container);
      this.deck.init(this.bg);
      if (this.bg) this.bg.setDeck(this.deck);
      initMotion(container);
      // Deep link: #/labs/<module> opens that category and scrolls to it once
      // the page + deck have settled.
      const cat = this.labCatFromHash();
      if (cat && MODULES.some(m => m.id === cat)) {
        requestAnimationFrame(() => this.jumpToCategory(container, cat));
      }
    });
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

  setupLabsEvents(container) {
    // Category cover cards (Web Security Labs, Machine Labs, …): click to
    // open/close each card's body. Generic so any number of cards work.
    container.querySelectorAll('.labs-cover').forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const card = toggle.closest('.labs-catalog');
        const body = card?.querySelector('.labs-catalog-body');
        if (!body) return;
        const open = toggle.getAttribute('aria-expanded') === 'true';
        const nowOpen = !open;
        toggle.setAttribute('aria-expanded', String(nowOpen));
        body.hidden = open;               // collapse if it was open, else reveal
        card.classList.toggle('open', nowOpen);
        // Flip the affordance label to match state.
        const cta = toggle.querySelector('.labs-cover-cta-txt');
        if (cta) cta.textContent = nowOpen ? 'CLOSE' : 'OPEN';
        // On open, drop focus straight into the search (no-op for cards without one).
        if (nowOpen) body.querySelector('#labSearch')?.focus({ preventScroll: true });
        this.afterLayoutChange();         // page height changed → resync scroll systems
      });
    });

    // Category cards (nested inside "Web Security Labs"): collapse/expand each,
    // like the outer cover. Delegated on the grid so it survives filterLabs()
    // replacing the cards' markup.
    container.querySelector('#labsGrid')?.addEventListener('click', (e) => {
      const cover = e.target.closest('.lab-cat-cover');
      if (!cover) return;
      const card = cover.closest('.lab-cat');
      if (!card) return;
      this.setCatOpen(card, cover.getAttribute('aria-expanded') !== 'true');
      this.afterLayoutChange();                // page height changed → resync scroll
    });

    // Search
    const searchInput = container.querySelector('#labSearch');
    searchInput?.addEventListener('input', () => this.filterLabs(container));

    // Category chips: jump to a category — open its card and scroll to it
    // (not a filter; the cards already group the catalog).
    container.querySelector('#moduleJump')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.mod-chip');
      if (btn) this.jumpToCategory(container, btn.dataset.module);
    });

    // Start buttons (labs) + deploy buttons (machines)
    this.bindStartButtons(container);

    // Machine labs have no orchestration yet (VMs need Proxmox + console/VPN — a later phase).
    // Be honest rather than faking a deploy: no celebration, no "deploying" — just say it's coming.
    container.querySelectorAll('.machine-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.notifications.show('Machine labs (Kali, VulnHub, Windows AD) are on the roadmap — not available yet.', 'info');
      });
    });
  }

  // Which category cards the user has left open — persisted so the catalog
  // keeps its shape across navigation and reloads. Loaded lazily, tolerant of a
  // blocked/corrupt localStorage.
  loadOpenCats() {
    if (this._openCats) return this._openCats;
    try { this._openCats = new Set(JSON.parse(localStorage.getItem('zap.openCats') || '[]')); }
    catch { this._openCats = new Set(); }
    return this._openCats;
  }

  saveOpenCats() {
    try { localStorage.setItem('zap.openCats', JSON.stringify([...this.loadOpenCats()])); } catch { /* storage blocked */ }
  }

  // Expand/collapse one nested category card, keeping ARIA + the CTA label in
  // sync and persisting the open set. Shared by the card cover click and the
  // jump-to-category chips.
  setCatOpen(card, open) {
    const cover = card.querySelector('.lab-cat-cover');
    const body = card.querySelector('.lab-cat-body');
    if (!cover || !body) return;
    cover.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    card.classList.toggle('open', open);
    const cta = cover.querySelector('.lab-cat-cta-txt');
    if (cta) cta.textContent = open ? 'CLOSE' : 'OPEN';
    const set = this.loadOpenCats();
    if (open) set.add(card.dataset.module); else set.delete(card.dataset.module);
    this.saveOpenCats();
  }

  // Jump to a category (chip click or a #/labs/<module> deep link): clear any
  // active search so the card exists, make sure the outer catalog is open, open
  // the card, scroll to it, focus its cover, and reflect it in the URL so the
  // view is shareable.
  jumpToCategory(container, moduleId) {
    const searchInput = container.querySelector('#labSearch');
    if (searchInput?.value) { searchInput.value = ''; this.filterLabs(container); }
    const card = container.querySelector(`.lab-cat[data-module="${moduleId}"]`);
    if (!card) return;
    // The category cards live inside the collapsible "Web Security Labs" cover —
    // open that first (its own toggle handler) so the card is actually visible.
    const outerCover = card.closest('.labs-catalog')?.querySelector('.labs-cover');
    if (outerCover && outerCover.getAttribute('aria-expanded') !== 'true') outerCover.click();
    this.setCatOpen(card, true);
    this.afterLayoutChange();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    card.querySelector('.lab-cat-cover')?.focus({ preventScroll: true });
    // Shareable URL without triggering a re-render (replaceState fires no hashchange).
    try { history.replaceState(null, '', `#/labs/${moduleId}`); } catch { /* ignore */ }
  }

  bindStartButtons(scope) {
    scope.querySelectorAll('.start-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const lab = LABS.find(l => l.id === parseInt(btn.dataset.labId));
        if (lab) this.launchLab(lab);
      });
    });
  }

  // Engage a lab: pick the difficulty for this session, then submit the flag you
  // captured. The flag is validated server-side (control plane) which writes
  // progress with the service role — so a completion can't be faked client-side.
  launchLab(lab) {
    let selected = ['low', 'medium', 'high'].includes(this.securityLevel) ? this.securityLevel : 'low';
    // Per-level state for this lab: which levels are already solved, and the points
    // each level is worth (low/medium = 3, high = the remainder). A pre-per-level
    // "completed" row (no levels recorded) counts as all three done.
    const prog = this.progress.find(p => p.lab_id === lab.id);
    const solvedLevels = new Set(
      Array.isArray(prog?.levels) && prog.levels.length ? prog.levels
      : (prog?.status === 'completed' ? ['low', 'medium', 'high'] : [])
    );
    // Points come from the server catalog so the displayed per-level values can't
    // drift from what the server actually awards. `high` is the remainder.
    const totalPts = this.labPoints(lab);
    const hasContainer = this.labHasContainer(lab.id);
    const levelPts = { low: 3, medium: 3, high: Math.max(0, totalPts - 6) };
    // Walkthrough is gated behind a coin unlock (per lab, one-time). Reflect ownership +
    // balance in the intel section.
    const walkOwned = this.walletUnlocked(lab.id);
    const walkCoins = this.wallet?.coins;
    const walkLabel = walkOwned ? 'Full walkthrough' : `Unlock walkthrough (${WALKTHROUGH_COST} coins)`;
    const overlay = document.createElement('div');
    overlay.className = 'launch-overlay';
    overlay.innerHTML = `
      <div class="launch-modal" role="dialog" aria-modal="true" aria-labelledby="launchTitle">
        <button class="launch-close" type="button" aria-label="Close">${icon('chevron')}</button>
        <div class="holo-kicker">// ENGAGE TARGET</div>
        <h3 class="launch-title" id="launchTitle">${escHtml(lab.title)}</h3>
        ${lab.scenario ? `<p class="launch-scenario"><span class="lab-scenario-tag">SITE</span> ${escHtml(lab.scenario)}</p>` : ''}
        <p class="launch-sub">Solve all 3 levels to complete this lab — each awards its own points. <b>Impossible</b> is the secure build: study-only, no flag.</p>
        <div class="launch-levels" role="radiogroup" aria-label="Difficulty">
          ${['low', 'medium', 'high', 'impossible'].map(l => {
            const isImp = l === 'impossible';
            const s = isImp ? (lab.security.impossible || { label: 'Secure reference build' }) : lab.security[l];
            const c = SECURITY_DESCRIPTIONS[l].color;
            const solved = !isImp && solvedLevels.has(l);
            const foot = isImp ? 'study · no flag' : (solved ? 'solved ✓' : `+${levelPts[l]} pts`);
            return `<button class="launch-level ${l === selected ? 'sel' : ''} ${solved ? 'solved' : ''} ${isImp ? 'impossible' : ''}" data-level="${l}" role="radio" aria-checked="${l === selected}">
              <span class="launch-level-name" style="color:${c}">${l.toUpperCase()}</span>
              <span class="launch-level-desc">${escHtml(s?.label || '')}</span>
              <span class="launch-level-prot">${foot}</span>
            </button>`;
          }).join('')}
        </div>
        <div class="launch-instance" id="instancePanel">
          <div class="holo-kicker">// TARGET INSTANCE</div>
          <div class="inst-idle">
            <p class="inst-hint">Launch a private container for this lab, then open it and capture the flag.</p>
            <button class="onboard-cta" id="instLaunch" type="button">LAUNCH TARGET</button>
          </div>
          <div class="inst-live" hidden>
            <div class="inst-row">
              <a class="inst-url" id="instUrl" href="#" target="_blank" rel="noopener">open target ↗</a>
              <span class="inst-timer" id="instTimer" title="time left">--:--</span>
            </div>
            <div class="inst-actions">
              <button class="hud-btn accent" id="instConsole" type="button" title="Open an in-browser terminal (curl, sqlmap, nmap…) pointed at this target">${icon('terminal')} Terminal</button>
              <button class="hud-btn accent" id="instConsoleDesktop" type="button" title="Open a full Linux desktop GUI (Burp CE · ZAP · Firefox) pointed at this target">${icon('crown')} Desktop GUI</button>
              <button class="hud-btn" id="instExtend" type="button">+15 min</button>
              <button class="hud-btn danger" id="instTerminate" type="button">Terminate</button>
            </div>
          </div>
          <div class="launch-msg" id="instMsg" role="status" aria-live="polite"></div>
        </div>
        <div class="launch-flag">
          <label class="holo-kicker" for="flagInput">// SUBMIT CAPTURED FLAG</label>
          <div class="flag-row">
            <input id="flagInput" class="hud-input" placeholder="launch a target first" autocomplete="off" spellcheck="false" disabled>
            <button class="onboard-cta" id="flagSubmit" type="button" disabled>SUBMIT</button>
          </div>
          <div class="launch-msg" id="flagMsg" role="status" aria-live="polite"></div>
        </div>
        <div class="launch-intel">
          <div class="holo-kicker">// INTEL</div>
          <p class="intel-lead">Stuck? Hints are free. The full step-by-step walkthrough costs <b>${WALKTHROUGH_COST} coins</b> per lab — solve it yourself first to keep your coins.</p>
          <ol class="intel-hints" id="intelHints"></ol>
          <div class="intel-actions">
            <button class="hud-btn" id="hintBtn" type="button">Show a hint</button>
            <button class="hud-btn" id="walkBtn" type="button">${walkLabel}</button>
          </div>
          <p class="intel-coins" id="intelCoins">Balance: <b>${walkCoins ?? '—'}</b> ZAP coins${walkOwned ? ' · walkthrough owned ✓' : ''}</p>
          <div class="intel-walk" id="intelWalk" hidden></div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    let instTimerId = null;
    const close = () => {
      if (instTimerId) { clearInterval(instTimerId); instTimerId = null; }
      overlay.classList.remove('show');
      document.removeEventListener('keydown', onKey);
      setTimeout(() => overlay.remove(), 200);
      // A lab may have been launched/terminated in here → refresh the console's target list.
      if (this.currentPage === 'labs' && this._labsContainer) this.refreshLabsConsole(this._labsContainer);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.launch-close').addEventListener('click', close);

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
    let walkOwnedNow = walkOwned;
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
      } catch {
        walkEl.innerHTML = '<p class="intel-empty">Walkthrough not available for this lab yet.</p>';
        walkEl.hidden = false;
        walkBtn.disabled = false; walkBtn.textContent = walkOwnedNow ? 'Full walkthrough' : walkLabel;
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
          walkBtn.disabled = false; walkBtn.textContent = walkLabel;
          this.notifications.show(data.error || 'Not enough coins.', 'error', 4000);
        } else {
          throw new Error(data.error || 'unlock failed');
        }
      } catch {
        walkBtn.disabled = false; walkBtn.textContent = walkLabel;
        this.notifications.show('Could not unlock — is the server running and configured?', 'error', 4000);
      }
    });

    // ── Target instance lifecycle (launch → open → extend/terminate) ──
    const instMsg = overlay.querySelector('#instMsg');
    const idleView = overlay.querySelector('.inst-idle');
    const liveView = overlay.querySelector('.inst-live');
    const urlEl = overlay.querySelector('#instUrl');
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
      idleView.hidden = true; liveView.hidden = false;
      instMsg.className = 'launch-msg'; instMsg.textContent = '';
      setFlagEnabled(true);
      stopTimer(); tick(); instTimerId = setInterval(tick, 1000);
    };
    const showIdle = (note) => {
      stopTimer();
      liveView.hidden = true; idleView.hidden = false;
      setFlagEnabled(false);
      if (note) { instMsg.className = 'launch-msg'; instMsg.textContent = note; }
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
    const recoverInstance = async (attempts = 8, delayMs = 2000) => {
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
    });
    overlay.querySelector('#instConsole').addEventListener('click', () => this.openAttackConsole(liveUrl, lab, 'terminal'));
    overlay.querySelector('#instConsoleDesktop').addEventListener('click', () => this.openAttackConsole(liveUrl, lab, 'desktop'));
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
      input.focus();
    });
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

  filterLabs(container) {
    const search = container.querySelector('#labSearch')?.value.toLowerCase() || '';
    const grid = container.querySelector('#labsGrid');

    const filtered = LABS.filter(lab => !search
      || lab.title.toLowerCase().includes(search)
      || lab.description.toLowerCase().includes(search)
      || (lab.scenario || '').toLowerCase().includes(search));

    // With an active search, expand the matching cards so the hits are visible;
    // when just browsing, keep every category collapsed.
    grid.innerHTML = this.renderLabGroups(filtered, !!search);
    const count = container.querySelector('#labsCount');
    if (count) count.textContent = filtered.length;
    this.bindStartButtons(grid);
    this.afterLayoutChange(); // row count changed → resync scroll systems
  }

  // Group the given labs by module — in MODULES order — into collapsible
  // category cards (all XSS labs under one card, all SQLi under another, etc.).
  // Each card carries a short topic description and behaves like the outer
  // "Web Security Labs" cover: closed by default, click to open. Empty modules
  // are skipped, so this also renders a filtered subset. When `forceOpen` is
  // true (an active search/filter) every matching card renders expanded so the
  // hits are visible. `i` staggers the row reveal across the whole list.
  renderLabGroups(labs, forceOpen = false) {
    let i = 0;
    const groups = MODULES
      .map(mod => ({ mod, items: labs.filter(l => l.module === mod.id) }))
      .filter(g => g.items.length);
    if (!groups.length) return '<div class="labs-empty">// no targets match — widen the sweep</div>';
    const openSet = this.loadOpenCats();
    return groups.map(({ mod, items }) => {
      // Open when a search forces it, or when the user last left this card open.
      const open = forceOpen || openSet.has(mod.id);
      const bodyId = `labcat-${mod.id}`;
      // Progress at a glance: how many labs in this category are fully pwned.
      const done = items.filter(l => this.progress.some(p => p.lab_id === l.id && p.status === 'completed')).length;
      const full = done === items.length && items.length > 0;
      return `
      <section class="lab-cat ${open ? 'open' : ''}" data-module="${mod.id}">
        <button class="lab-cat-cover" type="button" aria-expanded="${open}" aria-controls="${bodyId}">
          <span class="lab-cat-ico" aria-hidden="true">${moduleIcon(mod.id)}</span>
          <span class="lab-cat-text">
            <span class="lab-cat-name">${escHtml(mod.name)}</span>
            <span class="lab-cat-desc">${escHtml(mod.desc || '')}</span>
          </span>
          <span class="lab-cat-count ${full ? 'full' : ''}" title="${done} of ${items.length} pwned" aria-label="${done} of ${items.length} pwned">${done}/${items.length}</span>
          <span class="lab-cat-cta"><span class="lab-cat-cta-txt">${open ? 'CLOSE' : 'OPEN'}</span><span class="lab-cat-chevron" aria-hidden="true">${icon('chevron')}</span></span>
        </button>
        <div class="lab-cat-body" id="${bodyId}"${open ? '' : ' hidden'}>
          <div class="labs-list">${items.map(lab => this.renderLabRow(lab, i++)).join('')}</div>
        </div>
      </section>`;
    }).join('');
  }

  // One lab presented as a single row inside the "Web Security Labs" card.
  // Difficulty (low/medium/high) is chosen at launch, not shown fixed here.
  renderLabRow(lab, i = 0) {
    const p = this.progress.find(x => x.lab_id === lab.id);
    const done = p?.status === 'completed';
    const levelsDone = done ? 3 : (Array.isArray(p?.levels) ? p.levels.length : 0);
    const available = this.labHasContainer(lab.id);
    const pts = this.labPoints(lab);
    const state = done ? '✓ PWNED' : `${levelsDone}/3 LEVELS`;
    const btn = available
      ? `<button class="hud-btn start-btn" data-lab-id="${lab.id}">${done ? 'RETRY' : 'ENGAGE'}</button>`
      : `<button class="hud-btn start-btn" data-lab-id="${lab.id}" disabled title="Target not available yet">SOON</button>`;
    return `
      <div class="lab-row ${done ? 'pwned' : ''} ${available ? '' : 'soon'}" style="--i:${i}">
        <span class="lab-row-ico" aria-hidden="true">${moduleIcon(lab.module)}</span>
        <div class="lab-row-main">
          <div class="lab-row-head">
            <h3 class="lab-name">${lab.title}</h3>
            <span class="diff-chip ${lab.difficulty}">${lab.difficulty.toUpperCase()}</span>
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

  // One virtual machine presented as a row inside the "Machine Labs" card.
  renderMachineRow(m) {
    return `
      <div class="lab-row">
        <span class="lab-row-ico" aria-hidden="true">${icon(m.icon)}</span>
        <div class="lab-row-main">
          <div class="lab-row-head">
            <h3 class="lab-name">${m.name}</h3>
            <span class="diff-chip role-${m.role}">${m.role.toUpperCase()}</span>
            <span class="lab-row-mod">${m.os}</span>
          </div>
          <p class="lab-brief">${m.desc}</p>
          <div class="lab-sec">
            <span class="lab-sec-key">SPECS</span>
            <span class="lab-sec-val">${m.specs}</span>
          </div>
        </div>
        <div class="lab-row-end">
          <span class="lab-state">○ ROADMAP</span>
          <button class="hud-btn machine-btn" data-machine-id="${m.id}" aria-disabled="true">COMING SOON</button>
        </div>
      </div>
    `;
  }

  // ================================================================
  // LEADERBOARD
  // ================================================================
  async renderLeaderboard(container) {
    const html = `
      <div class="page-header"><h1 class="page-title">Leaderboard</h1><p class="page-subtitle">Top hackers</p></div>
      <div class="leaderboard-wrapper"><table class="leaderboard-table"><thead><tr><th>RANK</th><th>PLAYER</th><th>POINTS</th><th>LABS</th></tr></thead><tbody id="lbBody">${this.renderLeaderboardSkeletonRows()}</tbody></table></div>
    `;
    transitionPage(container, html, async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        const { data: prog } = await supabase.from('user_progress').select('score, status').eq('user_id', user.id);
        const completed = (prog || []).filter(p => p.status === 'completed');
        const points = (prog || []).reduce((sum, p) => sum + (p.score || 0), 0); // include partial per-level points
        const scores = [{ name: user.user_metadata?.username || user.email?.split('@')[0] || 'You', pts: points, labs: completed.length }];
        const body = document.getElementById('lbBody');
        if (body) body.innerHTML = scores.map((u, i) => `<tr><td><span class="lb-rank">${i === 0 ? `<span class="lb-medal" aria-label="1st place">${icon('medal')}</span>` : `#${i + 1}`}</span></td><td>${escHtml(u.name)}</td><td style="color:var(--accent)">${u.pts}</td><td>${u.labs}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center;padding:60px;color:var(--text2)">No data yet</td></tr>';
      } catch {
        const body = document.getElementById('lbBody');
        if (body) body.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:60px;color:var(--text2)">No data yet</td></tr>';
      }
      initMotion(container);
    });
  }

  // ================================================================
  // PROFILE
  // ================================================================
  async renderProfile(container) {
    await this.loadProgress();
    if (this.currentPage !== 'profile') return; // navigated away before this resolved
    const u = this.user;
    const name = u.user_metadata?.username || u.email?.split('@')[0] || 'Hacker';
    const completed = this.progress.filter(p => p.status === 'completed');
    const points = this.progress.reduce((sum, p) => sum + (p.score || 0), 0); // include partial per-level points
    const lvl = getLevel(points);
    const rank = getRank(points);
    const badges = this.getEarnedBadges(completed).length;
    const joined = u.created_at ? new Date(u.created_at).toLocaleDateString() : '—';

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
              <div class="hero-meta">${escHtml(u.email)} &nbsp;·&nbsp; <b>LEVEL ${lvl.level}</b> &nbsp;·&nbsp; GLOBAL RANK <b>#${rank}</b></div>
            </div>
          </div>
        </header>

        <section class="deck-section" style="margin-bottom:36px">
          <h2 class="sr-only">Statistics</h2>
          <div class="profile-stats-hud">
            ${stat('POINTS', points, 'total score')}
            ${stat('LABS PWNED', completed.length, `of ${LABS.length} targets`)}
            ${stat('BADGES', badges, 'unlocked')}
          </div>
        </section>

        <section class="deck-section" style="margin-bottom:36px">
          <div class="holo">
            <h2 class="holo-kicker">ACCOUNT</h2>
            <div class="settings-group" style="margin-bottom:0">
              ${row('Email', u.email)}
              ${row('Username', name)}
              ${row('Member Since', joined)}
              ${row('Default Security', this.securityLevel)}
              ${row('Two-Factor Auth', 'Not enabled', ' style="color:var(--warning)"')}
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
        await supabase.auth.signOut();
        window.location.href = '/';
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
    try {
      const { data } = await supabase.from('user_progress').select('*').eq('user_id', this.user.id);
      this.progress = data || [];
    } catch { this.progress = []; }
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
      if (data.ok) this.achievements = { earned: data.earned || [], catalog: data.catalog || [] };
    } catch { /* keep prior on transient failure */ }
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

  // The attacker-console panel (mode toggle + live targets + bare launch). Lives on the Labs
  // page, under the catalog — you attack the labs you launch, so it sits with them.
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

  // In-browser attacker console: spin up (or reuse) a per-user box pointed at `target` (the
  // live lab URL) and embed it full-screen. variant 'terminal' = ttyd; 'desktop' = noVNC GUI.
  async openAttackConsole(target, lab, variant = 'terminal') {
    // Tear down any prior overlay so we never stack two consoles.
    document.querySelector('.console-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'console-overlay';
    const isDesktop = variant === 'desktop';
    // a11y: this is a modal dialog. Label it, and (below) trap Esc-to-close + move focus into it.
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `${isDesktop ? 'Desktop' : 'Attacker'} console${lab ? ` for ${lab.title}` : ''}`);
    overlay.innerHTML = `
      <div class="console-shell">
        <div class="console-bar">
          <span class="console-title">${icon(isDesktop ? 'crown' : 'terminal')} ${isDesktop ? 'DESKTOP' : 'ATTACKER'} CONSOLE${lab ? ` · ${escHtml(lab.title)}` : ''}</span>
          <span class="console-target">${target ? `target: ${escHtml(target)}` : 'no target attached'}</span>
          <span class="console-target" title="Clipboard help">${isDesktop
            ? '📋 host→desktop: open the noVNC bar (left) → Clipboard'
            : '📋 select to copy · right-click or Ctrl+Shift+V to paste'}</span>
          <span class="console-spacer"></span>
          <span class="console-timer" id="consoleTimer" title="Session time remaining"></span>
          <button class="hud-btn" id="consoleExtend" type="button">+15 min</button>
          <button class="hud-btn" id="consoleReconnect" type="button">Reconnect</button>
          <button class="hud-btn danger" id="consoleKill" type="button">Terminate</button>
          <button class="console-close" id="consoleClose" type="button" aria-label="Close">✕</button>
        </div>
        <div class="console-body">
          <div class="console-status" id="consoleStatus">${icon('server')} spinning up your ${isDesktop ? 'desktop (Burp · ZAP · Firefox)…' : 'attacker box…'}</div>
          <iframe class="console-frame" id="consoleFrame" title="Attacker console" allow="clipboard-read; clipboard-write" hidden></iframe>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('show'));

    const statusEl = overlay.querySelector('#consoleStatus');
    const frame = overlay.querySelector('#consoleFrame');
    const timerEl = overlay.querySelector('#consoleTimer');
    const extendBtn = overlay.querySelector('#consoleExtend');
    let expiresAt = 0;        // ms epoch of the box's TTL
    let autoExtending = false;
    const authHeaders = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      return { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` };
    };

    // Countdown: show time remaining and auto-extend once it drops under 3 min while the console is
    // open (a box actively in use shouldn't be reaped out from under the user). Manual +15 too.
    const doExtend = async () => {
      try {
        const r = await fetch('/api/attacker/instance/extend', { method: 'POST', headers: await authHeaders() });
        const d = await r.json();
        if (d.ok && d.instance) { expiresAt = d.instance.expiresAt; return true; }
      } catch { /* ignore */ }
      return false;
    };
    const renderTimer = () => {
      if (!expiresAt) { timerEl.textContent = ''; return; }
      const left = Math.max(0, expiresAt - Date.now());
      const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
      timerEl.textContent = `⏱ ${m}:${String(s).padStart(2, '0')}`;
      timerEl.classList.toggle('low', left < 3 * 60000);
      if (left < 3 * 60000 && left > 0 && !autoExtending) {
        autoExtending = true;
        doExtend().finally(() => { autoExtending = false; });
      }
    };
    const timerInt = setInterval(renderTimer, 1000);

    let released = false;
    // a11y: Esc closes the console; move keyboard focus into the dialog on open (once the iframe is
    // clicked it takes focus itself). The key handler is on document so Esc works before the iframe
    // grabs focus; it's removed on close.
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    const close = () => {
      clearInterval(timerInt);
      document.removeEventListener('keydown', onKey);
      // Soft-release the box (shorten its TTL) so an abandoned console reaps promptly. Best-effort,
      // fire-and-forget; a reopen within the grace reuses it. Skipped after an explicit Terminate.
      if (!released) { released = true; authHeaders().then((h) => fetch('/api/attacker/instance/release', { method: 'POST', headers: h })).catch(() => {}); }
      overlay.classList.remove('show');
      setTimeout(() => overlay.remove(), 200);
    };
    requestAnimationFrame(() => overlay.querySelector('#consoleClose')?.focus());

    // ttyd embeds under the secret /<token>/ base-path; noVNC at /vnc.html with the token as the
    // VNC password. The server health-gates the launch (returns only once the box is up), so only a
    // small settle delay is needed before the first load; noVNC/ttyd reconnect covers any slack.
    // Same-origin by default: the console is served through the platform proxy at /console/<token>/
    // so the iframe shares our origin and the browser clipboard API works. If the proxy is disabled
    // (inst.proxied === false), fall back to the box's own localhost origin (cross-origin).
    const embedUrl = (inst) => {
      const proxied = inst.proxied !== false;
      const base = proxied ? `/console/${inst.token}` : inst.url;
      if (inst.variant !== 'desktop') {
        // ttyd serves under /console/<token>/ (its base-path) in both modes.
        return proxied ? `/console/${inst.token}/` : `${inst.url}/console/${inst.token}/`;
      }
      // The websocket carries the full token via the websockify TokenFile path (strong gate); the VNC
      // password (?password=) is the secondary layer. The ws path is rooted so noVNC routes it right.
      const wsBase = proxied ? `console/${inst.token}/websockify` : 'websockify';
      const path = inst.token ? `${wsBase}?token=${encodeURIComponent(inst.token)}` : wsBase;
      const pw = inst.token ? `&password=${encodeURIComponent(inst.token)}` : '';
      return `${base}/vnc.html?autoconnect=true&resize=remote&reconnect=true&path=${encodeURIComponent(path)}${pw}`;
    };
    const mount = (inst) => {
      expiresAt = inst.expiresAt || 0;
      renderTimer();
      const delay = inst.variant === 'desktop' ? 1500 : 300;
      statusEl.hidden = false; frame.hidden = true;
      setTimeout(() => { frame.src = embedUrl(inst); frame.hidden = false; statusEl.hidden = true; }, delay);
    };

    overlay.querySelector('#consoleClose').addEventListener('click', close);
    // Reassigning an iframe's src to itself forces it to reload — the intended
    // "reconnect" behavior (not a mistaken self-assignment).
    // eslint-disable-next-line no-self-assign
    overlay.querySelector('#consoleReconnect').addEventListener('click', () => { if (frame.src) frame.src = frame.src; });
    extendBtn.addEventListener('click', async () => {
      extendBtn.disabled = true;
      const ok = await doExtend();
      this.notifications.show(ok ? 'Console extended +15 min.' : 'Could not extend the console.', ok ? 'success' : 'error', 2500);
      renderTimer();
      extendBtn.disabled = false;
    });
    overlay.querySelector('#consoleKill').addEventListener('click', async () => {
      try { await fetch('/api/attacker/instance', { method: 'DELETE', headers: await authHeaders() }); } catch { /* ignore */ }
      this.notifications.show('Attacker console terminated.', 'info', 2500);
      close();
    });

    try {
      const res = await fetch('/api/attacker/instance', {
        method: 'POST', headers: await authHeaders(), body: JSON.stringify({ target: target || '', variant }),
      });
      const data = await res.json();
      if (data.ok && data.instance) {
        mount(data.instance);
      } else {
        statusEl.innerHTML = `⚠ ${escHtml(data.error || 'Could not start the console.')}`;
      }
    } catch {
      statusEl.innerHTML = '⚠ Network error starting the console — is the server running?';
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
  renderActivity() {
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
}

new SPA();
