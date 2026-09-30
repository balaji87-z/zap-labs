const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseCookies,
  readSessionCookie,
  bearerOrSessionToken,
  encodeSessionValue,
  setRequestSessionValue,
  buildSessionCookie,
  clearSessionCookie,
  jwtExp,
} = require('./session');

const sess = { access_token: 'a1', refresh_token: 'r1', remember: 0 };
const reqWith = (cookie, extra = {}) => ({ headers: { cookie, ...extra } });

test('parseCookies splits pairs, first wins, tolerates junk', () => {
  const out = parseCookies(reqWith('a=1; b=hello%20world; a=2; junk; =x'));
  assert.deepEqual(out, { a: '1', b: 'hello world' });
  assert.deepEqual(parseCookies({ headers: {} }), {});
});

test('readSessionCookie round-trips encode, rejects malformed', () => {
  const good = reqWith(`zaplabs_session=${encodeSessionValue(sess)}`);
  assert.deepEqual(readSessionCookie(good), sess);
  assert.equal(readSessionCookie(reqWith('')), null);
  assert.equal(readSessionCookie(reqWith('zaplabs_session=!!!not-base64!!!')), null);
  assert.equal(readSessionCookie(reqWith('zaplabs_session=bm90LWpzb24=')), null); // valid b64, not JSON
  assert.equal(readSessionCookie(reqWith(`zaplabs_session=${encodeSessionValue({ access_token: '', refresh_token: 'r' })}`)), null);
  assert.equal(readSessionCookie(reqWith(`zaplabs_session=${'x'.repeat(9000)}`)), null);
});

test('bearerOrSessionToken prefers non-empty Bearer, falls back to cookie', () => {
  const cookie = `zaplabs_session=${encodeSessionValue(sess)}`;
  assert.equal(bearerOrSessionToken(reqWith(cookie, { authorization: 'Bearer adm' })), 'adm');
  assert.equal(bearerOrSessionToken(reqWith(cookie, { authorization: 'Bearer ' })), 'a1');
  assert.equal(bearerOrSessionToken(reqWith(cookie)), 'a1');
  assert.equal(bearerOrSessionToken(reqWith('')), '');
});

test('setRequestSessionValue swaps only our segment', () => {
  const req = reqWith(`other=1; zaplabs_session=OLD; third=2`);
  setRequestSessionValue(req, 'NEW');
  assert.equal(req.headers.cookie, 'other=1; zaplabs_session=NEW; third=2');
  assert.deepEqual(readSessionCookie(req), null); // 'NEW' is not a session
  setRequestSessionValue(req, encodeSessionValue(sess));
  assert.deepEqual(readSessionCookie(req), sess);
});

test('buildSessionCookie is hardened; clear expires immediately', () => {
  const http = buildSessionCookie({ headers: {} }, sess, false);
  assert.match(http, /HttpOnly/);
  assert.match(http, /SameSite=Lax/);
  assert.match(http, /Path=\//);
  assert.doesNotMatch(http, /Max-Age/);
  assert.doesNotMatch(http, /Secure/);
  const remembered = buildSessionCookie({ headers: {} }, sess, true);
  assert.match(remembered, /Max-Age=2592000/);
  const https = buildSessionCookie({ headers: { 'x-forwarded-proto': 'https' } }, sess, true);
  assert.match(https, /Secure/);
  assert.match(clearSessionCookie(), /Max-Age=0/);
});

test('jwtExp decodes exp, null on garbage', () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  assert.equal(jwtExp(`h.${enc({ exp: 123 })}.s`), 123);
  assert.equal(jwtExp('not.a.jwt'), null);
  assert.equal(jwtExp(''), null);
});
