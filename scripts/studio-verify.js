#!/usr/bin/env node
// ZapLabs Studio — host-routing + auth-gate parity check (no browser).
// Verifies: the studio host is fully gated behind the range login (302
// unauthenticated → zaplabs.me), APIs stay reachable ungated on both hosts,
// and the main host remains the untouched security range.
//
// Authenticated happy-path (302 → 200 with cookie) is covered by unit stubs
// in server/studio.test.js; verifying with a REAL session needs a live login.
//
// Usage: node scripts/studio-verify.js [baseUrl]
//   STUDIO_HOST env overrides the studio host name (default studio.zaplabs.me).
// NOTE: Host is a forbidden header in undici fetch — this harness uses
// http.request so the header is actually sent (plain fetch silently drops it).
const http = require('http');
const { URL } = require('url');

const BASE = process.argv[2] || 'http://127.0.0.1:3000';
const STUDIO = process.env.STUDIO_HOST || 'studio.zaplabs.me';
const RANGE = 'https://zaplabs.me/';
const MAIN = 'zaplabs.me';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

function fetchHost(pathname, host, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + pathname);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: { Host: host, Connection: 'close', ...(opts.headers || {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        location: String(res.headers.location || ''),
        contentType: String(res.headers['content-type'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(opts.body || undefined);
  });
}

(async () => {
  console.log(`── Studio host routing + gate (base ${BASE}, studio ${STUDIO}) ──`);

  // Studio host: everything unauthenticated bounces to the range login.
  for (const p of ['/', '/favicon.svg', '/hardware-lab.html', '/index.html', '/css/tokens.css', '/styleguide.html', '/contact.html', '/terms.html', '/privacy.html', '/404.html', '/nothing-here', '/app', '/app/assets/x.js']) {
    const r = await fetchHost(p, STUDIO);
    check(`gate: studio ${p} → 302 range`, r.status === 302 && r.location === RANGE, `${r.status} -> ${r.location || '(none)'}`);
  }

  // P2 contact endpoint: ungated by design (the marketing form must work
  // signed-out later). Junk never delivers; the honeypot fakes success —
  // both paths are side-effect-free, so this stays safe to hammer.
  {
    const bad = await fetchHost('/api/studio/contact', STUDIO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '', email: 'nope', topic: 'ads', message: '' }),
    });
    check('contact: invalid payload → 400 error line', bad.status === 400 && bad.body.includes('"ok":false'), `${bad.status} ${bad.body.slice(0, 70)}`);

    const bot = await fetchHost('/api/studio/contact', STUDIO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Harness', email: 'h@x.co', topic: 'general', message: 'probe', website: 'http://spam.example' }),
    });
    check('contact: honeypot → fake success (no delivery)', bot.status === 200 && bot.body.includes('"stored":false'), `${bot.status} ${bot.body.slice(0, 70)}`);
  }

  // POST to the gated surface gets a JSON 401, not a redirect.
  {
    const r = await fetchHost('/app', STUDIO, { method: 'POST' });
    check('gate: studio POST → 401 JSON', r.status === 401 && r.body.includes('Sign in via zaplabs.me'), `${r.status} ${r.body.slice(0, 60)}`);
  }

  // API + health endpoints are shared infrastructure, not part of the gate.
  {
    const r = await fetchHost('/healthz', STUDIO);
    check('healthz reachable on studio host', r.status === 200 && r.body.includes('"ok"'), `status ${r.status}`);
    const r2 = await fetchHost('/healthz', MAIN);
    check('healthz reachable on main host', r2.status === 200, `status ${r2.status}`);
    const r3 = await fetchHost('/api/hardware/projects', STUDIO);
    check('studio API self-gates (401 signed out)', r3.status === 401, `status ${r3.status}`);
  }

  // Main host: fully unchanged.
  {
    const r = await fetchHost('/', MAIN);
    check('main host serves the security range', r.status === 200 && r.body.includes('ZAP-LABS'), `status ${r.status}`);
    const r2 = await fetchHost('/', 'localhost');
    check('bare host behaves like main host', r2.status === 200 && r2.body.includes('ZAP-LABS'), `status ${r2.status}`);
    const r3 = await fetchHost('/index.html', MAIN);
    check('main host index.html still reachable', r3.status === 200, `status ${r3.status}`);
    const r4 = await fetchHost('/hardware-lab.html', MAIN);
    check('legacy hardware lab still reachable on main host (until P8)', r4.status === 200, `status ${r4.status}`);
  }

  console.log(`\n${fail === 0 ? 'ALL PASS' : fail + ' FAILED'} (${pass}/${pass + fail})`);
  console.log('note: authenticated 302→200 path is covered by server/studio.test.js stubs.');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('HARNESS ERROR:', e.message); process.exit(2); });
