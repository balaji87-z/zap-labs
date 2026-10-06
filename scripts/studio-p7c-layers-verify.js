// P7c acceptance — Layers / Stackup panel (spec §10.13).
// Browser: the dock gains a Layers tab — copper presets 2/4/6 rebuild the
// layer list (state carries over), per-layer visibility hides that layer's
// wires/text on the canvas (data untouched), lock refuses selection/bending,
// the active layer drives the status-bar chip and stamps newly drawn wires,
// shrinking the stack surfaces the orphan warning ("outside the stack" —
// still saved, hidden), and the footer links out to the trace-width bench.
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

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  // Seed: two parts, one net, a wire already on the bottom layer and an
  // unlayered text (counts as top) — gives the rows real object counts.
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P7c layers harness',
    description: 'layers/stackup',
    mode: 'manual',
    design: {
      components: [
        { id: 'c1', type: 'mcu', name: 'MCU', x: 200, y: 200, rotation: 0 },
        { id: 'c2', type: 'led', name: 'LED', x: 420, y: 320, rotation: 0 },
      ],
      nets: [
        { id: 'n1', name: 'SIG', connections: [{ componentId: 'c1', pinId: 'Pin1' }, { componentId: 'c2', pinId: 'Pin1' }] },
      ],
      wires: [{ id: 'w1', points: [300, 500, 560, 500], layer: 'bottom' }],
      texts: [{ id: 't1', x: 320, y: 420, text: 'REV A' }],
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

  const getDesign = () => page.evaluate(async () => {
    const r = await fetch('/api/studio/projects/' + location.pathname.split('/').pop(), { headers: { Accept: 'application/json' } });
    const j = await r.json();
    return j.project ? j.project.design : j;
  });
  const until = async (probe, ms = 5000) => {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < ms) {
      last = await getDesign();
      if (probe(last)) return last;
      await sleep(300);
    }
    return last;
  };
  const rows = () => page.locator('.lyr-row').count();
  const wireCount = () => page.locator('.c-wire-group').count();

  /* ── open the Layers tab ──────────────────────────────────────────────── */
  await page.click('#ptab-layers');
  await page.waitForSelector('.lyr-panel', { timeout: 8000 });
  ok((await rows()) === 3, 'layers: default 2-layer stack shows top/bottom/silk');
  const presetPressed = await page.textContent('.lyr-preset .chip[aria-pressed="true"]');
  ok(presetPressed === '2', `layers: preset 2 active (${presetPressed})`);
  const activeId = await page.textContent('.lyr-active[aria-pressed="true"] .lyr-id');
  ok((activeId || '').trim() === 'top', `layers: default active layer = top (${activeId})`);
  const counts = await page.locator('.lyr-count').allTextContents();
  ok(counts[0] === '1' && counts[1] === '1', `layers: object counts — text→top, wire→bottom (${counts.join('/')})`);

  /* ── visibility hides that layer's objects on the canvas (data intact) ── */
  ok((await wireCount()) === 1, 'baseline: the bottom-layer wire renders');
  await page.locator('.lyr-row').nth(1).locator('.lyr-toggle').first().click();  // hide Bottom copper
  let d = await until((x) => x && x.stackup && x.stackup.layers.some((l) => l.id === 'bottom' && l.visible === false));
  ok(!!(d && d.stackup), 'visibility: bottom hidden persisted into design.stackup');
  ok((await wireCount()) === 0, 'visibility: wire disappears from the canvas');
  ok((await page.locator('.c-text').count()) >= 1, 'visibility: unlayered text (top) still shows');
  await page.locator('.lyr-row').nth(1).locator('.lyr-toggle').first().click();  // show again
  d = await until((x) => x && x.stackup && x.stackup.layers.some((l) => l.id === 'bottom' && l.visible === true));
  ok(!!(d && d.stackup) && (await wireCount()) === 1, 'visibility: toggling back restores wire + persistence');

  /* ── preset 4 rebuilds the stack, carries state over ──────────────────── */
  await page.locator('.lyr-preset .chip', { hasText: '4' }).click();
  d = await until((x) => x && x.stackup && x.stackup.preset === 4);
  ok(!!(d && d.stackup) && d.stackup.preset === 4, 'preset: 4-layer stackup persisted');
  ok((await rows()) === 5, 'preset: rows = top, in1, in2, bottom, silk');
  const ids = await page.locator('.lyr-id').allTextContents();
  ok(ids.join(',') === 'top,in1,in2,bottom,silk', `preset: row order (${ids.join(',')})`);
  ok((await page.locator('.lyr-row').nth(1).locator('.lyr-count').textContent()) === '0',
    'preset: new inner layers start empty');

  /* ── active layer drives the status chip ──────────────────────────────── */
  await page.locator('.lyr-row').nth(1).locator('.lyr-active').click();  // In1
  d = await until((x) => x && x.stackup && x.stackup.active === 'in1');
  ok(!!(d && d.stackup), 'active: in1 persisted as design.stackup.active');
  ok(((await page.textContent('.ws-layer-chip')) || '').trim() === 'in1', 'active: status-bar chip reads in1');

  /* ── newly drawn wire stamps the active layer ─────────────────────────── */
  const stage = await page.locator('.stage-svg').boundingBox();
  ok(!!stage, 'canvas: stage box for drawing');
  const S1 = { x: stage.x + stage.width * 0.25, y: stage.y + stage.height * 0.72 };
  const S2 = { x: S1.x + 140, y: S1.y - 40 };
  await page.mouse.move(stage.x + 400, stage.y + 380);
  await page.keyboard.press('w');
  await sleep(80);
  await page.mouse.click(S1.x, S1.y);
  await page.mouse.click(S2.x, S2.y);
  await page.keyboard.press('Enter');
  await sleep(200);
  d = await until((x) => x && (x.wires || []).length === 2);
  const newWire = d && (d.wires || [])[1];
  ok(!!newWire && newWire.layer === 'in1', `draw: new wire stamped layer in1 (${newWire && newWire.layer})`);
  ok((await wireCount()) === 2, 'draw: both wires visible on the canvas');
  await page.keyboard.press('Escape');

  /* ── shrink to 2 → orphan warning, object kept, hidden ────────────────── */
  await page.locator('.lyr-preset .chip', { hasText: '2' }).click();
  d = await until((x) => x && x.stackup && x.stackup.preset === 2);
  ok(!!(d && d.stackup), 'shrink: back to a 2-layer stackup');
  ok((await rows()) === 3, 'shrink: rows back to top/bottom/silk');
  const warn = await page.locator('.lyr-warn').textContent().catch(() => '');
  ok(/Inner 1/.test(warn || '') && /1 object/.test(warn || ''), `shrink: orphan warning (${(warn || '').trim().slice(0, 70)}…)`);
  ok(!!d && (d.wires || []).length === 2, 'shrink: nothing deleted — both wires still saved');
  ok((await wireCount()) === 1, 'shrink: the in1 wire hides (only bottom-layer wire renders)');
  ok(((await page.textContent('.ws-layer-chip')) || '').trim() === 'top', 'shrink: active falls back to top');

  /* ── lock refuses selection; unlock restores it ───────────────────────── */
  await page.keyboard.press('0');   // fit view so the wire is on screen
  await sleep(300);
  await page.locator('.lyr-row').nth(1).locator('.lyr-toggle').nth(1).click();  // lock Bottom
  d = await until((x) => x && x.stackup && x.stackup.layers.some((l) => l.id === 'bottom' && l.locked === true));
  ok(!!(d && d.stackup), 'lock: bottom layer locked, persisted');
  const mid = await page.evaluate(() => {
    const g = document.querySelector('.stage-svg > g');
    const m = g.getScreenCTM();
    const pt = new DOMPoint(430, 500).matrixTransform(m);
    return { x: pt.x, y: pt.y };
  });
  await page.mouse.click(mid.x, mid.y);
  await sleep(250);
  ok((await page.locator('.c-wire-group.sel').count()) === 0, 'lock: clicking the wire selects nothing');
  await page.locator('.lyr-row').nth(1).locator('.lyr-toggle').nth(1).click();  // unlock
  d = await until((x) => x && x.stackup && x.stackup.layers.some((l) => l.id === 'bottom' && l.locked === false));
  ok(!!(d && d.stackup), 'unlock: bottom layer editable again');
  await page.mouse.click(mid.x, mid.y);
  await sleep(250);
  ok((await page.locator('.c-wire-group.sel').count()) === 1, 'unlock: the wire selects again');
  ok((await page.locator('.c-bend').count()) >= 2, 'unlock: bend handles render on selection');

  /* ── impedance link out to the bench ──────────────────────────────────── */
  const href = await page.getAttribute('.lyr-link', 'href');
  ok(/\/tools\/trace-width\.html$/.test(href || ''), `link: trace width & impedance → ${href}`);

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
