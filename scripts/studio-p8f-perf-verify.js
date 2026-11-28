// P8f acceptance — perf budgets (§14) + the worker layout pass.
// Static: the app entry bundle stays ≤120 kB gz (dist/index.html scripts).
// Browser: the worst sampled marketing page ships <180 kB gz of JS (home,
// docs, journal, tools, contact — measured from real resource entries, not
// the corpus nobody downloads whole); home LCP <2.5s and CLS <0.05 via
// buffered PerformanceObservers. Browser (heavy board): a board with Σ p² ≥
// 500k chaining AND ≥1000 objects opens to the canvas summary fast, still
// reports the degraded-large chip, routes the copper in the layout worker
// (window.__zsLayout.mode === 'worker'; since P18 every board is routed
// there), draws every connection as copper, selects an object quickly, and a
// Worker-less page falls back to routing on the page with the copper still
// drawn. Zero console errors; harness boards are prefix-scoped and always
// deleted.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const ROOT = '/var/labsstorage/home/Kavinharish/zap-labs';
const BASE = 'http://studio.zaplabs.me:3000';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const FAT = 750;                       // one net this fat → Σ p² = 562,508 ≥ 500k
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: 'studio.zaplabs.me', ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

const gz = (p) => zlib.gzipSync(fs.readFileSync(p)).length;

(async () => {
  /* ── budgets (static, the committed artifacts) ─────────────────────────── */
  const distHtml = fs.readFileSync(path.join(ROOT, 'studio/app/dist/index.html'), 'utf8');
  const scripts = [...distHtml.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  // srcs are absolute under the /app/ base — map them back into dist/.
  const entryBytes = scripts.reduce((t, s) => t + gz(path.join(ROOT, 'studio/app/dist', s.replace(/^\/?app\//, ''))), 0);
  ok(scripts.length >= 1 && entryBytes <= 120 * 1024,
    `app entry bundle ${(entryBytes / 1024).toFixed(2)} kB gz ≤ 120 (${scripts.join(', ')})`);

  /* ── LCP / CLS on home ─────────────────────────────────────────────────── */
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(BASE + '/', { waitUntil: 'load' });
  const lcp = await page.evaluate(() => new Promise((res) => {
    try {
      const po = new PerformanceObserver((list) => {
        const es = list.getEntries();
        if (es.length) res(es[es.length - 1].startTime);
      });
      po.observe({ type: 'largest-contentful-paint', buffered: true });
    } catch (e) { res(-1); }
    setTimeout(() => res(-1), 3000);
  }));
  ok(lcp > 0 && lcp < 2500, `home LCP ${lcp < 0 ? 'no entry' : lcp.toFixed(0) + 'ms'} < 2500ms`);

  const cls = await page.evaluate(() => new Promise((res) => {
    let sum = 0;
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) sum += e.value;
      });
      po.observe({ type: 'layout-shift', buffered: true });
      setTimeout(() => { po.disconnect(); res(sum); }, 1200);
    } catch (e) { res(-1); }
  }));
  ok(cls >= 0 && cls < 0.05, `home CLS ${cls < 0 ? 'no observer' : cls.toFixed(4)} < 0.05`);

  /* ── site JS budget: what a page ACTUALLY ships (real resource entries) ── */
  const sample = ['/', '/docs', '/journal', '/tools', '/contact'];
  const jsOn = () => page.evaluate(() => performance.getEntriesByType('resource')
    .filter((r) => /\.m?js(\?|$)/.test(r.name))
    .reduce((t, r) => t + (r.encodedBodySize || 0), 0));
  let worst = { url: '/', bytes: await jsOn() };
  for (const p of sample.slice(1)) {
    await page.goto(BASE + p, { waitUntil: 'load' });
    await sleep(250);
    const bytes = await jsOn();
    if (bytes > worst.bytes) worst = { url: p, bytes };
  }
  ok(worst.bytes > 0 && worst.bytes < 180 * 1024,
    `worst sampled page ships ${(worst.bytes / 1024).toFixed(1)} kB gz JS (${worst.url} of ${sample.length}) < 180`);

  /* ── seed: one board that is BOTH heavy-chained and degraded-large ─────── */
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  const comps = [
    { id: 'ri', type: 'resistor', name: 'R1', x: 200, y: 200, value: '10k', footprint: '0603' },
    { id: 'uc', type: 'mcu', name: 'U1', x: 420, y: 200, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
    { id: 'ca', type: 'capacitor', name: 'C1', x: 200, y: 260, value: '100n', footprint: '0603' },
  ];
  const fatConns = Array.from({ length: FAT }, (_, i) => ({ componentId: ['ri', 'uc', 'ca'][i % 3], pinId: 'G' + i }));
  const wires = Array.from({ length: 1000 }, (_, i) => ({
    id: `w${i}`,
    points: [100 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8, 116 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8],
  }));
  const heavyDesign = {
    components: comps,
    nets: [
      { id: 'nfat', name: 'GND', connections: fatConns },
      { id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
      { id: 'n2', name: 'VCC', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
    ],
    wires, texts: [],
  };
  const cost = FAT * FAT + 4 + 4;
  const objects = comps.length + 3 + wires.length;
  ok(cost >= 500_000 && objects >= 1000, `heavy+large board: Σ p² = ${cost.toLocaleString('en-US')} ≥ 500k, ${objects} objects ≥ 1000`);

  const heavy = await req('POST', '/api/studio/projects', {
    name: 'P8f Perf harness', description: 'worker layout + latency', mode: 'manual', design: heavyDesign,
  }, cookie);
  const heavyId = (JSON.parse(heavy.text || '{}').project || {}).id;
  ok(!!heavyId, `heavy board seeded (${heavy.status})`);
  const small = await req('POST', '/api/studio/projects', {
    name: 'P8f Small harness', description: 'sync path', mode: 'manual',
    design: {
      components: comps,
      nets: [
        { id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
        { id: 'n2', name: 'VCC', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
      ],
      wires: wires.slice(0, 2), texts: [],
    },
  }, cookie);
  const smallId = (JSON.parse(small.text || '{}').project || {}).id;
  ok(!!smallId, `small board seeded (${small.status})`);
  if (!heavyId || !smallId) process.exit(1);

  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);

  /* ── large-board latency + the worker path ─────────────────────────────── */
  const t0 = Date.now();
  await page.goto(`${BASE}/app/p/${heavyId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#ws-canvas-summary', { timeout: 15000 });
  const openMs = Date.now() - t0;
  ok(openMs < 5000, `large board reaches the canvas summary in ${openMs}ms < 5000ms`);

  const chip = ((await page.textContent('.ws-degraded')) || '').trim();
  ok(chip === `Large board · ${objects.toLocaleString('en-US')} objects — effects reduced`,
    `degraded chip counts every object (${chip || 'missing'})`);

  /* Selection latency — schematic view owns the live summary (sRGB cross-probe). */
  await page.click('#ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 5000 });
  const t2 = Date.now();
  await page.locator('.obj-row[data-kind="parts"]:has(.obj-name:text-is("R1"))').click();
  const selOk = await page.waitForFunction(() => {
    const el = document.getElementById('ws-canvas-summary');
    return el && el.textContent && el.textContent.includes('1 selected');
  }, null, { timeout: 3000 }).then(() => true).catch(() => false);
  const selMs = Date.now() - t2;
  ok(selOk && selMs < 800, `selection responds in ${selMs}ms < 800ms (${selOk ? 'summary updated' : 'summary never updated'})`);

  const t1 = Date.now();
  await page.locator('.view-tab', { hasText: 'PCB' }).click();
  await page.waitForSelector('.pcb-copper', { timeout: 15000 });
  const pcbMs = Date.now() - t1;
  ok(pcbMs < 4000, `PCB tab draws worker copper in ${pcbMs}ms < 4000ms`);

  const layout = await page.evaluate(() => window.__zsLayout || null);
  ok(!!layout && layout.mode === 'worker', `routing ran off the main thread (mode=${layout && layout.mode})`);
  ok(!!layout && layout.cost >= 500_000 && layout.computes >= 1,
    `worker saw the heavy cost (cost=${layout && layout.cost.toLocaleString('en-US')}, computes=${layout && layout.computes}, ms=${layout && layout.ms.toFixed(1)})`);

  // One fat net of FAT pins is FAT - 1 connections, plus the two small nets.
  const drawn = () => ({
    routed: document.querySelector('.pcb-stage').getAttribute('data-routed'),
    copper: document.querySelectorAll('.pcb-copper').length,
    rats: document.querySelectorAll('.pcb-rat').length,
  });
  const counts = await page.evaluate(drawn);
  ok(counts.routed === `${FAT + 1}/${FAT + 1}` && counts.copper >= FAT + 1 && counts.rats === 0,
    `every connection drawn as copper — routed ${counts.routed}, ${counts.copper} tracks, ${counts.rats} left dashed (expect ${FAT + 1}/${FAT + 1}, ≥${FAT + 1}, 0)`);

  ok(errors.length === 0, 'browser: no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  /* ── small boards are routed in the worker too ─────────────────────────── */
  await page.goto(`${BASE}/app/p/${smallId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await page.locator('.view-tab', { hasText: 'PCB' }).click();
  await page.waitForSelector('.pcb-copper', { timeout: 10000 });
  const sync = await page.evaluate(() => window.__zsLayout || null);
  ok(!!sync && sync.mode === 'worker',
    `small boards are routed off the main thread as well (mode=${sync && sync.mode}, cost=${sync && sync.cost})`);
  ok(errors.length === 0, 'marketing pages + both boards: no console/page errors');

  /* ── no Worker at all → routed on the page, copper still drawn ─────────── */
  const ctx2 = await browser.newContext();
  await ctx2.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  await ctx2.addInitScript(() => { try { window.Worker = undefined; } catch (e) { /* older engine */ } });
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push('pageerror: ' + e.message));
  page2.on('console', (m) => { if (m.type() === 'error') errors2.push('console: ' + m.text()); });
  await page2.goto(`${BASE}/app/p/${heavyId}`, { waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('.topbar', { timeout: 15000 });
  await page2.locator('.view-tab', { hasText: 'PCB' }).click();
  await page2.waitForSelector('.pcb-copper', { timeout: 15000 });
  const fb = await page2.evaluate(() => window.__zsLayout || null);
  const fbCounts = await page2.evaluate(drawn);
  ok(!!fb && fb.mode === 'fallback' && fbCounts.routed === `${FAT + 1}/${FAT + 1}` && fbCounts.rats === 0,
    `without Worker the page routes every connection itself (mode=${fb && fb.mode}, routed ${fbCounts.routed})`);
  ok(errors2.length === 0, 'Worker-less page: no console/page errors');
  errors2.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  /* ── cleanup: harness boards only ──────────────────────────────────────── */
  const del1 = await req('DELETE', `/api/studio/projects/${heavyId}`, null, cookie);
  const del2 = await req('DELETE', `/api/studio/projects/${smallId}`, null, cookie);
  const gone1 = await req('GET', `/api/studio/projects/${heavyId}`, null, cookie);
  const gone2 = await req('GET', `/api/studio/projects/${smallId}`, null, cookie);
  const cleaned = gone1.status !== 200 && gone2.status !== 200;
  ok(cleaned, `cleanup: both harness boards deleted (${del1.status}/${gone1.status}, ${del2.status}/${gone2.status})`);
  if (!cleaned) {
    await req('DELETE', `/api/studio/projects/${heavyId}`, null, cookie);
    await req('DELETE', `/api/studio/projects/${smallId}`, null, cookie);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
