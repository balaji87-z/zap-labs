// P10a acceptance — LED/diode junction DC model + switch model (§4.2). The
// Run section solves LEDs through the Shockley junction with Newton–Raphson:
// a red LED behind 330 Ω reads a real device row (Forward ≈ 2.0 V, I ≈ 9 mA)
// with no fabricated warnings; a bare LED across the rail is flagged past its
// 30 mA absolute max with the honest number; a reversed LED is flagged, not
// silently "solved"; a button valued "closed" conducts like a jumper while one
// open at rest names itself in the failure instead of being guessed shut.
// Harness boards are prefix-scoped and always deleted.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p10a-verify.js
const { open, tally } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const PREFIX = 'P10a';

/** "9.2121 mA" / "1.0111 A" / "1.2 µV" → base SI value. */
const siNum = (s) => {
  const m = s.trim().match(/^([-\d.]+)\s*(G|M|k|m|µ|u|n|p)?(V|A)$/);
  if (!m) return NaN;
  const mult = { G: 1e9, M: 1e6, k: 1e3, m: 1e-3, 'µ': 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 }[m[2] || ''] || 1;
  return parseFloat(m[1]) * mult;
};

// Shared rails: 5V supply + GND reference.
const supplier = { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 };
const earthed = { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 };
const rails = {
  vcc: { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }] },
  gnd: { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }] },
};
const net = (id, name, conns) => ({ id, name, connections: conns });

/* 5V ── R1(330) ── MID ── LED(anode MID, cathode GND): I ≈ (5−2)/330 ≈ 9.1 mA */
const ledResistor = {
  components: [supplier, earthed,
    { id: 'r1', type: 'resistor', name: 'R1', value: '330', x: 160, y: 60 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'r1', pinId: 'Pin1' }] },
    net('mid', 'MID', [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }]),
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

/* LED straight across the rail — the honest >30 mA burn warning. */
const ledBare = {
  components: [supplier, earthed, { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'led1', pinId: 'Anode' }] },
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

/* LED reversed: anode to GND, cathode to the 5 V rail — flagged, not solved. */
const ledReversed = {
  ...ledBare,
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'led1', pinId: 'Cathode' }] },
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Anode' }] },
  ],
};

/* 5V ── R1(1k) ── MID ── Start Button ── GND — closed conducts, open floats. */
const switched = (value) => ({
  components: [supplier, earthed,
    { id: 'r1', type: 'resistor', name: 'R1', value: '1k', x: 160, y: 60 },
    { id: 'sw1', type: 'button', name: 'Start Button', value, x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'r1', pinId: 'Pin1' }] },
    net('mid', 'MID', [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }]),
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'sw1', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
});

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the boards (server routes)');
  const h = await open({ design: { components: [], nets: [], wires: [], texts: [] } });
  const { page } = h;
  const errors = h.errors;
  const BASE = h.origin;

  // Boards go into the stand-in directly; the page then opens them by id.
  const mk = async (name, design) => (await h.api('POST', '/api/studio/projects', { name, mode: 'manual', design })).body.project.id;
  const ledResId = await mk(`${PREFIX} led-res`, ledResistor);
  const ledBareId = await mk(`${PREFIX} led-bare`, ledBare);
  const ledRevId = await mk(`${PREFIX} led-rev`, ledReversed);
  const swClosedId = await mk(`${PREFIX} sw-closed`, switched('closed'));
  const swOpenId = await mk(`${PREFIX} sw-open`, switched(''));


  const openSim = async (boardId) => {
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-proj-menu', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    await page.click('.ws-proj-menu');
    await page.locator('.ovm-item:has-text("Simulation")').click();
    await page.waitForSelector('.dialog[aria-label="Simulation"] .sim-run-dc', { timeout: 15000 });
  };
  const runDc = async () => {
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table, .sim-run-err', { timeout: 8000 });
  };
  const devCell = (n) => page.locator('.sim-results table:has(th:text-is("Device")) tr:has-text("D1") td.sim-num').nth(n).innerText();

  try {
    /* ── clean LED + 330 Ω: a real device row, KVL-consistent, no warnings ── */
    await openSim(ledResId);
    await runDc();
    const fwd = siNum(await devCell(0));
    const cur = siNum(await devCell(1));
    ok(!Number.isNaN(fwd) && Math.abs(fwd - 2.0) < 0.15, `D1 Forward ≈ 2.0 V red-die table (read ${fwd.toFixed(4)} V)`);
    ok(!Number.isNaN(cur) && Math.abs(cur - (5 - fwd) / 330) / ((5 - fwd) / 330) < 0.02,
      `D1 Current satisfies KVL with R1: I ≈ (5−Vf)/330 (read ${(cur * 1e3).toFixed(3)} mA)`);
    ok(cur > 0.005 && cur < 0.012, `D1 current is a sane LED drive, not a short (read ${(cur * 1e3).toFixed(3)} mA)`);
    ok((await page.locator('.sim-results .sim-warn').count()) === 0, 'a properly resistored LED fabricates no warnings');

    /* ── bare LED across the rail: flagged past 30 mA with the number ───── */
    await page.keyboard.press('Escape');
    await openSim(ledBareId);
    await runDc();
    const bareWarn = await page.locator('.sim-results .sim-warn').innerText();
    ok(/D1/.test(bareWarn) && /30 mA absolute max/.test(bareWarn) && /series resistor/.test(bareWarn),
      `bare LED warns overcurrent naming D1 (${bareWarn.trim().slice(0, 64)}…)`);
    const bareCur = siNum(await devCell(1));
    ok(!Number.isNaN(bareCur) && bareCur > 0.030, `warning carries the honest number: D1 conducts ${(bareCur * 1e3).toFixed(1)} mA > 30 mA`);

    /* ── reversed LED: flagged, never reported as conducting forward ────── */
    await page.keyboard.press('Escape');
    await openSim(ledRevId);
    await runDc();
    const revWarn = await page.locator('.sim-results .sim-warn').innerText();
    ok(/D1 is reverse-biased/.test(revWarn) && /5 V reverse/.test(revWarn),
      `reversed LED is flagged, not silently solved (${revWarn.trim().slice(0, 64)}…)`);
    const revFwd = siNum(await devCell(0));
    ok(revFwd <= -(5 - 0.05) + 1e-9, `reverse estimate is honest, unclamped: Forward reads ${revFwd.toFixed(4)} V (≈ −5 V)`);

    /* ── button closed: conducts like a jumper — V(MID) ≈ 0, I ≈ 5 mA ───── */
    await page.keyboard.press('Escape');
    await openSim(swClosedId);
    await runDc();
    const midClosed = siNum((await page.locator('.sim-results tr:has-text("MID") td.sim-num').first().innerText()));
    const v1Closed = siNum((await page.locator('.sim-results tr:has-text("V1") td.sim-num').first().innerText()));
    ok(Math.abs(midClosed) < 0.002, `closed button bridges MID to ground: V(MID) ≈ 0 (read ${(midClosed * 1e3).toFixed(3)} mV)`);
    ok(Math.abs(v1Closed - 5e-3) / 5e-3 < 0.01, `R1 carries the full drop: I(V1) ≈ 5 mA (read ${(v1Closed * 1e3).toFixed(3)} mA)`);

    /* ── button open at rest: the failure names the part, never guesses ── */
    await page.keyboard.press('Escape');
    await openSim(swOpenId);
    await runDc();
    const errText = await page.locator('.sim-run-err').innerText();
    ok(/Start Button/.test(errText) && /open at rest/.test(errText),
      `open-at-rest button names itself in the failure (${errText.trim().slice(0, 72)}…)`);
    ok((await page.locator('.sim-results').count()) === 0, 'no result rows invented for a floating node');

    await page.keyboard.press('Escape');
    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P10a LED / diode / switch models') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
