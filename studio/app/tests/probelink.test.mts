// P13 — the telemetry bridge's live half without a browser: the simulated
// probe's frames and the controller that owns the connection, driven through
// a stand-in transport and a clock the test moves.
// Run: node --test studio/app/tests/probelink.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProbeController, ProbeCancelled, SimulatedTransport, simulateFrame, useProbe, SIM_HELLO,
} from '../src/canvas/probelink.ts';
import type { ProbeTransport } from '../src/canvas/probelink.ts';
import { encodeFrame, encodeHello, ProbeDecoder, countsToVolts } from '../src/canvas/probe.ts';
import type { Design } from '../src/canvas/model.ts';

const design: Design = {
  components: [{ id: 'u', type: 'module', name: 'Arduino Uno', x: 0, y: 0 }],
  nets: [
    { id: 'n-mid', name: 'MID', connections: [{ componentId: 'u', pinId: 'A0' }] },
    { id: 'n-vcc', name: 'VCC', connections: [{ componentId: 'u', pinId: 'D7' }] },
    { id: 'n-aux', name: 'AUX', connections: [] },
  ],
};
const predicted = { MID: 2.5, VCC: 5, AUX: 1 };
const HELLO = { proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 };
const frame = (seq: number, a0: number, dmask: number) =>
  encodeFrame({ seq, ms: seq * 10, analog: [Math.round((a0 / 5) * 1023), 0, 0, 0, 0, 0], dmask });

class FakeTransport implements ProbeTransport {
  readonly source = 'serial' as const;
  closed = 0;
  send: (text: string) => void = () => {};
  drop: (reason: string) => void = () => {};
  private failure: Error | null;
  constructor(failure: Error | null = null) { this.failure = failure; }
  async open(onData: (text: string) => void, onClose: (reason: string) => void) {
    if (this.failure) throw this.failure;
    this.send = onData;
    this.drop = onClose;
  }
  async close() { this.closed++; }
}

const s = () => useProbe.getState();
const row = (ch: string) => s().rows.find((r) => r.channel === ch)!;

test('simulateFrame: ten-bit conversions within a count, logic thresholds with hysteresis', () => {
  for (const rand of [() => 0, () => 0.5, () => 0.999]) {
    const f = simulateFrame(3, 30, { A0: 2.5, A1: 0, A2: 5, A3: 9, A4: -1, D2: 5, D3: 0, D4: 2.5, D5: 2.5 }, 0b1000, null, rand);
    assert.ok(Math.abs(f.analog[0] - 512) <= 1.5, `2.5 V is ${f.analog[0]} counts`);
    assert.ok(f.analog[1] >= 0 && f.analog[1] <= 1, 'noise never takes a reading below zero');
    assert.ok(f.analog[2] <= 1023 && f.analog[2] >= 1022, 'or above full scale');
    assert.ok(f.analog[3] >= 1022, 'a voltage past the rail reads full scale, as the clamped pin would');
    assert.ok(f.analog[4] <= 1);
    assert.equal(f.analog[5], Math.min(1, Math.max(0, f.analog[5])), 'an unconnected lead reads about 0');
    assert.equal(f.dmask & 0b0001, 0b0001, 'D2 at 5 V is high');
    assert.equal(f.dmask & 0b0010, 0, 'D3 at 0 V is low');
    assert.equal(f.dmask & 0b0100, 0, 'D4 between the thresholds keeps its previous low');
    assert.equal(f.dmask & 0b1000, 0b1000, 'D5 between the thresholds keeps its previous high');
  }
  const broken = simulateFrame(0, 0, { A0: 2.5, D2: 5 }, 0, 'A0', () => 0.5);
  assert.equal(broken.analog[0], 0, 'the broken lead reads 0 V');
  assert.equal(simulateFrame(0, 0, { D2: 5 }, 1, 'D2', () => 0.5).dmask & 1, 0, 'a broken digital lead reads low');
});

test('the simulated transport speaks the firmware\u2019s protocol: a hello, then frames', async () => {
  const t = new SimulatedTransport(() => ({ volts: { A0: 2.5, D7: 5 }, fault: null }));
  const decoder = new ProbeDecoder();
  const events: ReturnType<ProbeDecoder['push']> = [];
  await t.open((text) => { events.push(...decoder.push(text)); });
  await new Promise((r) => setTimeout(r, 260));
  await t.close();
  const n = decoder.frames;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(decoder.frames, n, 'closing stops the stream');
  assert.deepEqual(events[0], { kind: 'hello', hello: SIM_HELLO });
  assert.ok(n >= 10 && n <= 40, `about 100 frames a second (${n} in a quarter of one)`);
  assert.equal(decoder.bad + decoder.dropped, 0, 'a clean stream, though it arrives in pieces');
  const last = events.filter((e) => e.kind === 'frame').pop();
  assert.ok(last && last.kind === 'frame');
  if (last && last.kind === 'frame') {
    assert.ok(Math.abs(countsToVolts(last.frame.analog[0], 5000, 10) - 2.5) < 0.02);
    assert.equal(last.frame.dmask, 1 << 5);
  }
});

test('the controller: connect, read, compare, and lose the probe', async () => {
  let now = 0;
  const c = new ProbeController(() => now);
  c.setContext('p1', design, predicted);
  assert.deepEqual(s().map, { A0: 'n-mid', D7: 'n-vcc' }, 'the map starts as the suggestion');
  assert.equal(s().mapEdited, false);
  assert.equal(row('A0').status, 'no-signal', 'before a probe is connected there is a prediction and no reading');
  assert.equal(row('A0').predicted, '2.50 V');

  const t = new FakeTransport();
  await c.connect(t);
  assert.equal(s().phase, 'on');
  assert.equal(s().source, 'serial');
  assert.equal(s().snap!.status, 'waiting');

  t.send(encodeHello(HELLO) + frame(0, 2.5, 1 << 5) + frame(1, 2.5, 1 << 5));
  now = 50;
  c.refresh();
  assert.equal(s().snap!.status, 'live');
  assert.equal(row('A0').status, 'match');
  assert.equal(row('D7').status, 'match');
  assert.deepEqual(s().tally, { mapped: 2, match: 2, diverges: 0, unsafe: 0 });
  assert.equal(s().openMs, 50);

  // the board changes under the probe: A0 falls to ground
  now = 700;
  t.send(frame(2, 0, 1 << 5) + frame(3, 0, 1 << 5));
  c.refresh();
  assert.equal(row('A0').status, 'diverges');
  assert.equal(s().tally.diverges, 1);

  // the simulation stops: readings stay, the comparison goes
  c.setContext('p1', design, null);
  assert.equal(row('A0').status, 'no-prediction');
  assert.equal(row('A0').measured, '0.00 V');

  now = 5000;
  c.refresh();
  assert.equal(s().snap!.status, 'stale');

  t.drop('The probe stopped responding.');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s().phase, 'off');
  assert.equal(s().error, 'The probe stopped responding.');
  assert.equal(s().snap, null);
  assert.equal(t.closed, 1, 'the transport is released');
});

test('the controller: a refused connection, a cancelled picker, and replacing a connection', async () => {
  const c = new ProbeController(() => 0);
  c.setContext('p1', design, predicted);

  const busy = new FakeTransport(new Error('Could not open the port.'));
  await c.connect(busy);
  assert.equal(s().phase, 'off');
  assert.equal(s().error, 'Could not open the port.');
  assert.equal(busy.closed, 1);

  await c.connect(new FakeTransport(new ProbeCancelled()));
  assert.equal(s().phase, 'off');
  assert.equal(s().error, null, 'closing the port picker is not an error, and clears the last one');

  const first = new FakeTransport();
  const second = new FakeTransport();
  await c.connect(first);
  await c.connect(second);
  assert.equal(first.closed, 1, 'connecting again closes the connection it replaces');
  assert.equal(s().phase, 'on');
  first.drop('late news from the old port');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s().phase, 'on', 'the replaced transport can no longer end the session');
  await c.disconnect();
  assert.equal(second.closed, 1);
  assert.equal(s().phase, 'off');
});

test('the lead map: edits stick, the suggestion follows the design, deleted nets drop out', async () => {
  const c = new ProbeController(() => 0);
  c.setContext('p2', design, predicted);
  c.setLead('A1', 'n-aux');
  assert.deepEqual(s().map, { A0: 'n-mid', D7: 'n-vcc', A1: 'n-aux' });
  assert.equal(s().mapEdited, true);
  assert.equal(row('A1').net, 'AUX');
  c.setLead('A0', null);
  assert.equal(row('A0').status, 'unmapped');

  // the AUX net is deleted from the board
  const smaller: Design = { ...design, nets: design.nets!.filter((n) => n.id !== 'n-aux') };
  c.setContext('p2', smaller, predicted);
  assert.deepEqual(s().map, { D7: 'n-vcc' }, 'an edited map keeps its choices and forgets nets that are gone');

  c.resetMap();
  assert.equal(s().mapEdited, false);
  assert.deepEqual(s().map, { A0: 'n-mid', D7: 'n-vcc' });
  // an unedited map tracks the design: A0 is rewired to another net
  const rewired: Design = {
    ...design,
    nets: [
      { id: 'n-mid', name: 'MID', connections: [] },
      { id: 'n-vcc', name: 'VCC', connections: [{ componentId: 'u', pinId: 'D7' }] },
      { id: 'n-aux', name: 'AUX', connections: [{ componentId: 'u', pinId: 'A0' }] },
    ],
  };
  c.setContext('p2', rewired, predicted);
  assert.deepEqual(s().map, { D7: 'n-vcc', A0: 'n-aux' });
});

test('the simulated probe reads the solver\u2019s voltage on each mapped net, and recording exports CSV', async () => {
  let now = 0;
  const c = new ProbeController(() => now);
  c.setContext('p3', design, predicted);
  assert.deepEqual(c.simulatedInputs(), { volts: { A0: 2.5, D7: 5 }, fault: null });
  c.setFault('A0');
  assert.equal(c.simulatedInputs().fault, 'A0');
  c.setContext('p3', design, null);
  assert.deepEqual(c.simulatedInputs().volts, {}, 'with nothing solved there is nothing to read back');

  assert.equal(c.recordingCsv(), null);
  const t = new FakeTransport();
  await c.connect(t);
  assert.equal(s().fault, null, 'a new connection starts with no broken lead');
  t.send(encodeHello(HELLO) + frame(0, 2.5, 0));
  c.setRecording(true);
  assert.equal(s().recording, true);
  now = 10;
  t.send(frame(1, 2.5, 1 << 5) + frame(2, 2.6, 1 << 5));
  c.setRecording(false);
  assert.equal(s().snap!.recorded, 2);
  const csv = c.recordingCsv()!.trimEnd().split('\n');
  assert.equal(csv.length, 4);
  assert.match(csv[1], /^seq,probe_ms,A0 \(MID\) \[V\],/);
  assert.match(csv[2], /^1,10,2\.5\d\d\d,/);
  await c.disconnect();
  assert.equal(c.recordingCsv(), null, 'the recording belongs to the connection');
});

test('the controller measures the board\u2019s parts from a finished recording, and keeps it past the connection', async () => {
  // 5V \u2500\u2500 R1 \u2500\u2500 MID \u2500\u2500 R2 \u2500\u2500 GND with the Uno's A0 on MID
  const pair: Design = {
    components: [
      { id: 'v', type: 'generic', name: '5V', x: 0, y: 0 },
      { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
      { id: 'r1', type: 'resistor', name: 'R1', value: '10k', x: 0, y: 0 },
      { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 0, y: 0 },
      { id: 'u', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
    ],
    nets: [
      { id: 'n-vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'n-mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'u', pinId: 'A0' }] },
      { id: 'n-gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
  };
  const refs = new Map([['r1', 'R1'], ['r2', 'R2'], ['u', 'U1']]);
  let now = 0;
  const c = new ProbeController(() => now);
  c.setContext('p4', pair, null, refs);
  const ratio = () => s().measure.findings.find((f) => f.kind === 'divider')!;
  assert.equal(s().measure.findings.length, 1, 'the pair is listed before anything is connected');
  assert.equal(ratio().title, 'R1 / R2 ratio');
  assert.equal(ratio().state, 'ready');
  assert.equal(s().recorded, false);
  assert.equal(c.datasetJson('Pair'), null);

  c.setLead('A0', null);
  assert.equal(ratio().state, 'needs-leads', 'moving a lead re-reads what can be measured');
  c.resetMap();
  assert.equal(ratio().state, 'ready');

  const t = new FakeTransport();
  await c.connect(t);
  t.send(encodeHello(HELLO));
  c.setRecording(true);
  let stream = '';
  for (let i = 0; i < 100; i++) stream += frame(i, 2.4, 0);       // MID at 2.4 V: R1 is the larger of the two
  t.send(stream);
  now = 1000;
  assert.equal(ratio().state, 'ready', 'nothing is measured while the recording runs');
  c.setRecording(false);
  assert.equal(s().recorded, true);
  assert.equal(ratio().state, 'measured');
  assert.match(ratio().line, /^1\.08\d measured, 1\.000 designed: 8\.\d % high, inside the pair\u2019s \u00b110 %\.$/);
  assert.equal(s().measure.frames, 100);
  const held = s().measure;
  c.setContext('p4', pair, { MID: 2.5 }, refs);
  assert.equal(s().measure, held, 'a new solve of the same board does not re-measure');

  const doc = JSON.parse(c.datasetJson('Pair')!);
  assert.equal(doc.board, 'Pair');
  assert.equal(doc.probe.source, 'serial');
  assert.equal(doc.measurements.length, 1);
  assert.ok(!Number.isNaN(Date.parse(doc.recordedAt)));

  // the design changes: the same recording is read against the new values
  const edited: Design = { ...pair, components: pair.components!.map((p) => (p.id === 'r1' ? { ...p, value: '11k' } : p)) };
  c.setContext('p4', edited, null, refs);
  assert.match(ratio().line, /^1\.08\d measured, 1\.100 designed: 1\.\d % low/);

  await c.disconnect();
  assert.equal(s().recorded, true, 'the recording outlives the connection');
  assert.equal(ratio().state, 'measured');
  assert.ok(c.datasetJson('Pair'));

  // a recording cut short by losing the probe is kept too
  const t2 = new FakeTransport();
  await c.connect(t2);
  t2.send(encodeHello(HELLO));
  c.setRecording(true);
  assert.equal(s().recorded, false, 'a new recording replaces the old one');
  assert.equal(ratio().state, 'ready');
  let more = '';
  for (let i = 0; i < 50; i++) more += frame(i, 2.5, 0);
  t2.send(more);
  t2.drop('The probe stopped responding.');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s().phase, 'off');
  assert.equal(s().recorded, true);
  assert.equal(s().measure.frames, 50);
  assert.match(ratio().line, /^(1\.00\d|0\.99\d) measured, 1\.100 designed/);

  c.setContext('p5', pair, null, refs);
  assert.equal(s().recorded, false, 'another board starts with no recording');
  assert.equal(ratio().state, 'ready');
});

test('the controller files a real recording\u2019s measurements in the part library, and never a simulated one', async () => {
  // 5V \u2500\u2500 R1 \u2500\u2500 MID \u2500\u2500 LED1 \u2500\u2500 GND with the Uno's A0 on MID
  const blinker: Design = {
    components: [
      { id: 'v', type: 'generic', name: '5V', x: 0, y: 0 },
      { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
      { id: 'r1', type: 'resistor', name: 'R1', value: '220', x: 0, y: 0 },
      { id: 'd1', type: 'led', name: 'LED1', value: 'red', x: 0, y: 0 },
      { id: 'u', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
    ],
    nets: [
      { id: 'n-vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'n-mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }, { componentId: 'u', pinId: 'A0' }] },
      { id: 'n-gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }] },
    ],
  };
  const refs = new Map([['r1', 'R1'], ['d1', 'D1'], ['u', 'U1']]);
  const record = async (c: ProbeController, t: ProbeTransport & { send: (text: string) => void }) => {
    await c.connect(t);
    t.send(encodeHello(HELLO));
    c.setRecording(true);
    let stream = '';
    for (let i = 0; i < 100; i++) stream += frame(i, 1.9, 0);
    t.send(stream);
    c.setRecording(false);
  };
  class SimFake extends FakeTransport { readonly source = 'sim' as unknown as 'serial'; }

  const c = new ProbeController(() => 0);
  c.clearLibrary();
  c.setContext('p6', blinker, null, refs);
  assert.deepEqual(c.saveToLibrary('Blinker'), { added: 0, skipped: [] }, 'nothing recorded: nothing to save');

  await record(c, new SimFake());
  assert.equal(s().measure.simulated, true);
  assert.deepEqual(c.saveToLibrary('Blinker'), { added: 0, skipped: [] }, 'the solver\u2019s own numbers are not measurements');
  assert.equal(s().library.entries.length, 0);

  await record(c, new FakeTransport());
  assert.equal(s().measure.simulated, false);
  assert.deepEqual(c.saveToLibrary('Blinker'), { added: 1, skipped: [] });
  const [entry] = s().library.entries;
  assert.equal(entry.label, 'LED red');
  assert.equal(entry.samples.length, 1);
  assert.equal(entry.samples[0].board, 'Blinker');
  assert.equal(entry.samples[0].boardId, 'p6');
  assert.equal(entry.samples[0].ref, 'D1');
  assert.ok(Math.abs(entry.samples[0].value - 1.92) < 0.02, `1.92 V at 20 mA (${entry.samples[0].value.toFixed(3)} V)`);
  c.saveToLibrary('Blinker');
  assert.equal(s().library.entries[0].samples.length, 1, 'saved again: still one sample');

  const file = c.libraryJson();
  c.removeFromLibrary(entry.key);
  assert.equal(s().library.entries.length, 0);
  assert.equal(c.importLibrary('{"not":"a library"}'), 0);
  assert.equal(s().library.entries.length, 0);
  assert.equal(c.importLibrary(file), 1);
  assert.deepEqual(s().library.entries, [entry]);
  c.clearLibrary();
  assert.equal(s().library.entries.length, 0);
  await c.disconnect();
});
