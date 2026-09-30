// Server-side achievements / first-blood / season store — all reads/writes use the
// SERVICE ROLE (bypasses RLS), same pattern as server/wallet.js. Clients never write
// these tables; the leaderboard is exposed only through read endpoints that sanitize
// output (username + points, no ids). All methods are best-effort from the caller's
// perspective: /submit wraps recordSolve in try/catch so a hiccup never fails a solve.
const { evaluate, newlyEarned, meta } = require('./achievements');
const { currentSeason } = require('./seasons');
const { makeKeyedMutex } = require('./locks');

// Process-wide per-user serialization for season tallies (same pattern as
// wallet.js coinMutex): the /submit lock is keyed per (user,lab), so solves of
// DIFFERENT labs run concurrently and their GET-then-PATCH season updates
// would otherwise lose each other. Must be module-scope, not per instance.
const seasonMutex = makeKeyedMutex();

module.exports = function makeAchievements({ SUPABASE_URL, SERVICE_KEY }) {
  const base = `${SUPABASE_URL}/rest/v1`;
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const min = { ...h, Prefer: 'return=minimal' };

  async function getJson(url) {
    const q = await fetch(url, { headers: h });
    if (!q.ok) throw new Error(`GET ${url} → ${q.status}: ${await q.text()}`);
    return q.json();
  }

  // Try to claim the first blood for (lab, level). The composite PK makes this a race-safe
  // claim: exactly one insert wins (201); everyone else collides (409). Returns whether
  // THIS user got it.
  async function claimFirstBlood(userId, labId, level) {
    const ins = await fetch(`${base}/first_bloods`, {
      method: 'POST', headers: min,
      body: JSON.stringify({ lab_id: labId, level, user_id: userId }),
    });
    if (ins.status === 201 || ins.status === 204) return true;
    if (ins.status === 409) return false;   // someone already holds it
    throw new Error(`first_blood insert ${ins.status}: ${await ins.text()}`);
  }

  async function countFirstBloods(userId) {
    const rows = await getJson(`${base}/first_bloods?user_id=eq.${userId}&select=lab_id`);
    return Array.isArray(rows) ? rows.length : 0;
  }

  // Add `points` to the caller's tally for the current season. Serialized per
  // user (see seasonMutex): concurrent solves of different labs must not
  // interleave the read-modify-write and drop one lab's points.
  async function addSeasonPoints(userId, points) {
    return seasonMutex(userId, () => addSeasonPointsLocked(userId, points));
  }

  // The unlocked inner step (caller already holds the per-user mutex, including
  // the 409-race retry below — never call the locked wrapper recursively).
  async function addSeasonPointsLocked(userId, points) {
    const { id } = currentSeason();
    if (!points) return { id, points: await getSeasonPoints(id, userId) };
    const rows = await getJson(`${base}/season_scores?season_id=eq.${id}&user_id=eq.${userId}&select=points`);
    if (Array.isArray(rows) && rows.length) {
      const next = (rows[0].points || 0) + points;
      const w = await fetch(`${base}/season_scores?season_id=eq.${id}&user_id=eq.${userId}`, {
        method: 'PATCH', headers: min, body: JSON.stringify({ points: next, updated_at: new Date().toISOString() }),
      });
      if (!w.ok) throw new Error(`season update ${w.status}: ${await w.text()}`);
      return { id, points: next };
    }
    const insBody = { season_id: id, user_id: userId, points };
    const ins = await fetch(`${base}/season_scores`, { method: 'POST', headers: min, body: JSON.stringify(insBody) });
    if (ins.status === 409) return addSeasonPointsLocked(userId, points); // raced → retry as an update
    if (!ins.ok) throw new Error(`season insert ${ins.status}: ${await ins.text()}`);
    return { id, points };
  }

  async function getSeasonPoints(seasonId, userId) {
    const rows = await getJson(`${base}/season_scores?season_id=eq.${seasonId}&user_id=eq.${userId}&select=points`);
    return Array.isArray(rows) && rows.length ? (rows[0].points || 0) : 0;
  }

  async function earnedKeys(userId) {
    const rows = await getJson(`${base}/user_achievements?user_id=eq.${userId}&select=achievement`);
    return Array.isArray(rows) ? rows.map((r) => r.achievement) : [];
  }

  // Derive the achievement context from the user's full progress + first-blood count.
  async function buildContext(userId, totalLabs, firstBloods) {
    const rows = await getJson(`${base}/user_progress?user_id=eq.${userId}&select=levels,score,status`);
    let solvedLevels = 0, completedLabs = 0, totalPoints = 0;
    for (const r of rows || []) {
      solvedLevels += Array.isArray(r.levels) ? r.levels.length : 0;
      if (r.status === 'completed') completedLabs += 1;
      totalPoints += r.score || 0;
    }
    return { solvedLevels, completedLabs, totalLabs, firstBloods, totalPoints };
  }

  // Called after a successful solve (best-effort). Claims first blood, adds season points,
  // then unlocks any newly-qualified achievements. Returns what to surface to the client.
  async function recordSolve({ userId, labId, level, awarded = 0, totalLabs = 0 }) {
    const firstBlood = await claimFirstBlood(userId, labId, level).catch(() => false);
    const season = await addSeasonPoints(userId, awarded).catch(() => null);

    const fbCount = await countFirstBloods(userId).catch(() => (firstBlood ? 1 : 0));
    const ctx = await buildContext(userId, totalLabs, fbCount);
    const before = await earnedKeys(userId).catch(() => []);
    const fresh = newlyEarned(before, evaluate(ctx));

    if (fresh.length) {
      const body = fresh.map((k) => ({ user_id: userId, achievement: k }));
      // ignoreDuplicates so a racing solve inserting the same key doesn't 409 the batch.
      await fetch(`${base}/user_achievements`, {
        method: 'POST', headers: { ...min, Prefer: 'return=minimal,resolution=ignore-duplicates' },
        body: JSON.stringify(body),
      }).catch(() => {});
    }
    return { firstBlood, newAchievements: fresh.map(meta).filter(Boolean), season };
  }

  // The signed-in user's own badge wall: which they've earned + the full catalog.
  async function getUserAchievements(userId) {
    const earned = new Set(await earnedKeys(userId).catch(() => []));
    const { ACHIEVEMENTS } = require('./achievements');
    return {
      earned: [...earned],
      catalog: ACHIEVEMENTS.map(({ key, name, desc, icon }) => ({ key, name, desc, icon, earned: earned.has(key) })),
    };
  }

  // Resolve a batch of user ids → { id: username } (service role; users is select-own for
  // clients, so this join must happen server-side).
  async function usernamesFor(ids) {
    const uniq = [...new Set(ids)].filter(Boolean);
    if (!uniq.length) return {};
    const rows = await getJson(`${base}/users?id=in.(${uniq.join(',')})&select=id,username`).catch(() => []);
    const map = {};
    for (const r of rows || []) map[r.id] = r.username || 'anon';
    return map;
  }

  // Top N of the current (or given) season — sanitized (username + points only).
  async function getSeasonLeaderboard({ limit = 20, seasonId } = {}) {
    const season = seasonId ? { id: seasonId } : currentSeason();
    const rows = await getJson(
      `${base}/season_scores?season_id=eq.${season.id}&order=points.desc&limit=${limit}&select=user_id,points`,
    ).catch(() => []);
    const names = await usernamesFor((rows || []).map((r) => r.user_id));
    return {
      season: currentSeason(),
      board: (rows || []).map((r, i) => ({ rank: i + 1, username: names[r.user_id] || 'anon', points: r.points || 0 })),
    };
  }

  // Recent first bloods for the activity feed (sanitized).
  async function getRecentFirstBloods({ limit = 15 } = {}) {
    const rows = await getJson(
      `${base}/first_bloods?order=created_at.desc&limit=${limit}&select=user_id,lab_id,level,created_at`,
    ).catch(() => []);
    const names = await usernamesFor((rows || []).map((r) => r.user_id));
    return (rows || []).map((r) => ({
      username: names[r.user_id] || 'anon', labId: r.lab_id, level: r.level, at: r.created_at,
    }));
  }

  return { recordSolve, getUserAchievements, getSeasonLeaderboard, getRecentFirstBloods,
    addSeasonPoints }; // exported for unit testing (concurrency)
};
