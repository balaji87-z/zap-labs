#!/usr/bin/env node
'use strict';
// ZapLabs probe self-test — the first thing to run with a real board on the
// bench, before the browser is involved. It listens to the probe for a few
// seconds with the Studio's own decoder and says, line by line, what is
// working: the firmware answering, the frame rate, the bytes lost on the way,
// how steady each lead is, and whether leads you clipped to known voltages
// read what they should. Then it asks the probe for a fast capture, which
// drives nothing, and checks it arrives whole at the rate the firmware states.
//
//   node studio/probe/selftest.js                         the one USB serial port found, 5 s
//   node studio/probe/selftest.js --port /dev/cu.usbmodem1101 --seconds 10
//   node studio/probe/selftest.js --vcc 4.93              the probe's 5V pin, by multimeter
//   node studio/probe/selftest.js --expect A0=3.3 --expect A1=0 --expect D7=high
//   node studio/probe/selftest.js --burst A3              the lead the fast capture reads (A0 unless given)
//   node studio/probe/selftest.js --loopback A2=D8        a jumper from D8 to A2 and nothing else: the probe
//                                                         drives D8 and must see the edge where it says it is
//   node studio/probe/selftest.js --stdin                 read a capture instead of a port
//
// Exit code 0 when every check passed, 1 when one failed, 2 when it could not run.
// No dependencies. macOS and Linux.
const fs = require('fs');
const { candidatePorts, openSerial } = require('./relay');

const BANDGAP_MV = 1100;          // the sketch's default (zap_probe.ino)

function parseArgs(argv) {
  const o = { port: null, stdin: false, seconds: 5, vcc: null, expect: [], burst: 'A0', loopback: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = argv[++i];
    else if (a === '--stdin') o.stdin = true;
    else if (a === '--seconds') o.seconds = Number(argv[++i]);
    else if (a === '--vcc') o.vcc = Number(argv[++i]);
    else if (a === '--expect') o.expect.push(parseExpect(argv[++i]));
    else if (a === '--burst') o.burst = parseAnalog(argv[++i], '--burst takes an analog lead, A0 to A5');
    else if (a === '--loopback') o.loopback = parseLoopback(argv[++i]);
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!(o.seconds > 0 && o.seconds <= 600)) throw new Error('--seconds takes a number from 1 to 600');
  if (o.vcc !== null && !(o.vcc > 2.5 && o.vcc < 6)) throw new Error('--vcc takes the measured supply in volts, such as 4.93');
  return o;
}

function parseAnalog(text, complaint) {
  const m = String(text || '').match(/^A[0-5]$/i);
  if (!m) throw new Error(`${complaint}, not "${text}"`);
  return m[0].toUpperCase();
}

/** "A2=D8" → the analog lead a jumper joins to the digital lead the probe will drive. */
function parseLoopback(text) {
  const m = String(text || '').match(/^(A[0-5])=(D(?:[2-9]|1[0-3]))$/i);
  if (!m) throw new Error(`--loopback takes an analog lead and the digital lead jumpered to it, such as A2=D8, not "${text}"`);
  return { lead: m[1].toUpperCase(), drive: m[2].toUpperCase() };
}

/** "A0=3.3" or "D7=high" → what that lead should read. */
function parseExpect(text) {
  const m = String(text || '').match(/^(A[0-5])=(-?\d+(?:\.\d+)?)$/i) || String(text || '').match(/^(D(?:[2-9]|1[0-3]))=(high|low)$/i);
  if (!m) throw new Error(`--expect takes A0=3.3 (volts) or D7=high, not "${text}"`);
  const lead = m[1].toUpperCase();
  return lead[0] === 'A' ? { lead, volts: Number(m[2]) } : { lead, high: m[2].toLowerCase() === 'high' };
}

/**
 * What a stretch of the probe's output says. `arrivals` is the wall-clock
 * time (ms) each chunk of bytes arrived; `elapsedMs` is how long was listened.
 * Returns the report lines and whether every check passed.
 */
function evaluate(probe, { decoder, hello, frames, foreign, arrivals, elapsedMs, vcc = null, expect = [] }) {
  const lines = [];
  let ok = true;
  const check = (pass, text) => { if (!pass) ok = false; lines.push(`${pass ? 'PASS' : 'FAIL'}  ${text}`); };
  const info = (text) => lines.push(`      ${text}`);

  if (!hello) {
    check(false, foreign
      ? `No probe on this port: ${foreign} line${foreign === 1 ? '' : 's'} arrived that are not the probe protocol. Upload zap_probe/zap_probe.ino to the board.`
      : decoder.bad
        ? `Bytes arrived but none of them decoded (${decoder.bad} damaged lines). Check the port speed is ${probe.PROBE_BAUD} baud.`
        : 'Nothing arrived. Check the cable and that this is the probe\u2019s port.');
    return { ok, lines };
  }
  check(true, `The probe answers: ${hello.firmware}, protocol ${hello.proto}, ${hello.adcBits}-bit ADC, ${hello.hz} frames/s, reference ${(hello.vrefMv / 1000).toFixed(3)} V.`);

  if (frames.length < 2) {
    check(false, `Only ${frames.length} frame${frames.length === 1 ? '' : 's'} arrived in ${(elapsedMs / 1000).toFixed(1)} s.`);
    return { ok, lines };
  }

  // the rate by the probe's own clock, which is what the timing of a recording rests on
  const span = frames[frames.length - 1].ms - frames[0].ms;
  const sent = frames.length - 1 + decoder.dropped;
  const rate = span > 0 ? (sent * 1000) / span : NaN;
  check(Math.abs(rate / hello.hz - 1) <= 0.02, `Frame rate by the probe\u2019s clock: ${rate.toFixed(1)} frames/s (it says ${hello.hz}).`);
  if (arrivals.length > 1) {
    info(`By this computer\u2019s clock ${((frames.length * 1000) / elapsedMs).toFixed(1)} frames/s arrived over ${(elapsedMs / 1000).toFixed(1)} s.`);
    let gap = 0;
    for (let i = 1; i < arrivals.length; i++) gap = Math.max(gap, arrivals[i] - arrivals[i - 1]);
    info(`Longest wait between deliveries: ${gap.toFixed(0)} ms. The Studio averages over 500 ms, so anything well under that is fine.`);
  }

  const total = frames.length + decoder.dropped + decoder.bad;
  const lossShare = (decoder.dropped + decoder.bad) / Math.max(1, total);
  check(lossShare <= 0.01, `${frames.length} frames, ${decoder.bad} damaged, ${decoder.dropped} lost (${(lossShare * 100).toFixed(2)} %).`);

  const sum = probe.summarise(frames, hello);
  const lsbMv = probe.countsToVolts(1, hello.vrefMv, hello.adcBits) * 1000;
  info('Analog leads (mean, and how far each moved while listening):');
  for (const ch of probe.PROBE_ANALOG) {
    const a = sum.analog[ch];
    info(`  ${ch}  ${a.volts.toFixed(3)} V   moved ${((a.max - a.min) * 1000).toFixed(0)} mV (${Math.round(((a.max - a.min) * 1000) / lsbMv)} counts)`);
  }
  info(`Digital leads D2\u2026D13: ${probe.PROBE_DIGITAL.map((ch) => (sum.digital[ch].toggling ? '~' : sum.digital[ch].high ? '1' : '0')).join('')}   (1 high, 0 low, ~ changing)`);
  info('A lead that is clipped to nothing floats: it may read anything, and move.');

  for (const e of expect) {
    if ('volts' in e) {
      const a = sum.analog[e.lead];
      const tol = probe.toleranceFor(e.volts);
      const off = a.volts - e.volts;
      check(Math.abs(off) <= tol, `${e.lead} reads ${a.volts.toFixed(3)} V against the ${e.volts.toFixed(3)} V you expect: ${off >= 0 ? '+' : '\u2212'}${Math.abs(off * 1000).toFixed(0)} mV (the Studio allows \u00b1${(tol * 1000).toFixed(0)} mV).`);
      // a known voltage held still is the test of the converter itself
      check(a.max - a.min <= 0.03, `${e.lead} is steady: it moved ${((a.max - a.min) * 1000).toFixed(0)} mV.`);
    } else {
      const d = sum.digital[e.lead];
      check(!d.toggling && d.high === e.high, `${e.lead} reads ${d.toggling ? 'changing' : d.high ? 'HIGH' : 'LOW'} against the ${e.high ? 'HIGH' : 'LOW'} you expect.`);
    }
  }

  if (vcc !== null) {
    const reported = hello.vrefMv / 1000;
    const err = reported / vcc - 1;
    check(Math.abs(err) <= 0.02, `Reference: the probe reports ${reported.toFixed(3)} V, your meter says ${vcc.toFixed(3)} V (${err >= 0 ? '+' : '\u2212'}${Math.abs(err * 100).toFixed(1)} %).`);
    if (Math.abs(err) > 0.005) {
      info(`Every voltage the probe reports is off by that much. To calibrate: set BANDGAP_MV in zap_probe.ino to ${Math.round(BANDGAP_MV * (vcc / reported))} (it ships as ${BANDGAP_MV}; this assumes it has not been changed) and upload again.`);
    }
  } else {
    info('Reference not checked. Measure the probe\u2019s 5V pin with a multimeter and pass it as --vcc to check it.');
  }
  return { ok, lines };
}

const LOOPBACK_SAMPLES = 64;
const LOOPBACK_FLIP = 16;

/**
 * What a fast capture of a steady lead says. `streamVolts` is what the same
 * lead read in the 100 frames/s stream; `expectVolts` what it was said to be
 * clipped to, when it was.
 */
function evaluateBurst(probe, { hello, burst, lead, streamVolts = null, expectVolts = null }) {
  const lines = [];
  let ok = true;
  const check = (pass, text) => { if (!pass) ok = false; lines.push(`${pass ? 'PASS' : 'FAIL'}  ${text}`); };
  const info = (text) => lines.push(`      ${text}`);
  const caps = hello.burst;
  const n = burst.data.length;
  check(n === burst.samples && n > 0, `Fast capture: ${n} samples of ${lead} arrived whole.`);
  if (!n) return { ok, lines };
  const rate = (n * 1e6) / burst.elapsedUs;
  check(Math.abs(rate / caps.rate - 1) <= 0.01, `Fast capture rate by the probe\u2019s timer: ${Math.round(rate).toLocaleString('en-US')} samples/s (it says ${caps.rate.toLocaleString('en-US')}).`);
  const full = (1 << burst.bits) - 1;
  const lsbMv = (hello.vrefMv / full);
  const min = Math.min(...burst.data);
  const max = Math.max(...burst.data);
  const mean = burst.data.reduce((a, v) => a + v, 0) / n;
  const volts = (mean / full) * (hello.vrefMv / 1000);
  info(`${lead} in the capture: ${volts.toFixed(3)} V, moved ${max - min} counts (${((max - min) * lsbMv).toFixed(0)} mV).`);
  if (expectVolts !== null) {
    // a steady, known voltage is the test of the converter at capture speed: the datasheet allows 4.5 counts there against 2 in the stream
    check(max - min <= 8, `${lead} is steady at capture speed: it moved ${max - min} counts.`);
    if (streamVolts !== null) {
      const off = (volts - streamVolts) * 1000;
      check(Math.abs(off) <= 6 * lsbMv, `${lead} reads ${off >= 0 ? '+' : '\u2212'}${Math.abs(off).toFixed(0)} mV in the capture against the stream (${(Math.abs(off) / lsbMv).toFixed(1)} counts; the converter runs eight times faster there and the datasheet allows 4.5).`);
    }
  } else {
    info(`Clip ${lead} to a known voltage and pass it as --expect ${lead}=\u2026 to check the converter at capture speed.`);
  }
  return { ok, lines };
}

/** What a capture of a digital lead jumpered straight to an analog one says about where the edge lands. */
function evaluateLoopback(probe, { burst, lead, drive }) {
  const lines = [];
  let ok = true;
  const check = (pass, text) => { if (!pass) ok = false; lines.push(`${pass ? 'PASS' : 'FAIL'}  ${text}`); };
  const info = (text) => lines.push(`      ${text}`);
  const full = (1 << burst.bits) - 1;
  const flip = burst.flipAt;
  const d = burst.data;
  check(d.length === burst.samples && d.length > flip + 2, `Loopback: ${d.length} samples of ${lead} arrived whole, with ${drive} driven.`);
  if (d.length <= flip + 2) return { ok, lines };
  const low = Math.max(...d.slice(0, flip - 1));
  const high = Math.min(...d.slice(flip + 2));
  check(low <= 0.05 * full, `${lead} is at 0 V while ${drive} is low (at most ${low} counts).`);
  check(high >= 0.95 * full, `${lead} is at the probe\u2019s supply once ${drive} is high (at least ${high} counts of ${full}).`);
  if (low > 0.05 * full || high < 0.95 * full) {
    info(`Is there a jumper from ${drive} to ${lead}, and nothing else on either?`);
    return { ok, lines };
  }
  const first = d.findIndex((v) => v >= full / 2);
  // the firmware moves the pin about 2 \u00b5s before sample `flip` is taken: a bare wire has arrived by then
  check(first === flip, first === flip
    ? `The edge shows at sample ${flip}, the one the firmware says follows it by about 2 \u00b5s.`
    : `The edge shows at sample ${first}, not at sample ${flip} where the firmware says it is. The Studio times an ESR from that sample: report this before trusting one.`);
  info(`Sample ${flip - 1}: ${d[flip - 1]} counts. Sample ${flip}: ${d[flip]}. Sample ${flip + 1}: ${d[flip + 1]}.`);
  return { ok, lines };
}

/**
 * Starts decoding `source`. `state` fills as bytes arrive; `until` resolves
 * true when `cond` holds, false when `ms` pass or the source ends first.
 */
function attach(source, probe) {
  const decoder = new probe.ProbeDecoder();
  const assembler = new probe.BurstAssembler();
  const text = new TextDecoder();
  const state = { decoder, hello: null, frames: [], foreign: 0, arrivals: [], elapsedMs: 0, captures: [], ended: false, error: null };
  const started = performance.now();
  let wake = () => {};
  source.on('data', (d) => {
    state.arrivals.push(performance.now() - started);
    for (const ev of decoder.push(typeof d === 'string' ? d : text.decode(d, { stream: true }))) {
      const capture = assembler.push(ev);
      if (capture) state.captures.push(capture);
      if (ev.kind === 'hello') state.hello = ev.hello;
      else if (ev.kind === 'frame') state.frames.push(ev.frame);
      else if (ev.kind === 'other') state.foreign++;
    }
    wake();
  });
  source.on('end', () => { state.ended = true; wake(); });
  source.on('error', (e) => { state.error = e; state.ended = true; wake(); });
  const until = (cond, ms) => new Promise((resolve) => {
    const timer = setTimeout(() => { wake = () => {}; resolve(cond()); }, ms);
    wake = () => {
      if (!cond() && !state.ended) return;
      clearTimeout(timer);
      wake = () => {};
      resolve(cond());
    };
    wake();
  });
  return { state, until, elapsed: () => performance.now() - started };
}

async function listen(source, seconds, probe) {
  const io = attach(source, probe);
  await io.until(() => false, seconds * 1000);
  if (io.state.error) throw io.state.error;
  io.state.elapsedMs = io.elapsed();
  return io.state;
}

/**
 * Asks the probe what its fast capture can do, then for a capture that drives
 * nothing, then (when asked) for the loopback. `send` writes to the probe;
 * null when the source cannot be written to. Returns report lines and a verdict.
 */
async function exerciseFast(probe, io, send, { burst = 'A0', loopback = null, streamVolts = {}, expect = [] } = {}) {
  const lines = [];
  let ok = true;
  const add = (r) => { if (!r.ok) ok = false; lines.push(...r.lines); };
  const fail = (text) => { ok = false; lines.push(`FAIL  ${text}`); };
  if (!send) {
    lines.push('      Fast capture not exercised: a replayed capture cannot be asked for one.');
    if (loopback) fail('--loopback needs a probe to ask, not a replayed capture.');
    return { ok, lines };
  }
  send(probe.encodeAsk());
  const answered = await io.until(() => !!(io.state.hello && io.state.hello.burst), 1500);
  const hello = io.state.hello;
  if (!answered) {
    fail(`This firmware (${hello.firmware}) has no fast capture: it did not answer when asked what it can do. Upload the current zap_probe/zap_probe.ino to measure ESR and inductance.`);
    return { ok, lines };
  }
  const caps = hello.burst;
  lines.push(`PASS  The probe has a fast capture: ${caps.maxSamples} samples at ${caps.rate.toLocaleString('en-US')} samples/s, ${caps.bits} bits.`);

  let id = 0;
  const capture = async (request, waitMs) => {
    const have = io.state.captures.length;
    send(probe.encodeBurstRequest(request));
    const mine = () => io.state.captures.slice(have).find((c) => ('burst' in c ? c.burst.id : c.failure.id) === request.id);
    await io.until(() => !!mine(), waitMs);
    return mine() || null;
  };
  const plain = { id: ++id, channel: probe.PROBE_ANALOG.indexOf(burst), samples: caps.maxSamples, pin: 0, idle: 0, first: 0, restMs: 0, leadUs: 0, flipAt: 0 };
  const got = await capture(plain, 3000);
  if (!got) fail('The probe did not answer the fast capture request within 3 s.');
  else if ('failure' in got) fail(`The fast capture did not arrive whole: ${got.failure.reason}.`);
  else if (got.burst.status !== 0) fail(`The probe refused the fast capture (status ${got.burst.status}).`);
  else {
    const expected = expect.find((e) => e.lead === burst && 'volts' in e);
    add(evaluateBurst(probe, { hello, burst: got.burst, lead: burst, streamVolts: streamVolts[burst] ?? null, expectVolts: expected ? expected.volts : null }));
  }

  if (loopback) {
    const request = {
      id: ++id, channel: probe.PROBE_ANALOG.indexOf(loopback.lead), samples: Math.min(LOOPBACK_SAMPLES, caps.maxSamples),
      pin: Number(loopback.drive.slice(1)), idle: 0, first: 0, restMs: 50, leadUs: 0, flipAt: LOOPBACK_FLIP,
    };
    const loop = await capture(request, 3000);
    if (!loop) fail('The probe did not answer the loopback capture within 3 s.');
    else if ('failure' in loop) fail(`The loopback capture did not arrive whole: ${loop.failure.reason}.`);
    else if (loop.burst.status !== 0) fail(`The probe refused the loopback capture (status ${loop.burst.status}).`);
    else add(evaluateLoopback(probe, { burst: loop.burst, lead: loopback.lead, drive: loopback.drive }));
  }

  // the stream must come back
  const before = io.state.frames.length;
  const resumed = await io.until(() => io.state.frames.length >= before + 20, 1500);
  if (resumed) lines.push('PASS  The stream carried on after the capture.');
  else fail('The stream did not carry on after the capture.');
  return { ok, lines };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 21).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
    return 0;
  }
  const probe = await import('../app/src/canvas/probe.ts');
  let source;
  let name;
  if (o.stdin) {
    source = process.stdin;
    name = 'standard input';
  } else {
    const ports = candidatePorts();
    const port = o.port || (ports.length === 1 ? ports[0] : null);
    if (!port) {
      throw new Error(ports.length
        ? `several USB serial ports found; pick one with --port:\n  ${ports.join('\n  ')}`
        : 'no USB serial port found. Plug the probe in, or name the port with --port.');
    }
    source = openSerial(port);
    name = port;
  }
  process.stdout.write(`Listening to ${name} for ${o.seconds} s\u2026\n`);
  const io = attach(source, probe);
  await io.until(() => false, o.seconds * 1000);
  if (io.state.error) throw io.state.error;
  const state = { ...io.state, elapsedMs: io.elapsed() };
  // a capture replayed from a file has no clock of its own to judge delivery by
  if (o.stdin) state.arrivals = [];
  const stream = evaluate(probe, { ...state, vcc: o.vcc, expect: o.expect });
  let { ok } = stream;
  const lines = [...stream.lines];
  // only a probe that answered is asked for more
  if (state.hello && state.frames.length >= 2) {
    const sum = probe.summarise(state.frames, state.hello);
    const streamVolts = Object.fromEntries(probe.PROBE_ANALOG.map((ch) => [ch, sum.analog[ch].volts]));
    const fast = await exerciseFast(probe, io, source.send ? (text) => source.send(text) : null, { burst: o.burst, loopback: o.loopback, streamVolts, expect: o.expect });
    if (!fast.ok) ok = false;
    lines.push(...fast.lines);
  }
  process.stdout.write(`${lines.join('\n')}\n\n${ok ? 'All checks passed.' : 'Some checks failed.'}\n`);
  return ok ? 0 : 1;
}

if (require.main === module) {
  // a blocked serial read would keep the process alive: leave explicitly
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`selftest: ${e.message}\n`); process.exit(2); });
}

module.exports = { parseArgs, parseExpect, parseLoopback, evaluate, evaluateBurst, evaluateLoopback, exerciseFast, attach, listen };
