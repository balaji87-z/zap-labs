// P13 recordings → component models — acceptance in a real browser with no
// hardware, offline (scripts/studio-offline-harness.js).
//
//   npm run studio:build && node scripts/studio-p13-characterise-verify.js
//
// Part 1 — the Measure parts section with the simulated probe: which parts a
//   recording can measure, which lead is missing, the solver's own numbers
//   flagged as such and never offered as a model, the dataset download.
// Part 2 — a real board over the USB path: the stream is what a probe would
//   send from a board whose LED and resistor differ from the design. The
//   recording recovers them; the measured LED is put to use, the simulation
//   then agrees with the board, and the part's value is untouched.
// Part 3 — a capacitor read from the edges of an RC node.
// Part 4 — a potentiometer: the board's wiper position is read and the running
//   simulation's control is set to it, without touching the saved design.
// Part 5 — the part library: a measurement saved from one recording, a library
//   that came from another board put to use on this one, and Settings.
//
// The "board" is the Studio's own solver run on an as-built design. The maths
// is covered without a browser by studio/app/tests/characterise.test.mts.
const fs = require('fs');
const { open, tally } = require('./studio-offline-harness');

const { ok, done } = tally();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// An Uno beside two circuits across 5 V: R1 feeding an LED (node LEDA on A0)
// and the R2/R3 divider (MID on A1). A3 is on the rail. Parts are numbered
// top to bottom, left to right, so their positions fix their names.
const board = ({ led = 'red', r2 = '10k', rail } = {}) => ({
  components: [
    { id: 'v1', type: 'generic', name: '5V', ...(rail ? { value: rail } : {}), x: 120, y: 40 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '220', x: 360, y: 80 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: r2, x: 560, y: 100 },
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 200 },
    { id: 'd1', type: 'led', name: 'LED', value: led, x: 360, y: 260 },
    { id: 'r3', type: 'resistor', name: 'Resistor', value: '10k', x: 560, y: 280 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 420 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'A3' }] },
    { id: 'leda', name: 'LEDA', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }, { componentId: 'u1', pinId: 'A0' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r2', pinId: 'Pin2' }, { componentId: 'r3', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'A1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }, { componentId: 'r3', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
});

// D8 drives a 10 µF capacitor through 10k; the node RC is on A2.
const rcBoard = () => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 160 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '10k', x: 360, y: 80 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '10µF', x: 360, y: 260 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 380 },
  ],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'u1', pinId: 'D8' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'rc', name: 'RC', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }, { componentId: 'u1', pinId: 'A2' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
});

const state = (page) => page.locator('[data-testid=probe-state]').innerText();
const lead = (page, ch) => page.locator(`tr[data-lead="${ch}"]`);
const status = (page, ch) => lead(page, ch).getAttribute('data-status');
const boardCol = (page, ch) => lead(page, ch).locator('[data-col=board]').innerText();
const solverCol = (page, ch) => lead(page, ch).locator('[data-col=solver]').innerText();
const openProbeTab = (page) => page.getByRole('tab', { name: /^Probe/ }).click();
const parts = (page) => page.locator('[data-testid=probe-parts]');
const intro = (page) => page.locator('[data-testid=probe-parts-intro]').innerText();
const finding = (page, title) => parts(page).locator('li[data-finding]').filter({ hasText: title });
const fState = (page, title) => finding(page, title).getAttribute('data-state');
const fLine = (page, title) => finding(page, title).locator('.probe-finding-line').innerText();
const fNotes = async (page, title) => {
  const d = finding(page, title).locator('details');
  if (!await d.count()) return '';
  if (!await d.evaluate((el) => el.open)) await d.locator('summary').click();
  return d.innerText();
};
async function until(cond, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await sleep(100); }
  return false;
}
const recordedCount = async (page) => {
  const m = (await page.getByRole('button', { name: /Stop recording/ }).innerText().catch(() => '')).replace(/,/g, '').match(/\((\d+)\)/);
  return m ? Number(m[1]) : 0;
};
async function downloadJson(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Download dataset/ }).click(),
  ]);
  return { name: download.suggestedFilename(), doc: JSON.parse(fs.readFileSync(await download.path(), 'utf8')) };
}

async function simulated() {
  console.log('\n▸ Part 1 — Measure parts with the simulated probe');
  const h = await open({ design: board() });
  const { page } = h;
  try {
    await openProbeTab(page);
    ok(await parts(page).count() === 1 && await parts(page).locator('li[data-finding]').count() === 2, 'the Probe tab lists the parts a recording can measure: the LED and the resistor pair');
    ok(/A recording can work out what these parts really are\. Record while the board runs, then stop\./.test(await intro(page)), 'and says how, before anything is connected');
    ok(await fState(page, 'D1 forward voltage') === 'ready' && /^Ready\. Record while D1 is lit\.$/.test(await fLine(page, 'D1 forward voltage')), 'D1 is ready: its node and the rail already have analog leads');
    ok(await fState(page, 'R2 / R3 ratio') === 'ready', 'so is the R2 / R3 pair');
    ok(await parts(page).getByRole('button').count() === 0, 'with nothing recorded there is nothing to adopt or download');

    await lead(page, 'A0').locator('select').selectOption('');
    ok(await fState(page, 'D1 forward voltage') === 'needs-leads' && await fLine(page, 'D1 forward voltage') === 'Put an analog lead on LEDA.', 'with the lead taken off LEDA, D1 says which net needs one');
    await lead(page, 'D7').locator('select').selectOption('leda').catch(() => {});
    await page.getByRole('button', { name: /unused digital leads/ }).click();
    await lead(page, 'D7').locator('select').selectOption('leda');
    ok(await fState(page, 'D1 forward voltage') === 'needs-leads', 'a digital lead there is not enough: it reads a level, not a voltage');
    await page.getByRole('button', { name: 'Reset leads' }).click();
    ok(await fState(page, 'D1 forward voltage') === 'ready', 'Reset leads makes it ready again');

    await page.getByRole('button', { name: 'Simulated probe' }).click();
    await until(async () => /Live/.test(await state(page)));
    await page.getByRole('button', { name: /Run/ }).first().click();
    await until(async () => await status(page, 'A0') === 'match');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    ok(/^Recording\. Stop to see what it measured\.$/.test(await intro(page)), 'while recording the section says to stop to see the result');
    await until(async () => await recordedCount(page) >= 120);
    await page.getByRole('button', { name: /Stop recording/ }).click();

    ok(await until(async () => await fState(page, 'D1 forward voltage') === 'measured'), 'Stop: D1 is measured from the recording');
    ok(/^From 1\.\d s recorded: 1 steady reading\.$/.test(await intro(page)), `the section says what the recording held (${await intro(page)})`);
    ok(/^2\.0\d V at 20 mA, ±0\.0\d V\. The simulation uses 2\.00 V\.$/.test(await fLine(page, 'D1 forward voltage')), `D1 reads back the model\u2019s own 2.00 V (${await fLine(page, 'D1 forward voltage')})`);
    ok(/^1\.00\d measured, 1\.000 designed: .*inside the pair’s ±10 %\.$/.test(await fLine(page, 'R2 / R3 ratio')), `the pair reads back 1.000 (${await fLine(page, 'R2 / R3 ratio')})`);
    ok(/these are the solver’s own numbers, not measurements of a board/.test(await page.locator('[data-testid=probe-parts-sim]').innerText()), 'the section says these are the solver\u2019s own numbers');
    ok(await parts(page).getByRole('button', { name: /in the simulation/ }).count() === 0, 'and offers none of them as a model');

    const { name, doc } = await downloadJson(page);
    ok(name === 'offline-harness-board-parts.json' && doc.format === 'zaplabs-characterisation/1', 'the dataset downloads as <board>-parts.json');
    ok(doc.probe.source === 'sim' && /simulated probe/.test(doc.warning || ''), 'it carries the same warning');
    ok(doc.measurements.length === 2 && doc.measurements[0].kind === 'junction' && doc.measurements[1].kind === 'divider', 'with one entry per measured part');

    await page.getByRole('button', { name: 'Record', exact: true }).click();
    ok(await until(async () => await fState(page, 'D1 forward voltage') === 'ready'), 'a new recording replaces the old one');
    await page.getByRole('button', { name: /Stop recording/ }).click();

    ok(h.saves.length === 0, 'none of it touched the saved design');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// A stand-in for navigator.serial: the page reads its stream exactly as it
// would a USB device; the harness decides what it sends.
function fakeSerial() {
  const s = { controller: null };
  window.__serial = s;
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      async requestPort() {
        const port = {
          readable: null,
          async open() { port.readable = new ReadableStream({ start(c) { s.controller = c; } }); },
          async close() { port.readable = null; },
        };
        return port;
      },
    },
  });
  const enc = new TextEncoder();
  // plays `lines` at the probe's rate: ten frames every 100 ms
  window.__play = (lines) => {
    let at = 0;
    const iv = setInterval(() => {
      if (at >= lines.length || !s.controller) { clearInterval(iv); return; }
      try { s.controller.enqueue(enc.encode(lines.slice(at, at + 10).join(''))); } catch { clearInterval(iv); }
      at += 10;
    }, 100);
  };
  window.__unplug = () => s.controller.close();
}

const VREF = 5020;                 // the probe's own supply, as it reports it
const toCounts = (volts) => Math.max(0, Math.min(1023, Math.round((volts / (VREF / 1000)) * 1023)));

async function usb() {
  console.log('\n▸ Part 2 — a board that differs from the design, over the USB path');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  const { solveDc } = await import('../studio/app/src/canvas/solver.ts');

  // The design says a red LED, a 10k/10k pair and a 5 V rail. The board was
  // built with a 3.0 V LED and a 10.3k R2, and its rail sits at 4.8 V: solve
  // THAT to know what a probe on it reads.
  const built = board({ led: '3.0V', r2: '10.3k', rail: '4.8V' });
  const r = solveDc(built, new Map(), {});
  if (!r.ok) throw new Error(r.reason);
  const at = Object.fromEntries(r.nodes.map((n) => [n.net, n.volts]));
  const designed = solveDc(board(), new Map(), {});
  const designedLeda = designed.ok ? designed.nodes.find((n) => n.net === 'LEDA').volts : NaN;
  console.log(`  (the board: VCC ${at.VCC.toFixed(3)} V, LEDA ${at.LEDA.toFixed(3)} V, MID ${at.MID.toFixed(3)} V; as designed LEDA would be ${designedLeda.toFixed(3)} V)`);

  const hello = encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: VREF, hz: 100, adcBits: 10 });
  let seq = 0;
  const frames = (n) => {
    const out = [];
    for (let i = 0; i < n; i++, seq++) {
      const jitter = () => ((seq * 7 + i) % 3) - 1;
      out.push(encodeFrame({ seq, ms: seq * 10, analog: [toCounts(at.LEDA) + jitter(), toCounts(at.MID) - jitter(), 0, toCounts(at.VCC), 0, 0], dmask: 0 }));
    }
    return out;
  };

  const h = await open({ design: board(), init: fakeSerial });
  const { page } = h;
  try {
    await openProbeTab(page);
    await page.getByRole('button', { name: 'Connect USB probe' }).click();
    await until(async () => /Waiting for the probe/.test(await state(page)));
    await page.evaluate(({ lines }) => window.__play(lines), { lines: [hello, ...frames(3000)] });   // thirty seconds of board
    ok(await until(async () => /Live · zap-probe\/1\.0 · reference 5\.02 V/.test(await state(page))), 'the probe on the board is live');

    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await until(async () => await recordedCount(page) >= 200);
    await page.getByRole('button', { name: /Stop recording/ }).click();

    ok(await until(async () => await fState(page, 'D1 forward voltage') === 'measured'), 'two seconds recorded: D1 is measured');
    const ledLine = await fLine(page, 'D1 forward voltage');
    ok(/^3\.0\d V at 20 mA, ±0\.0\d V\. The simulation uses 2\.00 V\.$/.test(ledLine), `the board\u2019s LED is a 3.0 V part, not the design\u2019s 2.0 V (${ledLine})`);
    const ledNotes = await fNotes(page, 'D1 forward voltage');
    ok(/Read 2\.9\d V at \d(\.\d+)? mA through R1\./.test(ledNotes), 'how it was read: the voltage across it at the current R1 carried');
    ok(/Takes U2\.A0 on LEDA to be an input/.test(ledNotes) && !/design 5\.00 V/.test(ledNotes), `what it assumes: the controller pin is an input; the rail was read (4.8 V), not assumed (${ledNotes.replace(/\s*\n\s*/g, ' | ')})`);
    const pairLine = await fLine(page, 'R2 / R3 ratio');
    ok(/^1\.0[23]\d measured, 1\.000 designed: [23]\.\d % high, inside the pair’s ±10 %\.$/.test(pairLine), `R2 is 3 % high against R3, inside tolerance (${pairLine})`);
    ok(/If R3 is exactly 10 kΩ, R2 is 10\.[2-4] kΩ\./.test(await fNotes(page, 'R2 / R3 ratio')), 'and what R2 would be if R3 is exact');
    ok(await page.locator('[data-testid=probe-parts-sim]').count() === 0, 'a real recording carries no simulated-probe warning');
    ok(await finding(page, 'R2 / R3 ratio').getByRole('button').count() === 0, 'a ratio is not a model: the pair offers nothing to adopt');

    // the simulation, as designed, disagrees with the board
    await page.getByRole('button', { name: /Run/ }).first().click();
    ok(await until(async () => await status(page, 'A0') === 'diverges'), `Run: the board\u2019s LEDA (${await boardCol(page, 'A0')}) diverges from the simulation (${await solverCol(page, 'A0')})`);

    const use = finding(page, 'D1 forward voltage').getByRole('button', { name: /^Use 3\.0\d V in the simulation$/ });
    ok(await use.count() === 1, 'D1 offers its measured forward voltage to the simulation');
    await use.click();
    ok(await until(async () => h.saves.length === 1), 'adopting it saves the design once');
    const led = h.saves[0].components.find((c) => c.id === 'd1');
    ok(/^measured 3\.0\dV$/.test(led.simModel) && led.value === 'red', `the LED keeps its value ("${led.value}") and carries the model ("${led.simModel}")`);
    ok(JSON.stringify({ ...h.saves[0], components: h.saves[0].components.map((c) => { const { simModel: _m, ...rest } = c; return rest; }) }) === JSON.stringify(board()), 'nothing else in the design changed');
    ok(await until(async () => await status(page, 'A0') === 'match'), `the simulation now agrees with the board on LEDA (${await boardCol(page, 'A0')} against ${await solverCol(page, 'A0')})`);
    ok(await until(async () => /measured model in use/.test(await finding(page, 'D1 forward voltage').innerText())), 'D1 is marked as using its measured model');
    ok(/The simulation uses 3\.0\d V, as measured\.$/.test(await fLine(page, 'D1 forward voltage')) && await use.count() === 0, 'and has nothing further to adopt');

    const { name, doc } = await downloadJson(page);
    const entry = doc.measurements.find((m) => m.kind === 'junction');
    ok(name === 'offline-harness-board-parts.json' && doc.probe.source === 'serial' && doc.probe.referenceVolts === 5.02 && doc.warning === undefined, 'the dataset names the probe and its reference, with no warning');
    ok(entry && Math.abs(entry.vf - 3.0) < 0.03 && entry.points.length === 1 && entry.parts[0].ref === 'D1' && entry.parts[0].value === 'red', `it holds D1\u2019s measured point and forward voltage (${entry && entry.vf} V)`);
    ok(doc.recording.frames >= 200 && doc.recording.operatingPoints === 1, `and what was recorded (${doc.recording.frames} frames)`);

    await finding(page, 'D1 forward voltage').getByRole('button', { name: 'Back to the design value' }).click();
    ok(await until(async () => h.saves.length === 2) && JSON.stringify(h.saves[1]) === JSON.stringify(board()), 'Back to the design value restores the design exactly');
    ok(await until(async () => await status(page, 'A0') === 'diverges'), 'and the simulation disagrees with the board again');
    ok(await finding(page, 'D1 forward voltage').getByRole('button', { name: /^Use 3\.0\d V in the simulation$/ }).count() === 1, 'the measured value is on offer again');

    await page.evaluate(() => window.__unplug());
    ok(await until(async () => /Not connected/.test(await state(page))), 'unplugged');
    ok(await fState(page, 'D1 forward voltage') === 'measured' && await page.getByRole('button', { name: /Download dataset/ }).count() === 1, 'the recording and its measurements outlive the connection');
    const expected = [/The probe stopped responding/];
    ok(h.errors.filter((e) => !expected.some((re) => re.test(e))).length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function capacitor() {
  console.log('\n▸ Part 3 — a capacitor from the edges of its RC node');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  // The design says 10 µF through 10k (100 ms). The capacitor on the board is
  // 8.2 µF: D8 toggles every half second and RC follows with tau = 82 ms.
  const TAU = 0.082;
  const lines = [encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 })];
  let v = 0;
  let target = 0;
  for (let seq = 0; seq < 1500; seq++) {
    if (seq > 0 && seq % 50 === 0) { target = target ? 0 : 5; v = target + (v - target) * Math.exp(-0.004 / TAU); } else v = target + (v - target) * Math.exp(-0.01 / TAU);
    const c = Math.max(0, Math.min(1023, Math.round((v / 5) * 1023) + ((seq * 5) % 3) - 1));
    lines.push(encodeFrame({ seq, ms: seq * 10, analog: [0, 0, c, 0, 0, 0], dmask: target ? 1 << 6 : 0 }));
  }

  const h = await open({ design: rcBoard(), init: fakeSerial });
  const { page } = h;
  try {
    await openProbeTab(page);
    ok(await fState(page, 'C1 capacitance') === 'ready' && await fLine(page, 'C1 capacitance') === 'Ready. Record while what drives R1 switches, so C1 charges or discharges.', 'C1 is listed, with what the recording needs to show');
    await page.getByRole('button', { name: 'Connect USB probe' }).click();
    await until(async () => /Waiting for the probe/.test(await state(page)));
    await page.evaluate(({ text }) => window.__play(text), { text: lines });
    await until(async () => /Live/.test(await state(page)));
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await until(async () => await recordedCount(page) >= 320);
    await page.getByRole('button', { name: /Stop recording/ }).click();

    ok(await until(async () => await fState(page, 'C1 capacitance') === 'measured'), 'three seconds of edges recorded: C1 is measured');
    const line = await fLine(page, 'C1 capacitance');
    ok(/^8\.[0-4]\d? µF measured, 10 µF designed: 1[5-9] % low, inside its ±20 %\.$/.test(line), `the board\u2019s capacitor is 8.2 µF (${line})`);
    const notes = await fNotes(page, 'C1 capacitance');
    ok(/Time constant 8\d(\.\d)? ms through R1 \(10 kΩ\) over [4-7] edges/.test(notes), `from the time constant of each edge (${(notes.match(/Time constant[^.]*\.\d? ?ms[^,]*/) || [notes.split('\n')[1]])[0]})`);

    await finding(page, 'C1 capacitance').getByRole('button', { name: /^Use 8\.\d\d? µF in the simulation$/ }).click();
    ok(await until(async () => h.saves.length === 1), 'adopting it saves the design');
    const cap = h.saves[0].components.find((c) => c.id === 'c1');
    ok(/^measured 8\.\d\d?µF$/.test(cap.simModel) && cap.value === '10µF', `the capacitor keeps its 10 µF value and carries the model ("${cap.simModel}")`);
    ok(await until(async () => /The simulation uses 8\.\d\d? µF, as measured\.$/.test(await fLine(page, 'C1 capacitance'))), 'and the finding says the simulation now uses it');

    // the Simulation dialog's transient run is where a capacitor's value shows
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// CW on the rail, CCW on ground, the wiper on the Uno's A0. A1 is on the rail.
const potBoard = () => ({
  components: [
    { id: 'v1', type: 'generic', name: '5V', x: 120, y: 40 },
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 200 },
    { id: 'p1', type: 'potentiometer', name: 'Potentiometer', value: '10k', x: 360, y: 200 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 420 },
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'p1', pinId: 'CW' }, { componentId: 'u1', pinId: 'A1' }] },
    { id: 'wiper', name: 'WIPER', connections: [{ componentId: 'p1', pinId: 'Wiper' }, { componentId: 'u1', pinId: 'A0' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'p1', pinId: 'CCW' }] },
  ],
  wires: [], texts: [],
});

async function pot() {
  console.log('\n▸ Part 4 — a potentiometer: the board\u2019s wiper position sets the simulation\u2019s control');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  // the knob on the board sits where the wiper reads 3.5 V of a 5.0 V rail: 30 % in the simulation's terms
  const lines = [encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: VREF, hz: 100, adcBits: 10 })];
  for (let seq = 0; seq < 3000; seq++) lines.push(encodeFrame({ seq, ms: seq * 10, analog: [toCounts(3.5) + (seq % 3) - 1, toCounts(5.0), 0, 0, 0, 0], dmask: 0 }));

  const h = await open({ design: potBoard(), init: fakeSerial });
  const { page } = h;
  try {
    await openProbeTab(page);
    const title = /wiper position/;
    ok(await fState(page, title) === 'ready' && /Record with .*knob where you want it read/.test(await fLine(page, title)), 'the potentiometer is listed, with what to record');
    await page.getByRole('button', { name: 'Connect USB probe' }).click();
    await until(async () => /Waiting for the probe/.test(await state(page)));
    await page.evaluate(({ text }) => window.__play(text), { text: lines });
    await until(async () => /Live/.test(await state(page)));
    await page.getByRole('button', { name: /Run/ }).first().click();
    ok(await until(async () => await status(page, 'A0') === 'diverges'), `Run: the simulation\u2019s wiper starts at 50 % (${await solverCol(page, 'A0')}), the board reads ${await boardCol(page, 'A0')}`);

    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await until(async () => await recordedCount(page) >= 120);
    await page.getByRole('button', { name: /Stop recording/ }).click();
    ok(await until(async () => await fState(page, title) === 'measured'), 'recorded: the wiper is placed');
    ok(/^The wiper sits at (29|30|31) %, ±1 %, when the recording ends\.$/.test(await fLine(page, title)), `at 30 % (${await fLine(page, title)})`);
    const set = finding(page, title).getByRole('button', { name: /^Set the simulation’s wiper to (29|30|31) %$/ });
    ok(await set.count() === 1 && await set.isEnabled(), 'and the running simulation can be set to it');
    await set.click();
    ok(await until(async () => await status(page, 'A0') === 'match'), `the simulation now agrees with the board (${await boardCol(page, 'A0')} against ${await solverCol(page, 'A0')})`);
    ok(h.saves.length === 0, 'the saved design is untouched: the position is a live control');

    await page.getByRole('button', { name: /Stop/ }).first().click();
    ok(await until(async () => await set.isDisabled()), 'with the simulation stopped there is no control to set, and the button says so');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

async function library() {
  console.log('\n▸ Part 5 — the part library, and Settings');
  const { encodeFrame, encodeHello } = await import('../studio/app/src/canvas/probe.ts');
  const { solveDc } = await import('../studio/app/src/canvas/solver.ts');
  const lib = (page) => page.locator('[data-testid=probe-library]');
  const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('zs-part-library') || 'null'));

  // (a) a library that came from another board: this browser has measured a red LED before
  const seeded = {
    format: 'zaplabs-part-library/1',
    entries: [{
      key: 'led:red:', label: 'LED red', quantity: 'forward-voltage',
      samples: [
        { boardId: 'other-1', board: 'Lamp', ref: 'D1', partId: 'x1', at: '2026-11-20T10:00:00.000Z', value: 1.84, plusMinus: 0.01 },
        { boardId: 'other-2', board: 'Sign', ref: 'D4', partId: 'x2', at: '2026-11-21T10:00:00.000Z', value: 1.88, plusMinus: 0.01 },
      ],
    }],
  };
  let h = await open({ design: board(), init: `localStorage.setItem('zs-part-library', ${JSON.stringify(JSON.stringify(seeded))});` });
  let { page } = h;
  try {
    await openProbeTab(page);
    ok(await lib(page).count() === 1 && /Part library · 1 part, 1 on this board/.test(await lib(page).locator('summary').innerText()), 'a board with a red LED opens with the library\u2019s red LED on offer');
    const entry = lib(page).locator('li[data-entry="led:red:"]');
    ok(/1\.86 V at its reference current, ±0\.02 V · 2 measurements on 2 boards/.test(await entry.innerText()), `the entry gives the mean, the spread and where it came from (${(await entry.locator('.probe-finding-line').innerText())})`);
    await entry.getByRole('button', { name: 'Use 1.86 V for D1' }).click();
    ok(await until(async () => h.saves.length === 1), 'using it saves the design once');
    const led = h.saves[0].components.find((c) => c.id === 'd1');
    ok(led.simModel === 'measured 1.86V' && led.value === 'red', `D1 keeps its value and carries the library value ("${led.simModel}")`);
    ok(await until(async () => /in use by D1/.test(await entry.innerText())) && await entry.getByRole('button', { name: /^Use / }).count() === 0, 'the entry says D1 uses it, and offers nothing more');
    ok(/measured model in use/.test(await finding(page, 'D1 forward voltage').innerText()), 'Measure parts shows D1 on a measured model');

    const want = solveDc(board({ led: '1.86V' }), new Map(), {});
    const leda = want.ok ? want.nodes.find((n) => n.net === 'LEDA').volts : NaN;
    await page.getByRole('button', { name: /Run/ }).first().click();
    ok(await until(async () => Math.abs(parseFloat(await solverCol(page, 'A0')) - leda) < 0.011), `Run: the simulation solves LEDA as a 1.86 V LED would (${await solverCol(page, 'A0')}, expected ${leda.toFixed(2)} V)`);
    await page.getByRole('button', { name: /Stop/ }).first().click();

    // Settings
    await page.getByRole('button', { name: 'Project menu' }).click();
    await page.getByRole('menuitem', { name: /Settings/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Settings' });
    ok(await dlg.count() === 1, 'Project → Settings… opens (it was a disabled "ships later" item)');
    ok(await dlg.getByRole('radio', { name: 'Match the system' }).isChecked(), 'the theme starts on Match the system');
    await dlg.getByRole('radio', { name: 'Night' }).check();
    ok(await page.evaluate(() => document.documentElement.dataset.theme === 'night' && localStorage.getItem('zs-theme') === 'night'), 'Night applies at once and is stored where the site reads it');
    await dlg.getByRole('radio', { name: 'Match the system' }).check();
    ok(await page.evaluate(() => document.documentElement.dataset.theme === 'day' && localStorage.getItem('zs-theme') === null), 'Match the system clears the stored choice and follows the system (day here)');
    const gridOn = () => page.evaluate(() => document.querySelector('.canvas-area').classList.contains('grid-on'));
    ok(await gridOn(), 'the dot grid is on');
    await dlg.getByRole('checkbox', { name: 'Show the dot grid' }).uncheck();
    ok(!await gridOn() && await page.getByRole('button', { name: 'Grid', exact: true }).getAttribute('aria-pressed') === 'false', 'unchecking it hides the grid, and the status bar chip follows');
    await dlg.getByRole('checkbox', { name: 'Show the dot grid' }).check();
    ok(/^1 measured part kept in this browser\.$/.test(await dlg.locator('[data-testid=settings-library]').innerText()), 'Settings counts the part library');
    await dlg.getByRole('button', { name: 'Clear…' }).click();
    await dlg.getByRole('button', { name: 'Delete all 1' }).click();
    ok(/^No measured parts yet/.test(await dlg.locator('[data-testid=settings-library]').innerText()) && (await stored(page)).entries.length === 0, 'Clear, confirmed, empties it');
    await page.keyboard.press('Escape');
    ok(await dlg.count() === 0 && await lib(page).count() === 0, 'the dialog closes and the library section is gone from the Probe tab');
    ok(/measured model in use/.test(await finding(page, 'D1 forward voltage').innerText()), 'D1 keeps the value it took from the library');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }

  // (b) saving a recording's measurements
  const built = board({ led: '3.0V', r2: '10.3k', rail: '4.8V' });
  const r = solveDc(built, new Map(), {});
  if (!r.ok) throw new Error(r.reason);
  const at = Object.fromEntries(r.nodes.map((n) => [n.net, n.volts]));
  const lines = [encodeHello({ proto: 1, firmware: 'zap-probe/1.0', vrefMv: VREF, hz: 100, adcBits: 10 })];
  for (let seq = 0; seq < 1500; seq++) lines.push(encodeFrame({ seq, ms: seq * 10, analog: [toCounts(at.LEDA), toCounts(at.MID), 0, toCounts(at.VCC), 0, 0], dmask: 0 }));
  h = await open({ design: board(), init: fakeSerial });
  page = h.page;
  try {
    await openProbeTab(page);
    ok(await lib(page).count() === 0, 'a browser with no library shows no library section');
    await page.getByRole('button', { name: 'Connect USB probe' }).click();
    await until(async () => /Waiting for the probe/.test(await state(page)));
    await page.evaluate(({ text }) => window.__play(text), { text: lines });
    await until(async () => /Live/.test(await state(page)));
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await until(async () => await recordedCount(page) >= 150);
    await page.getByRole('button', { name: /Stop recording/ }).click();
    await until(async () => await fState(page, 'D1 forward voltage') === 'measured');
    await page.getByRole('button', { name: 'Save to part library' }).click();
    ok(/^Saved 1 measurement to the part library\.$/.test(await page.locator('[data-testid=probe-saved]').innerText()), 'Save to part library keeps the LED (the resistor ratio is not one part\u2019s property)');
    const kept = await stored(page);
    const sample = kept && kept.entries[0] && kept.entries[0].samples[0];
    ok(kept && kept.format === 'zaplabs-part-library/1' && kept.entries.length === 1 && kept.entries[0].label === 'LED red' && Math.abs(sample.value - 3.0) < 0.03 && sample.board === 'Offline harness board' && sample.ref === 'D1', `it is stored in this browser under what the part is (${kept && kept.entries[0].label}: ${sample && sample.value.toFixed(3)} V from ${sample && sample.ref})`);
    ok(await until(async () => await lib(page).count() === 1) && /LED red/.test(await lib(page).innerText()), 'and the library section appears with it');
    await page.getByRole('button', { name: 'Save to part library' }).click();
    ok((await stored(page)).entries[0].samples.length === 1, 'saving the same recording again does not count the part twice');

    const [dl] = await Promise.all([page.waitForEvent('download'), lib(page).getByRole('button', { name: 'Download library' }).click()]);
    const file = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    ok(dl.suggestedFilename() === 'zaplabs-part-library.json' && file.entries.length === 1, 'the library downloads as a file');
    await lib(page).getByRole('button', { name: /Remove LED red/ }).click();
    ok(await until(async () => await lib(page).count() === 0), 'Remove takes the part out');
    // an empty library is refilled from a file through Settings
    await page.getByRole('button', { name: 'Project menu' }).click();
    await page.getByRole('menuitem', { name: /Settings/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Settings' });
    await dlg.locator('[data-testid=settings-library-file]').setInputFiles({ name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":"world"}') });
    ok(await until(async () => /^That file is not a ZapLabs part library\.$/.test(await dlg.locator('[data-testid=settings-imported]').innerText().catch(() => ''))), 'importing a file that is not a library is refused, and says so');
    await dlg.locator('[data-testid=settings-library-file]').setInputFiles({ name: 'zaplabs-part-library.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    ok(await until(async () => /^Imported 1 part\.$/.test(await dlg.locator('[data-testid=settings-imported]').innerText().catch(() => ''))) && /^1 measured part kept/.test(await dlg.locator('[data-testid=settings-library]').innerText()), 'importing the downloaded file brings the part back');
    await page.keyboard.press('Escape');
    ok(await lib(page).count() === 1 && /Use 3\.0\d V for D1/.test(await lib(page).innerText()), 'and the Probe tab offers it to D1 again');
    ok(h.saves.length === 0, 'none of it touched the saved design');
    ok(h.errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...h.errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
}

// Run every part, or only the ones named: node scripts/studio-p13-characterise-verify.js 2 3
(async () => {
  const all = [simulated, usb, capacitor, pot, library];
  const pick = process.argv.slice(2).map(Number);
  for (const [i, part] of all.entries()) if (!pick.length || pick.includes(i + 1)) await part();
  process.exit(done('P13 recordings to component models') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
