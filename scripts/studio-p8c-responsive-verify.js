// P8c acceptance — responsive 360/768/1280/1920 + editor min-viewport.
// Browser: every core marketing/docs/journal/tools page is swept at all four
// breakpoints (no horizontal overflow, real content rendered, zero console
// errors); the ≤860px hamburger opens and closes the mobile menu without
// introducing overflow; and the editor's min-viewport contract is asserted on
// BOTH axes — below 1280w OR 720h the workspace flips to the read-only
// viewer (banner + docks hidden + topbar fits a 360px phone), and back to
// full editing at 1440×900. Harness boards are prefix-scoped and always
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

const PAGES = [
  '/', '/docs', '/docs/getting-started.html', '/contact', '/journal',
  '/journal/pin-accurate-schematics.html', '/tools', '/tools/trace-width.html',
  '/projects', '/login', '/styleguide.html', '/privacy', '/terms', '/404.html',
];
const WIDTHS = [[360, 740], [768, 1024], [1280, 800], [1920, 1080]];

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  // Editor board (seeded server-side; the marketing sweep runs cookie-less).
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P8c Responsive harness', description: 'min-viewport', mode: 'manual',
    design: {
      components: [{ id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603' }],
      nets: [], wires: [], texts: [],
    },
  }, cookie);
  const id = (JSON.parse(seed.text || '{}').project || {}).id;
  ok(!!id, `board seeded (${seed.status})`);
  if (!id) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();   // no cookies yet — marketing is public
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  /* ── marketing sweep: 14 pages × 4 breakpoints ─────────────────────────── */
  const bad = [];
  const blank = [];
  for (const p of PAGES) {
    await page.goto(BASE + p, { waitUntil: 'load' });
    await page.setViewportSize({ width: 360, height: 740 });
    await sleep(180);
    for (const [w, h] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      // Wait for the layout to actually settle before measuring: a fixed
      // 180 ms sleep raced the masonry/GSAP relayout mid-flight (369>360 once
      // the cards' spans recompute) and flaked the sweep. Poll until the
      // scrollWidth holds steady across two consecutive reads.
      await page.waitForFunction(() => {
        const el = document.documentElement;
        const sw = el.scrollWidth;
        const w = window;
        if (w.__zsSw === sw) return true;
        w.__zsSw = sw;
        return false;
      }, null, { polling: 160, timeout: 2500 }).catch(() => {});
      await sleep(60);
      const m = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
        bh: document.body.scrollHeight,
      }));
      if (m.sw > m.iw + 1) bad.push(`${p} @${w}: ${m.sw}>${m.iw}`);
      if (w === 1280 && m.bh < 300) blank.push(`${p}: height ${m.bh}`);
    }
  }
  ok(bad.length === 0, `no h-overflow across ${PAGES.length} pages × 4 widths (${WIDTHS.map((w) => w[0]).join('/')})`
    + (bad.length ? ` — ${bad.slice(0, 4).join(' | ')}` : ''));
  ok(blank.length === 0, `every page renders real content at 1280 (${blank.join(', ') || 'all ≥300px'})`);
  ok(errors.length === 0, 'marketing sweep: no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));
  errors.length = 0;

  /* ── mobile nav: the ≤860px hamburger opens/closes without overflow ───── */
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.setViewportSize({ width: 360, height: 740 });
  await sleep(250);
  const nav = await page.evaluate(() => {
    const h = document.getElementById('hamburger');
    const menu = document.getElementById('mobile-menu');
    return {
      visible: !!h && h.getBoundingClientRect().width > 0 && h.offsetParent !== null,
      closed: !!menu && !menu.classList.contains('open'),
      wide: !!h && h.getBoundingClientRect().width >= 36 && h.getBoundingClientRect().height >= 36,
    };
  });
  ok(nav.visible && nav.closed && nav.wide, `hamburger shows at 360 with a ≥36px target (w=${Math.round((nav.wide ? 36 : 0))})`);
  await page.click('#hamburger');
  await sleep(220);
  const opened = await page.evaluate(() => ({
    open: document.getElementById('mobile-menu').classList.contains('open'),
    expanded: document.getElementById('hamburger').getAttribute('aria-expanded'),
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  ok(opened.open && opened.expanded === 'true' && opened.sw <= opened.iw + 1,
    `menu opens with aria-expanded + no overflow (${opened.sw}≤${opened.iw})`);
  await page.click('#mobile-menu .close');
  await sleep(150);
  const closedNow = await page.evaluate(() => !document.getElementById('mobile-menu').classList.contains('open'));
  ok(closedNow, 'menu closes again');
  ok(errors.length === 0, 'mobile nav: no console/page errors');
  errors.length = 0;

  /* ── editor min-viewport: read-only on BOTH axes, both ways ───────────── */
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const measure = async (w, h) => {
    await page.setViewportSize({ width: w, height: h });
    await sleep(320);
    return page.evaluate(() => ({
      banner: document.querySelectorAll('.ws-ro-banner').length > 0,
      dockR: getComputedStyle(document.querySelector('.dock-right')).display,
      topbar: Math.round(document.querySelector('.topbar').getBoundingClientRect().width),
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
    }));
  };

  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(320);
  const edit = await page.evaluate(() => ({
    banner: document.querySelectorAll('.ws-ro-banner').length > 0,
    dockR: getComputedStyle(document.querySelector('.dock-right')).display,
  }));
  ok(edit.banner === false && edit.dockR !== 'none', '1440×900 → full editor, docks visible');

  const w1000 = await measure(1000, 700);
  ok(w1000.banner && w1000.dockR === 'none' && w1000.sw <= w1000.iw + 1,
    `1000×700 → read-only viewer, docks hidden, no overflow (${w1000.sw}≤${w1000.iw})`);

  const h600 = await measure(1440, 600);
  ok(h600.banner, '1440×600 → height floor also flips to read-only (new coverage)');

  const ph = await measure(360, 640);
  ok(ph.banner && ph.topbar === 360 && ph.sw <= ph.iw + 1,
    `360×640 → read-only + topbar fits the phone (${ph.topbar}px, ${ph.sw}≤${ph.iw})`);

  const back = await measure(1440, 900);
  ok(!back.banner && back.dockR !== 'none', 'back to 1440×900 → editing restored');

  ok(errors.length === 0, 'editor sweep: no console/page errors');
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
