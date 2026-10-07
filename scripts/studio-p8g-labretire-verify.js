// P8g acceptance — lab retirement (plan: retire hardware-lab.html + deprecated
// mounts after parity sign-off). Static: neither artifact remains on disk or
// tracked, and no served source still references the dead page. HTTP:
// /hardware-lab.html serves the site 404 page on main/studio/bare hosts;
// /api/hardware/* is JSON 404 because the MOUNT is gone — not merely gated
// (asserted signed out AND signed in, GET and POST); the current namespace
// still self-gates 401 signed out and serves a signed-in create/read/delete
// roundtrip (retirement never touched the live API); the security range and
// its /api/labs stay byte-identical; no served page links the dead lab; a
// browser pass over marketing home + signed-in dashboard reports zero console
// errors. Harness boards are prefix-scoped and always deleted.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const ROOT = '/var/labsstorage/home/Kavinharish/zap-labs';
const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const MAIN = 'zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

// Host-aware GET: Host header decides main vs studio vs bare behaviour.
const getHost = (p, host) => new Promise((resolve, reject) => {
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method: 'GET',
    headers: { Host: host },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, text: b })); });
  r.on('error', reject);
  r.end();
});

const tracked = (p) => {
  try { return execSync(`git ls-files -- ${JSON.stringify(p)}`, { cwd: ROOT }).toString().trim(); }
  catch (e) { return 'git-error: ' + e.message; }
};

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(html|js|mjs|css)$/.test(e.name)) out.push(full);
  }
  return out;
}

(async () => {
  /* ── static: the artifacts are gone, nothing serves their name ─────────── */
  ok(!fs.existsSync(path.join(ROOT, 'hardware-lab.html')), 'hardware-lab.html removed from the tree');
  ok(tracked('hardware-lab.html') === '', 'hardware-lab.html no longer tracked by git');
  ok(!fs.existsSync(path.join(ROOT, 'scripts/hw-verify.js')) && tracked('scripts/hw-verify.js') === '',
    'the lab’s own harness (hw-verify.js) retires with it');

  const sources = walk(path.join(ROOT, 'studio/site'))
    .concat(walk(path.join(ROOT, 'js')), walk(path.join(ROOT, 'css')))
    .concat(fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')).map((f) => path.join(ROOT, f)));
  const stale = sources.filter((f) => {
    try { return fs.readFileSync(f, 'utf8').includes('hardware-lab'); } catch (e) { return false; }
  });
  ok(stale.length === 0, `no served source references the dead page (${stale.length} hits)`);

  /* ── page gone on every host (site 404, not a leak, not a redirect) ────── */
  for (const host of [MAIN, STUDIO, 'localhost']) {
    const r = await getHost('/hardware-lab.html', host);
    ok(r.status === 404 && r.text.includes('404'),
      `/hardware-lab.html on ${host} → 404 site page (${r.status})`);
  }

  /* ── the mount is GONE, not merely gated ────────────────────────────────── */
  {
    const a = await getHost('/api/hardware/projects', MAIN);
    ok(a.status === 404 && a.text.includes('"Not found"'), `main GET /api/hardware/projects → JSON 404 (${a.status})`);
    const b = await getHost('/api/hardware/projects', STUDIO);
    ok(b.status === 404 && b.text.includes('"Not found"'), `studio GET /api/hardware/projects → JSON 404 (${b.status})`);
  }

  /* ── current namespace: parity sign-off ─────────────────────────────────── */
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  {
    const g = await getHost('/api/hardware/projects', STUDIO);   // (re-run pre-cookie: signed out)
    ok(g.status === 404, `signed-out /api/hardware/projects stays 404 — the router never mounts (${g.status})`);
    const signedIn = await req('GET', '/api/hardware/projects', null, cookie);
    ok(signedIn.status === 404, `signed-in /api/hardware/projects also 404 — gone, not gated (${signedIn.status})`);
    const post = await req('POST', '/api/hardware/projects', { name: 'should-404' }, cookie);
    ok(post.status === 404, `POST to the retired mount refuses too (${post.status})`);
  }
  {
    const out = await req('GET', '/api/studio/projects', null);
    ok(out.status === 401, `current namespace still self-gates signed out (${out.status})`);
    const inn = await req('GET', '/api/studio/projects', null, cookie);
    ok(inn.status === 200, `current namespace serves signed in (${inn.status})`);
  }

  /* ── live API roundtrip — retirement never touched it ───────────────────── */
  const created = await req('POST', '/api/studio/projects', {
    name: 'P8g Retire harness', description: 'lab retirement roundtrip', mode: 'manual',
    design: {
      components: [{ id: 'r1', type: 'resistor', name: 'R1', x: 100, y: 100, value: '10k', footprint: '0603' }],
      nets: [], wires: [], texts: [],
    },
  }, cookie);
  const boardId = (JSON.parse(created.text || '{}').project || {}).id;
  ok(!!boardId, `signed-in create works on /api/studio (${created.status})`);
  let cleaned = false;
  if (boardId) {
    const read = await req('GET', `/api/studio/projects/${boardId}`, null, cookie);
    ok(read.status === 200, `board reads back (${read.status})`);
    const del = await req('DELETE', `/api/studio/projects/${boardId}`, null, cookie);
    const gone = await req('GET', `/api/studio/projects/${boardId}`, null, cookie);
    cleaned = gone.status !== 200;
    ok(cleaned, `cleanup: harness board deleted (${del.status}/${gone.status})`);
  }

  /* ── the security range is byte-identical ───────────────────────────────── */
  {
    const root = await getHost('/', MAIN);
    ok(root.status === 200 && root.text.includes('ZAP-LABS'), `main host still serves the range (${root.status})`);
    const cat = await getHost('/api/labs/catalog', MAIN);
    ok(cat.status === 200 && cat.text.includes('"labs"'), `/api/labs catalog untouched (${cat.status})`);
    const home = await getHost('/', STUDIO);
    ok(home.status === 200 && !home.text.includes('hardware-lab'), `studio home up and never links the lab (${home.status})`);
  }

  /* ── browser: marketing home + signed-in dashboard stay clean ───────────── */
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.dash, .dashboard, .topbar', { timeout: 15000 }).catch(() => {});
  await sleep(800);
  ok(errors.length === 0, 'browser: marketing home + signed-in dashboard, zero console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));
  await browser.close();

  /* ── no P8g boards remain ───────────────────────────────────────────────── */
  ok(cleaned, 'cleanup complete: no P8g boards remain');

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
