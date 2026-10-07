// P7f acceptance — Simulation §10.14 (basic).
// Browser: the project menu opens the Simulation dialog — analysis setup
// (DC/AC/Transient + temperature) buffers locally, rejects junk with an
// inline alert and saves as ONE undoable write to design.meta.simulation
// (round-trips through a reopen), model coverage counts only what the
// parts actually link (missing parts get a chip and an agent hand-off
// that names just them), and the netlist is a deterministic derivation of
// the design's own nets with a text export. The Inspector's Simulation
// section gains an "Open simulation…" entry. No result is ever invented —
// readiness and connectivity only here (P7f scope); the DC operating point
// itself landed in P9b (canvas/solver.ts) and has its own harness.
// Harness boards are prefix-scoped and always deleted.
const http = require('http');
const fs = require('fs');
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

  // Seed: two modelled parts + one bare MCU, two nets with members + classes.
  // refdesMap (y→x order) assigns R1 (200,200), U1 (420,200), C1 (200,260).
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P7f Sim harness',
    description: 'simulation basic',
    mode: 'manual',
    design: {
      components: [
        { id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603', simModel: 'EXT_R' },
        { id: 'uc', type: 'mcu', name: 'U?', x: 420, y: 200, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
        { id: 'ca', type: 'capacitor', name: 'C?', x: 200, y: 260, value: '100n', footprint: '0603', simModel: 'EXT_C' },
      ],
      nets: [
        { id: 'n1', name: 'SIG', netClass: 'HV', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
        { id: 'n2', name: 'VCC', netClass: 'power', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
      ],
      wires: [],
    },
  }, cookie);
  const seedBody = JSON.parse(seed.text || '{}');
  const id = seedBody.project && seedBody.project.id;
  ok(!!id, `board seeded (${seed.status})`);
  if (!id) process.exit(1);
  const getDesign = async () => {
    const r = await req('GET', `/api/studio/projects/${id}`, null, cookie);
    return (JSON.parse(r.text || '{}').project || {}).design || {};
  };

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await sleep(800);

  /* ── project menu → Simulation… ───────────────────────────────────────── */
  await page.click('button[aria-label="Project menu"]');
  await page.waitForSelector('.ovm-menu', { timeout: 4000 });
  const items = await page.locator('.ovm-menu .ovm-item').allTextContents();
  ok(items.some((t) => t.includes('Simulation…')), `menu carries Simulation… (${items.length} items)`);
  await page.locator('.ovm-menu .ovm-item', { hasText: 'Simulation…' }).click();
  await page.waitForSelector('.sim-panel', { timeout: 5000 });
  ok(true, 'Simulation dialog opens from the project menu');

  /* ── setup defaults + junk rejection ──────────────────────────────────── */
  ok((await page.inputValue('.sim-analysis')) === 'DC' && (await page.inputValue('.sim-temp')) === '27',
    'setup defaults to DC / 27 °C');
  await page.fill('.sim-temp', 'abc');
  await page.click('.sim-save');
  await sleep(150);
  ok((await page.locator('.sim-err').count()) === 1 && (await page.locator('.sim-panel').count()) === 1,
    'junk temperature blocks the save with an inline alert');
  await page.fill('.sim-temp', '50');
  await page.selectOption('.sim-analysis', 'Transient');
  await page.click('.sim-save');
  await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
  ok(true, 'Save setup closes the dialog');

  /* ── persisted as ONE meta write (poll — the PATCH lands async) ───────── */
  let d = {};
  for (let i = 0; i < 12; i++) {
    d = await getDesign();
    if (d.meta && d.meta.simulation && d.meta.simulation.analysis === 'Transient') break;
    await sleep(250);
  }
  ok(d.meta && d.meta.simulation && d.meta.simulation.analysis === 'Transient'
    && d.meta.simulation.temp === '50' && d.meta.rules === undefined,
    `setup persisted to meta.simulation (${JSON.stringify(d.meta && d.meta.simulation)})`);

  /* ── reopen: round-trip + coverage + netlist ──────────────────────────── */
  await page.click('button[aria-label="Project menu"]');
  await page.waitForSelector('.ovm-menu', { timeout: 4000 });
  await page.locator('.ovm-menu .ovm-item', { hasText: 'Simulation…' }).click();
  await page.waitForSelector('.sim-panel', { timeout: 5000 });
  ok((await page.inputValue('.sim-analysis')) === 'Transient' && (await page.inputValue('.sim-temp')) === '50',
    'saved values round-trip into the dialog');

  const cov = (await page.textContent('.sim-cov-chip')) || '';
  ok(cov === '2 of 3 parts have simulation models', `coverage chip counts only linked models (${cov})`);
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.sim-row')].map((li) => ({
      ref: li.querySelector('.sim-ref')?.textContent || '',
      model: li.querySelector('.sim-model')?.textContent || '',
      missing: !!li.querySelector('.sim-model-missing'),
    })));
  ok(rows.map((r) => r.ref).join('|') === 'C1|R1|U1', `coverage rows natural-sorted (${rows.map((r) => r.ref).join('|')})`);
  ok(rows[0].model === 'EXT_C' && rows[1].model === 'EXT_R' && rows[2].missing && rows[2].ref === 'U1',
    'linked models show their id; the bare MCU carries a missing chip');

  const nl = (await page.textContent('.sim-netlist')) || '';
  ok(nl.includes('* P7f Sim harness — connectivity netlist (basic)') && nl.includes('* 3 parts · 2 nets'),
    'netlist header derives counts from the design');
  ok(nl.includes('comp R1 resistor 10k 0603 model=EXT_R')
    && nl.includes('comp U1 mcu ESP32-WROOM-32 MODULE')
    && !/comp U1 [^\n]*model=/.test(nl),
    'comp lines carry type/value/footprint and only linked models');
  ok(nl.includes('net SIG (HV): R1.2, U1.Pin1') && nl.includes('net VCC (power): R1.1, C1.1'),
    'net lines name members as Ref.pin with their class');

  /* ── netlist export ───────────────────────────────────────────────────── */
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.click('.sim-export'),
  ]);
  const fname = dl.suggestedFilename();
  const text = fs.readFileSync(await dl.path(), 'utf8');
  ok(fname === 'p7f-sim-harness.net', `netlist filename slugifies the project (${fname})`);
  ok(text === nl, 'exported file matches the preview exactly');

  /* ── Fill missing with agent ──────────────────────────────────────────── */
  ok(await page.locator('.sim-fix').isEnabled(), 'Fill missing with agent is enabled while parts lack models');
  await page.click('.sim-fix');
  await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
  ok((await page.locator('.dock-left:not(.rail)').count()) === 1, 'hand-off closes the dialog and expands the agent dock');
  const promptOk = await page.waitForFunction(() => {
    const b = [...document.querySelectorAll('.agent-bubble.user')].map((e) => e.textContent || '');
    const last = b[b.length - 1] || '';
    return last.includes('simModel') && last.includes('- U1 mcu') && !last.includes('R1') && !last.includes('C1');
  }, null, { timeout: 8000 }).then(() => true).catch(() => false);
  ok(promptOk, 'agent prompt names only the unmodelled part (U1)');

  /* ── Inspector entry: Open simulation… ────────────────────────────────── */
  await page.click('#ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 5000 });
  if (await page.locator('.insp-wrap').isHidden()) await page.click('.panel-insp-toggle');
  const secOpen = await page.getAttribute('.insp-sec[data-sec="simulation"] .insp-sec-head', 'aria-expanded');
  if (secOpen !== 'true') await page.locator('.insp-sec[data-sec="simulation"] .insp-sec-head').click();
  await page.waitForSelector('.insp-sec[data-sec="simulation"] .insp-sec-body button:has-text("Open simulation…")', { timeout: 5000 });
  ok(true, 'Inspector Simulation section carries Open simulation…');
  await page.locator('.insp-sec[data-sec="simulation"] .insp-sec-body button', { hasText: 'Open simulation…' }).click();
  await page.waitForSelector('.sim-panel', { timeout: 5000 });
  ok((await page.locator('.sim-cov-chip').count()) === 1, 'Inspector entry opens the same dialog');
  await page.click('button[aria-label="Close dialog"]');
  await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
  ok(true, 'dialog closes via its close button');

  ok(errors.length === 0, 'no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  /* ── cleanup ──────────────────────────────────────────────────────────── */
  const del = await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
  const gone = await req('GET', `/api/studio/projects/${id}`, null, cookie);
  const cleaned = del.status < 300 && gone.status >= 400;
  ok(cleaned, `cleanup: harness board deleted (${del.status}/${gone.status})`);
  if (!cleaned) {
    await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
    const again = await req('GET', `/api/studio/projects/${id}`, null, cookie);
    if (again.status >= 400) console.log('  · cleanup retry succeeded');
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
