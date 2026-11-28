// P4a acceptance — editor frame. Regions + default sizes, keyboard/mouse dock
// resize with persistence, rail collapse, focus mode (Ctrl+\), project menu
// (disabled-with-reason items, Rename…, shortcuts dialog, Duplicate), status
// bar (coords, grid toggle, connection, Checks/agent chips), read-only viewer
// below the 1280×720 editing minimum, quiet motion.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p4a-verify.js
const { open, tally, PROJECT_ID } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const check = (name, cond, detail = '') => ok(cond, `${name}${detail ? ' — ' + detail : ''}`);
const BOARD = 'P4a Frame';

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design: {}, project: { name: BOARD, description: 'P4a frame checks', mode: 'manual' }, start: '/app', waitFor: null });
  const { page } = h;
  const errors = h.errors;
  page.on('response', (r) => {
    if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  const widthOf = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? Math.round(el.getBoundingClientRect().width) : -1;
  }, sel);
  try {
    /* ── 0. deterministic frame prefs ─────────────────────────────────────── */
    await page.evaluate(({ uid }) => {
      localStorage.setItem(`zs-app-frame:${uid}`, JSON.stringify({
        leftW: 360, rightW: 320, leftRail: false, rightRail: false,
        focus: false, grid: true, snap: true,
      }));
      localStorage.setItem('zs-theme', 'day');
    }, { uid: 'u-offline' });

    await page.goto(`${h.origin}/app/p/${PROJECT_ID}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.ws-name', { timeout: 10000 });


    /* ── 2. regions + default sizes ───────────────────────────────────────── */
    const regions = await page.evaluate(() => {
      const r = (s) => { const el = document.querySelector(s); return el ? el.getBoundingClientRect() : null; };
      return {
        topH: Math.round(r('.topbar').height),
        statusH: Math.round(r('.statusbar').height),
        left: Math.round(r('.dock-left').width),
        right: Math.round(r('.dock-right').width),
        canvas: Math.round(r('.canvas-area').width),
      };
    });
    check('frame regions: 48px top bar, 28px status bar',
      regions.topH === 48 && regions.statusH === 28,
      JSON.stringify({ top: regions.topH, status: regions.statusH }));
    check('default docks 360 / 320 with canvas between',
      regions.left === 360 && regions.right === 320 && regions.canvas > 500, JSON.stringify(regions));

    /* ── 3. keyboard resize + persistence ─────────────────────────────────── */
    const rzL = page.locator('.ws-resizer').first();
    await rzL.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    const afterKeys = await widthOf('.dock-left');
    check('left resizer: arrows nudge 16px each (360 → 440)', afterKeys === 440, `width=${afterKeys}`);
    const ariaW = await rzL.getAttribute('aria-valuenow');
    check('resizer exposes aria-valuenow', ariaW === '440', String(ariaW));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.dock-left', { timeout: 8000 });
    const persistedW = await widthOf('.dock-left');
    check('resized width persists across reload', persistedW === 440, `width=${persistedW}`);

    /* ── 4. mouse resize ──────────────────────────────────────────────────── */
    const rzb = await page.locator('.ws-resizer').nth(1).boundingBox();
    await page.mouse.move(rzb.x + 2, rzb.y + rzb.height / 2);
    await page.mouse.down();
    await page.mouse.move(rzb.x - 48, rzb.y + rzb.height / 2, { steps: 6 });
    await page.mouse.up();
    const rightW = await widthOf('.dock-right');
    check('right resizer: drag left widens dock (320 → 370, 50px drag)', rightW === 370, `width=${rightW}`);

    /* ── 5. rail collapse + persistence ───────────────────────────────────── */
    await page.click('[aria-label="Collapse agent dock to rail"]');
    const railW = await widthOf('.dock-left');
    const railLabel = await page.isVisible('.rail-label');
    check('agent dock collapses to a 48px rail with its label', railW === 48 && railLabel, `width=${railW}`);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.dock-left', { timeout: 8000 });
    const railW2 = await widthOf('.dock-left');
    check('rail state persists across reload', railW2 === 48, `width=${railW2}`);
    await page.click('[aria-label="Expand agent dock"]');
    const expanded = await widthOf('.dock-left');
    check('rail expands back to the resized width', expanded === 440, `width=${expanded}`);

    /* ── 6. focus mode ────────────────────────────────────────────────────── */
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.ws-focus-pill', { timeout: 4000 });
    const focusState = await page.evaluate(() => ({
      left: getComputedStyle(document.querySelector('.dock-left')).display,
      right: getComputedStyle(document.querySelector('.dock-right')).display,
      toast: (document.querySelector('.toast') || {}).textContent || '',
    }));
    check('Ctrl+\\ focus mode hides both docks + announces',
      focusState.left === 'none' && focusState.right === 'none' && /Focus mode on/.test(focusState.toast),
      JSON.stringify(focusState));
    await page.click('.ws-focus-pill');
    await page.waitForTimeout(250);
    const unfocused = await widthOf('.dock-left');
    check('focus pill exits focus mode, layout restored', unfocused === 440, `width=${unfocused}`);

    /* ── 7. project menu ──────────────────────────────────────────────────── */
    await page.click('.ws-proj-menu');
    await page.waitForSelector('.ovm-menu', { timeout: 4000 });
    const menu = await page.evaluate(() =>
      [...document.querySelectorAll('.ovm-menu .ovm-item')].map((b) => ({
        t: b.textContent || '',
        dis: b.disabled === true || b.getAttribute('aria-disabled') === 'true',
      })));
    const byText = (re) => menu.find((i) => re.test(i.t));
    const undo = byText(/^Undo/);
    const rename = byText(/^Rename/);
    const dup = byText(/^Duplicate/);
    const keys = byText(/shortcuts/);
    check('project menu: undo disabled, rename/duplicate/shortcuts live',
      !!undo && undo.dis && !!rename && !rename.dis && !!dup && !dup.dis && !!keys && !keys.dis,
      JSON.stringify(menu.map((m) => `${m.t}${m.dis ? ' (off)' : ''}`)));
    const ovmDur = await page.evaluate(() => {
      const el = document.querySelector('.ovm-menu');
      return el ? Math.max(0, ...getComputedStyle(el).transitionDuration.split(',').map((s) => parseFloat(s) || 0)) : 9;
    });
    check('menu opens within the quiet-motion budget (≤240ms)', ovmDur <= 0.24, `${ovmDur}s`);
    await page.waitForTimeout(250);   // let ovm-in finish so the shot isn't mid-fade

    await page.locator('.ovm-menu .ovm-item', { hasText: 'Rename…' }).click();
    check('Rename… arms the inline name field', await page.isVisible('.ws-name-input'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ws-name', { state: 'visible', timeout: 3000 });

    await page.click('.ws-proj-menu');
    await page.locator('.ovm-menu .ovm-item', { hasText: 'Keyboard shortcuts…' }).click();
    await page.waitForSelector('.dialog', { timeout: 4000 });
    const dlg = (await page.textContent('.dialog')) || '';
    check('shortcuts dialog lists focus mode + search', /Focus mode/.test(dlg) && /⌘K/.test(dlg), '');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached', timeout: 4000 });

    await page.click('.ws-proj-menu');
    await page.locator('.ovm-menu .ovm-item', { hasText: 'Duplicate' }).click();
    await page.waitForURL((u) => !u.pathname.endsWith(PROJECT_ID), { timeout: 10000 });
    await page.waitForFunction(
      () => { const el = document.querySelector('.ws-name'); return el && el.textContent && el.textContent !== '…'; },
      null, { timeout: 10000 },
    );
    const copyName = (await page.textContent('.ws-name')) || '';
    check('duplicate creates + opens a “… copy” board', copyName === `${BOARD} copy`, copyName);

    /* ── 8. status bar ────────────────────────────────────────────────────── */
    const canvasBox = await page.locator('.canvas-area').boundingBox();
    await page.mouse.move(canvasBox.x + 220, canvasBox.y + 160);
    const coords = (await page.textContent('.ws-coords')) || '';
    check('status bar tracks pointer coords', coords !== '0.0, 0.0' && /\d/.test(coords), coords);

    const gridChip = page.locator('.statusbar .chip', { hasText: 'Grid' });
    const g0 = await gridChip.getAttribute('aria-pressed');
    await gridChip.click();
    const g1 = await gridChip.getAttribute('aria-pressed');
    const gridCls = await page.evaluate(() => document.querySelector('.canvas-area').classList.contains('grid-on'));
    check('grid toggle flips aria-pressed + canvas dots', g0 === 'true' && g1 === 'false' && !gridCls, `${g0} → ${g1}, grid-on=${gridCls}`);
    await gridChip.click();

    const conn = (await page.textContent('.ws-conn')) || '';
    const checks = (await page.textContent('.ws-checks')) || '';
    const topRight = (await page.textContent('.topbar-right')) || '';
    check('connection + Checks + agent chips present',
      /online/.test(conn) && /Checks/.test(checks) && /Agent idle/.test(topRight),
      `${conn.trim()} | ${checks.trim()}`);

    /* ── 9. read-only viewer below the editing minimum ────────────────────── */
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.waitForTimeout(300);
    const ro1 = await page.evaluate(() => ({
      banner: !!document.querySelector('.ws-ro-banner'),
      notesDisabled: (document.querySelector('.ws-notes textarea') || {}).disabled,
      nameDisabled: (document.querySelector('.ws-name') || {}).disabled,
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
    }));
    check('1000×700 → read-only banner, edits disabled, no h-overflow',
      ro1.banner === true && ro1.notesDisabled === true && ro1.nameDisabled === true && ro1.sw <= ro1.iw + 1,
      JSON.stringify(ro1));

    await page.setViewportSize({ width: 360, height: 640 });
    await page.waitForTimeout(300);
    const ro2 = await page.evaluate(() => {
      const inView = (s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right <= window.innerWidth + 1 && r.x >= -1;
      };
      return {
        banner: !!document.querySelector('.ws-ro-banner'),
        avatar: inView('.dash-avatar'),
        conn: inView('.ws-conn'),
        save: inView('.chip-save'),
        bars: Math.round(document.querySelector('.topbar').getBoundingClientRect().width),
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      };
    });
    check('360px → banner, avatar + connection reachable, bars fit viewport',
      ro2.banner === true && ro2.avatar === true && ro2.conn === true && ro2.save === true
        && ro2.bars === 360 && ro2.sw <= ro2.iw + 1, JSON.stringify(ro2));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
    const back = await page.evaluate(() => ({
      banner: !!document.querySelector('.ws-ro-banner'),
      notesDisabled: (document.querySelector('.ws-notes textarea') || {}).disabled,
    }));
    check('back at 1440×900 → editing restored', back.banner === false && back.notesDisabled === false, JSON.stringify(back));


    check('no page, console or HTTP errors, no unanswered requests', errors.length === 0 && h.unhandled.length === 0, [...errors, ...h.unhandled].slice(0, 5).join(' | ') || 'clean');
  } finally {
    await h.close();
  }
  process.exit(done('P4a editor frame') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
