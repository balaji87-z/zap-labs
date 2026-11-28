// P13 — the telemetry bridge's live half without a browser: the simulated
// probe's frames and captures, and the controller that owns the connection
// (and asks the probe for a fast capture), driven through a stand-in
// transport and a clock the test moves; and the relay transport against a
// stand-in WebSocket that fails the ways each browser was seen to fail
// (studio/probe/README.md, "Which browsers reach the relay").
// Run: node --test studio/app/tests/probelink.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProbeController, ProbeCancelled, SimulatedTransport, simulateFrame, simulateBurst, useProbe, SIM_HELLO, SIM_HELLO_FAST, FAST_ASK_MS,
  RelayTransport, relayRefusalText, RELAY_URL,
} from '../src/canvas/probelink.ts';
import type { ProbeTransport } from '../src/canvas/probelink.ts';
import {
  encodeFrame, encodeHello, encodeAsk, encodeBurst, encodeBurstHead, encodeBurstRequest, parseCommand,
  ProbeDecoder, BurstAssembler, countsToVolts, BURST_REFUSED, BURST_BUSY,
} from '../src/canvas/probe.ts';
import type { Burst, BurstCaps, BurstRequest } from '../src/canvas/probe.ts';
import { FAST_DEFAULT_CAPS } from '../src/canvas/characterise.ts';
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

/** A port the test plays the probe on: `feed` is what the probe says, `sent` what the Studio said to it. */
class FakeTransport implements ProbeTransport {
  readonly source = 'serial' as const;
  closed = 0;
  sent: string[] = [];
  feed: (text: string) => void = () => {};
  drop: (reason: string) => void = () => {};
  private failure: Error | null;
  constructor(failure: Error | null = null) { this.failure = failure; }
  async open(onData: (text: string) => void, onClose: (reason: string) => void) {
    if (this.failure) throw this.failure;
    this.feed = onData;
    this.drop = onClose;
  }
  async close() { this.closed++; }
  send(text: string) { this.sent.push(text); }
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

  t.feed(encodeHello(HELLO) + frame(0, 2.5, 1 << 5) + frame(1, 2.5, 1 << 5));
  now = 50;
  c.refresh();
  assert.equal(s().snap!.status, 'live');
  assert.equal(row('A0').status, 'match');
  assert.equal(row('D7').status, 'match');
  assert.deepEqual(s().tally, { mapped: 2, match: 2, diverges: 0, unsafe: 0 });
  assert.equal(s().openMs, 50);

  // the board changes under the probe: A0 falls to ground
  now = 700;
  t.feed(frame(2, 0, 1 << 5) + frame(3, 0, 1 << 5));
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

/** A transport whose connection stays open-ing until the test settles it, as one does behind a browser prompt. */
class PendingTransport implements ProbeTransport {
  readonly source = 'relay' as const;
  readonly slowNote = 'Still waiting for the browser.';
  closed = 0;
  succeed: () => void = () => {};
  open() { return new Promise<void>((resolve) => { this.succeed = resolve; }); }
  async close() { this.closed++; }
}

test('the controller: a connection that stays opening says what it may be waiting for, and can be cancelled', async () => {
  const c = new ProbeController(() => 0, 30);
  c.setContext('p1', design, predicted);
  const held = new PendingTransport();
  const connecting = c.connect(held);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s().phase, 'connecting');
  assert.equal(s().waiting, null, 'nothing is said while it has only just started');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(s().waiting, 'Still waiting for the browser.');

  await c.disconnect();
  assert.equal(s().phase, 'off');
  assert.equal(s().waiting, null);
  assert.equal(s().error, null, 'cancelling is not an error');
  assert.ok(held.closed >= 1, 'the abandoned connection is closed');
  held.succeed();                                   // the user answers the prompt after all
  await connecting;
  assert.equal(s().phase, 'off', 'a connection that opens after it was cancelled does not come back');

  // replaced while still opening: only the newer one counts
  const stale = new PendingTransport();
  const first = c.connect(stale);
  await new Promise((r) => setTimeout(r, 5));
  const second = new FakeTransport();
  await c.connect(second);
  stale.succeed();
  await first;
  assert.equal(s().phase, 'on');
  assert.equal(s().source, 'serial');
  second.feed(encodeHello(HELLO) + frame(0, 2.5, 0));
  c.refresh();
  assert.equal(s().snap?.hello?.firmware, 'zap-probe/1.0', 'and it is the newer connection that is read');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(s().waiting, null, 'the replaced connection\u2019s note never appears');
  await c.disconnect();
});

test('relayRefusalText: each way a browser refuses the relay gets its own advice', () => {
  const none = { policy: false, closed: true, httpsPage: false, permission: null } as const;
  assert.match(relayRefusalText(none), /^No relay answered at ws:\/\/127\.0\.0\.1:8787\. Start it with: node studio\/probe\/relay\.js\./);
  assert.match(relayRefusalText({ ...none, permission: 'prompt' }), /^No relay answered/, 'an unanswered prompt looks like no relay: the text covers both');
  assert.match(relayRefusalText({ ...none, permission: 'denied' }), /has been told not to let this site connect to programs on this computer\. Allow it in the site\u2019s permissions/);
  assert.match(relayRefusalText({ ...none, closed: false, httpsPage: true }), /does not let an https page connect to a program on this computer/);
  assert.match(relayRefusalText({ ...none, closed: false, httpsPage: false }), /^No relay answered/, 'an http page is not refused for being insecure');
  for (const r of [{ ...none, policy: true }, { ...none, policy: true, closed: false, httpsPage: true, permission: 'denied' as const }]) {
    assert.match(relayRefusalText(r), /Content-Security-Policy does not allow that address.*add it to connect-src/, 'the site\u2019s policy is named whatever else is true');
  }
});

/** A WebSocket that does what the test tells it, in place of the browser's. */
function fakeSockets(behaviour: (ws: { onopen?: () => void; onerror?: () => void; onclose?: () => void; readyState: number }) => void) {
  const real = globalThis.WebSocket;
  const made: { closed: number }[] = [];
  class Fake {
    readyState = 0;
    binaryType = '';
    closed = 0;
    onopen?: () => void;
    onerror?: () => void;
    onclose?: () => void;
    constructor() { made.push(this); behaviour(this); }
    close() { this.closed++; }
    send() {}
  }
  (globalThis as { WebSocket: unknown }).WebSocket = Fake;
  return { made, restore: () => { (globalThis as { WebSocket: unknown }).WebSocket = real; } };
}
const refusal = (t: RelayTransport) => t.open(() => {}, () => {}).then(() => 'opened', (e: Error) => (e instanceof ProbeCancelled ? 'cancelled' : e.message));
const later = (fn: () => void) => { setTimeout(fn, 5); };

test('the relay transport: a connection the browser blocks without a close event is reported, not waited on for ever', async () => {
  const g = globalThis as { location?: unknown; document?: unknown };
  // WebKit on an https page (mixed content), and Chromium under a policy: an error, then nothing
  const errorOnly = fakeSockets((ws) => later(() => ws.onerror?.()));
  try {
    assert.match(await refusal(new RelayTransport()), /^No relay answered at ws:\/\/127\.0\.0\.1:8787/, 'on an http page there is no better explanation');
    g.location = { protocol: 'https:' };
    assert.match(await refusal(new RelayTransport()), /does not let an https page connect to a program on this computer/);

    // the same error with the browser reporting a policy violation for the relay's address
    const listeners = new Set<(e: { blockedURI: string }) => void>();
    g.document = { addEventListener: (_: string, fn: (e: { blockedURI: string }) => void) => listeners.add(fn), removeEventListener: (_: string, fn: (e: { blockedURI: string }) => void) => listeners.delete(fn) };
    const blocked = refusal(new RelayTransport());
    for (const fn of listeners) fn({ blockedURI: 'https://elsewhere.example/x' });
    for (const fn of listeners) fn({ blockedURI: `${RELAY_URL}/` });
    assert.match(await blocked, /Content-Security-Policy does not allow that address/);
    assert.equal(listeners.size, 0, 'the listener is removed once the attempt is over');
  } finally {
    errorOnly.restore();
  }

  // Firefox and WebKit under a policy: the constructor throws, the violation follows
  const throwing = fakeSockets(() => { throw new Error('The operation is insecure.'); });
  try {
    const listeners = new Set<(e: { blockedURI: string }) => void>();
    g.document = { addEventListener: (_: string, fn: (e: { blockedURI: string }) => void) => listeners.add(fn), removeEventListener: (_: string, fn: (e: { blockedURI: string }) => void) => listeners.delete(fn) };
    const blocked = refusal(new RelayTransport());
    later(() => { for (const fn of listeners) fn({ blockedURI: RELAY_URL }); });
    assert.match(await blocked, /Content-Security-Policy does not allow that address/);
  } finally {
    throwing.restore();
    delete g.location;
    delete g.document;
  }

  // no relay listening, in every browser: an error and a close
  const refusedSockets = fakeSockets((ws) => later(() => { ws.onerror?.(); ws.onclose?.(); }));
  try {
    assert.match(await refusal(new RelayTransport()), /^No relay answered/);
  } finally {
    refusedSockets.restore();
  }
});

test('the relay transport: closing a connection that has not opened ends the attempt as cancelled', async () => {
  const silent = fakeSockets(() => {});               // held open by a prompt nobody answers
  try {
    const t = new RelayTransport();
    const outcome = refusal(t);
    await new Promise((r) => setTimeout(r, 20));
    await t.close();
    assert.equal(await outcome, 'cancelled');
    assert.equal(silent.made[0].closed, 1, 'and the socket is closed');
  } finally {
    silent.restore();
  }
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
  t.feed(encodeHello(HELLO) + frame(0, 2.5, 0));
  c.setRecording(true);
  assert.equal(s().recording, true);
  now = 10;
  t.feed(frame(1, 2.5, 1 << 5) + frame(2, 2.6, 1 << 5));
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
  t.feed(encodeHello(HELLO));
  c.setRecording(true);
  let stream = '';
  for (let i = 0; i < 100; i++) stream += frame(i, 2.4, 0);       // MID at 2.4 V: R1 is the larger of the two
  t.feed(stream);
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
  t2.feed(encodeHello(HELLO));
  c.setRecording(true);
  assert.equal(s().recorded, false, 'a new recording replaces the old one');
  assert.equal(ratio().state, 'ready');
  let more = '';
  for (let i = 0; i < 50; i++) more += frame(i, 2.5, 0);
  t2.feed(more);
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
  const record = async (c: ProbeController, t: FakeTransport) => {
    await c.connect(t);
    t.feed(encodeHello(HELLO));
    c.setRecording(true);
    let stream = '';
    for (let i = 0; i < 100; i++) stream += frame(i, 1.9, 0);
    t.feed(stream);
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

// ── fast capture ────────────────────────────────────────────────────────────

const CAPS: BurstCaps = FAST_DEFAULT_CAPS;
const HELLO_FAST = { ...HELLO, firmware: 'zap-probe/1.1', burst: CAPS };
const REQ: BurstRequest = { id: 1, channel: 0, samples: 200, pin: 8, idle: 0, first: 1, restMs: 20, leadUs: 0, flipAt: 100 };

// DRV ── R1 ── VC ── C1 ── GND: the Uno's D8 is on DRV and its A2 on VC, which is where the leads start
const filter: Design = {
  components: [
    { id: 'u', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
    { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '220', x: 0, y: 0 },
    { id: 'c1', type: 'capacitor', name: 'C1', value: '10µF', footprint: 'THT', x: 0, y: 0 },
  ],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'u', pinId: 'D8' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'vc', name: 'VC', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }, { componentId: 'u', pinId: 'A2' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
};
const filterRefs = new Map([['r1', 'R1'], ['c1', 'C1'], ['u', 'U1']]);
const esr = () => s().measure.findings.find((f) => f.kind === 'esr')!;
const lastRequest = (t: FakeTransport): BurstRequest => {
  const cmd = parseCommand(t.sent[t.sent.length - 1]);
  assert.ok(cmd && cmd.kind === 'burst', `the last thing sent is a capture request (${t.sent[t.sent.length - 1]})`);
  return (cmd as { kind: 'burst'; request: BurstRequest }).request;
};
const fixed = () => 0.5;      // a converter with no noise

test('simulateBurst: the pin\u2019s levels as the firmware drives them, the circuit\u2019s curve, ten-bit readings', () => {
  // 220 Ω + 25 Ω of pin + 5 Ω of ESR into 10 µF: 2.5 ms; the jump is 5 / 250 of the swing
  const rc = { kind: 'rc' as const, ohms: 220, farads: 1e-5, esr: 5 };
  const data = simulateBurst(rc, REQ, CAPS, fixed);
  assert.equal(data.length, 200);
  const ts = 1 / CAPS.rate;
  const tau = 250 * 1e-5;
  const rise = (k: number) => 1 - (1 - 5 / 250) * Math.exp(-(k * ts + 2e-6) / tau);
  for (const k of [0, 1, 50, 99]) assert.ok(Math.abs(data[k] - rise(k) * 1024) <= 1.01, `sample ${k} on the way up: ${data[k]} against ${(rise(k) * 1024).toFixed(1)}`);
  assert.ok(data[0] >= 20 && data[0] <= 22, 'the first sample already shows the ESR\u2019s jump');
  // switched back 2 µs before sample 100: the node drops by the jump and decays
  const vc = 1 - Math.exp(-(100 * ts) / tau);
  const fall = (k: number) => vc * (1 - 5 / 250) * Math.exp(-((k - 100) * ts + 2e-6) / tau);
  for (const k of [100, 101, 199]) assert.ok(Math.abs(data[k] - fall(k) * 1024) <= 1.01, `sample ${k} on the way down: ${data[k]} against ${(fall(k) * 1024).toFixed(1)}`);
  assert.ok(data[99] - data[100] > 15 && data[99] - data[100] < 25, 'a jump of 2 % of the range between the two samples');

  assert.ok(simulateBurst(rc, { ...REQ, pin: 0 }, CAPS, fixed).every((v) => v === 0), 'a circuit the request does not drive stays at rest');
  assert.ok(simulateBurst({ kind: 'level', share: 0.5 }, REQ, CAPS, fixed).every((v) => v === 512), 'a steady lead reads its level');
  const noisy = simulateBurst({ kind: 'level', share: 0.5 }, REQ, CAPS);
  assert.ok(noisy.every((v) => v >= 511 && v <= 513) && new Set(noisy).size > 1, 'with a count of noise by default');
  assert.ok(simulateBurst({ kind: 'level', share: 1.2 }, REQ, CAPS, fixed).every((v) => v === 1023), 'and never past full scale');

  // an inductor above a grounded resistor: at rest, then rising to R / (R + pin + winding) of the drive
  const rl = simulateBurst({ kind: 'rl', ohms: 220, henries: 0.1, dcr: 30 }, { ...REQ, first: 0, flipAt: 16, samples: 300 }, CAPS, fixed);
  assert.ok(rl.slice(0, 16).every((v) => v === 0));
  assert.ok(Math.abs(rl[299] - (220 / 275) * 1024) <= 2, `settles at ${rl[299]} counts`);
  const k = 16 + Math.round(0.1 / 275 / ts);     // one time constant after the edge
  assert.ok(Math.abs(rl[k] / rl[299] - (1 - Math.exp(-1))) < 0.03, '63 % of the way after one time constant');
  // a pulse that starts 3 ms before the capture: the capacitor is already part charged at sample 0
  const led = simulateBurst({ kind: 'rc', ohms: 220, farads: 1e-5 }, { ...REQ, leadUs: 3000 }, CAPS, fixed);
  assert.ok(Math.abs(led[0] / 1024 - (1 - Math.exp(-3.002e-3 / 2.45e-3))) < 0.005);
});

test('the simulated transport answers the host as the firmware does', async () => {
  const asked: BurstRequest[] = [];
  const t = new SimulatedTransport(() => ({ volts: { A0: 2.5 }, fault: null }), (req) => { asked.push(req); return simulateBurst({ kind: 'level', share: 0.25 }, req, CAPS, fixed); });
  const decoder = new ProbeDecoder();
  const assembler = new BurstAssembler();
  const events: ReturnType<ProbeDecoder['push']> = [];
  const bursts: Burst[] = [];
  await t.open((text) => {
    for (const ev of decoder.push(text)) { events.push(ev); const r = assembler.push(ev); if (r && 'burst' in r) bursts.push(r.burst); }
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await wait(100);
  assert.deepEqual(events[0], { kind: 'hello', hello: SIM_HELLO }, 'unasked, it says what firmware 1.0 said');
  t.send(encodeAsk());
  await wait(100);
  const hellos = events.filter((e) => e.kind === 'hello');
  assert.deepEqual(hellos[hellos.length - 1], { kind: 'hello', hello: SIM_HELLO_FAST }, 'asked, its next hello carries the capabilities');
  assert.deepEqual(SIM_HELLO_FAST.burst, CAPS);
  const before = hellos.length;
  t.send('?\n');
  await wait(100);
  assert.equal(events.filter((e) => e.kind === 'hello').length, before + 1, '\u201c?\u201d is answered with a hello');

  t.send(encodeBurstRequest({ ...REQ, id: 7, restMs: 2000 }));
  t.send(encodeBurstRequest({ ...REQ, id: 8 }));
  await wait(60);
  assert.deepEqual(bursts.map((b) => [b.id, b.status]), [[8, BURST_BUSY]], 'a second request during a capture is told to wait');
  await wait(250);
  assert.equal(bursts.length, 2, 'a long rest is cut short: there is no board to wait for');
  const done = bursts[1];
  assert.equal(done.id, 7);
  assert.equal(done.status, 0);
  assert.equal(done.elapsedUs, Math.round((200 * 1e6) / CAPS.rate));
  assert.ok(done.data.length === 200 && done.data.every((v) => v === 256));
  assert.deepEqual(asked.map((r) => r.id), [7]);

  t.send(encodeBurstRequest({ ...REQ, id: 9, samples: 600 }));
  await wait(40);
  assert.deepEqual([bursts[2].id, bursts[2].status], [9, BURST_REFUSED], 'more samples than it holds is refused');
  t.send(encodeBurstRequest({ ...REQ, id: 10 }).replace(',200,', ',201,'));
  await wait(120);
  assert.equal(bursts.length, 3, 'a damaged request is not answered at all');
  assert.equal(decoder.bad + decoder.dropped, 0, 'and the stream stayed clean throughout');
  await t.close();

  // with no circuit to play, a capture reads 0 V
  const bare = new SimulatedTransport(() => ({ volts: {}, fault: null }));
  const got: Burst[] = [];
  const d2 = new ProbeDecoder(); const a2 = new BurstAssembler();
  await bare.open((text) => { for (const ev of d2.push(text)) { const r = a2.push(ev); if (r && 'burst' in r) got.push(r.burst); } });
  bare.send(encodeBurstRequest({ ...REQ, pin: 0, restMs: 0 }));
  await wait(120);
  await bare.close();
  assert.ok(got.length === 1 && got[0].data.every((v) => v <= 1));
});

test('the controller asks what the probe can do: firmware 1.0 never answers and is told apart from one that has not yet', async () => {
  let now = 0;
  const c = new ProbeController(() => now);
  c.setContext('f1', filter, null, filterRefs);
  assert.equal(s().fast.support, 'unknown');
  const t = new FakeTransport();
  await c.connect(t);
  c.refresh();
  assert.deepEqual(t.sent, [], 'nothing is sent to a port that has not said it is a probe');
  t.feed(encodeHello(HELLO) + frame(0, 0, 0));
  now = 10;
  c.refresh();
  assert.deepEqual(t.sent, [encodeAsk()], 'the first hello is answered with the question');
  assert.equal(s().fast.support, 'unknown', 'no answer yet is not a no');
  now = 900;
  c.refresh();
  assert.equal(t.sent.length, 1, 'the question is not repeated between hellos');
  assert.equal(s().fast.support, 'unknown');
  now = FAST_ASK_MS + 10;
  c.refresh();
  assert.equal(s().fast.support, 'no', 'a firmware that knows the question answers at once: this one has no fast capture');
  assert.equal(esr().state, 'ready', 'the part is still listed, with the capture it would take');
  c.fastCapture('esr:c1');
  assert.equal(t.sent.length, 1, 'and nothing is asked of a probe that cannot do it');
  assert.equal(s().fast.busy, null);

  // its next hello, two seconds on: asked again, in case the first question was lost
  t.feed(encodeHello(HELLO));
  now = 2010;
  c.refresh();
  assert.equal(t.sent.length, 2);
  assert.equal(s().fast.support, 'no');
  // this time the probe answers (a reflashed board on the same port)
  t.feed(encodeHello(HELLO_FAST));
  now = 2030;
  c.refresh();
  assert.equal(s().fast.support, 'yes');
  assert.equal(t.sent.length, 2, 'a hello with capabilities needs no question');
  // the probe restarts and says only the plain hello again
  t.feed(encodeHello({ ...HELLO, firmware: 'zap-probe/1.1' }));
  now = 4030;
  c.refresh();
  assert.equal(t.sent.length, 3);
  assert.equal(s().fast.support, 'unknown', 'it is asked again and given time to answer');
  t.feed(encodeHello(HELLO_FAST));
  now = 4050;
  c.refresh();
  assert.equal(s().fast.support, 'yes');
  await c.disconnect();
  assert.equal(s().fast.support, 'unknown');

  // a connection that can only listen
  class ListenOnly implements ProbeTransport {
    readonly source = 'serial' as const;
    feed: (text: string) => void = () => {};
    async open(onData: (text: string) => void) { this.feed = onData; }
    async close() {}
  }
  const quiet = new ListenOnly();
  await c.connect(quiet);
  quiet.feed(encodeHello(HELLO));
  c.refresh();
  assert.equal(s().fast.support, 'read-only');
  await c.disconnect();
});

test('a fast capture: asked for, answered, measured, kept past the connection, and filed in the library', async () => {
  let now = 0;
  const c = new ProbeController(() => now);
  c.clearLibrary();
  c.setContext('f2', filter, null, filterRefs);
  assert.deepEqual(s().map, { A2: 'vc', D8: 'drv' }, 'the leads start on the Uno\u2019s pins');
  assert.equal(esr().state, 'ready');
  assert.equal(s().captured, false);
  const t = new FakeTransport();
  await c.connect(t);
  c.fastCapture('esr:c1');
  assert.deepEqual(t.sent, [], 'nothing is asked before the probe has said it can');
  t.feed(encodeHello(HELLO_FAST) + frame(0, 0, 0));
  now = 20;
  c.refresh();
  assert.equal(s().fast.support, 'yes');
  assert.deepEqual(t.sent, [], 'a probe that already states its capabilities is not asked');

  c.setRecording(true);
  c.fastCapture('esr:c1');
  assert.deepEqual(t.sent, [], 'not while recording: the probe would be driving the board under the recording');
  c.setRecording(false);

  c.fastCapture('esr:c1');
  const plan = esr().fast!;
  const req = lastRequest(t);
  assert.deepEqual(req, { id: 1, channel: 2, samples: plan.samples, pin: 8, idle: 0, first: 1, restMs: plan.restMs, leadUs: 0, flipAt: plan.flipAt }, 'the request is the finding\u2019s plan');
  assert.equal(s().fast.busy, 'esr:c1');
  c.fastCapture('esr:c1');
  assert.equal(t.sent.length, 1, 'one capture at a time');

  // the board: 8.2 µF with 2.2 Ω of ESR. The capture arrives in pieces, with frames after it.
  const data = simulateBurst({ kind: 'rc', ohms: 220, farads: 8.2e-6, esr: 2.2 }, req, CAPS, fixed);
  const answer = encodeBurst({ id: req.id, status: 0, channel: 2, samples: req.samples, pin: 8, idle: 0, first: 1, flipAt: req.flipAt, elapsedUs: req.samples * 14, bits: 10, data });
  t.feed(answer.slice(0, 500));
  now = 200;
  c.refresh();
  assert.equal(s().fast.busy, 'esr:c1', 'half a capture is still a capture under way');
  t.feed(answer.slice(500) + frame(1, 0, 0));
  now = 300;
  c.refresh();
  assert.equal(s().fast.busy, null);
  assert.equal(s().fast.error, null);
  assert.equal(s().captured, true);
  assert.equal(s().recorded, false, 'no recording was made');
  const f = esr();
  assert.equal(f.state, 'measured', f.line);
  const m = f.measured!;
  assert.ok(m.kind === 'esr' && m.ohms !== null && Math.abs(m.ohms - 2.2) <= m.plusMinus && m.farads !== null && Math.abs(m.farads / 8.2e-6 - 1) <= m.faradsUncertainty);
  assert.ok(f.trace && f.trace.volts.length === req.samples && !f.simulated);
  assert.equal(s().snap!.bad, 0, 'the capture\u2019s lines are not damaged frames');

  const doc = JSON.parse(c.datasetJson('Filter')!);
  assert.equal(doc.probe.firmware, 'zap-probe/1.1');
  assert.deepEqual(doc.measurements.map((x: { what: string; method: string }) => [x.what, x.method]), [['C1 ESR', 'fast capture']]);
  assert.ok(!Number.isNaN(Date.parse(doc.recordedAt)));

  assert.deepEqual(c.saveToLibrary('Filter'), { added: 2, skipped: [] }, 'the ESR and the capacitance are both filed');
  assert.deepEqual(s().library.entries.map((e) => [e.label, e.quantity]), [['Capacitor 10µF THT', 'capacitance'], ['Capacitor 10µF THT ESR', 'esr']]);
  assert.ok(Math.abs(s().library.entries[1].samples[0].value - 2.2) < 1);

  // a second capture replaces the first
  c.fastCapture('esr:c1');
  const again = lastRequest(t);
  assert.equal(again.id, 2);
  t.feed(encodeBurst({ id: 2, status: 0, channel: 2, samples: again.samples, pin: 8, idle: 0, first: 1, flipAt: again.flipAt, elapsedUs: again.samples * 14, bits: 10, data: simulateBurst({ kind: 'rc', ohms: 220, farads: 8.2e-6, esr: 6 }, again, CAPS, fixed) }));
  c.refresh();
  const m2 = esr().measured!;
  assert.ok(m2.kind === 'esr' && m2.ohms !== null && Math.abs(m2.ohms - 6) <= m2.plusMinus);

  await c.disconnect();
  assert.equal(s().captured, true, 'the capture outlives the connection');
  assert.equal(esr().state, 'measured');
  assert.ok(c.datasetJson('Filter'));
  c.discardCapture('esr:c1');
  assert.equal(esr().state, 'ready');
  assert.equal(s().captured, false);
  assert.equal(c.datasetJson('Filter'), null);

  c.setContext('f3', filter, null, filterRefs);
  assert.equal(s().captured, false, 'another board starts with no capture');
  c.clearLibrary();
});

test('a capture that fails says how: refused, busy, damaged on the way, or never answered', async () => {
  let now = 0;
  const c = new ProbeController(() => now);
  c.setContext('f4', filter, null, filterRefs);
  const t = new FakeTransport();
  await c.connect(t);
  t.feed(encodeHello(HELLO_FAST) + frame(0, 0, 0));
  c.refresh();
  const head = (req: BurstRequest, status: number) => encodeBurstHead({ id: req.id, status, channel: req.channel, samples: req.samples, pin: req.pin, idle: req.idle, first: req.first, flipAt: req.flipAt, elapsedUs: 0, bits: 10 });
  const good = (req: BurstRequest) => encodeBurst({ id: req.id, status: 0, channel: req.channel, samples: req.samples, pin: req.pin, idle: req.idle, first: req.first, flipAt: req.flipAt, elapsedUs: req.samples * 14, bits: 10, data: simulateBurst({ kind: 'rc', ohms: 220, farads: 1e-5, esr: 3 }, req, CAPS, fixed) });

  c.fastCapture('esr:c1');
  t.feed(head(lastRequest(t), BURST_REFUSED));
  c.refresh();
  assert.deepEqual(s().fast, { support: 'yes', busy: null, error: { key: 'esr:c1', text: 'The probe refused the capture: its firmware cannot carry out this request.' } });
  assert.equal(esr().state, 'ready');

  c.fastCapture('esr:c1');
  assert.equal(s().fast.error, null, 'asking again clears the last error');
  t.feed(head(lastRequest(t), BURST_BUSY));
  c.refresh();
  assert.equal(s().fast.error!.text, 'The probe is still finishing another capture. Try again in a moment.');

  // a line lost in transit
  c.fastCapture('esr:c1');
  const lines = good(lastRequest(t)).split(/(?<=\n)/);
  t.feed([...lines.slice(0, 3), ...lines.slice(4)].join(''));
  c.refresh();
  assert.equal(s().fast.error!.text, 'The capture did not arrive whole: part of the capture was lost on the way. Try again.');
  assert.equal(s().captured, false, 'a damaged capture is not kept');

  // somebody else's capture (another page on the same relay) is not ours
  c.fastCapture('esr:c1');
  const mine = lastRequest(t);
  t.feed(good({ ...mine, id: 999 }));
  c.refresh();
  assert.equal(s().fast.busy, 'esr:c1', 'a capture with another id is ignored');
  assert.equal(s().captured, false);

  // and ours never comes
  now += esr().fast!.seconds * 1000 + 2900;
  c.refresh();
  assert.equal(s().fast.busy, 'esr:c1', 'still inside the time the capture can take');
  now += 200;
  c.refresh();
  assert.deepEqual(s().fast, { support: 'yes', busy: null, error: { key: 'esr:c1', text: 'The probe did not answer the capture request. Check the connection, then try again.' } });

  // losing the probe mid-capture ends the wait
  c.fastCapture('esr:c1');
  assert.equal(s().fast.busy, 'esr:c1');
  await c.disconnect('The probe stopped responding.');
  assert.equal(s().fast.busy, null);
});

test('the simulated probe plays a fast capture back from the design\u2019s own values, and it is marked as that', async () => {
  const c = new ProbeController();
  c.clearLibrary();
  c.setContext('f5', filter, { DRV: 0, VC: 1.25 }, filterRefs);
  await c.connect(new SimulatedTransport(() => c.simulatedInputs(), (req) => c.simulatedBurst(req)));
  const until = async (cond: () => boolean, what: string) => {
    const end = Date.now() + 3000;
    while (Date.now() < end) { if (cond()) return; await new Promise((r) => setTimeout(r, 25)); }
    assert.fail(`timed out waiting for ${what}`);
  };
  await until(() => s().fast.support === 'yes', 'the simulated probe to say it has a fast capture');
  c.fastCapture('esr:c1');
  assert.equal(s().fast.busy, 'esr:c1');
  await until(() => esr().state === 'measured', 'the capture');
  const f = esr();
  assert.equal(f.simulated, true);
  assert.equal(f.apply, null, 'nothing from the simulated probe is offered as a model');
  const m = f.measured!;
  assert.ok(m.kind === 'esr' && m.ohms === null && m.under !== null, 'the solver models no ESR, and none is read');
  assert.ok(m.kind === 'esr' && m.farads !== null && Math.abs(m.farads / 1e-5 - 1) < 0.03, 'the capacitance read back is the design\u2019s own');
  assert.deepEqual(c.saveToLibrary('Filter'), { added: 0, skipped: [] }, 'and it is not filed in the library');
  const doc = JSON.parse(c.datasetJson('Filter')!);
  assert.match(doc.measurements[0].warning, /simulated probe/);
  // any other request reads the solver's steady voltage on that lead
  const flat = c.simulatedBurst({ ...REQ, id: 500, channel: 2, pin: 0 });
  assert.ok(flat.every((v) => Math.abs(v - 256) <= 1), '1.25 V of 5 V on A2');
  await c.disconnect();
});
