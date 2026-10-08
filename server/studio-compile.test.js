'use strict';
// P12 §6/§14 — the server-side AVR compile service (locked decision #8).
// Boots the router on an ephemeral port like studio-contact.test.js: auth
// gate, body validation, rate/concurrency caps, the timeout group-kill, and —
// with the vendored toolchain present — a REAL compile: blink+Serial →
// valid Intel HEX within the Uno budget, plus gcc's honest stderr with no
// server-path leakage. Skips the real-toolchain tests (with a loud note) when
// vendor/ is absent rather than fabricating a pass.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const createCompileRouter = require('./studio-compile');

const ROOT = path.join(__dirname, '..');
const TOOLCHAIN = fs.existsSync(path.join(ROOT, 'vendor', 'avr', 'bin', 'avr-gcc'));
const CORE = fs.existsSync(path.join(ROOT, 'vendor', 'arduino-core', 'cores', 'arduino', 'Arduino.h'));

async function makeApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/studio/compile', createCompileRouter({
    resolveUserId: deps.resolveUserId || (async () => 'user-1'),
    limits: deps.limits,
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, port: () => server.address().port };
}

async function post(ctx, body, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${ctx.port()}/api/studio/compile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const BLINK = `#include <Arduino.h>
void setup() { pinMode(LED_BUILTIN, OUTPUT); Serial.begin(9600); }
void loop() {
  digitalWrite(LED_BUILTIN, HIGH); delay(500);
  digitalWrite(LED_BUILTIN, LOW);  delay(500);
  Serial.println(millis());
}
`;

test('auth gate: no session → 401, never a compile', async (t) => {
  const ctx = await makeApp({ resolveUserId: async () => null });
  t.after(() => ctx.server.close());
  const r = await post(ctx, { source: BLINK });
  assert.equal(r.status, 401);
  assert.equal(r.json.ok, false);
});

test('body validation: missing/empty source → 400 with the contract hint', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  assert.equal((await post(ctx, {})).status, 400);
  assert.equal((await post(ctx, { source: '   ' })).status, 400);
  assert.equal((await post(ctx, { source: 42 })).status, 400);
});

test('source cap: >16 KB → 413 with a trim hint', async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { source: '// filler\n'.repeat(2000) });   // ~20 KB
  assert.equal(r.status, 413);
  assert.match(r.json.error, /16 KB/);
});

test('rate limit: 13th compile in a minute → 429 with Retry-After', async (t) => {
  const ctx = await makeApp({ limits: { rate: { windowMs: 60_000, max: 12 } } });
  t.after(() => ctx.server.close());
  let last;
  for (let i = 0; i < 13; i++) last = await post(ctx, { source: BLINK });
  // The first 12 may be real compiles (toolchain) or 503s (no toolchain);
  // the 13th must be 429 either way — the limiter runs before everything.
  assert.equal(last.status, 429);
  assert.match(last.json.error, /slow down/i);
});

test('timeout kills the whole process group, not just the parent', async (t) => {
  const { run } = createCompileRouter;
  const start = Date.now();
  const r = await run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 300 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - start < 5000, `killed promptly (${Date.now() - start} ms)`);
});

test('concurrency cap: 3rd concurrent build → 429 busy', async (t) => {
  // With the cap at 2, flood 3 requests at once; at least one must be 429.
  const ctx = await makeApp({ limits: { concurrent: 2, rate: { windowMs: 60_000, max: 100 } } });
  t.after(() => ctx.server.close());
  const rs = await Promise.all([
    post(ctx, { source: BLINK }), post(ctx, { source: BLINK }), post(ctx, { source: BLINK }),
  ]);
  const statuses = rs.map((r) => r.status);
  if (TOOLCHAIN && CORE) {
    assert.ok(statuses.includes(429), `one of the three must be throttled (got ${statuses})`);
    assert.match(rs.find((r) => r.status === 429).json.error, /busy/);
  } else {
    // Without the toolchain all three 503 quickly — the cap path is still
    // exercised only when builds actually take time; log honestly.
    console.log('    note: toolchain absent — concurrency assertion softened to status sanity');
    assert.ok(statuses.every((s) => s === 429 || s === 503), `statuses sane (${statuses})`);
  }
});

test('REAL compile: blink+Serial → valid Intel HEX inside the Uno budget', { skip: !(TOOLCHAIN && CORE) ? 'vendor/ toolchain not present (run scripts/studio-p12-vendor-avr.sh)' : false }, async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { source: BLINK });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true, r.json.stderr || r.json.error);
  assert.ok(r.json.hex.startsWith(':'), 'hex is Intel HEX');
  assert.ok(r.json.hex.trimEnd().endsWith(':00000001FF'), 'hex has the EOF record');
  assert.ok(r.json.flashBytes > 0 && r.json.flashBytes <= 32256, `flash ${r.json.flashBytes} B ≤ 32,256`);
  assert.equal(r.json.fitsTarget, true);
});

test('REAL compile: gcc error surfaces honestly, with no server paths', { skip: !(TOOLCHAIN && CORE) ? 'vendor/ toolchain not present' : false }, async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { source: '#include <Arduino.h>\nvoid setup() { thisDoesNotExist(); }\n' });
  assert.equal(r.status, 200, 'compile failure is an outcome, not an HTTP error');
  assert.equal(r.json.ok, false);
  assert.match(r.json.stderr, /error:/);
  assert.match(r.json.stderr, /thisDoesNotExist/);
  assert.ok(!r.json.stderr.includes(ROOT), 'no repo path leaks into stderr');
  assert.ok(!r.json.stderr.includes('zap-avr-'), 'no tmpdir leaks into stderr');
  assert.equal(r.json.hex, undefined, 'no hex when compilation fails — never an invented binary');
});

test('REAL compile: missing setup/loop fails at link, named honestly', { skip: !(TOOLCHAIN && CORE) ? 'vendor/ toolchain not present' : false }, async (t) => {
  const ctx = await makeApp();
  t.after(() => ctx.server.close());
  const r = await post(ctx, { source: 'int helper() { return 1; }\n' });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, false);
  assert.match(r.json.stderr, /undefined reference to `(setup|loop)'/);
});
