const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, newlyEarned, meta, ACHIEVEMENTS } = require('./achievements');

test('evaluate: empty context earns nothing', () => {
  assert.deepEqual(evaluate({}), []);
  assert.deepEqual(evaluate(undefined), []);
});

test('evaluate: thresholds unlock the expected tiers cumulatively', () => {
  const earned = evaluate({ solvedLevels: 25, completedLabs: 5, totalLabs: 20, firstBloods: 1, totalPoints: 100 });
  for (const k of ['initiate', 'first_lab', 'five_labs', 'first_blood', 'grinder', 'points_100']) {
    assert.ok(earned.includes(k), `expected ${k}`);
  }
  // Not yet: ten_labs (needs 10), clean_sweep (needs all 20), points_250, blood_hunter (needs 5).
  for (const k of ['ten_labs', 'clean_sweep', 'points_250', 'blood_hunter']) {
    assert.ok(!earned.includes(k), `should not have ${k} yet`);
  }
});

test('evaluate: clean_sweep needs every available lab and totalLabs > 0', () => {
  assert.ok(!evaluate({ completedLabs: 0, totalLabs: 0 }).includes('clean_sweep'));
  assert.ok(evaluate({ completedLabs: 14, totalLabs: 14 }).includes('clean_sweep'));
});

test('newlyEarned: returns only keys not already earned', () => {
  assert.deepEqual(newlyEarned(['initiate'], ['initiate', 'first_lab']), ['first_lab']);
  assert.deepEqual(newlyEarned(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(newlyEarned(undefined, ['x']), ['x']);
});

test('meta: known key returns name/desc, unknown returns null', () => {
  assert.equal(meta('first_blood').name, 'First Blood');
  assert.equal(meta('does_not_exist'), null);
  // Every achievement has the fields the client renders.
  for (const a of ACHIEVEMENTS) assert.ok(a.key && a.name && a.desc && a.icon && typeof a.test === 'function');
});

// addSeasonPoints: concurrent awards to the same user must both land (no lost
// update). Exercises the real read-modify-write against an in-memory
// PostgREST fake with synchronous application (deterministic interleaving:
// both reads complete before either write, pre-fix).
{
  const makeAchievements = require('./achievements-store');
  const { test: t2 } = require('node:test');
  const assert2 = require('node:assert/strict');
  let realFetch2;

  function installSeasonFake(points) {
    const mkResp = (status, text = '') => ({
      ok: status >= 200 && status < 300, status,
      async json() { return JSON.parse(text || 'null'); },
      async text() { return text; },
    });
    const jsonResp = (obj) => mkResp(200, JSON.stringify(obj));
    global.fetch = async (url, opts = {}) => {
      const u = new URL(url);
      const table = u.pathname.split('/').pop();
      const method = (opts.method || 'GET').toUpperCase();
      if (table === 'season_scores') {
        if (method === 'GET') return jsonResp([{ points }]);
        if (method === 'PATCH') { points = JSON.parse(opts.body).points; return mkResp(204); }
      }
      return mkResp(404, 'not found');
    };
    return { get: () => points };
  }

  t2.beforeEach(() => { realFetch2 = global.fetch; });
  t2.afterEach(() => { global.fetch = realFetch2; });

  t2('addSeasonPoints: concurrent solves never lose points', async () => {
    const state = installSeasonFake(100);
    const store = makeAchievements({ SUPABASE_URL: 'http://sb.test', SERVICE_KEY: 'svc' });
    const [a, b] = await Promise.all([store.addSeasonPoints('u1', 10), store.addSeasonPoints('u1', 20)]);
    assert2.deepEqual([a.points, b.points].sort((x, y) => x - y), [110, 130]);
    assert2.equal(state.get(), 130);
  });
}
