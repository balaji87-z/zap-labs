// P8a state-matrix unit tests: load-kind mapping (incl. the 401/403 split),
// permission copy, object counting across every design collection, and the
// degraded-large-board threshold + notice text.
// Run: node --test studio/app/tests/states.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { loadKind, deniedCopy, objectCount, degradedInfo, DEGRADED_AT } from '../src/states.ts';

test('loadKind maps statuses: 404/400 missing, 401/403 denied, rest err', () => {
  assert.equal(loadKind(404), 'missing');
  assert.equal(loadKind(400), 'missing');
  assert.equal(loadKind(401), 'denied');
  assert.equal(loadKind(403), 'denied');
  assert.equal(loadKind(500), 'err');
  assert.equal(loadKind(429), 'err');
  assert.equal(loadKind(undefined), 'err');   // never reached the server
});

test('deniedCopy distinguishes a lapsed session from a missing share', () => {
  const s = deniedCopy(401);
  const a = deniedCopy(403);
  assert.match(s.title, /session ended/i);
  assert.match(s.body, /Sign in again/);
  assert.match(a.title, /don’t have access/);
  assert.match(a.body, /owner/);
  assert.notEqual(s.title, a.title);
});

test('objectCount sums every editable collection and tolerates empties', () => {
  const d: Design = {
    components: [{ id: 'a', type: 'resistor', name: 'R1', x: 0, y: 0 }],
    nets: [{ id: 'n', name: 'SIG', connections: [] }, { id: 'n2', name: 'VCC', connections: [] }],
    wires: [{ id: 'w', points: [0, 0, 10, 0] }],
    texts: [{ id: 't', text: 'hi', x: 0, y: 0 }],
    comments: [{ id: 'c', text: '?', x: 0, y: 0 }],
  };
  assert.equal(objectCount(d), 6);
  assert.equal(objectCount({}), 0);
  assert.equal(objectCount(undefined), 0);
});

test('degradedInfo switches on at the threshold and formats the notice', () => {
  const build = (wires: number): Design => ({ components: [], wires: Array.from({ length: wires }, (_, i) => ({ id: `w${i}`, points: [0, i, 1, i] })) });
  const below = degradedInfo(build(DEGRADED_AT - 1));
  assert.equal(below.on, false);
  const at = degradedInfo(build(DEGRADED_AT));
  assert.equal(at.on, true);
  assert.equal(at.count, DEGRADED_AT);
  const big = degradedInfo(build(1002));
  assert.equal(big.text, 'Large board · 1,002 objects — effects reduced');   // thousands separator
  assert.equal(degradedInfo(undefined).on, false);
});
