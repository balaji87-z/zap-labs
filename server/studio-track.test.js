'use strict';
// Studio analytics sink (P8e): the first-party endpoint window.zsTrack()
// beacons to. Runs over HTTP on an ephemeral port — accept + log valid event
// names (name only, details never logged), reject missing/oversized input,
// 404 other methods, and rate-limit floods.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const createTrackRouter = require('./studio-track');

async function makeApp(deps = {}) {
  const lines = [];
  const log = { log: (m) => lines.push(String(m)) };
  const app = express();
  app.use('/api/studio/track', createTrackRouter({ log, ...deps }));
  // Mirror the production error path: express.json throws with a status.
  app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
    res.status(err.status || 500).json({ ok: false, error: err.message });
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, lines, port: () => server.address().port };
}

async function post(ctx, payload, raw) {
  const r = await fetch(`http://127.0.0.1:${ctx.port()}/api/studio/track`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw !== undefined ? raw : JSON.stringify(payload),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('a valid event answers 204 and logs the name only', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { event: 'hero', href: '/app/new?prompt=secret idea' });
  assert.equal(r.status, 204);
  assert.equal(r.json, null);
  assert.deepEqual(ctx.lines, ['[zs-track] hero']);   // detail never logged
});

test('a missing or oversized event is rejected without logging', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  assert.equal((await post(ctx, {})).status, 400);
  assert.equal((await post(ctx, { event: '' })).status, 400);
  assert.equal((await post(ctx, { event: 42 })).status, 400);
  assert.equal((await post(ctx, { event: 'x'.repeat(65) })).status, 400);
  assert.equal((await post(ctx, 'hero')).status, 400);
  assert.deepEqual(ctx.lines, []);
});

test('GET is not a route on the sink', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await fetch(`http://127.0.0.1:${ctx.port()}/api/studio/track`);
  assert.equal(r.status, 404);
});

test('an oversized body cannot wedge the endpoint', async (t) => {
  const ctx = await makeApp({ jsonLimit: '2kb' });
  t.after(() => ctx.server.close());
  const r = await post(ctx, null, JSON.stringify({ event: 'hero', pad: 'x'.repeat(4000) }));
  assert.ok(r.status === 413 || r.status === 400, `got ${r.status}`);
  assert.deepEqual(ctx.lines, []);
});

test('the rate limit trips before flooding', async (t) => {
  const ctx = await makeApp({ rate: { windowMs: 60_000, max: 3 } });
  t.after(() => ctx.server.close());
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await post(ctx, { event: 'hero' })).status);
  assert.deepEqual(statuses, [204, 204, 204, 429]);
  assert.equal(ctx.lines.length, 3);
});
