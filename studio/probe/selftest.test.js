'use strict';
// The probe self-test (studio/probe/selftest.js): what it concludes from a
// healthy stream, a lossy one, a board without the firmware, leads that read
// wrong and a reference that is off — and the command itself on a capture.
// Run: node --test studio/probe/selftest.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs, parseExpect, evaluate } = require('./selftest');

const probeModule = () => import('../app/src/canvas/probe.ts');
const HELLO = { proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 };
const counts = (v) => Math.round((v / 5) * 1023);

/** Decodes a stream the way the command does. `skip` lists sequence numbers that never arrive. */
async function heard({ n = 300, volts = [3.3, 0], dmask = 1 << 5, skip = [], hello = HELLO, extra = '' } = {}) {
  const probe = await probeModule();
  const decoder = new probe.ProbeDecoder();
  let text = hello ? probe.encodeHello(hello) : '';
  for (let seq = 0; seq < n; seq++) {
    if (skip.includes(seq)) continue;
    text += probe.encodeFrame({ seq, ms: seq * 10, analog: [0, 1, 2, 3, 4, 5].map((i) => counts(volts[i] || 0) + (seq % 2)), dmask });
  }
  text += extra;
  const state = { decoder, hello: null, frames: [], foreign: 0, arrivals: [0, 40, 85, 130], elapsedMs: n * 10 };
  for (const ev of decoder.push(text)) {
    if (ev.kind === 'hello') state.hello = ev.hello;
    else if (ev.kind === 'frame') state.frames.push(ev.frame);
    else if (ev.kind === 'other') state.foreign++;
  }
  return { probe, state };
}
const line = (lines, re) => lines.find((l) => re.test(l)) || '';

test('options: seconds, the measured supply, and what each lead should read', () => {
  const o = parseArgs(['--port', '/dev/cu.usbmodem1', '--seconds', '10', '--vcc', '4.93', '--expect', 'a0=3.3', '--expect', 'D7=HIGH']);
  assert.deepEqual(o, { port: '/dev/cu.usbmodem1', stdin: false, seconds: 10, vcc: 4.93, expect: [{ lead: 'A0', volts: 3.3 }, { lead: 'D7', high: true }], help: false });
  assert.deepEqual(parseExpect('D13=low'), { lead: 'D13', high: false });
  assert.deepEqual(parseExpect('A5=0'), { lead: 'A5', volts: 0 });
  for (const bad of ['A6=1', 'D1=high', 'D14=low', 'A0=high', 'D7=3.3', 'A0', '']) assert.throws(() => parseExpect(bad), /--expect takes/, bad);
  assert.throws(() => parseArgs(['--seconds', '0']), /--seconds/);
  assert.throws(() => parseArgs(['--vcc', '12']), /--vcc/);
  assert.throws(() => parseArgs(['--fast']), /unknown option --fast/);
});

test('a healthy probe passes every check and reports each lead', async () => {
  const { probe, state } = await heard();
  const { ok, lines } = evaluate(probe, { ...state, vcc: 5.0, expect: [{ lead: 'A0', volts: 3.3 }, { lead: 'A1', volts: 0 }, { lead: 'D7', high: true }, { lead: 'D2', high: false }] });
  assert.equal(ok, true, lines.join('\n'));
  assert.match(lines[0], /^PASS {2}The probe answers: zap-probe\/1\.0, protocol 1, 10-bit ADC, 100 frames\/s, reference 5\.000 V\.$/);
  assert.match(line(lines, /Frame rate/), /^PASS {2}Frame rate by the probe\u2019s clock: 100\.0 frames\/s \(it says 100\)\.$/);
  assert.match(line(lines, /Longest wait/), /Longest wait between deliveries: 45 ms/);
  assert.match(line(lines, /damaged/), /^PASS {2}300 frames, 0 damaged, 0 lost \(0\.00 %\)\.$/);
  assert.match(line(lines, /^ {6} {2}A0/), /A0 {2}3\.30\d V {3}moved 5 mV \(1 counts\)/);
  assert.match(line(lines, /Digital leads/), /D2\u2026D13: 000001000000 /);
  assert.match(line(lines, /A0 reads/), /^PASS {2}A0 reads 3\.30\d V against the 3\.300 V you expect: [+\u2212]\d mV \(the Studio allows \u00b1265 mV\)\.$/);
  assert.match(line(lines, /A0 is steady/), /^PASS/);
  assert.match(line(lines, /D7 reads/), /^PASS {2}D7 reads HIGH against the HIGH you expect\.$/);
  assert.match(line(lines, /Reference:/), /^PASS {2}Reference: the probe reports 5\.000 V, your meter says 5\.000 V \(\+0\.0 %\)\.$/);
  assert.equal(lines.filter((l) => /^FAIL/.test(l)).length, 0);
  assert.equal(line(lines, /To calibrate/), '', 'a reference that is right needs no calibration advice');
});

test('without a meter reading the reference is said to be unchecked, not passed', async () => {
  const { probe, state } = await heard();
  const { ok, lines } = evaluate(probe, state);
  assert.equal(ok, true);
  assert.equal(line(lines, /Reference:/), '');
  assert.match(line(lines, /Reference not checked/), /pass it as --vcc/);
});

test('lost and damaged frames, wrong readings and a reference that is off each fail by name', async () => {
  const lossy = await heard({ skip: [10, 11, 12, 50, 51, 52, 53, 54, 200, 201] });
  let r = evaluate(lossy.probe, lossy.state);
  assert.equal(r.ok, false);
  assert.match(line(r.lines, /damaged/), /^FAIL {2}290 frames, 0 damaged, 10 lost \(3\.33 %\)\.$/);
  assert.match(line(r.lines, /Frame rate/), /^PASS .*100\.0 frames\/s/, 'the rate counts the frames the probe sent, not only the ones that arrived');

  const wrong = await heard({ volts: [2.5, 0], dmask: 0 });
  r = evaluate(wrong.probe, { ...wrong.state, expect: [{ lead: 'A0', volts: 3.3 }, { lead: 'D7', high: true }] });
  assert.equal(r.ok, false);
  assert.match(line(r.lines, /A0 reads/), /^FAIL {2}A0 reads 2\.50\d V against the 3\.300 V you expect: \u2212(79\d|80\d) mV/);
  assert.match(line(r.lines, /D7 reads/), /^FAIL {2}D7 reads LOW against the HIGH you expect\.$/);

  // the bandgap of this chip is 4 % above nominal: the probe under-reports its supply
  const off = await heard({ hello: { ...HELLO, vrefMv: 4800 } });
  r = evaluate(off.probe, { ...off.state, vcc: 5.0 });
  assert.equal(r.ok, false);
  assert.match(line(r.lines, /Reference:/), /^FAIL {2}Reference: the probe reports 4\.800 V, your meter says 5\.000 V \(\u22124\.0 %\)\.$/);
  assert.match(line(r.lines, /To calibrate/), /set BANDGAP_MV in zap_probe\.ino to 1146 \(it ships as 1100/);

  const slow = await heard();
  slow.state.frames.forEach((f, i) => { f.ms = i * 12; });       // the probe's clock says 83 frames/s
  r = evaluate(slow.probe, slow.state);
  assert.match(line(r.lines, /Frame rate/), /^FAIL {2}Frame rate by the probe\u2019s clock: 83\.3 frames\/s \(it says 100\)\.$/);
});

test('a port with no probe on it says which kind of nothing arrived', async () => {
  const sketch = await heard({ hello: null, n: 0, extra: 'Hello from blink\r\nLED on\r\n' });
  let r = evaluate(sketch.probe, sketch.state);
  assert.deepEqual(r, { ok: false, lines: ['FAIL  No probe on this port: 2 lines arrived that are not the probe protocol. Upload zap_probe/zap_probe.ino to the board.'] });

  const silent = await heard({ hello: null, n: 0 });
  r = evaluate(silent.probe, silent.state);
  assert.deepEqual(r.lines, ['FAIL  Nothing arrived. Check the cable and that this is the probe\u2019s port.']);

  const garbled = await heard({ hello: null, n: 0, extra: '$ZPF,1,2,3*00\r\n$ZPH,1,x*00\r\n' });
  r = evaluate(garbled.probe, garbled.state);
  assert.match(r.lines[0], /^FAIL {2}Bytes arrived but none of them decoded \(2 damaged lines\)\. Check the port speed is 115200 baud\.$/);

  const started = await heard({ n: 1 });
  r = evaluate(started.probe, started.state);
  assert.equal(r.ok, false);
  assert.match(r.lines[1], /^FAIL {2}Only 1 frame arrived in/);
});

test('the command reads a capture from standard input and exits by its verdict', async () => {
  const probe = await probeModule();
  let capture = probe.encodeHello(HELLO);
  for (let seq = 0; seq < 200; seq++) capture += probe.encodeFrame({ seq, ms: seq * 10, analog: [counts(3.3), 0, 0, 0, 0, 0], dmask: 0 });
  const run = (args, input) => spawnSync(process.execPath, [path.join(__dirname, 'selftest.js'), '--stdin', ...args], { input, encoding: 'utf8' });

  const good = run(['--expect', 'A0=3.3'], capture);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /^Listening to standard input for 5 s\u2026\nPASS {2}The probe answers/);
  assert.match(good.stdout, /PASS {2}A0 reads 3\.(299|30\d) V/);
  assert.match(good.stdout, /All checks passed\.\n$/);
  assert.doesNotMatch(good.stdout, /Longest wait|this computer/, 'a replayed capture has no delivery timing to report');

  const bad = run(['--expect', 'A0=1.0'], capture);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FAIL {2}A0 reads 3\.(299|30\d) V against the 1\.000 V you expect/);
  assert.match(bad.stdout, /Some checks failed\.\n$/);

  const usage = run(['--expect', 'A9=1'], capture);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^selftest: --expect takes A0=3\.3 \(volts\) or D7=high, not "A9=1"\n$/);

  const help = spawnSync(process.execPath, [path.join(__dirname, 'selftest.js'), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^ZapLabs probe self-test/);
  assert.match(help.stdout, /Exit code 0 when every check passed/);
});
