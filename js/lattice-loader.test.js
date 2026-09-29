import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orbitDelays, orbitCycleMs, formatElapsed } from './lattice-loader.js';

test('orbit wave covers 8 cells with a center hole', () => {
  const cells = orbitDelays();
  assert.equal(cells.length, 9);
  assert.deepEqual(cells.filter((c) => c == null).length, 1);
  assert.equal(Math.max(...cells.filter((c) => c != null)), 7);
});

test('orbit cycle math matches the React original (8 * 90 * 1.2)', () => {
  assert.equal(orbitCycleMs(90), 864);
  assert.equal(orbitCycleMs(100), 960);
});

test('elapsed formats seconds then minutes', () => {
  assert.equal(formatElapsed(0), '0.0s');
  assert.equal(formatElapsed(45), '4.5s');
  assert.equal(formatElapsed(599), '59.9s');
  assert.equal(formatElapsed(600), '1m 0.0s');
  assert.equal(formatElapsed(1250), '2m 5.0s');
});
