#!/usr/bin/env node
// ZapLabs Studio — P0 host-routing parity check (no browser).
// Verifies: studio host serves studio/site, main host is unchanged,
// APIs are reachable on both hosts, and the studio surface is isolated
// from repo-root files (incl. the legacy hardware lab).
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

function fetchHost(pathname, host) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + pathname);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: { Host: host, Connection: 'close' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  console.log(`── Studio host routing (base ${BASE}, studio ${STUDIO}) ──`);

  let r = await fetchHost('/', STUDIO);
  check('studio host serves studio/site home', r.status === 200 && r.body.includes('ZapLabs Studio'), `status ${r.status}`);

  r = await fetchHost('/', MAIN);
  check('main host still serves the security range', r.status === 200 && r.body.includes('ZAP-LABS'), `status ${r.status}`);

  r = await fetchHost('/', 'localhost');
  check('bare host behaves like main host', r.status === 200 && r.body.includes('ZAP-LABS'), `status ${r.status}`);

  r = await fetchHost('/favicon.svg', STUDIO);
  check('studio favicon is the warm mark', r.status === 200 && r.body.includes('C2410C'), `status ${r.status}`);

  r = await fetchHost('/hardware-lab.html', STUDIO);
  check('studio host isolated from legacy lab page', r.status === 404, `status ${r.status}`);

  r = await fetchHost('/index.html', STUDIO);
  check('studio /index.html is the studio page (not the range)', r.status === 200 && r.body.includes('ZapLabs Studio') && !r.body.includes('Web Security Cyber Range'), `status ${r.status}`);

  r = await fetchHost('/index.html', MAIN);
  check('main host index.html still reachable', r.status === 200, `status ${r.status}`);

  r = await fetchHost('/healthz', STUDIO);
  check('healthz reachable on studio host', r.status === 200 && r.body.includes('"ok"'), `status ${r.status}`);

  r = await fetchHost('/healthz', MAIN);
  check('healthz reachable on main host', r.status === 200, `status ${r.status}`);

  r = await fetchHost('/css/tokens.css', STUDIO);
  check('studio host cannot read main-site css', r.status === 404, `status ${r.status}`);

  r = await fetchHost('/style987654-nova.html', STUDIO);
  check('studio unknown path → 404 (not main static)', r.status === 404, `status ${r.status}`);

  r = await fetchHost('/app', STUDIO);
  const appOk = r.status === 200 && (r.body.includes('id="root"') || r.body.includes('/app/assets/'));
  check('/app serves the built studio app (or 503 pre-build)', appOk || (r.status === 503 && r.body.includes('studio:build')), `status ${r.status}`);
  if (r.status === 200 && r.body.includes('id="root"')) {
    const assets = [...r.body.matchAll(/src="(\/app\/assets\/[^"]+\.js)"/g)].map(m => m[1]);
    if (assets.length) {
      const res2 = await fetchHost(assets[0], STUDIO);
      check('app JS asset served as JS (not SPA fallback)', res2.status === 200 && res2.contentType.includes('javascript'), `${res2.status} ${res2.contentType}`);
    }
  }


  console.log(`\n${fail === 0 ? 'ALL PASS' : fail + ' FAILED'} (${pass}/${pass + fail})`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('HARNESS ERROR:', e.message); process.exit(2); });
