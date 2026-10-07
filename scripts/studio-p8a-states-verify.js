// P8a acceptance — panel state matrix (spec §10.19).
// Browser: degraded-large-project (notice chip + html[data-board="large"]
// + stage net transitions actually cut), permission-limited (401 vs 403
// copy, hard /login?next= hand-off), network error with Retry that
// auto-recovers on the `online` event, Dashboard 401 and offline with
// auto-retry, plus the workspace offline state reached by mounting a board
// while the connection is down. Clean phases assert zero errors; the
// intentional-failure phases filter only "Failed to load resource" noise.
// Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');
const BASE = 'http://studio.zaplabs.me:3000';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, path, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path, method,
    headers: { 'Content-Type': 'application/json', Host: 'studio.zaplabs.me', ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

const baseDesign = (wires) => ({
  components: [
    { id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603' },
    { id: 'uc', type: 'mcu', name: 'U?', x: 420, y: 200, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
    { id: 'ca', type: 'capacitor', name: 'C?', x: 200, y: 260, value: '100n', footprint: '0603' },
  ],
  nets: [
    { id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
    { id: 'n2', name: 'VCC', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
  ],
  wires,
  texts: [],
});

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  // Large: 3 parts + 2 nets + 1000 wires = 1005 objects (≥ DEGRADED_AT).
  const wires = Array.from({ length: 1000 }, (_, i) => ({
    id: `w${i}`,
    points: [100 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8, 116 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8],
  }));
  const big = await req('POST', '/api/studio/projects', {
    name: 'P8a State harness', description: 'degraded large', mode: 'manual',
    design: baseDesign(wires),
  }, cookie);
  const bigId = (JSON.parse(big.text || '{}').project || {}).id;
  ok(!!bigId, `large board seeded (${big.status})`);
  const small = await req('POST', '/api/studio/projects', {
    name: 'P8a Small harness', description: 'degraded small', mode: 'manual',
    design: baseDesign([]),
  }, cookie);
  const smallId = (JSON.parse(small.text || '{}').project || {}).id;
  ok(!!smallId, `small board seeded (${small.status})`);
  if (!bigId || !smallId) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const pushTo = (path) => page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);

  /* ── degraded large project (clean phase) ─────────────────────────────── */
  await page.goto(`${BASE}/app/p/${bigId}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await page.waitForSelector('.ws-degraded', { timeout: 8000 });
  const chip = ((await page.textContent('.ws-degraded')) || '').trim();
  ok(chip === 'Large board · 1,005 objects — effects reduced', `degraded notice counts every object (${chip})`);
  ok((await page.getAttribute('html', 'data-board')) === 'large', 'document carries data-board="large"');
  const durBig = await page.evaluate(() => {
    const el = document.querySelector('.c-net');
    return el ? getComputedStyle(el).transitionDuration : 'missing';
  });
  ok(durBig === '0s', `stage net transitions are cut when degraded (${durBig})`);

  await page.goto(`${BASE}/app/p/${smallId}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await sleep(600);
  ok((await page.locator('.ws-degraded').count()) === 0, 'small board shows no degraded chip');
  ok((await page.getAttribute('html', 'data-board')) === null, 'no data-board flag on a small board');
  const durSmall = await page.evaluate(() => {
    const el = document.querySelector('.c-net');
    return el ? getComputedStyle(el).transitionDuration : 'missing';
  });
  ok(durSmall !== '0s', `normal boards keep their net transitions (${durSmall})`);

  ok(errors.length === 0, 'clean phase: no console/page errors');
  errors.length = 0;   // from here on, intentional failures log resource noise

  /* ── permission-limited: 401 vs 403 ───────────────────────────────────── */
  const detail = `**/api/studio/projects/${bigId}`;
  await page.route(detail, (r) => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Session expired' }) }));
  await page.goto(`${BASE}/app/p/${bigId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ws-message', { timeout: 8000 });
  const t401 = await page.textContent('.ws-title');
  ok(t401 === 'Your session ended' && await page.locator('.ws-msg-btns button').count() === 2,
    `401 renders the session-ended state with two actions (${t401})`);
  await page.locator('.ws-msg-btns button', { hasText: 'Sign in' }).click();
  await page.waitForURL('**/login**', { timeout: 6000 });
  ok(page.url().includes('/login?next='), `Sign in hard-navigates to /login?next=${new URL(page.url()).searchParams.get('next')}`);

  await page.unroute(detail);
  await page.route(detail, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Forbidden' }) }));
  await page.goto(`${BASE}/app/p/${bigId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ws-message', { timeout: 8000 });
  const t403 = await page.textContent('.ws-title');
  const b403 = await page.textContent('.ws-message p');
  ok(t403 === 'You don’t have access' && b403.includes('owner'),
    `403 renders the no-access state (${t403})`);

  /* ── network failure → Retry → auto-recover on 'online' ───────────────── */
  await page.unroute(detail);
  await page.route(detail, (r) => r.abort('connectionfailed'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ws-message', { timeout: 8000 });
  const tErr = await page.textContent('.ws-title');
  ok(tErr === 'Couldn’t load this board' && await page.locator('.ws-message button').count() >= 1,
    `network failure keeps the generic error + Retry (${tErr})`);
  await page.unroute(detail);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('.stage-svg', { timeout: 8000 });
  ok(true, "the online event auto-retries and the board loads");

  /* ── Dashboard: 401 → sign-in hand-off ────────────────────────────────── */
  const list = '**/api/studio/projects*';
  await page.route(list, (r) => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Session expired' }) }));
  await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.inline-alert.danger', { timeout: 8000 });
  const dash401 = await page.textContent('.inline-alert.danger');
  ok(dash401.includes('Your session ended') && dash401.includes('Sign in again'),
    `dashboard 401 shows the session-ended alert (${dash401.slice(0, 48)}…)`);
  await page.locator('.inline-alert.danger button').click();
  await page.waitForURL('**/login**', { timeout: 6000 });
  ok(page.url().includes('next=%2Fapp'), `Sign in again → ${page.url().replace(BASE, '')}`);

  /* ── offline: workspace + dashboard, auto-retry on reconnect ──────────── */
  await page.unroute(list);
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.pcard', { timeout: 8000 });
  await ctx.setOffline(true);
  await pushTo(`/app/p/${bigId}`);
  await page.waitForSelector('.ws-message', { timeout: 8000 });
  const tOff = await page.textContent('.ws-title');
  ok(tOff === 'You’re offline' && (await page.textContent('.ws-message')).includes('reconnect'),
    `workspace mounts offline into the offline state (${tOff})`);
  await pushTo('/app');
  await page.waitForSelector('.inline-alert.danger', { timeout: 8000 });
  const dashOff = await page.textContent('.inline-alert.danger');
  ok(dashOff.includes('You’re offline') && dashOff.includes('Retry'),
    `dashboard offline shows its own alert (${dashOff.slice(0, 40)}…)`);
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('.pcard', { timeout: 8000 });
  ok((await page.locator('.pcard').count()) >= 2, 'reconnect auto-retries and the boards come back');

  const real = errors.filter((e) => !e.includes('Failed to load resource'));
  ok(real.length === 0, 'no unexpected console/page errors');
  real.slice(0, 4).forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  /* ── cleanup (both harness boards) ────────────────────────────────────── */
  const del1 = await req('DELETE', `/api/studio/projects/${bigId}`, null, cookie);
  const gone1 = await req('GET', `/api/studio/projects/${bigId}`, null, cookie);
  const del2 = await req('DELETE', `/api/studio/projects/${smallId}`, null, cookie);
  const gone2 = await req('GET', `/api/studio/projects/${smallId}`, null, cookie);
  const cleaned = del1.status < 300 && gone1.status >= 400 && del2.status < 300 && gone2.status >= 400;
  ok(cleaned, `cleanup: both harness boards deleted (${del1.status}/${gone1.status}, ${del2.status}/${gone2.status})`);
  if (!cleaned) { await req('DELETE', `/api/studio/projects/${bigId}`, null, cookie); await req('DELETE', `/api/studio/projects/${smallId}`, null, cookie); }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
