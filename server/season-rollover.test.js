// Integration test for the weekly-season rollover against a fake PostgREST (global.fetch),
// same style as wallet.test.js. Verifies: an ended season pays its #1 exactly once (claim-
// first idempotency), the current week is NOT settled, and an empty season pays nobody.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const makeSeasonRollover = require('./season-rollover');
const { seasonId } = require('./seasons');
const { SEASON_CHAMPION_COINS } = require('./coins');

const URL = 'http://sb.test';
let scores, results, achievements, awards, realFetch;

function resp(status, obj) {
  return { ok: status >= 200 && status < 300, status, async json() { return obj; }, async text() { return JSON.stringify(obj); } };
}

before(() => {
  realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    url = String(url);
    const u = new global.URL(url);
    const table = u.pathname.split('/').pop();
    const method = (opts.method || 'GET').toUpperCase();

    if (table === 'season_scores') {
      const sid = (u.searchParams.get('season_id') || '').replace('eq.', '');
      const rows = sid ? scores.filter((r) => r.season_id === sid) : scores;
      return resp(200, rows.map((r) => ({ ...r })));
    }
    if (table === 'season_results') {
      if (method === 'GET') return resp(200, [...results.values()].map((r) => ({ ...r })));
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        if (results.has(b.season_id)) return resp(409, {}); // PK conflict → already settled
        results.set(b.season_id, { ...b, settled_at: new Date().toISOString() });
        return resp(201, null);
      }
    }
    if (table === 'user_achievements' && method === 'POST') {
      for (const r of JSON.parse(opts.body)) achievements.add(`${r.user_id}:${r.achievement}`);
      return resp(201, null);
    }
    if (table === 'users') return resp(200, []);
    return resp(404, {});
  };
});
after(() => { global.fetch = realFetch; });

beforeEach(() => {
  scores = []; results = new Map(); achievements = new Set(); awards = [];
});

const fakeWallet = { award: async (userId, delta) => { awards.push([userId, delta]); return delta; } };
const roll = () => makeSeasonRollover({ SUPABASE_URL: URL, SERVICE_KEY: 'k', wallet: fakeWallet });

test('settles an ended season: pays the #1 coins + grants the champion badge', async () => {
  scores = [
    { season_id: '2020-W01', user_id: 'alice', points: 40, updated_at: '2020-01-06T10:00:00Z' },
    { season_id: '2020-W01', user_id: 'bob',   points: 90, updated_at: '2020-01-06T11:00:00Z' },
  ];
  const out = await roll().settle();
  assert.equal(out.length, 1);
  assert.equal(out[0].winnerId, 'bob');
  assert.deepEqual(awards, [['bob', SEASON_CHAMPION_COINS]]);
  assert.ok(achievements.has('bob:season_champion'));
  assert.ok(results.has('2020-W01'));
});

test('is idempotent: a second settle pays nothing more', async () => {
  scores = [{ season_id: '2020-W02', user_id: 'bob', points: 50, updated_at: '2020-01-13T10:00:00Z' }];
  const r = roll();
  await r.settle();
  awards.length = 0; // ignore the first (legitimate) payout
  const out = await r.settle();
  assert.equal(out.length, 0, 'nothing left to settle');
  assert.deepEqual(awards, [], 'no double pay');
});

test('does not settle the current (not-yet-ended) week', async () => {
  const now = seasonId(new Date());
  scores = [{ season_id: now, user_id: 'bob', points: 30, updated_at: new Date().toISOString() }];
  const out = await roll().settle();
  assert.equal(out.length, 0);
  assert.equal(awards.length, 0);
  assert.ok(!results.has(now));
});

test('an empty (nobody scored) ended season settles but pays nobody', async () => {
  scores = [{ season_id: '2020-W03', user_id: 'bob', points: 0, updated_at: '2020-01-20T10:00:00Z' }];
  const out = await roll().settle();
  assert.equal(out.length, 1);
  assert.equal(out[0].winnerId, null);
  assert.equal(out[0].coins, 0);
  assert.deepEqual(awards, []);
  assert.ok(results.has('2020-W03'), 'marked settled so it is not re-scanned forever');
});
