// P18 fabrication export — acceptance in a real browser, offline
// (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p18-fab-export-verify.js
//
// Part 1 — a board that routes fully: the PCB tab draws real pads and routed
//   copper on both layers with nothing dashed, and it is the board model's
//   copper, not a sketch; panning and zooming do not route again; a part
//   moves and turns. The 3D tab shows the same board. Export offers the
//   fabrication files, IPC-2581 (P22) among them; each is downloaded, read
//   back from disk and compared with the board model.

// Part 2 — a board the router cannot finish: the PCB tab leaves the missing
//   connections dashed and counts them, the checklist names them, the Gerber
//   and IPC-2581 downloads are refused with that reason, and the rest still
//   downloads.
// Part 3 — pads too close: the clearance check fails by name and distance and
//   refuses the Gerbers and IPC-2581.
// Part 4 — a board one routing pass cannot finish (P20): the PCB tab shows the
//   copper rip-up and retry arrives at, every connection made, and the Gerbers
//   are offered.
// Part 5 — the ground pour (P20): the switch on the PCB tab works by mouse and
//   by keyboard, is stored in the design and can be undone; the tab draws the
//   rectangles the model poured; the checklist and the README say what was
//   poured, the bottom copper Gerber carries it as regions, and a board with
//   no ground net says why nothing was poured.
// Part 6 — routing by hand (P20): the mode is shown; a connection is drawn
//   with the mouse (pad, point, layer change with its via, pad), stored in the
//   design, kept by the router and still there after a reload; with the
//   keyboard alone a track is picked and deleted, the deletion undone, a net
//   locked, and a track drawn across another net's pad, which the PCB tab
//   shows as a fault and the Gerber download refuses until it is deleted.
//
// The boards are the shared fixtures (studio/app/tests/fab-fixtures.mts). The
// files' contents are read back by independent tools in
// scripts/studio-p18-fab-verify.mjs and scripts/studio-p22-ipc2581-verify.mjs;
// here the point is that the browser hands over the same bytes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { open, tally } = require('./studio-offline-harness');

const { ok, done } = tally();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APP = path.join(__dirname, '..', 'studio', 'app');

async function until(cond, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await sleep(100); }
  return false;
}

// The Studio's own modules, for what the board model says the page must show.
async function model() {
  const load = (p) => import(path.join(APP, p));
  const [fixtures, m, fab, pcb, solid, exporters, gerber] = await Promise.all([
    load('tests/fab-fixtures.mts'), load('src/canvas/model.ts'), load('src/canvas/fab.ts'),
    load('src/canvas/pcb.ts'), load('src/canvas/solid.ts'), load('src/panels/exporters.ts'), load('src/canvas/gerber.ts'),
  ]);
  const fabOf = (design) => fab.fabOf(design, m.refdesMap(m.listComps(design)));
  const fabOnce = (design) => fab.fabOf(design, m.refdesMap(m.listComps(design)), { ripup: 0 });
  return { fixtures, fabOf, fabOnce, pcb, solid, exporters, gerber };
}

const stage = (page) => page.locator('.pcb-stage[data-routed]');
const routedAttr = (page) => stage(page).getAttribute('data-routed');
const status = (page) => page.locator('[data-testid=pcb-status]').innerText();
const openPcb = async (page) => {
  await page.locator('.view-tab', { hasText: 'PCB' }).click();
  // The stage shows a placeholder while its chunk loads, then "pending" until the board is routed.
  await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 10000 });
  await until(async () => /^\d+\/\d+$/.test(await routedAttr(page)));
};
const openExport = async (page) => {
  await page.click('.ws-proj-menu');
  await page.locator('.ovm-item:has-text("Export")').click();
  await page.waitForSelector('.dialog[aria-label="Export"] .exp-check-list', { timeout: 10000 });
  await until(async () => await page.locator('[data-check=pending]').count() === 0);
};
const check = (page, key) => page.locator(`.exp-check-item[data-check="${key}"]`);
const checkText = async (page, key) => (await check(page, key).count() ? check(page, key).innerText() : '');
const button = (page, key) => page.locator(`.exp-${key}`);
async function download(page, key) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), button(page, key).click()]);
  return { name: dl.suggestedFilename(), bytes: fs.readFileSync(await dl.path()) };
}
const count = (text, re) => (text.match(re) || []).length;

async function routedBoard(M) {
  console.log('\n▸ Part 1 — a board that routes fully');
  const design = M.fixtures.mixed();
  const want = M.fabOf(design);
  const { board, routing } = want;
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await routedAttr(page) === `${routing.connections}/${routing.connections}` && await stage(page).getAttribute('data-check') === 'pass',
      `the PCB tab routes all ${routing.connections} connections and the clearance check passes (${await routedAttr(page)}, ${await stage(page).getAttribute('data-check')})`);
    ok(await status(page) === `${routing.routed} of ${routing.connections} connections routed · clearance check passed`, `it says so (${await status(page)})`);
    const top = await page.locator('.pcb-copper.pcb-l-top').count();
    const bottom = await page.locator('.pcb-copper.pcb-l-bottom').count();
    ok(top === routing.tracks.filter((t) => t.layer === 0).length && bottom === routing.tracks.filter((t) => t.layer === 1).length && top > 0 && bottom > 0,
      `routed copper is drawn on both layers: ${top} top tracks, ${bottom} bottom tracks, as the board model has them`);
    ok(await page.locator('.pcb-via').count() === routing.vias.length && routing.vias.length > 0, `with its ${routing.vias.length} vias`);
    ok(await page.locator('.pcb-rat').count() === 0, 'and no dashed connection');
    const firstTop = routing.tracks.find((t) => t.layer === 0);
    const drawn = await page.locator('.pcb-copper.pcb-l-top').first().evaluate((el) => ({ d: el.getAttribute('d'), w: getComputedStyle(el).strokeWidth }));
    const r3 = (v) => String(Math.round(v * 1000) / 1000);
    ok(drawn.d === firstTop.pts.map((p, i) => `${i ? 'L' : 'M'}${r3(p.x)},${r3(p.y)}`).join(' ') && parseFloat(drawn.w) === firstTop.width,
      `a track on screen is the model's polyline at the rule's width (${drawn.w})`);

    ok(await page.locator('.pcb-pad').count() === board.pads.length, `every pad is drawn: ${board.pads.length}`);
    const smd = board.pads.filter((p) => !p.drill).length;
    ok(await page.locator('rect.pcb-pad-smd').count() === smd && await page.locator('.pcb-pad-tht').count() === board.pads.length - smd,
      `in its real shape: ${smd} rectangular surface-mount pads, ${board.pads.length - smd} drilled through-hole pads`);
    const r1 = board.parts.find((p) => p.id === 'r1');
    const pad = board.pads[r1.pads[0]];
    const box = await page.locator('.pcb-pad[data-comp="r1"]').first().evaluate((el) => ({ w: el.getAttribute('width'), h: el.getAttribute('height'), x: el.getAttribute('x') }));
    ok(Number(box.w) === 0.54 && Number(box.h) === 0.64 && Math.abs(Number(box.x) - (pad.x - 0.27)) < 1e-9, `the 0402 resistor has its IPC-7351 pads, ${box.w} × ${box.h} mm`);
    const refs = await page.locator('.pcb-part').evaluateAll((els) => els.map((e) => e.getAttribute('data-ref')));
    ok(JSON.stringify(refs) === JSON.stringify(board.parts.map((p) => p.ref)) && refs.includes('R1') && !refs.some((r) => /^RE|^LE/.test(r)),
      `parts carry the designators the rest of the Studio uses (${refs.slice(0, 6).join(', ')}, …)`);
    ok(await page.locator('.pcb-part.is-generic').count() === board.parts.filter((p) => p.fp.generic).length, 'the parts on a generic header are marked');
    ok(/top copper .* bottom copper .* dashed = not routed/.test((await page.locator('.pcb-legend').innerText()).replace(/\s+/g, ' ')), 'the legend names the two layers and what dashed means');

    // Pan and zoom move the picture; they do not route.
    const computes = () => page.evaluate(() => window.__zsLayout && window.__zsLayout.computes);
    const before = await computes();
    const host = await stage(page).boundingBox();
    await page.mouse.move(host.x + host.width / 2, host.y + 30);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, i % 2 ? 120 : -120);
    await page.mouse.down();
    await page.mouse.move(host.x + host.width / 2 + 60, host.y + 60, { steps: 5 });
    await page.mouse.up();
    await sleep(200);
    ok(before >= 1 && await computes() === before && (await page.evaluate(() => window.__zsLayout.mode)) === 'worker',
      `zooming and panning did not route again (routed ${before} time, in the worker)`);

    // Move a part, then turn it: both are stored, and the board is routed again.
    const grip = await page.locator('.pcb-pad[data-comp="c3"]').first().boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 + 30, grip.y + grip.height / 2 + 24, { steps: 6 });
    await page.mouse.up();
    ok(await until(async () => h.saves.length === 1), 'dragging a part saves the design');
    const moved = h.saves[0].pcb && h.saves[0].pcb.c3;
    const c3 = board.parts.find((p) => p.id === 'c3');
    ok(moved && moved.x > c3.x && moved.y > c3.y && moved.x % 0.5 === 0, `with the part's new centre on the 0.5 mm grid (${moved && moved.x}, ${moved && moved.y})`);
    await until(async () => /^\d+ of \d+ connections routed/.test(await status(page)));
    ok(await computes() === before + 1, 'and the board is routed again, once');
    await page.locator('.pcb-pad[data-comp="c3"]').first().dblclick();
    ok(await until(async () => h.saves.length === 2) && h.saves[1].pcb.c3.rot === 90 && h.saves[1].pcb.c3.x === moved.x, 'a double-click turns it a quarter turn and keeps its place');
    await until(async () => /^\d+ of \d+ connections routed/.test(await status(page)));

    await page.locator('.view-tab', { hasText: '3D' }).click();
    await page.waitForSelector('.three-stage', { timeout: 10000 });
    ok(await page.locator('.p3d-part').count() === board.parts.length && await page.locator('.p3d-hole').count() === 4 && await page.locator('.p3d-pad').count() === board.pads.length,
      `the 3D tab shows the same board: ${board.parts.length} bodies, ${board.pads.length} pads, 4 mounting holes`);

    // ── Export: the files, read back from disk ────────────────────────────────────
    const now = M.fabOf(h.saves[1]);     // the board as it stands after the move and the turn
    await openExport(page);
    const routingRow = await checkText(page, 'routing');
    ok(new RegExp(`^${now.routing.routed} of ${now.routing.connections} connections routed`).test(routingRow), `the checklist reports the routing (${routingRow})`);
    ok(/^Clearance check (passed|failed)/.test(await checkText(page, 'clearance')), `and the clearance check (${await checkText(page, 'clearance')})`);
    ok(/^2 parts have a generic pin header instead of a real footprint: .*Arduino Uno.*DHT22.*The part will not drop into those holes$/.test(await checkText(page, 'footprints')),
      'it names the parts that only have a generic header');
    ok(/^GND is a net label: no footprint/.test(await checkText(page, 'labels')), 'and says the ground symbol is a label, not a part');
    ok(/^V1 is a two-pin power header: pad 1 on VCC, pad 2 on GND$/.test(await checkText(page, 'power-0')), 'and what the supply became');
    ok(await page.locator('.exp-fab-chip').count() === 0 && !/ships later|coming soon/i.test(await page.locator('.exp-panel').innerText()), 'nothing is labelled “ships later” any more');

    const gerbersOk = now.routing.unrouted.length === 0 && now.check.ok;
    ok(await button(page, 'gerber').isEnabled() === gerbersOk && await button(page, 'ipc2581').isEnabled() === gerbersOk
      && await button(page, 'pnp').isEnabled() && await button(page, 'stl').isEnabled() && await button(page, 'step').isEnabled(),
    'Gerber, IPC-2581, pick and place, STL and STEP can be downloaded');
    const ipcNote = await page.locator('[data-format=ipc2581] .exp-note').innerText();
    ok(/^One IPC-2581 revision C file/.test(ipcNote) && /It specifies a 1\.6 mm board with 1 oz copper on both layers\. It states no material, finish or tolerance/.test(ipcNote) && await page.locator('.exp-dl-off').count() === 0,
      'IPC-2581 says what it holds and what it does not state; no format is listed as not offered');

    if (gerbersOk) {
      const zip = await download(page, 'gerber');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p18-'));
      const file = path.join(dir, zip.name);
      fs.writeFileSync(file, zip.bytes);
      const test = spawnSync('unzip', ['-t', file], { encoding: 'utf8' });
      const names = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' }).stdout.trim().split('\n');
      ok(zip.name === 'offline-harness-board-gerbers.zip' && test.status === 0 && /No errors detected/.test(test.stdout), `the Gerber package downloads as ${zip.name} and unzip finds no errors`);
      const expected = ['F_Cu.gtl', 'B_Cu.gbl', 'F_Mask.gts', 'B_Mask.gbs', 'F_Silkscreen.gto', 'Edge_Cuts.gm1', 'PTH.drl', 'NPTH.drl'].map((s) => `offline-harness-board-${s}`).concat('README.txt');
      ok(JSON.stringify(names) === JSON.stringify(expected), `it holds the ${names.length} files, in order: ${names.map((n) => n.replace('offline-harness-board-', '')).join(', ')}`);
      const entry = (suffix) => spawnSync('unzip', ['-p', file, suffix === 'README.txt' ? suffix : `offline-harness-board-${suffix}`], { encoding: 'utf8' }).stdout;
      const topCu = entry('F_Cu.gtl');
      const segs = (layer) => now.routing.tracks.filter((t) => t.layer === layer).reduce((n, t) => n + t.pts.length - 1, 0);
      ok(topCu.includes('%TF.FileFunction,Copper,L1,Top*%') && topCu.includes('%FSLAX46Y46*%') && topCu.includes('%MOMM*%')
        && count(topCu, /D03\*/g) === now.board.pads.length + now.routing.vias.length && count(topCu, /D01\*/g) === segs(0),
      `top copper: ${count(topCu, /D03\*/g)} flashes (pads and vias) and ${count(topCu, /D01\*/g)} strokes, the board on screen`);
      const botCu = entry('B_Cu.gbl');
      ok(count(botCu, /D03\*/g) === now.board.pads.filter((p) => p.drill > 0).length + now.routing.vias.length && count(botCu, /D01\*/g) === segs(1),
        `bottom copper: ${count(botCu, /D03\*/g)} flashes (through-hole pads and vias) and ${count(botCu, /D01\*/g)} strokes`);
      ok(count(entry('PTH.drl'), /^X/gm) === now.board.pads.filter((p) => p.drill > 0).length + now.routing.vias.length && count(entry('NPTH.drl'), /^X/gm) === 4,
        `drill files: ${count(entry('PTH.drl'), /^X/gm)} plated holes, 4 mounting holes`);
      ok(new RegExp(`${now.routing.routed} of ${now.routing.connections} connections routed`).test(entry('README.txt')) && /Arduino Uno\) 1×7 pin header/.test(entry('README.txt')),
        'the README repeats the routing result and the generic headers');
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const pnp = await download(page, 'pnp');
    const rows = pnp.bytes.toString('utf8').trimEnd().split('\n');
    const size = M.pcb.boardSize(now.board);
    const c3row = rows.map((r) => r.split(',')).find((c) => c[0] === now.board.parts.find((p) => p.id === 'c3').ref);
    ok(pnp.name === 'offline-harness-board-pick-and-place.csv' && rows[0] === M.exporters.PNP_HEADER && rows.length === 1 + now.board.parts.length
      && rows.slice(1).every((r) => { const c = r.split(','); return Number(c[3]) > 0 && Number(c[3]) < size.w && Number(c[4]) > 0 && Number(c[4]) < size.h; }),
    `pick and place: ${rows.length - 1} parts, every centre inside the ${size.w.toFixed(2)} × ${size.h.toFixed(2)} mm board`);
    ok(c3row && c3row[5] === '90' && c3row[7] === 'THT', `the turned capacitor is listed at 90° (${c3row && c3row.join(',')})`);

    const stl = await download(page, 'stl');
    const tris = stl.bytes.readUInt32LE(80);
    let volume = 0;
    for (let i = 0; i < tris; i++) {
      const v = Array.from({ length: 9 }, (_, k) => stl.bytes.readFloatLE(84 + 50 * i + 12 + 4 * k));
      volume += v[0] * (v[4] * v[8] - v[5] * v[7]) - v[1] * (v[3] * v[8] - v[5] * v[6]) + v[2] * (v[3] * v[7] - v[4] * v[6]);
    }
    volume /= 6;
    const solids = M.solid.solidsOf(now.board);
    const analytic = solids.reduce((s, x) => s + M.solid.volumeOf(x, M.solid.FACETS), 0);
    ok(stl.name === 'offline-harness-board-board.stl' && stl.bytes.length === 84 + 50 * tris && Math.abs(volume - analytic) / analytic < 1e-5,
      `STL: ${tris} triangles enclosing ${volume.toFixed(2)} mm³; the ${solids.length} solids come to ${analytic.toFixed(2)} mm³`);

    const step = await download(page, 'step');
    const text = step.bytes.toString('utf8');
    ok(step.name === 'offline-harness-board-board.step' && text.startsWith('ISO-10303-21;') && count(text, /MANIFOLD_SOLID_BREP\(/g) === solids.length && /END-ISO-10303-21;\s*$/.test(text),
      `STEP: ${count(text, /MANIFOLD_SOLID_BREP\(/g)} B-rep solids`);
    ok(text === M.exporters.boardStep(now.board, 'Offline harness board', /FILE_NAME\('[^']*','([^']*)'/.exec(text)[1]), 'the same bytes the exporter builds for this board');

    if (gerbersOk) {
      const ipc = await download(page, 'ipc2581');
      const xml = ipc.bytes.toString('utf8');
      const stamp = (/ origination="([^"]*)"/.exec(xml) || [])[1];
      const rev = Number((/ fileRevisionId="(\d+)"/.exec(xml) || [])[1]);
      const nets = now.board.nets.filter((n) => n.pads.length).length;
      ok(ipc.name === 'offline-harness-board-ipc2581.xml' && xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<IPC-2581 revision="C" ')
        && count(xml, /<Component /g) === now.board.parts.length && count(xml, /<LogicalNet /g) === nets && count(xml, /<Polyline>/g) === now.routing.tracks.length,
      `IPC-2581 downloads as ${ipc.name}: ${count(xml, /<Component /g)} parts, ${count(xml, /<LogicalNet /g)} nets, ${count(xml, /<Polyline>/g)} tracks, the board on screen`);
      ok(rev === h.project.revision && Math.abs(Date.parse(stamp) - Date.now()) < 120000, `it is stamped with the project's revision (${rev}) and the time of the download (${stamp})`);
      ok(xml === M.exporters.boardIpc2581(now, 'Offline harness board', rev, stamp), 'the same bytes the exporter builds for this board, revision and time');
    }

    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function unroutedBoard(M) {
  console.log('\n▸ Part 2 — a board the router cannot finish');
  const design = M.fixtures.caged();
  const { routing } = M.fabOf(design);
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await routedAttr(page) === '0/2' && routing.unrouted.length === 2, 'the PCB tab routes none of the two connections of the caged resistor');
    ok(await status(page) === '0 of 2 connections routed · clearance check passed', `and says so; what is on the board still keeps its clearances (${await status(page)})`);
    ok(await page.locator('.pcb-rat').count() === 2 && await page.locator('.pcb-copper').count() === 0, 'the two missing connections are dashed lines; no copper is invented for them');
    const nets = await page.locator('.pcb-rat').evaluateAll((els) => els.map((e) => e.getAttribute('data-net')).sort());
    ok(JSON.stringify(nets) === JSON.stringify(['RET', 'SIG']), `they are the nets ${nets.join(' and ')}`);

    await openExport(page);
    const row = await checkText(page, 'routing');
    ok(/^0 of 2 connections routed; 2 are not: R1 pad \d to R2 pad \d \((SIG|RET)\), R1 pad \d to R2 pad \d \((SIG|RET)\)\. Move the parts apart on the PCB tab$/.test(row), `the checklist says how many are unrouted, and which (${row})`);
    ok(await check(page, 'routing').evaluate((el) => el.classList.contains('fail')), 'as a failed check');
    ok(await button(page, 'gerber').isDisabled() && await button(page, 'gerber').getAttribute('title') === row, 'the Gerber download is refused, with that reason on the button');
    const refused = await page.locator('[data-format=gerber] .exp-refused').innerText();
    ok(refused === `Not available for this board: ${row}`, 'and written beside it');
    ok(await button(page, 'ipc2581').isDisabled() && await button(page, 'ipc2581').getAttribute('title') === row
      && await page.locator('[data-format=ipc2581] .exp-refused').innerText() === `Not available for this board: ${row}`, 'IPC-2581 carries the same copper and is refused the same way, with the same reason');
    ok(await page.locator('.exp-refused').count() === 2 && await button(page, 'pnp').isEnabled() && await button(page, 'stl').isEnabled() && await button(page, 'step').isEnabled(),
      'pick and place, STL and STEP do not depend on the copper and stay available');
    ok(await page.locator('.exp-blocked').count() === 0 && await button(page, 'json').isEnabled(), 'and so do the native formats');
    const json = JSON.parse((await download(page, 'json')).bytes.toString('utf8'));
    ok(json.format === 'zaplabs-design' && json.design.components.length === 6, 'the design itself still downloads');
    const pnp = (await download(page, 'pnp')).bytes.toString('utf8').trimEnd().split('\n');
    ok(pnp.length === 7 && pnp.filter((r) => /,90,top,THT,generic pin header$/.test(r)).length === 2, 'the placement file lists the six parts, the two upright headers at 90°');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function tooClose(M) {
  console.log('\n▸ Part 3 — pads too close');
  const h = await open({ design: M.fixtures.overlapped() });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await stage(page).getAttribute('data-check') === 'fail' && /^1 of 1 connection routed · clearance check failed \(\d+\)$/.test(await status(page)), `the PCB tab says the clearance check failed (${await status(page)})`);
    await openExport(page);
    const row = await checkText(page, 'clearance');
    ok(/^Clearance check failed \(\d+ problems?\): R1 pad 2 is 0\.1 mm from R2 pad 1 on the top layer; the rule is 0\.2 mm/.test(row), `the checklist names the pads and the distance (${row})`);
    ok(await button(page, 'gerber').isDisabled() && (await page.locator('[data-format=gerber] .exp-refused').innerText()).includes('Clearance check failed'), 'and the Gerber download is refused for it');
    ok(await button(page, 'ipc2581').isDisabled() && await page.locator('[data-format=ipc2581] .exp-refused').innerText() === await page.locator('[data-format=gerber] .exp-refused').innerText(), 'and so is IPC-2581, in the same words');
    ok(/^R1 and R2 overlap on the PCB: move them apart on the PCB tab$/.test(await checkText(page, 'overlaps')), 'the overlapping parts are named too');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function rippedBoard(M) {
  console.log('\n▸ Part 4 — a board that needs rip-up and retry');
  const design = M.fixtures.boxed();
  const want = M.fabOf(design);
  const once = M.fabOnce(design);
  const { routing } = want;
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    ok(once.routing.unrouted.length === 1 && routing.unrouted.length === 0 && routing.ripup && routing.ripup.kept === 1,
      `one pass leaves ${once.routing.unrouted.length} of ${routing.connections} connections with no path; a retry that takes up other nets routes it`);
    ok(await routedAttr(page) === `${routing.connections}/${routing.connections}` && await stage(page).getAttribute('data-check') === 'pass',
      `the PCB tab shows all ${routing.connections} routed and the clearance check passed (${await status(page)})`);
    const r3 = (v) => String(Math.round(v * 1000) / 1000);
    const drawn = await page.locator('.pcb-copper').evaluateAll((els) => els.map((e) => e.getAttribute('d')).sort());
    const model = routing.tracks.map((t) => t.pts.map((p, i) => `${i ? 'L' : 'M'}${r3(p.x)},${r3(p.y)}`).join(' ')).sort();
    ok(JSON.stringify(drawn) === JSON.stringify(model) && await page.locator('.pcb-via').count() === routing.vias.length,
      `every track on screen is one of the model's ${routing.tracks.length}, with its ${routing.vias.length} vias: the worker routed the same way`);
    ok(await page.locator('.pcb-rat').count() === 0, 'nothing is dashed');
    await openExport(page);
    ok(/^9 of 9 connections routed/.test(await checkText(page, 'routing')) && await button(page, 'gerber').isEnabled(), 'the checklist agrees and the Gerbers are offered');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function pouredBoard(M) {
  console.log('\n▸ Part 5 — the ground pour');
  const design = M.fixtures.blink();
  const want = M.fabOf({ ...design, fab: { pour: true } });
  const pour = want.routing.pours[0];
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    const tool = page.locator('.pcb-tool', { hasText: 'Ground pour' });
    ok(await page.locator('.pcb-tools[role=toolbar]').count() === 1 && await tool.getAttribute('aria-pressed') === 'false'
      && await stage(page).getAttribute('data-pour') === 'off' && await page.locator('.pcb-pour').count() === 0,
    'the PCB tab has a "Ground pour" switch, off, and no pour is drawn');
    const before = await status(page);
    await tool.click();
    ok(await until(async () => h.saves.length === 1) && h.saves[0].fab && h.saves[0].fab.pour === true, 'switching it on saves design.fab.pour = true');
    ok(await until(async () => await stage(page).getAttribute('data-pour') === 'on') && await tool.getAttribute('aria-pressed') === 'true', 'the board is routed again with the pour, and the switch shows as on');
    const drawn = await page.locator('.pcb-pour').evaluate((el) => ({ d: el.getAttribute('d'), rects: el.getAttribute('data-rects'), net: el.getAttribute('data-net'), cls: el.getAttribute('class'), fill: getComputedStyle(el).fill, events: getComputedStyle(el).pointerEvents }));
    const r3 = (v) => String(Math.round(v * 1000) / 1000);
    ok(drawn.d === pour.rects.map((r) => `M${r3(r.x0)},${r3(r.y0)}H${r3(r.x1)}V${r3(r.y1)}H${r3(r.x0)}Z`).join('') && Number(drawn.rects) === pour.rects.length && drawn.net === 'GND',
      `the pour on screen is the model's ${pour.rects.length} rectangles on GND`);
    ok(/pcb-l-bottom/.test(drawn.cls) && drawn.fill !== 'none' && drawn.events === 'none', `drawn filled, as bottom copper, and it does not take clicks meant for parts (${drawn.fill})`);
    ok(await status(page) === `${before} · ground pour ${Math.round(pour.area)} mm² on GND` && await stage(page).getAttribute('data-check') === 'pass', `the status says so and the clearance check passes with it (${await status(page)})`);
    ok(await page.locator('.pcb-copper').count() === want.routing.tracks.length, 'the tracks are the ones the board had: the pour is laid over them');

    await openExport(page);
    const row = await checkText(page, 'pour');
    ok(row === `Ground pour on the bottom layer, joined to GND: ${r3(pour.area)} mm², ${pour.relieved} through-hole pad on thermal spokes` && await button(page, 'gerber').isEnabled(), `the checklist reports the pour (${row})`);
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p20-'));
    const file = path.join(dir, zip.name);
    fs.writeFileSync(file, zip.bytes);
    const entry = (name) => spawnSync('unzip', ['-p', file, name], { encoding: 'utf8' }).stdout;
    const bottom = entry('offline-harness-board-B_Cu.gbl');
    ok(count(bottom, /^G36\*$/gm) === pour.rects.length && count(bottom, /^G37\*$/gm) === pour.rects.length && bottom.includes('%TA.AperFunction,Conductor*%\n%TO.N,GND*%\nG36*') && bottom.includes('G37*\n%TD*%'),
      `the bottom copper Gerber carries it as ${count(bottom, /^G36\*$/gm)} regions with their attributes`);
    const ipc = (await download(page, 'ipc2581')).bytes.toString('utf8');
    ok(count(ipc, /<Contour>/g) === pour.rects.length
      && ipc === M.exporters.boardIpc2581(want, 'Offline harness board', Number(/ fileRevisionId="(\d+)"/.exec(ipc)[1]), / origination="([^"]*)"/.exec(ipc)[1]),
    `the IPC-2581 file carries it as ${count(ipc, /<Contour>/g)} filled rectangles on GND, the bytes the exporter builds`);
    ok(bottom === M.gerber.copperGerber(want.board, want.routing, 1) && !entry('offline-harness-board-F_Cu.gtl').includes('G36*'), 'the same bytes the exporter builds for this board; the top copper has no region');
    ok(/Ground pour: bottom layer, joined to GND, .* mm2 in \d+ rectangles/.test(entry('README.txt')), 'the README says what was poured');
    fs.rmSync(dir, { recursive: true, force: true });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog[aria-label="Export"]', { state: 'detached', timeout: 5000 }).catch(() => {});

    // By keyboard: the switch is a button, so focus and Space work it.
    await tool.focus();
    await page.keyboard.press('Space');
    ok(await until(async () => h.saves.length === 2) && !(h.saves[1].fab && h.saves[1].fab.pour) && await until(async () => await stage(page).getAttribute('data-pour') === 'off')
      && await page.locator('.pcb-pour').count() === 0, 'Space on the focused switch turns the pour off again; the design no longer asks for it and none is drawn');
    await page.locator('.pcb-outline').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    ok(await until(async () => await stage(page).getAttribute('data-pour') === 'on') && await tool.getAttribute('aria-pressed') === 'true', 'undo brings the pour back');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }

  // A board with no ground net: the switch is taken, nothing is poured, and it says why.
  const g = await open({ design: { ...M.fixtures.crossed(), fab: { pour: true } } });
  try {
    await openPcb(g.page);
    ok(await stage(g.page).getAttribute('data-pour') === 'none' && await g.page.locator('.pcb-pour').count() === 0
      && /· no ground pour: the board has no ground net: nothing was poured$/.test(await status(g.page)), `a board with no ground net pours nothing and says why (${await status(g.page)})`);
    await openExport(g.page);
    ok(await checkText(g.page, 'pour') === 'Ground pour asked for, not made: the board has no ground net: nothing was poured' && await check(g.page, 'pour').evaluate((el) => el.classList.contains('warn')),
      'and the checklist carries it as a warning');
  } finally {
    await g.close();
  }
}

async function byHandBoard(M) {
  console.log('\n▸ Part 6 — routing by hand');
  const design = M.fixtures.blink();
  const plain = M.fabOf(design);
  const padIndex = (ref, num) => plain.board.pads.find((p) => plain.board.parts[p.part].ref === ref && p.num === num).index;
  const pad = (page, ref, num) => page.locator(`.pcb-pad[data-pad="${padIndex(ref, num)}"]`);
  const attr = (page, name) => stage(page).getAttribute(name);
  const note = (page) => page.locator('[data-testid=pcb-note]').innerText();
  const tool = (page, text) => page.locator('.pcb-tool', { hasText: text });
  const routed = async (page) => { await until(async () => /^\d+\/\d+$/.test(await routedAttr(page))); };
  // Board millimetres to a point on the page, through the view the stage is showing.
  const at = async (page, x, y) => {
    const t = await page.locator('.pcb-svg > g').getAttribute('transform');
    const [, tx, ty, k] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(t).map(Number);
    const box = await stage(page).boundingBox();
    return { x: box.x + tx + x * k, y: box.y + ty + y * k };
  };
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await attr(page, 'data-mode') === 'move' && await tool(page, 'Move parts').getAttribute('aria-pressed') === 'true' && await page.locator('[data-testid=pcb-mode]').count() === 0,
      'the PCB tab opens in "Move parts", and says so on its toolbar');
    await tool(page, 'Route by hand').click();
    ok(await attr(page, 'data-mode') === 'route' && await tool(page, 'Route by hand').getAttribute('aria-pressed') === 'true' && await tool(page, 'Move parts').getAttribute('aria-pressed') === 'false'
      && /^Route by hand · top layer · pick a pad to start/.test(await page.locator('.pcb-mode-now').innerText()),
    `"Route by hand" is a mode with a visible banner (${await page.locator('.pcb-mode-now').innerText()})`);
    ok(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('pcb-stage')) && await stage(page).getAttribute('tabindex') === '0'
      && /Arrow keys move the cursor/.test(await page.locator('#pcb-route-keys').innerText()) && await stage(page).getAttribute('aria-describedby') === 'pcb-route-keys'
      && (await stage(page).evaluate((el) => getComputedStyle(el).cursor)) === 'crosshair',
    'the board takes the keyboard, its keys are written out and described to assistive technology, and the pointer is a crosshair');

    // ── with the mouse: pad, point, layer change, pad ────────────────────────────
    await pad(page, 'R1', '1').click();
    ok(await attr(page, 'data-draft') === '1' && /^D13 from R1 pad 1 on the top layer/.test(await note(page)), `a click on a pad starts a track on its net (${await note(page)})`);
    await pad(page, 'U1', '2').click();
    ok(await attr(page, 'data-draft') === '1' && await note(page) === 'U1 pad 2 is on GND; this track is on D13.', `a pad of another net is refused, with the reason (${await note(page)})`);
    const p1 = await at(page, 16.75, 4);
    await page.mouse.click(p1.x, p1.y);
    ok(await attr(page, 'data-draft') === '2' && await page.locator('.pcb-draft').count() === 1, 'a click on the board adds a point; the track so far is drawn');
    await tool(page, 'Layer: top').click();
    ok(await attr(page, 'data-layer') === 'bottom' && await page.locator('.pcb-draft-via').count() === 1 && /^Via at /.test(await note(page)) && await tool(page, 'Layer: bottom').count() === 1,
      `changing layer drops a via where the track stands (${await note(page)})`);
    const p2 = await at(page, 19.25, 4);
    await page.mouse.click(p2.x, p2.y);
    await pad(page, 'U1', '3').click();
    ok(await until(async () => h.saves.length === 1), 'ending on a pad of the same net saves the design');
    const stored = h.saves[0].fab;
    const model = M.fixtures.byHand().fab;
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    ok(stored && stored.tracks.length === 2 && stored.vias.length === 1 && stored.tracks.every((t, i) => t.net === 'sig' && t.layer === model.tracks[i].layer && t.width === 0.25 && t.route === 'r1'
      && t.pts.length === model.tracks[i].pts.length && t.pts.every((q, k) => near(q.x, model.tracks[i].pts[k].x) && near(q.y, model.tracks[i].pts[k].y)))
      && near(stored.vias[0].x, 16.75) && near(stored.vias[0].y, 4) && stored.vias[0].d === 0.8 && stored.vias[0].drill === 0.4,
    'design.fab holds what was drawn: a top track, a via, a bottom track, in board millimetres, on the net');
    await routed(page);
    const want = M.fabOf(h.saves[0]);
    ok(await attr(page, 'data-fixed') === '2' && await page.locator('.pcb-copper.pcb-manual').count() === 2 && await page.locator('.pcb-via.pcb-manual').count() === 1
      && await routedAttr(page) === '3/3' && await attr(page, 'data-check') === 'pass',
    `the board is routed again around it: 3 of 3, clearance check passed, the drawn copper marked as such (${await status(page)})`);
    ok(want.routing.tracks.filter((t) => !t.manual && want.board.nets[t.net].name === 'D13').length === 0 && await page.locator('.pcb-copper').count() === want.routing.tracks.length
      && / · 2 tracks drawn by hand or locked$/.test(await status(page)),
    'the autorouter added nothing to the net drawn by hand, and the status counts the drawn tracks');
    ok(await attr(page, 'data-mode') === 'route' && await page.locator('.pcb-pour').count() === 0, 'the mode is still "Route by hand" after the edit');

    // ── it is in the design: a reload shows the same copper ────────────────────────
    await page.reload();
    await openPcb(page);
    await routed(page);
    ok(await attr(page, 'data-fixed') === '2' && await page.locator('.pcb-copper.pcb-manual').count() === 2 && await attr(page, 'data-mode') === 'move', 'after a reload the drawn tracks are still on the board');
    await openExport(page);
    ok(/^3 of 3 connections routed/.test(await checkText(page, 'routing')) && /^Clearance check passed/.test(await checkText(page, 'clearance')) && await button(page, 'gerber').isEnabled(), 'and the checklist passes them: the Gerbers are offered');
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p20-'));
    fs.writeFileSync(path.join(dir, zip.name), zip.bytes);
    const entry = (name) => spawnSync('unzip', ['-p', path.join(dir, zip.name), name], { encoding: 'utf8' }).stdout;
    ok(entry('offline-harness-board-B_Cu.gbl') === M.gerber.copperGerber(want.board, want.routing, 1) && count(entry('offline-harness-board-B_Cu.gbl'), /D01\*/g) === 2
      && /4 tracks \(2 drawn by hand or locked\), 1 vias/.test(entry('README.txt')), 'the bottom copper Gerber carries the two hand-drawn strokes, and the README counts them');
    const ipc = (await download(page, 'ipc2581')).bytes.toString('utf8');
    ok(count(ipc, /<Polyline>/g) === 4 && count(ipc, /padUsage="VIA"/g) === 2
      && ipc === M.exporters.boardIpc2581(want, 'Offline harness board', Number(/ fileRevisionId="(\d+)"/.exec(ipc)[1]), / origination="([^"]*)"/.exec(ipc)[1]),
    'the IPC-2581 file carries the drawn tracks and their via as ordinary copper, the bytes the exporter builds');
    fs.rmSync(dir, { recursive: true, force: true });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog[aria-label="Export"]', { state: 'detached', timeout: 5000 }).catch(() => {});

    // ── with the keyboard alone ────────────────────────────────────────────────────
    await tool(page, 'Route by hand').focus();
    await page.keyboard.press('Enter');
    ok(await attr(page, 'data-mode') === 'route' && await page.evaluate(() => document.activeElement.classList.contains('pcb-stage')), 'Enter on the focused button enters the mode and hands the keyboard to the board');
    await page.keyboard.press('t');
    ok(await page.locator('.pcb-copper.is-picked').count() === 1 && await page.locator('.pcb-copper.is-picked').getAttribute('data-manual') === 't1' && await tool(page, 'Delete track').count() === 1,
      `T picks a track; a hand-drawn one offers "Delete track" (${await note(page)})`);
    await page.keyboard.press('Delete');
    ok(await until(async () => h.saves.length === 2) && !h.saves[1].fab.tracks && !h.saves[1].fab.vias, 'Delete removes it with the rest of its connection: both tracks and the via are gone from the design');
    await routed(page);
    ok(await attr(page, 'data-fixed') === '0' && await routedAttr(page) === '3/3', 'and the connection goes back to the autorouter');
    await page.keyboard.press('Control+z');
    ok(await until(async () => await attr(page, 'data-fixed') === '2'), 'undo brings the drawn connection back');
    await page.keyboard.press('Control+Shift+z');
    ok(await until(async () => await attr(page, 'data-fixed') === '0'), 'and redo takes it away again');
    await routed(page);

    // Lock a routed net: T to one of its tracks, L.
    await stage(page).focus();
    await page.keyboard.press('t');
    const lockName = await page.locator('.pcb-copper.is-picked').getAttribute('data-net');
    ok(await tool(page, `Lock ${lockName}`).count() === 1 && /a routed track/.test(await note(page)), `a routed track offers "Lock ${lockName}"`);
    const savesBefore = h.saves.length;
    await page.keyboard.press('l');
    ok(await until(async () => h.saves.length === savesBefore + 1), 'L stores the net\'s copper in the design');
    const lockedDesign = h.saves[h.saves.length - 1];
    const lockedNet = plain.board.nets.findIndex((n) => n.name === lockName);
    const was = M.fabOf(h.saves[savesBefore - 1]).routing.tracks.filter((t) => t.net === lockedNet);
    ok(lockedDesign.fab.tracks.length === was.length && JSON.stringify(lockedDesign.fab.tracks.map((t) => t.pts)) === JSON.stringify(was.map((t) => t.pts)), `as the autorouter had it: ${was.length} track${was.length === 1 ? '' : 's'}, point for point`);
    await routed(page);
    ok(await attr(page, 'data-fixed') === String(was.length) && await routedAttr(page) === '3/3' && await attr(page, 'data-check') === 'pass', 'the board is the same board, with that net now fixed');

    // A track drawn across another net's pad: N to a pad, Enter, arrows, Enter, N, Enter.
    await page.keyboard.press('n');
    await page.keyboard.press('n');
    ok(/^U1 pad 3, D13\.$/.test(await note(page)), `N walks the cursor from pad to pad and says which it is on (${await note(page)})`);
    await page.keyboard.press('Enter');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
    const cur = await page.locator('.pcb-cursor').evaluate((el) => [Number(el.getAttribute('data-x')), Number(el.getAttribute('data-y'))]);
    ok(cur[0] === 21.5 && cur[1] === 1.5, `the arrow keys move the cursor on the 0.25 mm grid (${cur.join(', ')} mm)`);
    await page.keyboard.press('Enter');
    await page.keyboard.press('n');
    ok(/^R1 pad 1, D13\.$/.test(await note(page)) && await attr(page, 'data-draft') === '2', 'while drawing, N goes to the pads of the net being drawn');
    const n0 = h.saves.length;
    await page.keyboard.press('Enter');
    ok(await until(async () => h.saves.length === n0 + 1), 'Enter on that pad ends the track and saves it');
    await routed(page);
    const bad = M.fabOf(h.saves[h.saves.length - 1]);
    const fault = bad.check.violations.find((v) => /hand-drawn/.test(v.text));
    ok(fault && /D13 hand-drawn track touches R1 pad 2|R1 pad 2 touches D13 hand-drawn track/.test(fault.text) && await attr(page, 'data-check') === 'fail',
      `the copper check fails on it by name (${fault && fault.text})`);
    const listed = await page.locator('[data-testid=pcb-faults]').innerText();
    ok(listed.includes(bad.check.violations[0].text) && await page.locator('.pcb-fault').count() >= 1, 'the PCB tab lists the fault and rings the place');
    await openExport(page);
    const row = await checkText(page, 'clearance');
    ok(/^Clearance check failed \(\d+ problems?\): /.test(row) && row.includes(bad.check.violations[0].text) && await check(page, 'clearance').evaluate((el) => el.classList.contains('fail'))
      && await button(page, 'gerber').isDisabled() && (await page.locator('[data-format=gerber] .exp-refused').innerText()).startsWith('Not available for this board: ')
      && await button(page, 'ipc2581').isDisabled(),
    `the checklist fails the clearance row with it and the Gerber and IPC-2581 downloads are refused (${row})`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog[aria-label="Export"]', { state: 'detached', timeout: 5000 }).catch(() => {});
    // Pick it and delete it: the board is sound again.
    await stage(page).focus();
    const drawnId = h.saves[h.saves.length - 1].fab.tracks.find((t) => t.route).id;
    let guard = 0;
    do { await page.keyboard.press('t'); guard += 1; } while (guard < 12 && await page.locator('.pcb-copper.is-picked').getAttribute('data-manual') !== drawnId);
    const n1 = h.saves.length;
    await tool(page, 'Delete track').click();
    ok(await until(async () => h.saves.length === n1 + 1) && await until(async () => await attr(page, 'data-check') === 'pass') && await page.locator('[data-testid=pcb-faults]').count() === 0,
      'deleting the track clears the fault');
    ok(await page.evaluate(() => document.activeElement.classList.contains('pcb-stage')), 'and the keyboard is back on the board after the toolbar button');
    // Escape: out of a track, then out of the mode.
    await page.keyboard.press('n');
    await page.keyboard.press('Enter');
    const drafting = await attr(page, 'data-draft');
    await page.keyboard.press('Escape');
    const cancelled = await attr(page, 'data-draft');
    await page.keyboard.press('Escape');
    ok(drafting === '1' && cancelled === '0' && await attr(page, 'data-mode') === 'move' && await page.locator('[data-testid=pcb-mode]').count() === 0, 'Escape drops the track being drawn, then leaves the mode');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// Run every part, or only the ones named: node scripts/studio-p18-fab-export-verify.js 2 3
(async () => {
  const M = await model();
  const all = [routedBoard, unroutedBoard, tooClose, rippedBoard, pouredBoard, byHandBoard];
  const pick = process.argv.slice(2).map(Number);
  for (const [i, part] of all.entries()) if (!pick.length || pick.includes(i + 1)) await part(M);
  process.exit(done('P18 fabrication export') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
