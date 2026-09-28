const { test } = require('node:test');
const assert = require('node:assert/strict');

// Stub dockerode BEFORE the manager loads so launch() runs without a daemon.
// Captures createContainer opts to assert the containment HostConfig.
class FakeContainer {
  constructor(opts) { this.opts = opts; this.id = 'fake-ctr-1'; }
  async start() {}
  async inspect() { return { State: {}, NetworkSettings: { Networks: {} } }; }
  async remove() {}
}
class FakeDocker {
  constructor() {}
  async ping() { return 'OK'; }
  async listContainers() { return []; }
  async listNetworks() { return []; }
  async createNetwork() { return {}; }
  getImage() { return { inspect: async () => ({}) }; }
  async createContainer(opts) { FakeDocker.lastCreate = opts; return new FakeContainer(opts); }
  getNetwork() { return { connect: async () => {} }; }
}
require.cache[require.resolve('dockerode')] = { exports: FakeDocker };
const { pickBest, noteLaunchFailure, getLaunchFailure, clearLaunchFailure, genToken, launch } = require('./manager');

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

// Proxy tokens are bearer capabilities over unauthenticated link navigation —
// they must be unguessable (128-bit), unique per call, and URL-safe.
test('genToken mints 128-bit unique hex tokens', () => {
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const t = genToken();
    assert.match(t, /^[0-9a-f]{32}$/);
    assert.ok(!seen.has(t), 'token must not repeat');
    seen.add(t);
  }
});

// Containment HostConfig: an RCE lab must not escape its memory/tmpfs bounds.
// Runs the REAL launch path against the dockerode stub (no daemon needed).
test('launch caps memory+swap and bounds /tmp', async () => {
  await launch('contain-user', 3, 'low'); // lab 3: custom 256MB runtime, writable rootfs
  const hc = FakeDocker.lastCreate.HostConfig;
  assert.equal(hc.Memory, 256 * 1024 * 1024);
  assert.equal(hc.MemorySwap, hc.Memory, 'swap capped at memory — no swap escape');
  assert.equal(hc.Tmpfs['/tmp'], 'size=64m,mode=1777', '/tmp cannot fill host RAM');
  assert.deepEqual(hc.CapDrop, ['ALL']);
  assert.ok(hc.SecurityOpt.includes('no-new-privileges'));
});
