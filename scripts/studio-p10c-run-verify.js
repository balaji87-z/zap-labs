// P10c acceptance — the Run lifecycle + solved part states (plan §5.1/§3.2/
// §5.3/§5.3.1; Phase 2's UX half). The plan's own done-when: "button→LED
// circuit lights/unlights on press; LED w/o resistor shows burn flow". The
// button is a live control while Running (§5.2 — the saved design untouched);
// the LED renders its bloom from the solved current; the fault banner speaks
// §5.3.1's sentence with the honest number and hands off to the agent; the
// selected wire pins a probe chip; the sim clock ticks; Stop freezes. Harness
// boards are prefix-scoped and always deleted.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p10c-run-verify.js
const { open, tally, sleep } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const PREFIX = 'P10c';

// 5V ── R1(330) ── MID ── SW ── LED_A ── D1(red) ── GND: the button gates the LED.
const buttonLed = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 160, y: 60 },   // §5.3.1's own suggestion → 20 mA → lit
    { id: 'sw1', type: 'button', name: 'Start Button', value: '', x: 260, y: 60 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 360, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }] },
    { id: 'leda', name: 'LED_A', connections: [{ componentId: 'sw1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [{ id: 'w1', points: [100, 30, 130, 30], net: 'vcc', layer: 'top' }],   // probe target (VCC)
  texts: [],
};

// LED straight across the rail — no resistor (§5.3.1 burn flow).
const noResistor = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 200, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the boards (server routes)');
  const h = await open({ design: { components: [], nets: [], wires: [], texts: [] } });
  const { page } = h;
  const errors = h.errors;
  const BASE = h.origin;

  // Boards go into the stand-in directly; the page then opens them by id.
  const mk = async (name, design) => (await h.api('POST', '/api/studio/projects', { name, mode: 'manual', design })).body.project.id;
  const boardId = await mk(`${PREFIX} button-led`, buttonLed);
  const burnId = await mk(`${PREFIX} no-resistor`, noResistor);


  try {
    /* ── the Run lifecycle on the button→LED board ──────────────────────── */
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-run-toggle', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    ok(await page.locator('.ws-run-toggle').innerText() === '▶ Run', 'the topbar carries ▶ Run (copper)');

    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-sim-clock', { timeout: 8000 });
    ok((await page.locator('.ws-run-toggle').innerText()) === '■ Stop', 'Run flips to ■ Stop');
    ok((await page.locator('.ws-sim-live').innerText()).includes('Running · 1×'), 'status chip: Running · 1×');

    // the sim clock ticks
    await sleep(2300);
    const clock = await page.locator('.ws-sim-clock').innerText();
    ok(/^00:0[2-9]/.test(clock.trim()), `sim clock ticks (reads ${clock.trim()})`);

    // the button at rest: the LED is off — no state overlay
    ok((await page.locator('.c-led-state').count()) === 0, 'button at rest → the LED is off (no bloom)');

    /* ── THE DONE-WHEN: press → lights; press again → unlights ──────────── */
    await page.locator('.c-part[aria-label*="Start Button"]').click();
    await page.waitForSelector('.c-led-state.lit', { timeout: 8000 });
    ok(true, 'press → the LED lights (bloom renders from the solved current)');
    ok(h.saves.length === 0 && h.projects.get(boardId).design.components.find((c) => c.id === 'sw1')?.value === '',
      'the press never touches the saved design (§5.2 controls are transient)');

    await page.locator('.c-part[aria-label*="Start Button"]').click();
    await page.waitForSelector('.c-led-state', { state: 'detached', timeout: 8000 });
    ok(true, 'press again → unlights');

    /* ── the probe (§5.3): the selected wire pins its solved voltage ────── */
    await page.locator('.c-part[aria-label*="Start Button"]').click();   // light it again
    await page.waitForSelector('.c-led-state.lit', { timeout: 8000 });
    await page.locator('.c-wire-group').first().click();
    await page.waitForSelector('.c-probe', { timeout: 8000 });
    const probeTxt = await page.locator('.c-probe-text').textContent() ?? '';
    ok(/VCC|MID|LED_A|GND/.test(probeTxt) && /V/.test(probeTxt), `probe chip pins a net voltage ("${probeTxt.trim()}")`);

    /* ── Stop freezes: states clear, clock stops ────────────────────────── */
    await page.click('.ws-run-toggle');
    await sleep(300);
    ok((await page.locator('.c-led-state').count()) === 0 && (await page.locator('.c-probe').count()) === 0,
      'Stop clears the states and the probe');
    ok((await page.locator('.ws-run-toggle').innerText()) === '▶ Run', 'Stop returns to ▶ Run');

    /* ── §5.3.1: LED w/o resistor shows the burn flow ───────────────────── */
    await page.goto(`${BASE}/app/p/${burnId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-run-toggle', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    await sleep(400);
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-banner-fault', { timeout: 15000 });
    const faultTxt = await page.locator('.ws-banner-fault').innerText();
    ok(/D1 would burn: (?:\d+ mA|>[\d.e+]+ A) \(limit 20 mA\)/.test(faultTxt), `the fault banner speaks §5.3.1 ("${faultTxt.split('.')[0]}…")`);
    ok(/≥ \d+ Ω/.test(faultTxt), 'the banner suggests a real resistor value');
    await page.waitForSelector('.c-led-state.overcurrent', { timeout: 8000 });
    ok(true, 'the LED renders its overcurrent state');

    // Fix with agent → the dock opens with the hand-off
    await page.locator('.ws-banner-fault .btn-soft').click();
    await sleep(600);
    ok(await page.locator('.dock-left').isVisible(), 'Fix with agent opens the agent dock');

    // Ignore once → the banner dismisses
    await page.locator('.ws-banner-fault .btn-ghost:has-text("Ignore once")').first().click();
    await page.waitForSelector('.ws-banner-fault', { state: 'detached', timeout: 8000 });
    ok(true, 'Ignore once dismisses the banner');

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P10c Run lifecycle') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
