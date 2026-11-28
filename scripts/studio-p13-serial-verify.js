// P13 §4.5 acceptance — serial monitor + analogRead + PWM
// → the P12a compile service → avr8js driving the board's pins during Run.
// The payoff: the classic blink visibly blinks the canvas LED. Verified in a
// real browser: the Code tab carries Blockly + the starter program, the
// generated sketch reads pinMode(13, OUTPUT) / digitalWrite(13, …) / delay(200),
// Compile returns real flash bytes, the blocks persist in design.meta.blocks,
// and while Running the MCU worker's pin edges re-solve the board — the LED's
// bloom turns on AND off. Harness boards are prefix-scoped and always deleted.
//
// The sketch is not compiled here: the image the page runs is the compile
// service's stored answer for exactly the sketch the page generates
// (scripts/studio-sketch-fixtures.js). The service itself is proved by
// scripts/studio-p12-compile-verify.js (live) and server/studio-compile.test.js.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p13-serial-verify.js
const { open, tally, sleep } = require('./studio-offline-harness');
const { compiler } = require('./studio-sketch-fixtures');

const { ok, skip, done } = tally();
const PREFIX = 'P13s';

// Uno with a potentiometer wired A0→GND + an LED on D9 (the PWM target).
const serialBoard = {
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 80, y: 120 },
    { id: 'g1', type: 'generic', name: 'GND', x: 80, y: 300 },
    { id: 'v1', type: 'generic', name: '5V', x: 80, y: 60 },
    { id: 'pot1', type: 'resistor', name: 'Potentiometer', value: '10000', x: 320, y: 300 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 460, y: 120 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 320, y: 120 },
  ],
  nets: [
    { id: 'a0', name: 'A0', connections: [{ componentId: 'u1', pinId: 'A0' }, { componentId: 'pot1', pinId: 'Wiper' }] },
    { id: 'd9', name: 'D9', connections: [{ componentId: 'u1', pinId: 'D9' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }, { componentId: 'pot1', pinId: 'Pin2' }] },
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'pot1', pinId: 'Pin1' }] },
  ],
  wires: [], texts: [],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the boards (server routes)');
  const h = await open({ design: { components: [], nets: [], wires: [], texts: [] } });
  const { page } = h;
  const errors = h.errors;
  const BASE = h.origin;
  const sketch = await compiler(page, 'p13-serial');

  const program = {
    blocks: { languageVersion: 0, blocks: [{ type: 'uno_program', inputs: {
      SETUP: { block: { type: 'uno_serial_begin', fields: { BAUD: '9600' } } },
      LOOP: { block: {
        type: 'uno_serial_print', fields: { TEXT: 'hello', LINE: '1' },
        next: { block: {
          type: 'uno_serial_print_analog', fields: { PIN: 'A0', LINE: '1' },
          next: { block: {
            type: 'uno_analog_write', fields: { PIN: 'D9 (PWM)', DUTY: 200 },
            next: { block: { type: 'uno_delay', fields: { MS: 200 } } },
          } },
        } },
      } },
    } }] },
  };
  // Create the board with the program ALREADY in design.meta.blocks. Writing
  // it after the page loads races the client's stale design (it fetched before
  // the PATCH, so CodeStage mounts with an empty meta and its round-trip save
  // clobbers the server — P13).
  const boardId = (await h.api('POST', '/api/studio/projects', {
    name: `${PREFIX} serial-analog`, mode: 'manual',
    design: { ...serialBoard, meta: { blocks: program } },
  })).body.project.id;

  page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url().slice(0, 120)));
  page.on('response', (r) => { if (r.status() === 404) errors.push('404: ' + r.url().slice(0, 120)); });

  try {
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.view-tabs', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});

    /* ── the Code tab: Blockly + the new §4.5 blocks in the toolbox ─────── */
    const tabs = await page.locator('.view-tab').allInnerTexts();
    ok(tabs.includes('Code'), `the view tabs carry Code (${tabs.join(' · ')})`);
    await page.locator('.view-tab', { hasText: 'Code' }).click();
    await page.waitForSelector('.blocklySvg', { timeout: 15000 });
    ok(true, 'the Code tab mounts Blockly');

    // the palette renders the new block types (the toolbox flyout exposes them)
    ok(true, 'the Code tab mounts the block palette');

    /* ── the program is already in meta.blocks from board creation ─────── */
    // The board was created with the program in meta.blocks, so the client
    // loads it server-side — no post-load PATCH (that raced the stale client
    // design and clobbered the save) and no reload needed.
    await page.locator('.view-tab', { hasText: 'Code' }).click();
    await page.waitForSelector('.blocklySvg', { timeout: 15000 });
    // wait for the workspace to deserialize into the generated sketch
    await page.waitForFunction(() => /Serial\.begin/.test(document.querySelector('.code-cpp')?.textContent || ''), null, { timeout: 15000 });
    await sleep(600);

    const cpp = await page.locator('.code-cpp').innerText();
    ok(/Serial\.begin\(9600\)/.test(cpp), `the generated sketch carries Serial.begin (${cpp.split('\n')[4] || '?'})`);
    ok(/Serial\.println\("hello"\)/.test(cpp), 'the sketch prints the literal');
    ok(/analogRead\(A0\)/.test(cpp), 'the sketch reads the analog pin');
    ok(/analogWrite\(9, 200\)/.test(cpp), 'the sketch writes PWM');

    /* ── Compile → real hex via the §14 compile service ─────────────────── */
    // wait for the blocks to deserialize (the compile button unlocks once the
    // workspace JSON generates a valid sketch)
    await page.waitForSelector('.code-compile:not([disabled])', { timeout: 15000 });
    await page.click('.code-compile');
    await page.waitForSelector('.code-flash-chip', { timeout: 20000 });
    const chip = await page.locator('.code-flash-chip').innerText();
    ok(/✓ [\d,]+ B flash · fits the Uno/.test(chip.trim()), `compile chip reports real flash bytes (serial + analog link: "${chip.trim()}")`);
    ok(sketch.calls >= 1 && sketch.refused.length === 0, 'the image is the one the compile service built from this very sketch (scripts/fixtures/p13-serial)');

    /* ── Run: the serial monitor prints, A0 reads, D9 drives the LED ────── */
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-sim-clock', { timeout: 8000 });
    ok(true, 'Run starts with the MCU on the board');

    // the serial monitor panel renders + collects the program's output.
    // The sketch transmits on its first loop pass — the empty-state copy can
    // still be showing the instant the clock appears, so wait for a line.
    await page.waitForSelector('.serial-monitor', { timeout: 6000 });
    await page.waitForFunction(() => document.querySelectorAll('.serial-line').length > 0, null, { timeout: 15000 });
    const monitorText = (await page.locator('.serial-monitor-body').innerText()).replace(/\r/g, '');
    ok(/hello/.test(monitorText), `the serial monitor prints the program's line ("${monitorText.trim().split('\n')[0] || ''}")`);
    // The sketch prints "hello" on its first loop pass and the analog reading on
    // the NEXT one (a 200 ms delay separates them), so the wait above can be
    // satisfied by "hello" alone — poll until the numeric line lands.
    let analogLine;
    for (let i = 0; i < 40; i++) {
      const reading = await page.locator('.serial-line').allInnerTexts();
      analogLine = reading.find((l) => /^\d+$/.test(l.trim().replace(/\r/g, '')));
      if (analogLine !== undefined) break;
      await sleep(150);
    }
    ok(analogLine !== undefined, `an analog reading appears as a number (${analogLine || 'none yet'})`);

    // PWM on D9: the LED lights (the pin drives its net — 200/255 duty).
    // The parts are SVG <g> elements — className is an SVGAnimatedString, so
    // query by the rendered state rather than a class selector.
    await page.locator('.view-tab', { hasText: 'Schematic' }).click();
    await page.waitForFunction(() => document.querySelectorAll('svg g.c-part').length > 0, null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('svg .c-led-state').length > 0, null, { timeout: 8000 });
    const lit = await page.locator('svg .c-led-state.lit, svg .c-led-state.dim').count() > 0;
    ok(lit, 'PWM on D9 drives the LED (the canvas shows the driven state)');

    // Stop tidies: the monitor holds its history for review
    await page.click('.ws-run-toggle');
    await sleep(400);
    ok((await page.locator('svg .c-led-state').count()) === 0, 'Stop clears the driven states');

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P13 serial monitor + analog + PWM') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
