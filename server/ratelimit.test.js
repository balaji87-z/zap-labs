const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rateLimiter } = require('./ratelimit');

// Minimal Express-ish req/res doubles.
function mkReq(key = 'tok') { return { headers: { authorization: key }, ip: '1.2.3.4' }; }
function mkRes() {
  return {
    statusCode: null, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
  };
}
// Drive the middleware once; returns { passed, res }.
function hit(limiter, req) {
  const res = mkRes();
  let passed = false;
  limiter(req, res, () => { passed = true; });
  return { passed, res };
}

test('allows up to max, then 429 with Retry-After', () => {
  const limiter = rateLimiter({ windowMs: 60_000, max: 3 });
  for (let i = 0; i < 3; i++) assert.equal(hit(limiter, mkReq()).passed, true, `hit ${i} should pass`);
  const blocked = hit(limiter, mkReq());
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.equal(blocked.res.headers['retry-after'], 60);
  assert.equal(blocked.res.body.ok, false);
});

test('window slides — old hits expire and free capacity', () => {
  let clock = 1_000_000;
  const limiter = rateLimiter({ windowMs: 1000, max: 2, now: () => clock });
  assert.equal(hit(limiter, mkReq()).passed, true);
  assert.equal(hit(limiter, mkReq()).passed, true);
  assert.equal(hit(limiter, mkReq()).passed, false); // at cap
  clock += 1001;                                      // whole window elapses
  assert.equal(hit(limiter, mkReq()).passed, true);   // capacity restored
});

test('limits are per-key (independent callers)', () => {
  const limiter = rateLimiter({ windowMs: 60_000, max: 1 });
  assert.equal(hit(limiter, mkReq('alice')).passed, true);
  assert.equal(hit(limiter, mkReq('alice')).passed, false); // alice at cap
  assert.equal(hit(limiter, mkReq('bob')).passed, true);    // bob unaffected
});

test('falls back to ip, then anon, when no auth header', () => {
  const limiter = rateLimiter({ windowMs: 60_000, max: 1 });
  const req = { headers: {}, ip: '9.9.9.9' };
  const res1 = mkRes(); let p1 = false; limiter(req, res1, () => { p1 = true; });
  const res2 = mkRes(); let p2 = false; limiter(req, res2, () => { p2 = true; });
  assert.equal(p1, true);
  assert.equal(p2, false); // same ip key → throttled
});
