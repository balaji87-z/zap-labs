// P5c acceptance — public board viewer §7.7 + card-expand.
// Server: SSR meta injection, authoritative 404s, detail privacy. Browser:
// schematic render (symbols + pins + routed/bent copper), layers, zoom/pan,
// BOM, empty-board state, signed-out fork → login → auto-fork round-trip,
// gallery card-expand morph (and reduced-motion fallback), night, overflow
// sweeps, range isolation, zero errors. Prefix-scoped seeds ("P5c ") always
// deleted; user boards untouched.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const DEMO = { email: 'kavinchris007@gmail.com', password: 'Cyberr@40' };
const PREFIX = 'P5c ';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(150);
  }
  return last;
};

const apiReq = (cookie, method, path, body, host = 'studio.zaplabs.me') => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers: { Host: host, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } },
    (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b, setCookie: res.headers['set-cookie'] || [] })); });
  r.on('error', reject);
  r.setTimeout(20000, () => r.destroy(new Error('apiReq timeout: ' + path)));
  r.end(body ? JSON.stringify(body) : undefined);
});

const DESIGN = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 200, y: 200, rotation: 0 },
    { id: 'c2', type: 'dht22', name: 'S1', x: 420, y: 200, rotation: 0 },
    { id: 'c3', type: 'led', name: 'D1', x: 300, y: 380, rotation: 0 },
    { id: 'c4', type: 'resistor', name: 'R1', x: 300, y: 300, rotation: 90, value: '220Ω' },
    { id: 'c5', type: 'oled-096', name: 'DS1', x: 520, y: 360, rotation: 0 },
  ],
  nets: [
    { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1', pinId: '3V3' }, { componentId: 'c2', pinId: 'VCC' }, { componentId: 'c5', pinId: 'VCC' }] },
    { id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c2', pinId: 'GND' }, { componentId: 'c5', pinId: 'GND' }] },
    { id: 'n3', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c2', pinId: 'DATA' }] },
    { id: 'n4', name: 'SDA', connections: [{ componentId: 'c1', pinId: 'GPIO21' }, { componentId: 'c5', pinId: 'SDA' }] },
    { id: 'n5', name: 'SCL', connections: [{ componentId: 'c1', pinId: 'GPIO22' }, { componentId: 'c5', pinId: 'SCL' }] },
    { id: 'n6', name: 'LED_A', connections: [{ componentId: 'c1', pinId: 'GPIO2' }, { componentId: 'c4', pinId: 'Pin1' }] },
    { id: 'n7', name: 'LED_K', connections: [{ componentId: 'c4', pinId: 'Pin2' }, { componentId: 'c3', pinId: 'Anode' }] },
  ],
  wires: [{ id: 'w1', points: [330, 420, 330, 520, 480, 520, 480, 430] }],
  texts: [{ id: 't1', text: 'Temp probe', x: 420, y: 140 }],
  meta: { board: { w: 640, h: 560 } },
};

async function main() {
  const signin = await apiReq(null, 'POST', '/api/studio/auth/signin', { email: DEMO.email, password: DEMO.password, remember: true });
  const cookie = (signin.setCookie.find((c) => c.startsWith('studio_session=')) || '').split(';')[0];
  check('signin → studio_session cookie', signin.status === 200 && cookie.length > 10, `status=${signin.status}`);
  if (cookie.length < 10) throw new Error('no session');

  // prefix sweep (interrupted earlier runs)
  const pre = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
  let swept = 0;
  for (const p of (pre.projects || []).filter((x) => x.name.startsWith(PREFIX))) {
    const d = await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
    if (d.status === 200 || d.status === 204) swept++;
  }
  if (swept) console.log(`  · swept ${swept} leftover boards`);

  // seed: rich board + empty board + private board
  const ids = {};
  for (const [key, spec] of Object.entries({
    rich: { name: `${PREFIX}Smoke board`, description: 'Viewer acceptance board with routed nets.', design: DESIGN, targetPlatform: 'esp32' },
    empty: { name: `${PREFIX}Empty board`, description: '', design: {}, targetPlatform: 'generic' },
    priv: { name: `${PREFIX}Private board`, description: 'never public', design: DESIGN, targetPlatform: 'esp32' },
  })) {
    const cr = await apiReq(cookie, 'POST', '/api/studio/projects', { mode: 'manual', powerSource: 'usb', ...spec });
    const pj = JSON.parse(cr.body || '{}').project;
    if (cr.status !== 200 || !pj) throw new Error('seed failed: ' + key);
    ids[key] = pj.id;
  }
  await apiReq(cookie, 'PATCH', `/api/studio/projects/${ids.rich}`, { visibility: 'public' });
  await apiReq(cookie, 'PATCH', `/api/studio/projects/${ids.empty}`, { visibility: 'public' });
  check('seeded rich/empty/private boards', Object.keys(ids).length === 3);

  let browser;
  try {
    /* ── server: SSR meta + authz ── */
    const page = await apiReq(null, 'GET', `/projects/${ids.rich}`);
    check('SSR: viewer page 200 + injected title/OG/canonical/board JSON',
      page.status === 200
      && page.body.includes(`${PREFIX}Smoke board · ZapLabs Studio`)
      && page.body.includes('og:title') && page.body.includes('application/ld+json')
      && page.body.includes(`og:url" content="https://studio.zaplabs.me/projects/${ids.rich}"`)
      && page.body.includes('window.__ZS_BOARD'),
      `status=${page.status}`);
    const unknown = await apiReq(null, 'GET', '/projects/00000000-0000-4000-8000-000000000000');
    check('SSR: unknown board → 404 before boot', unknown.status === 404, `${unknown.status}`);
    const privPage = await apiReq(null, 'GET', `/projects/${ids.priv}`);
    check('SSR: private board → 404 before boot', privPage.status === 404, `${privPage.status}`);
    const privApi = await apiReq(null, 'GET', `/api/studio/public/projects/${ids.priv}`);
    check('API: private board detail → 404', privApi.status === 404, `${privApi.status}`);
    const badApi = await apiReq(null, 'GET', '/api/studio/public/projects/not-a-uuid');
    check('API: malformed id → 400', badApi.status === 400, `${badApi.status}`);
    const rangeView = await apiReq(null, 'GET', `/projects/${ids.rich}`, null, 'zaplabs.me');
    check('isolation: range host viewer → 404', rangeView.status === 404 || rangeView.body.includes('ZAP-LABS'), `status=${rangeView.status}`);

    /* ── browser: viewer ── */
    browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'] });
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addCookies([{ name: 'studio_session', value: cookie.split('=')[1], domain: 'studio.zaplabs.me', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
    pg.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`); });

    await pg.goto(`${BASE}/projects/${ids.rich}`, { waitUntil: 'networkidle' });
    const rendered = await until(() => pg.evaluate(() => {
      const q = (s) => document.querySelectorAll(s).length;
      return q('.pv-trace') >= 8 ? {
        traces: q('.pv-trace'), syms: q('.pv-sym'), parts: q('.pv-part'), pins: q('.pv-pin'),
        junctions: q('.pv-junction'), labels: q('.pv-ref'), bom: q('.pv-bom tbody tr'),
        title: document.title, pct: document.querySelector('#pv-pct').textContent,
      } : null;
    }), 15000);
    check('viewer: symbols + pins + routed copper + junctions + labels render',
      !!rendered && rendered.parts === 5 && rendered.syms >= 10 && rendered.pins >= 15
      && rendered.junctions >= 2 && rendered.labels >= 5,
      rendered ? `traces=${rendered.traces} syms=${rendered.syms} pins=${rendered.pins} junctions=${rendered.junctions}` : 'never rendered');
    check('viewer: title + BOM rows', !!rendered && rendered.title.includes(`${PREFIX}Smoke board`) && rendered.bom >= 5,
      rendered ? `bom=${rendered.bom} title="${rendered.title}"` : '');

    const bomRefs = await pg.evaluate(() => [...document.querySelectorAll('.pv-bom tbody tr td:first-child')].map((t) => t.textContent.trim()).join(' | '));
    check('viewer: BOM aggregates refs (R1, D1, U1…)', /R1/.test(bomRefs) && /D1/.test(bomRefs) && /U1/.test(bomRefs), bomRefs.slice(0, 70));

    // layers (settle scroll first — Lenis keeps auto-scrolled targets moving)
    const stableClick = async (pgInstance, sel) => {
      await pgInstance.evaluate((s) => {
        const el = document.querySelector(s);
        if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' });
      }, sel);
      await sleep(500);
      await pgInstance.evaluate((s) => {
        const el = document.querySelector(s);
        if (el) el.click();
      }, sel);
      await sleep(150);
    };
    await stableClick(pg, '#pv-tab-layers');
    const layerState = async () => pg.evaluate(() => ({
      copper: getComputedStyle(document.querySelector('.pv-layer-copper')).display,
      symbols: getComputedStyle(document.querySelector('.pv-layer-symbols')).display,
      labels: getComputedStyle(document.querySelector('.pv-layer-labels')).display,
      grid: getComputedStyle(document.querySelector('.pv-layer-grid')).display,
    }));
    await stableClick(pg, 'input[data-layer="copper"]');
    await stableClick(pg, 'input[data-layer="labels"]');
    const off = await layerState();
    await stableClick(pg, 'input[data-layer="copper"]');
    await stableClick(pg, 'input[data-layer="labels"]');
    const on = await layerState();
    check('viewer: layer toggles hide/show copper + labels', off.copper === 'none' && off.labels === 'none' && on.copper !== 'none' && on.labels !== 'none', JSON.stringify(off));

    // zoom + pan + keyboard
    const vb0 = await pg.getAttribute('#pv-svg', 'viewBox');
    await pg.click('[data-z="in"]');
    const vb1 = await pg.getAttribute('#pv-svg', 'viewBox');
    const pctIn = await pg.textContent('#pv-pct');
    await pg.click('[data-z="fit"]');
    const vbFit = await pg.getAttribute('#pv-svg', 'viewBox');
    await pg.click('#pv-svg');
    await pg.keyboard.press('0');
    await pg.keyboard.press('+');
    const pctKey = await pg.textContent('#pv-pct');
    await pg.mouse.move(600, 450);
    await pg.mouse.down();
    await pg.mouse.move(700, 500, { steps: 5 });
    await pg.mouse.up();
    const vbPan = await pg.getAttribute('#pv-svg', 'viewBox');
    check('viewer: zoom buttons + keyboard + drag pan change the viewBox',
      vb0 !== vb1 && vbFit !== vb1 && vbPan !== vbFit && pctIn !== '100%' && pctKey !== '100%',
      `${pctIn} → pan`);

    // details tab
    await stableClick(pg, '#pv-tab-details');
    const details = await pg.evaluate(() => document.querySelector('#pv-details').textContent);
    check('viewer: details tab carries platform/revision/stats', /esp32/.test(details) && /rev 1/.test(details) && /Parts/.test(details), details.slice(0, 60).replace(/\s+/g, ' '));

    // empty board state
    await pg.goto(`${BASE}/projects/${ids.empty}`, { waitUntil: 'networkidle' });
    const emptyOk = await until(() => pg.evaluate(() => {
      const bom = document.querySelector('#pv-panel-bom');
      return bom && /no placed parts/i.test(bom.textContent) ? true : null;
    }));
    check('viewer: empty board shows the empty-BOM state', !!emptyOk);

    // gallery card-expand morph
    await pg.goto(`${BASE}/projects.html`, { waitUntil: 'networkidle' });
    await until(() => pg.evaluate((id) => !!document.querySelector(`.gcard-link[href="/projects/${id}"]`), ids.rich), 10000);
    const thumbSyms = await pg.evaluate(() => document.querySelectorAll('.gcard .thumb-sym-line').length);
    check('gallery: thumbnails render symbol vectors', thumbSyms > 0, `paths=${thumbSyms}`);
    await pg.click(`.gcard-link[href="/projects/${ids.rich}"]`);
    const morphSeen = await until(() => pg.evaluate(() => !!document.querySelector('.zs-morph')), 3000);
    await pg.waitForURL(`**/projects/${ids.rich}`, { timeout: 15000 });
    const landed = await until(() => pg.evaluate(() => {
      const svg = document.querySelector('#pv-svg');
      return svg && !svg.hasAttribute('hidden') && !document.querySelector('.zs-morph') ? { path: location.pathname } : null;
    }), 15000);
    check('card-expand: morph overlay → viewer → overlay cleaned', !!morphSeen && !!landed && landed.path === `/projects/${ids.rich}`, `morph=${!!morphSeen}`);

    // signed-out fork → login → auto-fork
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const pg2 = await ctx2.newPage();
    const errors2 = [];
    pg2.on('pageerror', (e) => errors2.push(e.message));
    await pg2.goto(`${BASE}/projects/${ids.rich}`, { waitUntil: 'networkidle' });
    await pg2.click('#pv-fork');
    await pg2.waitForURL('**/login**', { timeout: 10000 });
    const loginUrl = pg2.url();
    check('fork signed-out → /login?next=…fork=1', loginUrl.includes('/login') && loginUrl.includes('fork%3D1'), loginUrl.slice(loginUrl.indexOf('/login')));
    await pg2.fill('#a-email', DEMO.email);
    await pg2.fill('#a-password', DEMO.password);
    await pg2.click('#auth-submit');
    const forkedTo = await until(() => /\/app\/p\//.test(pg2.url()) ? pg2.url() : null, 20000);
    const newId = forkedTo ? forkedTo.split('/app/p/')[1] : null;
    let copiedCount = 0;
    if (newId) {
      const cp = await apiReq(cookie, 'GET', `/api/studio/projects/${newId}`);
      copiedCount = ((JSON.parse(cp.body || '{}').project || {}).design || {}).components?.length || 0;
    }
    check('fork: after sign-in auto-fork lands in /app with the full design', !!newId && copiedCount === 5, `id=${newId ? newId.slice(0, 8) : 'none'} parts=${copiedCount}`);
    // rename the fork into the harness prefix so cleanup sweeps it
    if (newId) await apiReq(cookie, 'PATCH', `/api/studio/projects/${newId}`, { name: `${PREFIX}Smoke board (copy)` });
    check('fork (signed-out context): no page errors', errors2.length === 0, errors2.slice(0, 2).join(' | '));
    await ctx2.close();

    // reduced motion: viewer works, morph falls back to the curtain
    const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    const rm = await rmCtx.newPage();
    const rmErrors = [];
    rm.on('pageerror', (e) => rmErrors.push(e.message));
    await rm.goto(`${BASE}/projects.html`, { waitUntil: 'networkidle' });
    await until(() => rm.evaluate((id) => !!document.querySelector(`.gcard-link[href="/projects/${id}"]`), ids.rich), 10000);
    await rm.click(`.gcard-link[href="/projects/${ids.rich}"]`);
    await rm.waitForURL(`**/projects/${ids.rich}`, { timeout: 15000 });
    const rmOk = await until(() => rm.evaluate(() => {
      const svg = document.querySelector('#pv-svg');
      return svg && !svg.hasAttribute('hidden') && !document.querySelector('.zs-morph');
    }), 12000);
    check('reduced motion: viewer renders, no morph overlay, no errors', !!rmOk && rmErrors.length === 0, rmErrors.slice(0, 2).join(' | '));
    await rmCtx.close();

    // night + overflow sweeps
    await pg.evaluate(() => { localStorage.setItem('zs-theme', 'night'); });
    await pg.reload({ waitUntil: 'networkidle' });
    const nightBg = await pg.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const over = async (w) => {
      await pg.setViewportSize({ width: w, height: 900 });
      await sleep(220);
      return pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    };
    const o360 = await over(360); const o768 = await over(768); const o1280 = await over(1280); const o1920 = await over(1920);
    check('night mode + no h-overflow at 360/768/1280/1920', /rgb\((2\d|3\d)/.test(nightBg) && o360 <= 0 && o768 <= 0 && o1280 <= 0 && o1920 <= 0,
      `${nightBg} | ${o360}/${o768}/${o1280}/${o1920}`);

    check('viewer: zero page/console/HTTP errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    const all = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
    const mine = (all.projects || []).filter((x) => x.name.startsWith(PREFIX));
    let n = 0;
    for (const p of mine) {
      const d = await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
      if (d.status === 200 || d.status === 204) n++;
    }
    check('cleanup: harness boards deleted (prefix "P5c ")', n === mine.length && mine.length >= 3, `${n}/${mine.length}`);
    if (browser) await browser.close();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.filter((r) => r.ok).length}/${results.length})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
