'use strict';
// Studio contact endpoint (P2 §7.7): validation, honeypot, dual delivery
// (Supabase store + Resend email), degradation, rate limit. The router runs
// over HTTP on an ephemeral port with fetch stubbed — no Supabase/Resend
// call leaves the process.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const createContactRouter = require('./studio-contact');

// Boot the router behind a real express app; record every outbound call.
async function makeApp(deps = {}) {
  const calls = [];
  const fetchImpl = deps.fetchImpl || (async (url, opts = {}) => {
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).includes('api.resend.com')) return { ok: true, text: async () => '{"id":"mail"}' };
    if (String(url).includes('/rest/v1/')) return { ok: true, text: async () => '' };
    throw new Error(`unexpected fetch: ${url}`);
  });
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/studio/contact', createContactRouter({
    SUPABASE_URL: 'http://sb.test',
    SERVICE_KEY: 'svc-test-key',
    RESEND_API_KEY: 're_test_key',
    EMAIL_FROM: 'ZapLabs <onboarding@resend.dev>',
    CONTACT_TO: 'inbox@zaplabs.me',
    fetchImpl,
    ...deps.routerDeps,
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, calls, port: () => server.address().port };
}

async function post(ctx, payload) {
  const r = await fetch(`http://127.0.0.1:${ctx.port()}/api/studio/contact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const VALID = { name: 'Kavi', email: 'kavi@example.com', topic: 'feedback', message: 'The net highlight feels great.' };

test('valid message delivers to both Supabase and Resend', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, stored: true, emailed: true });
  const store = ctx.calls.find((c) => c.url.includes('/rest/v1/studio_contact_messages'));
  const mail = ctx.calls.find((c) => c.url.includes('api.resend.com'));
  assert.ok(store, 'supabase insert attempted');
  assert.equal(store.body.topic, 'feedback');
  assert.equal(store.body.name, 'Kavi');
  assert.equal(typeof store.body.ip_hash, 'string', 'ip stored as hash');
  assert.equal(store.body.ip_hash.length, 32, 'truncated sha256 hex');
  assert.ok(mail, 'resend send attempted');
  assert.equal(mail.body.reply_to, 'kavi@example.com');
  assert.ok(mail.body.subject.includes('feedback'), mail.body.subject);
});

test('topic defaults to general when omitted', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { name: 'A', email: 'a@b.co', message: 'hi there' });
  assert.equal(r.status, 200);
  const store = ctx.calls.find((c) => c.url.includes('/rest/v1/'));
  assert.equal(store.body.topic, 'general');
});

test('missing name → 400 with an error line and zero delivery', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { ...VALID, name: '' });
  assert.equal(r.status, 400);
  assert.equal(r.json.ok, false);
  assert.match(r.json.error, /name/i);
  assert.equal(ctx.calls.length, 0);
});

test('invalid email → 400', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { ...VALID, email: 'not-an-email' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /email/i);
  assert.equal(ctx.calls.length, 0);
});

test('unknown topic → 400', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { ...VALID, topic: 'ads' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /topic/i);
});

test('overlong message → 400', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { ...VALID, message: 'x'.repeat(4001) });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /4000/);
});

test('honeypot filled → fake success, nothing stored or emailed', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { ...VALID, website: 'http://spam.example' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, stored: false, emailed: false });
  assert.equal(ctx.calls.length, 0, 'no delivery attempted for bots');
});

test('store fails but email lands → 200 with stored:false', async (t) => {
  const ctx = await makeApp({
    fetchImpl: async (url) => {
      if (String(url).includes('api.resend.com')) return { ok: true, text: async () => '{}' };
      return { ok: false, status: 404, text: async () => '{"message":"relation not found"}' };
    },
  });
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, stored: false, emailed: true });
});

test('both deliveries fail → 502 with a plain error line', async (t) => {
  const ctx = await makeApp({
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom' }),
  });
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 502);
  assert.equal(r.json.ok, false);
  assert.match(r.json.error, /deliver/i);
});

test('no resend config → store-only delivery still succeeds', async (t) => {
  const ctx = await makeApp({ routerDeps: { RESEND_API_KEY: '', CONTACT_TO: '' } });
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, stored: true, emailed: false });
  assert.equal(ctx.calls.length, 1, 'only the supabase insert ran');
});

test('no delivery configured at all → 502', async (t) => {
  const ctx = await makeApp({ routerDeps: { SUPABASE_URL: '', SERVICE_KEY: '', RESEND_API_KEY: '', CONTACT_TO: '' } });
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 502);
  assert.match(r.json.error, /configured/i);
});

test('signed-in user id lands in the stored row', async (t) => {
  const ctx = await makeApp({ routerDeps: { resolveUserId: async () => 'user-9' } });
  t.after(() => ctx.server.close());
  const r = await post(ctx, VALID);
  assert.equal(r.status, 200);
  const store = ctx.calls.find((c) => c.url.includes('/rest/v1/'));
  assert.equal(store.body.user_id, 'user-9');
});

test('rate limit kicks in after the window max', async (t) => {
  const ctx = await makeApp({ routerDeps: { rate: { windowMs: 60_000, max: 2 } } });
  t.after(() => ctx.server.close());
  assert.equal((await post(ctx, VALID)).status, 200);
  assert.equal((await post(ctx, VALID)).status, 200);
  const third = await post(ctx, VALID);
  assert.equal(third.status, 429);
  assert.equal(third.json.ok, false);
});
