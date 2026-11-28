// P9a Version history + Export dialogs — acceptance in a real browser, offline
// (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p9a-history-export-verify.js
//
// Part 1 — Version history: the dialog lists the restore points newest first
//   with one marked current, Preview swaps a snapshot into the canvas behind a
//   read-only banner and back, Restore asks first, sends the restore for the
//   chosen revision and shows what came back behind a banner that dismisses.
// Part 2 — Export: the checklist is derived from the board, the design JSON,
//   netlist and BOM CSV download and parse, the fabrication files are offered
//   as the board model (src/canvas/fab.ts) allows, and the IPC-2581 file that
//   downloads is the exporter's, byte for byte.
// Part 3 — an empty board: the checklist blocks every native download.
//
// What this is not: a test of the revision routes. The stand-in keeps restore
// points the way server/hardware.js does so the dialog has something to show;
// the routes themselves (snapshot on save, detail, restore, their 400/404/401
// answers, what is stored afterwards) are proved against a real server by
// scripts/studio-p9a-history-live.js.
const fs = require('fs');
const { open, tally, sleep, until, studio, PROJECT_ID } = require('./studio-offline-harness');

const { ok, skip, done } = tally();

// d1: R1 with an MPN. d2: + C1 (no MPN) + one net joining R1.1 and C1.1.
const R1 = { id: 'r1', type: 'resistor', name: 'R1', x: 100, y: 100, value: '10k', partNumber: 'RC0603FR-0710KL' };
const C1 = { id: 'c1', type: 'capacitor', name: 'C1', x: 220, y: 100, value: '100n' };
const blank = { components: [], nets: [], wires: [], texts: [] };
const d1 = { components: [R1], nets: [], wires: [], texts: [] };
const d2 = {
  components: [R1, C1],
  nets: [{ id: 'vcc', name: 'VCC', connections: [{ componentId: 'r1', pinId: '1' }, { componentId: 'c1', pinId: '1' }] }],
  wires: [], texts: [],
};

const stats = (page) => page.locator('.ws-stats').innerText();
const clean = (h) => `${[...h.errors, ...h.unhandled].join(' | ') || 'clean'}`;
const openMenu = async (page, label) => {
  await page.click('.ws-proj-menu');
  await page.locator(`.ovm-item:has-text("${label}")`).click();
};

async function historyAndExport(M) {
  console.log('\n▸ Part 1 — Version history');
  skip('not covered offline: sign-in, creating and deleting boards, and the revision routes themselves (list, detail, restore, 400/404/401): live in scripts/studio-p9a-history-live.js');
  const h = await open({ design: blank, history: true, project: { mode: 'manual' } });
  const { page } = h;
  const board = `/api/studio/projects/${PROJECT_ID}`;
  try {
    // Four restore points, seeded the way the live harness seeds the server:
    // save d1, save d2, restore d1, save d2 again.
    await h.api('PATCH', board, { design: d1 });
    const first = h.project.revision;
    await h.api('PATCH', board, { design: d2 });
    await h.api('POST', `${board}/revisions/${first}/restore`, {});
    await h.api('PATCH', board, { design: d2 });
    h.saves.length = 0;
    const restores = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/revisions\/\d+\/restore$/.test(r.url())) restores.push(Number(/revisions\/(\d+)\//.exec(r.url())[1])); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-proj-menu', { timeout: 20000 });
    await until(async () => /\d+ parts?/.test(await stats(page)), 15000);
    ok((await stats(page)).includes('2 parts'), 'the footer reflects the saved board (2 parts)');

    await page.click('.ws-proj-menu');
    const menu = page.locator('.ovm-menu');
    ok(await menu.locator('.ovm-item:has-text("Version history")').first().isEnabled(), 'the project menu offers Version history…');
    ok(await menu.locator('.ovm-item:has-text("Version history") .ovm-hint').innerText() === '§9.5', 'with its hint, §9.5');
    ok(await menu.locator('.ovm-item:has-text("Export") .ovm-hint').innerText() === '§9.6', 'and Export… with §9.6');

    await menu.locator('.ovm-item:has-text("Version history")').click();
    await page.waitForSelector('.dialog[aria-label="Version history"]', { timeout: 10000 });
    await page.waitForSelector('.hist-row', { timeout: 10000 });
    const nums = await page.locator('.hist-row .hist-num').allInnerTexts();
    ok(nums.length === 4 && nums.every((n, i) => i === 0 || parseInt(n.replace(/\D/g, ''), 10) < parseInt(nums[i - 1].replace(/\D/g, ''), 10)),
      `the dialog lists the four restore points, newest first (${nums.join(', ')})`);
    ok(await page.locator('.hist-row .hist-current-chip').count() === 1 && await page.locator('.hist-row').first().locator('.hist-current-chip').count() === 1,
      'exactly one row is marked current: the newest');
    ok((await page.locator('.hist-list').innerText()).includes(`Restored revision ${first}`), 'a restore is listed as its own row');

    // Preview the oldest snapshot (R1 only): the banner, and the canvas follows.
    await page.locator('.hist-row', { hasText: 'Schematic saved' }).last().locator('.hist-preview').click();
    await page.waitForSelector('.ws-banner-preview', { timeout: 10000 });
    await sleep(120);
    ok((await page.locator('.ws-banner-preview').innerText()).includes('read-only'), 'previewing puts up a banner that says read-only');
    ok((await stats(page)).includes('1 part') && await page.locator('.c-part').count() === 1, 'the canvas shows the previewed snapshot (1 part)');
    await page.click('.ws-banner-exit');
    await page.waitForSelector('.ws-banner-preview', { state: 'detached', timeout: 8000 });
    await sleep(80);
    ok((await stats(page)).includes('2 parts') && h.saves.length === 0, 'leaving the preview brings the current board back (2 parts); nothing was saved');

    // Restore the second-newest row (a d1 snapshot): confirm, then the banner.
    await openMenu(page, 'Version history');
    await page.waitForSelector('.hist-row', { timeout: 10000 });
    const target = page.locator('.hist-row').nth(1);
    const targetRev = parseInt((await target.locator('.hist-num').innerText()).replace(/\D/g, ''), 10);
    await target.locator('.hist-restore').click();
    await page.waitForSelector('.hist-confirm', { timeout: 8000 });
    ok(restores.length === 0, 'Restore asks before it does anything');
    await page.click('.hist-confirm-yes');
    await page.waitForSelector('.ws-banner-restored', { timeout: 12000 });
    const bannerTxt = await page.locator('.ws-banner-restored').innerText();
    ok(/restored/i.test(bannerTxt) && /revision \d+/.test(bannerTxt), `a banner announces the restore ("${bannerTxt.trim().slice(0, 72)}…")`);
    await sleep(150);
    ok((await stats(page)).includes('1 part'), 'the canvas now shows the restored snapshot (1 part)');
    ok(restores.length === 1 && restores[0] === targetRev && h.saves.length === 0,
      `the page asked the server to restore revision ${targetRev}, once, and did not write the design itself`);
    skip('not covered offline: that the restore is stored and recorded as the newest restore point (live harness)');
    await page.click('.ws-banner-dismiss');
    await page.waitForSelector('.ws-banner-restored', { state: 'detached', timeout: 8000 });
    ok(true, 'the banner dismisses');

    console.log('\n▸ Part 2 — Export');
    const now = M.fabOf(h.project.design);
    await openMenu(page, 'Export');
    await page.waitForSelector('.dialog[aria-label="Export"]', { timeout: 10000 });
    const checkTxt = await page.locator('.exp-check-list').innerText();
    ok(checkTxt.includes('1 component on the board') && /Every BOM row has an MPN/.test(checkTxt), 'the checklist is derived from the board: 1 component, every BOM row has an MPN');
    ok(/No nets yet/.test(checkTxt), 'and it warns there are no nets');

    const readDownload = async (sel) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click(sel)]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path(), 'utf8') };
    };
    const j = await readDownload('.exp-json');
    const parsed = JSON.parse(j.text);
    ok(parsed.format === 'zaplabs-design' && parsed.version === 1 && parsed.design?.components?.length === 1
      && parsed.name === h.project.name && parsed.revision === h.project.revision,
    `the design JSON parses: format, version, name, revision ${parsed.revision}, the design (${j.name})`);
    const nl = await readDownload('.exp-netlist');
    ok(nl.text.includes('comp R1') && nl.text.includes('1 part') && !nl.text.includes('comp C1'), `the netlist is the restored design's (${nl.name})`);
    const bomCsv = await readDownload('.exp-bom');
    ok(bomCsv.text.split('\n')[0] === 'Refs,Qty,Type,Value,Footprint,MPN,Manufacturer' && bomCsv.text.includes('RC0603FR-0710KL'), `the BOM CSV has its header and the MPN row (${bomCsv.name})`);

    // Fabrication files: offered once the board is routed and checked.
    await until(async () => await page.locator('[data-check=pending]').count() === 0);
    const gerbersOk = now.routing.unrouted.length === 0 && now.check.ok;
    for (const f of ['gerber', 'ipc2581', 'pnp', 'step', 'stl']) {
      const b = page.locator(`.exp-${f}`);
      const want = f === 'gerber' || f === 'ipc2581' ? gerbersOk : true;
      ok(await b.count() === 1 && await b.isEnabled() === want, `fabrication format ${f}: ${want ? 'offered' : 'refused, as the board model says'}`);
    }
    ok(await page.locator('.exp-dl-off').count() === 0 && !/Not offered/.test(await page.locator('.exp-fab').innerText()), 'no fabrication format is listed as not offered');
    if (gerbersOk) {
      const ipc = await readDownload('.exp-ipc2581');
      const stamp = (/ origination="([^"]*)"/.exec(ipc.text) || [])[1];
      ok(ipc.name === 'offline-harness-board-ipc2581.xml' && ipc.text.includes(`fileRevisionId="${h.project.revision}"`)
        && ipc.text === M.ipc2581(now, h.project.name, h.project.revision, stamp),
      `IPC-2581 downloads as ${ipc.name}: the bytes the exporter builds for this board at revision ${h.project.revision}`);
    } else skip('the restored board is not routed clean, so IPC-2581 is refused and was not downloaded');
    await page.keyboard.press('Escape');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${clean(h)})`);
  } finally {
    await h.close();
  }
}

async function emptyBoard() {
  console.log('\n▸ Part 3 — an empty board');
  const h = await open({ design: blank, project: { mode: 'manual' } });
  const { page } = h;
  try {
    await openMenu(page, 'Export');
    await page.waitForSelector('.dialog[aria-label="Export"]', { timeout: 10000 });
    await page.waitForSelector('.exp-blocked', { timeout: 10000 });
    ok((await page.locator('.exp-blocked').innerText()).trim().length > 0, `the checklist blocks the export and says why (${(await page.locator('.exp-blocked').innerText()).trim().slice(0, 70)})`);
    await page.waitForSelector('.exp-dl', { timeout: 10000 });
    const dls = await page.locator('.exp-dl').all();
    const anyEnabled = (await Promise.all(dls.map((b) => b.isEnabled()))).some(Boolean);
    ok(dls.length >= 3 && !anyEnabled, `all ${dls.length} native download buttons are disabled`);
    await page.keyboard.press('Escape');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${clean(h)})`);
  } finally {
    await h.close();
  }
}

(async () => {
  const [m, fab, exporters] = await Promise.all([studio('src/canvas/model.ts'), studio('src/canvas/fab.ts'), studio('src/panels/exporters.ts')]);
  const M = { fabOf: (design) => fab.fabOf(design, m.refdesMap(m.listComps(design))), ipc2581: exporters.boardIpc2581 };
  await historyAndExport(M);
  await emptyBoard();
  process.exit(done('P9a version history + export dialogs') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
