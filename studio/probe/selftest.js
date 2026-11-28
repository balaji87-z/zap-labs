#!/usr/bin/env node
'use strict';
// ZapLabs probe self-test — the first thing to run with a real board on the
// bench, before the browser is involved. It listens to the probe for a few
// seconds with the Studio's own decoder and says, line by line, what is
// working: the firmware answering, the frame rate, the bytes lost on the way,
// how steady each lead is, and whether leads you clipped to known voltages
// read what they should.
//
//   node studio/probe/selftest.js                         the one USB serial port found, 5 s
//   node studio/probe/selftest.js --port /dev/cu.usbmodem1101 --seconds 10
//   node studio/probe/selftest.js --vcc 4.93              the probe's 5V pin, by multimeter
//   node studio/probe/selftest.js --expect A0=3.3 --expect A1=0 --expect D7=high
//   node studio/probe/selftest.js --stdin                 read a capture instead of a port
//
// Exit code 0 when every check passed, 1 when one failed, 2 when it could not run.
// No dependencies. macOS and Linux.
const fs = require('fs');
const { candidatePorts, openSerial } = require('./relay');

const BANDGAP_MV = 1100;          // the sketch's default (zap_probe.ino)

function parseArgs(argv) {
  const o = { port: null, stdin: false, seconds: 5, vcc: null, expect: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = argv[++i];
    else if (a === '--stdin') o.stdin = true;
    else if (a === '--seconds') o.seconds = Number(argv[++i]);
    else if (a === '--vcc') o.vcc = Number(argv[++i]);
    else if (a === '--expect') o.expect.push(parseExpect(argv[++i]));
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!(o.seconds > 0 && o.seconds <= 600)) throw new Error('--seconds takes a number from 1 to 600');
  if (o.vcc !== null && !(o.vcc > 2.5 && o.vcc < 6)) throw new Error('--vcc takes the measured supply in volts, such as 4.93');
  return o;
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

async function listen(source, seconds, probe) {
  const decoder = new probe.ProbeDecoder();
  const text = new TextDecoder();
  const state = { decoder, hello: null, frames: [], foreign: 0, arrivals: [], elapsedMs: 0 };
  const started = performance.now();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, seconds * 1000);
    source.on('data', (d) => {
      state.arrivals.push(performance.now() - started);
      for (const ev of decoder.push(typeof d === 'string' ? d : text.decode(d, { stream: true }))) {
        if (ev.kind === 'hello') state.hello = ev.hello;
        else if (ev.kind === 'frame') state.frames.push(ev.frame);
        else if (ev.kind === 'other') state.foreign++;
      }
    });
    source.on('end', () => { clearTimeout(timer); resolve(); });
    source.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
  state.elapsedMs = performance.now() - started;
  return state;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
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
  const state = await listen(source, o.seconds, probe);
  // a capture replayed from a file has no clock of its own to judge delivery by
  if (o.stdin) state.arrivals = [];
  const { ok, lines } = evaluate(probe, { ...state, vcc: o.vcc, expect: o.expect });
  process.stdout.write(`${lines.join('\n')}\n\n${ok ? 'All checks passed.' : 'Some checks failed.'}\n`);
  return ok ? 0 : 1;
}

if (require.main === module) {
  // a blocked serial read would keep the process alive: leave explicitly
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`selftest: ${e.message}\n`); process.exit(2); });
}

module.exports = { parseArgs, parseExpect, evaluate, listen };
