// Unit tests for the per-level scoring. Run: node --test server/scoring.test.js
const test = require('node:test');
const assert = require('node:assert');
const { levelPoints, applySolve } = require('./scoring');

test('level points always sum to the lab total', () => {
  for (const total of [10, 15, 20, 25, 40]) {
    assert.equal(levelPoints('low', total), 3);
    assert.equal(levelPoints('medium', total), 3);
    assert.equal(levelPoints('high', total), total - 6);
    assert.equal(
      levelPoints('low', total) + levelPoints('medium', total) + levelPoints('high', total),
      total,
    );
  }
});

test('high clamps to 0 for a tiny lab', () => {
  assert.equal(levelPoints('high', 5), 0);
});

test('first solve (low) → +3, in progress, 2 levels left', () => {
  const r = applySolve(null, 'low', 10);
  assert.deepEqual(r.levels, ['low']);
  assert.equal(r.score, 3);
  assert.equal(r.awarded, 3);
  assert.equal(r.already, false);
  assert.equal(r.labCompleted, false);
  assert.deepEqual(r.remaining, ['medium', 'high']);
});

test('low → medium → high accumulates and completes the lab', () => {
  let r = applySolve(null, 'low', 10);
  r = applySolve({ levels: r.levels, score: r.score, status: r.status }, 'medium', 10);
  assert.equal(r.score, 6);
  assert.equal(r.awarded, 3);
  assert.equal(r.labCompleted, false);
  r = applySolve({ levels: r.levels, score: r.score, status: r.status }, 'high', 10);
  assert.equal(r.score, 10);
  assert.equal(r.awarded, 4);
  assert.equal(r.labCompleted, true);
  assert.deepEqual(r.remaining, []);
});

test('re-solving an already-solved level awards nothing', () => {
  const row = { levels: ['low', 'medium', 'high'], score: 10, status: 'completed' };
  const r = applySolve(row, 'low', 10);
  assert.equal(r.awarded, 0);
  assert.equal(r.already, true);
  assert.equal(r.labCompleted, true);
});

test('legacy completed row with no levels counts as all three solved', () => {
  const row = { levels: [], score: 10, status: 'completed' };
  const r = applySolve(row, 'low', 10);
  assert.equal(r.labCompleted, true);
  assert.equal(r.awarded, 0);
  assert.deepEqual(r.levels, ['low', 'medium', 'high']);
});

test('static lab (no instance level) is a full completion', () => {
  const r = applySolve(null, null, 20);
  assert.equal(r.labCompleted, true);
  assert.equal(r.score, 20);
  assert.equal(r.awarded, 20);
});

test('out-of-order: solving high first awards the remainder, lab not yet complete', () => {
  const r = applySolve(null, 'high', 10);
  assert.deepEqual(r.levels, ['high']);
  assert.equal(r.score, 4);
  assert.equal(r.awarded, 4);
  assert.equal(r.labCompleted, false);
  assert.deepEqual(r.remaining, ['low', 'medium']);
});
