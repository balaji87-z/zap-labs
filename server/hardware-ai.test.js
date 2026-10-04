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
  const out = await propose('Review the design for risks', { design });
  assert.ok(out.warnings.some((w) => /LED/i.test(w)), JSON.stringify(out.warnings));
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
