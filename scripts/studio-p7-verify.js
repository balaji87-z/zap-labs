// P7 PCB view — acceptance in a real browser, offline
// (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p7-verify.js
//
// The PCB tab opens on a board with design data and draws what the board
// model (src/canvas/fab.ts) holds for it: every footprint body and pad, the
// outline, the routed copper and nothing dashed. Dragging a pad stores the
// part's placement in design.pcb. Back on the Schematic tab the canvas is
// still there.
//
// The expected numbers come from the Studio's own modules, not from this
// file, so the harness follows the router and the footprint library.
const { open, tally, sleep, until, studio } = require('./studio-offline-harness');

const { ok, skip, done } = tally();

// Two parts joined by one net.
const design = {
  components: [
    { id: 'c1', type: 'mcu', name: 'MCU', x: 200, y: 200, rotation: 0 },
    { id: 'c2', type: 'led', name: 'LED', x: 420, y: 320, rotation: 0 },
  ],
  nets: [
    { id: 'n1', name: 'SIG', connections: [{ componentId: 'c1', pinId: 'Pin1' }, { componentId: 'c2', pinId: 'Pin1' }] },
  ],
};

(async () => {
  const [m, fab] = await Promise.all([studio('src/canvas/model.ts'), studio('src/canvas/fab.ts')]);
  const { board, routing } = fab.fabOf(design, m.refdesMap(m.listComps(design)));

  console.log('\n▸ PCB view');
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design });
  const { page } = h;
  try {
    const pcbTab = page.locator('.view-tab', { hasText: 'PCB' });
    ok(!(await pcbTab.isDisabled()), 'the PCB tab is enabled on a board with design data');
    await pcbTab.click();
    // The stage shows a placeholder while its chunk loads, then "pending" until the board is routed.
    await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 10000 });
    const stage = page.locator('.pcb-stage[data-routed]');
    await until(async () => /^\d+\/\d+$/.test(await stage.getAttribute('data-routed')));

    ok(board.parts.length === 2 && await page.locator('.pcb-body').count() === board.parts.length, `one footprint body per part: ${board.parts.length}`);
    ok(board.pads.length >= 2 && await page.locator('.pcb-pad').count() === board.pads.length, `every pad of the board model is drawn: ${board.pads.length}`);
    const drawn = { routed: await stage.getAttribute('data-routed'), copper: await page.locator('.pcb-copper').count(), rats: await page.locator('.pcb-rat').count() };
    ok(drawn.routed === `${routing.routed}/${routing.connections}` && drawn.copper === routing.tracks.length && drawn.rats === routing.unrouted.length,
      `the copper is the board model's: ${drawn.routed} routed, ${drawn.copper} tracks, ${drawn.rats} dashed`);
    ok(routing.connections === 1 && routing.routed === 1 && drawn.copper >= 1 && drawn.rats === 0, 'the SIG net is routed copper, nothing left dashed');
    ok(await page.locator('.pcb-outline').count() === 1, 'the board outline is drawn');
    ok(await page.getAttribute('.view-tab.view-tab-active', 'aria-selected') === 'true' && /PCB/.test(await page.locator('.view-tab.view-tab-active').innerText()), 'the PCB tab is the selected one');

    // Drag a pad: the part's placement is stored in design.pcb.
    const pb = await page.locator('.pcb-pad').first().boundingBox();
    ok(!!pb, 'a pad can be grabbed');
    if (pb) {
      await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
      await page.mouse.down();
      await page.mouse.move(pb.x + pb.width / 2 + 80, pb.y + pb.height / 2 + 60, { steps: 10 });
      await page.mouse.up();
      await until(async () => h.saves.length > 0, 5000);
      const saved = h.saves[h.saves.length - 1];
      ok(!!(saved && saved.pcb && Object.keys(saved.pcb).length > 0), `dragging it saves the placement into design.pcb (${saved && saved.pcb ? Object.keys(saved.pcb).join(', ') : 'nothing saved'})`);
    }

    // Back to the schematic: it still renders after the tab swap.
    await page.locator('.view-tab', { hasText: 'Schematic' }).click();
    await sleep(500);
    ok(await page.locator('.stage').count() === 1, 'back on Schematic the canvas is mounted again');
    ok(await page.locator('.c-wire-group, .c-part').count() >= 2, 'with the parts on it');

    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P7 PCB view') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
