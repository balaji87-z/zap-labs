// P11 acceptance — realistic parts + the breadboard view (plan §2/§3.15;
// super-plan Phase 1). The done-when: the Breadboard tab renders the board as
// the bench sees it — power rails, the hole grid, the centre channel — with
// the parts in their physical bodies (the resistor's own colour bands from
// its value, a coloured LED dome, the tactile button, the rail tags), nets as
// coloured jumper strands, and the P10c Run lifecycle visible HERE: Run → the
// breadboard LED lights when the button is pressed (§5.2 live control).
// Harness boards are prefix-scoped and always deleted.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p11-breadboard-verify.js
const { open, tally } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const PREFIX = 'P11';

// 5V ── R1(150) ── SW ── D1(red) ── GND, with a VCC wire to probe visually.
const buttonLed = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 160, y: 60 },
    { id: 'sw1', type: 'button', name: 'Start Button', value: '', x: 260, y: 60 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 360, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }] },
    { id: 'leda', name: 'LED_A', connections: [{ componentId: 'sw1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [{ id: 'w1', points: [100, 30, 130, 30], net: 'vcc', layer: 'top' }],
  texts: [],
};

// A capacitor pair + a sensor: electrolytic ≥1 µF vs ceramic disc + a DIP body.
const mixedBoard = {
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 },
    { id: 'c1', type: 'capacitor', name: 'C1', value: '10µF', x: 160, y: 60 },
    { id: 'c2', type: 'capacitor', name: 'C2', value: '22pF', x: 260, y: 60 },
    { id: 'u1', type: 'sensor', name: 'DHT22', x: 360, y: 60 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'u1', pinId: 'VCC' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'u1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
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
  const mixId = await mk(`${PREFIX} mixed`, mixedBoard);


  try {
    /* ── the Breadboard tab renders the board as the bench sees it ───────── */
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.view-tabs', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    const tabs = await page.locator('.view-tab').allInnerTexts();
    ok(tabs.join('|').startsWith('Schematic|Breadboard|') && tabs.includes('Code'), `the view tabs carry Breadboard (${tabs.join(' · ')})`);

    await page.locator('.view-tab', { hasText: 'Breadboard' }).click();
    await page.waitForSelector('.bb-stage', { timeout: 15000 });
    ok(true, 'the Breadboard tab opens the breadboard stage');
    ok((await page.locator('.bb-board').count()) === 1, 'the substrate renders');
    ok((await page.locator('.bb-stripe-pos').count()) === 1 && (await page.locator('.bb-stripe-neg').count()) === 1,
      'power rails with the red/blue stripes');
    ok((await page.locator('.bb-channel').count()) === 1, 'the centre channel');
    ok((await page.locator('.bb-hole').count()) >= 100, `the hole grid (${await page.locator('.bb-hole').count()} holes)`);
    ok((await page.locator('.bb-colnum').count()) >= 2, 'column numbers every 5 columns');

    /* ── the parts in their physical bodies ──────────────────────────────── */
    ok((await page.locator('.bb-part[data-kind=resistor]').count()) === 1, 'the resistor renders as a physical body');
    const bandFills = [];
    for (let i = 0; i < 4; i++) bandFills.push(await page.locator('.bb-part[data-kind=resistor] .bb-band').nth(i).getAttribute('fill'));
    ok(bandFills.join(',') === '#7A4A21,#5A8A3C,#7A4A21,#C9A227',
      `R1's own colour bands for 150 Ω (brown-green-brown-gold, got ${bandFills.join(' ')})`);
    const domeFill = await page.locator('.bb-part[data-kind=led] .bb-led-dome').getAttribute('fill');
    ok(domeFill === '#E8483B', `the LED dome is the part's own red (${domeFill})`);
    ok((await page.locator('.bb-part[data-kind=button] .bb-btn-cap').count()) === 1, 'the tactile button with its round cap');
    ok((await page.locator('.bb-part[data-kind=supply] .bb-railtag-pos').count()) === 1, 'the supply tags the + rail');
    ok((await page.locator('.bb-part[data-kind=gnd] .bb-railtag-neg').count()) === 1, 'ground tags the − rail');

    /* ── nets read as coloured jumper strands ────────────────────────────── */
    const strandNets = await page.locator('.bb-strand').evaluateAll((els) => els.map((e) => e.getAttribute('data-net')));
    ok(strandNets.includes('VCC') && strandNets.includes('GND') && strandNets.includes('LED_A'),
      `strands for ${[...new Set(strandNets)].join(', ')}`);
    const vccColor = await page.locator('.bb-strand[data-net=VCC]').first().getAttribute('stroke');
    const gndColor = await page.locator('.bb-strand[data-net=GND]').first().getAttribute('stroke');
    ok(vccColor === '#C0392B' && gndColor === '#2B2420', 'VCC strands are red, GND strands black');

    /* ── the P10c Run lifecycle, visible on the breadboard ───────────────── */
    await page.click('.ws-run-toggle');
    await page.waitForSelector('.ws-sim-clock', { timeout: 8000 });
    ok(true, 'Run starts from the breadboard view (the topbar carries the lifecycle)');
    ok((await page.locator('.bb-led-bloom').count()) === 0, 'button at rest → the breadboard LED is off (no bloom)');
    const swBb = await page.locator('.bb-part[data-part=sw1]').boundingBox();
    ok(!!swBb, 'the button part sits on the board');
    // .bb-part is pointer-events:none (the stage hit-tests geometrically) —
    // click the real coordinates.
    await page.mouse.click(swBb.x + swBb.width / 2, swBb.y + swBb.height / 2);
    await page.waitForSelector('.bb-led-bloom', { timeout: 8000 });
    ok(true, 'press → the breadboard LED lights (bloom from the solved current)');
    ok(h.saves.length === 0 && h.projects.get(boardId).design.components.find((c) => c.id === 'sw1')?.value === '',
      'the press never touches the saved design (§5.2)');
    await page.mouse.click(swBb.x + swBb.width / 2, swBb.y + swBb.height / 2);
    await page.waitForSelector('.bb-led-bloom', { state: 'detached', timeout: 8000 });
    ok(true, 'press again → unlights');

    /* ── pan works (grab + drag) ─────────────────────────────────────────── */
    const before = await page.locator('.bb-svg > g').getAttribute('transform');
    const stage = await page.locator('.bb-stage').boundingBox();
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width / 2 + 120, stage.y + stage.height / 2 + 60, { steps: 6 });
    await page.mouse.up();
    const after = await page.locator('.bb-svg > g').getAttribute('transform');
    ok(before !== after, 'drag pans the board');

    /* ── the mixed board: electrolytic vs ceramic vs the DIP body ────────── */
    await page.goto(`${BASE}/app/p/${mixId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.view-tabs', { timeout: 20000 });
    await page.locator('.view-tab', { hasText: 'Breadboard' }).click();
    await page.waitForSelector('.bb-stage', { timeout: 15000 });
    ok((await page.locator('.bb-part[data-kind=electrolytic] .bb-cap-can').count()) === 1, '10 µF renders as an electrolytic can');
    ok((await page.locator('.bb-part[data-kind=electrolytic] .bb-cap-stripe').count()) === 1, 'the can carries its polarity stripe');
    ok((await page.locator('.bb-part[data-kind=ceramic] .bb-cap-disc').count()) === 1, '22 pF renders as a ceramic disc');
    ok((await page.locator('.bb-part[data-kind=ic] .bb-ic-body').count()) === 1, 'the DHT22 renders as a DIP body');

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P11 breadboard view') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
