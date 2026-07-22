const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reachableTarget } = require('./manager');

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
