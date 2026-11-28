// P8f performance budgets + the worker layout pass — acceptance in a real
// browser, with no database and no credentials.
//
//   npm run studio:build && node scripts/studio-p8f-perf-verify.js
//
// Part 1 — budgets. The app's entry bundle stays within 120 kB gzipped (read
//   from studio/app/dist). The public site is served by the real server
//   (scripts/studio-site-harness.js): home paints its largest element within
//   2.5 s and shifts its layout by less than 0.05, and the heaviest of five
//   sampled pages downloads under 180 kB of compressed JavaScript, measured
//   from the browser's own resource entries.
// Part 2 — a heavy board (one net of 750 pins, 1000 wires) in the built app
//   over the stand-in API (scripts/studio-offline-harness.js): it reaches the
//   canvas summary quickly, says effects are reduced, selects an object
//   quickly, and the PCB tab routes it in the layout worker and draws the
//   copper the board model (src/canvas/fab.ts) holds for it.
// Part 3 — a small board is routed in the worker as well.
// Part 4 — a page with no Worker routes the heavy board itself, same copper.
//
// The times in part 2 are the client's own: the stand-in API answers from
// memory, so they hold no network or database time.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { chromium } = require('playwright');
const { open, tally, sleep, until, studio } = require('./studio-offline-harness');
const { serve, ROOT } = require('./studio-site-harness');

const { ok, skip, done } = tally();
const FAT = 750;                       // one net this fat: Σ p² = 562,508 ≥ 500k
const DIST = path.join(ROOT, 'studio', 'app', 'dist');
const gz = (p) => zlib.gzipSync(fs.readFileSync(p)).length;

const comps = [
  { id: 'ri', type: 'resistor', name: 'R1', x: 200, y: 200, value: '10k', footprint: '0603' },
  { id: 'uc', type: 'mcu', name: 'U1', x: 420, y: 200, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
  { id: 'ca', type: 'capacitor', name: 'C1', x: 200, y: 260, value: '100n', footprint: '0603' },
];
const wires = Array.from({ length: 1000 }, (_, i) => ({
  id: `w${i}`,
  points: [100 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8, 116 + (i % 25) * 16, 600 + Math.floor(i / 25) * 8],
}));
const smallNets = [
  { id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
  { id: 'n2', name: 'VCC', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
];
const heavyDesign = {
  components: comps,
  nets: [
    { id: 'nfat', name: 'GND', connections: Array.from({ length: FAT }, (_, i) => ({ componentId: ['ri', 'uc', 'ca'][i % 3], pinId: 'G' + i })) },
    ...smallNets,
  ],
  wires, texts: [],
};
const smallDesign = { components: comps, nets: smallNets, wires: wires.slice(0, 2), texts: [] };

const clean = (h) => `${[...h.errors, ...h.unhandled].join(' | ') || 'clean'}`;
const openPcb = async (page) => {
  await page.locator('.view-tab', { hasText: 'PCB' }).click();
  // The stage shows a placeholder while its chunk loads, then "pending" until the board is routed.
  await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 15000 });
  await until(async () => /^\d+\/\d+$/.test(await page.locator('.pcb-stage[data-routed]').getAttribute('data-routed')), 20000);
};
const drawn = (page) => page.evaluate(() => ({
  routed: document.querySelector('.pcb-stage[data-routed]').getAttribute('data-routed'),
  copper: document.querySelectorAll('.pcb-copper').length,
  rats: document.querySelectorAll('.pcb-rat').length,
  layout: window.__zsLayout || null,
}));

async function budgets() {
  console.log('\n▸ Part 1 — budgets');
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  // The srcs are absolute under the /app/ base: map them back into dist/.
  const entryBytes = scripts.reduce((t, s) => t + gz(path.join(DIST, s.replace(/^\/?app\//, ''))), 0);
  ok(scripts.length >= 1 && entryBytes <= 120 * 1024, `the app entry bundle is ${(entryBytes / 1024).toFixed(2)} kB gzipped, within 120 (${scripts.join(', ')})`);

  const site = await serve();
  const browser = await chromium.launch({ args: site.launchArgs });
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    await page.goto(site.base + '/', { waitUntil: 'load' });
    const lcp = await page.evaluate(() => new Promise((res) => {
      try {
        const po = new PerformanceObserver((list) => {
          const es = list.getEntries();
          if (es.length) res(es[es.length - 1].startTime);
        });
        po.observe({ type: 'largest-contentful-paint', buffered: true });
      } catch { res(-1); }
      setTimeout(() => res(-1), 3000);
    }));
    ok(lcp > 0 && lcp < 2500, `home paints its largest element at ${lcp < 0 ? 'no entry' : lcp.toFixed(0) + ' ms'}, under 2500 ms`);

    const cls = await page.evaluate(() => new Promise((res) => {
      let sum = 0;
      try {
        const po = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (!e.hadRecentInput) sum += e.value;
        });
        po.observe({ type: 'layout-shift', buffered: true });
        setTimeout(() => { po.disconnect(); res(sum); }, 1200);
      } catch { res(-1); }
    }));
    ok(cls >= 0 && cls < 0.05, `home shifts its layout by ${cls < 0 ? 'no observer' : cls.toFixed(4)}, under 0.05`);

    // What a page really downloads: the compressed size of every script it fetched.
    const sample = ['/', '/docs', '/journal', '/tools', '/contact'];
    const jsOn = () => page.evaluate(() => performance.getEntriesByType('resource')
      .filter((r) => /\.m?js(\?|$)/.test(r.name))
      .reduce((t, r) => t + (r.encodedBodySize || 0), 0));
    let worst = { url: '/', bytes: await jsOn() };
    for (const p of sample.slice(1)) {
      await page.goto(site.base + p, { waitUntil: 'load' });
      await sleep(250);
      const bytes = await jsOn();
      if (bytes > worst.bytes) worst = { url: p, bytes };
    }
    ok(worst.bytes > 0 && worst.bytes < 180 * 1024, `the heaviest of ${sample.length} sampled pages downloads ${(worst.bytes / 1024).toFixed(1)} kB of compressed JavaScript (${worst.url}), under 180`);
    ok(errors.length === 0, `the site pages log no console errors (${errors.join(' | ') || 'clean'})`);
  } finally {
    await browser.close();
    await site.close();
  }
}

async function heavyBoard(want) {
  console.log('\n▸ Part 2 — a heavy board');
  skip('not covered offline: sign-in, and creating and deleting the boards (server routes)');
  const cost = FAT * FAT + 4 + 4;
  const objects = comps.length + 3 + wires.length;
  ok(cost >= 500_000 && objects >= 1000, `the board is heavy and large: Σ p² = ${cost.toLocaleString('en-US')} ≥ 500k, ${objects} objects ≥ 1000`);

  const h = await open({ design: heavyDesign });
  const { page } = h;
  try {
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ws-canvas-summary', { timeout: 15000 });
    const openMs = Date.now() - t0;
    ok(openMs < 5000, `it reaches the canvas summary in ${openMs} ms, under 5000`);

    const chip = ((await page.textContent('.ws-degraded')) || '').trim();
    ok(chip === `Large board · ${objects.toLocaleString('en-US')} objects — effects reduced`, `the notice counts every object (${chip || 'missing'})`);

    await page.click('#ptab-objects');
    await page.waitForSelector('.obj-tree', { timeout: 5000 });
    const t2 = Date.now();
    await page.locator('.obj-row[data-kind="parts"]:has(.obj-name:text-is("R1"))').click();
    const selOk = await page.waitForFunction(() => {
      const el = document.getElementById('ws-canvas-summary');
      return el && el.textContent && el.textContent.includes('1 selected');
    }, null, { timeout: 3000 }).then(() => true).catch(() => false);
    const selMs = Date.now() - t2;
    ok(selOk && selMs < 800, `selecting a part answers in ${selMs} ms, under 800 (${selOk ? 'the summary followed' : 'the summary never followed'})`);

    const t1 = Date.now();
    await page.locator('.view-tab', { hasText: 'PCB' }).click();
    await page.waitForSelector('.pcb-copper', { timeout: 15000 });
    const pcbMs = Date.now() - t1;
    ok(pcbMs < 4000, `the PCB tab draws the routed copper in ${pcbMs} ms, under 4000`);

    const got = await drawn(page);
    ok(!!got.layout && got.layout.mode === 'worker', `the routing ran off the main thread (mode=${got.layout && got.layout.mode})`);
    ok(!!got.layout && got.layout.cost >= 500_000 && got.layout.computes >= 1,
      `the worker saw the heavy cost (cost=${got.layout && got.layout.cost.toLocaleString('en-US')}, computes=${got.layout && got.layout.computes}, ${got.layout && got.layout.ms.toFixed(1)} ms)`);
    // One net of FAT pins is FAT - 1 connections, plus the two small nets.
    ok(want.connections === FAT + 1 && got.routed === `${want.routed}/${want.connections}` && got.copper === want.tracks.length && got.rats === want.unrouted.length,
      `the copper is the board model's: ${got.routed} routed, ${got.copper} tracks, ${got.rats} dashed (model: ${want.routed}/${want.connections}, ${want.tracks.length}, ${want.unrouted.length})`);
    ok(want.routed === want.connections && got.rats === 0, 'every connection is copper, none left dashed');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${clean(h)})`);
  } finally {
    await h.close();
  }
}

async function smallBoard() {
  console.log('\n▸ Part 3 — a small board');
  const h = await open({ design: smallDesign });
  try {
    await openPcb(h.page);
    const got = await drawn(h.page);
    ok(!!got.layout && got.layout.mode === 'worker' && got.copper >= 1, `a small board is routed off the main thread as well (mode=${got.layout && got.layout.mode}, cost=${got.layout && got.layout.cost})`);
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${clean(h)})`);
  } finally {
    await h.close();
  }
}

async function noWorker(want) {
  console.log('\n▸ Part 4 — a page with no Worker');
  const h = await open({ design: heavyDesign, init: () => { try { window.Worker = undefined; } catch { /* not writable */ } } });
  try {
    await openPcb(h.page);
    const got = await drawn(h.page);
    ok(!!got.layout && got.layout.mode === 'fallback' && got.routed === `${want.routed}/${want.connections}` && got.copper === want.tracks.length && got.rats === want.unrouted.length,
      `the page routes every connection itself, the same copper (mode=${got.layout && got.layout.mode}, ${got.routed} routed, ${got.copper} tracks)`);
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${clean(h)})`);
  } finally {
    await h.close();
  }
}

(async () => {
  const [m, fab] = await Promise.all([studio('src/canvas/model.ts'), studio('src/canvas/fab.ts')]);
  const want = fab.fabOf(heavyDesign, m.refdesMap(m.listComps(heavyDesign))).routing;
  await budgets();
  await heavyBoard(want);
  await smallBoard();
  await noWorker(want);
  process.exit(done('P8f performance budgets') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
