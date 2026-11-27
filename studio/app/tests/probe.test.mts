// P13 — the telemetry bridge's pure half: the ZP1 wire protocol, the stream
// decoder, the rolling summary, the lead-to-net map and the comparison
// against the solver.
// Run: node --test studio/app/tests/probe.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checksum, encodeFrame, encodeHello, parseLine, ProbeDecoder, ProbeSession, countsToVolts, summarise,
  suggestMap, cleanMap, compareProbe, tallyCompare, toleranceFor, recordingCsv,
  PROBE_CHANNELS, PROBE_STALE_MS, PROBE_WINDOW_MS,
} from '../src/canvas/probe.ts';
import type { ProbeFrame, ProbeHello } from '../src/canvas/probe.ts';
import { solveDc } from '../src/canvas/solver.ts';
import type { Design } from '../src/canvas/model.ts';

const HELLO: ProbeHello = { proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 };
const counts = (volts: number) => Math.round((volts / 5) * 1023);
const frame = (seq: number, volts: number[] = [], dmask = 0): ProbeFrame => ({
  seq, ms: seq * 10, analog: [0, 1, 2, 3, 4, 5].map((i) => counts(volts[i] || 0)), dmask,
});

// 5 V across a 10k/10k divider: MID sits at 2.5 V.
const divider: Design = {
  components: [
    { id: 'v', type: 'supply', name: 'DC source', value: '5V', x: 0, y: 0 },
    { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
    { id: 'r1', type: 'resistor', name: 'R1', value: '10k', x: 0, y: 0 },
    { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 0, y: 0 },
    { id: 'u', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
  ],
  nets: [
    { id: 'n-vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'Positive' }, { componentId: 'r1', pinId: 'Pin1' }, { componentId: 'u', pinId: 'D7' }] },
    { id: 'n-mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'u', pinId: 'A0' }] },
    { id: 'n-gnd', name: 'GND', connections: [{ componentId: 'v', pinId: 'Negative' }, { componentId: 'g', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }, { componentId: 'u', pinId: 'D2' }] },
  ],
};

function solved(design: Design): Record<string, number> {
  const refs = new Map((design.components || []).map((c) => [c.id, c.name]));
  const r = solveDc(design, refs, {});
  assert.ok(r.ok, r.ok ? '' : r.reason);
  const volts: Record<string, number> = {};
  if (r.ok) for (const n of r.nodes) volts[n.net] = n.volts;
  return volts;
}

// ── wire protocol ───────────────────────────────────────────────────────────

test('checksum is the XOR of the body, two upper-case hex digits', () => {
  assert.equal(checksum(''), '00');
  assert.equal(checksum('A'), '41');
  assert.equal(checksum('AB'), '03');
  // the NMEA reference sentence
  assert.equal(checksum('GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'), '47');
});

test('a frame and a hello survive encode → parse unchanged', () => {
  const f: ProbeFrame = { seq: 65535, ms: 4294967295, analog: [0, 1, 511, 512, 1022, 1023], dmask: 0xfff };
  const line = encodeFrame(f);
  assert.equal(line, '$ZPF,65535,4294967295,0,1,511,512,1022,1023,FFF*' + checksum('ZPF,65535,4294967295,0,1,511,512,1022,1023,FFF') + '\r\n');
  assert.ok(line.length <= 60, `the longest frame is ${line.length} bytes`);
  assert.deepEqual(parseLine(line), { kind: 'frame', frame: f });
  assert.deepEqual(parseLine(encodeHello(HELLO)), { kind: 'hello', hello: HELLO });
});

test('damaged and foreign lines are told apart, never read as data', () => {
  const good = encodeFrame(frame(7, [2.5]));
  assert.equal(parseLine(good.replace('ZPF,7', 'ZPF,8')).kind, 'bad', 'a changed byte fails the checksum');
  assert.equal(parseLine(good.slice(0, 20)).kind, 'bad', 'a cut line has no checksum');
  assert.equal(parseLine('hello from another sketch').kind, 'other');
  assert.equal(parseLine('').kind, 'other');
  const seal = (body: string) => `$${body}*${checksum(body)}`;
  assert.equal(parseLine(seal('ZPF,1,2,3')).kind, 'bad', 'too few fields');
  assert.equal(parseLine(seal('ZPF,1,2,0,0,0,0,0,-5,0')).kind, 'bad', 'a negative count');
  assert.equal(parseLine(seal('ZPF,70000,2,0,0,0,0,0,0,0')).kind, 'bad', 'a sequence number past 16 bits');
  assert.equal(parseLine(seal('ZPF,1,2,0,0,0,0,0,0,XYZ')).kind, 'bad', 'a mask that is not hex');
  assert.equal(parseLine(seal('ZPX,1')).kind, 'bad', 'an unknown message');
  const v2 = parseLine(seal('ZPH,2,future/2.0,5000,100,10'));
  assert.equal(v2.kind, 'bad');
  assert.match(v2.kind === 'bad' ? v2.reason : '', /protocol 2 is not supported/);
  assert.equal(parseLine(seal('ZPH,1,x,90000,100,10')).kind, 'bad', 'an impossible reference');
});

test('the decoder reassembles lines from arbitrary chunks', () => {
  const stream = encodeHello(HELLO) + [0, 1, 2, 3, 4].map((i) => encodeFrame(frame(i, [i]))).join('');
  for (const size of [1, 2, 7, 13, 64, 1000]) {
    const d = new ProbeDecoder();
    const events = [];
    for (let i = 0; i < stream.length; i += size) events.push(...d.push(stream.slice(i, i + size)));
    assert.equal(events.filter((e) => e.kind === 'hello').length, 1, `chunk ${size}: one hello`);
    assert.deepEqual(events.filter((e) => e.kind === 'frame').map((e) => (e.kind === 'frame' ? e.frame.seq : -1)), [0, 1, 2, 3, 4], `chunk ${size}`);
    assert.equal(d.frames, 5);
    assert.equal(d.bad + d.dropped, 0);
  }
});

test('the decoder counts corrupt lines and the frames the sequence says are missing', () => {
  const d = new ProbeDecoder();
  d.push(encodeFrame(frame(10)));
  d.push(encodeFrame(frame(11)).replace(',11,', ',12,'));   // corrupt: checksum no longer holds
  d.push(encodeFrame(frame(14)));                            // 11, 12, 13 never arrived intact
  assert.equal(d.frames, 2);
  assert.equal(d.bad, 1);
  assert.equal(d.dropped, 3);

  const wrap = new ProbeDecoder();
  wrap.push(encodeFrame(frame(65535)) + encodeFrame(frame(0)) + encodeFrame(frame(1)));
  assert.equal(wrap.dropped, 0, 'wrapping from 65535 to 0 is not a loss');

  const reboot = new ProbeDecoder();
  reboot.push(encodeFrame(frame(40000)) + encodeHello(HELLO) + encodeFrame(frame(0)));
  assert.equal(reboot.dropped, 0, 'a hello restarts the count');
  const silent = new ProbeDecoder();
  silent.push(encodeFrame(frame(40000)) + encodeFrame(frame(3)));
  assert.equal(silent.dropped, 0, 'a jump backwards is a restart, not 25 000 lost frames');
});

test('a line with no end is discarded and the stream recovers', () => {
  const d = new ProbeDecoder();
  const events = d.push('x'.repeat(5000));
  assert.equal(events.length, 0);
  d.push('y'.repeat(300) + '\n');
  assert.equal(d.bad, 1, 'the runaway line counts once');
  const after = d.push(encodeFrame(frame(1)));
  assert.equal(after.length, 1);
  assert.equal(after[0].kind, 'frame');
});

// ── volts and the rolling summary ─────────────────────────────────────────────

test('counts become volts against the reference the probe reports', () => {
  assert.equal(countsToVolts(0, 5000, 10), 0);
  assert.equal(countsToVolts(1023, 5000, 10), 5);
  assert.ok(Math.abs(countsToVolts(512, 4700, 10) - 2.3523) < 1e-3, 'a Nano on USB sits near 4.7 V');
  assert.ok(Math.abs(countsToVolts(2048, 3300, 12) - 1.6504) < 1e-3);
});

test('summarise: mean, min and max per analog lead; level and toggling per digital lead', () => {
  const s = summarise([frame(0, [1.0], 0b01), frame(1, [2.0], 0b11), frame(2, [3.0], 0b01)], HELLO)!;
  assert.ok(Math.abs(s.analog.A0.volts - 2.0) < 0.01);
  assert.ok(Math.abs(s.analog.A0.min - 1.0) < 0.01 && Math.abs(s.analog.A0.max - 3.0) < 0.01);
  assert.deepEqual(s.digital.D2, { high: true, toggling: false });
  assert.deepEqual(s.digital.D3, { high: false, toggling: true });
  assert.deepEqual(s.digital.D13, { high: false, toggling: false });
  assert.equal(s.vref, 5);
  assert.equal(summarise([], HELLO), null);
});

test('the session is waiting until a hello, live while frames flow, stale when they stop', () => {
  const s = new ProbeSession();
  assert.equal(s.snapshot(0).status, 'waiting');
  s.feed(encodeFrame(frame(0, [2.5])), 10);
  const early = s.snapshot(10);
  assert.equal(early.status, 'waiting', 'counts are not volts before the probe says its reference');
  assert.equal(early.summary, null);

  s.feed(encodeHello(HELLO), 20);
  s.feed(encodeFrame(frame(1, [2.5])), 20);
  const live = s.snapshot(30);
  assert.equal(live.status, 'live');
  assert.ok(Math.abs(live.summary!.analog.A0.volts - 2.5) < 0.01);

  assert.equal(s.snapshot(20 + PROBE_STALE_MS + 1).status, 'stale');
  assert.equal(s.snapshot(20 + PROBE_STALE_MS + 1).summary, null, 'a stale probe has no reading to compare');

  // the window forgets: an old 0 V frame does not drag down a new 5 V mean
  const w = new ProbeSession();
  w.feed(encodeHello(HELLO) + encodeFrame(frame(0, [0])), 0);
  w.feed(encodeFrame(frame(1, [5])), PROBE_WINDOW_MS + 100);
  assert.ok(Math.abs(w.snapshot(PROBE_WINDOW_MS + 100).summary!.analog.A0.volts - 5) < 0.01);
});

test('the session counts what is not a probe message, and records on request', () => {
  const s = new ProbeSession();
  s.feed('Hello from another sketch\r\n' + encodeHello(HELLO) + encodeFrame(frame(0)), 0);
  assert.equal(s.snapshot(0).foreign, 1);
  assert.equal(s.snapshot(0).recorded, 0);
  s.setRecording(true);
  s.feed(encodeFrame(frame(1)) + encodeFrame(frame(2)), 10);
  s.setRecording(false);
  s.feed(encodeFrame(frame(3)), 20);
  assert.deepEqual(s.recordedFrames().map((f) => f.seq), [1, 2]);
  s.setRecording(true);
  assert.equal(s.snapshot(20).recorded, 0, 'a new recording starts empty');
});

// ── the lead map ─────────────────────────────────────────────────────────────

test('suggestMap puts each lead on the net of the controller pin with its name', () => {
  assert.deepEqual(suggestMap(divider), { D7: 'n-vcc', A0: 'n-mid', D2: 'n-gnd' });
  assert.deepEqual(suggestMap({ components: divider.components!.filter((c) => c.id !== 'u'), nets: divider.nets }), {}, 'no controller, no guess');
});

test('cleanMap forgets leads whose net is gone', () => {
  assert.deepEqual(cleanMap({ A0: 'n-mid', A1: 'deleted', Z9: 'n-mid' }, divider), { A0: 'n-mid' });
});

// ── compare ──────────────────────────────────────────────────────────────────

const summaryOf = (volts: number[], dmask = 0) => summarise([frame(0, volts, dmask), frame(1, volts, dmask)], HELLO);
const row = (rows: ReturnType<typeof compareProbe>, ch: string) => rows.find((r) => r.channel === ch)!;

test('a board that behaves as designed matches the solver on every mapped lead', () => {
  const predicted = solved(divider);
  assert.ok(Math.abs(predicted.MID - 2.5) < 1e-6, 'the solver puts MID at 2.5 V');
  const map = suggestMap(divider);
  // D7 on VCC reads high (bit 5), D2 on GND reads low (bit 0)
  const rows = compareProbe(divider, map, summaryOf([2.52], 1 << 5), predicted);
  assert.equal(rows.length, PROBE_CHANNELS.length);
  assert.equal(row(rows, 'A0').status, 'match');
  assert.equal(row(rows, 'A0').measured, '2.52 V');
  assert.equal(row(rows, 'A0').predicted, '2.50 V');
  assert.equal(row(rows, 'D7').status, 'match');
  assert.equal(row(rows, 'D7').predicted, 'HIGH');
  assert.equal(row(rows, 'D7').predictedVolts, 5);
  assert.equal(row(rows, 'D7').measured, 'HIGH');
  assert.equal(row(rows, 'D2').status, 'match');
  assert.equal(row(rows, 'A1').status, 'unmapped');
  assert.deepEqual(tallyCompare(rows), { mapped: 3, match: 3, diverges: 0, unsafe: 0 });
});

test('the tolerance is ±(0.10 V + 5 %)', () => {
  assert.ok(Math.abs(toleranceFor(2.5) - 0.225) < 1e-9);
  const predicted = solved(divider);
  const map = { A0: 'n-mid' };
  assert.equal(row(compareProbe(divider, map, summaryOf([2.72]), predicted), 'A0').status, 'match', '0.22 V off is inside');
  assert.equal(row(compareProbe(divider, map, summaryOf([2.74]), predicted), 'A0').status, 'diverges', '0.24 V off is outside');
});

test('a divergence says what the reading suggests', () => {
  const predicted = solved(divider);
  const map = { A0: 'n-mid', D7: 'n-vcc' };
  const open = row(compareProbe(divider, map, summaryOf([0.0], 1 << 5), predicted), 'A0');
  assert.equal(open.status, 'diverges');
  assert.match(open.note, /Reads 0 V/);
  assert.ok(Math.abs(open.delta! + 2.5) < 0.01);

  const railed = row(compareProbe(divider, map, summaryOf([4.99], 1 << 5), predicted), 'A0');
  assert.match(railed.note, /Reads the supply rail/);

  // R2 fitted as 4.7k instead of 10k: 5 · 4.7 / 14.7 = 1.60 V
  const wrongPart = row(compareProbe(divider, map, summaryOf([1.6], 1 << 5), predicted), 'A0');
  assert.equal(wrongPart.status, 'diverges');
  assert.match(wrongPart.note, /36 % below the prediction/);

  const stuckLow = row(compareProbe(divider, map, summaryOf([2.5], 0), predicted), 'D7');
  assert.equal(stuckLow.status, 'diverges');
  assert.match(stuckLow.note, /Reads LOW where HIGH is predicted/);
});

test('what cannot honestly be compared is not called a match or a fault', () => {
  const predicted = solved(divider);
  // a digital lead on a 2.5 V node: between the logic thresholds
  const mid = row(compareProbe(divider, { D4: 'n-mid' }, summaryOf([]), predicted), 'D4');
  assert.equal(mid.status, 'no-prediction');
  assert.match(mid.note, /between the logic thresholds/);

  // a line that toggled inside the window
  const toggling = summarise([frame(0, [], 0), frame(1, [], 1 << 5)], HELLO);
  assert.equal(row(compareProbe(divider, { D7: 'n-vcc' }, toggling, predicted), 'D7').status, 'changing');

  // an analog signal that swings: the average is compared, and the row says so
  const swinging = summarise([frame(0, [0]), frame(1, [5])], HELLO);
  const pwm = row(compareProbe(divider, { A0: 'n-mid' }, swinging, predicted), 'A0');
  assert.equal(pwm.status, 'match');
  assert.match(pwm.note, /average is compared/);

  // no solve to compare against, and no frames
  assert.equal(row(compareProbe(divider, { A0: 'n-mid' }, summaryOf([2.5]), null), 'A0').status, 'no-prediction');
  assert.equal(row(compareProbe(divider, { A0: 'n-mid' }, summaryOf([2.5]), null), 'A0').measured, '2.50 V', 'the reading still shows');
  assert.equal(row(compareProbe(divider, { A0: 'n-mid' }, null, predicted), 'A0').status, 'no-signal');
  assert.equal(row(compareProbe(divider, { A0: 'n-mid' }, null, predicted), 'A0').predicted, '2.50 V');
});

test('a net the design drives beyond the probe input range is flagged before anything else', () => {
  const twelve: Design = {
    ...divider,
    components: divider.components!.map((c) => (c.id === 'v' ? { ...c, value: '12V' } : c)),
  };
  const predicted = solved(twelve);
  const rows = compareProbe(twelve, { A0: 'n-mid', A1: 'n-vcc' }, summaryOf([5, 5]), predicted);
  assert.equal(row(rows, 'A1').status, 'unsafe');
  assert.match(row(rows, 'A1').note, /12\.00 V.*do not connect/);
  assert.equal(row(rows, 'A0').status, 'unsafe', '6 V on the midpoint is also past the limit');
  assert.equal(tallyCompare(rows).unsafe, 2);
  // and it is flagged with no probe attached at all
  assert.equal(row(compareProbe(twelve, { A1: 'n-vcc' }, null, predicted), 'A1').status, 'unsafe');
});

// ── recording ───────────────────────────────────────────────────────────────

test('recordingCsv: one row per frame, volts and levels, columns named by net', () => {
  const csv = recordingCsv([frame(0, [2.5], 0b1), frame(1, [2.6], 0)], HELLO, divider, { A0: 'n-mid', D2: 'n-gnd' });
  const lines = csv.trimEnd().split('\n');
  assert.match(lines[0], /^# zap-probe\/1\.0, reference 5\.000 V, 100 frames\/s, 10-bit ADC$/);
  const head = lines[1].split(',');
  assert.equal(head.length, 2 + PROBE_CHANNELS.length);
  assert.equal(head[2], 'A0 (MID) [V]');
  assert.equal(head[3], 'A1 [V]');
  assert.equal(head[8], 'D2 (GND)');
  assert.equal(lines.length, 4);
  const first = lines[2].split(',');
  assert.equal(first[0], '0');
  assert.ok(Math.abs(Number(first[2]) - 2.5) < 0.01);
  assert.equal(first[8], '1');
  assert.equal(lines[3].split(',')[8], '0');
});
