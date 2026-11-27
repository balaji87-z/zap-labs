// P4d scripted-agent stub tests: determinism is the contract — the same
// prompt + design must always produce the same proposal, and the client's
// merge engine relies on the shapes documented in studio/app/src/agent.ts.
const test = require('node:test');
const assert = require('node:assert/strict');

const { propose, validateProposal } = require('./hardware-ai');

const design = {
  components: [
    { id: 'comp-1', type: 'esp32', name: 'U1', x: 0, y: 0 },
    { id: 'comp-2', type: 'dht22', name: 'U2', x: 200, y: 0 },
    { id: 'comp-3', type: 'led', name: 'LED1', x: 400, y: 0 },
  ],
  nets: [
    { id: 'net-1', name: 'VCC', connections: [{ componentId: 'comp-1', pinId: 'VCC' }, { componentId: 'comp-2', pinId: 'VCC' }] },
    { id: 'net-2', name: 'GND', connections: [{ componentId: 'comp-1', pinId: 'GND' }, { componentId: 'comp-3', pinId: 'Cathode' }] },
    { id: 'net-3', name: 'DATA', connections: [{ componentId: 'comp-1', pinId: 'GPIO4' }, { componentId: 'comp-2', pinId: 'DATA' }] },
  ],
};

test('every intent returns a schema-valid proposal', async () => {
  for (const prompt of [
    'Add an LED', 'Add a DHT22 sensor', 'Wire DHT22 to ESP32',
    'Review the design', 'Explain this circuit', 'Check decoupling',
    'Add a buzzer', 'What is this?', '',
  ]) {
    const out = await propose(prompt, { design });
    const v = validateProposal(out);
    assert.equal(v.valid, true, `${prompt}: ${v.errors.join(', ')}`);
  }
});

test('LED intent: places LED + series resistor on a free GPIO', async () => {
  const out = await propose('Add an LED', { design });
  assert.match(out.summary, /LED/);
  assert.deepEqual(out.components.map((c) => c.name).sort(), ['LED2', 'R1']); // refdes skips LED1
  // GPIO4 is taken by DATA → first free GPIO is GPIO2.
  assert.ok(out.connections.some((c) => c.from && c.from.pinId === 'GPIO2'), JSON.stringify(out.connections));
  assert.ok(out.plan.some((s) => s.kind === 'verify'));
  assert.ok(out.citations.length >= 1);
});

test('sensor intent: DHT22 + 10k pull-up, DATA wired to a free pin', async () => {
  const out = await propose('Add a temperature sensor', { design });
  const types = out.components.map((c) => c.type).sort();
  assert.deepEqual(types, ['dht22', 'resistor']);
  const pull = out.components.find((c) => c.type === 'resistor');
  assert.equal(pull.value, '10kΩ');
  assert.ok(out.connections.some((c) => c.from && c.from.pinId === 'GPIO2'));
  assert.ok(out.notes.some((n) => /DATA on GPIO2/.test(n)));
});

test('wire intent: connects two named parts via the catalog pinout', async () => {
  const out = await propose('Wire DHT22 to ESP32', { design });
  assert.equal(out.connections.length, 1);
  assert.equal(out.connections[0].from.componentId, 'comp-2'); // dht22
  assert.equal(out.connections[0].to.componentId, 'comp-1');   // esp32
  assert.ok(out.notes.some((n) => /U2 ↔ U1/.test(n)));
});

test('review intent mirrors the server checks (power, pins, LED-resistor)', async () => {
  // LED1 driven straight from a GPIO: the signal net is the finding. Its
  // cathode sharing GND with the controller's GND pin is not.
  const d2 = JSON.parse(JSON.stringify(design));
  d2.nets.push({ id: 'net-4', name: 'LED_DRIVE', connections: [{ componentId: 'comp-1', pinId: 'GPIO5' }, { componentId: 'comp-3', pinId: 'Anode' }] });
  const out = await propose('Review the design for risks', { design: d2 });
  const led = out.warnings.filter((w) => /LED/i.test(w));
  assert.equal(led.length, 1, JSON.stringify(out.warnings));
  assert.match(led[0], /LED_DRIVE/);
  assert.ok(out.plan.length >= 3);
});

test('explain intent is analysis-only (no edits) and cites the board state', async () => {
  const out = await propose('Explain this circuit', { design });
  assert.equal(out.components.length, 0);
  assert.equal(out.connections.length, 0);
  assert.ok(out.notes.some((n) => /3 parts and 3 nets/.test(n)));
});

test('decoupling intent adds a 100nF cap across the power rail', async () => {
  const out = await propose('Check decoupling', { design });
  const cap = out.components.find((c) => c.type === 'capacitor');
  assert.ok(cap, 'capacitor missing');
  assert.equal(cap.value, '100nF');
  assert.ok(out.connections.some((c) => c.to && c.to.net === 'VCC'));
});

test('generic add: buzzer/refdes prefixes come from the kind', async () => {
  const out = await propose('Add a buzzer', { design });
  assert.equal(out.components[0].name, 'BZ1');
  const out2 = await propose('Add a 10k pull-up resistor', { design });
  assert.equal(out2.components[0].value, '10kΩ');
});

test('unknown part asks an unresolved question, emits nothing', async () => {
  const out = await propose('Add a widget', { design });
  assert.equal(out.components.length, 0);
  assert.ok(out.unresolved_questions[0].length > 10);
});

test('empty board: LED still proposes but notes no controller', async () => {
  const out = await propose('Add an LED', { design: { components: [], nets: [] } });
  assert.equal(out.components.length, 2);
  assert.ok(out.assumptions.some((a) => /No controller/.test(a)));
});

test('determinism: same prompt + design → byte-identical proposal', async () => {
  const a = await propose('Add an LED', { design });
  const b = await propose('Add an LED', { design });
  assert.deepEqual(a, b);
});

test('refdes allocation increments past existing parts of the kind', async () => {
  const d2 = JSON.parse(JSON.stringify(design));
  d2.components.push({ id: 'comp-9', type: 'resistor', name: 'R7', x: 0, y: 200 });
  const out = await propose('Add an LED', { design: d2 });
  assert.ok(out.components.some((c) => c.name === 'R8'), JSON.stringify(out.components));
});

test('add-LED-with-resistor phrasing stays the full LED intent (not the Fix branch)', async () => {
  const out = await propose('Add an LED with a series resistor', { design });
  assert.equal(out.components.length, 2);
  assert.ok(out.components.some((c) => c.type === 'led'));
  assert.ok(out.connections.length >= 2);
  const fix = await propose('Fix: LED on net "DATA" has no series resistor — add one to limit current.', { design });
  assert.equal(fix.components.length, 1);
  assert.equal(fix.components[0].type, 'resistor');
  assert.equal(fix.connections[0].to.net, 'DATA');
});

// ── the loop's remedies: a `Fix: …` prompt must land on an intent that really
// resolves the finding it quotes (the Agent dock re-verifies after each one) ──

const bare = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 0, y: 0 },
    { id: 'c2', type: 'led', name: 'LED1', x: 300, y: 0 },
    { id: 'c3', type: 'resistor', name: 'R9', x: 300, y: 200, value: '10kΩ' },
  ],
  nets: [
    { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c2', pinId: 'Anode' }] },
  ],
};

test('fix-shaped prompts are remedies — never the wire intent, whatever the finding says', async () => {
  // The ground check's own text says "connect all modules to a common ground".
  const out = await propose('Fix: No ground (GND) net found — connect all modules to a common ground.', { design: bare });
  assert.match(out.summary, /GND/);
  assert.equal(out.unresolved_questions.length, 0, JSON.stringify(out.unresolved_questions));
  assert.ok(out.connections.every((c) => c.to.net === 'GND'));
  // …while a real wiring request still wires.
  const wire = await propose('Connect U2 to U1', { design });
  assert.equal(wire.connections.length, 1);
});

test('ground fix joins only free supply pins — never a resistor leg or a pin in use', async () => {
  const out = await propose('Fix: No ground (GND) net found — connect all modules to a common ground.', { design: bare });
  const pins = out.connections.map((c) => `${c.from.componentId}:${c.from.pinId}`).sort();
  assert.deepEqual(pins, ['c1:GND', 'c2:Cathode'], 'controller GND + the LED\'s open cathode; R9 is left alone');
  // A cathode that is already wired stays where it is.
  const wired = JSON.parse(JSON.stringify(bare));
  wired.nets.push({ id: 'n2', name: 'SINK', connections: [{ componentId: 'c2', pinId: 'Cathode' }, { componentId: 'c3', pinId: 'Pin1' }] });
  const out2 = await propose('Fix: No ground (GND) net found — connect all modules to a common ground.', { design: wired });
  assert.deepEqual(out2.connections.map((c) => `${c.from.componentId}:${c.from.pinId}`), ['c1:GND']);
});

test('power fix never ties an LED or a passive to the rail', async () => {
  const out = await propose('Fix: No power rail (VCC / 3V3 / 5V) net found.', { design: bare });
  assert.deepEqual(out.connections.map((c) => `${c.from.componentId}:${c.from.pinId}`), ['c1:VCC']);
  assert.ok(out.connections.every((c) => c.to.net === 'VCC'));
});

test('series-resistor fix inserts the resistor IN SERIES: lift the LED, land the resistor', async () => {
  const out = await propose('Fix: LED on net "DATA" has no series resistor — add one to limit current.', { design: bare });
  const r = out.components[0];
  assert.equal(r.type, 'resistor');
  assert.equal(r.name, 'R10', 'refdes continues past R9');
  assert.deepEqual(out.disconnections, [{ componentId: 'c2', pinId: 'Anode', net: 'DATA' }]);
  assert.deepEqual(out.connections, [
    { from: { name: 'R10', pinId: 'Pin1' }, to: { net: 'DATA' } },
    { from: { name: 'R10', pinId: 'Pin2' }, to: { componentId: 'c2', pinId: 'Anode' } },
  ]);
  assert.equal(validateProposal(out).valid, true);
});

test('overcurrent hand-off: the named LED, the solver\'s resistor value', async () => {
  const out = await propose('Fix: LED LED1 is overcurrent at 38 mA (limit 20 mA) — insert a series resistor of at least 68 Ω.', { design: bare });
  assert.equal(out.components[0].value, '68Ω');
  assert.equal(out.disconnections[0].componentId, 'c2');
  assert.equal(out.disconnections[0].net, 'DATA');
  // The fault banner's older wording (refdes, not name) still finds the only LED.
  const banner = await propose("LED D1 is overcurrent at 38 mA (limit 20 mA). Insert a series resistor of at least 150 Ω between the supply and the LED anode, keeping the LED's anode/cathode orientation unchanged.", { design: bare });
  assert.equal(banner.components[0].value, '150Ω');
  assert.equal(banner.disconnections.length, 1);
  assert.equal(banner.connections.length, 2);
});

test('add-LED wires the cathode to ground when a ground net exists', async () => {
  const out = await propose('Add an LED', { design });   // `design` has a GND net
  assert.ok(out.connections.some((c) => c.from.name === 'LED2' && c.from.pinId === 'Cathode' && c.to.net === 'GND'), JSON.stringify(out.connections));
  const noGnd = await propose('Add an LED', { design: bare });
  assert.ok(!noGnd.connections.some((c) => c.from.pinId === 'Cathode'));
  assert.ok(noGnd.assumptions.some((a) => /No ground net/.test(a)));
});

test('review: a controller\'s GND pin sharing the ground rail with an LED is not a missing resistor', async () => {
  const d = JSON.parse(JSON.stringify(bare));
  d.nets = [
    { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c3', pinId: 'Pin1' }] },
    { id: 'n2', name: 'R9-to-LED1', connections: [{ componentId: 'c3', pinId: 'Pin2' }, { componentId: 'c2', pinId: 'Anode' }] },
    { id: 'n3', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c2', pinId: 'Cathode' }] },
  ];
  const out = await propose('Review the design', { design: d });
  assert.ok(!out.warnings.some((w) => /series resistor/.test(w)), JSON.stringify(out.warnings));
});

test('validateProposal: disconnections are optional but must be an array', () => {
  const ok = { project_requirements: {}, components: [], connections: [], power_domains: [], firmware_targets: [], simulation_scenarios: [], pcb_constraints: [], assumptions: [], warnings: [], unresolved_questions: [] };
  assert.equal(validateProposal(ok).valid, true);
  assert.equal(validateProposal({ ...ok, disconnections: [] }).valid, true);
  assert.equal(validateProposal({ ...ok, disconnections: 'x' }).valid, false);
});
