// P14 §5.4 acceptance — control cards: the live controls tray.
// A potentiometer on the board becomes a slider card while Running. Dragging
// it re-solves the board without touching the saved design: the wiper's net
// voltage follows the slider, and the LED on the same divider dims/brightens.
// Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p14c-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: () => { try { return JSON.parse(b); } catch { return null; } } })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

// Uno + pot (A0 wiper) + LED on D9 + a fixed divider feeding nothing: the pot
// is the live control; the LED lights from the PWM pin so a drag shows a
// change on a part the program drives. The pot's wiper is on A0, the analog
// read the sketch sees.
const board = {
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 80, y: 120 },
    { id: 'g1', type: 'generic', name: 'GND', x: 80, y: 300 },
    { id: 'v1', type: 'generic', name: '5V', x: 80, y: 60 },
    { id: 'pot1', type: 'potentiometer', name: 'Potentiometer', value: '10k', x: 320, y: 300 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 460, y: 120 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 320, y: 120 },
  ],
  nets: [
    { id: 'a0', name: 'A0', connections: [{ componentId: 'u1', pinId: 'A0' }, { componentId: 'pot1', pinId: 'Wiper' }] },
    { id: 'd9', name: 'D9', connections: [{ componentId: 'u1', pinId: 'D9' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }, { componentId: 'pot1', pinId: 'Pin3' }] },
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'pot1', pinId: 'Pin1' }] },
  ],
  wires: [], texts: [],
};

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  const mk = await req('POST', '/api/studio/projects', {
    name: `${PREFIX} controls`, mode: 'manual',
    design: board,
  }, cookie);
  const boardId = mk.json()?.project?.id;
  ok(!!boardId, `board created (${(boardId || '').slice(0, 8)}…)`);
  if (!boardId) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url().slice(0, 120)));
  page.on('response', (r) => { if (r.status() === 404) errors.push('404: ' + r.url().slice(0, 120)); });

  try {
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.view-tabs', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});

    /* ── idle: no tray — controls only live while Running ─────────────── */
    ok((await page.locator('.cc-tray').count()) === 0, 'before Run: no control tray');

    /* ── Run: the tray appears with one card for the potentiometer ─────── */
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.cc-tray .cc-card', { timeout: 8000 });
    ok(true, 'Run mounts the Live controls tray');
    ok((await page.locator('.cc-tray .cc-card').count()) === 1, 'one card (the potentiometer)');
    const cardText = await page.locator('.cc-card').first().innerText();
    ok(/Potentiometer/.test(cardText), `the card names its part (${cardText.split('\n')[0]})`);
    ok(/Wiper position/.test(cardText), 'the card is a wiper-position slider');

    /* ── the slider starts at 50% and the wiper reads 2.5 V ────────────── */
    const slider = page.locator('.cc-slider').first();
    ok((await slider.inputValue()) === '0.5', `the slider starts at 50% (read ${await slider.inputValue()})`);
    await page.waitForSelector('.cc-card .cc-volts', { timeout: 6000 });
    const v0 = parseFloat((await page.locator('.cc-card .cc-volts').first().innerText()).replace(/[^\d.]/g, ''));
    ok(Math.abs(v0 - 2.5) < 0.05, `the wiper reads 2.5 V at 50% (read ${v0})`);

    /* ── drag the slider to 75%: the wiper follows, live ───────────────── */
    await slider.fill('0.75');
    await sleep(350);
    await page.waitForFunction(() => /3\.7\d V/.test(document.querySelector('.cc-card .cc-volts')?.textContent || ''), null, { timeout: 6000 }).catch(() => {});
    const v1 = parseFloat((await page.locator('.cc-card .cc-volts').first().innerText()).replace(/[^\d.]/g, ''));
    ok(Math.abs(v1 - 3.75) < 0.05, `dragging to 75% moves the wiper to 3.75 V (read ${v1})`);

    /* ── drag to 10%: the wiper tracks the other way ───────────────────── */
    await slider.fill('0.1');
    await sleep(350);
    await page.waitForFunction(() => /0\.[45]\d V/.test(document.querySelector('.cc-card .cc-volts')?.textContent || ''), null, { timeout: 6000 }).catch(() => {});
    const v2 = parseFloat((await page.locator('.cc-card .cc-volts').first().innerText()).replace(/[^\d.]/g, ''));
    ok(Math.abs(v2 - 0.5) < 0.05, `dragging to 10% moves the wiper to 0.5 V (read ${v2})`);

    /* ── the design is untouched: the saved part value is still 10k ────── */
    const after = (await req('GET', `/api/studio/projects/${boardId}`, null, cookie)).json()?.project?.design;
    const savedPot = after?.components?.find((c) => c.id === 'pot1');
    ok(!!savedPot && savedPot.value === '10k', 'the control is transient — the saved design keeps its 10k value');

    /* ── Stop: the tray disappears ─────────────────────────────────────── */
    await page.click('.ws-run-toggle');
    await sleep(400);
    ok((await page.locator('.cc-tray').count()) === 0, 'Stop clears the tray');

    ok(errors.length === 0, 'browser: zero console/page errors across the control path');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P14c harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
