const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pickBest } = require('./manager');

// pickBest chooses which container to act on when a (user, lab) has duplicates — it must
// prefer a RUNNING one, then the most recently created. This guards /submit against
// validating a stale exited container's old flag/level when a live instance also exists.
const c = (id, state, created) => ({ Id: id, State: state, Created: created });

test('prefers a running container over an exited one, even if older', () => {
  const best = pickBest([c('exited', 'exited', 300), c('run', 'running', 100)]);
  assert.equal(best.Id, 'run');
});

test('among running containers, picks the most recently created', () => {
  const best = pickBest([c('old', 'running', 100), c('new', 'running', 200)]);
  assert.equal(best.Id, 'new');
});

test('with no running container, picks the most recently created exited one', () => {
  const best = pickBest([c('a', 'exited', 100), c('b', 'exited', 300), c('d', 'exited', 200)]);
  assert.equal(best.Id, 'b');
});

test('does not mutate the input array', () => {
  const input = [c('a', 'exited', 100), c('b', 'running', 200)];
  const snapshot = input.map((x) => x.Id);
  pickBest(input);
  assert.deepEqual(input.map((x) => x.Id), snapshot);
});
