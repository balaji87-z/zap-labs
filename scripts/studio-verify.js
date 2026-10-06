#!/usr/bin/env node
// ZapLabs Studio — host-routing + auth parity check (no browser).
// Verifies: the studio host is a SELF-CONTAINED product (P5a) — the
// marketing/docs surface serves publicly, the editor /app gates to the
// studio's OWN /login (302 unauthenticated → /login?next=…), APIs stay
// reachable ungated on both hosts,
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

  // Studio host: the marketing/docs surface is PUBLIC now (P5a) — pages and
  // assets serve 200; the editor /app alone gates to the studio's OWN /login.
  for (const p of ['/', '/favicon.svg', '/index.html', '/css/tokens.css', '/styleguide.html', '/contact.html', '/terms.html', '/privacy.html', '/404.html', '/login.html', '/login']) {
    const r = await fetchHost(p, STUDIO);
    check(`public: studio ${p} → 200`, r.status === 200, `${r.status} -> ${r.location || '(none)'}`);
  }
  for (const p of ['/hardware-lab.html', '/nothing-here']) {
    const r = await fetchHost(p, STUDIO);
    check(`isolation: studio ${p} → 404 (range pages never leak)`, r.status === 404, `${r.status}`);
  }
  {
    const r = await fetchHost('/app', STUDIO);
    const want = '/login?next=' + encodeURIComponent('/app');
    check('gate: studio /app → 302 own /login?next=', r.status === 302 && r.location === want, `${r.status} -> ${r.location || '(none)'}`);
    const deep = await fetchHost('/app/p/abc', STUDIO);
    check('gate: deep link keeps its path in next', deep.status === 302 && deep.location === '/login?next=' + encodeURIComponent('/app/p/abc'), `${deep.status} -> ${deep.location || '(none)'}`);
    const asset = await fetchHost('/app/assets/x.js', STUDIO);
    check('assets: /app/assets miss → plain 404 (public, no redirect)', asset.status === 404 && !asset.location, `${asset.status}`);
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
    check('gate: studio POST → 401 JSON', r.status === 401 && r.body.includes('Sign in to use ZapLabs Studio'), `${r.status} ${r.body.slice(0, 60)}`);
  }

  // The studio's own auth surface (P5a): unauth /me is a cheap JSON probe.
  {
    const r = await fetchHost('/api/studio/auth/me', STUDIO);
    check('studio auth: unauth /me → authenticated:false', r.status === 200 && r.body.includes('"authenticated":false'), `${r.status} ${r.body.slice(0, 50)}`);
  }

  // P5b gallery: the public projects surface (page + endpoint) is public on
  // the studio host; the page must NOT exist on the range (host isolation).
  {
    const r = await fetchHost('/projects.html', STUDIO);
    check('gallery: studio /projects.html → 200 + page hook', r.status === 200 && r.body.includes('data-page="projects"'), `${r.status}`);
    const r2 = await fetchHost('/projects', STUDIO);
    check('gallery: extensionless /projects → 200', r2.status === 200, `${r2.status}`);
    const r3 = await fetchHost('/projects.html', MAIN);
    check('gallery: range /projects.html → 404 (isolation)', r3.status === 404, `${r3.status}`);
    const r4 = await fetchHost('/api/studio/public/projects?limit=1', STUDIO);
    check('public API: projects → 200 {ok,…} unauthenticated', r4.status === 200 && r4.body.includes('"ok":true') && r4.body.includes('"projects"'), `${r4.status} ${r4.body.slice(0, 60)}`);
    const r5 = await fetchHost('/api/studio/public/projects?limit=999', STUDIO);
    check('public API: limit capped at 48', r5.status === 200 && r5.body.includes('"limit":48'), `${r5.status}`);
    // P5c viewer: unknown boards 404 before boot; the range never serves it.
    const r6 = await fetchHost('/projects/00000000-0000-4000-8000-000000000000', STUDIO);
    check('viewer: unknown board → 404', r6.status === 404, `${r6.status}`);
    const r7 = await fetchHost('/projects/00000000-0000-4000-8000-000000000000', MAIN);
    check('viewer: range host → 404 (isolation)', r7.status === 404, `${r7.status}`);
    const r8 = await fetchHost('/api/studio/public/projects/not-a-uuid', STUDIO);
    check('public API: malformed board id → 400', r8.status === 400, `${r8.status}`);
    // P5d journal: index + generated article are public on the studio host,
    // never on the range.
    const r9 = await fetchHost('/journal.html', STUDIO);
    check('journal: studio /journal.html → 200 + page hook', r9.status === 200 && r9.body.includes('data-page="journal"'), `${r9.status}`);
    const r10 = await fetchHost('/journal/pin-accurate-schematics.html', STUDIO);
    check('journal: article → 200 + Article/FAQ schema', r10.status === 200 && r10.body.includes('"@type":"Article"') && r10.body.includes('"@type":"FAQPage"'), `${r10.status}`);
    const r11 = await fetchHost('/journal.html', MAIN);
    check('journal: range host → 404 (isolation)', r11.status === 404, `${r11.status}`);
    // P5e tools: index (pretty + .html) and both calculators are public on the
    // studio host; the range still 404s.
    const r12 = await fetchHost('/tools', STUDIO);
    check('tools: pretty /tools → 200', r12.status === 200, `${r12.status}`);
    const r13 = await fetchHost('/tools.html', STUDIO);
    check('tools: /tools.html → 200', r13.status === 200 && r13.body.includes('data-nav="tools"'), `${r13.status}`);
    const r14 = await fetchHost('/tools/trace-width.html', STUDIO);
    const r15 = await fetchHost('/tools/voltage-divider.html', STUDIO);
    check('tools: both calculators → 200 + page hooks', r14.status === 200 && r15.status === 200
      && r14.body.includes('data-page="trace-width"') && r15.body.includes('data-page="voltage-divider"'),
      `${r14.status}/${r15.status}`);
    const r16 = await fetchHost('/tools.html', MAIN);
    check('tools: range host → 404 (isolation)', r16.status === 404, `${r16.status}`);
    // P6 bench completion: four more calculators, same hooks.
    const t1 = await fetchHost('/tools/resistor-color.html', STUDIO);
    const t2 = await fetchHost('/tools/led-resistor.html', STUDIO);
    const t3 = await fetchHost('/tools/unit-converter.html', STUDIO);
    const t4 = await fetchHost('/tools/ohms-wheel.html', STUDIO);
    check('tools: P6 calculators → 200 + page hooks', t1.status === 200 && t2.status === 200 && t3.status === 200 && t4.status === 200
      && t1.body.includes('data-page="resistor-color"') && t2.body.includes('data-page="led-resistor"')
      && t3.body.includes('data-page="unit-converter"') && t4.body.includes('data-page="ohms-wheel"'),
      `${t1.status}/${t2.status}/${t3.status}/${t4.status}`);
    check('tools: hub lists six calculators', (() => {
      const hits = ['trace-width.html', 'voltage-divider.html', 'resistor-color.html', 'led-resistor.html', 'unit-converter.html', 'ohms-wheel.html']
        .filter((s) => r13.body.includes(s)).length;
      return hits === 6;
    })(), `${['trace-width', 'voltage-divider', 'resistor-color', 'led-resistor', 'unit-converter', 'ohms-wheel'].filter((s) => r13.body.includes(s + '.html')).length}/6`);
    // P5f docs: hub (pretty + .html) and both guides are public on the studio
    // host; the range still 404s. Articles reuse the generic article module.
    const r17 = await fetchHost('/docs', STUDIO);
    check('docs: pretty /docs → 200', r17.status === 200, `${r17.status}`);
    const r18 = await fetchHost('/docs.html', STUDIO);
    check('docs: /docs.html → 200', r18.status === 200 && r18.body.includes('data-nav="docs"'), `${r18.status}`);
    const r19 = await fetchHost('/docs/getting-started.html', STUDIO);
    const r20 = await fetchHost('/docs/wires-and-nets.html', STUDIO);
    check('docs: both guides → 200 + article hooks', r19.status === 200 && r20.status === 200
      && r19.body.includes('data-page="article"') && r20.body.includes('data-page="article"'),
      `${r19.status}/${r20.status}`);
    const r21 = await fetchHost('/docs.html', MAIN);
    check('docs: range host → 404 (isolation)', r21.status === 404, `${r21.status}`);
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
