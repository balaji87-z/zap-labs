// P12b acceptance — the §6 code path: Blockly blocks → generated Arduino C++
// → the P12a compile service → avr8js driving the board's pins during Run.
// The payoff: the classic blink visibly blinks the canvas LED. Verified in a
// real browser: the Code tab carries Blockly + the starter program, the
// generated sketch reads pinMode(13, OUTPUT) / digitalWrite(13, …) / delay(200),
// Compile returns real flash bytes, the blocks persist in design.meta.blocks,
// and while Running the MCU worker's pin edges re-solve the board — the LED's
// bloom turns on AND off. Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p12b-${Date.now()}`;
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

// Uno → R1(150) → D1(red) → GND, LED on the Uno's D13 — the blink target.
const blinkBoard = {
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 80, y: 120 },
    { id: 'g1', type: 'generic', name: 'GND', x: 80, y: 300 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 320, y: 120 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 460, y: 120 },
  ],
  nets: [
    { id: 'd13', name: 'D13', connections: [{ componentId: 'u1', pinId: 'D13' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  const mk = await req('POST', '/api/studio/projects', { name: `${PREFIX} uno-blink`, mode: 'manual', design: blinkBoard }, cookie);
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

    /* ── the Code tab: Blockly + the starter program + the live sketch ───── */
    const tabs = await page.locator('.view-tab').allInnerTexts();
    ok(tabs.includes('Code'), `the view tabs carry Code (${tabs.join(' · ')})`);
    await page.locator('.view-tab', { hasText: 'Code' }).click();
    await page.waitForSelector('.blocklySvg', { timeout: 15000 });
    ok(true, 'the Code tab mounts Blockly');
    ok((await page.locator('.blocklyBlockCanvas .blocklyDraggable').count()) >= 4,
      `the starter program loads (${await page.locator('.blocklyBlockCanvas .blocklyDraggable').count()} blocks)`);

    const cpp = await page.locator('.code-cpp').innerText();
    ok(cpp.includes('pinMode(13, OUTPUT)') && cpp.includes('digitalWrite(13, HIGH);') && cpp.includes('delay(200);') && cpp.includes('#include <Arduino.h>'),
      'the generated sketch reads the blocks (pinMode/digitalWrite/delay)');

    // the blocks persist in design.meta.blocks (debounced save)
    await sleep(1200);
    const persisted = await req('GET', `/api/studio/projects/${boardId}`, null, cookie);
    const savedBlocks = persisted.json()?.project?.design?.meta?.blocks;
    ok(savedBlocks?.blocks?.blocks?.[0]?.type === 'uno_program', 'the blocks persist in design.meta.blocks');

    /* ── Compile → real hex via the §14 compile service ─────────────────── */
    await page.click('.code-compile');
    await page.waitForSelector('.code-flash-chip', { timeout: 20000 });
    const chip = await page.locator('.code-flash-chip').innerText();
    ok(/✓ [\d,]+ B flash · fits the Uno/.test(chip.trim()), `compile chip reports real flash bytes ("${chip.trim()}")`);

    /* ── Run: avr8js drives D13 — the canvas LED blinks ─────────────────── */
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-sim-clock', { timeout: 8000 });
    ok(true, 'Run starts with the MCU on the board');

    // The blink: 200 ms virtual ≈ 800 ms wall per half at the worker's speed.
    // Watch the schematic view's LED bloom turn ON and then OFF.
    await page.locator('.view-tab', { hasText: 'Schematic' }).click();
    await page.waitForSelector('.c-part[data-ref], .c-part', { timeout: 10000 }).catch(() => {});
    let sawOn = false;
    let sawOffAfterOn = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      const lit = await page.locator('.c-led-state.lit, .c-led-state.dim').count() > 0;
      if (lit) {
        if (!sawOn) { sawOn = true; ok(true, 'the MCU drove D13 HIGH — the canvas LED lights from the program'); }
      } else if (sawOn && !sawOffAfterOn) {
        sawOffAfterOn = true;
        ok(true, '…and back LOW — the LED blinks (the full blinky loop)');
      }
      if (sawOn && sawOffAfterOn) break;
      await sleep(120);
    }
    ok(sawOn && sawOffAfterOn, `the blink completes (on ${sawOn ? 'seen' : 'never'}, off ${sawOffAfterOn ? 'seen' : 'never'})`);

    // Stop tidies the worker + the states
    await page.click('.ws-run-toggle');
    await sleep(400);
    ok((await page.locator('.c-led-state').count()) === 0, 'Stop clears the driven states');

    /* ── the same blink renders on the breadboard (§3.15 meets §6) ──────── */
    await page.locator('.view-tab', { hasText: 'Breadboard' }).click();
    await page.waitForSelector('.bb-stage', { timeout: 15000 });
    await page.click('.ws-run-toggle');
    let bbOn = false, bbOff = false;
    const t1 = Date.now();
    while (Date.now() - t1 < 12000) {
      const lit = await page.locator('.bb-led-bloom').count() > 0;
      if (lit && !bbOn) bbOn = true;
      else if (!lit && bbOn && !bbOff) bbOff = true;
      if (bbOn && bbOff) break;
      await sleep(120);
    }
    ok(bbOn && bbOff, 'the breadboard LED blinks too (the MCU drives every view)');
    await page.click('.ws-run-toggle');

    ok(errors.length === 0, 'browser: zero console/page errors across the code path');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P12b harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
