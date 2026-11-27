// P15 §7 schematic realism + the agent loop — acceptance in a real browser,
// offline (scripts/studio-offline-harness.js: the built app, a stand-in API
// running the real scripted agent and the real check rules; no server, no
// database, no credentials).
//
//   npm run studio:build && node scripts/studio-p15-realism-agentloop-verify.js
//
// Part 1 — the schematic reads like a schematic: zigzag resistor, pin names,
//   polarity ticks, the pin-1 square, rails in their colours, and while a
//   program runs the driven MCU pin shows its level.
// Part 2 — the Code view offers every block the codegen has and mounts the
//   Serial monitor; the breadboard sits fully on its substrate, fitted.
// Part 3 — the agent loop: every proposal is verified (checks + DC solve,
//   before vs after) before Apply, and what is still open is offered as the
//   next fix until the board is clean.
const { open, tally } = require('./studio-offline-harness');

const { ok, done } = tally();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Uno → R1 → LED on D13, a bypass cap across the rails, real GND/5V parts.
const realismBoard = {
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 160 },
    { id: 'g1', type: 'generic', name: 'GND', x: 120, y: 340 },
    { id: 'v1', type: 'generic', name: '5V', x: 120, y: 40 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 340, y: 160 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 520, y: 160 },
    { id: 'c1', type: 'capacitor', name: 'C1', value: '100nF', x: 340, y: 40 },
  ],
  nets: [
    { id: 'd13', name: 'D13', connections: [{ componentId: 'u1', pinId: 'D13' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }, { componentId: 'c1', pinId: 'Negative' }] },
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'c1', pinId: 'Positive' }] },
  ],
  wires: [], texts: [],
  // The stored program (Blockly's serialization save): D13 as an output.
  meta: { blocks: { languageVersion: 0, blocks: [{ type: 'uno_program', inputs: { SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D13', MODE: 'OUTPUT' } } }, LOOP: { block: { type: 'uno_digital_write', fields: { PIN: 'D13', VALUE: 'HIGH' } } } } }] } },
};

// An ESP32 driving an LED straight from a GPIO: no resistor, no ground.
const bareLedBoard = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 120, y: 160 },
    { id: 'c2', type: 'led', name: 'LED1', value: 'red', x: 420, y: 160 },
  ],
  nets: [
    { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c2', pinId: 'Anode' }] },
  ],
  wires: [], texts: [],
};

const rgb = (hex) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

async function realism() {
  console.log('\n▸ Part 1 — schematic realism (§7)');
  const h = await open({ design: realismBoard });
  const { page } = h;
  try {
    const syms = await page.$$eval('.c-part', (parts) => parts.map((p) => ({
      label: p.getAttribute('aria-label') || '',
      d: [...p.querySelectorAll('.c-sym')].map((x) => x.getAttribute('d')),
      names: [...p.querySelectorAll('.c-pin-name')].map((x) => x.textContent),
      pol: p.querySelectorAll('.c-pin-pol').length,
      pin1: p.querySelectorAll('.c-pin1').length,
    })));
    const part = (re) => syms.find((s) => re.test(s.label)) || { d: [], names: [], pol: 0, pin1: 0 };
    const res = part(/, R1,/);
    ok(res.d.length === 1 && /^M-38,0 H-30 L-25,-7 .* H38$/.test(res.d[0]), 'the resistor is one zigzag stroke between its pins');
    ok(res.names.length === 0, 'a resistor\'s legs carry no pin names');
    const led = part(/, LED,/);
    ok(led.names.join(',') === 'A,K', `the LED names anode and cathode (${led.names.join(',')})`);
    const cap = part(/, C1,/);
    ok(cap.names.join(',') === '+,−' && cap.pol === 2, `the capacitor marks polarity: labels ${cap.names.join(' ')} and ${cap.pol} ticks`);
    ok(led.pol === 0 && res.pol === 0, 'no polarity ticks on parts that have none');
    const gnd = part(/, GND,/);
    const sup = part(/, 5V,/);
    ok(gnd.d.some((d) => /H12 M-7,4 H7/.test(d)), 'a part named GND draws the ground symbol (name fallback)');
    ok(sup.d.some((d) => /L0,-18 L7,-11/.test(d)), 'a part named 5V draws the supply arrow (name fallback)');
    ok(syms.every((s) => s.pin1 === 1), `every wired part marks exactly one pin 1 (${syms.map((s) => s.pin1).join('')})`);

    const nets = await page.$$eval('.c-net-group', (gs) => Object.fromEntries(gs.map((g) => {
      const p = g.querySelector('.c-net');
      const j = g.querySelector('.c-junction');
      return [(g.getAttribute('aria-label') || '').replace(/^Net /, ''), { stroke: getComputedStyle(p).stroke, junction: j ? getComputedStyle(j).fill : null }];
    })));
    ok(nets.GND && nets.GND.stroke === rgb('#1B1B1B'), `the GND net is drawn dark (${nets.GND && nets.GND.stroke})`);
    ok(nets.GND && nets.GND.junction === rgb('#1B1B1B'), 'its junction dot takes the same colour');
    ok(nets.VCC && nets.VCC.stroke === rgb('#B3372F'), `the VCC net is drawn supply red (${nets.VCC && nets.VCC.stroke})`);
    ok(nets.D13 && nets.D13.stroke === rgb('#D94F3D') && nets.A.stroke === nets.D13.stroke, 'signal nets keep the default copper');

    // Night theme: the rails must stay visible on the dark canvas.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'night'; });
    const night = await page.$eval('.c-net-group[aria-label="Net GND"] .c-net', (p) => getComputedStyle(p).stroke);
    const canvas = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim());
    ok(night === rgb('#D8CFC6') && canvas === '#1C1815', `night theme: GND is light on the dark canvas (${night})`);
    await page.evaluate(() => { delete document.documentElement.dataset.theme; });

    // Run: the stored program compiles (stand-in returns a hand-assembled
    // "D13 HIGH" image), the MCU worker runs it, the pin shows its level.
    ok(await page.locator('.c-pin-hi, .c-pin-lo').count() === 0, 'no pin levels before Run');
    await page.getByRole('button', { name: /Run/ }).first().click();
    await page.waitForSelector('.c-pin-hi', { timeout: 10000 }).catch(() => {});
    const hi = await page.$$eval('.c-part', (parts) => parts.filter((p) => p.querySelector('.c-pin-hi')).map((p) => p.getAttribute('aria-label')));
    ok(hi.length === 1 && /Arduino Uno/.test(hi[0] || ''), `D13 HIGH: the Uno's driven pin lights in the rail colour (${hi.length} part)`);
    const hiFill = await page.$eval('.c-pin-hi', (p) => getComputedStyle(p).fill).catch(() => '');
    ok(hiFill === rgb('#B3372F'), `the high pin is supply red (${hiFill})`);
    await page.waitForSelector('.c-led-state', { timeout: 5000 }).catch(() => {});
    ok(await page.locator('.c-led-state').count() === 1, 'the LED on D13 lights from the program');
    const banner = () => page.locator('.ws-ro-banner').innerText().catch(() => '');
    ok(/Simulation running — editing is paused\. Stop to edit the board\./.test(await banner()), 'the banner says the simulation is running (not "resize to edit")');
    await page.getByRole('button', { name: /Pause/ }).first().click();
    await sleep(200);
    ok(/Simulation paused — press Resume or Step to continue\./.test(await banner()), 'paused: the banner says how to continue');
    ok(await page.locator('.c-pin-hi').count() === 1, 'the pin level holds while paused');
    await page.getByRole('button', { name: /Stop/ }).first().click();
    await sleep(300);
    ok(await page.locator('.c-pin-hi, .c-pin-lo').count() === 0, 'Stop clears the pin levels');
    ok(await page.locator('.ws-ro-banner').count() === 0, 'Stop returns the canvas to editing');

    console.log('\n▸ Part 2 — Code view blocks + Serial monitor, breadboard substrate');
    await page.getByRole('tab', { name: 'Code' }).click().catch(async () => { await page.getByRole('button', { name: 'Code', exact: true }).click(); });
    await page.waitForSelector('.blocklyFlyout', { timeout: 15000 });
    await sleep(400);
    const flyout = await page.$$eval('.blocklyFlyout .blocklyText', (ts) => ts.map((t) => (t.textContent || '').replace(/\u00a0/g, ' ')).join(' | '));
    for (const [label, re] of [
      ['pin mode', /set pin/], ['digital write', /set pin .* to/], ['PWM write', /\/255 \(PWM\)/], ['delay', /wait/],
      ['serial begin', /start serial at/], ['serial print', /print/], ['analog read print', /print the reading of/],
    ]) ok(re.test(flyout), `the toolbox offers the ${label} block`);
    ok(await page.locator('.serial-monitor').count() === 1, 'the Serial monitor is mounted in the code rail');
    ok(/Press ▶ Run/.test(await page.locator('.serial-monitor-empty').innerText()), 'idle: it says where output will appear');
    const sketch = await page.locator('.code-cpp').innerText();
    ok(/pinMode\(13, OUTPUT\);/.test(sketch) && /digitalWrite\(13, HIGH\);/.test(sketch), 'the stored program generates its sketch');

    await page.getByRole('tab', { name: 'Breadboard' }).click().catch(async () => { await page.getByRole('button', { name: 'Breadboard', exact: true }).click(); });
    await page.waitForSelector('.bb-board', { timeout: 10000 });
    await sleep(400);
    const bb = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
      const board = box(document.querySelector('.bb-board'));
      const stage = box(document.querySelector('.bb-board').closest('svg'));
      const inside = (a, b, pad = 0.5) => a.l >= b.l - pad && a.t >= b.t - pad && a.r <= b.r + pad && a.b <= b.b + pad;
      const holes = [...document.querySelectorAll('.bb-hole')].map(box);
      const nums = [...document.querySelectorAll('.bb-colnum')].map(box);
      const cx = holes.reduce((s, x) => s + (x.l + x.r) / 2, 0) / (holes.length || 1);
      return {
        holes: holes.length,
        holesInside: holes.every((x) => inside(x, board)),
        numsInside: nums.length > 0 && nums.every((x) => inside(x, board)),
        boardInStage: inside(board, stage),
        centred: Math.abs(cx - (board.l + board.r) / 2) < 1,
        fills: (board.r - board.l) / (stage.r - stage.l),
      };
    });
    ok(bb.holes > 100 && bb.holesInside, `every hole sits on the substrate (${bb.holes} holes)`);
    ok(bb.numsInside, 'the column numbers sit on the substrate');
    ok(bb.centred, 'the hole field is centred on the board (equal margins)');
    ok(bb.boardInStage && bb.fills > 0.5, `the board is fitted to the view (${Math.round(bb.fills * 100)}% of its width)`);

    ok(h.errors.length === 0, `no console errors (${h.errors.slice(0, 2).join(' / ') || 'none'})`);
    ok(h.unhandled.length === 0, `no unanswered API calls (${h.unhandled.join(', ') || 'none'})`);
  } finally {
    await h.close();
  }
}

async function agentLoop() {
  console.log('\n▸ Part 3 — the agent loop: propose → verify → apply → fix → verify');
  const h = await open({ design: bareLedBoard });
  const { page } = h;
  const card = page.locator('.agent-verify');
  const lines = async (cls) => page.$$eval(`.agent-verify .agent-verify-${cls}`, (ls) => ls.map((l) => (l.textContent || '').replace(/\s+/g, ' ').trim()));

  // One turn: wait for the plan, answer the check-in, read the verification.
  const runTurn = async () => {
    await page.getByRole('button', { name: 'Apply and finish' }).click({ timeout: 15000 });
    await page.waitForSelector('.agent-diff .agent-verify', { timeout: 15000 });
  };

  try {
    await page.locator('.agentdock-input').fill('Fix: No ground (GND) net found — connect all modules to a common ground.');
    await page.getByRole('button', { name: 'Send' }).click();
    await runTurn();
    ok(await card.count() === 1, 'turn 1: the proposal is verified before it can be applied');
    ok(await page.locator('.agent-diff .btn-primary').isVisible(), 'the verification sits above Apply');
    let resolved = await lines('resolved');
    let introduced = await lines('introduced');
    ok(resolved.some((t) => /No ground \(GND\) net found/.test(t)), 'it resolves the missing-ground check');
    ok(resolved.some((t) => /LED1 can never light/.test(t)), 'it resolves the LED\'s open cathode');
    ok(introduced.length === 1 && /LED1 would burn — nothing limits its current/.test(introduced[0]), 'the solver catches what grounding exposes: the LED would burn');
    ok(/68 Ω/.test(introduced[0]), 'with the resistor it needs (68 Ω at 3.3 V)');
    ok(/U1:GPIO4 driven HIGH \(3\.3 V\)/.test(await page.locator('.agent-verify-note').innerText()), 'the scenario states what it assumed');
    ok(h.saves.length === 0, 'nothing is saved before approval');

    await page.locator('.agent-diff .btn-primary').click();
    await page.waitForSelector('.agent-next', { timeout: 5000 });
    ok(h.saves.length === 1, 'Apply saves the change');
    const nextLabels = await page.$$eval('.agent-next .btn', (bs) => bs.map((b) => b.textContent || ''));
    ok(/LED1 would burn/.test(nextLabels[0] || ''), `the error is offered first as the next fix (${nextLabels.length} offered)`);
    ok(nextLabels.filter((t) => /series resistor|would burn/.test(t)).length === 1, 'one fix per remedy — not a second resistor for the same LED');

    await page.locator('.agent-next .btn').first().click();
    await runTurn();
    const diff = await page.$$eval('.agent-diff > ul li', (ls) => ls.map((l) => (l.textContent || '').replace(/\s+/g, ' ').trim()));
    ok(diff.some((t) => /^− LED1:Anode off DATA/.test(t)), `turn 2: the diff shows the anode lifted off DATA (${diff.length} lines)`);
    ok(diff.some((t) => /^\+ place R1 — 68Ω/.test(t)), 'and R1 (68 Ω) placed');
    resolved = await lines('resolved');
    ok(resolved.some((t) => /LED1 would burn/.test(t)) && resolved.some((t) => /has no series resistor/.test(t)), 'both the solver error and the check warning are resolved by the one resistor');
    ok((await lines('introduced')).length === 0, 'nothing new is introduced');
    const sim = await page.$$eval('.agent-verify-sim li', (ls) => ls.map((l) => l.textContent || ''));
    ok(sim.length === 1 && /^LED1 lights at (1\d|20) mA$/.test(sim[0]), `the solver confirms the fix: ${sim[0]}`);

    await page.locator('.agent-diff .btn-primary').click();
    await page.waitForSelector('.agent-next', { timeout: 5000 });
    ok(await page.locator('.agent-diff').count() === 0 && /LED1 lights at/.test(await page.locator('.agent-verify-sim').innerText()), 'after Apply the verification stays as the record of the change');
    await page.locator('.agent-next .btn').first().click();
    await runTurn();
    ok((await lines('remaining')).length === 0 && (await lines('introduced')).length === 0, 'turn 3: the last open finding closes');
    ok(await card.getAttribute('data-clean') === 'true', 'the verification reports a clean board');
    await page.locator('.agent-diff .btn-primary').click();
    await page.getByText('Checks and simulation are clean ✓').waitFor({ timeout: 5000 });
    ok(await page.locator('.agent-next').count() === 0, 'the loop ends: nothing left to fix');

    // What was actually saved.
    await sleep(300);
    const final = h.project.design;
    const on = (comp, pin) => final.nets.filter((n) => n.connections.some((c) => c.componentId === comp && c.pinId === pin)).map((n) => n.name);
    const rs = final.components.filter((c) => c.type === 'resistor');
    ok(h.saves.length === 3, `three approved changes, three saves (${h.saves.length})`);
    ok(rs.length === 1 && rs[0].value === '68Ω', 'the saved board has exactly one resistor, 68 Ω');
    ok(rs.length === 1 && on('c1', 'GPIO4').join() === on(rs[0].id, 'Pin1').join() && on(rs[0].id, 'Pin2').join() === on('c2', 'Anode').join(), 'in series: GPIO4 → R1 → LED1 anode');
    ok(on('c2', 'Cathode').join() === 'GND' && on('c2', 'Anode').length === 1, 'the cathode is on GND; no pin sits on two nets');
    await page.waitForFunction(() => /Checks\s*0|Checks$/.test((document.querySelector('.ws-checks-btn, [aria-label^="Checks"]') || {}).textContent || 'Checks 0'), null, { timeout: 3000 }).catch(() => {});
    ok(h.errors.length === 0, `no console errors (${h.errors.slice(0, 2).join(' / ') || 'none'})`);
    ok(h.unhandled.length === 0, `no unanswered API calls (${h.unhandled.join(', ') || 'none'})`);
  } finally {
    await h.close();
  }
}

(async () => {
  await realism();
  await agentLoop();
  process.exit(done('P15 §7 realism + agent loop') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
