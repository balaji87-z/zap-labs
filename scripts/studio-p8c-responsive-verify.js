// P8c acceptance — responsive 360/768/1280/1920 + editor min-viewport.
// Browser: every core marketing/docs/journal/tools page is swept at all four
// breakpoints (no horizontal overflow, real content rendered, zero console
// errors); the ≤860px hamburger opens and closes the mobile menu without
// introducing overflow; and the editor's min-viewport contract is asserted on
// BOTH axes — below 1280w OR 720h the workspace flips to the read-only
// viewer (banner + docks hidden + topbar fits a 360px phone), and back to
// full editing at 1440×900.
//
// No database and no credentials. The site pages are served by the real
// server (scripts/studio-site-harness.js); the editor is the built app over
// the stand-in API (scripts/studio-offline-harness.js).
//   npm run studio:build && node scripts/studio-p8c-responsive-verify.js
const { chromium } = require('playwright');
const { open, tally, sleep } = require('./studio-offline-harness');
const { serve } = require('./studio-site-harness');

const { ok, skip, done } = tally();

const PAGES = [
  '/', '/docs', '/docs/getting-started.html', '/contact', '/journal',
  '/journal/pin-accurate-schematics.html', '/tools', '/tools/trace-width.html',
  '/projects', '/login', '/styleguide.html', '/privacy', '/terms', '/404.html',
];
const WIDTHS = [[360, 740], [768, 1024], [1280, 800], [1920, 1080]];

async function site() {
  console.log('\n▸ Part 1 — the public site at four widths');
  const srv = await serve();
  const BASE = srv.base;
  const browser = await chromium.launch({ args: srv.launchArgs });
  try {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    // Two server answers the browser logs as failed resources are set aside,
    // by count; anything else on the console is a failure.
    //   no database: the routes that read one answer 5xx;
    //   a checkout under a dot-directory: the server's sendFile refuses the
    //   app shell (503 on /app/*, which the site prefetches).
    const noDb = [];
    const noShell = [];
    page.on('response', (r) => {
      const at = new URL(r.url()).pathname;
      if (r.status() >= 500 && at.startsWith('/api/')) noDb.push(`${r.status()} ${at}`);
      if (r.status() === 503 && at.startsWith('/app')) noShell.push(`${r.status()} ${at}`);
    });

    /* ── the site sweep: every page at every width ────────────────────────── */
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
    const unanswered = errors.filter((e) => /Failed to load resource: the server responded with a status of 5\d\d/.test(e));
    const real = errors.filter((e) => !unanswered.includes(e));
    ok(real.length === 0 && unanswered.length === noDb.length + noShell.length, `marketing sweep: no console/page errors (${real.join(' | ') || 'clean'})`);
    if (noDb.length) skip(`not covered here: pages that read the database are swept for layout only (${[...new Set(noDb)].join(', ')}); their content is live in scripts/studio-p5b-verify.js`);
    if (noShell.length) skip(`set aside: ${[...new Set(noShell)].join(', ')} — this checkout sits under a dot-directory, which the server's app-shell sendFile refuses`);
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

  } finally {
    await browser.close();
    await srv.close();
  }
}

async function editor() {
  console.log('\n▸ Part 2 — the editor below its minimum viewport');
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design: {
      components: [{ id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603' }],
      nets: [], wires: [], texts: [],
    } });
  const { page } = h;
  const errors = h.errors;
  try {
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
  } finally {
    await h.close();
  }
}

(async () => {
  await site();
  await editor();
  process.exit(done('P8c responsive') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
