// P10c acceptance — the Run lifecycle + solved part states (plan §5.1/§3.2/
// §5.3/§5.3.1; Phase 2's UX half). The plan's own done-when: "button→LED
// circuit lights/unlights on press; LED w/o resistor shows burn flow". The
// button is a live control while Running (§5.2 — the saved design untouched);
// the LED renders its bloom from the solved current; the fault banner speaks
// §5.3.1's sentence with the honest number and hands off to the agent; the
// selected wire pins a probe chip; the sim clock ticks; Stop freezes. Harness
// boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p10c-${Date.now()}`;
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

// 5V ── R1(330) ── MID ── SW ── LED_A ── D1(red) ── GND: the button gates the LED.
const buttonLed = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 160, y: 60 },   // §5.3.1's own suggestion → 20 mA → lit
    { id: 'sw1', type: 'button', name: 'Start Button', value: '', x: 260, y: 60 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 360, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }] },
    { id: 'leda', name: 'LED_A', connections: [{ componentId: 'sw1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [{ id: 'w1', points: [100, 30, 130, 30], net: 'vcc', layer: 'top' }],   // probe target (VCC)
  texts: [],
};

// LED straight across the rail — no resistor (§5.3.1 burn flow).
const noResistor = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 200, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'led1', pinId: 'Anode' }] },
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

  const mk = async (name, design) => {
    const r = await req('POST', '/api/studio/projects', { name, mode: 'manual', design }, cookie);
    return r.json()?.project?.id;
  };
  const boardId = await mk(`${PREFIX} button-led`, buttonLed);
  const burnId = await mk(`${PREFIX} no-resistor`, noResistor);
  ok(!!boardId && !!burnId, `boards created (${(boardId || '').slice(0, 8)}…, ${(burnId || '').slice(0, 8)}…)`);
  if (!boardId || !burnId) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  try {
    /* ── the Run lifecycle on the button→LED board ──────────────────────── */
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-run-toggle', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    ok(await page.locator('.ws-run-toggle').innerText() === '▶ Run', 'the topbar carries ▶ Run (copper)');

    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-sim-clock', { timeout: 8000 });
    ok((await page.locator('.ws-run-toggle').innerText()) === '■ Stop', 'Run flips to ■ Stop');
    ok((await page.locator('.ws-sim-live').innerText()).includes('Running · 1×'), 'status chip: Running · 1×');

    // the sim clock ticks
    await sleep(2300);
    const clock = await page.locator('.ws-sim-clock').innerText();
    ok(/^00:0[2-9]/.test(clock.trim()), `sim clock ticks (reads ${clock.trim()})`);

    // the button at rest: the LED is off — no state overlay
    ok((await page.locator('.c-led-state').count()) === 0, 'button at rest → the LED is off (no bloom)');

    /* ── THE DONE-WHEN: press → lights; press again → unlights ──────────── */
    await page.locator('.c-part[aria-label*="Start Button"]').click();
    await page.waitForSelector('.c-led-state.lit', { timeout: 8000 });
    ok(true, 'press → the LED lights (bloom renders from the solved current)');
    const pressed = await req('GET', `/api/studio/projects/${boardId}`, null, cookie);
    ok(pressed.json()?.project?.design?.components?.find((c) => c.id === 'sw1')?.value === '',
      'the press never touches the saved design (§5.2 controls are transient)');

    await page.locator('.c-part[aria-label*="Start Button"]').click();
    await page.waitForSelector('.c-led-state', { state: 'detached', timeout: 8000 });
    ok(true, 'press again → unlights');

    /* ── the probe (§5.3): the selected wire pins its solved voltage ────── */
    await page.locator('.c-part[aria-label*="Start Button"]').click();   // light it again
    await page.waitForSelector('.c-led-state.lit', { timeout: 8000 });
    await page.locator('.c-wire-group').first().click();
    await page.waitForSelector('.c-probe', { timeout: 8000 });
    const probeTxt = await page.locator('.c-probe-text').textContent() ?? '';
    ok(/VCC|MID|LED_A|GND/.test(probeTxt) && /V/.test(probeTxt), `probe chip pins a net voltage ("${probeTxt.trim()}")`);

    /* ── Stop freezes: states clear, clock stops ────────────────────────── */
    await page.click('.ws-run-toggle');
    await sleep(300);
    ok((await page.locator('.c-led-state').count()) === 0 && (await page.locator('.c-probe').count()) === 0,
      'Stop clears the states and the probe');
    ok((await page.locator('.ws-run-toggle').innerText()) === '▶ Run', 'Stop returns to ▶ Run');

    /* ── §5.3.1: LED w/o resistor shows the burn flow ───────────────────── */
    await page.goto(`${BASE}/app/p/${burnId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-run-toggle', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    await sleep(400);
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-banner-fault', { timeout: 15000 });
    const faultTxt = await page.locator('.ws-banner-fault').innerText();
    ok(/D1 would burn: (?:\d+ mA|>[\d.e+]+ A) \(limit 20 mA\)/.test(faultTxt), `the fault banner speaks §5.3.1 ("${faultTxt.split('.')[0]}…")`);
    ok(/≥ \d+ Ω/.test(faultTxt), 'the banner suggests a real resistor value');
    await page.waitForSelector('.c-led-state.overcurrent', { timeout: 8000 });
    ok(true, 'the LED renders its overcurrent state');

    // Fix with agent → the dock opens with the hand-off
    await page.locator('.ws-banner-fault .btn-soft').click();
    await sleep(600);
    ok(await page.locator('.dock-left').isVisible(), 'Fix with agent opens the agent dock');

    // Ignore once → the banner dismisses
    await page.locator('.ws-banner-fault .btn-ghost:has-text("Ignore once")').first().click();
    await page.waitForSelector('.ws-banner-fault', { state: 'detached', timeout: 8000 });
    ok(true, 'Ignore once dismisses the banner');

    ok(errors.length === 0, 'browser: zero console/page errors across the run lifecycle');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P10c harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
