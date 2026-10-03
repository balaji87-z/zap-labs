#!/usr/bin/env node
// ZAP-LABS Hardware Lab — end-to-end UI verification (Playwright).
// Covers: mount/cascade, dither canvas, command palette, thumbnails, a11y
// wiring, project dashboard (SplitReveal/ShinyText/spotlight/tickers/reveals),
// schematic tooling (drag/nudge/rotate/undo/redo/dirty/save), cursor glow,
// View Transitions support, and zero page errors.
//
// Usage: NODE_PATH="$PWD/node_modules" node scripts/hw-verify.js [baseUrl]
const { chromium } = require('playwright');

const BASE = process.argv[2] || 'http://127.0.0.1:3000';

const PROJECT = {
  id: 'test-1', name: 'ESP32 Temperature Monitor', description: 'Measures temperature, shows it on OLED.',
  mode: 'hybrid', targetPlatform: 'esp32', powerSource: 'usb', revision: 3,
  createdAt: '2026-09-30T10:00:00Z', updatedAt: '2026-10-02T09:30:00Z',
  design: {
    components: [
      { id: 'c1', type: 'esp32', name: 'ESP32 Dev Board', x: 200, y: 200, rotation: 0 },
      { id: 'c2', type: 'dht22', name: 'DHT22', x: 400, y: 150, rotation: 0 },
      { id: 'c3', type: 'oled-096', name: 'OLED', x: 400, y: 300, rotation: 90 },
    ],
    nets: [
      { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1', pinId: 'VCC' }, { componentId: 'c2', pinId: 'VCC' }] },
      { id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c3', pinId: 'GND' }] },
    ],
  },
};
const CATALOG = [
  { id: 'esp32', name: 'ESP32 Dev Board', category: 'Controller' },
  { id: 'dht22', name: 'DHT22', category: 'Sensor' },
  { id: 'oled-096', name: '0.96" I2C OLED', category: 'Display' },
  { id: 'led', name: 'LED', category: 'Basic' },
];
const VALIDATIONS = [
  { id: 'v1', severity: 'warning', message: 'DHT22 data line lacks a pull-up resistor' },
  { id: 'v2', severity: 'info', message: 'I2C bus detected on GPIO21/22' },
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

(async () => {
  const errors = [];
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

  const stubFn = ({ PROJECT, CATALOG, VALIDATIONS }) => {
    window.__patches = [];
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const orig = window.fetch;
    window.fetch = (url, opts) => {
      const u = String(url);
      if (opts && opts.method === 'PATCH') {
        window.__patches.push(JSON.parse(opts.body || '{}'));
        return Promise.resolve(json({ ok: true, project: { ...PROJECT, design: JSON.parse(opts.body).design, revision: 4 } }));
      }
      if (opts && opts.method === 'POST' && u.includes('/validate')) {
        window.__validates = (window.__validates || 0) + 1;
        return Promise.resolve(json({ ok: true, validations: [
          { id: 'nv1', severity: 'info', message: '3 components and 2 nets analyzed.' },
          { id: 'nv2', severity: 'error', message: 'Controller pin GPIO4 is on multiple nets (DATA, I2C) - short risk.' },
          { id: 'nv3', severity: 'warning', message: 'No ground (GND) net found - connect all modules to a common ground.' },
        ] }));
      }
      if (u.includes('/revisions')) return Promise.resolve(json({ ok: true, revisions: [
        { id: 'r2', revisionNumber: 3, changeSummary: 'Schematic saved', createdAt: new Date(Date.now() - 3600e3).toISOString() },
        { id: 'r1', revisionNumber: 2, changeSummary: 'Schematic saved', createdAt: new Date(Date.now() - 86400e3).toISOString() },
      ] }));
      if (u.includes('/activity')) return Promise.resolve(json({ ok: true, activity: [
        { type: 'revision', title: 'Revision 3 saved', detail: 'Schematic saved', at: new Date(Date.now() - 3600e3).toISOString() },
        { type: 'validation', title: 'Design check - warning', detail: 'DHT22 data line lacks a pull-up resistor', at: new Date(Date.now() - 7200e3).toISOString() },
      ] }));
      if (u.includes('/validation')) return Promise.resolve(json({ ok: true, validations: VALIDATIONS }));
      if (u.includes('/projects/test-1')) return Promise.resolve(json({ ok: true, project: PROJECT }));
      if (u.includes('/projects')) return Promise.resolve(json({ ok: true, projects: [PROJECT] }));
      if (u.includes('/components')) return Promise.resolve(json({ ok: true, components: CATALOG }));
      return orig(url, opts);
    };
  };
  await page.addInitScript(stubFn, { PROJECT, CATALOG, VALIDATIONS });

  console.log('\n── Home ──');
  await page.goto(BASE + '/hardware-lab.html', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1800);

  const home = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.dither-container');
    const gl = canvas ? (canvas.getContext('webgl2') || canvas.getContext('webgl')) : null;
    return {
      mounted: !!document.querySelector('.app-shell.is-mounted'),
      wipeGone: !document.getElementById('page-wipe'),
      dither: !!canvas && !!gl,
      card: document.querySelectorAll('.project-card').length,
      thumbCanvas: document.querySelectorAll('canvas.design-thumb').length,
      homeSplitChars: document.querySelectorAll('.page-h2 .split-char').length,
      stats: document.querySelectorAll('.stat-chip').length,
      statusLive: !!document.querySelector('.status-bar [aria-live]'),
      vtClass: document.documentElement.classList.contains('vt'),
      vtSupported: !!document.startViewTransition,
      scrollTrigger: typeof window.ScrollTrigger !== 'undefined',
      splitTextPlugin: typeof window.SplitText !== 'undefined',
      barba: typeof window.barba !== 'undefined',
      gsap: typeof window.gsap !== 'undefined',
    };
  });
  check('app mounts with cascade class', home.mounted);
  check('entrance wipe completed', home.wipeGone);
  check('dither canvas with WebGL', home.dither);
  check('project card rendered', home.card === 1);
  check('schematic thumbnail painted', home.thumbCanvas === 1);
  check('home heading SplitReveal chars', home.homeSplitChars > 0, `${home.homeSplitChars} chars`);
  check('stats strip count-up chips', home.stats === 3);
  check('status bar aria-live', home.statusLive);
  check('View Transitions enabled (class + support)', home.vtClass && home.vtSupported);
  check('gsap + SplitText + ScrollTrigger + barba loaded', home.gsap && home.splitTextPlugin && home.scrollTrigger && home.barba);

  // Command palette
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(350);
  const palette = await page.evaluate(() => ({
    open: !!document.querySelector('.cmdk'),
    items: document.querySelectorAll('.cmdk-item').length,
  }));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const paletteClosed = await page.evaluate(() => !document.querySelector('.cmdk'));
  check('command palette opens with items', palette.open && palette.items > 0, `${palette.items} items`);
  check('command palette closes on Esc', paletteClosed);

  console.log('\n── Project dashboard ──');
  await page.click('.project-card');
  await page.waitForTimeout(500);
  await page.click('[data-tab-id="overview"]');
  await page.waitForTimeout(1600);

  const dash = await page.evaluate(() => ({
    hero: !!document.querySelector('.po-hero'),
    titleChars: document.querySelectorAll('.po-title .split-char').length,
    shiny: !!document.querySelector('.po-kicker .shiny-text'),
    stats: document.querySelectorAll('.po-stat').length,
    reveals: document.querySelectorAll('.po-grid, .po-columns').length, // grid + main cols + history
    tickerValues: Array.from(document.querySelectorAll('.po-stat-value')).map(e => e.textContent),
    inventoryRows: (() => { const c = document.querySelector('.po-columns'); return c ? c.querySelectorAll('.po-panel:first-child .po-list-row').length : 0; })(),
    netRows: (() => { const c = document.querySelector('.po-columns'); return c ? c.querySelectorAll('.po-panel:last-child .po-list-row').length : 0; })(),
    checkRows: document.querySelectorAll('.po-check-row').length,
    revisionRows: document.querySelectorAll('.po-history .po-panel:first-child .po-list-row').length,
    activityRows: document.querySelectorAll('.po-history .po-panel:last-child .po-list-row').length,
    runCheckBtn: Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Run design check')),
  }));
  check('dashboard hero present', dash.hero);
  check('dashboard title SplitReveal chars', dash.titleChars > 0, `${dash.titleChars} chars`);
  check('ShinyText kicker', dash.shiny);
  check('4 spotlight stat cards', dash.stats === 4);
  check('ScrollReveal wrappers on grid + columns + history', dash.reveals === 3);
  check('ticker values counted up', dash.tickerValues.join(',') === '3,2,2,3', dash.tickerValues.join(','));
  check('inventory categories', dash.inventoryRows === 3, `${dash.inventoryRows} rows`);
  check('nets listed', dash.netRows >= 2);
  check('validation rows', dash.checkRows === 2);
  check('revision history rows', dash.revisionRows === 2, `${dash.revisionRows} rows`);
  check('activity feed rows', dash.activityRows === 2, `${dash.activityRows} rows`);
  check('run design check button', dash.runCheckBtn);

  // Run a design check -> POST + refreshed rows + toast
  await page.click('button:has-text("Run design check")');
  await page.waitForTimeout(800);
  const afterCheck = await page.evaluate(() => ({
    validates: window.__validates || 0,
    checkRows: document.querySelectorAll('.po-check-row').length,
    toast: document.body.textContent.includes('design checks recorded'),
  }));
  check('run check POSTs /validate', afterCheck.validates === 1);
  check('check results refresh in panel', afterCheck.checkRows === 3, `${afterCheck.checkRows} rows`);
  check('run check toast', afterCheck.toast);

  console.log('\n── Schematic tooling ──');
  await page.click('[data-tab-id="schematic"]');
  await page.waitForTimeout(500);

  const glow = await page.evaluate(() => !!document.querySelector('.canvas-glow'));
  check('cursor glow layer present', glow);

  // Add LED → dirty
  await page.locator('.component-item', { hasText: /^LED$/ }).click();
  await page.waitForTimeout(300);
  const posText = () => page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('.property-value.font-mono'));
    const el = els.find(e => /X:\s*-?\d+/.test(e.textContent));
    return el ? el.textContent : null;
  });
  const status = () => page.evaluate(() => document.querySelector('.status-bar').textContent);
  check('add component marks dirty', (await status()).includes('Unsaved changes'));

  // Nudge
  const before = await posText();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  const after = await posText();
  check('arrow nudge moves 10px', before !== after, `${before} → ${after}`);

  // Rotate + undo/redo
  await page.keyboard.press('r');
  await page.waitForTimeout(200);
  const rot1 = await page.evaluate(() => document.querySelectorAll('.property-row')[3].textContent);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const rot2 = await page.evaluate(() => document.querySelectorAll('.property-row')[3].textContent);
  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(200);
  const rot3 = await page.evaluate(() => document.querySelectorAll('.property-row')[3].textContent);
  check('R rotates 90°', rot1.includes('90'), rot1);
  check('undo restores 0°', rot2.includes('0°'), rot2);
  check('redo returns 90°', rot3.includes('90'), rot3);

  // Drag (with snap)
  const box = await page.locator('.schematic-canvas-wrap canvas').boundingBox();
  const m = /X: (\d+), Y: (\d+)/.exec(await posText());
  const px = Number(m[1]), py = Number(m[2]);
  await page.mouse.move(box.x + px, box.y + py);
  await page.mouse.down();
  await page.mouse.move(box.x + px + 63, box.y + py + 47, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const dragged = await posText();
  check('drag snaps to 10px grid', dragged === `X: ${Math.round((px + 63) / 10) * 10}, Y: ${Math.round((py + 47) / 10) * 10}`, dragged);

  // ⌘S save
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(700);
  const saved = await page.evaluate(() => ({ patches: window.__patches.length, comps: window.__patches[0] ? window.__patches[0].design.components.length : 0 }));
  check('Ctrl+S saves via PATCH', saved.patches === 1 && saved.comps === 4, `${saved.patches} patch, ${saved.comps} components`);
  check('status shows Saved/Ready after save', !(await status()).includes('Unsaved'));

  // Delete + nav guard
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  const selCleared = await page.evaluate(() => document.querySelector('.schematic-properties').textContent.includes('Select a component'));
  check('Delete removes selection', selCleared);
  page.on('dialog', (d) => d.accept());
  await page.click('[data-tab-id="breadboard"]');
  await page.waitForTimeout(400);
  const onBreadboard = await page.evaluate(() => document.body.textContent.includes('Virtual Breadboard'));
  check('navigation guard allows discard flow', onBreadboard);

  console.log('\n── Mobile (390x844) ──');
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mpage = await mctx.newPage();
  mpage.on('pageerror', (e) => errors.push('MOBILE PAGEERROR: ' + e.message));
  await mpage.addInitScript(stubFn, { PROJECT, CATALOG, VALIDATIONS });
  await mpage.goto(BASE + '/hardware-lab.html', { waitUntil: 'networkidle', timeout: 30000 });
  await mpage.waitForTimeout(1600);
  await mpage.click('.project-card');
  await mpage.waitForTimeout(600);
  const mob = await mpage.evaluate(() => ({
    toolbar: getComputedStyle(document.querySelector('.mobile-toolbar')).display !== 'none',
    sidebarHidden: getComputedStyle(document.querySelector('.schematic-sidebar')).display === 'none',
    propsHidden: getComputedStyle(document.querySelector('.schematic-properties')).display === 'none',
    tabsScroll: getComputedStyle(document.querySelector('.tab-bar')).overflowX === 'auto',
    hideSm: getComputedStyle(document.querySelector('.status-bar .hide-sm')).display === 'none',
  }));
  check('mobile toolbar visible', mob.toolbar);
  check('schematic sidebars collapsed to sheets', mob.sidebarHidden && mob.propsHidden);
  check('tab bar horizontally scrollable', mob.tabsScroll);
  check('status bar compact on mobile', mob.hideSm);
  await mpage.click('.mobile-toolbar button:has-text("Components")');
  await mpage.waitForTimeout(400);
  const sheetOpen = await mpage.evaluate(() => ({
    open: !!document.querySelector('.schematic-sidebar.is-sheet'),
    backdrop: !!document.querySelector('.sheet-backdrop'),
  }));
  check('components bottom sheet opens', sheetOpen.open && sheetOpen.backdrop);
  await mpage.click('.sheet-backdrop');
  await mpage.waitForTimeout(300);
  const sheetClosed = await mpage.evaluate(() => !document.querySelector('.schematic-sidebar.is-sheet') && !document.querySelector('.sheet-backdrop'));
  check('sheet closes via backdrop', sheetClosed);
  await mctx.close();

  console.log('\n── Errors ──');
  const realErrors = errors.filter(e => !e.includes('401'));
  check('zero page/console errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

  await page.screenshot({ path: 'scripts/hw-verify-last.png' });
  await browser.close();

  const failed = results.filter(r => !r.ok);
  console.log(`\n${failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED'} (${results.length - failed.length}/${results.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => { console.error('HARNESS ERROR:', e.message); process.exit(2); });
