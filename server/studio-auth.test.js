// Unit tests for the studio subdomain's own auth surface (P5a). Supabase is
// stubbed via global.fetch; requests drive straight into the router with
// fakes. Run: node --test server/studio-auth.test.js
const test = require('node:test');
const assert = require('node:assert');
const makeStudioAuth = require('./studio-auth');

function fakeRes() {
  const r = { statusCode: 200, headersSent: false, location: null, cookies: [], body: undefined };
  r.redirect = (code, loc) => { r.statusCode = code; r.location = loc; return r; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.append = (h, v) => { if (h === 'Set-Cookie') r.cookies.push(v); return r; };
  r.setHeader = () => r;
  r.end = () => r;
  return r;
}
function fakeReq(pathname, { body = {}, headers = {}, method = 'GET', query } = {}) {
  return {
    method, path: pathname, url: pathname,
    headers: { host: 'studio.zaplabs.me', ...headers }, body,
    query: query || {}, ip: '10.0.0.1', socket: { remoteAddress: '10.0.0.1' },
    hostname: 'studio.zaplabs.me',
  };
}

function withFetch(fn) {
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, init) => { calls.push({ url: String(url), init }); return fn(String(url), init || {}); };
  return { calls, restore: () => { global.fetch = prev; } };
}

const auth = makeStudioAuth({
  SUPABASE_URL: 'https://stub.supabase.co',
  SERVICE_KEY: 'service-key',
  CONFIGURED: true,
  TURNSTILE_SECRET: '',
});
const drive = (req, res) => new Promise((resolve) => {
  // Express never calls next() once a route handles the request — resolve on
  // the first terminal response call (json/redirect/end/send) OR next.
  let settled = false;
  const finish = () => { if (!settled) { settled = true; resolve('done'); } };
  const origJson = res.json.bind(res);
  res.json = (b) => { const r = origJson(b); finish(); return r; };
  const origRedirect = res.redirect.bind(res);
  res.redirect = (c, l) => { const r = origRedirect(c, l); finish(); return r; };
  const origEnd = res.end.bind(res);
  res.end = () => { const r = origEnd(); finish(); return r; };
  if (typeof res.send === 'function') {
    const origSend = res.send.bind(res);
    res.send = (b) => { const r = origSend(b); finish(); return r; };
  }
  auth.router.handle(req, res, finish);
});

const TOKENS = { access_token: 'at-1', refresh_token: 'rt-1' };

test('signin: server-side grant sets the host-only studio_session cookie', async () => {
  const f = withFetch((url) => {
    assert.ok(url.includes('/auth/v1/token?grant_type=password'), url);
    return { ok: true, json: async () => TOKENS };
  });
  const res = fakeRes();
  await drive(fakeReq('/signin', { method: 'POST', body: { email: 'a@b.co', password: 'pw' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true });
  const c = res.cookies.find((x) => x.startsWith('studio_session='));
  assert.ok(c, 'studio_session cookie set');
  assert.ok(c.includes('HttpOnly') && c.includes('SameSite=Lax'), c);
  assert.ok(!c.includes('Domain='), 'host-only — no parent Domain');
});

test('signin: bad credentials → 401 generic (no enumeration)', async () => {
  const f = withFetch(() => ({ ok: false, json: async () => ({}) }));
  const res = fakeRes();
  await drive(fakeReq('/signin', { method: 'POST', body: { email: 'a@b.co', password: 'wrong' } }), res);
  f.restore();
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /Invalid email or password/);
});

test('signup: email confirmation ON → needsConfirmation, no cookie', async () => {
  const f = withFetch((url) => {
    assert.ok(url.includes('/auth/v1/signup'), url);
    return { ok: true, json: async () => ({ user: { id: 'u1' }, session: null }) };
  });
  const res = fakeRes();
  await drive(fakeReq('/signup', { method: 'POST', body: { email: 'new@b.co', password: 'longenough1' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, needsConfirmation: true });
  assert.equal(res.cookies.length, 0, 'no session cookie before confirmation');
});

test('signup: existing email → 409 pointing at sign-in', async () => {
  const f = withFetch(() => ({ ok: false, status: 422, json: async () => ({ msg: 'User already registered' }) }));
  const res = fakeRes();
  await drive(fakeReq('/signup', { method: 'POST', body: { email: 'taken@b.co', password: 'longenough1' } }), res);
  f.restore();
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /already exists/);
});

test('magic: answers sent:true without echoing account existence', async () => {
  const f = withFetch((url, init) => {
    assert.ok(url.includes('/auth/v1/otp'), url);
    const body = JSON.parse(init.body);
    // gotrue only honors the TOP-LEVEL redirect_to — nested options.* is a
    // tolerated fallback (proven against the live project's generate_link).
    assert.ok(String(body.redirect_to).endsWith('/api/studio/auth/callback')
      && body.redirect_to.includes('studio.zaplabs.me'),
      body.redirect_to);
    assert.ok(String(body.options.email_redirect_to).endsWith('/api/studio/auth/callback'),
      body.options.email_redirect_to);
    return { ok: true, json: async () => ({}) };
  });
  const res = fakeRes();
  await drive(fakeReq('/magic', { method: 'POST', body: { email: 'who@b.co' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, sent: true });
});

test('magic: upstream rejection still answers success-shaped (enumeration-safe)', async () => {
  const f = withFetch(() => ({ ok: false, status: 400, json: async () => ({}) }));
  const res = fakeRes();
  await drive(fakeReq('/magic', { method: 'POST', body: { email: 'ghost@b.co' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, sent: true });
});

test('magic: 4th request inside the window → 429 (3 per 15min)', async () => {
  const f = withFetch(() => ({ ok: true, json: async () => ({}) }));
  for (let i = 0; i < 3; i++) await drive(fakeReq('/magic', { method: 'POST', body: { email: 'x@b.co' } }), fakeRes());
  const res = fakeRes();
  await drive(fakeReq('/magic', { method: 'POST', body: { email: 'x@b.co' } }), res);
  f.restore();
  assert.equal(res.statusCode, 429);
});

test('callback: token_hash verifies → cookie + 302 /app', async () => {
  const f = withFetch((url) => {
    assert.ok(url.includes('/auth/v1/verify'), url);
    return { ok: true, json: async () => TOKENS };
  });
  const res = fakeRes();
  await drive(fakeReq('/callback', { query: { token_hash: 'th-1', type: 'email' } }), res);
  f.restore();
  assert.equal(res.statusCode, 302);
  assert.equal(res.location, '/app');
  const c = res.cookies.find((x) => x.startsWith('studio_session='));
  assert.ok(c && c.includes('Max-Age=2592000'), 'remember-me cookie set');
});

test('callback: expired/bad link → 302 /login with an error param', async () => {
  const f = withFetch(() => ({ ok: false, json: async () => ({}) }));
  const res = fakeRes();
  await drive(fakeReq('/callback', { query: { token_hash: 'stale', type: 'email' } }), res);
  f.restore();
  assert.equal(res.statusCode, 302);
  assert.ok(String(res.location).startsWith('/login?error='), res.location);
});

test('session: valid tokens → validated against Supabase, host-only cookie set', async () => {
  const f = withFetch((url, init) => {
    assert.ok(url.includes('/auth/v1/user'), url);
    assert.equal(init.headers.Authorization, 'Bearer at-live');
    return { ok: true, json: async () => ({ id: 'u-9', email: 'me@b.co' }) };
  });
  const res = fakeRes();
  await drive(fakeReq('/session', { method: 'POST', body: { access_token: 'at-live', refresh_token: 'rt-live' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true });
  const c = res.cookies.find((x) => x.startsWith('studio_session='));
  assert.ok(c && !c.includes('Domain='), 'host-only cookie');
});

test('session: bogus tokens → 401, no cookie issued', async () => {
  const f = withFetch(() => ({ ok: false, json: async () => ({}), }));
  const res = fakeRes();
  await drive(fakeReq('/session', { method: 'POST', body: { access_token: 'bad', refresh_token: 'bad' } }), res);
  f.restore();
  assert.equal(res.statusCode, 401);
  assert.equal(res.cookies.length, 0);
});

test('callback: implicit-fragment landing serves the client-side shim', async () => {
  const res = fakeRes();
  res.type = () => res; // res.type('text/html...') chain
  res.send = (b) => { res.body = b; return res; };
  await drive(fakeReq('/callback', { query: {} }), res);
  // res.send isn't wired to the driver — the shim is a GET that responds inline;
  // assert the handler's redirect-free path by looking at what the body holds.
  // (the fake captures it through the shim's res.send — see drive())
  assert.ok(String(res.body || '').includes('/api/studio/auth/session'), 'shim POSTs the fragment tokens');
});

test('me: unauthenticated → authenticated:false (and cheap)', async () => {
  const f = withFetch(() => { throw new Error('should not be called'); });
  const res = fakeRes();
  await drive(fakeReq('/me'), res);
  f.restore();
  assert.deepEqual(res.body, { ok: true, authenticated: false });
});

test('me: valid session → identity, never tokens', async () => {
  const f = withFetch((url) => {
    assert.ok(url.includes('/auth/v1/user'), url);
    return { ok: true, json: async () => ({ id: 'u-9', email: 'me@b.co', user_metadata: { username: 'kav' } }) };
  });
  const res = fakeRes();
  await drive(fakeReq('/me', { headers: { authorization: 'Bearer at-1' } }), res);
  f.restore();
  assert.equal(res.body.authenticated, true);
  assert.equal(res.body.user.username, 'kav');
  assert.equal(res.body.user.access_token, undefined);
});

test('logout: clears the studio_session cookie', async () => {
  const f = withFetch(() => ({ ok: true, json: async () => ({}) }));
  const res = fakeRes();
  await drive(fakeReq('/logout', { method: 'POST', body: {} }), res);
  f.restore();
  assert.deepEqual(res.body, { ok: true });
  const c = res.cookies.find((x) => x.startsWith('studio_session='));
  assert.ok(c && c.includes('Max-Age=0'), c);
});

test('unconfigured → 503 on the grant routes, open on /me', async () => {
  const u = makeStudioAuth({ SUPABASE_URL: '', SERVICE_KEY: '', CONFIGURED: false });
  const go = (req, res) => new Promise((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve('done'); } };
    const origJson = res.json.bind(res);
    res.json = (b) => { const r = origJson(b); finish(); return r; };
    const origEnd = res.end.bind(res);
    res.end = () => { const r = origEnd(); finish(); return r; };
    u.router.handle(req, res, finish);
  });
  const res1 = fakeRes();
  await go(fakeReq('/signin', { method: 'POST', body: { email: 'a@b.co', password: 'pw' } }), res1);
  assert.equal(res1.statusCode, 503);
  const res2 = fakeRes();
  await go(fakeReq('/me'), res2);
  assert.deepEqual(res2.body, { ok: true, authenticated: false });
});

test('resolver: studio cookie resolves a user id (dev fallback when unconfigured)', async () => {
  const u = makeStudioAuth({ SUPABASE_URL: '', SERVICE_KEY: '', CONFIGURED: false });
  const req = fakeReq('/x', { headers: { cookie: 'studio_session=' + Buffer.from(JSON.stringify(TOKENS)).toString('base64url') } });
  const id = await u.resolveStudioUserId(req, { allowDev: true });
  assert.ok(/^[0-9a-f-]{36}$/.test(id), id);
  const anon = await u.resolveStudioUserId(fakeReq('/x'), { allowDev: true });
  assert.ok(/^[0-9a-f-]{36}$/.test(anon), 'deterministic dev id for cookieless requests');
});
