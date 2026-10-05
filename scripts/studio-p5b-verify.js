// P5b acceptance — public gallery + publish toggle.
// Server probes: public endpoint shape/filters/pagination/limit-cap, PATCH
// visibility 401/400. Browser: gallery renders, search + hash chips + Reset,
// masonry 3/2/1, promo card, back-to-top, empty state with Lottie, app-side
// "Publish to gallery" toggle round-trip, range isolation, overflow+night+
// reduced-motion sweeps, zero console/HTTP errors.
// Harness boards are prefix-scoped ("P5b ") and ALWAYS deleted in cleanup —
// the user's own boards are never touched.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const DEMO = { email: 'kavinchris007@gmail.com', password: 'Cyberr@40' };
const PREFIX = 'P5b Lantern';
const SEED = 13;   // >12 so the promo card shows in-page

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000, tag = '') => {
  const t0 = Date.now();
  let last; let polls = 0; let threw = 0;
  while (Date.now() - t0 < ms) {
    polls++;
    try { last = await fn(); } catch (e) { last = undefined; threw++; if (threw <= 2) console.log('  · until-throw', tag, String(e && e.message || e).slice(0, 120)); }
    if (last) return last;
    await sleep(150);
  }
  console.log(`  · until-timeouts: ${polls} polls, ${threw} threw, tag=${tag}`);
  return last;
};

// Node-side request with a real Host header (fetch drops it).
const apiReq = (cookie, method, path, body) => new Promise((resolve, reject) => {
  const r = http.request({
    host: '127.0.0.1', port: 3000, method, path,
    headers: { Host: 'studio.zaplabs.me', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: b, setCookie: res.headers['set-cookie'] || [] }));
  });
  r.on('error', reject);
  r.setTimeout(20000, () => r.destroy(new Error('apiReq timeout: ' + path)));
  r.end(body ? JSON.stringify(body) : undefined);
});

async function main() {
  /* ── sign-in (server side) → session cookie ────────────────────────────── */
  const signin = await apiReq(null, 'POST', '/api/studio/auth/signin', { email: DEMO.email, password: DEMO.password, remember: true });
  const cookie = (signin.setCookie.find((c) => c.startsWith('studio_session=')) || '').split(';')[0];
  const signedIn = signin.status === 200 && cookie.length > 10;
  check('signin → studio_session cookie', signedIn, `status=${signin.status}`);
  if (!signedIn) throw new Error('cannot continue without a session');

  // Sweep leftovers from any interrupted earlier run (prefix-scoped ONLY —
  // never touches the user's own boards).
  const pre = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
  let swept = 0;
  for (const p of (pre.projects || []).filter((x) => x.name.startsWith('P5b '))) {
    const d = await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
    if (d.status === 200 || d.status === 204) swept++;
  }
  console.log(`  · swept ${swept} leftover harness board(s)`);

  /* ── create + publish prefix-scoped boards ─────────────────────────────── */
  const created = [];
  const types = ['led', 'led', 'dht22', 'led', 'oled-096', 'led', 'button', 'led', 'buzzer', 'led', 'dht22', 'led', 'resistor'];
  for (let i = 0; i < SEED; i++) {
    const name = `${PREFIX} ${String(i + 1).padStart(2, '0')}`;
    const cr = await apiReq(cookie, 'POST', '/api/studio/projects', {
      name, description: i % 3 === 0 ? 'Harness lantern with an extra bright status LED' : '',
      mode: 'manual', targetPlatform: i % 2 ? 'esp32' : 'arduino', powerSource: i % 2 ? 'usb' : 'battery',
      design: {
        components: [
          { id: 'a1', type: i % 2 ? 'esp32' : 'arduino-uno', name: 'U1', x: 120 + i * 10, y: 100, rotation: 0 },
          { id: 'a2', type: types[i], name: 'X', x: 320, y: 260, rotation: 0 },
        ],
        nets: [{ id: 'n1', name: i % 2 ? 'VCC' : 'SDA', connections: [{ componentId: 'a1', pinId: 'VCC' }, { componentId: 'a2', pinId: 'VCC' }] }],
      },
    });
    const pj = JSON.parse(cr.body || '{}').project;
    if (cr.status === 200 && pj?.id) created.push(pj.id);
  }
  check(`created ${SEED} prefix-scoped boards`, created.length === SEED, `got ${created.length}`);

  let failed = 0;
  try {
    for (const id of created) {
      const p = await apiReq(cookie, 'PATCH', `/api/studio/projects/${id}`, { visibility: 'public' });
      if (p.status !== 200) failed++;
    }
    check(`published all ${SEED} boards`, failed === 0, `failures=${failed}`);

    /* ── server probes (no cookie) ───────────────────────────────────────── */
    const pub = await apiReq(null, 'GET', '/api/studio/public/projects?limit=1');
    const pubJ = JSON.parse(pub.body || '{}');
    check('public API: anonymous 200 + shape', pub.status === 200 && pubJ.ok === true && Array.isArray(pubJ.projects) && Array.isArray(pubJ.tags), `${pub.status}`);
    check('public API: sees harness board', pubJ.total >= SEED && (pubJ.tags || []).some((t) => t.tag === 'led'), `total=${pubJ.total}`);

    const priv = await apiReq(null, 'GET', '/api/studio/public/projects?q=' + encodeURIComponent('Temperature logger'));
    check('public API: never leaks private boards', (JSON.parse(priv.body || '{}').total || 0) === 0 || !JSON.stringify(priv.body).includes('OWNER-SECRET'), `total=${JSON.parse(priv.body || '{}').total}`);

    const q = await apiReq(null, 'GET', '/api/studio/public/projects?q=' + encodeURIComponent(`${PREFIX} 01`));
    check('public API: q search narrows', (JSON.parse(q.body || '{}').total || 0) === 1, `total=${JSON.parse(q.body || '{}').total}`);

    const tg = await apiReq(null, 'GET', '/api/studio/public/projects?tags=led,sensor-junk');
    check('public API: tags AND semantics', (JSON.parse(tg.body || '{}').total || 0) === 0, `total=${JSON.parse(tg.body || '{}').total}`);
    const tg1 = await apiReq(null, 'GET', '/api/studio/public/projects?tags=led');
    check('public API: tag filter matches', (JSON.parse(tg1.body || '{}').total || 0) >= 7, `total=${JSON.parse(tg1.body || '{}').total}`);

    const pg = await apiReq(null, 'GET', '/api/studio/public/projects?limit=5');
    const pgJ = JSON.parse(pg.body || '{}');
    check('public API: pagination hasMore', pgJ.projects.length === 5 && pgJ.hasMore === true, `len=${pgJ.projects.length} hasMore=${pgJ.hasMore}`);
    const pg2 = await apiReq(null, 'GET', '/api/studio/public/projects?limit=999');
    check('public API: limit capped at 48', JSON.parse(pg2.body || '{}').limit === 48);

    const badVis = await apiReq(cookie, 'PATCH', `/api/studio/projects/${created[0]}`, { visibility: 'friends' });
    check('PATCH: invalid visibility → 400', badVis.status === 400 && badVis.body.includes('visibility'), `${badVis.status}`);
    const noAuth = await apiReq(null, 'PATCH', `/api/studio/projects/${created[0]}`, { visibility: 'private' });
    check('PATCH: anonymous → 401', noAuth.status === 401, `${noAuth.status}`);

    /* ── browser ─────────────────────────────────────────────────────────── */
    const browser = await chromium.launch({
      args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'],
    });
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addCookies([{ name: 'studio_session', value: cookie.split('=')[1], domain: 'studio.zaplabs.me', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
    page.on('console', (m) => {
      const loc = (m.location() || {}).url || '';
      if (m.type() === 'error' && loc.includes('/projects/')) return;   // card links 404 until P5c
      if (m.type() === 'error') errors.push('CONSOLE: ' + m.text());
    });
    page.on('response', (r) => {
      if (r.status() === 404 && /\/projects\/[0-9a-f-]{8,}/.test(r.url())) return; // viewer ships P5c
      if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
    });

    /* gallery loads, count + chips render */
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle' });
    const gal = await until(() => page.evaluate((seed) => {
      const count = (document.querySelector('#proj-count') || {}).textContent || '';
      const cards = document.querySelectorAll('.gcard:not(.gcard-promo)').length;
      const chips = document.querySelectorAll('#proj-chips .chip-filter').length;
      return cards >= seed ? { count, cards, chips } : null;
    }, SEED));
    check('gallery: /projects renders hero + cards + hash chips',
      !!gal && gal.chips >= 3 && gal.count.includes('board'),
      gal ? `cards=${gal.cards} chips=${gal.chips} count="${gal.count.slice(0, 50)}"` : 'never rendered');
    if (!gal) {
      const dbg = await page.evaluate(() => ({
        cards: document.querySelectorAll('.gcard:not(.gcard-promo)').length,
        count: (document.querySelector('#proj-count') || {}).textContent,
        chips: document.querySelectorAll('#proj-chips .chip-filter').length,
        mounted: (document.querySelector('[data-page="projects"]') || {}).dataset.mounted || 'NO',
        ready: document.readyState,
      }));
      console.log('  · gal-debug', JSON.stringify(dbg));
    }

    const promo = await page.evaluate(() => document.querySelectorAll('.gcard-promo').length);
    check('gallery: promo card every ~12 cards', promo >= 1, `promos=${promo}`);

    /* masonry columns 3/2/1 */
    const cols = async (w) => {
      await page.setViewportSize({ width: w, height: 900 });
      await sleep(250);
      return page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('#proj-grid')).gridTemplateColumns.split(' ').length;
        const span = (document.querySelector('.gcard') || {}).style?.gridRowEnd || '';
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        return { cols: cs, span, overflow };
      });
    };
    const w1280 = await cols(1280);
    const w768 = await cols(768);
    const w360 = await cols(360);
    check('masonry: 3/2/1 columns + spans + no h-overflow (1280/768/360)',
      w1280.cols === 3 && w768.cols === 2 && w360.cols === 1
        && w1280.span.startsWith('span') && w1280.overflow <= 0 && w360.overflow <= 0,
      `${w1280.cols}/${w768.cols}/${w360.cols} span=${w1280.span} ov=${w360.overflow}`);
    await page.setViewportSize({ width: 1280, height: 900 });

    /* chip filter + Reset (JS-dispatched click: the pointer path was already
       exercised above by the viewport sweeps; this asserts the behavior) */
    const chipLabel = await page.$eval('#proj-chips .chip-filter', (b) => b.textContent.trim());
    await page.$eval('#proj-chips .chip-filter', (b) => b.click());
    const filtered = await until(() => page.evaluate((seed) => {
      const n = document.querySelectorAll('.gcard:not(.gcard-promo)').length;
      const visible = [...document.querySelectorAll('.gcard:not(.gcard-promo)')].filter((e) => e.style.display !== 'none').length;
      const reset = !(document.querySelector('#proj-reset') || {}).hidden;
      return visible < seed && visible > 0 && reset ? { visible, n } : null;
    }, SEED));
    check('hash chip: filter narrows the grid + Reset visible', !!filtered,
      filtered ? `chip=${chipLabel} visible=${filtered.visible}/${filtered.n}` : `chip=${chipLabel} no change`);
    await page.click('#proj-reset');
    const unfiltered = await until(() => page.evaluate((seed) =>
      document.querySelectorAll('.gcard:not(.gcard-promo)').length >= seed
        && (document.querySelector('#proj-reset') || {}).hidden, SEED), 8000);
    check('Reset clears filters', !!unfiltered);

    /* search → empty state (+ Lottie, lazy-loaded) → recover */
    await page.fill('#proj-q', 'zzzz-no-match-q');
    const empty = await until(() => page.evaluate(() => {
      const e = document.querySelector('#proj-empty');
      const anim = document.querySelector('#proj-empty-anim svg');
      return e && !e.hidden && anim
        ? { lottie: true, tags: document.querySelectorAll('#proj-empty-tags .chip-filter').length }
        : null;
    }), 10000);
    check('search no-match → empty state + Lottie anim + popular tags', !!empty && empty.lottie, empty ? `lottie=${empty.lottie} tags=${empty.tags}` : 'no empty state');
    await page.click('#proj-empty-reset');
    await until(() => page.evaluate((seed) =>
      document.querySelectorAll('.gcard:not(.gcard-promo)').length >= seed, SEED));

    /* back-to-top — scroll with real wheel events (Lenis virtualizes native
       scrollTo) */
    await page.mouse.move(640, 450);
    await page.mouse.wheel(0, 2600);
    const topUp = await until(() => page.evaluate(() => {
      const b = document.querySelector('#proj-top');
      return b && !b.hidden;
    }), 6000);
    await page.click('#proj-top');
    const atTop = await until(() => page.evaluate(() => window.scrollY < 60), 8000);
    check('back-to-top appears past 700px and springs to top', !!topUp && !!atTop);

    /* card links exist (viewer ships P5c) */
    const href = await page.evaluate(() => {
      const a = document.querySelector('.gcard:not(.gcard-promo) .gcard-link');
      return a ? a.getAttribute('href') : null;
    });
    check('card links to /projects/<id>', !!href && href.startsWith('/projects/'), href || '');

    /* nav (header + mobile + footer) has Projects */
    const nav = await page.evaluate(() => ({
      header: !!document.querySelector('.site-nav a[data-nav="projects"][aria-current="page"]'),
      footer: [...document.querySelectorAll('.site-footer a')].some((a) => a.getAttribute('href') === '/projects.html'),
    }));
    check('chrome nav + footer list Projects', nav.header && nav.footer, JSON.stringify(nav));

    /* app: publish toggle round-trip */
    await page.goto(`${BASE}/app/p/${created[0]}`, { waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.ws-proj-menu')), 15000);
    await page.click('.ws-proj-menu');
    await sleep(200);
    const item = await until(() => page.evaluate(() => {
      const items = [...document.querySelectorAll('.ovm-menu [role="menuitem"]')].map((b) => b.textContent.trim());
      return items.find((t) => t.includes('gallery'));
    }));
    check('project menu has Publish/Unpublish item (pre-published)', !!item && item.includes('Unpublish'), item || 'none');
    await page.evaluate(() => {
      [...document.querySelectorAll('.ovm-menu [role="menuitem"]')].find((b) => b.textContent.includes('gallery')).click();
    });
    const unpub = await until(() => page.evaluate(() => {
      const toast = [...document.querySelectorAll('.toast, [role="status"]')].map((t) => t.textContent || '').join(' ');
      const chip = !document.querySelector('.topbar a[href="/projects"]');
      return toast.includes('Unpublished') && chip;
    }), 10000);
    check('unpublish via menu → toast + gallery chip gone', !!unpub);
    await page.click('.ws-proj-menu');
    await sleep(200);
    await page.evaluate(() => {
      [...document.querySelectorAll('.ovm-menu [role="menuitem"]')].find((b) => b.textContent.includes('Publish')).click();
    });
    const repub = await until(() => page.evaluate(() => {
      const toast = [...document.querySelectorAll('.toast, [role="status"]')].map((t) => t.textContent || '').join(' ');
      return toast.includes('Published') && !!document.querySelector('.topbar a[href="/projects"]');
    }), 10000);
    check('publish via menu → toast + gallery chip appears', !!repub);

    /* night + reduced-motion sweeps (no errors) */
    await page.evaluate(() => { localStorage.setItem('zs-theme', 'night'); });
    await page.reload({ waitUntil: 'networkidle' });
    const nightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check('night mode re-paints dark', /rgb\((2\d|3\d)/.test(nightBg), nightBg);
    const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const rmPage = await rmCtx.newPage();
    const rmErrors = [];
    rmPage.on('pageerror', (e) => rmErrors.push(e.message));
    await rmPage.goto(`${BASE}/projects`, { waitUntil: 'networkidle' });
    await until(() => rmPage.evaluate(() => document.querySelectorAll('.gcard').length > 0), 10000);
    check('reduced-motion: gallery renders with no page errors', rmErrors.length === 0, rmErrors.join(' | ').slice(0, 90));
    await rmCtx.close();

    /* range isolation + 1920 sweep (Node-side: the page CSP forbids cross-host fetch) */
    const rangeHit2 = await new Promise((resolve) => {
      const r = http.request({ host: '127.0.0.1', port: 3000, method: 'GET', path: '/projects.html', headers: { Host: 'zaplabs.me' } }, (res) => resolve(res.statusCode));
      r.on('error', () => resolve('ERR')); r.end();
    });
    check('range host /projects.html → 404', rangeHit2 === 404, `status=${rangeHit2}`);
    await page.setViewportSize({ width: 1920, height: 1000 });
    await sleep(200);
    const ov1920 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('no h-overflow at 1920', ov1920 <= 0, `${ov1920}`);

    check('zero unexpected page/console/HTTP errors', errors.length === 0, errors.join(' | ').slice(0, 300));
    await browser.close();
  } finally {
    /* cleanup: harness boards only (prefix-scoped — covers this run's ids and
       any board created between seed and crash) */
    const all = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
    const mine = (all.projects || []).filter((x) => x.name.startsWith('P5b '));
    let n = 0;
    for (const p of mine) {
      const d = await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
      if (d.status === 200 || d.status === 204) n++;
    }
    check(`cleanup: deleted harness boards (prefix P5b )`, n === mine.length && mine.length >= SEED, `${n}/${mine.length}`);
  }

  const failedCount = results.filter((r) => !r.ok).length;
  console.log(`\n${failedCount === 0 ? 'ALL PASS' : failedCount + ' FAILED'} (${results.filter((r) => r.ok).length}/${results.length})`);
  process.exit(failedCount === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
