// P18 fabrication export — acceptance in a real browser, offline
// (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p18-fab-export-verify.js
//
// Part 1 — a board that routes fully: the PCB tab draws real pads and routed
//   copper on both layers with nothing dashed, and it is the board model's
//   copper, not a sketch; panning and zooming do not route again; a part
//   moves and turns. The 3D tab shows the same board. Export offers the
//   fabrication files; each is downloaded, read back from disk and compared
//   with the board model.
// Part 2 — a board the router cannot finish: the PCB tab leaves the missing
//   connections dashed and counts them, the checklist names them, the Gerber
//   download is refused with that reason, and the rest still downloads.
// Part 3 — pads too close: the clearance check fails by name and distance and
//   refuses the Gerbers.
// Part 4 — a board one routing pass cannot finish (P20): the PCB tab shows the
//   copper rip-up and retry arrives at, every connection made, and the Gerbers
//   are offered.
// Part 5 — the ground pour (P20): the switch on the PCB tab works by mouse and
//   by keyboard, is stored in the design and can be undone; the tab draws the
//   rectangles the model poured; the checklist and the README say what was
//   poured, the bottom copper Gerber carries it as regions, and a board with
//   no ground net says why nothing was poured.
//
// The boards are the shared fixtures (studio/app/tests/fab-fixtures.mts). The
// files' contents are read back by independent tools in
// scripts/studio-p18-fab-verify.mjs; here the point is that the browser hands
// over the same bytes.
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
    ok(await button(page, 'gerber').isEnabled() === gerbersOk && await button(page, 'pnp').isEnabled() && await button(page, 'stl').isEnabled() && await button(page, 'step').isEnabled(),
      'Gerber, pick and place, STL and STEP can be downloaded');
    ok(await button(page, 'ipc2581').isDisabled() && /^Not offered\./.test(await page.locator('[data-format=ipc2581] .exp-note').innerText()), 'IPC-2581 is listed, disabled, and says it is not offered and why');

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
    ok(await page.locator('.exp-refused').count() === 1 && await button(page, 'pnp').isEnabled() && await button(page, 'stl').isEnabled() && await button(page, 'step').isEnabled(),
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

// Run every part, or only the ones named: node scripts/studio-p18-fab-export-verify.js 2 3
(async () => {
  const M = await model();
  const all = [routedBoard, unroutedBoard, tooClose, rippedBoard, pouredBoard];
  const pick = process.argv.slice(2).map(Number);
  for (const [i, part] of all.entries()) if (!pick.length || pick.includes(i + 1)) await part(M);
  process.exit(done('P18 fabrication export') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
