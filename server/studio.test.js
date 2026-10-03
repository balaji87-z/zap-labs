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
