// P7 acceptance — 3D turntable + Undo/Redo.
// Browser: the 3D tab lazy-loads its chunk and raises the board as an
// extruded slab (shadow, four side walls, top, family-coloured part prisms
// with copper pads) — dragging orbits it (data-yaw changes), the caption
// counts parts. Undo/Redo: a pad drag pushes a history snapshot, ⌘Z walks
// it back (design.pcb gone from the API) and ⇧⌘Z walks forward again
// (restored); the shortcuts sheet documents both. Harness boards are
// prefix-scoped and always deleted.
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

  const seed = await req('POST', '/api/studio/projects', {
    name: 'P7 3d-undo harness',
    description: '3d + undo/redo',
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

  const getDesign = () => page.evaluate(async () => {
    const r = await fetch('/api/studio/projects/' + location.pathname.split('/').pop(), { headers: { Accept: 'application/json' } });
    const j = await r.json();
    return j.project ? j.project.design : j;
  });
  const hasPcb = (d) => !!(d && d.pcb && Object.keys(d.pcb).length);
  const until = async (probe, want, ms = 5000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (probe(await getDesign()) === want) return true;
      await sleep(300);
    }
    return false;
  };

  // ── Undo/Redo ────────────────────────────────────────────────────────────
  await page.locator('.view-tab', { hasText: 'PCB' }).click();
  await page.waitForSelector('.pcb-stage', { timeout: 10000 });
  await sleep(600);

  const pad = page.locator('.pcb-pad').first();
  const pb = await pad.boundingBox();
  ok(!!pb, 'undo setup: pad present on PCB stage');
  if (pb) {
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await page.mouse.down();
    await page.mouse.move(pb.x + pb.width / 2 + 80, pb.y + pb.height / 2 + 60, { steps: 10 });
    await page.mouse.up();
  }
  ok(await until(hasPcb, true), 'edit: pad drag persists design.pcb (history step pushed)');

  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Control+z');
  ok(await until(hasPcb, false), 'undo (⌘Z): history walks back — design.pcb reverted on the API');

  await page.keyboard.press('Control+Shift+z');
  ok(await until(hasPcb, true), 'redo (⇧⌘Z): history walks forward — design.pcb restored on the API');

  // Shortcuts sheet documents the pair.
  await page.keyboard.press('?');
  const sheet = page.locator('.dialog, [role="dialog"]').last();
  await sheet.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  const sheetText = await sheet.textContent().catch(() => '');
  ok(!!sheetText && /⌘Z \/ ⇧⌘Z/.test(sheetText), 'shortcuts sheet lists ⌘Z / ⇧⌘Z');
  await page.keyboard.press('Escape');
  await sleep(300);

  // ── 3D turntable ─────────────────────────────────────────────────────────
  await page.locator('.view-tab', { hasText: '3D' }).click();
  await page.waitForSelector('.three-stage', { timeout: 10000 });
  await sleep(700);
  ok((await page.locator('.p3d-top').count()) === 1, '3D: board slab top face');
  ok((await page.locator('.p3d-face').count()) >= 4, '3D: side walls');
  ok((await page.locator('.p3d-shadow').count()) === 1, '3D: drop shadow');
  ok((await page.locator('.p3d-part').count()) === 2, '3D: two part prisms');
  ok((await page.locator('.p3d-pad').count()) >= 2, '3D: copper pads on parts');
  const caption = await page.locator('.pcb-ref').textContent();
  ok(/2 parts/.test(caption || ''), `3D: caption counts parts (${caption})`);

  const yaw0 = await page.getAttribute('.three-stage', 'data-yaw');
  const stage = await page.locator('.three-stage').boundingBox();
  if (stage) {
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width / 2 + 130, stage.y + stage.height / 2, { steps: 12 });
    await page.mouse.up();
  }
  await sleep(400);
  const yaw1 = await page.getAttribute('.three-stage', 'data-yaw');
  ok(!!yaw0 && !!yaw1 && yaw0 !== yaw1, `3D: drag orbits the board (${yaw0} → ${yaw1})`);

  // ── Back to schematic ────────────────────────────────────────────────────
  await page.locator('.view-tab', { hasText: 'Schematic' }).click();
  await sleep(600);
  ok((await page.locator('.stage').count()) === 1, 'switch back: schematic stage remounts');
  ok((await page.locator('.c-wire-group, .c-part').count()) >= 2, 'switch back: schematic content intact');

  ok(errors.length === 0, 'no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  // ── Cleanup ──────────────────────────────────────────────────────────────
  const del = await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
  const gone = await req('GET', `/api/studio/projects/${id}`, null, cookie);
  const cleaned = del.status < 300 && gone.status >= 400;
  ok(cleaned, `cleanup: harness board deleted (${del.status}/${gone.status})`);
  if (!cleaned) {
    await req('DELETE', `/api/studio/projects/${id}`, null, cookie);   // one retry for rate-limit races
    const again = await req('GET', `/api/studio/projects/${id}`, null, cookie);
    if (again.status >= 400) console.log('  · cleanup retry succeeded');
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
