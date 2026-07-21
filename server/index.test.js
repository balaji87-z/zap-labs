// End-to-end control-plane test: boots the REAL Express app and drives it over HTTP, so the
// wiring that unit tests can't see is covered — /submit (auth → per-instance flag → scoring →
// coin award → response), the admin gate, /wallet, the catalog (no flag leak), /healthz, and the
// submit rate limit. Supabase is faked in-memory via a delegating global.fetch (calls to the fake
// backend are stubbed; calls to our own server pass through to the real fetch); the Docker manager
// is stubbed so no containers are needed.

// Must be set BEFORE requiring index.js (loadEnv won't override an already-set var); a non-
// placeholder service key makes the app treat itself as CONFIGURED.
process.env.SUPABASE_URL = 'http://sb.test';
process.env.SUPABASE_SERVICE_KEY = 'svc-test-key';
process.env.AUTO_TERMINATE_ON_SOLVE = 'false';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const LAB_FLAGS = require('./labs');

// ── Fake Supabase (auth + PostgREST) over in-memory state; delegates non-backend URLs. ──
function makeDelegatingFetch(realFetch) {
  const wallets = new Map();
  const roles = { 'user-1': 'student', 'admin-1': 'admin' };
  const tokenToUser = { 'good-token': 'user-1', 'admin-token': 'admin-1' };
  const resp = (status, obj) => ({
    ok: status >= 200 && status < 300, status,
    async json() { return obj; }, async text() { return JSON.stringify(obj); },
  });
  return async (url, opts = {}) => {
    url = String(url);
    if (!url.startsWith('http://sb.test')) return realFetch(url, opts);
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const auth = String(opts.headers?.Authorization || opts.headers?.authorization || '');

    if (u.pathname === '/auth/v1/user') {
      const uid = tokenToUser[auth.replace('Bearer ', '')];
      return uid ? resp(200, { id: uid }) : resp(401, {});
    }
    const table = u.pathname.split('/').pop();
    const uid = (u.searchParams.get('user_id') || '').replace('eq.', '');
    const idParam = (u.searchParams.get('id') || '').replace('eq.', '');
    if (table === 'users') return resp(200, [{ role: roles[idParam] || 'student' }]);
    if (table === 'user_progress') return method === 'GET' ? resp(200, []) : resp(204, null);
    if (table === 'user_wallet') {
      if (method === 'GET') return wallets.has(uid) ? resp(200, [{ coins: wallets.get(uid) }]) : resp(200, []);
      if (method === 'POST') { const b = JSON.parse(opts.body); wallets.set(b.user_id, b.coins); return resp(201, null); }
      if (method === 'PATCH') { const b = JSON.parse(opts.body); wallets.set(uid, b.coins); return resp(204, null); }
    }
    if (table === 'user_unlocks') return method === 'GET' ? resp(200, []) : resp(201, null);
    return resp(404, {});
  };
}

let server, base, realFetch, manager;
const http = (path, opts) => realFetch(`${base}${path}`, opts);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const jsonPost = (t, body) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...(t ? bearer(t) : {}) }, body: JSON.stringify(body) });

before(async () => {
  realFetch = global.fetch;
  global.fetch = makeDelegatingFetch(realFetch);
  manager = require('./lab-manager/manager');
  manager.instanceMeta = async () => null; // no live instance → static-flag fallback
  manager.terminate = async () => true;
  manager.listInstances = async () => [{ labId: 1, userId: 'user-1', level: 'low', status: 'running', expiresAt: Date.now() + 60000 }];
  const app = require('./index');
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server?.close(); global.fetch = realFetch; });

test('GET /healthz reports up + configured', async () => {
  const r = await http('/healthz');
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(b.configured, true);
});

test('GET /api/labs/catalog returns labs and never leaks a flag', async () => {
  const r = await http('/api/labs/catalog');
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.ok(Array.isArray(b.labs) && b.labs.length > 0);
  assert.ok(b.labs.every((l) => !('flag' in l)));
  assert.doesNotMatch(JSON.stringify(b), /FLAG\{/);
});

test('POST /submit without a token is 401', async () => {
  const r = await http('/api/labs/1/submit', jsonPost(null, { flag: 'x' }));
  assert.equal(r.status, 401);
});

test('POST /submit with an invalid token is 401', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('bad-token', { flag: 'x' }));
  assert.equal(r.status, 401);
});

test('POST /submit with a wrong flag returns ok:false', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('good-token', { flag: 'FLAG{nope}' }));
  const b = await r.json();
  assert.equal(b.ok, false);
  assert.match(b.error, /incorrect/i);
});

test('POST /submit with the correct flag scores points and awards coins', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('good-token', { flag: LAB_FLAGS[1].flag }));
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.ok(b.awarded > 0, 'awards points');
  assert.equal(typeof b.coins, 'number');
  assert.equal(b.title, LAB_FLAGS[1].title);
});

test('GET /api/admin/overview: 401 unauth, 403 non-admin, 200 admin', async () => {
  assert.equal((await http('/api/admin/overview')).status, 401);
  assert.equal((await http('/api/admin/overview', { headers: bearer('good-token') })).status, 403);
  const ok = await http('/api/admin/overview', { headers: bearer('admin-token') });
  assert.equal(ok.status, 200);
  const b = await ok.json();
  assert.equal(b.instances.total, 1);
  assert.equal(typeof b.stats.totalUsers, 'number');
});

test('GET /api/wallet returns the balance for an authed user', async () => {
  const r = await http('/api/wallet', { headers: bearer('good-token') });
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(typeof b.coins, 'number');
});

test('POST /submit is rate-limited (429 after the window cap)', async () => {
  const key = 'rl-probe'; // its own bucket → independent of the other tests
  let sawLimit = false;
  for (let i = 0; i < 32; i++) {
    const r = await http('/api/labs/1/submit', jsonPost(key, { flag: 'x' }));
    if (r.status === 429) { sawLimit = true; break; }
  }
  assert.equal(sawLimit, true);
});
