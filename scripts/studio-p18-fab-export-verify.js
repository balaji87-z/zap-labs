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
// Part 7 — stored copper follows its part (P24): a part with a hand-drawn
//   connection is dragged and then turned; the design saved by each is the
//   move and the re-shaped copper together, the board shows it and says so,
//   and one undo takes both back. A connection between two pins of one part
//   moves and turns with it unchanged. A part dragged where no track can
//   reach it leaves its connection stretched, reported and stored as drawn.
//   While a track is drawn, a piece that would fail the check is shown and
//   named before it is placed, by mouse and by keyboard.
// Part 8 — fine-pitch packages (P23): a QFN-32 and an MSOP-8 are drawn with
//   their rounded pads and the exposed pad, every connection routed; the
//   Gerber download flashes each rounded pad as two rectangles and four
//   circles and the IPC-2581 download names it RectRound. An RP2040 at the
//   default track width is left unrouted, and the checklist and the refused
//   downloads say that the track is too wide and what width fits.
// Part 9 — parts on the bottom side (P25): a part is picked with the mouse
//   and turned over with the Flip button, another picked and turned over with
//   the keyboard alone (N, F); each is one saved design holding the side and
//   the copper re-shaped to follow, the board draws the part mirrored and
//   marked as a bottom part, the pick and what the flip did are announced,
//   the downloads are the exporters' bytes for the two-sided board, and one
//   undo takes each flip back with its copper. A header turned over carries
//   the loop between its own pins to the bottom layer. The 3D tab hangs the
//   bodies below the board and can show them from below.
// Part 10 — the board's outline and holes (P26): the Board control sets a
//   rectangle (the parts stay where they are), its width, height and corner
//   radius are typed, a corner is dragged and an edge moved with the keyboard;
//   holes are added, moved, resized and deleted; a circle and a polygon are
//   set, sized and reshaped, a corner added and removed. Each change is one
//   saved design that the board then draws, each is announced, an outline
//   that cannot be a board is refused with the reason, a part left over the
//   edge is named and refuses the copper files, the downloads of a rounded
//   board are the exporters' bytes with arcs in them, one undo takes back one
//   change, and Automatic removes what was set after saying so.
// Part 11 — four copper layers (P27): the Board control turns a two-layer
//   board into a four-layer one in one saved change, announced; the legend's
//   keys name the four layers, each inner one with a line pattern of its own,
//   and hide and show a layer by mouse and by keyboard without saving
//   anything; the ground pour goes to the inner layer under the top, can be
//   put on other layers too, and a supply net gets a plane on the other inner
//   layer, and the planes make connections that then have no track; a
//   connection is drawn by hand from a pad on the top, through a via,
//   on an inner layer picked by its button, and the layer is also picked with
//   V, Shift+V and the number keys, each step announced; the board draws that
//   copper as the model has it; the downloads are the exporters' bytes, with
//   two inner copper files and a four-layer IPC-2581 stack-up; one undo takes
//   the drawn connection back. Going back to two layers is asked about first,
//   keeps the inner track in the design, draws it as stray copper, fails the
//   check and refuses the Gerbers until the board has four layers again.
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
  const [fixtures, m, fab, pcb, solid, exporters, gerber, manual, silk, outline] = await Promise.all([
    load('tests/fab-fixtures.mts'), load('src/canvas/model.ts'), load('src/canvas/fab.ts'),
    load('src/canvas/pcb.ts'), load('src/canvas/solid.ts'), load('src/panels/exporters.ts'), load('src/canvas/gerber.ts'),
    load('src/canvas/pcbmanual.ts'), load('src/canvas/silk.ts'), load('src/canvas/outline.ts'),
  ]);
  const fabOf = (design) => fab.fabOf(design, m.refdesMap(m.listComps(design)));
  const fabOnce = (design) => fab.fabOf(design, m.refdesMap(m.listComps(design)), { ripup: 0 });
  return { fixtures, fabOf, fabOnce, pcb, solid, exporters, gerber, manual, silk, outline };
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
    // Well inside the board: the outline is a path, and the box Chromium reports for a path allows for mitred corners beyond its edge.
    await page.locator('.pcb-outline').click({ position: { x: 16, y: 16 } });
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
  // A save answers with the stored board, which replaces the one on the page and is routed a second time.
  // The page shows what was saved once the chip names the stored revision and the copper is back.
  const routed = async (page) => { await until(async () => await page.locator('.chip-save').innerText() === `Saved · rev ${h.project.revision}` && /^\d+\/\d+$/.test(await routedAttr(page))); };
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
    // Until the saved design is back on the page it still shows the board before the lock, routed: wait for the locked one.
    ok(await until(async () => await attr(page, 'data-fixed') === String(was.length) && await routedAttr(page) === '3/3' && await attr(page, 'data-check') === 'pass'), 'the board is the same board, with that net now fixed');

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
    // The track from the last point to that pad crosses R1 pad 2. The note names the pad and the fault
    // together, and the announcement of the fault, which lands a render later, leaves it as it is.
    const onPad = 'R1 pad 1, D13. From here the track touches R1 pad 2.';
    const there = await until(async () => await note(page) === onPad && await attr(page, 'data-draft') === '2' && await attr(page, 'data-draft-fault') === 'touches R1 pad 2', 5000);
    await sleep(400);
    ok(there && await note(page) === onPad, `while drawing, N goes to the pads of the net being drawn and says what the track to it would touch (${await note(page)})`);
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

async function followedBoard(M) {
  console.log('\n▸ Part 7 — stored copper follows its part');
  const attr = (page, name) => stage(page).getAttribute(name);
  const note = (page) => page.locator('[data-testid=pcb-note]').innerText();
  const tool = (page, text) => page.locator('.pcb-tool', { hasText: text });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const mm = (v) => String(Math.round(v * 1000) / 1000);
  const pathOf = (pts) => pts.map((q, i) => `${i ? 'L' : 'M'}${mm(q.x)},${mm(q.y)}`).join(' ');
  const drawn = (page, id) => page.locator(`.pcb-copper.pcb-manual[data-manual="${id}"]`).getAttribute('d');
  // The design the PCB tab must save for a placement: the move, and the copper settled on it.
  const settled = (design, pcb) => {
    const moved = { ...design, pcb: { ...design.pcb, ...pcb } };
    return M.manual.settleCopper(moved, M.fabOf(moved).board);
  };
  const at = async (page, x, y) => {
    const t = await page.locator('.pcb-svg > g').getAttribute('transform');
    const [, tx, ty, k] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(t).map(Number);
    const box = await stage(page).boundingBox();
    return { x: box.x + tx + x * k, y: box.y + ty + y * k };
  };
  const drag = async (page, from, to) => {
    const a = await at(page, from.x, from.y);
    const b = await at(page, to.x, to.y);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
  };
  // The page shows the board the model derives from this design: routed, checked, and the same stored copper.
  const shows = async (page, design, followed) => {
    const want = M.fabOf(design);
    const mine = want.routing.tracks.filter((t) => t.manual);
    return until(async () => await routedAttr(page) === `${want.routing.routed}/${want.routing.connections}` && await attr(page, 'data-check') === (want.check.ok ? 'pass' : 'fail')
      && await attr(page, 'data-followed') === followed && await attr(page, 'data-fixed') === String(mine.length)
      && (await Promise.all(mine.map(async (t) => await drawn(page, t.id) === pathOf(t.pts)))).every(Boolean));
  };

  // ── a connection drawn to a part: drag the part, turn it, undo ─────────────────────
  const start = M.fixtures.byHandPlaced();
  const h = await open({ design: start });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await shows(page, start, '0/0/0') && !/followed/.test(await status(page)), `the board opens with D13 as it was drawn (${await status(page)})`);
    const r1 = start.pcb.r1;
    await drag(page, r1, { x: 20.5, y: 6.5 });
    ok(await until(async () => h.saves.length === 1), 'dragging the resistor saves the design once');
    const moved = settled(start, { r1: { x: 20.5, y: 6.5 } });
    const pad = (design, id, num) => { const f = M.fabOf(design); return f.board.pads.find((q) => f.board.parts[q.part].id === id && q.num === num); };
    ok(same(h.saves[0].pcb, moved.design.pcb) && same(h.saves[0].fab, moved.design.fab) && same(moved.followed, { moved: 0, rerouted: 1, stretched: 0 }),
      'that one save holds the new place and the copper laid again to reach it, as the model settles it');
    const t1 = h.saves[0].fab.tracks[0];
    const p1 = pad(h.saves[0], 'r1', '1');
    ok(t1.id === 't1' && t1.route === 'r1' && near(t1.pts[0].x, p1.x) && near(t1.pts[0].y, p1.y) && same(t1.ends, [{ part: 'r1', pad: '1' }, null])
      && !same(t1.pts, start.fab.tracks[0].pts) && h.saves[0].fab.vias.length === 1 && h.saves[0].fab.vias[0].route === 'r1',
    'the stored track starts on the pad where it now is, under the same ids and route, still attached to it');
    ok(await shows(page, h.saves[0], '1/0/0'), `the board draws that copper, routes 3 of 3 around it and passes the check (${await status(page)})`);
    ok(/ · 2 tracks drawn by hand or locked · hand-drawn or locked copper followed its pads: 1 connection re-routed$/.test(await status(page)), 'and the status line says a connection was re-routed to follow its pads');
    ok(M.fabOf(h.saves[0]).routing.followed === undefined, 'stored like that, nothing is left for the next derivation to re-shape');

    await page.keyboard.press('Control+z');
    ok(await until(async () => h.saves.length === 2) && same(h.saves[1].pcb, start.pcb) && same(h.saves[1].fab, start.fab), 'one undo puts back the part and the copper as it was drawn');
    ok(await shows(page, start, '0/0/0') && !/followed/.test(await status(page)), 'and the board shows the drawn track again, with nothing said about following');
    await page.keyboard.press('Control+Shift+z');
    ok(await until(async () => h.saves.length === 3) && same(h.saves[2], h.saves[0]) && await shows(page, h.saves[0], '1/0/0'), 'redo brings back the move with its re-routed copper, and the status says so again');

    await page.locator('.pcb-pad[data-comp="r1"]').first().dblclick();
    ok(await until(async () => h.saves.length === 4) && h.saves[3].pcb.r1.rot === 90 && h.saves[3].pcb.r1.x === 20.5 && h.saves[3].pcb.r1.y === 6.5, 'a double-click turns the resistor a quarter turn');
    const turnedR1 = settled(h.saves[2], { r1: { x: 20.5, y: 6.5, rot: 90 } });
    const p1t = pad(h.saves[3], 'r1', '1');
    ok(same(h.saves[3].fab, turnedR1.design.fab) && near(h.saves[3].fab.tracks[0].pts[0].x, p1t.x) && near(h.saves[3].fab.tracks[0].pts[0].y, p1t.y) && !near(p1t.y, p1.y),
      'the same save holds the copper laid again to where the pad went');
    ok(await shows(page, h.saves[3], '1/0/0') && /1 connection re-routed$/.test(await status(page)), `the board passes the check with it (${await status(page)})`);
    await page.keyboard.press('Control+z');
    ok(await until(async () => h.saves.length === 5) && same(h.saves[4], h.saves[2]) && await shows(page, h.saves[2], '0/0/0'), 'undo takes back the turn and its copper together');

    // ── while drawing: a piece that would fail the check is shown before it is placed ──
    await page.keyboard.press('Control+z');
    await until(async () => h.saves.length === 6);
    ok(await shows(page, start, '0/0/0'), 'back on the board as drawn');
    const f0 = M.fabOf(start);
    const rules = f0.routing.rules;
    const fixed = { tracks: f0.routing.tracks.filter((t) => t.manual), vias: f0.routing.vias.filter((v) => v.manual) };
    const leda = f0.board.nets.findIndex((n) => n.name === 'LEDA');
    const p2 = pad(start, 'r1', '2');
    const fault = (a, b, layers = [0], width = 0.25) => M.manual.drawnFault(f0.board, rules, fixed, { net: leda, layers, a, b, width });
    await tool(page, 'Route by hand').click();
    await page.locator(`.pcb-pad[data-pad="${p2.index}"]`).click();
    ok(await attr(page, 'data-draft') === '1' && await attr(page, 'data-draft-fault') === null, 'a track started on R1 pad 2 (LEDA); nothing is wrong yet');
    const over = await at(page, 15, 3);
    await page.mouse.move(over.x, over.y);
    const said = fault(p2, { x: 15, y: 3 });
    ok(/^touches /.test(said) && await until(async () => await attr(page, 'data-draft-fault') === said) && await page.locator('.pcb-rubber.is-fault').count() === 1,
      `with the pointer across the next pad and the drawn D13 track, the piece being drawn is marked: it ${said}`);
    ok((await page.locator('.pcb-mode-now').innerText()).endsWith(` · from here the track ${said}`) && await note(page) === `From here the track ${said}.`,
      `the banner carries it and it is announced (${await note(page)})`);
    const clear = await at(page, 20, 4);
    await page.mouse.move(clear.x, clear.y);
    ok(fault(p2, { x: 20, y: 4 }) === '' && await until(async () => await attr(page, 'data-draft-fault') === null) && await page.locator('.pcb-rubber.is-fault').count() === 0, 'moved to open board, the mark goes');
    await page.mouse.click(clear.x, clear.y);
    ok(await attr(page, 'data-draft') === '2' && /^Point 1 at [\d.]+, [\d.]+ mm on the top layer\.$/.test(await note(page)) && await attr(page, 'data-draft-faults') === '0', `a point placed there is clear (${await note(page)})`);
    // By keyboard: eleven steps left bring the track onto the via of the drawn D13 connection.
    for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowLeft');
    const cur = await page.locator('.pcb-cursor').evaluate((el) => ({ x: Number(el.getAttribute('data-x')), y: Number(el.getAttribute('data-y')) }));
    const bad = fault({ x: 20, y: 4 }, cur);
    ok(cur.x === 17.25 && cur.y === 4 && bad === 'touches a D13 via'
      && await until(async () => await attr(page, 'data-draft-fault') === bad && await note(page) === `From here the track ${bad}.`),
    `the arrow keys walk the cursor to ${cur.x}, ${cur.y} mm, where the track ${bad}: marked and announced before Enter`);
    await page.keyboard.press('Enter');
    ok(await until(async () => await attr(page, 'data-draft') === '3' && await attr(page, 'data-draft-faults') === '1') && await page.locator('.pcb-draft-fault').count() === 1
      && (await note(page)).endsWith(` on the top layer. The track to it ${bad}.`), `placed all the same, the point is accepted, the piece stays marked and the note says why (${await note(page)})`);
    const before = h.saves.length;
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    ok(await attr(page, 'data-draft') === '0' && await attr(page, 'data-mode') === 'move' && h.saves.length === before, 'Escape drops the track: nothing was stored');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }

  // ── both ends on one part: the connection goes with it as it is ────────────────────
  const loop = M.fixtures.looped();
  const g = await open({ design: loop });
  try {
    await openPcb(g.page);
    ok(await shows(g.page, loop, '0/0/0'), 'a header with two of its pins joined by hand opens as drawn');
    const j2 = (() => { const f = M.fabOf(loop); return f.board.pads.find((q) => f.board.parts[q.part].id === 'j1' && q.num === '2'); })();
    await drag(g.page, j2, { x: j2.x + 5, y: j2.y - 1 });
    ok(await until(async () => g.saves.length === 1) && same(g.saves[0].pcb.j1, { x: 15, y: 9 }), 'the header is dragged 5 mm right and 1 mm up');
    const was = loop.fab.tracks[0].pts;
    const now = g.saves[0].fab.tracks[0].pts;
    ok(now.length === was.length && now.every((q, i) => near(q.x, was[i].x + 5) && near(q.y, was[i].y - 1)) && same(g.saves[0].fab.tracks[0].ends, loop.fab.tracks[0].ends),
      'the stored loop is the drawn loop moved by the same amount, point for point');
    ok(await shows(g.page, g.saves[0], '0/1/0') && /copper followed its pads: 1 connection moved whole$/.test(await status(g.page)), `the board shows it and says the connection moved whole (${await status(g.page)})`);
    await g.page.locator('.pcb-pad[data-comp="j1"]').first().dblclick();
    ok(await until(async () => g.saves.length === 2) && g.saves[1].pcb.j1.rot === 90, 'a double-click turns the header');
    const carried = M.fabOf(M.fixtures.P24_FIXTURES.carried()).routing.tracks.find((t) => t.manual).pts;
    const turnedLoop = g.saves[1].fab.tracks[0].pts;
    ok(turnedLoop.length === carried.length && turnedLoop.every((q, i) => near(q.x, carried[i].x) && near(q.y, carried[i].y)), 'the stored loop is turned with it about the header\'s centre');
    ok(await shows(g.page, g.saves[1], '0/1/0'), 'and the board passes the check with the turned loop');
    await g.page.keyboard.press('Control+z');
    await g.page.keyboard.press('Control+z');
    ok(await until(async () => g.saves.length === 4) && same(g.saves[3].fab, loop.fab) && same(g.saves[3].pcb, loop.pcb) && await shows(g.page, loop, '0/0/0'), 'two undos put the header and its loop back where they were drawn');
    ok(g.errors.length === 0 && g.unhandled.length === 0, `no console errors, no unanswered requests (${[...g.errors, ...g.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await g.close();
  }

  // ── nowhere to go: stretched, reported, and stored as it was drawn ─────────────────
  const fence = M.fixtures.fenced();
  const k = await open({ design: fence });
  try {
    await openPcb(k.page);
    ok(await shows(k.page, fence, '0/0/0') && await attr(k.page, 'data-check') === 'pass', 'the fenced board opens with SIG drawn by hand and the check passing');
    await drag(k.page, fence.pcb.r1, { x: 30, y: 30 });
    ok(await until(async () => k.saves.length === 1) && same(k.saves[0].pcb.r1, { x: 30, y: 30 }), 'the resistor is dragged into the cage of header pins');
    const want = M.fabOf(k.saves[0]);
    ok(same(k.saves[0].fab, fence.fab) && same(want.routing.followed, { moved: 0, rerouted: 0, stretched: 1 }), 'no track can follow it there: the stored copper is left as it was drawn');
    ok(await shows(k.page, k.saves[0], '0/0/1') && await attr(k.page, 'data-check') === 'fail'
      && / · hand-drawn or locked copper followed its pads: 1 connection stretched \(no clear path: see the check\)$/.test(await status(k.page)),
    `the board draws it stretched to the pad, fails the check and says so (${await status(k.page)})`);
    const listed = await k.page.locator('[data-testid=pcb-faults]').innerText();
    ok(/SIG hand-drawn track/.test(listed) && listed.includes(want.check.violations[0].text), `the fault list names the stretched track (${want.check.violations[0].text})`);
    await k.page.keyboard.press('Control+z');
    ok(await until(async () => k.saves.length === 2) && await shows(k.page, fence, '0/0/0') && await attr(k.page, 'data-check') === 'pass', 'undo: the part is back and the drawn track is whole again');
    ok(k.errors.length === 0 && k.unhandled.length === 0, `no console errors, no unanswered requests (${[...k.errors, ...k.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await k.close();
  }
}

async function finePitch(M) {
  console.log('\n▸ Part 8 — fine-pitch packages');
  const design = M.fixtures.megaQfn();
  const want = M.fabOf(design);
  const { board, routing } = want;
  const h = await open({ design });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await routedAttr(page) === `${routing.connections}/${routing.connections}` && routing.unrouted.length === 0 && await stage(page).getAttribute('data-check') === 'pass',
      `a QFN-32 at 0.5 mm pitch and an MSOP-8: all ${routing.connections} connections routed, clearance check passed (${await status(page)})`);
    const round = board.pads.filter((p) => p.r > 0);
    const drawn = await page.locator('rect.pcb-pad-smd').evaluateAll((els) => els.map((e) => ({ rx: Number(e.getAttribute('rx') || 0), w: Number(e.getAttribute('width')), h: Number(e.getAttribute('height')) })));
    ok(round.length === 40 && drawn.filter((d) => d.rx > 0).length === 40 && drawn.filter((d) => d.rx === 0.0625 && Math.min(d.w, d.h) === 0.25).length === 32,
      `the ${round.length} pads of the two packages are drawn with rounded corners (the QFN's 0.25 mm pads with a 0.0625 mm radius)`);
    ok(drawn.some((d) => d.w === 3.1 && d.h === 3.1 && d.rx === 0), 'and the exposed pad as a 3.1 mm square');
    const ep = board.pads.find((p) => p.num === '33');
    const title = await page.locator('.pcb-pad[data-comp="u1"][data-pin="EP"] title').textContent().catch(() => '');
    ok(board.nets[ep.net].name === 'GND' && /GND/.test(title || ''), `it is wired as “EP” and is on ground (${(title || '').trim()})`);
    ok(await page.locator('.pcb-part.is-generic').count() === 0 && await page.locator('.pcb-rat').count() === 0, 'no part is on a generic header and nothing is dashed');

    await openExport(page);
    ok(/^All 7 parts have a real land pattern$/.test(await checkText(page, 'footprints')), `the checklist: ${await checkText(page, 'footprints')}`);
    ok(new RegExp(`^Clearance check passed: .*smallest gap between nets 0\\.229 mm \\(rule 0\\.2 mm\\)$`).test(await checkText(page, 'clearance')), `the smallest gap is the one between the QFN's rounded corner pads (${await checkText(page, 'clearance')})`);
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p23-'));
    const file = path.join(dir, zip.name);
    fs.writeFileSync(file, zip.bytes);
    const topCu = spawnSync('unzip', ['-p', file, 'offline-harness-board-F_Cu.gtl'], { encoding: 'utf8' }).stdout;
    ok(topCu === M.gerber.copperGerber(board, routing, 0), 'the top copper in the downloaded package is the exporter\'s, byte for byte');
    ok(count(topCu, /D03\*/g) === board.pads.length - round.length + 6 * round.length + routing.vias.length && !/%AM/.test(topCu),
      `${count(topCu, /D03\*/g)} flashes: six for each rounded pad, one for every other pad and via; no aperture macro`);
    const mask = spawnSync('unzip', ['-p', file, 'offline-harness-board-F_Mask.gts'], { encoding: 'utf8' }).stdout;
    ok(mask === M.gerber.maskGerber(board, 0) && /%ADD\d+C,0\.225\*%/.test(mask), 'the mask openings are rounded too, 0.05 mm larger a side');
    const xml = (await download(page, 'ipc2581')).bytes.toString('utf8');
    ok(count(xml, /<RectRound /g) === 6 && /<RectRound width="0\.875" height="0\.25" radius="0\.0625"/.test(xml), `the IPC-2581 download has ${count(xml, /<RectRound /g)} RectRound shapes, the QFN pad 0.875 × 0.25 mm with a 0.0625 mm radius among them`);
    const pnp = (await download(page, 'pnp')).bytes.toString('utf8');
    ok(/^U1,,QFN-32-1EP_5x5mm_P0\.5mm_EP3\.1x3\.1mm,[\d.]+,[\d.]+,0,top,SMD,$/m.test(pnp) && /^U2,,MSOP-8_3x3mm_P0\.65mm,/m.test(pnp), 'pick and place names both packages by their library names');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }

  const stuck = M.fixtures.rp2040();
  const wantStuck = M.fabOf(stuck);
  const g = await open({ design: stuck });
  try {
    await openPcb(g.page);
    ok(await routedAttr(g.page) === `${wantStuck.routing.routed}/${wantStuck.routing.connections}` && wantStuck.routing.unrouted.length === 8,
      `an RP2040 at 0.4 mm pitch with the default 0.25 mm track: ${await status(g.page)}`);
    ok(await g.page.locator('.pcb-rat').count() === 8, 'the eight connections to its pads are dashed');
    await openExport(g.page);
    const row = await checkText(g.page, 'routing');
    ok(/^6 of 14 connections routed; 8 are not: .* U1 pad \d+ has 0\.2 mm to the pads beside it: a 0\.25 mm track cannot leave it and stay 0\.2 mm clear of them\. In Design rules give its net a width of 0\.18 mm or less, and a minimum track that allows it$/.test(row),
      `the checklist says why, and what would fit (${row})`);
    ok(await button(g.page, 'gerber').isDisabled() && await g.page.locator('[data-format=gerber] .exp-refused').innerText() === `Not available for this board: ${row}`
      && await button(g.page, 'ipc2581').isDisabled(), 'the Gerbers and IPC-2581 are refused with that reason');
    ok(g.errors.length === 0 && g.unhandled.length === 0, `no console errors, no unanswered requests (${[...g.errors, ...g.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await g.close();
  }

  const thin = M.fixtures.rp2040Thin();
  const wantThin = M.fabOf(thin);
  const t = await open({ design: thin });
  try {
    await openPcb(t.page);
    ok(await routedAttr(t.page) === '14/14' && wantThin.routing.unrouted.length === 0 && await stage(t.page).getAttribute('data-check') === 'pass',
      `the same board with every net 0.15 mm wide in Design rules: ${await status(t.page)}`);
    const w = await t.page.locator('.pcb-copper').first().evaluate((el) => getComputedStyle(el).strokeWidth);
    ok(parseFloat(w) === 0.15, `its tracks are drawn ${w} wide`);
    await openExport(t.page);
    ok(await button(t.page, 'gerber').isEnabled() && await button(t.page, 'ipc2581').isEnabled(), 'and the Gerbers and IPC-2581 are offered');
    ok(t.errors.length === 0 && t.unhandled.length === 0, `no console errors, no unanswered requests (${[...t.errors, ...t.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await t.close();
  }
}

async function sidesBoard(M) {
  console.log('\n▸ Part 9 — parts on the bottom side');
  const attr = (page, name) => stage(page).getAttribute(name);
  const said = (page) => page.locator('[data-testid=pcb-part-note]').innerText();
  const flipTool = (page) => page.locator('.pcb-tool[data-tool=flip]');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const mm = (v) => String(Math.round(v * 1000) / 1000);
  const pathOf = (pts) => pts.map((q, i) => `${i ? 'L' : 'M'}${mm(q.x)},${mm(q.y)}`).join(' ');
  const strokes = (lines) => lines.map(([x1, y1, x2, y2]) => `M${mm(x1)},${mm(y1)} L${mm(x2)},${mm(y2)}`).join(' ');
  const settled = (design, pcb) => {
    const moved = { ...design, pcb: { ...design.pcb, ...pcb } };
    return M.manual.settleCopper(moved, M.fabOf(moved).board);
  };
  // The page shows the board the model derives from this design: routed, checked, the same stored copper, the same parts on the bottom.
  const shows = async (page, design, followed) => {
    const want = M.fabOf(design);
    const mine = want.routing.tracks.filter((t) => t.manual);
    const below = want.board.parts.filter((p) => p.side === 'bottom').map((p) => p.ref);
    return until(async () => await routedAttr(page) === `${want.routing.routed}/${want.routing.connections}` && await attr(page, 'data-check') === (want.check.ok ? 'pass' : 'fail')
      && await attr(page, 'data-followed') === followed && await attr(page, 'data-bottom') === String(below.length)
      && same(await page.locator('.pcb-part.is-bottom').evaluateAll((els) => els.map((e) => e.getAttribute('data-ref')).sort()), [...below].sort())
      && (await Promise.all(mine.map(async (t) => await page.locator(`.pcb-copper.pcb-manual[data-manual="${t.id}"]`).getAttribute('d') === pathOf(t.pts)
        && (await page.locator(`.pcb-copper.pcb-manual[data-manual="${t.id}"]`).getAttribute('class')).includes(t.layer === 0 ? 'pcb-l-top' : 'pcb-l-bottom')))).every(Boolean));
  };
  const dash = (page, ref) => page.locator(`.pcb-part[data-ref="${ref}"] .pcb-silk-outline`).evaluate((el) => getComputedStyle(el).strokeDasharray);

  // ── with the mouse: pick a part, press Flip ─────────────────────────────────────────
  const start = M.fixtures.byHandPlaced();
  const h = await open({ design: start });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await shows(page, start, '0/0/0') && await page.locator('.pcb-pad-below').count() === 0 && await dash(page, 'R1') === 'none',
      'the board opens with every part on the top: none marked as a bottom part, every outline solid');
    ok(await flipTool(page).innerText() === 'Flip part' && await flipTool(page).isDisabled() && await attr(page, 'data-selected') === null
      && !/dashed outline/.test(await page.locator('.pcb-legend').innerText()), 'with nothing picked the Flip button is there and disabled, and the legend says nothing of sides');
    ok((await stage(page).getAttribute('aria-label')).includes('F turns the picked part over to the other side')
      && /N picks the next part .* F turns the picked part over .* Escape/.test(await page.locator('#pcb-move-keys').innerText())
      && await stage(page).getAttribute('aria-describedby') === 'pcb-move-keys', 'the board\'s label and its description name the keys');

    await page.locator('.pcb-pad[data-comp="r1"]').first().click();
    ok(await until(async () => await attr(page, 'data-selected') === 'R1') && await page.locator('.pcb-part.is-selected').count() === 1
      && await page.locator('.pcb-part.is-selected').getAttribute('data-ref') === 'R1' && h.saves.length === 0, 'pressing the resistor picks it and moves nothing');
    ok(await said(page) === 'R1 220, 0603 chip, IPC-7351 nominal, on the top side. F turns it over to the bottom.'
      && await page.locator('[data-testid=pcb-part-note]').getAttribute('role') === 'status' && await page.locator('[data-testid=pcb-part-note]').getAttribute('aria-live') === 'polite',
    `the pick is announced with its side (${await said(page)})`);
    ok(await flipTool(page).innerText() === 'Flip R1 to the bottom' && await flipTool(page).isEnabled()
      && (await page.locator('[data-testid=pcb-picked] .pcb-mode-now').innerText()) === 'R1 · R_0603_1608Metric · top side', 'the button now says what it will do, and the picked part and its side are shown');

    await flipTool(page).click();
    ok(await until(async () => h.saves.length === 1), 'the Flip button saves the design once');
    const flipped = settled(start, { r1: { ...start.pcb.r1, side: 'bottom' } });
    ok(same(h.saves[0].pcb, flipped.design.pcb) && same(h.saves[0].pcb.r1, { x: 17.595, y: 1.52, side: 'bottom' }) && same(h.saves[0].fab, flipped.design.fab)
      && same(flipped.followed, { moved: 0, rerouted: 1, stretched: 0 }), 'that one save holds the side beside the place, and the hand-drawn connection laid again to the pad\'s new layer, as the model settles it');
    const now = M.fabOf(h.saves[0]);
    const r1 = now.board.parts.find((q) => q.id === 'r1');
    const pads = r1.pads.map((i) => now.board.pads[i]);
    const t1 = h.saves[0].fab.tracks[0];
    ok(t1.id === 't1' && t1.layer === 1 && Math.abs(t1.pts[0].x - pads[0].x) < 1e-6 && Math.abs(t1.pts[0].y - pads[0].y) < 1e-6 && same(t1.ends[0], { part: 'r1', pad: '1', side: 'bottom' }),
      'the stored track now leaves R1 pad 1 on the bottom layer, and its attachment says the part is on the bottom');
    ok(await shows(page, h.saves[0], '1/0/0') && /hand-drawn or locked copper followed its pads: 1 connection re-routed$/.test(await status(page)),
      `the board draws it, routes ${now.routing.routed} of ${now.routing.connections} and passes the check (${await status(page)})`);
    ok(await until(async () => await said(page) === 'R1 turned over: it is now on the bottom side.') && await flipTool(page).innerText() === 'Flip R1 to the top'
      && await attr(page, 'data-selected') === 'R1', `what the flip did is announced, and the part stays picked (${await said(page)})`);

    // The drawing: mirrored, and told from a top part without colour.
    const drawn = await page.locator('.pcb-part[data-ref="R1"] .pcb-pad').evaluateAll((els) => els.map((e) => ({ x: Number(e.getAttribute('x')), w: Number(e.getAttribute('width')), cls: e.getAttribute('class'), dash: getComputedStyle(e).strokeDasharray, title: e.querySelector('title').textContent })));
    const was = M.fabOf(start).board;
    const before = was.parts.find((q) => q.id === 'r1').pads.map((i) => was.pads[i]);
    ok(drawn.length === 2 && drawn.every((d, i) => Math.abs(d.x + d.w / 2 - pads[i].x) < 1e-9) && pads[0].x > r1.x && before[0].x < r1.x && Math.abs(pads[0].x + before[0].x - 2 * r1.x) < 1e-9,
      `its pads are drawn mirrored about its centre: pad 1 was at the left (${mm(before[0].x)}), it is at the right (${mm(pads[0].x)})`);
    ok(drawn.every((d) => /pcb-pad-below/.test(d.cls) && d.dash !== 'none' && / · bottom side$/.test(d.title)) && await page.locator('.pcb-pad-below').count() === 2
      && await page.locator('.pcb-part[data-ref="R1"]').getAttribute('data-side') === 'bottom' && await page.locator('.pcb-part[data-ref="D1"]').getAttribute('data-side') === 'top',
    'its pads are marked as bottom pads, drawn dashed, and their tooltips say bottom side');
    const silk = M.silk.partSilk(now.board, r1);
    const plain = M.silk.textStrokes(r1.ref, r1.x, r1.box.minY - M.silk.TEXT_GAP);
    const letters = await page.locator('.pcb-part[data-ref="R1"] .pcb-silk-text').getAttribute('d');
    ok(await dash(page, 'R1') !== 'none' && await dash(page, 'D1') === 'none' && letters === strokes(silk.lines.slice(silk.outline)) && letters !== strokes(plain)
      && letters === strokes(plain.map(([x1, y1, x2, y2]) => [2 * r1.x - x1, y1, 2 * r1.x - x2, y2])),
    `its outline is dashed (${await dash(page, 'R1')}) where a top part's is solid, and its designator is lettered backwards, as the bottom silkscreen has it`);
    ok(/dashed outline = part on the bottom/.test(await page.locator('.pcb-legend').innerText())
      && /\(1 on the bottom side: R1\)/.test(await page.locator('.pcb-stage > .sr-only').last().innerText()), 'the legend explains the dashed outline, and the summary for a screen reader names the part on the bottom');

    // ── Export: the two-sided board's files ───────────────────────────────────────────
    await openExport(page);
    const sidesRow = M.exporters.fabChecklist(now).find((c) => c.key === 'sides').text;
    ok(await checkText(page, 'sides') === sidesRow && /^1 part is on the bottom side: R1\./.test(sidesRow), `the checklist says which part is below (${sidesRow.slice(0, 60)}…)`);
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p25-'));
    const file = path.join(dir, zip.name);
    fs.writeFileSync(file, zip.bytes);
    const names = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' }).stdout.trim().split('\n').map((n) => n.replace('offline-harness-board-', ''));
    const entry = (suffix) => spawnSync('unzip', ['-p', file, suffix === 'README.txt' ? suffix : `offline-harness-board-${suffix}`], { encoding: 'utf8' }).stdout;
    ok(zip.bytes.equals(Buffer.from(M.exporters.gerberZip(now, 'Offline harness board'))) && spawnSync('unzip', ['-t', file]).status === 0,
      'the Gerber package is the bytes the exporter builds for this board, and unzip finds no errors');
    ok(same(names, ['F_Cu.gtl', 'B_Cu.gbl', 'F_Mask.gts', 'B_Mask.gbs', 'F_Silkscreen.gto', 'B_Silkscreen.gbo', 'Edge_Cuts.gm1', 'PTH.drl', 'NPTH.drl', 'README.txt']),
      `it now holds ten files, the bottom silkscreen among them: ${names.join(', ')}`);
    const tht = now.board.pads.filter((q) => q.drill > 0).length;
    ok(count(entry('B_Cu.gbl'), /D03\*/g) === tht + 2 + now.routing.vias.length && count(entry('F_Cu.gtl'), /D03\*/g) === now.board.pads.length - 2 + now.routing.vias.length
      && count(entry('B_Mask.gbs'), /D03\*/g) === tht + 2 && count(entry('F_Mask.gts'), /D03\*/g) === now.board.pads.length - 2,
    `the resistor's two pads are flashed on the bottom copper and mask (${count(entry('B_Cu.gbl'), /D03\*/g)} and ${count(entry('B_Mask.gbs'), /D03\*/g)} flashes) and no longer on the top ones`);
    const bottomSilk = entry('B_Silkscreen.gbo');
    ok(bottomSilk.includes('%TF.FileFunction,Legend,Bot*%') && count(bottomSilk, /D01\*/g) === silk.lines.length && count(bottomSilk, /D03\*/g) === 1
      && count(entry('F_Silkscreen.gto'), /D01\*/g) === M.silk.silkOf(now.board).lines.length,
    `the bottom silkscreen holds the resistor's print (${silk.lines.length} strokes and its pin-1 dot), the top one the other parts'`);
    ok(/\n1 of the parts is on the bottom side: R1\.\n/.test(entry('README.txt')) && /\nNot in this package: solder paste for either side, a fabrication drawing\.\n/.test(entry('README.txt')),
      'the README names the part on the bottom and no longer lists the bottom silkscreen as missing');
    fs.rmSync(dir, { recursive: true, force: true });
    const pnp = await download(page, 'pnp');
    const row = pnp.bytes.toString('utf8').split('\n').map((l) => l.split(',')).find((c) => c[0] === 'R1');
    ok(pnp.bytes.toString('utf8') === M.exporters.pnpCsv(now.board) && row[6] === 'bottom' && row[5] === '180' && row[7] === 'SMD',
      `pick and place lists it on the bottom, at the rotation a KiCad position file gives a flipped part (${row.join(',')})`);
    const stl = await download(page, 'stl');
    const solids = M.solid.solidsOf(now.board);
    const body = solids.find((x) => x.name === 'R1');
    ok(stl.bytes.equals(Buffer.from(M.exporters.boardStl(now.board))) && body.z1 === 0 && body.z0 < 0, `the STL is the exporter's, with the resistor's body below the board (z ${body.z0} to ${body.z1})`);
    const step = (await download(page, 'step')).bytes.toString('utf8');
    ok(step === M.exporters.boardStep(now.board, 'Offline harness board', /FILE_NAME\('[^']*','([^']*)'/.exec(step)[1]), 'and so is the STEP file');
    const xml = (await download(page, 'ipc2581')).bytes.toString('utf8');
    const stamp = (/ origination="([^"]*)"/.exec(xml) || [])[1];
    const rev = Number((/ fileRevisionId="(\d+)"/.exec(xml) || [])[1]);
    ok(xml === M.exporters.boardIpc2581(now, 'Offline harness board', rev, stamp) && /<Component refDes="R1"[^>]* layerRef="B_Cu"[^>]*>\s*<Xform mirror="true"\/>/.test(xml)
      && xml.includes('<LayerRef name="B_Silkscreen"/>'), 'the IPC-2581 file is the exporter\'s: R1 a mirrored component on B_Cu, and a bottom silkscreen layer');
    await page.keyboard.press('Escape');
    await until(async () => await page.locator('.dialog[aria-label="Export"]').count() === 0);

    // ── undo, redo ──────────────────────────────────────────────────────────────────────
    await page.keyboard.press('Control+z');
    ok(await until(async () => h.saves.length === 2) && same(h.saves[1].pcb, start.pcb) && same(h.saves[1].fab, start.fab), 'one undo puts the part back on the top and the copper back as it was drawn');
    ok(await shows(page, start, '0/0/0') && await page.locator('.pcb-pad-below').count() === 0 && await dash(page, 'R1') === 'none', 'and the board draws it as a top part again');
    await page.keyboard.press('Control+Shift+z');
    ok(await until(async () => h.saves.length === 3) && same(h.saves[2], h.saves[0]) && await shows(page, h.saves[0], '1/0/0'), 'redo turns it over again with its re-routed copper');
    // ── the 3D tab ──────────────────────────────────────────────────────────────────────
    await page.locator('.view-tab', { hasText: '3D' }).click();
    await page.waitForSelector('.three-stage', { timeout: 10000 });
    const three = page.locator('.three-stage');
    ok(await page.locator('.p3d-part[data-side=bottom]').count() === 1 && await page.locator('.p3d-part[data-side=bottom]').getAttribute('data-ref') === 'R1'
      && await three.getAttribute('data-view') === 'top' && await three.getAttribute('data-bottom') === '1'
      && await page.locator('.p3d-pad').count() === now.board.pads.length - 2, 'the 3D tab has the resistor\'s body under the board; seen from above its two bottom pads are out of sight');
    const first = await page.locator('.three-stage .pcb-svg > *').evaluateAll((els) => els.findIndex((e) => e.getAttribute('data-side') === 'bottom') < els.findIndex((e) => e.classList.contains('p3d-top')));
    ok(first, 'it is drawn before the board, which covers it');
    const under = page.locator('.pcb-tool[data-tool=under]');
    ok(await under.getAttribute('aria-pressed') === 'false' && await under.innerText() === 'View from below', 'a "View from below" switch is offered, off');
    await under.focus();
    await page.keyboard.press('Enter');
    ok(await until(async () => await three.getAttribute('data-view') === 'bottom') && await under.getAttribute('aria-pressed') === 'true'
      && await page.locator('.p3d-pad').count() === tht + 2, `switched on from the keyboard, the board is turned over: the ${tht} through-hole pads and the resistor's two are the ones in sight`);
    const last = await page.locator('.three-stage .pcb-svg > *').evaluateAll((els) => els.findIndex((e) => e.getAttribute('data-side') === 'bottom') > els.findIndex((e) => e.classList.contains('p3d-top')));
    ok(last && /3 parts, 1 on the bottom · seen from below/.test(await page.locator('.three-stage .pcb-ref').textContent()), 'the resistor now stands on the face in sight, and the caption says the view is from below');
    await page.locator('.view-tab', { hasText: 'PCB' }).click();
    await page.waitForSelector('.pcb-stage[data-routed]', { timeout: 10000 });
    ok(await shows(page, h.saves[0], '0/0/0'), 'back on the PCB tab the board is as it was saved');

    await page.keyboard.press('Control+z');
    await until(async () => h.saves.length === 4);

    // ── with the keyboard alone: N picks, F flips ─────────────────────────────────────
    ok(await shows(page, start, '0/0/0'), 'back on the board with every part on the top');
    await stage(page).focus();
    await page.keyboard.press('Escape');
    await until(async () => await attr(page, 'data-selected') === null);
    const order = M.fabOf(start).board.parts.map((q) => q.ref);
    await page.keyboard.press('n');
    ok(await until(async () => await attr(page, 'data-selected') === order[0]) && (await said(page)).startsWith(`${order[0]}`) && / on the top side\. F turns it over to the bottom\.$/.test(await said(page)),
      `N picks the first part and announces it (${await said(page)})`);
    await page.keyboard.press('n');
    await page.keyboard.press('n');
    ok(await until(async () => await attr(page, 'data-selected') === 'D1') && await said(page) === 'D1 red, 0805 chip, IPC-7351 nominal, on the top side. F turns it over to the bottom.', `N again walks to the LED (${await said(page)})`);
    await page.keyboard.press('Shift+n');
    ok(await until(async () => await attr(page, 'data-selected') === 'R1'), 'Shift+N goes back one');
    await page.keyboard.press('n');
    await until(async () => await attr(page, 'data-selected') === 'D1');
    await page.keyboard.press('f');
    ok(await until(async () => h.saves.length === 5) && same(h.saves[4].pcb.d1, { ...start.pcb.d1, side: 'bottom' }) && same(h.saves[4].fab, settled(start, { d1: { ...start.pcb.d1, side: 'bottom' } }).design.fab),
      'F turns the LED over: one save, the side stored beside its place');
    ok(await shows(page, h.saves[4], '0/0/0') && await until(async () => await said(page) === 'D1 turned over: it is now on the bottom side.') && await page.locator('.pcb-part[data-ref="D1"] .pcb-pad-below').count() === 2,
      `the board routes and checks with the LED below, draws it as a bottom part and announces it (${await said(page)})`);
    await page.keyboard.press('f');
    ok(await until(async () => h.saves.length === 6) && same(h.saves[5].pcb.d1, start.pcb.d1) && !('side' in h.saves[5].pcb.d1)
      && await until(async () => await said(page) === 'D1 turned over: it is now on the top side.') && await shows(page, h.saves[5], '0/0/0'),
    'F again turns it back: the top side is stored as no side at all, and that is announced too');
    await page.keyboard.press('Escape');
    ok(await until(async () => await attr(page, 'data-selected') === null) && await flipTool(page).isDisabled(), 'Escape lets go of the part');
    const saves = h.saves.length;
    await page.keyboard.press('f');
    await sleep(300);
    ok(h.saves.length === saves && await said(page) === 'Pick a part first: press it, or use N.', `with nothing picked F changes nothing and says why (${await said(page)})`);
    // In the route-by-hand mode parts do not move, and F is not a key there.
    await page.keyboard.press('n');
    await until(async () => await attr(page, 'data-selected') === order[0]);
    await page.locator('.pcb-tool', { hasText: 'Route by hand' }).click();
    await stage(page).focus();
    await page.keyboard.press('f');
    await sleep(300);
    ok(await attr(page, 'data-mode') === 'route' && h.saves.length === saves && await flipTool(page).count() === 0, 'while routing by hand there is no Flip button and F does nothing');
    await page.keyboard.press('Escape');
    ok(await until(async () => await attr(page, 'data-mode') === 'move'), 'Escape leaves the mode');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }

  // ── a through-hole part turned over takes the copper between its own pins with it ────
  const loop = M.fixtures.looped();
  const g = await open({ design: loop });
  try {
    await openPcb(g.page);
    ok(await shows(g.page, loop, '0/0/0'), 'a header with two of its pins joined by hand on the top layer opens as drawn');
    await stage(g.page).focus();
    const refs = M.fabOf(loop).board.parts.map((q) => q.ref);
    const j1 = M.fabOf(loop).board.parts.find((q) => q.id === 'j1').ref;
    for (let i = 0; i <= refs.indexOf(j1); i++) await g.page.keyboard.press('n');
    ok(await until(async () => await attr(g.page, 'data-selected') === j1), `N picks the header (${j1})`);
    await g.page.keyboard.press('f');
    ok(await until(async () => g.saves.length === 1) && same(g.saves[0].pcb.j1, { x: 10, y: 10, side: 'bottom' }), 'F turns it over');
    const carried = M.fabOf(M.fixtures.P25_FIXTURES.carriedOver()).routing.tracks.find((t) => t.manual);
    const kept = g.saves[0].fab.tracks[0];
    const was = loop.fab.tracks[0];
    ok(kept.layer === 1 && was.layer === 0 && kept.pts.length === was.pts.length && kept.pts.every((q, i) => Math.abs(q.x - (20 - was.pts[i].x)) < 1e-6 && Math.abs(q.y - was.pts[i].y) < 1e-6)
      && same(kept.pts, carried.pts) && same(kept.ends, [{ part: 'j1', pad: '1', side: 'bottom' }, { part: 'j1', pad: '3', side: 'bottom' }]),
    'the stored loop is the drawn loop mirrored about the header\'s centre, point for point, now on the bottom layer');
    ok(await shows(g.page, g.saves[0], '0/1/0') && /copper followed its pads: 1 connection moved whole$/.test(await status(g.page)), `the board shows it, passes the check and says the connection moved whole (${await status(g.page)})`);
    await g.page.keyboard.press('Control+z');
    ok(await until(async () => g.saves.length === 2) && same(g.saves[1].fab, loop.fab) && same(g.saves[1].pcb, loop.pcb) && await shows(g.page, loop, '0/0/0'), 'one undo puts the header and its loop back on the top');
    await g.page.locator('.view-tab', { hasText: '3D' }).click();
    await g.page.waitForSelector('.three-stage', { timeout: 10000 });
    ok(await g.page.locator('.pcb-tool[data-tool=under]').count() === 0 && await g.page.locator('.three-stage').getAttribute('data-view') === 'top', 'with every part on the top the 3D tab offers no view from below');
    ok(g.errors.length === 0 && g.unhandled.length === 0, `no console errors, no unanswered requests (${[...g.errors, ...g.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await g.close();
  }
}

async function outlineBoard(M) {
  console.log('\n▸ Part 10 — the board\'s outline and its holes');
  const attr = (page, name) => stage(page).getAttribute(name);
  const said = (page) => page.locator('[data-testid=pcb-board-note]').innerText();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const mm = (v) => String(Math.round(v * 1000) / 1000);
  const r3 = (v) => Math.round(v * 1000) / 1000 + 0;
  const tool = (page, name) => page.locator(`.pcb-tool[data-tool=${name}]`);
  const shapeButton = (page, kind) => page.locator(`.pcb-board .pcb-tool[data-shape=${kind}]`);
  const field = (page, name) => page.locator(`.pcb-board [data-field=${name}]`);
  const type = async (page, name, text, key = 'Enter') => { await field(page, name).fill(text); await page.keyboard.press(key); };
  const at = async (page, x, y) => {
    const t = await page.locator('.pcb-svg > g').getAttribute('transform');
    const [, tx, ty, k] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(t).map(Number);
    const box = await stage(page).boundingBox();
    return { x: box.x + tx + x * k, y: box.y + ty + y * k };
  };
  /** Presses at one board point, moves to another, and hands back what `during` reads before letting go. */
  const drag = async (page, from, to, during) => {
    const a = await at(page, from.x, from.y);
    const b = await at(page, to.x, to.y);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    const seen = during ? await during() : null;
    await page.mouse.up();
    return seen;
  };
  const handleAt = (page, id) => page.locator(`.pcb-handle[data-handle="${id}"]`).evaluate((el) => (el.tagName === 'circle'
    ? { x: Number(el.getAttribute('cx')), y: Number(el.getAttribute('cy')) }
    : { x: Number(el.getAttribute('x')) + Number(el.getAttribute('width')) / 2, y: Number(el.getAttribute('y')) + Number(el.getAttribute('height')) / 2 }));
  // The page draws the board the model derives from this design: its outline, its holes, its copper and the check.
  const shows = async (page, design) => {
    const want = M.fabOf(design);
    const holes = want.board.holes.map((q) => `${mm(q.x)},${mm(q.y)},${mm(q.d / 2)}`).sort();
    return until(async () => await routedAttr(page) === `${want.routing.routed}/${want.routing.connections}` && await attr(page, 'data-check') === (want.check.ok ? 'pass' : 'fail')
      && await page.locator('.pcb-outline').getAttribute('d') === M.outline.pathOf(want.board.shape)
      && await attr(page, 'data-outline') === want.board.shape.kind && await attr(page, 'data-holes') === String(want.board.holes.length)
      && same(await page.locator('.pcb-hole').evaluateAll((els) => els.map((e) => [e.getAttribute('cx'), e.getAttribute('cy'), e.getAttribute('r')].map((v) => String(Math.round(Number(v) * 1000) / 1000)).join(',')).sort()), holes)
      && await attr(page, 'data-over-edge') === String(want.board.overEdge.length));
  };
  const saved = async (h, n) => { await until(async () => h.saves.length >= n, 8000); return h.saves.length === n; };

  const start = M.fixtures.blink();
  const h = await open({ design: start });
  const { page } = h;
  try {
    await openPcb(page);
    const auto = M.fabOf(start);
    const box = auto.board.outline;
    ok(await shows(page, start) && await page.locator('.pcb-outline').getAttribute('d') === 'M-6,-6L36.42,-6L36.42,9.04L-6,9.04L-6,-6Z' && await page.locator('.pcb-hole').count() === 4
      && await tool(page, 'board').getAttribute('aria-pressed') === 'false' && await page.locator('.pcb-handle').count() === 0,
    'the board opens on its automatic rectangle with four corner holes; the Board button is there, not pressed, and no handle is drawn');
    ok(/Board outline: automatic: a rectangle round the parts, 4 mounting holes\.$/.test(await page.locator('.pcb-stage > .sr-only', { hasText: 'Board outline' }).innerText()), 'the summary for a screen reader says the outline is automatic');

    // ── Board mode, and a rectangle ─────────────────────────────────────────────────────
    await tool(page, 'board').click();
    ok(await until(async () => await attr(page, 'data-mode') === 'board') && await tool(page, 'board').getAttribute('aria-pressed') === 'true'
      && await shapeButton(page, 'auto').getAttribute('aria-pressed') === 'true' && await shapeButton(page, 'rect').getAttribute('aria-pressed') === 'false'
      && await page.locator('.pcb-board [data-field]').count() === 0 && h.saves.length === 0, 'Board is a mode: its panel offers Automatic (pressed), Rectangle, Circle and Polygon, and nothing is saved');
    ok(await said(page) === 'Board: automatic: a rectangle round the parts, 4 mounting holes. Choose a shape, type its size, or pick a handle on the board.'
      && await page.locator('[data-testid=pcb-board-note]').getAttribute('role') === 'status' && await page.locator('[data-testid=pcb-board-note]').getAttribute('aria-live') === 'polite'
      && await attr(page, 'aria-describedby') === 'pcb-board-keys' && /N picks the next handle .* arrow keys move it by 0\.5 mm .* A adds a corner .* H adds a hole, Delete removes/.test(await page.locator('#pcb-board-keys').innerText())
      && (await attr(page, 'aria-label')).includes('setting the board outline and its mounting holes'), `the mode is announced and its keys described (${await said(page)})`);

    await shapeButton(page, 'rect').click();
    ok(await saved(h, 1), 'choosing Rectangle saves the design once');
    const places = Object.fromEntries(auto.board.parts.map((q) => [q.id, { x: q.x, y: q.y }]));
    ok(same(h.saves[0].fab, { outline: { kind: 'rect', x: -6, y: -6, w: 42.42, h: 15.04 } }) && same(h.saves[0].pcb, places),
      `that save holds the rectangle the board had, ${mm(box.maxX - box.minX)} by ${mm(box.maxY - box.minY)} mm, and the place of every part, which had none stored`);
    const first = M.fabOf(h.saves[0]);
    ok(same(first.board.parts.map((q) => [q.x, q.y]), auto.board.parts.map((q) => [q.x, q.y])) && same(first.board.holes, auto.board.holes) && same(first.routing.tracks, auto.routing.tracks)
      && await shows(page, h.saves[0]), 'no part, hole or track moved: it is the same board, now with a set outline');
    ok(await said(page) === 'Outline set: rectangle 42.42 by 15.04 mm. The board no longer grows with the parts, and every part stays where it is. It has a mounting hole at each corner where there is room.'
      && await shapeButton(page, 'rect').getAttribute('aria-pressed') === 'true' && await shapeButton(page, 'auto').getAttribute('aria-pressed') === 'false', `what that did is announced (${await said(page)})`);
    ok(await field(page, 'w').inputValue() === '42.42' && await field(page, 'h').inputValue() === '15.04' && await field(page, 'r').inputValue() === '0'
      && await field(page, 'w').getAttribute('aria-label') === 'Width in millimetres' && await page.locator('.pcb-handle').count() === 13
      && same(await page.locator('.pcb-handle').evaluateAll((els) => els.map((e) => e.getAttribute('data-handle'))), ['move', 'nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'h0', 'h1', 'h2', 'h3']),
    'the panel has fields for width, height and corner radius, labelled, and the board shows a handle for the outline, each corner, each edge and each hole');

    // ── sizes typed as numbers ──────────────────────────────────────────────────────────
    await type(page, 'w', '50');
    ok(await saved(h, 2) && same(h.saves[1].fab.outline, { kind: 'rect', x: -6, y: -6, w: 50, h: 15.04 }) && await shows(page, h.saves[1])
      && await said(page) === 'Outline: rectangle 50 by 15.04 mm.', 'typing a width and Enter stores it: 50 mm, the left edge where it was, the corner holes moved with the corners');
    await type(page, 'h', '24', 'Tab');
    ok(await saved(h, 3) && same(h.saves[2].fab.outline, { kind: 'rect', x: -6, y: -6, w: 50, h: 24 }) && await shows(page, h.saves[2]), 'typing a height and leaving the field stores it: 24 mm');
    await type(page, 'r', '4');
    const round = M.fabOf(h.saves[3] || start);
    ok(await saved(h, 4) && same(h.saves[3].fab.outline, { kind: 'rect', x: -6, y: -6, w: 50, h: 24, r: 4 }) && await shows(page, h.saves[3])
      && count(await page.locator('.pcb-outline').getAttribute('d'), /A4 4 0 0 1 /g) === 4, 'a corner radius of 4 mm is stored, and the outline is drawn with four arcs');
    ok(round.board.holes.length === 4 && round.board.holes.every((q) => Math.abs(M.outline.insetAt(round.board.shape, q.x, q.y) - 3.5) < 1e-9) && h.saves[3].fab.holes === undefined
      && Math.abs(round.board.holes[0].x - (-6 + 3.5)) > 0.1, `its four holes are pulled in past the arcs (to ${mm(round.board.holes[0].x + 6)} mm from each edge), still not a list of the user's`);
    await type(page, 'r', '20');
    ok(await until(async () => await said(page) === 'Not stored: a 20 mm corner radius does not fit a 50 x 24 mm rectangle; the most is 12 mm.') && h.saves.length === 4
      && await field(page, 'r').inputValue() === '4', `a radius that does not fit is refused with the reason, nothing is saved and the field goes back (${await said(page)})`);
    await type(page, 'w', 'wide');
    ok(h.saves.length === 4 && await field(page, 'w').inputValue() === '50', 'a width that is not a number is put back');

    // ── dragging a corner, moving an edge with the keyboard ─────────────────────────────
    const seen = await drag(page, { x: 44, y: 18 }, { x: 50.2, y: 21.8 }, async () => ({
      draft: await page.locator('.pcb-outline-draft').count(), now: await page.locator('[data-testid=pcb-board-now]').innerText(), saves: h.saves.length,
    }));
    ok(seen.draft === 1 && /^Board · rectangle 56 by 28 mm, corners rounded to 4 mm · 4 mounting holes · the bottom right corner picked$/.test(seen.now) && seen.saves === 4,
      `while the bottom right corner is dragged the new outline is drawn dashed and its size shown, and nothing is saved (${seen.now})`);
    ok(await saved(h, 5) && same(h.saves[4].fab.outline, { kind: 'rect', x: -6, y: -6, w: 56, h: 28, r: 4 }) && await shows(page, h.saves[4]) && await page.locator('.pcb-outline-draft').count() === 0
      && /^Outline: rectangle 56 by 28 mm, corners rounded to 4 mm\. The bottom right corner at /.test(await said(page)), `dropping it saves once, on the 0.5 mm grid: 56 by 28 mm (${await said(page)})`);
    await page.keyboard.press('Control+z');
    ok(await saved(h, 6) && same(h.saves[5].fab, h.saves[3].fab) && await shows(page, h.saves[3]), 'one undo takes the drag back and nothing else');
    await page.keyboard.press('Control+Shift+z');
    ok(await saved(h, 7) && same(h.saves[6].fab, h.saves[4].fab) && await shows(page, h.saves[4]), 'redo brings it again');

    await stage(page).focus();
    await page.keyboard.press('Escape');
    ok(await until(async () => await attr(page, 'data-handle') === null) && await said(page) === 'Nothing picked.' && await attr(page, 'data-mode') === 'board', 'Escape lets go of the corner that was dragged, and stays in Board mode');
    for (let i = 0; i < 5; i++) await page.keyboard.press('n');
    ok(await until(async () => await attr(page, 'data-handle') === 'e') && /^Picked the right edge, at .* mm\. The arrow keys move it\.$/.test(await said(page))
      && await page.locator('.pcb-handle.is-picked').getAttribute('data-handle') === 'e' && h.saves.length === 7, `N goes from handle to handle; the fifth is the right edge, and it is announced (${await said(page)})`);
    await page.keyboard.press('ArrowRight');
    ok(await saved(h, 8) && same(h.saves[7].fab.outline, { kind: 'rect', x: -6, y: -6, w: 56.5, h: 28, r: 4 }) && await shows(page, h.saves[7]), 'the right arrow moves it 0.5 mm out and saves once: 56.5 mm wide');
    await page.keyboard.press('ArrowUp');
    ok(await until(async () => await said(page) === 'The right edge moves left and right only.') && h.saves.length === 8, 'the up arrow does nothing to a side edge, and says why');
    await page.keyboard.press('Shift+ArrowLeft');
    ok(await saved(h, 9) && same(h.saves[8].fab.outline, { kind: 'rect', x: -6, y: -6, w: 54, h: 28, r: 4 }) && await shows(page, h.saves[8]), 'Shift and the left arrow move it 2.5 mm in: 54 mm wide');

    // ── holes ───────────────────────────────────────────────────────────────────────────
    const corner = M.fabOf(h.saves[8]).board.holes.map((q) => ({ x: r3(q.x), y: r3(q.y), d: q.d }));
    await page.keyboard.press('h');
    ok(await saved(h, 10) && same(h.saves[9].fab.holes, [...corner, { x: 21, y: 8, d: 3.2 }]) && await shows(page, h.saves[9]) && await attr(page, 'data-handle') === 'h4'
      && await said(page) === 'Hole 5 added, 3.2 mm across, at 27, 14 mm. It is picked; the arrow keys move it.', `H adds a 3.2 mm hole in the middle of the board, picked; the four corner holes are now a list too (${await said(page)})`);
    await page.keyboard.press('ArrowDown');
    ok(await saved(h, 11) && same(h.saves[10].fab.holes[4], { x: 21, y: 8.5, d: 3.2 }) && await shows(page, h.saves[10]), 'the down arrow moves the picked hole 0.5 mm');
    ok(await field(page, 'hole').inputValue() === '3.2' && await field(page, 'hole').getAttribute('aria-label') === 'Hole 5 diameter in millimetres', 'the panel has a field for the picked hole\'s diameter');
    await type(page, 'hole', '2.5');
    ok(await saved(h, 12) && same(h.saves[11].fab.holes[4], { x: 21, y: 8.5, d: 2.5 }) && await shows(page, h.saves[11]) && await said(page) === 'Hole 5 is 2.5 mm across.', 'typing 2.5 makes it a 2.5 mm hole');
    await type(page, 'hole', '40');
    ok(await until(async () => await said(page) === 'Not stored: a mounting hole is 0.5 to 20 mm across.') && h.saves.length === 12, 'a 40 mm hole is refused');
    await stage(page).focus();
    await page.keyboard.press('Delete');
    ok(await saved(h, 13) && same(h.saves[12].fab.holes, corner) && await shows(page, h.saves[12]) && await said(page) === 'Hole 5 removed: 4 mounting holes left.' && await attr(page, 'data-handle') === null,
      'Delete removes the picked hole');
    const h0 = await handleAt(page, 'h0');
    await drag(page, h0, { x: h0.x + 1, y: h0.y + 0.4 });
    ok(await saved(h, 14) && same(h.saves[13].fab.holes[0], { x: -1.5, y: -2, d: 3.2 }) && same(h.saves[13].fab.holes.slice(1), corner.slice(1)) && await shows(page, h.saves[13])
      && /^Hole moved\. Hole 1 of 4, 3\.2 mm at /.test(await said(page)), `a hole is dragged with the mouse to the grid (${await said(page)})`);

    // ── Export: the rounded board's files ───────────────────────────────────────────────
    const rounded = M.fabOf(h.saves[13]);
    await openExport(page);
    const row = M.exporters.fabChecklist(rounded).find((c) => c.key === 'outline').text;
    ok(await checkText(page, 'outline') === row && /^The outline is set by hand: a rectangle 54 x 28 mm with 4 mm corners, /.test(row), `the checklist says the outline was set (${row})`);
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p26-'));
    const file = path.join(dir, zip.name);
    fs.writeFileSync(file, zip.bytes);
    const entry = (suffix) => spawnSync('unzip', ['-p', file, suffix === 'README.txt' ? suffix : `offline-harness-board-${suffix}`], { encoding: 'utf8' }).stdout;
    ok(zip.bytes.equals(Buffer.from(M.exporters.gerberZip(rounded, 'Offline harness board'))) && spawnSync('unzip', ['-t', file]).status === 0, 'the Gerber package is the bytes the exporter builds for this board, and unzip finds no errors');
    const edge = entry('Edge_Cuts.gm1');
    ok(count(edge, /^G75\*$/gm) === 1 && count(edge, /^G02\*$/gm) === 4 && count(edge, /I-?\d+J-?\d+D01\*/g) === 4 && count(edge, /^X\d+Y\d+D01\*$/gm) === 4 && !/G03/.test(edge),
      'its outline file draws four straight edges and four clockwise arcs (G75, G02 with I and J), not short lines');
    ok(/\nBoard: 54 x 28 mm \(a rectangle with 4 mm corners\), 2 copper layers, 3 parts, 7 pads\.\n/.test(entry('README.txt')) && /non-plated holes \(Excellon\): 4 mounting holes of 3\.2 mm\n/.test(entry('README.txt'))
      && count(entry('NPTH.drl'), /^X/gm) === 4 && entry('NPTH.drl').includes('X4.5000Y24.0000'), 'the README gives the box and names the shape, and the drill file has the hole where it was dragged');
    fs.rmSync(dir, { recursive: true, force: true });
    const xml = (await download(page, 'ipc2581')).bytes.toString('utf8');
    const stamp = (/ origination="([^"]*)"/.exec(xml) || [])[1];
    const rev = Number((/ fileRevisionId="(\d+)"/.exec(xml) || [])[1]);
    ok(xml === M.exporters.boardIpc2581(rounded, 'Offline harness board', rev, stamp) && count(/<Profile>[\s\S]*?<\/Profile>/.exec(xml)[0], /<PolyStepCurve [^>]*clockwise="false"\/>/g) === 4,
      'the IPC-2581 file is the exporter\'s, its profile four segments and four curve steps');
    const stl = await download(page, 'stl');
    const slab = M.solid.solidsOf(rounded.board)[0];
    ok(stl.bytes.equals(Buffer.from(M.exporters.boardStl(rounded.board))) && slab.kind === 'slab', 'the STL is the exporter\'s, the board a slab with the rounded edge');
    const step = (await download(page, 'step')).bytes.toString('utf8');
    ok(step === M.exporters.boardStep(rounded.board, 'Offline harness board', /FILE_NAME\('[^']*','([^']*)'/.exec(step)[1]) && count(step, /=CYLINDRICAL_SURFACE\(/g) >= 8,
      `and so is the STEP file, with a cylindrical face for each arc and each hole (${count(step, /=CYLINDRICAL_SURFACE\(/g)} in the file)`);
    await page.keyboard.press('Escape');
    await until(async () => await page.locator('.dialog[aria-label="Export"]').count() === 0);

    // ── a circle ────────────────────────────────────────────────────────────────────────
    await shapeButton(page, 'circle').click();
    ok(await saved(h, 15) && same(h.saves[14].fab.outline, { kind: 'circle', cx: 21, cy: 8, d: 61 }) && same(h.saves[14].fab.holes, h.saves[13].fab.holes) && await shows(page, h.saves[14])
      && await said(page) === 'Outline set: circle 61 mm across. The 4 holes you placed are kept.' && count(await page.locator('.pcb-outline').getAttribute('d'), /A30\.5 30\.5 0 0 1 /g) === 2,
    `choosing Circle stores the circle through the rectangle's corners, keeps the holes, and draws two half circles (${await said(page)})`);
    ok(await field(page, 'd').inputValue() === '61' && await page.locator('.pcb-board [data-field]').count() === 1
      && same(await page.locator('.pcb-handle').evaluateAll((els) => els.map((e) => e.getAttribute('data-handle'))), ['move', 'rim', 'h0', 'h1', 'h2', 'h3']), 'a circle has one field, its diameter, and handles for its centre, its rim and the holes');
    await type(page, 'd', '70');
    ok(await saved(h, 16) && same(h.saves[15].fab.outline, { kind: 'circle', cx: 21, cy: 8, d: 70 }) && await shows(page, h.saves[15]), 'typing a diameter stores it: 70 mm');
    await drag(page, { x: 56, y: 8 }, { x: 51.7, y: 8 });
    ok(await saved(h, 17) && same(h.saves[16].fab.outline, { kind: 'circle', cx: 21, cy: 8, d: 61 }) && await shows(page, h.saves[16]), 'dragging the rim in changes the diameter: 61 mm again');
    await drag(page, { x: 21, y: 8 }, { x: 18.8, y: 6.9 });
    ok(await saved(h, 18) && same(h.saves[17].fab.outline, { kind: 'circle', cx: 19, cy: 7, d: 61 }) && same(h.saves[17].fab.holes[0], { x: -3.5, y: -3, d: 3.2 }) && await shows(page, h.saves[17]),
      'dragging the middle handle moves the whole outline, and the holes with it');

    // The 3D tab shows the round board; the mode is left on the way.
    await page.locator('.view-tab', { hasText: '3D' }).click();
    await page.waitForSelector('.three-stage', { timeout: 10000 });
    const top = page.locator('.three-stage .p3d-top');
    ok(await top.getAttribute('data-shape') === 'circle' && Number(await top.getAttribute('data-corners')) === M.outline.flatten(M.fabOf(h.saves[17]).board.shape).length
      && Number(await top.getAttribute('data-corners')) >= 96 && await page.locator('.three-stage .p3d-face').count() === Number(await top.getAttribute('data-corners'))
      && await page.locator('.three-stage .p3d-hole').count() === 4, `the 3D tab draws the board round, as a ${await top.getAttribute('data-corners')}-sided prism with its four holes`);
    await openPcb(page);
    ok(await attr(page, 'data-mode') === 'move' && await shows(page, h.saves[17]) && await page.locator('.pcb-handle').count() === 0, 'back on the PCB tab the round board is drawn, out of Board mode');
    await tool(page, 'board').click();
    await until(async () => await attr(page, 'data-mode') === 'board');

    // A circle too small for the parts: said, not mended.
    await type(page, 'd', '24');
    const small = M.fabOf(h.saves[18] || start);
    ok(await saved(h, 19) && small.board.overEdge.length > 0 && small.check.ok === false && same(small.board.parts.map((q) => [q.x, q.y]), auto.board.parts.map((q) => [q.x, q.y]))
      && await shows(page, h.saves[18]), `a 24 mm circle is stored as asked: no part moves, ${small.board.overEdge.map((e) => `${e.ref} is ${e.how}`).join(', ')}, and the check fails`);
    const notes = await page.locator('[data-testid=pcb-board-notes] li').allInnerTexts();
    ok(same(notes, small.board.overEdge.map((e) => `${e.ref} ${e.how === 'outside' ? 'is outside the board' : 'lies across the board edge'}: move it onto the board, or make the outline larger.`))
      && /is outside the board|lies across the board edge/.test(await page.locator('.pcb-stage > .sr-only', { hasText: 'Board outline' }).innerText())
      && small.check.violations.some((v) => /lies outside the board edge|crosses the board edge/.test(v.text)), `the PCB tab names the part: ${notes.join(' ')}`);
    await openExport(page);
    const overRow = M.exporters.fabChecklist(small).find((c) => c.key === 'overedge').text;
    ok(await checkText(page, 'overedge') === overRow && await button(page, 'gerber').isDisabled() && await button(page, 'ipc2581').isDisabled() && await button(page, 'stl').isDisabled(),
      `the checklist names it too, and the Gerbers, IPC-2581 and the 3D files are refused (${overRow.slice(0, 70)}…)`);
    await page.keyboard.press('Escape');
    await until(async () => await page.locator('.dialog[aria-label="Export"]').count() === 0);
    await page.keyboard.press('Control+z');
    ok(await saved(h, 20) && same(h.saves[19].fab, h.saves[17].fab) && await shows(page, h.saves[17]) && await page.locator('[data-testid=pcb-board-notes]').count() === 0, 'one undo brings the 61 mm circle back, and the note goes');

    // ── a polygon ───────────────────────────────────────────────────────────────────────
    await shapeButton(page, 'polygon').click();
    const square = [{ x: -11.5, y: -23.5 }, { x: 49.5, y: -23.5 }, { x: 49.5, y: 37.5 }, { x: -11.5, y: 37.5 }];
    ok(await saved(h, 21) && same(h.saves[20].fab.outline, { kind: 'polygon', pts: square }) && await shows(page, h.saves[20]) && await page.locator('.pcb-handle-add').count() === 4
      && same(await page.locator('.pcb-handle').evaluateAll((els) => els.map((e) => e.getAttribute('data-handle'))), ['move', 'v0', 'v1', 'v2', 'v3', 'h0', 'h1', 'h2', 'h3']),
    'choosing Polygon stores the four corners of the box round the circle, with a handle on each and a place to add a corner in the middle of each side');
    const mid = await at(page, 19, -23.5);
    await page.mouse.click(mid.x, mid.y);
    ok(await saved(h, 22) && h.saves[21].fab.outline.pts.length === 5 && same(h.saves[21].fab.outline.pts[1], { x: 19, y: -23.5 }) && await attr(page, 'data-handle') === 'v1'
      && await said(page) === 'Corner added: the polygon has 5 corners. Corner 2 is picked; the arrow keys move it.', `a press in the middle of the top side adds a corner there and picks it (${await said(page)})`);
    await drag(page, { x: 19, y: -23.5 }, { x: 19, y: -13.3 });
    ok(await saved(h, 23) && same(h.saves[22].fab.outline.pts[1], { x: 19, y: -13.5 }) && await shows(page, h.saves[22]), 'dragged down 10 mm it makes a notch in the top of the board');
    await stage(page).focus();
    await page.keyboard.press('a');
    ok(await saved(h, 24) && h.saves[23].fab.outline.pts.length === 6 && same(h.saves[23].fab.outline.pts[2], { x: 34.25, y: -18.5 }) && await attr(page, 'data-handle') === 'v2', 'A adds a corner after the picked one, and picks it');
    await page.keyboard.press('Delete');
    ok(await saved(h, 25) && same(h.saves[24].fab.outline, h.saves[22].fab.outline) && await said(page) === 'Corner 3 removed: the polygon has 5 corners.' && await shows(page, h.saves[24]), 'Delete removes it again');
    const crossing = await drag(page, { x: -11.5, y: -23.5 }, { x: 58, y: 28 }, async () => ({
      fault: await page.locator('.pcb-outline-draft.is-fault').count(), now: await page.locator('[data-testid=pcb-board-now]').innerText(),
    }));
    ok(crossing.fault === 1 && /this cannot be stored: the outline crosses itself/.test(crossing.now), 'a corner dragged across the far side: the draft turns red and the banner says the outline would cross itself');
    await sleep(400);
    ok(h.saves.length === 25 && /^Not stored: the outline crosses itself: the side from corner \d to corner \d meets the side from corner \d to corner \d\.$/.test(await said(page)) && await shows(page, h.saves[24]),
      `dropped there it is refused with the reason, nothing is saved, and the board is as it was (${await said(page)})`);
    await type(page, 'r', '3');
    const d = await page.locator('.pcb-outline').getAttribute('d');
    ok(await saved(h, 26) && h.saves[25].fab.outline.r === 3 && await shows(page, h.saves[25]) && count(d, /A3 3 0 0 1 /g) === 4 && count(d, /A3 3 0 0 0 /g) === 1,
      'a corner radius of 3 mm rounds every corner: four arcs turn one way, and the one in the notch, which points into the board, the other');
    const poly = M.fabOf(h.saves[25]);
    ok(poly.check.ok && poly.routing.unrouted.length === 0 && Math.abs(poly.board.shape.area - (61 * 61 - 0.5 * 61 * 10 - 4 * (1 - Math.PI / 4) * 9)) < 12, `the board is routed whole inside it and passes the check (${mm(poly.board.shape.area)} mm²)`);

    // ── back to Automatic ───────────────────────────────────────────────────────────────
    await shapeButton(page, 'auto').click();
    ok(await until(async () => await tool(page, 'auto-confirm').count() === 1) && await tool(page, 'auto-cancel').count() === 1 && h.saves.length === 26
      && await said(page) === 'Automatic sizes the board to the parts again, 6 mm beyond them, with four corner holes. The polygon of 5 corners, corners rounded to 3 mm you set and the 4 holes you placed will be removed; the parts stay where they are. Remove, or keep?',
    `Automatic says what it will remove and asks first; nothing is saved yet (${await said(page)})`);
    await tool(page, 'auto-cancel').click();
    ok(await until(async () => await tool(page, 'auto-confirm').count() === 0) && h.saves.length === 26 && await said(page) === 'Kept as it is.' && await attr(page, 'data-outline') === 'polygon', '"Keep them" leaves everything as it is');
    await shapeButton(page, 'auto').focus();
    await page.keyboard.press('Enter');
    await until(async () => await tool(page, 'auto-confirm').count() === 1);
    await tool(page, 'auto-confirm').focus();
    await page.keyboard.press('Enter');
    ok(await saved(h, 27) && h.saves[26].fab.outline === undefined && h.saves[26].fab.holes === undefined && same(h.saves[26].pcb, places) && await shows(page, h.saves[26])
      && await page.locator('.pcb-outline').getAttribute('d') === 'M-6,-6L36.42,-6L36.42,9.04L-6,9.04L-6,-6Z' && await shapeButton(page, 'auto').getAttribute('aria-pressed') === 'true'
      && await said(page) === 'The outline is automatic again: a rectangle 6 mm beyond the parts, with four corner holes.',
    'confirmed from the keyboard, the stored outline and holes are gone in one save, the parts stay, and the board is the automatic rectangle again');
    await page.keyboard.press('Control+z');
    ok(await saved(h, 28) && same(h.saves[27].fab, h.saves[25].fab) && await shows(page, h.saves[25]), 'and one undo brings the rounded polygon and its holes back');
    await stage(page).focus();
    await page.keyboard.press('Escape');
    ok(await until(async () => await attr(page, 'data-mode') === 'move') && await page.locator('.pcb-handle').count() === 0 && await tool(page, 'board').getAttribute('aria-pressed') === 'false', 'Escape leaves Board mode');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no page error and no request the harness did not answer (${[...h.errors, ...h.unhandled].slice(0, 2).join('; ') || 'none'})`);
  } finally {
    await h.close();
  }

  // ── an outline in the design that cannot be a board ───────────────────────────────────
  const bowTie = { ...M.fixtures.blink(), fab: { outline: { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 30 }, { x: 40, y: 30 }] } } };
  const g = await open({ design: bowTie });
  try {
    await openPcb(g.page);
    const refusedFab = M.fabOf(bowTie);
    ok(await attr(g.page, 'data-outline') === 'refused' && await g.page.locator('.pcb-outline').getAttribute('d') === 'M-6,-6L36.42,-6L36.42,9.04L-6,9.04L-6,-6Z'
      && same(await g.page.locator('[data-testid=pcb-board-notes] li').allInnerTexts(), [`The stored outline is not used: ${refusedFab.board.outlineRefused}. The board is shown as the automatic rectangle; set the outline again under Board, or choose Automatic there.`])
      && /crosses itself/.test(refusedFab.board.outlineRefused), `a stored outline that crosses itself is not used: the board is the automatic rectangle and the PCB tab says why (${refusedFab.board.outlineRefused})`);
    await openExport(g.page);
    const row = M.exporters.fabChecklist(refusedFab).find((c) => c.key === 'outline').text;
    ok(await checkText(g.page, 'outline') === row && /^The outline stored for this board cannot be used: /.test(row)
      && (await Promise.all(['gerber', 'pnp', 'stl', 'step', 'ipc2581'].map((k) => button(g.page, k).isDisabled()))).every(Boolean), 'the checklist says so, and every fabrication download is refused');
    await g.page.keyboard.press('Escape');
    await until(async () => await g.page.locator('.dialog[aria-label="Export"]').count() === 0);
    await tool(g.page, 'board').click();
    await until(async () => await attr(g.page, 'data-mode') === 'board');
    ok(await g.page.locator('.pcb-board .pcb-tool[data-shape][aria-pressed=true]').count() === 0, 'in Board mode no shape is shown as the one in use');
    await shapeButton(g.page, 'rect').click();
    ok(await until(async () => g.saves.length === 1) && same(g.saves[0].fab.outline, { kind: 'rect', x: -6, y: -6, w: 42.42, h: 15.04 }) && await attr(g.page, 'data-outline') === 'rect'
      && await g.page.locator('[data-testid=pcb-board-notes]').count() === 0, 'choosing Rectangle replaces it with one that can be used, and the note goes');
  } finally {
    await g.close();
  }
}

async function fourLayers(M) {
  console.log('\n▸ Part 11 — four copper layers');
  const attr = (page, name) => stage(page).getAttribute(name);
  const said = (page) => page.locator('[data-testid=pcb-board-note]').innerText();
  const note = (page) => page.locator('[data-testid=pcb-note]').innerText();
  const layerSaid = (page) => page.locator('[data-testid=pcb-layer-note]').innerText();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const anyOrder = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
  const tool = (page, name) => page.locator(`.pcb-tool[data-tool=${name}]`);
  const byText = (page, text) => page.locator('.pcb-tools .pcb-tool', { hasText: text });
  const count2or4 = (page, n) => page.locator(`.pcb-board .pcb-tool[data-layers="${n}"]`);
  const key = (page, name) => page.locator(`.pcb-layer-key[data-show-layer="${name}"]`);
  const pickLayer = (page, name) => page.locator(`.pcb-tool[data-layer-pick="${name}"]`);
  const pourLayer = (page, name) => page.locator(`.pcb-board .pcb-tool[data-pour-layer="${name}"]`);
  const saved = async (h, n) => { await until(async () => h.saves.length >= n, 8000); return h.saves.length === n; };
  const r3 = (v) => String(Math.round(v * 1000) / 1000);
  const pathOf = (pts) => pts.map((q, i) => `${i ? 'L' : 'M'}${r3(q.x)},${r3(q.y)}`).join(' ');
  const at = async (page, x, y) => {
    const t = await page.locator('.pcb-svg > g').getAttribute('transform');
    const [, tx, ty, k] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(t).map(Number);
    const box = await stage(page).boundingBox();
    return { x: box.x + tx + x * k, y: box.y + ty + y * k };
  };
  // The page draws the copper the model derives from this design, layer by layer.
  const shows = async (page, design) => {
    const want = M.fabOf(design);
    const names = want.board.layers.map((l) => M.pcb.layerName(l, want.board.layers));
    return until(async () => await routedAttr(page) === `${want.routing.routed}/${want.routing.connections}` && await attr(page, 'data-check') === (want.check.ok ? 'pass' : 'fail')
      && await attr(page, 'data-layers') === String(want.board.layers.length)
      && same(await Promise.all(names.map((n) => page.locator(`.pcb-routed .pcb-copper[data-track][data-layer="${n}"]`).count())), want.board.layers.map((l) => want.routing.tracks.filter((t) => t.layer === l).length))
      && same((await page.locator('.pcb-pour').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-layer')}:${e.getAttribute('data-net')}:${e.getAttribute('data-rects')}`))).sort(),
        (want.routing.pours || []).map((q) => `${M.pcb.layerName(q.layer, want.board.layers)}:${want.board.nets[q.net].name}:${q.rects.length}`).sort()));
  };
  const strokeOf = (locator) => locator.evaluate((el) => { const c = getComputedStyle(el); return { stroke: c.stroke, dash: c.strokeDasharray, cap: c.strokeLinecap }; });

  const start = M.fixtures.blink();
  const two = M.fabOf(start);
  const padIndex = (ref, num) => two.board.pads.find((q) => two.board.parts[q.part].ref === ref && q.num === num).index;
  const pad = (page, ref, num) => page.locator(`.pcb-pad[data-pad="${padIndex(ref, num)}"]`);
  const h = await open({ design: start });
  const { page } = h;
  try {
    await openPcb(page);
    ok(await attr(page, 'data-layers') === '2' && same(await page.locator('.pcb-layer-key').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-show-layer')}:${e.getAttribute('aria-pressed')}`)), ['top:true', 'bottom:true'])
      && await shows(page, start), 'the board opens with two copper layers, and the legend has a key for each, both shown');
    await tool(page, 'board').click();
    await until(async () => await attr(page, 'data-mode') === 'board');
    ok(await count2or4(page, 2).getAttribute('aria-pressed') === 'true' && await count2or4(page, 4).getAttribute('aria-pressed') === 'false' && await page.locator('.pcb-board [data-pour-layer]').count() === 0
      && await page.locator('.pcb-board [data-field=plane]').count() === 0 && h.saves.length === 0, 'the Board panel offers Two layers (pressed) and Four layers, and no plane controls on a two-layer board');

    // ── two layers to four ──────────────────────────────────────────────────────────────
    await count2or4(page, 4).click();
    ok(await saved(h, 1) && same(h.saves[0].fab, { layers: 4 }) && h.saves[0].pcb === undefined, 'choosing Four layers saves once: design.fab.layers = 4 and nothing else');
    const four = M.fabOf(h.saves[0] || start);
    ok(await said(page) === 'The board has four copper layers now, from the top down: top, inner 1, inner 2, bottom. Vias and through-hole pads go through all four.'
      && await page.locator('[data-testid=pcb-board-note]').getAttribute('aria-live') === 'polite' && await count2or4(page, 4).getAttribute('aria-pressed') === 'true', `what that did is announced (${await said(page)})`);
    ok(await shows(page, h.saves[0]) && same(four.routing.tracks, two.routing.tracks) && same(four.routing.vias, two.routing.vias) && four.routing.outerLeft === 0,
      'the copper is what it was: a board two layers can finish keeps its tracks on the top and the bottom, and the inner layers stay empty');
    const keys = await page.locator('.pcb-layer-key').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-show-layer')}:${e.getAttribute('aria-pressed')}:${e.innerText.trim()}`));
    ok(same(keys, ['top:true:top copper', 'inner 1:true:inner 1 copper', 'inner 2:true:inner 2 copper', 'bottom:true:bottom copper'])
      && /^top copper · inner 1 copper · inner 2 copper · bottom copper · dashed = not routed/.test((await page.locator('.pcb-legend').innerText()).replace(/\s+/g, ' ')),
    'the legend now has four keys, in the order of the layers from the top down');
    const looks = [];
    for (const name of ['top', 'inner 1', 'inner 2', 'bottom']) looks.push(await strokeOf(key(page, name).locator('.pcb-key-stroke')));
    ok(looks[0].dash === 'none' && looks[3].dash === 'none' && looks[1].dash !== 'none' && looks[2].dash !== 'none' && looks[1].dash !== looks[2].dash && new Set(looks.map((l) => l.stroke)).size === 4
      && await key(page, 'inner 1').getAttribute('aria-label') === 'Show the inner 1 copper layer, drawn in long dashes' && await key(page, 'inner 2').getAttribute('aria-label') === 'Show the inner 2 copper layer, drawn in dots',
    `each inner layer has a line pattern of its own besides its colour, and its key says which (inner 1 "${looks[1].dash}", inner 2 "${looks[2].dash}")`);
    ok(/Copper layers, from the top down: top, inner 1, inner 2, bottom\.$/.test(await page.locator('.pcb-stage > .sr-only', { hasText: 'Copper layers' }).innerText()), 'the summary for a screen reader lists the four layers');

    // ── the ground pour: the inner layer under the top, then the bottom as well ────────
    ok(same(await page.locator('.pcb-board [data-pour-layer]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-pour-layer')}:${e.getAttribute('aria-pressed')}`)), ['inner 1:false', 'inner 2:false', 'bottom:false'])
      && await page.locator('.pcb-board [data-field=plane]').count() === 1, 'the panel now offers the ground pour on inner 1, inner 2 or the bottom, and a supply plane');
    await byText(page, 'Ground pour').click();
    ok(await saved(h, 2) && same(h.saves[1].fab, { layers: 4, pour: true }) && await shows(page, h.saves[1]), 'the Ground pour switch saves once, and the pour is drawn');
    const poured = M.fabOf(h.saves[1]);
    ok(poured.routing.pours.length === 1 && poured.routing.pours[0].layer === 2 && await pourLayer(page, 'inner 1').getAttribute('aria-pressed') === 'true'
      && (await page.locator('.pcb-pour').getAttribute('style') || '').includes('pcb-hatch-inner1')
      && await status(page) === `3 of 3 connections routed · clearance check passed · ground pour ${Math.round(poured.routing.pours[0].area)} mm² on the inner 1 layer`,
    `on a four-layer board it goes on the inner layer under the top, hatched, and the status says so (${await status(page)})`);
    await pourLayer(page, 'bottom').click();
    ok(await saved(h, 3) && same(h.saves[2].fab, { layers: 4, pour: { layers: [2, 1] } }) && await shows(page, h.saves[2]) && await page.locator('.pcb-pour').count() === 2
      && await said(page) === 'Ground pour on the inner 1 layer and the bottom layer.', `pressing "bottom" pours there too, in one save (${await said(page)})`);

    // ── hiding and showing a layer ──────────────────────────────────────────────────────
    await key(page, 'inner 1').click();
    ok(await until(async () => await attr(page, 'data-hidden') === 'inner 1') && await key(page, 'inner 1').getAttribute('aria-pressed') === 'false'
      && same(await page.locator('.pcb-pour').evaluateAll((els) => els.map((e) => e.getAttribute('data-layer'))), ['bottom']) && h.saves.length === 3
      && await layerSaid(page) === 'The inner 1 copper layer is hidden: 3 of 4 layers shown. Its tracks and its pour are not drawn; they are still on the board and in every file.',
    `a press on a key hides that layer's copper, saves nothing and is announced (${await layerSaid(page)})`);
    await key(page, 'bottom').focus();
    await page.keyboard.press('Space');
    ok(await until(async () => await attr(page, 'data-hidden') === 'inner 1,bottom') && await page.locator('.pcb-pour').count() === 0
      && await page.locator('.pcb-routed .pcb-copper[data-track][data-layer="bottom"]').count() === 0 && await page.locator('.pcb-routed .pcb-copper[data-track][data-layer="top"]').count() > 0,
    'from the keyboard too: the bottom layer\'s tracks and pour go, the top\'s stay');
    await page.keyboard.press('Space');
    await key(page, 'inner 1').click();
    ok(await until(async () => await attr(page, 'data-hidden') === null) && await shows(page, h.saves[2]) && await layerSaid(page) === 'The inner 1 copper layer is shown again: 4 of 4 layers shown.' && h.saves.length === 3,
      'pressing the keys again shows both layers again');

    // ── by hand on an inner layer ───────────────────────────────────────────────────────
    await byText(page, 'Route by hand').click();
    await until(async () => await attr(page, 'data-mode') === 'route');
    ok(same(await page.locator('.pcb-tool[data-layer-pick]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-layer-pick')}:${e.getAttribute('aria-pressed')}`)), ['top:true', 'inner 1:false', 'inner 2:false', 'bottom:false'])
      && await page.locator('.pcb-tool[data-tool=layer]').count() === 0 && /V goes to the next layer down and Shift\+V to the next one up .* 1 to 4 pick a layer counted from the top/.test(await page.locator('#pcb-route-keys').innerText()),
    'Route by hand offers a button for each of the four layers, the top pressed, and its keys are written out');
    await page.keyboard.press('v');
    const down1 = [await attr(page, 'data-layer'), await note(page)];
    await page.keyboard.press('v');
    await page.keyboard.press('v');
    const down3 = await attr(page, 'data-layer');
    await page.keyboard.press('v');
    const round = await attr(page, 'data-layer');
    await page.keyboard.press('Shift+V');
    const up = await attr(page, 'data-layer');
    await page.keyboard.press('3');
    ok(same(down1, ['inner 1', 'Drawing on the inner 1 layer, drawn in long dashes.']) && down3 === 'bottom' && round === 'top' && up === 'bottom'
      && await until(async () => await attr(page, 'data-layer') === 'inner 2') && await note(page) === 'Drawing on the inner 2 layer, drawn in dots.' && await pickLayer(page, 'inner 2').getAttribute('aria-pressed') === 'true',
    `V goes down a layer and round to the top, Shift+V goes up, 3 picks the third from the top; each is announced (${await note(page)})`);
    await key(page, 'inner 1').click();
    await stage(page).focus();
    await page.keyboard.press('2');
    ok(await until(async () => await attr(page, 'data-layer') === 'inner 1') && await attr(page, 'data-hidden') === null, 'picking a hidden layer to draw on shows it again');
    await page.keyboard.press('1');

    await pad(page, 'R1', '1').click();
    ok(await until(async () => await attr(page, 'data-draft') === '1') && /^D13 from R1 pad 1 on the top layer/.test(await note(page)), `a track starts on R1's pad, on the top (${await note(page)})`);
    await pickLayer(page, 'inner 1').click();
    ok(await until(async () => await note(page) === 'R1 pad 1 is a surface-mount pad on the top layer: a via cannot stand in it. Add a point first, then change layer.') && await attr(page, 'data-layer') === 'top'
      && await page.locator('.pcb-draft-via').count() === 0, `a layer change on a surface-mount pad is refused: no via in a pad (${await note(page)})`);
    const p1 = await at(page, 16.75, 4);
    await page.mouse.click(p1.x, p1.y);
    await pickLayer(page, 'inner 1').click();
    ok(await until(async () => await attr(page, 'data-layer') === 'inner 1') && await page.locator('.pcb-draft-via').count() === 1 && /^Via at .* mm, through all four layers; now on the inner 1 layer\.$/.test(await note(page))
      && await pickLayer(page, 'inner 1').getAttribute('aria-pressed') === 'true' && await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('pcb-stage')),
    `the inner 1 button drops a via and goes on on that layer, and the board has the keyboard again (${await note(page)})`);
    await page.keyboard.press('4');
    ok(await until(async () => await note(page) === 'The via here now leads to the bottom layer.') && await page.locator('.pcb-draft-via').count() === 1, 'another layer picked at the same place re-aims the one via');
    await page.keyboard.press('2');
    const p2 = await at(page, 9, 4);
    await page.mouse.click(p2.x, p2.y);
    ok(await until(async () => await attr(page, 'data-draft') === '4') && await page.locator('.pcb-draft[data-layer="inner 1"]').count() === 1, 'a point on the inner layer is drawn as inner copper');
    await pad(page, 'U1', '3').click();
    ok(await saved(h, 4), 'ending on the header\'s through-hole pad, on the inner layer, saves once');
    const drawn = h.saves[3].fab;
    ok(drawn.layers === 4 && same(drawn.pour, { layers: [2, 1] }) && drawn.tracks.length === 2 && drawn.vias.length === 1
      && same(drawn.tracks.map((t) => [t.net, t.layer, t.pts.length, t.route]), [['sig', 0, 2, 'r1'], ['sig', 2, 3, 'r1']])
      && same(drawn.tracks[1].pts.map((q) => [r3(q.x), r3(q.y)]), [['16.75', '4'], ['9', '4'], ['6.6', '1.52']]) && same(drawn.tracks[1].ends, [null, { part: 'u1', pad: '3' }]),
    'design.fab holds a top track, a via and a track on layer 2, the inner layer under the top, ending on U1 pad 3');
    const want = M.fabOf(h.saves[3]);
    const inner = want.routing.tracks.find((t) => t.layer === 2);
    ok(await shows(page, h.saves[3]) && want.check.ok && want.routing.routed === 3 && inner.manual
      && await page.locator('.pcb-routed .pcb-copper.pcb-l-inner1.pcb-manual').getAttribute('d') === pathOf(inner.pts), 'the board draws it: the track on inner 1 is the model\'s polyline, and the check passes');
    const look = await strokeOf(page.locator('.pcb-routed .pcb-copper.pcb-l-inner1.pcb-manual'));
    const topLook = await strokeOf(page.locator('.pcb-routed .pcb-copper.pcb-l-top').first());
    ok(look.dash !== 'none' && topLook.dash === 'none' && look.stroke !== topLook.stroke, `drawn dashed in its own colour, where a top track is solid (${look.dash})`);
    await page.keyboard.press('t');
    let hops = 0;
    while (hops < 12 && !/on the inner 1 layer/.test(await note(page))) { await page.keyboard.press('t'); hops += 1; }
    ok(/^D13, a hand-drawn or locked track on the inner 1 layer\. Delete removes it\.$/.test(await note(page)), `T reaches it and says which layer it is on (${await note(page)})`);
    await page.keyboard.press('Escape');

    // ── Export ──────────────────────────────────────────────────────────────────────────
    await openExport(page);
    const rows = M.exporters.fabChecklist(want);
    ok(await checkText(page, 'layers') === rows.find((c) => c.key === 'layers').text && /^Four copper layers, from the top down: top, inner 1, inner 2, bottom\./.test(await checkText(page, 'layers'))
      && await checkText(page, 'routing') === rows.find((c) => c.key === 'routing').text && /routed on 4 layers \(.*1 of them on the inner layers/.test(await checkText(page, 'routing'))
      && await checkText(page, 'pour') === rows.find((c) => c.key === 'pour').text && await checkText(page, 'pour-2') === rows.find((c) => c.key === 'pour-2').text,
    `the checklist states the four layers, the inner track and both pours (${await checkText(page, 'routing')})`);
    ok(/the two inner copper layers between them/.test(await page.locator('[data-format=gerber] .exp-note').innerText()) && /four copper layers, 1 oz on the outer two and 0\.5 oz on the inner two/.test(await page.locator('[data-format=ipc2581] .exp-note').innerText()),
      'the dialog\'s notes say what a four-layer package and file hold');
    const zip = await download(page, 'gerber');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p27-'));
    const file = path.join(dir, zip.name);
    fs.writeFileSync(file, zip.bytes);
    const entry = (suffix) => spawnSync('unzip', ['-p', file, suffix === 'README.txt' ? suffix : `offline-harness-board-${suffix}`], { encoding: 'utf8' }).stdout;
    const listing = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' }).stdout.trim().split('\n');
    ok(zip.bytes.equals(Buffer.from(M.exporters.gerberZip(want, 'Offline harness board'))) && spawnSync('unzip', ['-t', file]).status === 0 && listing.length === 11
      && same(listing.slice(0, 4), ['F_Cu.gtl', 'In1_Cu.g2', 'In2_Cu.g3', 'B_Cu.gbl'].map((n) => `offline-harness-board-${n}`)),
    'the Gerber package is the exporter\'s bytes: eleven entries, the four copper layers first, in order from the top');
    ok(/%TF\.FileFunction,Copper,L2,Inr\*%/.test(entry('In1_Cu.g2')) && /%TF\.FileFunction,Copper,L3,Inr\*%/.test(entry('In2_Cu.g3')) && /%TF\.FileFunction,Copper,L4,Bot\*%/.test(entry('B_Cu.gbl'))
      && count(entry('In1_Cu.g2'), /D01\*$/gm) >= 2 && /G36\*/.test(entry('In1_Cu.g2')) && !/G36\*/.test(entry('In2_Cu.g3')) && /TF\.FileFunction,Plated,1,4,PTH/.test(entry('PTH.drl')),
    'the inner files are numbered L2 and L3 and the bottom L4; inner 1 holds the drawn track and the pour, inner 2 only the lands of the holes');
    ok(/\nBoard: 42\.42 x 15\.04 mm, 4 copper layers, 3 parts, 7 pads\.\n/.test(entry('README.txt')) && /\n {2}L2 inner 1 copper {2}In1_Cu\.g2 {2}0\.0152 mm \(0\.5 oz\)\n {5}core {2}1\.0788 mm\n/.test(entry('README.txt'))
      && /A stack-up is the fabricator's to confirm/.test(entry('README.txt')) && /\nThe board is specified as 1\.6 mm, 4 layers, 1 oz copper on the outer layers and 0\.5 oz on the inner ones; choose the same when ordering\.\n/.test(entry('README.txt')),
    'the README states four layers, lists them with the stack-up, and says the stack-up is the fabricator\'s to confirm');
    fs.rmSync(dir, { recursive: true, force: true });
    const xml = (await download(page, 'ipc2581')).bytes.toString('utf8');
    const stamp = (/ origination="([^"]*)"/.exec(xml) || [])[1];
    const rev = Number((/ fileRevisionId="(\d+)"/.exec(xml) || [])[1]);
    ok(xml === M.exporters.boardIpc2581(want, 'Offline harness board', rev, stamp) && count(xml, /layerFunction="CONDUCTOR"/g) === 4 && count(xml, /layerFunction="DIELPREG"/g) === 2
      && count(xml, /<StackupLayer /g) === 7 && /<LayerFeature layerRef="In1_Cu">/.test(xml), 'the IPC-2581 file is the exporter\'s: four conductor layers, two prepregs and a core in a stack-up of seven');
    ok((await download(page, 'pnp')).bytes.equals(Buffer.from(M.exporters.pnpCsv(want.board))) && (await download(page, 'stl')).bytes.equals(Buffer.from(M.exporters.boardStl(want.board)))
      && same(M.exporters.pnpCsv(want.board), M.exporters.pnpCsv(two.board)) && Buffer.from(M.exporters.boardStl(want.board)).equals(Buffer.from(M.exporters.boardStl(two.board))),
    'pick and place and the STL are what the two-layer board gives: they do not depend on the layer count');
    await page.keyboard.press('Escape');
    await until(async () => await page.locator('.dialog[aria-label="Export"]').count() === 0);

    // ── undo, redo ──────────────────────────────────────────────────────────────────────
    await stage(page).focus();
    await page.keyboard.press('Control+z');
    ok(await saved(h, 5) && same(h.saves[4].fab, h.saves[2].fab) && await shows(page, h.saves[2]) && await page.locator('.pcb-l-inner1.pcb-manual').count() === 0, 'one undo takes the drawn connection back, via and both tracks, and nothing else');
    await page.keyboard.press('Control+Shift+z');
    ok(await saved(h, 6) && same(h.saves[5].fab, h.saves[3].fab) && await shows(page, h.saves[3]), 'redo brings it again');

    // ── back to two layers ──────────────────────────────────────────────────────────────
    await tool(page, 'board').click();
    await until(async () => await attr(page, 'data-mode') === 'board');
    await count2or4(page, 2).click();
    ok(await until(async () => await tool(page, 'two-confirm').count() === 1) && h.saves.length === 6 && await attr(page, 'data-layers') === '4'
      && /^Two layers leave no place for the track drawn by hand or locked on the inner layers\. It is not deleted: it stays in the design, drawn dashed in red, in no file, reported by the check, and the Gerbers are refused until the board has four layers again or you delete it/.test(await said(page)),
    `Two layers is not done at once: the panel says what will happen to the inner track and asks (${(await said(page)).slice(0, 90)}…)`);
    await tool(page, 'two-cancel').click();
    ok(await until(async () => await tool(page, 'two-confirm').count() === 0) && h.saves.length === 6 && await said(page) === 'Kept as it is: four layers.', 'Stay on four layers changes nothing');
    await count2or4(page, 2).click();
    await tool(page, 'two-confirm').click();
    ok(await saved(h, 7) && h.saves[6].fab.layers === undefined && same(h.saves[6].fab.tracks, h.saves[5].fab.tracks) && same(h.saves[6].fab.vias, h.saves[5].fab.vias) && same(h.saves[6].fab.pour, { layers: [2, 1] }),
      'confirmed, one save takes the layer count away and keeps every stored track, the one on layer 2 included, and the pour\'s layers');
    const back = M.fabOf(h.saves[6]);
    ok(await shows(page, h.saves[6]) && back.board.layers.length === 2 && !back.check.ok && same(back.routing.offLayer, [h.saves[6].fab.tracks[1].id]) && await attr(page, 'data-off-layer') === '1'
      && await page.locator('.pcb-orphan[data-stray=layer]').count() === 1 && same(await page.locator('.pcb-layer-key').evaluateAll((els) => els.map((e) => e.getAttribute('data-show-layer'))), ['top', 'bottom']),
    'the board has two layers again; the inner track is drawn as stray copper and the check fails');
    ok((await page.locator('[data-testid=pcb-faults] li').allInnerTexts()).some((t) => t === '1 hand-drawn piece of copper is on an inner layer, and the board has two layers: it is in no file. Set the board to four layers again, or delete it on the PCB tab')
      && /^The board has two copper layers again: top and bottom\. One track on the inner layers is kept and reported until dealt with\. On two layers the ground pour chosen for an inner layer is not made; the choice is kept for when the board has four again\.$/.test(await said(page))
      && await tool(page, 'orphans').innerText() === 'Delete 1 stray track' && back.routing.routed === 3,
    `the check, the panel and the toolbar all say so, and the autorouter has made the connection again on two layers (${await said(page)})`);
    await openExport(page);
    ok(await button(page, 'gerber').isDisabled() && await button(page, 'ipc2581').isDisabled() && /on an inner layer, and the board has two layers/.test(await checkText(page, 'clearance')) && await button(page, 'stl').isEnabled(),
      'the Gerbers and IPC-2581 are refused with that reason; the 3D files are not');
    await page.keyboard.press('Escape');
    await until(async () => await page.locator('.dialog[aria-label="Export"]').count() === 0);
    await count2or4(page, 4).click();
    ok(await saved(h, 8) && anyOrder(h.saves[7].fab) === anyOrder(h.saves[5].fab) && await shows(page, h.saves[5]) && await attr(page, 'data-off-layer') === '0' && await page.locator('.pcb-orphan').count() === 0
      && /The track stored on the inner layers is copper again\./.test(await said(page)), `Four layers again makes the inner track copper again and the board passes (${await said(page)})`);
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no page error and no request the harness did not answer (${[...h.errors, ...h.unhandled].slice(0, 2).join('; ') || 'none'})`);
  } finally {
    await h.close();
  }

  // ── a supply plane, on a board with through-hole supply pins ──────────────────────────
  const planes = { ...M.fixtures.mixed(), fab: { layers: 4, pour: true } };
  const g = await open({ design: planes });
  try {
    await openPcb(g.page);
    await tool(g.page, 'board').click();
    await until(async () => await attr(g.page, 'data-mode') === 'board');
    const select = g.page.locator('.pcb-board [data-field=plane]');
    const options = await select.locator('option').allInnerTexts();
    ok(await select.inputValue() === '' && options[0] === 'none' && options.includes('VCC') && !options.includes('GND') && await select.getAttribute('aria-label') === 'Net of the supply plane on an inner layer',
      `the supply plane is a labelled choice among the board's nets other than ground (${options.length - 1} of them)`);
    await select.selectOption({ label: 'VCC' });
    const vcc = M.fixtures.mixed().nets.find((n) => n.name === 'VCC').id;
    ok(await until(async () => g.saves.length === 1) && same(g.saves[0].fab, { layers: 4, pour: true, plane: { net: vcc } }), 'choosing VCC saves once: design.fab.plane names the net');
    const made = M.fabOf(g.saves[0] || planes);
    ok(await shows(g.page, g.saves[0]) && made.routing.pours.length === 2 && made.routing.pours[1].layer === 3 && made.board.nets[made.routing.pours[1].net].name === 'VCC' && made.check.ok
      && await g.page.locator('[data-testid=pcb-plane-layer]').innerText() === 'on inner 2' && (await g.page.locator('.pcb-pour[data-layer="inner 2"]').getAttribute('style') || '').includes('pcb-hatch-inner2')
      && new RegExp(` · ground pour ${Math.round(made.routing.pours[0].area)} mm² on the inner 1 layer · VCC plane ${Math.round(made.routing.pours[1].area)} mm² on the inner 2 layer · ${made.routing.byPlane} connections made by a plane$`).test(await status(g.page)),
    `the VCC plane is made on inner 2, the layer the ground pour leaves free, hatched its own way, and the status names both (${await status(g.page)})`);
    const bare = M.fabOf({ ...M.fixtures.mixed(), fab: { layers: 4 } });
    ok(made.routing.byPlane === 11 && await attr(g.page, 'data-by-plane') === '11' && made.routing.tracks.length < bare.routing.tracks.length
      && await g.page.locator('.pcb-routed .pcb-copper[data-track]').count() === made.routing.tracks.length && await g.page.locator('.pcb-rat').count() === 0,
    `the planes make 11 of the 25 connections with no track: the board draws ${made.routing.tracks.length} tracks where the same board without planes has ${bare.routing.tracks.length}, and nothing is dashed`);
    await openExport(g.page);
    ok(await checkText(g.page, 'pour-2') === M.exporters.fabChecklist(made).find((c) => c.key === 'pour-2').text && /^VCC plane on the inner 2 layer, joined to VCC: /.test(await checkText(g.page, 'pour-2'))
      && /; 11 of the connections are made by a plane, through a pad's own hole or a via, with no track$/.test(await checkText(g.page, 'routing'))
      && (await download(g.page, 'gerber')).bytes.equals(Buffer.from(M.exporters.gerberZip(made, 'Offline harness board'))), 'the checklist names the plane, and the Gerber package is the exporter\'s bytes for it');
    await g.page.keyboard.press('Escape');
    await until(async () => await g.page.locator('.dialog[aria-label="Export"]').count() === 0);
    await select.selectOption({ label: 'none' });
    ok(await until(async () => g.saves.length === 2) && same(g.saves[1].fab, { layers: 4, pour: true }) && await shows(g.page, g.saves[1]) && await said(g.page) === 'No supply plane.', 'choosing none takes the plane away again');
    ok(g.errors.length === 0 && g.unhandled.length === 0, `no page error and no request the harness did not answer (${[...g.errors, ...g.unhandled].slice(0, 2).join('; ') || 'none'})`);
  } finally {
    await g.close();
  }
}

// Run every part, or only the ones named: node scripts/studio-p18-fab-export-verify.js 2 3
(async () => {
  const M = await model();
  const all = [routedBoard, unroutedBoard, tooClose, rippedBoard, pouredBoard, byHandBoard, followedBoard, finePitch, sidesBoard, outlineBoard, fourLayers];
  const pick = process.argv.slice(2).map(Number);
  for (const [i, part] of all.entries()) if (!pick.length || pick.includes(i + 1)) await part(M);
  process.exit(done('P18 fabrication export') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
