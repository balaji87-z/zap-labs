// Titles — cosmetic display names unlocked at milestones. User selects one as
// their active title. Same context as achievements, so no extra DB queries.
const TITLES = [
  { key: 'title_script_kiddie', title: 'Script Kiddie', desc: 'Complete 1 lab',          test: (c) => c.completedLabs >= 1 },
  { key: 'title_grey_hat',      title: 'Grey Hat',      desc: 'Complete 5 labs',         test: (c) => c.completedLabs >= 5 },
  { key: 'title_bug_hunter',    title: 'Bug Bounty Hunter', desc: 'Complete 10 labs',    test: (c) => c.completedLabs >= 10 },
  { key: 'title_zero_day',      title: 'Zero Day Legend',    desc: 'Complete all 20 labs', test: (c) => c.totalLabs > 0 && c.completedLabs >= c.totalLabs },
  { key: 'title_blood_donor',   title: 'Blood Donor',   desc: 'Claim 5 first bloods',   test: (c) => c.firstBloods >= 5 },
  { key: 'title_season_king',   title: 'Season Champion', desc: 'Win a weekly season',   event: true, test: () => false },
];

const TITLE_BY_KEY = new Map(TITLES.map((t) => [t.key, t]));

function evaluateTitles(ctx) {
  const c = { solvedLevels: 0, completedLabs: 0, totalLabs: 0, firstBloods: 0, totalPoints: 0, ...(ctx || {}) };
  return TITLES.filter((t) => t.test(c)).map((t) => t.key);
}

function titleMeta(key) {
  return TITLE_BY_KEY.get(key) || null;
}

// Achievements — pure definitions + evaluation, no I/O (unit-testable). The store
// (server/achievements-store.js) persists earned rows; this module only decides
// which achievements a given progress snapshot qualifies for. Keeping it pure means
// the (fiddly) unlock rules are covered by fast unit tests with no DB.
//
// Each achievement is earned once and never revoked. `evaluate(ctx)` returns the
// FULL set the user currently qualifies for; the store diffs that against what's
// already earned to find the newly-unlocked ones (so re-evaluating is idempotent).

// ctx shape (all numbers, derived from the user's progress + first-blood facts):
//   { solvedLevels, completedLabs, totalLabs, firstBloods, totalPoints }
const ACHIEVEMENTS = [
  { key: 'initiate',      name: 'Initiate',        icon: 'zap',    desc: 'Solve your first level.',                    test: (c) => c.solvedLevels >= 1 },
  { key: 'first_lab',     name: 'Boot-to-Root',    icon: 'flag',   desc: 'Fully complete your first lab.',              test: (c) => c.completedLabs >= 1 },
  { key: 'five_labs',     name: 'Operator',        icon: 'target', desc: 'Fully complete 5 labs.',                      test: (c) => c.completedLabs >= 5 },
  { key: 'ten_labs',      name: 'Veteran',         icon: 'shield', desc: 'Fully complete 10 labs.',                     test: (c) => c.completedLabs >= 10 },
  { key: 'clean_sweep',   name: 'Clean Sweep',     icon: 'crown',  desc: 'Complete every available lab.',               test: (c) => c.totalLabs > 0 && c.completedLabs >= c.totalLabs },
  { key: 'first_blood',   name: 'First Blood',     icon: 'blood',  desc: 'Be the first to solve a level of any lab.',   test: (c) => c.firstBloods >= 1 },
  { key: 'blood_hunter',  name: 'Blood Hunter',    icon: 'blood',  desc: 'Claim 5 first bloods.',                       test: (c) => c.firstBloods >= 5 },
  { key: 'grinder',       name: 'Grinder',         icon: 'bolt',   desc: 'Solve 25 levels in total.',                   test: (c) => c.solvedLevels >= 25 },
  { key: 'points_100',    name: 'Century',         icon: 'star',   desc: 'Reach 100 points.',                           test: (c) => c.totalPoints >= 100 },
  { key: 'points_250',    name: 'High Roller',     icon: 'star',   desc: 'Reach 250 points.',                           test: (c) => c.totalPoints >= 250 },
  // Event badge: granted by the weekly season rollover (server/season-rollover.js), never
  // by threshold eval — `test` returns false so `evaluate` can never auto-award it.
  { key: 'season_champion', name: 'Season Champion', icon: 'crown', desc: 'Finish #1 on a weekly season leaderboard.', event: true, test: () => false },
];

const BY_KEY = new Map(ACHIEVEMENTS.map((a) => [a.key, a]));

// Full set of achievement keys the ctx currently qualifies for.
function evaluate(ctx) {
  const c = {
    solvedLevels: 0, completedLabs: 0, totalLabs: 0, firstBloods: 0, totalPoints: 0,
    ...(ctx || {}),
  };
  return ACHIEVEMENTS.filter((a) => a.test(c)).map((a) => a.key);
}

// The keys in `earnedNow` that weren't already in `earnedBefore` (the newly-unlocked ones).
function newlyEarned(earnedBefore, earnedNow) {
  const before = new Set(earnedBefore || []);
  return (earnedNow || []).filter((k) => !before.has(k));
}

// Public metadata for a key (name/desc/icon) — used to build client-friendly payloads.
function meta(key) {
  return BY_KEY.get(key) || null;
}

module.exports = { ACHIEVEMENTS, evaluate, newlyEarned, meta, TITLES, evaluateTitles, titleMeta };
