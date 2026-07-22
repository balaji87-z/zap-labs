const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reachableTarget, specForVariant, normalizeVariant } = require('./manager');

test('reachableTarget: rewrites localhost/127.0.0.1 to the host gateway', () => {
  assert.equal(reachableTarget('http://localhost:34012'), 'http://host.docker.internal:34012');
  assert.equal(reachableTarget('http://127.0.0.1:34012/api'), 'http://host.docker.internal:34012/api');
  assert.equal(reachableTarget('https://localhost:8443'), 'https://host.docker.internal:8443');
});

test('reachableTarget: leaves non-localhost and empty targets untouched', () => {
  assert.equal(reachableTarget('http://lab-3-abc.labs.localhost'), 'http://lab-3-abc.labs.localhost');
  assert.equal(reachableTarget('http://example.com/localhost'), 'http://example.com/localhost'); // path, not host
  assert.equal(reachableTarget(''), '');
  assert.equal(reachableTarget(undefined), '');
});

test('normalizeVariant: unknown/empty falls back to terminal', () => {
  assert.equal(normalizeVariant('desktop'), 'desktop');
  assert.equal(normalizeVariant('terminal'), 'terminal');
  assert.equal(normalizeVariant('bogus'), 'terminal');
  assert.equal(normalizeVariant(undefined), 'terminal');
});

test('specForVariant: desktop is heavier than terminal and has distinct images', () => {
  const t = specForVariant('terminal'), d = specForVariant('desktop');
  assert.notEqual(t.image, d.image);
  assert.ok(d.memoryMb > t.memoryMb, 'desktop gets more memory');
  assert.ok(d.shmMb >= t.shmMb, 'desktop gets a bigger /dev/shm');
  assert.equal(specForVariant('bogus').image, t.image); // unknown → terminal spec
});
