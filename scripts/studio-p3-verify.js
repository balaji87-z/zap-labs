// P3 acceptance — App shell + Dashboard + launcher. Covers: dashboard load,
// launcher (blank/template/prompt prefill, create-until-picked), workspace
// create → rename → notes save (shown again after a reload), star / archive /
// restore / delete via overflow menus, search overlay, /app/new?prompt
// handoff, template fork, quiet-motion tokens, profile skeleton, night theme,
// responsive, zero errors.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p3-verify.js
const { open, tally } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const check = (name, cond, detail = '') => ok(cond, `${name}${detail ? ' — ' + detail : ''}`);
const BOARD_A = 'P3 Verifier';
const BOARD_A_REN = `${BOARD_A} REN`;

(async () => {
  skip('not covered offline: sign-in, the /app gate (302 to /login) and the range host: server behaviour, live in scripts/studio-verify.js and scripts/studio-p5a-verify.js');
  skip('not covered offline: that the server stores a created, renamed or deleted board; the stand-in keeps them so the page can reload');
  const h = await open({ design: {}, project: { name: 'Someone else’s board', mode: 'manual' }, start: '/app', waitFor: null });
  const { page } = h;
  const errors = h.errors;
  const BASE = h.origin;
  page.on('response', (r) => {
    if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  try {
    /* ══ 1. dashboard load ══════════════════════════════════════════════════ */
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
    check('dashboard chrome (wordmark, toolbar, count, avatar)', dash.wordmark && dash.toolbar && /\d+ boards?/.test(dash.count) && dash.avatar === 'HA', JSON.stringify(dash));
    check('wordmark: no marketing link underline', dash.wordmarkUnderline === '0px', `border-bottom=${dash.wordmarkUnderline}`);

    const fonts = await page.evaluate(() => ({
      google: !!document.querySelector('link[href*="fonts.googleapis.com"]'),
      local: !!document.querySelector('link[href="/fonts/fonts.css"]'),
      tokens: !!document.querySelector('link[href="/css/tokens.css"]'),
    }));
    check('self-hosted fonts + kit links (no Google Fonts)', !fonts.google && fonts.local && fonts.tokens, JSON.stringify(fonts));

    /* ══ 2. launcher: blank flow ════════════════════════════════════════════ */
    await page.click('.dash-head .btn-primary');
    await page.waitForSelector('.dialog.l', { timeout: 8000 });
    const createBtn = page.locator('.dialog.l footer .btn-primary');
    check('launcher: create disabled until a start is picked', await createBtn.isDisabled());
    check('launcher: fabricator template present + prominent first in grid',
      (await page.locator('.tpl-card.fabricator').count()) === 1
        && /JLCPCB/.test(await page.locator('.tpl-card.fabricator').textContent() || ''));

    await page.click('.tpl-grid .tpl-card >> nth=0');           // Blank board
    const blankName = await page.inputValue('.launcher-name .input');
    check('launcher: blank prefills a name', blankName === 'Untitled board', blankName);
    await page.fill('.launcher-name .input', BOARD_A);
    check('launcher: create enabled after pick + name', !(await createBtn.isDisabled()));
    await createBtn.click();
    await page.waitForURL(/\/app\/p\/[0-9a-f-]{36}$/, { timeout: 10000 });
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
    await page.goto(`${BASE}/app/u/harness`, { waitUntil: 'networkidle' });
    const prof = await page.evaluate(() => ({
      h: (document.querySelector('.profile-handle') || {}).textContent || '',
      own: (document.querySelector('.profile-sub') || {}).textContent || '',
      boards: (document.querySelector('.profile-boards p') || {}).textContent || '',
    }));
    check('profile skeleton renders', /@harness/.test(prof.h) && /This is you/.test(prof.own) && /Sharing ships/.test(prof.boards), JSON.stringify(prof));


    /* ══ 10. delete through the overflow dialog ═════════════════════════════ */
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
    await page.evaluate(() => localStorage.setItem('zs-theme', 'day'));

    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
    const of900 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    check('dashboard fits 900px (no h-overflow)', of900.sw <= of900.iw + 1, `scrollW ${of900.sw} vs ${of900.iw}`);

    check('no page, console or HTTP errors, no unanswered requests', errors.length === 0 && h.unhandled.length === 0, [...errors, ...h.unhandled].slice(0, 5).join(' | ') || 'clean');
  } finally {
    await h.close();
  }
  process.exit(done('P3 app shell + dashboard + launcher') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
