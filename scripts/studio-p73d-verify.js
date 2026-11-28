// P7 3D turntable + Undo/Redo — acceptance in a real browser, offline
// (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p73d-verify.js
//
// Undo/Redo: a pad drag on the PCB tab is one history step. Ctrl+Z saves the
// design without design.pcb again, Ctrl+Shift+Z saves it back, and the
// shortcuts sheet documents both.
// 3D: the tab loads its chunk and raises the board model (src/canvas/fab.ts)
// as a slab with a shadow, side walls, a top face, one body per part and its
// pads; the caption counts the parts and dragging orbits the board.
const { open, tally, sleep, until, studio } = require('./studio-offline-harness');

const { ok, skip, done } = tally();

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
  const { board } = fab.fabOf(design, m.refdesMap(m.listComps(design)));

  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design });
  const { page } = h;
  // What the page last stored: the stand-in keeps the design it was PATCHed.
  const hasPcb = () => !!(h.project.design && h.project.design.pcb && Object.keys(h.project.design.pcb).length);
  try {
    console.log('\n▸ Undo / Redo');
    await page.locator('.view-tab', { hasText: 'PCB' }).click();
    await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 10000 });
    await until(async () => /^\d+\/\d+$/.test(await page.locator('.pcb-stage[data-routed]').getAttribute('data-routed')));

    const pb = await page.locator('.pcb-pad').first().boundingBox();
    ok(!!pb, 'a pad is on the PCB stage');
    if (pb) {
      await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
      await page.mouse.down();
      await page.mouse.move(pb.x + pb.width / 2 + 80, pb.y + pb.height / 2 + 60, { steps: 10 });
      await page.mouse.up();
    }
    ok(await until(hasPcb, 5000) && h.saves.length === 1, 'dragging it saves design.pcb: one history step');

    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+z');
    ok(await until(() => !hasPcb(), 5000) && h.saves.length === 2, 'undo (Ctrl+Z) walks back: the design is saved without design.pcb');
    await page.keyboard.press('Control+Shift+z');
    ok(await until(hasPcb, 5000) && h.saves.length === 3 && JSON.stringify(h.saves[2].pcb) === JSON.stringify(h.saves[0].pcb),
      'redo (Ctrl+Shift+Z) walks forward: the same placement is saved again');

    await page.keyboard.press('?');
    const sheet = page.locator('.dialog, [role="dialog"]').last();
    await sheet.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const sheetText = await sheet.textContent().catch(() => '');
    ok(!!sheetText && /⌘Z \/ ⇧⌘Z/.test(sheetText), 'the shortcuts sheet lists ⌘Z / ⇧⌘Z');
    await page.keyboard.press('Escape');
    await sleep(300);

    console.log('\n▸ 3D turntable');
    await page.locator('.view-tab', { hasText: '3D' }).click();
    await page.waitForSelector('.three-stage', { timeout: 10000 });
    await until(async () => await page.locator('.p3d-part').count() > 0, 5000);
    ok(await page.locator('.p3d-top').count() === 1, 'the board slab has its top face');
    ok(await page.locator('.p3d-face').count() >= 4, 'and its side walls');
    ok(await page.locator('.p3d-shadow').count() === 1, 'and a drop shadow');
    ok(board.parts.length === 2 && await page.locator('.p3d-part').count() === board.parts.length, `one body per part of the board model: ${board.parts.length}`);
    ok(await page.locator('.p3d-pad').count() === board.pads.length, `with its pads: ${board.pads.length}`);
    const caption = await page.locator('.pcb-ref').textContent();
    ok(new RegExp(`^${board.parts.length} parts`).test(caption || ''), `the caption counts the parts (${caption})`);

    const yaw0 = await page.getAttribute('.three-stage', 'data-yaw');
    const box = await page.locator('.three-stage').boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 130, box.y + box.height / 2, { steps: 12 });
      await page.mouse.up();
    }
    await sleep(400);
    const yaw1 = await page.getAttribute('.three-stage', 'data-yaw');
    ok(!!yaw0 && !!yaw1 && yaw0 !== yaw1, `dragging orbits the board (yaw ${yaw0} → ${yaw1})`);

    console.log('\n▸ Back to the schematic');
    await page.locator('.view-tab', { hasText: 'Schematic' }).click();
    await sleep(600);
    ok(await page.locator('.stage').count() === 1, 'the canvas is mounted again');
    ok(await page.locator('.c-wire-group, .c-part').count() >= 2, 'with the parts on it');

    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P7 3D view + undo/redo') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
