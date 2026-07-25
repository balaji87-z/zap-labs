const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pickBest, noteLaunchFailure, getLaunchFailure, clearLaunchFailure } = require('./manager');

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

// The launch-failure registry lets GET /current report WHY a background (202) launch
// failed instead of the client just timing out. Keyed per (user, lab).
test('records and returns a launch failure for the right (user, lab)', () => {
  noteLaunchFailure('u1', 7, Object.assign(new Error('Image not built'), { code: 'IMAGE_MISSING' }));
  const f = getLaunchFailure('u1', 7);
  assert.equal(f.error, 'Image not built');
  assert.equal(f.code, 'IMAGE_MISSING');
  // Scoped: a different user or lab sees nothing.
  assert.equal(getLaunchFailure('u2', 7), null);
  assert.equal(getLaunchFailure('u1', 8), null);
  clearLaunchFailure('u1', 7);
});

test('clearLaunchFailure removes a recorded failure', () => {
  noteLaunchFailure('u3', 2, new Error('boom'));
  assert.ok(getLaunchFailure('u3', 2));
  clearLaunchFailure('u3', 2);
  assert.equal(getLaunchFailure('u3', 2), null);
});

test('falls back to a generic message when the error has none', () => {
  noteLaunchFailure('u4', 5, undefined);
  assert.equal(getLaunchFailure('u4', 5).error, 'Launch failed');
  clearLaunchFailure('u4', 5);
});
