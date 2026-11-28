/* P7 harness — PCB view: tab switching, footprint render, routed copper, pad drag persistence. */
const { chromium } = require('/home/Kavinharish/zap-labs/node_modules/playwright');
const http = require('http');
const BASE = 'http://studio.zaplabs.me:3000';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (c, label) => { console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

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

  // Seed a board with two parts joined by one net (real design payload).
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P7 pcb harness',
    description: 'pcb view',
    mode: 'manual',
    design: {
      components: [
        { id: 'c1', type: 'mcu', name: 'MCU', x: 200, y: 200, rotation: 0 },
        { id: 'c2', type: 'led', name: 'LED', x: 420, y: 320, rotation: 0 },
      ],
      nets: [
        { id: 'n1', name: 'SIG', connections: [{ componentId: 'c1', pinId: 'Pin1' }, { componentId: 'c2', pinId: 'Pin1' }] },
      ],
    },
  }, cookie);
  const seedBody = JSON.parse(seed.text || '{}');
  const id = seedBody.project && seedBody.project.id;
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
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await sleep(800);

  // Tab enables once design data exists; click PCB.
  const pcbBtn = page.locator('.view-tab', { hasText: 'PCB' });
  ok(!(await pcbBtn.isDisabled()), 'PCB tab enabled with design data');
  await pcbBtn.click();
  await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 10000 });
  await page.waitForFunction(() => /^\d+\/\d+$/.test(document.querySelector('.pcb-stage[data-routed]').getAttribute('data-routed')), null, { timeout: 15000 });
  ok((await page.locator('.pcb-body').count()) === 2, 'PCB: two footprint bodies');
  ok((await page.locator('.pcb-pad').count()) >= 2, 'PCB: pads rendered');
  // The SIG net is routed as copper (P18); a dashed line would mean it was left unrouted.
  ok((await page.getAttribute('.pcb-stage', 'data-routed')) === '1/1' && (await page.locator('.pcb-copper').count()) >= 1
    && (await page.locator('.pcb-rat').count()) === 0, 'PCB: the SIG net is routed copper, nothing left dashed');
  ok((await page.locator('.pcb-outline').count()) === 1, 'PCB: board outline');
  const tabActive = await page.getAttribute('.view-tab.view-tab-active', 'aria-selected');
  ok(tabActive === 'true', 'PCB: tab is active/selected');

  // Drag a pad → placement persists to design.pcb.
  const pad = page.locator('.pcb-pad').first();
  const pb = await pad.boundingBox();
  ok(!!pb, 'PCB: pad bounding box');
  if (pb) {
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await page.mouse.down();
    await page.mouse.move(pb.x + pb.width / 2 + 80, pb.y + pb.height / 2 + 60, { steps: 10 });
    await page.mouse.up();
    await sleep(900);
    const saved = await page.evaluate(async () => {
      const r = await fetch('/api/studio/projects/' + location.pathname.split('/').pop(), { headers: { Accept: 'application/json' } });
      const j = await r.json();
      return j.project ? j.project.design : j;
    });
    const pcbSaved = saved && saved.pcb && Object.keys(saved.pcb).length > 0;
    ok(!!pcbSaved, 'PCB: pad placement persisted into design.pcb');
  }

  // Back to schematic — still renders after tab swap.
  await page.locator('.view-tab', { hasText: 'Schematic' }).click();
  await sleep(500);
  ok((await page.locator('.stage').count()) === 1, 'switch back: schematic stage remounts');
  ok((await page.locator('.c-wire-group, .c-part').count()) >= 2, 'switch back: schematic content intact');

  ok(errors.length === 0, 'no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();
  console.log(fail ? `FAIL (${fail})` : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
