import { ParticleSystem } from './particles.js';
import { emitLevelUp, emitBadgeUnlock } from './game-events.js';

// ================================================================
// GAMIFICATION — pure progression logic + celebration/animation helpers.
// Levels/rank derive from total points; streak from completion dates.
// ================================================================

// Shared rank thresholds (points => global rank). Exported so the SPA's
// rank display and getNextRankInfo can never drift apart.
export const RANK_THRESHOLDS = [
  { pts: 400, rank: 1 },
  { pts: 300, rank: 2 },
  { pts: 200, rank: 3 },
  { pts: 100, rank: 5 },
  { pts: 50, rank: 10 },
  { pts: 0, rank: 25 },
];

export function getRank(pts) {
  return RANK_THRESHOLDS.find(t => pts >= t.pts).rank;
}

export function getNextRankInfo(pts) {
  const idx = RANK_THRESHOLDS.findIndex(t => pts >= t.pts);
  const current = RANK_THRESHOLDS[idx];
  const next = RANK_THRESHOLDS[idx - 1] || null;
  if (!next) return { current: current.rank, next: null, ptsToNext: 0, pct: 100 };
  const floor = current.pts;
  const pct = Math.min(100, ((pts - floor) / (next.pts - floor)) * 100);
  return { current: current.rank, next: next.rank, ptsToNext: next.pts - pts, pct };
}

// XP needed to clear a given level. Tuned so the catalog max (450 pts)
// lands around level 6-7: 55+70+85+100+115 = 425 cleared by level 6.
function xpForLevel(level) {
  return 40 + level * 15;
}

export function getLevel(totalPoints) {
  let level = 1;
  let remaining = totalPoints;
  while (remaining >= xpForLevel(level)) {
    remaining -= xpForLevel(level);
    level++;
  }
  const xpNeed = xpForLevel(level);
  return { level, xpInto: remaining, xpNeed, pct: (remaining / xpNeed) * 100 };
}

// Consecutive-day completion streak, walking back from today. A streak
// survives until a full calendar day is missed (yesterday still counts).
export function getStreak(progress) {
  const days = new Set(
    progress
      .filter(p => p.completed_at)
      .map(p => new Date(p.completed_at).toISOString().split('T')[0])
  );
  if (!days.size) return 0;

  const dayStr = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    return d.toISOString().split('T')[0];
  };

  let offset = days.has(dayStr(0)) ? 0 : 1;
  if (!days.has(dayStr(offset))) return 0;

  let streak = 0;
  while (days.has(dayStr(offset + streak))) streak++;
  return streak;
}

// ================================================================
// Animation helpers
// ================================================================
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Animate an element's text from `from` to `to` with ease-out cubic.
export function countUp(el, to, { duration = 900, from = 0, format = (n) => n } = {}) {
  if (!el) return;
  if (reducedMotion() || to === from) {
    el.textContent = format(to);
    return;
  }
  const start = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Shared particle system on #fxCanvas, created on first celebration.
let fx = null;
export function celebrate(x, y, count = 40) {
  if (reducedMotion()) return;
  if (!fx) {
    if (!document.getElementById('fxCanvas')) return;
    fx = new ParticleSystem('fxCanvas');
  }
  fx.create(x, y, count);
}

// ================================================================
// Level-up + badge-reveal orchestration (localStorage-gated so each
// milestone celebrates exactly once per browser).
// ================================================================
const LEVEL_KEY = 'zap_last_level';
const BADGES_KEY = 'zap_seen_badges';

export function checkLevelUp(level, notifications) {
  const last = parseInt(localStorage.getItem(LEVEL_KEY) || '1', 10);
  localStorage.setItem(LEVEL_KEY, String(level));
  if (level <= last) return;

  // Notify the 3D presentation layer (reactor charge-release + FOV punch).
  emitLevelUp(level);

  if (reducedMotion()) {
    notifications?.show(`Level ${level} reached!`, 'success', 4000);
    return;
  }
  showLevelUpOverlay(level);
}

function showLevelUpOverlay(level) {
  const overlay = document.createElement('div');
  overlay.className = 'levelup-overlay';
  overlay.innerHTML = `
    <div class="levelup-card">
      <div class="levelup-num">${level}</div>
      <div class="levelup-title">LEVEL UP</div>
      <div class="levelup-sub">access tier upgraded</div>
    </div>
  `;
  document.body.appendChild(overlay);

  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  [0, 250, 500].forEach((delay, i) =>
    setTimeout(() => celebrate(cx + (i - 1) * 120, cy - 60, 50), delay)
  );

  const dismiss = () => {
    overlay.classList.add('closing');
    setTimeout(() => overlay.remove(), 300);
  };
  overlay.addEventListener('click', dismiss);
  setTimeout(dismiss, 2500);
}

// Returns the set of badge ids that are newly earned (not yet celebrated)
// and persists them as seen. Caller triggers the visual reveal.
export function takeNewBadges(earnedIds) {
  let seen;
  try { seen = JSON.parse(localStorage.getItem(BADGES_KEY)) || []; } catch { seen = []; }
  const fresh = earnedIds.filter(id => !seen.includes(id));
  if (fresh.length) {
    localStorage.setItem(BADGES_KEY, JSON.stringify([...seen, ...fresh]));
    // Drive the 3D medallion assemble animation for each newly earned badge.
    emitBadgeUnlock(fresh);
  }
  return fresh;
}
