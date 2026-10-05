// P3 acceptance — App shell + Dashboard + launcher, authed on the studio
// host. Covers: dashboard load, launcher (blank/template/prompt prefill,
// create-until-picked), workspace create → rename → notes save (persisted
// across reloads), star/archive/restore/delete via overflow menus, search
// overlay, /app/new?prompt handoff, template fork, quiet-motion tokens,
// profile skeleton, night theme, responsive, marketing-host smoke (both
// hosts), zero errors. Cleans up ONLY the boards it creates (never the
// user's) — by id and by "P3 Verifier" name prefix.
const fs = require('fs');
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const env = {};
for (const line of fs.readFileSync('/var/labsstorage/home/Kavinharish/zap-labs/.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const BASE = 'http://studio.zaplabs.me:3000';
const MAIN = 'http://zaplabs.me:3000';
const OUT = '/tmp/opencode/p3';
const BOARD_A = `P3 Verifier ${Date.now()}`;
const BOARD_A_REN = `${BOARD_A} REN`;

const results = [];
const createdIds = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // P5a: sign in through the studio's OWN auth route (server-side grant
  // against the dedicated project) and lift the host-only studio_session cookie.
  const signin0 = await new Promise((resolve, reject) => {
    const data = JSON.stringify({ email: 'kavinchris007@gmail.com', password: 'Cyberr@40' });
    const r = http.request({ host: '127.0.0.1', port: 3000, method: 'POST', path: '/api/studio/auth/signin', headers: { Host: 'studio.zaplabs.me', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      res.resume();
      const sc = (res.headers['set-cookie'] || []).find((s) => s.startsWith('studio_session='));
      resolve(sc ? sc.split(';')[0].split('=')[1] : null);
    });
    r.on('error', reject); r.write(data); r.end();
  });
  if (!signin0) throw new Error('login failed');
  const cookieVal = signin0;

  // /etc/hosts lost the studio entry — map the host in Chromium's resolver,
  // and talk to the API from Node with a Host-header request to 127.0.0.1
  // (Playwright's ctx.request resolves via system DNS and cannot see it).
  const rawReq = (method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: 'studio.zaplabs.me', Cookie: 'studio_session=' + cookieVal, 'Content-Type': 'application/json' };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(buf); } catch { /* not json */ }
        resolve({ status: () => res.statusCode, headers: () => res.headers, json: async () => j, body: () => buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  const client = {
    post: (url, o = {}) => rawReq('POST', url.replace(BASE, ''), o.data),
    delete: (url, o = {}) => rawReq('DELETE', url.replace(BASE, ''), o.data),
    patch: (url, o = {}) => rawReq('PATCH', url.replace(BASE, ''), o.data),
    get: (url, o = {}) => rawReq('GET', url.replace(BASE, ''), o.data),
  };

  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'],
  });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: 'studio_session', value: cookieVal, domain: 'studio.zaplabs.me', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  const wire = (p) => {
    p.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
    p.on('response', (r) => {
      if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    return p;
  };

  const page = wire(await ctx.newPage());

  /* ══ 1. gate + dashboard load ═══════════════════════════════════════════ */
  const gateResp = await new Promise((resolve, reject) => {
    // unauthenticated on purpose — the shim carries the session cookie
    const r = http.request({ host: '127.0.0.1', port: 3000, method: 'GET', path: '/app', headers: { Host: 'studio.zaplabs.me' } }, (res) => {
      res.resume();
      resolve({ status: () => res.statusCode, headers: () => res.headers });
    });
    r.on('error', reject);
    r.end();
  });
  check('gate: unauth /app → 302 to the studio\'s own /login', gateResp.status() === 302 && /\/login\?next=/.test(gateResp.headers()['location'] || ''), `${gateResp.status()} -> ${gateResp.headers()['location']}`);

  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('.dash-head', { timeout: 15000 });
  await page.waitForTimeout(1200);
  const dash = await page.evaluate(() => ({
    wordmark: !!document.querySelector('.dash-wordmark'),
    wordmarkUnderline: getComputedStyle(document.querySelector('.dash-wordmark')).borderBottomWidth,
    toolbar: !!document.querySelector('.dash-toolbar .seg'),
    count: (document.querySelector('.dash-count') || {}).textContent || '',
    avatar: (document.querySelector('.dash-avatar-face') || {}).textContent || '',
  }));
  check('dashboard chrome (wordmark, toolbar, count, avatar)', dash.wordmark && dash.toolbar && /\d+ boards?/.test(dash.count) && dash.avatar === 'ZA', JSON.stringify(dash));
  check('wordmark: no marketing link underline', dash.wordmarkUnderline === '0px', `border-bottom=${dash.wordmarkUnderline}`);

  const fonts = await page.evaluate(() => ({
    google: !!document.querySelector('link[href*="fonts.googleapis.com"]'),
    local: !!document.querySelector('link[href="/fonts/fonts.css"]'),
    tokens: !!document.querySelector('link[href="/css/tokens.css"]'),
  }));
  check('self-hosted fonts + kit links (no Google Fonts)', !fonts.google && fonts.local && fonts.tokens, JSON.stringify(fonts));
  await page.screenshot({ path: `${OUT}/dashboard-initial.png` });

  /* ══ 2. launcher: blank flow ════════════════════════════════════════════ */
  await page.click('.dash-head .btn-primary');
  await page.waitForSelector('.dialog.l', { timeout: 8000 });
  const createBtn = page.locator('.dialog.l footer .btn-primary');
  check('launcher: create disabled until a start is picked', await createBtn.isDisabled());
  check('launcher: fabricator template present + prominent first in grid',
    (await page.locator('.tpl-card.fabricator').count()) === 1
      && /JLCPCB/.test(await page.locator('.tpl-card.fabricator').textContent() || ''));
  await page.screenshot({ path: `${OUT}/launcher.png` });

  await page.click('.tpl-grid .tpl-card >> nth=0');           // Blank board
  const blankName = await page.inputValue('.launcher-name .input');
  check('launcher: blank prefills a name', blankName === 'Untitled board', blankName);
  await page.fill('.launcher-name .input', BOARD_A);
  check('launcher: create enabled after pick + name', !(await createBtn.isDisabled()));
  await createBtn.click();
  await page.waitForURL(/\/app\/p\/[0-9a-f-]{36}$/, { timeout: 10000 });
  createdIds.push(new URL(page.url()).pathname.split('/').pop());
  await page.waitForFunction(
    () => { const el = document.querySelector('.ws-name'); return el && el.textContent && el.textContent !== '…'; },
    null, { timeout: 10000 },
  );
  const wsState = await page.evaluate(() => ({
    name: (document.querySelector('.ws-name') || {}).textContent,
    chip: (document.querySelector('.chip-save') || {}).textContent || '',
    stats: (document.querySelector('.ws-stats') || {}).textContent || '',
    bar: (document.querySelector('.statusbar') || {}).textContent || '',
  }));
  check('create → workspace opens with the new board', wsState.name === BOARD_A && /rev 1/.test(wsState.stats), JSON.stringify(wsState));
  await page.waitForSelector('.toast-region .toast >> text=Created', { timeout: 4000 });
  check('create toast fired', true);
  await page.screenshot({ path: `${OUT}/workspace.png` });
  // Native-resolution topbar crop (full-page shots scale and blur fine detail).
  await page.screenshot({ path: `${OUT}/topbar.png`, clip: { x: 0, y: 0, width: 720, height: 48 } });

  /* ══ 3. rename + notes persist (save flow) ══════════════════════════════ */
  await page.click('.ws-name');
  await page.fill('.ws-name-input', BOARD_A_REN);
  await page.press('.ws-name-input', 'Enter');
  await page.waitForFunction(() => /Saved · rev/.test((document.querySelector('.chip-save') || {}).textContent || ''), null, { timeout: 6000 });
  const notesSel = '.ws-notes textarea';
  await page.fill(notesSel, 'JLCPCB 2-layer, white silk. Watch the I²C pull-ups.');
  await page.click('.ws-notes-actions .btn-primary');
  await page.waitForSelector('.toast-region .toast >> text=Notes saved', { timeout: 6000 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.ws-name', { timeout: 8000 });
  const persisted = await page.evaluate(() => ({
    name: (document.querySelector('.ws-name') || {}).textContent,
    notes: (document.querySelector('.ws-notes textarea') || {}).value,
  }));
  check('rename + notes persist across reload', persisted.name === BOARD_A_REN && /pull-ups/.test(persisted.notes), JSON.stringify(persisted));

  /* ══ 4. dashboard management: star / filter / archive / restore ═════════ */
  await page.click('.topbar-home');
  const boardCard = page.locator('.board-grid .pcard', { hasText: BOARD_A_REN });
  await boardCard.waitFor({ timeout: 8000 });   // exact-name match — skeletons can match bare .pcard first
  check('board card on dashboard', (await boardCard.count()) === 1);
  await page.screenshot({ path: `${OUT}/dashboard-with-card.png` });

  // star it via overflow
  await boardCard.locator('.ovm > button').click();
  await page.locator('.ovm-menu .ovm-item >> text=Star').click();
  await page.waitForSelector('.toast-region .toast >> text=Starred', { timeout: 4000 });
  check('star shows indicator on card', (await page.locator('.pcard', { hasText: BOARD_A_REN }).locator('.pcard-star').count()) === 1);
  await page.locator('.seg button >> text=Starred').click();
  const starredCount = await page.locator('.board-grid .pcard').count();
  check('starred filter shows only starred', starredCount === 1, `count=${starredCount}`);
  await page.locator('.seg button >> text=All boards').click();

  // archive → the board leaves the grid and lands under the accordion → restore
  await boardCard.locator('.ovm > button').click();
  await page.locator('.ovm-menu .ovm-item >> text=Archive').click();
  await page.waitForSelector('.toast-region .toast >> text=Archived', { timeout: 4000 });
  const gridAfter = await page.locator('.board-grid .pcard', { hasText: BOARD_A_REN }).count();
  check('archive lifts the board off the grid', gridAfter === 0 && await page.isVisible('.dash-archive-head'), `grid=${gridAfter}`);
  await page.click('.dash-archive-head');
  await page.waitForSelector('.dash-archive .pcard', { timeout: 4000 });
  check('archive accordion lists the board', (await page.locator('.dash-archive .pcard', { hasText: BOARD_A_REN }).count()) === 1);
  await page.locator('.dash-archive .pcard', { hasText: BOARD_A_REN }).locator('.ovm > button').click();
  await page.locator('.ovm-menu .ovm-item >> text=Restore').click();
  await page.waitForSelector('.board-grid .pcard', { timeout: 4000 });
  check('restore returns the board to the grid', (await page.locator('.board-grid .pcard', { hasText: BOARD_A_REN }).count()) === 1);

  /* ══ 5. search overlay ══════════════════════════════════════════════════ */
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.search-overlay', { timeout: 4000 });
  await page.fill('.search-overlay input', 'Verifier');
  await page.waitForSelector('.search-results button', { timeout: 4000 });
  await page.screenshot({ path: `${OUT}/search.png` });
  await page.click('.search-results button');
  await page.waitForSelector('.ws-name', { timeout: 8000 });
  check('search overlay → result opens board', true);
  await page.click('.topbar-home');
  await page.waitForSelector('.board-grid .pcard', { timeout: 8000 });

  /* ══ 6. /app/new?prompt= handoff (§11.1) ════════════════════════════════ */
  await page.goto(`${BASE}/app/new?prompt=${encodeURIComponent('Two-layer motor driver with e-fuse')}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.dialog.l', { timeout: 8000 });
  const prefill = await page.evaluate(() => ({
    prompt: (document.querySelector('.launcher-describe textarea') || {}).value || '',
    name: (document.querySelector('.launcher-name .input') || {}).value || '',
    createOn: !(document.querySelector('.dialog.l footer .btn-primary') || { disabled: true }).disabled,
  }));
  check('prompt deep-link opens launcher prefilled + armed', /motor driver/.test(prefill.prompt) && /motor driver/i.test(prefill.name) && prefill.createOn, JSON.stringify(prefill));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dash-head', { timeout: 6000 });
  check('esc closes launcher back to dashboard', new URL(page.url()).pathname === '/app');

  /* ══ 7. template fork ═══════════════════════════════════════════════════ */
  await page.click('.dash-head .btn-primary');
  await page.waitForSelector('.dialog.l', { timeout: 8000 });
  await page.locator('.tpl-card.fabricator').click();
  const tplName = await page.inputValue('.launcher-name .input');
  check('template pick prefills its name', /JLCPCB/.test(tplName), tplName);
  await page.click('.dialog.l footer .btn-primary');
  await page.waitForURL(/\/app\/p\/[0-9a-f-]{36}$/, { timeout: 10000 });
  createdIds.push(new URL(page.url()).pathname.split('/').pop());
  await page.waitForSelector('.ws-stats', { timeout: 8000 });
  const tplBoard = await page.evaluate(() => (document.querySelector('.ws-stats') || {}).textContent || '');
  check('template fork creates empty-rule board (0 parts)', /0 parts/.test(tplBoard), tplBoard);
  await page.click('.topbar-home');
  await page.waitForSelector('.board-grid .pcard', { timeout: 8000 });

  /* ══ 8. quiet motion ════════════════════════════════════════════════════ */
  const motion = await page.evaluate(() => {
    const maxDur = (el) => {
      if (!el) return 0;
      return Math.max(0, ...getComputedStyle(el).transitionDuration.split(',').map((s) => parseFloat(s) || 0));
    };
    return {
      card: maxDur(document.querySelector('.pcard')),
      tab: maxDur(document.querySelector('.seg button')),
    };
  });
  check('quiet motion: hover transitions ≤ 240ms', motion.card <= 0.24 && motion.tab <= 0.24, JSON.stringify(motion));

  /* ══ 9. profile skeleton ════════════════════════════════════════════════ */
  await page.goto(`${BASE}/app/u/zapxown`, { waitUntil: 'networkidle' });
  const prof = await page.evaluate(() => ({
    h: (document.querySelector('.profile-handle') || {}).textContent || '',
    own: (document.querySelector('.profile-sub') || {}).textContent || '',
    boards: (document.querySelector('.profile-boards p') || {}).textContent || '',
  }));
  check('profile skeleton renders', /@zapxown/.test(prof.h) && /This is you/.test(prof.own) && /Sharing ships/.test(prof.boards), JSON.stringify(prof));
  await page.screenshot({ path: `${OUT}/profile.png` });

  /* ══ 10. cleanup: delete ONLY harness boards (never the user's) ═════════ */
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  // UI path — delete the renamed verifier board through the overflow dialog…
  const first = page.locator('.board-grid .pcard', { hasText: 'P3 Verifier' }).first();
  if (await first.count()) {
    await first.locator('.ovm > button').click();
    await page.locator('.ovm-menu .ovm-item >> text=Delete…').click();
    await page.locator('.dialog .btn-destructive').click();
    await page.waitForSelector('.toast-region .toast >> text=Deleted', { timeout: 6000 });
    check('delete via overflow dialog works', true);
  } else {
    check('delete via overflow dialog works', false, 'no harness board found to delete');
  }
  // …and the remaining harness-created ids via the API (covers the template
  // fork + any board left over from a prior interrupted run).
  for (const id of createdIds) {
    await client.delete(`${BASE}/api/studio/projects/${id}`, { maxRedirects: 0 }).catch(() => {});
  }
  const alsoByName = await page.evaluate(async () => {
    const r = await fetch('/api/studio/projects', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ projects: [] }));
    return (d.projects || []).filter((p) => p.name.startsWith('P3 Verifier')).map((p) => p.id);
  });
  for (const id of alsoByName) {
    await client.delete(`${BASE}/api/studio/projects/${id}`, { maxRedirects: 0 }).catch(() => {});
  }
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const leftovers = await page.locator('.board-grid .pcard', { hasText: 'P3 Verifier' }).count();
  check('cleanup: zero harness boards remain', leftovers === 0, `left=${leftovers}`);
  await page.screenshot({ path: `${OUT}/dashboard-final.png` });

  /* ══ 11. night + responsive ═════════════════════════════════════════════ */
  await page.evaluate(() => localStorage.setItem('zs-theme', 'night'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const night = await page.evaluate(() => document.documentElement.dataset.theme);
  check('night theme continuity (zs-theme)', night === 'night', String(night));
  const nightBg = await page.evaluate(() => {
    const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
    return m ? m.map(Number) : null;
  });
  check('night: page canvas actually dark (body bg follows --canvas)', !!nightBg && (nightBg[0] + nightBg[1] + nightBg[2]) < 200, JSON.stringify(nightBg));
  await page.screenshot({ path: `${OUT}/dashboard-night.png` });
  await page.evaluate(() => localStorage.setItem('zs-theme', 'day'));

  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
  const of900 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  check('dashboard fits 900px (no h-overflow)', of900.sw <= of900.iw + 1, `scrollW ${of900.sw} vs ${of900.iw}`);

  /* ══ 12. marketing host smoke (both-hosts gate) ═════════════════════════ */
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${MAIN}/`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1000);
  const site = await page.evaluate(() => ({
    title: document.title,
    navLinks: document.querySelectorAll('header a').length,
    h1: (document.querySelector('h1') || {}).textContent || '',
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  check('marketing/range host renders clean', /ZAP-LABS/.test(site.title) && site.navLinks >= 3 && site.sw <= site.iw + 1, JSON.stringify(site));
  await page.screenshot({ path: `${OUT}/site-smoke.png` });

  await ctx.close();
  await browser.close();

  const failed = results.filter((r) => !r.ok);
  const realErrors = errors.filter((e) => !/favicon/.test(e));
  check('zero page/console/HTTP errors (both hosts)', realErrors.length === 0, realErrors.slice(0, 5).join(' | ') || 'clean');
  console.log(`\n${failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED'} (${results.length - failed.length}/${results.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
