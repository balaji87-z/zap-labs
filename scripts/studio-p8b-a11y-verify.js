// P8b acceptance — a11y (spec §14 + canvas §10.20).
// Browser: the canvas text summary (live counts + selection) is wired into
// the stage's aria-describedby and follows selection; the stage and the
// objects search input both show a real :focus-visible ring (the search
// input used to strip it entirely); finished design-check counts announce
// politely; the agent conversation is a live region; and the app-wide
// reduced-motion floor collapses transitions to an instant step while the
// default keeps them moving. Harness boards are prefix-scoped and always
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p8b-a11y-verify.js
const { open, tally, sleep } = require('./studio-offline-harness');

const { ok, skip, done } = tally();

const design = {
  components: [
    { id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603' },
    { id: 'ca', type: 'capacitor', name: 'C?', x: 200, y: 260, value: '100n', footprint: '0603' },
  ],
  nets: [{ id: 'n1', name: 'SIG', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] }],
  wires: [{ id: 'w1', points: [300, 500, 560, 500], net: 'SIG', width: '0.1' }],
  texts: [],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design });
  const { page } = h;
  const errors = h.errors;

  try {

    /* ── §10.20 text summary: describedby + live counts ────────────────────── */
    const desc = (await page.getAttribute('.stage-svg', 'aria-describedby')) || '';
    ok(desc.includes('ws-canvas-help') && desc.includes('ws-canvas-summary'),
      `stage describes help + summary (${desc})`);
    const sumOk = await page.waitForFunction(() => {
      const el = document.getElementById('ws-canvas-summary');
      return el && el.textContent === 'Canvas: 2 parts, 1 net, 1 wire — nothing selected';
    }, null, { timeout: 8000 }).then(() => true).catch(() => false);
    ok(sumOk, 'summary states the board counts and empty selection');

    /* ── summary follows selection (Objects tree → canvas cross-probe) ────── */
    await page.click('#ptab-objects');
    await page.waitForSelector('.obj-tree', { timeout: 5000 });
    await page.locator('.obj-row[data-kind="parts"]:has(.obj-name:text-is("R1"))').click();
    const selOk = await page.waitForFunction(() => {
      const el = document.getElementById('ws-canvas-summary');
      return el && el.textContent === 'Canvas: 2 parts, 1 net, 1 wire — 1 selected: R1';
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    ok(selOk, 'summary announces the selection (1 selected: R1)');

    /* ── :focus-visible rings — stage via real Tab walk, search input direct ─ */
    let reachedStage = false;
    for (let i = 0; i < 60 && !reachedStage; i++) {
      await page.keyboard.press('Tab');
      reachedStage = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('stage-svg'));
    }
    ok(reachedStage, 'stage-svg is reachable by Tab');
    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = getComputedStyle(el);
      return { fv: el.matches(':focus-visible'), style: cs.outlineStyle, width: cs.outlineWidth };
    });
    ok(ring.fv && ring.style === 'solid' && parseFloat(ring.width) >= 2,
      `stage shows a 2px focus-visible ring (${ring.style} ${ring.width})`);

    await page.focus('.obj-search-input');
    const searchRing = await page.evaluate(() => {
      const el = document.querySelector('.obj-search-input');
      const cs = getComputedStyle(el);
      return { fv: el.matches(':focus-visible'), style: cs.outlineStyle, width: cs.outlineWidth };
    });
    ok(searchRing.fv && searchRing.style === 'solid' && parseFloat(searchRing.width) >= 2,
      `objects search input shows its ring back (${searchRing.style} ${searchRing.width})`);

    /* ── checks: finished counts announce politely ────────────────────────── */
    await page.click('button[aria-label^="Design check status"]');
    await page.waitForSelector('.checkspanel', { timeout: 5000 });
    const runBtn = page.locator('.checkspanel button', { hasText: 'Run checks' });
    if (await runBtn.count()) await runBtn.click();
    const countsOk = await page.waitForFunction(() =>
      [...document.querySelectorAll('.checkspanel [role="status"]')]
        .some((el) => /^Design checks: \d+ errors?, \d+ warnings?, \d+ infos?\./.test((el.textContent || '').trim())),
    null, { timeout: 12000 }).then(() => true).catch(() => false);
    ok(countsOk, 'finished check counts announce via role=status');

    /* ── save chip + agent conversation are live regions ──────────────────── */
    ok((await page.locator('.chip-save[aria-live="polite"]').count()) === 1,
      'save status chip is a polite live region');
    if (await page.locator('.dock-left.rail').count()) {
      await page.click('button[aria-label="Expand agent dock"]');
    }
    // The conversation scroller only exists once a turn starts — use the empty
    // state's own try-prompt to open one, then assert it's a live region.
    await page.waitForSelector('.agentdock-empty', { timeout: 5000 });
    await page.locator('.agentdock-empty button.linklike', { hasText: 'Add an LED' }).click();
    await page.waitForSelector('.agentdock-scroll[aria-live="polite"][aria-label="Agent conversation"]', { timeout: 5000 });
    ok(true, 'agent conversation is a polite live region');

    /* ── reduced-motion floor: instant under reduce, moving by default ────── */
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sleep(150);
    const reduced = await page.evaluate(() => getComputedStyle(document.querySelector('.panel-tab')).transitionDuration);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await sleep(150);
    const normal = await page.evaluate(() => getComputedStyle(document.querySelector('.panel-tab')).transitionDuration);
    const secs = (s) => parseFloat(s) || 0;
    ok(secs(reduced) < 0.02, `reduced-motion collapses transitions (${reduced})`);
    ok(secs(normal) > 0.05, `default keeps them (${normal})`);

    ok(errors.length === 0, 'no console/page errors');
    errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P8b accessibility') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
