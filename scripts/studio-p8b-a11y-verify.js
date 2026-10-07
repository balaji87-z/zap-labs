// P8b acceptance — a11y (spec §14 + canvas §10.20).
// Browser: the canvas text summary (live counts + selection) is wired into
// the stage's aria-describedby and follows selection; the stage and the
// objects search input both show a real :focus-visible ring (the search
// input used to strip it entirely); finished design-check counts announce
// politely; the agent conversation is a live region; and the app-wide
// reduced-motion floor collapses transitions to an instant step while the
// default keeps them moving. Harness boards are prefix-scoped and always
// deleted.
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

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  // 2 parts + 1 net + one thin trace (0.1 < 0.2 default floor → a warning).
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P8b A11y harness', description: 'a11y pass', mode: 'manual',
    design: {
      components: [
        { id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603' },
        { id: 'ca', type: 'capacitor', name: 'C?', x: 200, y: 260, value: '100n', footprint: '0603' },
      ],
      nets: [{ id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] }],
      wires: [{ id: 'w1', points: [300, 500, 560, 500], net: 'SIG', width: '0.1' }],
      texts: [],
    },
  }, cookie);
  const id = (JSON.parse(seed.text || '{}').project || {}).id;
  ok(!!id, `board seeded (${seed.status})`);
  if (!id) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.stage-svg', { timeout: 15000 });

  /* ── §10.20 text summary: describedby + live counts ────────────────────── */
  const desc = (await page.getAttribute('.stage-svg', 'aria-describedby')) || '';
  ok(desc.includes('ws-canvas-help') && desc.includes('ws-canvas-summary'),
    `stage describes help + summary (${desc})`);
  const sumOk = await page.waitForFunction(() => {
    const el = document.getElementById('ws-canvas-summary');
    return el && el.textContent === 'Canvas: 2 parts, 1 net, 1 wire — nothing selected';
  }, null, { timeout: 8000 }).then(() => true).catch(() => false);
  ok(sumOk, 'summary states the board counts and empty selection');

  /* ── summary follows selection (Objects tree → canvas cross-probe) ────── */
  await page.click('#ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 5000 });
  await page.locator('.obj-row[data-kind="parts"]:has(.obj-name:text-is("R1"))').click();
  const selOk = await page.waitForFunction(() => {
    const el = document.getElementById('ws-canvas-summary');
    return el && el.textContent === 'Canvas: 2 parts, 1 net, 1 wire — 1 selected: R1';
  }, null, { timeout: 5000 }).then(() => true).catch(() => false);
  ok(selOk, 'summary announces the selection (1 selected: R1)');

  /* ── :focus-visible rings — stage via real Tab walk, search input direct ─ */
  let reachedStage = false;
  for (let i = 0; i < 60 && !reachedStage; i++) {
    await page.keyboard.press('Tab');
    reachedStage = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('stage-svg'));
  }
  ok(reachedStage, 'stage-svg is reachable by Tab');
  const ring = await page.evaluate(() => {
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    return { fv: el.matches(':focus-visible'), style: cs.outlineStyle, width: cs.outlineWidth };
  });
  ok(ring.fv && ring.style === 'solid' && parseFloat(ring.width) >= 2,
    `stage shows a 2px focus-visible ring (${ring.style} ${ring.width})`);

  await page.focus('.obj-search-input');
  const searchRing = await page.evaluate(() => {
    const el = document.querySelector('.obj-search-input');
    const cs = getComputedStyle(el);
    return { fv: el.matches(':focus-visible'), style: cs.outlineStyle, width: cs.outlineWidth };
  });
  ok(searchRing.fv && searchRing.style === 'solid' && parseFloat(searchRing.width) >= 2,
    `objects search input shows its ring back (${searchRing.style} ${searchRing.width})`);

  /* ── checks: finished counts announce politely ────────────────────────── */
  await page.click('button[aria-label^="Design check status"]');
  await page.waitForSelector('.checkspanel', { timeout: 5000 });
  const runBtn = page.locator('.checkspanel button', { hasText: 'Run checks' });
  if (await runBtn.count()) await runBtn.click();
  const countsOk = await page.waitForFunction(() =>
    [...document.querySelectorAll('.checkspanel [role="status"]')]
      .some((el) => /^Design checks: \d+ errors?, \d+ warnings?, \d+ infos?\./.test((el.textContent || '').trim())),
  null, { timeout: 12000 }).then(() => true).catch(() => false);
  ok(countsOk, 'finished check counts announce via role=status');

  /* ── save chip + agent conversation are live regions ──────────────────── */
  ok((await page.locator('.chip-save[aria-live="polite"]').count()) === 1,
    'save status chip is a polite live region');
  if (await page.locator('.dock-left.rail').count()) {
    await page.click('button[aria-label="Expand agent dock"]');
  }
  // The conversation scroller only exists once a turn starts — use the empty
  // state's own try-prompt to open one, then assert it's a live region.
  await page.waitForSelector('.agentdock-empty', { timeout: 5000 });
  await page.locator('.agentdock-empty button.linklike', { hasText: 'Add an LED' }).click();
  await page.waitForSelector('.agentdock-scroll[aria-live="polite"][aria-label="Agent conversation"]', { timeout: 5000 });
  ok(true, 'agent conversation is a polite live region');

  /* ── reduced-motion floor: instant under reduce, moving by default ────── */
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await sleep(150);
  const reduced = await page.evaluate(() => getComputedStyle(document.querySelector('.panel-tab')).transitionDuration);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await sleep(150);
  const normal = await page.evaluate(() => getComputedStyle(document.querySelector('.panel-tab')).transitionDuration);
  const secs = (s) => parseFloat(s) || 0;
  ok(secs(reduced) < 0.02, `reduced-motion collapses transitions (${reduced})`);
  ok(secs(normal) > 0.05, `default keeps them (${normal})`);

  ok(errors.length === 0, 'no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  /* ── cleanup ──────────────────────────────────────────────────────────── */
  const del = await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
  const gone = await req('GET', `/api/studio/projects/${id}`, null, cookie);
  const cleaned = del.status < 300 && gone.status >= 400;
  ok(cleaned, `cleanup: harness board deleted (${del.status}/${gone.status})`);
  if (!cleaned) await req('DELETE', `/api/studio/projects/${id}`, null, cookie);

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
