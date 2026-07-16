// Unit tests for the ZAP-coin config. Run: node --test server/coins.test.js
const test = require('node:test');
const assert = require('node:assert');
const { STARTING_COINS, WALKTHROUGH_COST, LEVEL_REWARD, coinsForLevels } = require('./coins');

test('economy constants', () => {
  assert.equal(STARTING_COINS, 200);
  assert.equal(WALKTHROUGH_COST, 50);
  assert.deepEqual(LEVEL_REWARD, { low: 10, medium: 20, high: 30 });
});

test('coinsForLevels sums per-level rewards', () => {
  assert.equal(coinsForLevels([]), 0);
  assert.equal(coinsForLevels(['low']), 10);
  assert.equal(coinsForLevels(['medium']), 20);
  assert.equal(coinsForLevels(['high']), 30);
  assert.equal(coinsForLevels(['low', 'medium', 'high']), 60); // a full lab
});

test('coinsForLevels ignores junk and non-arrays', () => {
  assert.equal(coinsForLevels(['low', 'bogus']), 10);
  assert.equal(coinsForLevels(null), 0);
  assert.equal(coinsForLevels(undefined), 0);
});
