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
  r.sendFile = (...args) => { r.sent404 = true; r.sentFile = args; return r; };
  r.end = () => r;
  r.type = () => r;
  r.send = () => r;
  return r;
}

// serve-static parses req.url — bare fakes need url + path + method + headers.
function fakeReq(pathname, headers = {}, method = 'GET', hostname = STUDIO_HOST) {
  return { hostname, path: pathname, url: pathname, method, headers };
}

test('gate: the marketing surface is public (no redirect for non-app paths)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  let nexted = false;
  await mw(fakeReq('/missing-xyz'), res, () => { nexted = true; });
  // siteStatic stats the file asynchronously — poll to the terminal state
  // instead of a fixed tick (the 10ms sleep raced fs under parallel
  // full-suite load; see the poll below line 191 for the same lesson).
  for (let i = 0; i < 200 && res.statusCode !== 404 && !nexted; i++) await new Promise((r) => setTimeout(r, 10));
  // Public marketing: unknown paths still die with the branded isolation 404,
  // but WITHOUT a gate redirect — the page surface itself is open now.
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 404);
  assert.equal(res.sent404, true);
});

test('gate: unauthenticated /app redirects to the studio OWN /login with next', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  let nexted = false;
  await mw(fakeReq('/app'), res, () => { nexted = true; });
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 302);
  assert.equal(res.location, `/login?next=${encodeURIComponent('/app')}`);
});

test('gate: deep links keep their path in next (validated)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  await mw(fakeReq('/app/p/abc-123'), res, () => {});
  assert.equal(res.location, `/login?next=${encodeURIComponent('/app/p/abc-123')}`);
});

test('gate: unsafe next values are neutralized (open-redirect defense)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  // A protocol-relative path can't appear via req.path, but the guard must
  // still hold: anything odd degrades to /app.
  await mw(fakeReq('/app/p/..%2F..%2Fevil'), res, () => {});
  assert.equal(res.statusCode, 302);
  assert.ok(String(res.location).startsWith('/login?next='), res.location);
});

test('gate: unauthenticated POST answers 401 JSON (no redirect loop)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  await mw(fakeReq('/app', {}, 'POST'), res, () => {});
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /Sign in to use ZapLabs Studio/);
});

test('gate: invalid session token also redirects to /login', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  await mw(fakeReq('/app', { authorization: 'Bearer bogus' }), res, () => {});
  assert.equal(res.statusCode, 302);
  assert.ok(String(res.location).startsWith('/login?next='), res.location);
});

test('gate: /app/assets stay public (hashed bundle, no secrets)', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => null, configured: true });
  const res = fakeRes();
  let nexted = false;
  await mw(fakeReq('/app/assets/index-abc123.js'), res, () => { nexted = true; });
  // appStatic stats asynchronously too — poll, never a fixed sleep.
  for (let i = 0; i < 200 && res.statusCode !== 404 && !nexted; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(nexted, false);
  // appStatic miss on a fake path → plain 404, never a login redirect
  assert.equal(res.statusCode, 404);
});

test('gate: a valid studio session passes through to the app shell', async () => {
  let calls = 0;
  const mw = createStudioMiddleware({ resolveUserId: async () => { calls += 1; return 'user-1'; }, configured: true });
  const headers = { authorization: 'Bearer good-token' };
  const res = fakeRes();
  let nexted = false;
  await mw(fakeReq('/app', headers), res, () => { nexted = true; });
  assert.equal(nexted, false);
  assert.equal(res.sent404, true);   // sendAppIndex → sendFile fired on the fake
  assert.equal(calls, 1);
});

test('the app shell is sent relative to the dist root, so a dot-directory above the checkout is not refused', async () => {
  const mw = createStudioMiddleware({ resolveUserId: async () => 'user-1', configured: true });
  const res = fakeRes();
  await mw(fakeReq('/app', { authorization: 'Bearer good-token' }), res, () => {});
  const [file, options] = res.sentFile;
  assert.equal(file, 'index.html');
  assert.ok(options && /studio[\\/]app[\\/]dist$/.test(options.root), JSON.stringify(options));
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
  // sendFile completes asynchronously — poll instead of a fixed sleep so the
  // assertion can't race the fs callback under full-suite load.
  for (let i = 0; i < 100 && !res.sent404; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(res.statusCode, 404);
  assert.equal(res.sent404, true);
});
