// P7f acceptance — Simulation §10.14 (basic).
// Browser: the project menu opens the Simulation dialog — analysis setup
// (DC/AC/Transient + temperature) buffers locally, rejects junk with an
// inline alert and saves as ONE undoable write to design.meta.simulation
// (round-trips through a reopen), model coverage counts only what the
// parts actually link (missing parts get a chip and an agent hand-off
// that names just them), and the netlist is a deterministic derivation of
// the design's own nets with a text export. The Inspector's Simulation
// section gains an "Open simulation…" entry. No result is ever invented —
// readiness and connectivity only here (P7f scope); the DC operating point
// itself landed in P9b (canvas/solver.ts) and has its own harness.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p7f-sim-verify.js
const { open, tally, sleep } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const fs = require('fs');
const design = {
  components: [
    { id: 'ri', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603', simModel: 'EXT_R' },
    { id: 'uc', type: 'mcu', name: 'U?', x: 420, y: 200, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
    { id: 'ca', type: 'capacitor', name: 'C?', x: 200, y: 260, value: '100n', footprint: '0603', simModel: 'EXT_C' },
  ],
  nets: [
    { id: 'n1', name: 'SIG', netClass: 'HV', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
    { id: 'n2', name: 'VCC', netClass: 'power', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
  ],
  wires: [],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design, project: { name: 'P7f Sim harness', mode: 'manual' } });
  const { page } = h;
  const errors = h.errors;
  // What the page last stored: the stand-in keeps the design it was PATCHed.
  const getDesign = async () => h.project.design;

  try {
    /* ── project menu → Simulation… ───────────────────────────────────────── */
    await page.click('button[aria-label="Project menu"]');
    await page.waitForSelector('.ovm-menu', { timeout: 4000 });
    const items = await page.locator('.ovm-menu .ovm-item').allTextContents();
    ok(items.some((t) => t.includes('Simulation…')), `menu carries Simulation… (${items.length} items)`);
    await page.locator('.ovm-menu .ovm-item', { hasText: 'Simulation…' }).click();
    await page.waitForSelector('.sim-panel', { timeout: 5000 });
    ok(true, 'Simulation dialog opens from the project menu');

    /* ── setup defaults + junk rejection ──────────────────────────────────── */
    ok((await page.inputValue('.sim-analysis')) === 'DC' && (await page.inputValue('.sim-temp')) === '27',
      'setup defaults to DC / 27 °C');
    await page.fill('.sim-temp', 'abc');
    await page.click('.sim-save');
    await sleep(150);
    ok((await page.locator('.sim-err').count()) === 1 && (await page.locator('.sim-panel').count()) === 1,
      'junk temperature blocks the save with an inline alert');
    await page.fill('.sim-temp', '50');
    await page.selectOption('.sim-analysis', 'Transient');
    await page.click('.sim-save');
    await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
    ok(true, 'Save setup closes the dialog');

    /* ── persisted as ONE meta write (poll — the PATCH lands async) ───────── */
    let d = {};
    for (let i = 0; i < 12; i++) {
      d = await getDesign();
      if (d.meta && d.meta.simulation && d.meta.simulation.analysis === 'Transient') break;
      await sleep(250);
    }
    ok(d.meta && d.meta.simulation && d.meta.simulation.analysis === 'Transient'
      && d.meta.simulation.temp === '50' && d.meta.rules === undefined,
      `setup persisted to meta.simulation (${JSON.stringify(d.meta && d.meta.simulation)})`);

    /* ── reopen: round-trip + coverage + netlist ──────────────────────────── */
    await page.click('button[aria-label="Project menu"]');
    await page.waitForSelector('.ovm-menu', { timeout: 4000 });
    await page.locator('.ovm-menu .ovm-item', { hasText: 'Simulation…' }).click();
    await page.waitForSelector('.sim-panel', { timeout: 5000 });
    ok((await page.inputValue('.sim-analysis')) === 'Transient' && (await page.inputValue('.sim-temp')) === '50',
      'saved values round-trip into the dialog');

    const cov = (await page.textContent('.sim-cov-chip')) || '';
    ok(cov === '2 of 3 parts have simulation models', `coverage chip counts only linked models (${cov})`);
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.sim-row')].map((li) => ({
        ref: li.querySelector('.sim-ref')?.textContent || '',
        model: li.querySelector('.sim-model')?.textContent || '',
        missing: !!li.querySelector('.sim-model-missing'),
      })));
    ok(rows.map((r) => r.ref).join('|') === 'C1|R1|U1', `coverage rows natural-sorted (${rows.map((r) => r.ref).join('|')})`);
    ok(rows[0].model === 'EXT_C' && rows[1].model === 'EXT_R' && rows[2].missing && rows[2].ref === 'U1',
      'linked models show their id; the bare MCU carries a missing chip');

    const nl = (await page.textContent('.sim-netlist')) || '';
    ok(nl.includes('* P7f Sim harness — connectivity netlist (basic)') && nl.includes('* 3 parts · 2 nets'),
      'netlist header derives counts from the design');
    ok(nl.includes('comp R1 resistor 10k 0603 model=EXT_R')
      && nl.includes('comp U1 mcu ESP32-WROOM-32 MODULE')
      && !/comp U1 [^\n]*model=/.test(nl),
      'comp lines carry type/value/footprint and only linked models');
    ok(nl.includes('net SIG (HV): R1.2, U1.Pin1') && nl.includes('net VCC (power): R1.1, C1.1'),
      'net lines name members as Ref.pin with their class');

    /* ── netlist export ───────────────────────────────────────────────────── */
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      page.click('.sim-export'),
    ]);
    const fname = dl.suggestedFilename();
    const text = fs.readFileSync(await dl.path(), 'utf8');
    ok(fname === 'p7f-sim-harness.net', `netlist filename slugifies the project (${fname})`);
    ok(text === nl, 'exported file matches the preview exactly');

    /* ── Fill missing with agent ──────────────────────────────────────────── */
    ok(await page.locator('.sim-fix').isEnabled(), 'Fill missing with agent is enabled while parts lack models');
    await page.click('.sim-fix');
    await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
    ok((await page.locator('.dock-left:not(.rail)').count()) === 1, 'hand-off closes the dialog and expands the agent dock');
    const promptOk = await page.waitForFunction(() => {
      const b = [...document.querySelectorAll('.agent-bubble.user')].map((e) => e.textContent || '');
      const last = b[b.length - 1] || '';
      return last.includes('simModel') && last.includes('- U1 mcu') && !last.includes('R1') && !last.includes('C1');
    }, null, { timeout: 8000 }).then(() => true).catch(() => false);
    ok(promptOk, 'agent prompt names only the unmodelled part (U1)');

    /* ── Inspector entry: Open simulation… ────────────────────────────────── */
    await page.click('#ptab-objects');
    await page.waitForSelector('.obj-tree', { timeout: 5000 });
    if (await page.locator('.insp-wrap').isHidden()) await page.click('.panel-insp-toggle');
    const secOpen = await page.getAttribute('.insp-sec[data-sec="simulation"] .insp-sec-head', 'aria-expanded');
    if (secOpen !== 'true') await page.locator('.insp-sec[data-sec="simulation"] .insp-sec-head').click();
    await page.waitForSelector('.insp-sec[data-sec="simulation"] .insp-sec-body button:has-text("Open simulation…")', { timeout: 5000 });
    ok(true, 'Inspector Simulation section carries Open simulation…');
    await page.locator('.insp-sec[data-sec="simulation"] .insp-sec-body button', { hasText: 'Open simulation…' }).click();
    await page.waitForSelector('.sim-panel', { timeout: 5000 });
    ok((await page.locator('.sim-cov-chip').count()) === 1, 'Inspector entry opens the same dialog');
    await page.click('button[aria-label="Close dialog"]');
    await page.waitForSelector('.sim-panel', { state: 'detached', timeout: 4000 });
    ok(true, 'dialog closes via its close button');

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P7f simulation dialog') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
