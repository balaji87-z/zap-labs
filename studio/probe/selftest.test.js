'use strict';
// The probe self-test (studio/probe/selftest.js): what it concludes from a
// healthy stream, a lossy one, a board without the firmware, leads that read
// wrong and a reference that is off; what it asks of the probe's fast capture
// and concludes from the answer — and the command itself, on a replayed
// capture and against a pseudo-terminal with a stand-in probe behind it.
// Run: node --test studio/probe/selftest.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const { parseArgs, parseExpect, parseLoopback, evaluate, evaluateBurst, evaluateLoopback, exerciseFast, attach } = require('./selftest');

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
  assert.deepEqual(o, { port: '/dev/cu.usbmodem1', stdin: false, seconds: 10, vcc: 4.93, expect: [{ lead: 'A0', volts: 3.3 }, { lead: 'D7', high: true }], burst: 'A0', loopback: null, help: false });
  assert.deepEqual(parseArgs(['--burst', 'a3', '--loopback', 'a2=d8']), { port: null, stdin: false, seconds: 5, vcc: null, expect: [], burst: 'A3', loopback: { lead: 'A2', drive: 'D8' }, help: false });
  assert.deepEqual(parseLoopback('A5=D13'), { lead: 'A5', drive: 'D13' });
  for (const bad of ['A2', 'D8=A2', 'A6=D8', 'A2=D1', 'A2=D14', '']) assert.throws(() => parseLoopback(bad), /--loopback takes/, bad);
  assert.throws(() => parseArgs(['--burst', 'D7']), /--burst takes an analog lead, A0 to A5, not "D7"/);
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
  assert.match(good.stdout, /\n {6}Fast capture not exercised: a replayed capture cannot be asked for one\.\n\nAll checks passed\.\n$/);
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

// ── the fast capture ─────────────────────────────────────────────────────────

const CAPS = { maxSamples: 512, rate: 71428, bits: 10 };
const HELLO_FAST = { ...HELLO, firmware: 'zap-probe/1.1', burst: CAPS };
const steady = (volts, n = 512, more = {}) => ({
  id: 1, status: 0, channel: 0, samples: n, pin: 0, idle: 0, first: 0, flipAt: 0, elapsedUs: n * 14, bits: 10,
  data: Array.from({ length: n }, (_, i) => counts(volts) + (i % 3) - 1), ...more,
});
const edge = (at = 16, n = 64) => ({
  id: 2, status: 0, channel: 2, samples: n, pin: 8, idle: 0, first: 0, flipAt: 16, elapsedUs: n * 14, bits: 10,
  data: Array.from({ length: n }, (_, i) => (i < at ? i % 2 : 1022 + (i % 2))),
});

test('a fast capture of a steady lead: whole, at the stated rate, and as accurate as the datasheet allows', async () => {
  const probe = await probeModule();
  let r = evaluateBurst(probe, { hello: HELLO_FAST, burst: steady(3.3), lead: 'A0', streamVolts: 3.301, expectVolts: 3.3 });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.lines[0], 'PASS  Fast capture: 512 samples of A0 arrived whole.');
  assert.equal(r.lines[1], 'PASS  Fast capture rate by the probe\u2019s timer: 71,429 samples/s (it says 71,428).');
  assert.match(r.lines[2], /^ {6}A0 in the capture: 3\.(299|30\d) V, moved 2 counts \(10 mV\)\.$/);
  assert.match(r.lines[3], /^PASS {2}A0 is steady at capture speed: it moved 2 counts\.$/);
  assert.match(r.lines[4], /^PASS {2}A0 reads [+\u2212]\d mV in the capture against the stream \(\d\.\d counts; the converter runs eight times faster there and the datasheet allows 4\.5\)\.$/);

  // a lead clipped to nothing in particular is reported, not judged
  r = evaluateBurst(probe, { hello: HELLO_FAST, burst: steady(1.7), lead: 'A3' });
  assert.equal(r.ok, true);
  assert.match(r.lines[3], /^ {6}Clip A3 to a known voltage and pass it as --expect A3=\u2026 to check the converter at capture speed\.$/);

  // a probe whose capture takes 16 µs a sample is not sampling at the rate it states
  r = evaluateBurst(probe, { hello: HELLO_FAST, burst: steady(3.3, 512, { elapsedUs: 512 * 16 }), lead: 'A0' });
  assert.equal(r.ok, false);
  assert.equal(r.lines[1], 'FAIL  Fast capture rate by the probe\u2019s timer: 62,500 samples/s (it says 71,428).');

  // a converter that reads 40 mV low at capture speed, and one that is noisy there
  r = evaluateBurst(probe, { hello: HELLO_FAST, burst: steady(3.26), lead: 'A0', streamVolts: 3.3, expectVolts: 3.3 });
  assert.equal(r.ok, false);
  assert.match(r.lines[4], /^FAIL {2}A0 reads \u22124\d mV in the capture against the stream \(8\.\d counts/);
  const noisy = steady(3.3);
  noisy.data = noisy.data.map((v, i) => v + ((i * 7) % 23) - 11);
  r = evaluateBurst(probe, { hello: HELLO_FAST, burst: noisy, lead: 'A0', streamVolts: 3.3, expectVolts: 3.3 });
  assert.match(r.lines[3], /^FAIL {2}A0 is steady at capture speed: it moved 2\d counts\.$/);
});

test('the loopback: the edge must show at the sample the firmware says follows it', async () => {
  const probe = await probeModule();
  let r = evaluateLoopback(probe, { burst: edge(16), lead: 'A2', drive: 'D8' });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual(r.lines.slice(0, 4), [
    'PASS  Loopback: 64 samples of A2 arrived whole, with D8 driven.',
    'PASS  A2 is at 0 V while D8 is low (at most 1 counts).',
    'PASS  A2 is at the probe\u2019s supply once D8 is high (at least 1022 counts of 1023).',
    'PASS  The edge shows at sample 16, the one the firmware says follows it by about 2 \u00b5s.',
  ]);
  assert.equal(r.lines[4], '      Sample 15: 1 counts. Sample 16: 1022. Sample 17: 1023.');

  // one sample late: the Studio's timing of an ESR would be 14 µs out
  r = evaluateLoopback(probe, { burst: edge(17), lead: 'A2', drive: 'D8' });
  assert.equal(r.ok, false);
  assert.equal(r.lines[3], 'FAIL  The edge shows at sample 17, not at sample 16 where the firmware says it is. The Studio times an ESR from that sample: report this before trusting one.');
  // one early
  assert.match(evaluateLoopback(probe, { burst: edge(15), lead: 'A2', drive: 'D8' }).lines.join('\n'), /FAIL {2}A2 is at 0 V while D8 is low \(at most 1022 counts\)|FAIL {2}The edge shows at sample 15/);

  // no jumper: the analog lead never moves
  const open = edge(16);
  open.data = open.data.map(() => 3);
  r = evaluateLoopback(probe, { burst: open, lead: 'A2', drive: 'D8' });
  assert.equal(r.ok, false);
  assert.match(r.lines[2], /^FAIL {2}A2 is at the probe\u2019s supply once D8 is high \(at least 3 counts of 1023\)\.$/);
  assert.equal(r.lines[3], '      Is there a jumper from D8 to A2, and nothing else on either?');
});

/** A stand-in probe: what it says goes to the self-test, what the self-test sends is answered by `answer`. */
function standIn(probe, answer) {
  const source = new EventEmitter();
  const io = attach(source, probe);
  let seq = 0;
  const say = (text) => source.emit('data', text);
  say(probe.encodeHello(HELLO));
  const frames = setInterval(() => { for (let i = 0; i < 5; i++, seq++) say(probe.encodeFrame({ seq, ms: seq * 10, analog: [counts(3.3), 0, 0, 0, 0, 0], dmask: 0 })); }, 50);
  const sent = [];
  const send = (text) => { sent.push(text); const cmd = probe.parseCommand(text); if (cmd) answer(cmd, say); };
  return { io, send, sent, stop: () => clearInterval(frames) };
}

test('the self-test asks for a capture and a loopback, and says what came back', async (t) => {
  const probe = await probeModule();
  const fw = standIn(probe, (cmd, say) => {
    if (cmd.kind === 'ask') say(probe.encodeHello(HELLO_FAST));
    if (cmd.kind !== 'burst') return;
    const r = cmd.request;
    const burst = r.pin ? { ...edge(16, r.samples), id: r.id, channel: r.channel, pin: r.pin } : { ...steady(3.3, r.samples), id: r.id, channel: r.channel };
    setTimeout(() => say(probe.encodeBurst(burst)), 30);
  });
  t.after(fw.stop);
  const r = await exerciseFast(probe, fw.io, fw.send, { burst: 'A0', loopback: { lead: 'A2', drive: 'D8' }, streamVolts: { A0: 3.3 }, expect: [{ lead: 'A0', volts: 3.3 }] });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.lines[0], 'PASS  The probe has a fast capture: 512 samples at 71,428 samples/s, 10 bits.');
  assert.ok(r.lines.includes('PASS  Fast capture: 512 samples of A0 arrived whole.'));
  assert.ok(r.lines.includes('PASS  Loopback: 64 samples of A2 arrived whole, with D8 driven.'));
  assert.equal(r.lines[r.lines.length - 1], 'PASS  The stream carried on after the capture.');
  const requests = fw.sent.map((s) => probe.parseCommand(s)).filter((c) => c && c.kind === 'burst').map((c) => c.request);
  assert.deepEqual(requests[0], { id: 1, channel: 0, samples: 512, pin: 0, idle: 0, first: 0, restMs: 0, leadUs: 0, flipAt: 0 }, 'the plain capture drives nothing');
  assert.deepEqual(requests[1], { id: 2, channel: 2, samples: 64, pin: 8, idle: 0, first: 0, restMs: 50, leadUs: 0, flipAt: 16 }, 'the loopback drives only the lead that was named');
});

test('firmware without a fast capture, a capture that is damaged, refused or never comes: each fails by name', async (t) => {
  const probe = await probeModule();
  // firmware 1.0 ignores the question
  const old = standIn(probe, () => {});
  t.after(old.stop);
  let r = await exerciseFast(probe, old.io, old.send, {});
  assert.deepEqual(r, { ok: false, lines: ['FAIL  This firmware (zap-probe/1.0) has no fast capture: it did not answer when asked what it can do. Upload the current zap_probe/zap_probe.ino to measure ESR and inductance.'] });
  assert.deepEqual(old.sent, [probe.encodeAsk()], 'and it is asked for nothing more');

  const damaged = standIn(probe, (cmd, say) => {
    if (cmd.kind === 'ask') say(probe.encodeHello(HELLO_FAST));
    if (cmd.kind === 'burst') { const lines = probe.encodeBurst({ ...steady(3.3, cmd.request.samples), id: cmd.request.id }).split(/(?<=\n)/); lines.splice(5, 1); say(lines.join('')); }
  });
  t.after(damaged.stop);
  r = await exerciseFast(probe, damaged.io, damaged.send, {});
  assert.equal(r.ok, false);
  assert.equal(r.lines[1], 'FAIL  The fast capture did not arrive whole: part of the capture was lost on the way.');

  const refusing = standIn(probe, (cmd, say) => {
    if (cmd.kind === 'ask') say(probe.encodeHello(HELLO_FAST));
    if (cmd.kind === 'burst') say(probe.encodeBurstHead({ ...steady(0, 0), id: cmd.request.id, status: probe.BURST_REFUSED, samples: cmd.request.samples }));
  });
  t.after(refusing.stop);
  r = await exerciseFast(probe, refusing.io, refusing.send, {});
  assert.equal(r.lines[1], 'FAIL  The probe refused the fast capture (status 1).');

  // a replayed capture cannot be asked anything
  const replay = standIn(probe, () => {});
  t.after(replay.stop);
  assert.deepEqual(await exerciseFast(probe, replay.io, null, {}), { ok: true, lines: ['      Fast capture not exercised: a replayed capture cannot be asked for one.'] });
  assert.deepEqual((await exerciseFast(probe, replay.io, null, { loopback: { lead: 'A2', drive: 'D8' } })).lines[1], 'FAIL  --loopback needs a probe to ask, not a replayed capture.');
});

// Lines on standard input go to the device; what the device is sent comes back on standard output, in hex.
const PTY = `
import os, pty, sys, threading
master, slave = pty.openpty()
print(os.ttyname(slave), flush=True)
def up():
    while True:
        try:
            data = os.read(master, 1024)
        except OSError:
            return
        if not data:
            return
        print('got ' + data.hex(), flush=True)
threading.Thread(target=up, daemon=True).start()
for line in sys.stdin.buffer:
    os.write(master, line)
`;
const python = process.platform !== 'win32' && spawnSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }).status === 0;

test('the command, on a serial device with a stand-in probe behind it: it listens, asks, captures and reports', { skip: python ? false : 'needs python3 to make a pseudo-terminal' }, async (t) => {
  const probe = await probeModule();
  const pty = spawn('python3', ['-u', '-c', PTY], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => pty.kill());
  let fromPty = '';
  let handled = 0;
  let seq = 0;
  // the stand-in firmware: frames at 100/s by its own clock, and an answer to every command the device is sent
  const say = (text) => pty.stdin.write(text);
  pty.stdout.on('data', (d) => {
    fromPty += d;
    const lines = Buffer.from(fromPty.split('\n').filter((l) => l.startsWith('got ')).map((l) => l.slice(4).trim()).join(''), 'hex').toString('latin1').split('\n').slice(0, -1);
    for (; handled < lines.length; handled++) {
      const cmd = probe.parseCommand(lines[handled]);
      if (!cmd) continue;
      if (cmd.kind === 'ask') say(probe.encodeHello(HELLO_FAST));
      else if (cmd.kind === 'burst') {
        const r = cmd.request;
        say(probe.encodeBurst(r.pin ? { ...edge(16, r.samples), id: r.id, channel: r.channel, pin: r.pin } : { ...steady(3.3, r.samples), id: r.id, channel: r.channel }));
      }
    }
  });
  await new Promise((resolve) => { const iv = setInterval(() => { if (fromPty.includes('\n')) { clearInterval(iv); resolve(); } }, 10); });
  const device = fromPty.split('\n')[0].trim();
  assert.match(device, /^\/dev\//);

  const child = spawn(process.execPath, [path.join(__dirname, 'selftest.js'), '--port', device, '--seconds', '1', '--expect', 'A0=3.3', '--loopback', 'A2=D8'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  say(probe.encodeHello(HELLO));
  const frames = setInterval(() => { for (let i = 0; i < 2; i++, seq++) say(probe.encodeFrame({ seq, ms: seq * 10, analog: [counts(3.3), 0, 0, 0, 0, 0], dmask: 0 })); }, 20);
  t.after(() => clearInterval(frames));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0, out + err);
  assert.match(out, /^Listening to \/dev\/\S+ for 1 s\u2026\nPASS {2}The probe answers: zap-probe\/1\.0/);
  assert.match(out, /PASS {2}A0 reads 3\.(299|30\d) V/);
  assert.match(out, /PASS {2}The probe has a fast capture: 512 samples at 71,428 samples\/s, 10 bits\./);
  assert.match(out, /PASS {2}Fast capture: 512 samples of A0 arrived whole\./);
  assert.match(out, /PASS {2}Fast capture rate by the probe\u2019s timer: 71,429 samples\/s \(it says 71,428\)\./);
  assert.match(out, /PASS {2}A0 reads [+\u2212]\d mV in the capture against the stream/);
  assert.match(out, /PASS {2}The edge shows at sample 16/);
  assert.match(out, /PASS {2}The stream carried on after the capture\.\n\nAll checks passed\.\n$/);
  assert.doesNotMatch(out, /FAIL/);
});
