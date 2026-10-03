'use strict';
// Studio surface: host routing + cookie-domain SSO units.
// Integration coverage (both hosts over HTTP) lives in scripts/studio-verify.js.
const test = require('node:test');
const assert = require('node:assert/strict');

// Fresh-require a module with one env var applied (env is read at load time).
function freshSession(envKey, envValue) {
  const prev = process.env[envKey];
  if (envValue === undefined) delete process.env[envKey]; else process.env[envKey] = envValue;
  const p = require.resolve('./session.js');
  delete require.cache[p];
  const m = require(p);
  if (prev === undefined) delete process.env[envKey]; else process.env[envKey] = prev;
  delete require.cache[p]; // restore pristine for any later require
  return m;
}

test('session cookie is host-only by default (no COOKIE_DOMAIN)', () => {
  const s = freshSession('COOKIE_DOMAIN', undefined);
  const cookie = s.buildSessionCookie({ headers: {} }, { access_token: 'a', refresh_token: 'b' }, false);
  assert.ok(cookie.startsWith('zaplabs_session='));
  assert.ok(!cookie.includes('Domain='));
});

test('session cookie carries Domain when COOKIE_DOMAIN is set', () => {
  const s = freshSession('COOKIE_DOMAIN', '.zaplabs.me');
  const cookie = s.buildSessionCookie({ headers: {} }, { access_token: 'a', refresh_token: 'b' }, true);
  assert.ok(cookie.includes('; Domain=.zaplabs.me'), cookie);
  const cleared = s.clearSessionCookie();
  assert.ok(cleared.includes('; Max-Age=0; Domain=.zaplabs.me'), cleared);
});

test('non-dotted COOKIE_DOMAIN (localhost) disables Domain', () => {
  const s = freshSession('COOKIE_DOMAIN', 'localhost');
  const cookie = s.buildSessionCookie({ headers: {} }, { access_token: 'a', refresh_token: 'b' }, false);
  assert.ok(!cookie.includes('Domain='));
});

test('sessionCookieHeaders emits domain cookie + host-only clear when configured', () => {
  const s = freshSession('COOKIE_DOMAIN', '.zaplabs.me');
  const headers = s.sessionCookieHeaders({ headers: {} }, { access_token: 'a', refresh_token: 'b' }, false);
  assert.equal(headers.length, 2);
  assert.ok(headers[0].includes('zaplabs_session=') && headers[0].includes('Domain=.zaplabs.me'));
  assert.ok(headers[1].includes('zaplabs_session=;') && headers[1].includes('Max-Age=0') && !headers[1].includes('Domain='));
  const cleared = s.clearSessionCookieHeaders();
  assert.equal(cleared.length, 2);
  assert.ok(cleared[0].includes('Max-Age=0') && cleared[0].includes('Domain=.zaplabs.me'));
  assert.ok(cleared[1].includes('Max-Age=0') && !cleared[1].includes('Domain='));
});

test('sessionCookieHeaders stays single-header when no domain configured', () => {
  const s = freshSession('COOKIE_DOMAIN', undefined);
  const headers = s.sessionCookieHeaders({ headers: {} }, { access_token: 'a', refresh_token: 'b' }, false);
  assert.equal(headers.length, 1);
  assert.equal(s.clearSessionCookieHeaders().length, 1);
});

const createStudioMiddleware = require('./studio');
const STUDIO_HOST = require('./studio').STUDIO_HOST;

test('studio middleware exports the default host', () => {
  assert.equal(STUDIO_HOST, 'studio.zaplabs.me');
});

test('studio middleware ignores non-studio hosts', () => {
  const mw = createStudioMiddleware();
  let nexted = false;
  mw({ hostname: 'zaplabs.me', path: '/', method: 'GET' }, {}, () => { nexted = true; });
  assert.equal(nexted, true);
});

test('studio middleware passes /api through on the studio host', () => {
  const mw = createStudioMiddleware();
  let nexted = false;
  mw({ hostname: STUDIO_HOST, path: '/api/healthz', method: 'GET' }, {}, () => { nexted = true; });
  assert.equal(nexted, true);
});

// ── Auth gate ────────────────────────────────────────────────────────────────

function fakeRes() {
  const r = { statusCode: 200, headersSent: false, location: null, body: undefined, sent404: false };
  r.redirect = (code, loc) => { r.statusCode = code; r.location = loc; return r; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.sendFile = (...args) => { r.sent404 = true; return r; };
  r.end = () => r;
  r.type = () => r;
  r.send = () => r;
  return r;
}

// serve-static parses req.url — bare fakes need url + path + method + headers.
function fakeReq(pathname, headers = {}, method = 'GET', hostname = STUDIO_HOST) {
  return { hostname, path: pathname, url: pathname, method, headers };
}

test('gate: unauthenticated GET on studio host redirects to the range', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null });
  const res = fakeRes();
  let nexted = false;
  await mw(fakeReq('/'), res, () => { nexted = true; });
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 302);
  assert.equal(res.location, 'https://zaplabs.me/');
});

test('gate: unauthenticated POST answers 401 JSON (no redirect loop)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null });
  const res = fakeRes();
  await mw(fakeReq('/app', {}, 'POST'), res, () => {});
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /Sign in via zaplabs\.me/);
});

test('gate: invalid session token also redirects', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null });
  const res = fakeRes();
  await mw(fakeReq('/', { authorization: 'Bearer bogus' }), res, () => {});
  assert.equal(res.statusCode, 302);
});

test('gate: valid session passes through to statics (one Supabase hit, then cached)', async () => {
  // serve-static's miss callback fires asynchronously (after fs.stat) — wait
  // one macrotask before asserting on the isolation-404 side effects.
  const settle = () => new Promise((r) => setTimeout(r, 10));
  let calls = 0;
  const mw = createStudioMiddleware({ resolveUserId: async () => { calls += 1; return 'user-1'; } });
  const headers = { authorization: 'Bearer good-token' };
  // path not present in studio/site → after the gate it falls to the isolation 404
  const res1 = fakeRes(); let next1 = false;
  await mw(fakeReq('/missing-xyz', headers), res1, () => { next1 = true; });
  await settle();
  assert.equal(next1, false);
  assert.equal(res1.statusCode, 404);
  assert.equal(res1.sent404, true);
  // second request within TTL → no additional resolveUserId call
  const res2 = fakeRes();
  await mw(fakeReq('/missing-xyz', headers), res2, () => {});
  await settle();
  assert.equal(calls, 1);
  assert.equal(res2.sent404, true);
});

test('gate: STUDIO_REQUIRE_AUTH=0 opens the surface', async () => {
  const prev = process.env.STUDIO_REQUIRE_AUTH;
  process.env.STUDIO_REQUIRE_AUTH = '0';
  const p = require.resolve('./studio.js');
  delete require.cache[p];
  const factory = require('./studio.js');
  delete require.cache[p];
  if (prev === undefined) delete process.env.STUDIO_REQUIRE_AUTH; else process.env.STUDIO_REQUIRE_AUTH = prev;
  const mw = factory({ resolveUserId: async () => null });
  const res = fakeRes();
  await mw(fakeReq('/missing-xyz'), res, () => {});
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(res.statusCode, 404);
  assert.equal(res.sent404, true);
});
