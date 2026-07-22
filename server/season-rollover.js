// Weekly-season rollover — when an ISO-week season ends, settle it: pay the #1 a coin
// bonus and grant the one-off `season_champion` badge, recording the outcome in
// `season_results` so it's idempotent (a season is settled exactly once, no double-pay).
//
// No scheduler needed: settle() runs on boot + on an interval (index.js), and is safe to
// call concurrently — the `season_results` PK is the claim. Ordering is CLAIM-FIRST
// (insert the result row, then pay): if two callers race, only the 201 winner pays; the
// 409 loser skips. The rare failure (crash between claim and pay) leaves a season settled-
// but-unpaid, which is strictly safer than paying twice.
const { SEASON_CHAMPION_COINS } = require('./coins');
const { settleableSeasons, pickWinner } = require('./seasons');

module.exports = function makeSeasonRollover({ SUPABASE_URL, SERVICE_KEY, wallet }) {
  const base = `${SUPABASE_URL}/rest/v1`;
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const min = { ...h, Prefer: 'return=minimal' };

  async function getJson(url) {
    const q = await fetch(url, { headers: h });
    if (!q.ok) throw new Error(`GET ${url} → ${q.status}: ${await q.text()}`);
    return q.json();
  }

  async function distinctScoredSeasons() {
    const rows = await getJson(`${base}/season_scores?select=season_id`);
    return [...new Set((rows || []).map((r) => r.season_id))];
  }
  async function settledSeasonIds() {
    const rows = await getJson(`${base}/season_results?select=season_id`);
    return (rows || []).map((r) => r.season_id);
  }

  // Claim a season's result row. Returns true iff THIS caller created it (201) — i.e. we
  // now own paying it out. A 409 means another caller already settled it.
  async function claimResult(seasonId, winner) {
    const body = {
      season_id: seasonId,
      winner_id: winner ? winner.user_id : null,
      winner_points: winner ? winner.points : 0,
      reward_coins: winner ? SEASON_CHAMPION_COINS : 0,
    };
    const ins = await fetch(`${base}/season_results`, { method: 'POST', headers: min, body: JSON.stringify(body) });
    if (ins.status === 201 || ins.status === 204) return true;
    if (ins.status === 409) return false;
    throw new Error(`season_results insert ${ins.status}: ${await ins.text()}`);
  }

  async function grantChampionBadge(userId) {
    await fetch(`${base}/user_achievements`, {
      method: 'POST',
      headers: { ...min, Prefer: 'return=minimal,resolution=ignore-duplicates' },
      body: JSON.stringify([{ user_id: userId, achievement: 'season_champion' }]),
    }).catch(() => {});
  }

  // Settle one ended season: pick the winner, claim the result, then (if we claimed it and
  // there is a winner) pay coins + grant the badge.
  async function settleOne(seasonId) {
    const rows = await getJson(`${base}/season_scores?season_id=eq.${seasonId}&select=user_id,points,updated_at`);
    const winner = pickWinner(rows);
    const claimed = await claimResult(seasonId, winner);
    if (claimed && winner) {
      await wallet.award(winner.user_id, SEASON_CHAMPION_COINS).catch(() => {});
      await grantChampionBadge(winner.user_id);
      return { seasonId, winnerId: winner.user_id, points: winner.points, coins: SEASON_CHAMPION_COINS };
    }
    return { seasonId, winnerId: winner ? winner.user_id : null, points: winner ? winner.points : 0, coins: 0, skipped: !claimed };
  }

  // Settle every ended-but-unsettled season. Serialized so overlapping boot/interval/endpoint
  // calls don't double-scan; best-effort (a failure is logged by the caller, retried next tick).
  let inFlight = null;
  function settle() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const [scored, settled] = await Promise.all([distinctScoredSeasons(), settledSeasonIds()]);
      const todo = settleableSeasons(scored, settled);
      const results = [];
      for (const id of todo) results.push(await settleOne(id));
      return results;
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  // Past champions for the dashboard "Hall of Fame" (sanitized to username + points).
  async function getRecentResults({ limit = 8 } = {}) {
    const rows = await getJson(
      `${base}/season_results?winner_id=not.is.null&order=settled_at.desc&limit=${limit}&select=season_id,winner_id,winner_points,reward_coins,settled_at`,
    ).catch(() => []);
    const ids = [...new Set((rows || []).map((r) => r.winner_id))].filter(Boolean);
    let names = {};
    if (ids.length) {
      const urows = await getJson(`${base}/users?id=in.(${ids.join(',')})&select=id,username`).catch(() => []);
      for (const u of urows || []) names[u.id] = u.username || 'anon';
    }
    return (rows || []).map((r) => ({
      seasonId: r.season_id, username: names[r.winner_id] || 'anon',
      points: r.winner_points, coins: r.reward_coins, at: r.settled_at,
    }));
  }

  return { settle, getRecentResults };
};
