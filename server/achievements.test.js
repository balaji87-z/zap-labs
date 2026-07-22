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
