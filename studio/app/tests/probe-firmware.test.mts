// P13 — the probe firmware (studio/probe/zap_probe) against the Studio's
// decoder, with no hardware:
//   1. zap_frame.h compiled for the host: the C formatter and the TypeScript
//      encoder must produce the same bytes.
//   2. The real sketch compiled by avr-gcc and run on a simulated ATmega328P
//      (avr8js): what its USART transmits must decode to the voltages and
//      levels on its pins. Needs the vendored toolchain
//      (scripts/studio-p12-vendor-avr.sh); skipped without it.
// Run: node --test studio/app/tests/probe-firmware.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { encodeFrame, encodeHello, ProbeDecoder, countsToVolts, PROBE_BAUD } from '../src/canvas/probe.ts';
import type { ProbeEvent, ProbeFrame, ProbeHello } from '../src/canvas/probe.ts';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKETCH = path.join(ROOT, 'studio', 'probe', 'zap_probe');
const HEADER = fs.readFileSync(path.join(SKETCH, 'zap_frame.h'), 'utf8');
const INO = fs.readFileSync(path.join(SKETCH, 'zap_probe.ino'), 'utf8');

// ── 1. the formatter, on the host ────────────────────────────────────────────

const FRAMES: ProbeFrame[] = [
  { seq: 0, ms: 0, analog: [0, 0, 0, 0, 0, 0], dmask: 0 },
  { seq: 1, ms: 10, analog: [1, 22, 333, 512, 1000, 1023], dmask: 0x001 },
  { seq: 9, ms: 99, analog: [9, 10, 99, 100, 999, 1000], dmask: 0x010 },
  { seq: 255, ms: 65536, analog: [512, 512, 512, 512, 512, 512], dmask: 0x100 },
  { seq: 65535, ms: 4294967295, analog: [1023, 1023, 1023, 1023, 1023, 1023], dmask: 0xfff },
];
const HELLOS: ProbeHello[] = [
  { proto: 1, firmware: 'zap-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 },
  { proto: 1, firmware: 'x', vrefMv: 4687, hz: 1, adcBits: 12 },
];

function hostCompiler(): string | null {
  for (const cc of [process.env.CXX, 'c++', 'g++', 'clang++']) {
    if (cc && spawnSync(cc, ['--version'], { stdio: 'ignore' }).status === 0) return cc;
  }
  return null;
}
const CXX = hostCompiler();

test('zap_frame.h formats the same bytes as the Studio encoder', { skip: CXX ? false : 'no host C++ compiler' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zap-frame-'));
  try {
    const calls = [
      ...HELLOS.map((h) => `n = zp_format_hello(line, "${h.firmware}", ${h.vrefMv}, ${h.hz}, ${h.adcBits}); fwrite(line, 1, n, stdout);`),
      ...FRAMES.map((f) => `{ const uint16_t a[6] = {${f.analog.join(', ')}}; n = zp_format_frame(line, ${f.seq}, ${f.ms}UL, a, ${f.dmask}); fwrite(line, 1, n, stdout); }`),
      // bits above D13 are not part of the mask
      '{ const uint16_t a[6] = {0, 0, 0, 0, 0, 0}; n = zp_format_frame(line, 7, 70, a, 0xF00F); fwrite(line, 1, n, stdout); }',
    ];
    fs.writeFileSync(path.join(dir, 'main.cpp'),
      `#include <stdio.h>\n#include "zap_frame.h"\nint main() { char line[ZP_LINE_MAX]; uint8_t n;\n${calls.join('\n')}\nreturn 0; }\n`);
    const build = spawnSync(CXX!, ['-std=c++11', '-Wall', '-Wextra', '-Werror', `-I${SKETCH}`, 'main.cpp', '-o', 'main'], { cwd: dir, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const out = spawnSync(path.join(dir, 'main'), [], { encoding: 'utf8' });
    assert.equal(out.status, 0);
    const expected = [
      ...HELLOS.map(encodeHello),
      ...FRAMES.map(encodeFrame),
      encodeFrame({ seq: 7, ms: 70, analog: [0, 0, 0, 0, 0, 0], dmask: 0x00f }),
    ].join('');
    assert.equal(out.stdout, expected);

    // and the decoder reads the C output back to the same values
    const d = new ProbeDecoder();
    const events = d.push(out.stdout);
    assert.deepEqual(events.filter((e) => e.kind === 'hello').map((e) => (e.kind === 'hello' ? e.hello : null)), HELLOS);
    assert.deepEqual(events.filter((e) => e.kind === 'frame').slice(0, FRAMES.length).map((e) => (e.kind === 'frame' ? e.frame : null)), FRAMES);
    assert.equal(d.bad, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2. the sketch, on a simulated ATmega328P ──────────────────────────────────

const TOOLCHAIN = fs.existsSync(path.join(ROOT, 'vendor', 'avr', 'bin', 'avr-gcc'))
  && fs.existsSync(path.join(ROOT, 'vendor', 'arduino-core', 'cores', 'arduino', 'Arduino.h'));
const CLOCK_HZ = 16_000_000;

function hexToFlash(hex: string): Uint16Array {
  const raw = new Uint8Array(32768);
  for (const line of hex.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    const bytes: number[] = [];
    for (let i = 1; i < s.length; i += 2) bytes.push(parseInt(s.slice(i, i + 2), 16));
    const [len, hi, lo, type] = bytes;
    if (type === 0) for (let i = 0; i < len; i++) raw[((hi << 8) | lo) + i] = bytes[4 + i];
  }
  return new Uint16Array(raw.buffer);
}

interface Board {
  run: (ms: number) => void;
  events: ProbeEvent[];
  decoder: ProbeDecoder;
  setAnalog: (ch: number, volts: number) => void;
  setDigital: (pin: number, high: boolean) => void;
  send: (text: string) => void;
  baud: () => number;
}

function boot(hex: string): Board {
  const avr = require('avr8js');
  const cpu = new avr.CPU(hexToFlash(hex));
  // the timers and port C register themselves on the CPU; millis() needs timer 0
  for (const cfg of [avr.timer0Config, avr.timer1Config, avr.timer2Config]) new avr.AVRTimer(cpu, cfg);
  new avr.AVRIOPort(cpu, avr.portCConfig);
  const portB = new avr.AVRIOPort(cpu, avr.portBConfig);
  const portD = new avr.AVRIOPort(cpu, avr.portDConfig);
  const usart = new avr.AVRUSART(cpu, avr.usart0Config, CLOCK_HZ);
  const adc = new avr.AVRADC(cpu, avr.adcConfig);
  adc.avcc = 5;
  const decoder = new ProbeDecoder();
  const events: ProbeEvent[] = [];
  usart.onByteTransmit = (b: number) => { events.push(...decoder.push(String.fromCharCode(b))); };
  const pending: number[] = [];
  return {
    events, decoder,
    run(ms) {
      const until = cpu.cycles + (CLOCK_HZ / 1000) * ms;
      while (cpu.cycles < until) {
        if (pending.length && usart.writeByte(pending[0])) pending.shift();
        avr.avrInstruction(cpu);
        cpu.tick();
      }
    },
    setAnalog(ch, volts) { adc.channelValues[ch] = volts; },
    // D2–D7 are PD2–PD7; D8–D13 are PB0–PB5
    setDigital(pin, high) { if (pin < 8) portD.setPin(pin, high); else portB.setPin(pin - 8, high); },
    send(text) { for (const c of text) pending.push(c.charCodeAt(0)); },
    baud: () => usart.baudRate,
  };
}

test('the compiled sketch streams what is on its pins (avr-gcc + simulated ATmega328P)',
  { skip: TOOLCHAIN ? false : 'vendor/ toolchain not present (run scripts/studio-p12-vendor-avr.sh)' }, async () => {
    const { buildSketch, UNO_FLASH } = require(path.join(ROOT, 'server', 'studio-compile.js'));
    // the compile service takes one file: inline the header where it is included
    const source = INO.replace('#include "zap_frame.h"', () => HEADER);
    assert.notEqual(source, INO, 'the sketch includes zap_frame.h');
    const built = await buildSketch(source);
    assert.equal(built.ok, true, built.stderr);
    assert.equal(built.stderr, '', 'compiles with no warnings under -Wall');
    assert.ok(built.flashBytes > 0 && built.flashBytes <= UNO_FLASH / 2, `flash ${built.flashBytes} B leaves room on an Uno or a Nano`);

    const volts = [0, 1.25, 2.5, 3.3, 4.2, 5];
    const high = [2, 7, 8, 13];
    const board = boot(built.hex);
    volts.forEach((v, ch) => board.setAnalog(ch, v));
    for (let pin = 2; pin <= 13; pin++) board.setDigital(pin, high.includes(pin));
    board.run(1000);

    // a 16 MHz AVR cannot hit 115200 exactly; its nearest divisor is 2.1 % fast, inside what a UART tolerates
    assert.ok(Math.abs(board.baud() / PROBE_BAUD - 1) < 0.03, `the sketch opens the port at ${PROBE_BAUD} baud (divisor gives ${board.baud()})`);
    assert.equal(board.decoder.bad, 0, 'every line the sketch sent is well-formed');
    assert.equal(board.decoder.dropped, 0);
    assert.equal(board.events[0].kind, 'hello', 'the first thing it says is who it is');
    const hello = (board.events[0] as { kind: 'hello'; hello: ProbeHello }).hello;
    assert.equal(hello.firmware, 'zap-probe/1.0');
    assert.equal(hello.hz, 100);
    assert.equal(hello.adcBits, 10);
    assert.ok(Math.abs(hello.vrefMv - 5000) <= 25, `measures its own supply: ${hello.vrefMv} mV on a 5 V rail`);

    const frames = board.events.filter((e) => e.kind === 'frame').map((e) => (e as { kind: 'frame'; frame: ProbeFrame }).frame);
    assert.ok(frames.length >= 95 && frames.length <= 101, `about 100 frames in one second (got ${frames.length})`);
    frames.forEach((f, i) => assert.equal(f.seq, i, 'sequence numbers count up from 0'));
    const steps = frames.slice(1).map((f, i) => f.ms - frames[i].ms);
    // the first frame waits for the supply measurement; after that the pace is 10 ms
    assert.ok(steps.slice(1).every((s) => s >= 9 && s <= 11), `frames are 10 ms apart (${[...new Set(steps)].join(', ')})`);

    const last = frames[frames.length - 1];
    volts.forEach((v, ch) => {
      const read = countsToVolts(last.analog[ch], hello.vrefMv, hello.adcBits);
      assert.ok(Math.abs(read - v) <= 0.02, `A${ch}: ${v} V on the pin reads ${read.toFixed(3)} V`);
    });
    const expectedMask = high.reduce((m, pin) => m | (1 << (pin - 2)), 0);
    assert.equal(last.dmask, expectedMask, 'D2, D7, D8 and D13 high; the rest low');

    // the pins move, the stream follows
    board.setAnalog(2, 0.5);
    board.setDigital(13, false);
    board.setDigital(3, true);
    board.run(100);
    const moved = board.events.filter((e) => e.kind === 'frame').map((e) => (e as { kind: 'frame'; frame: ProbeFrame }).frame).pop()!;
    assert.ok(Math.abs(countsToVolts(moved.analog[2], hello.vrefMv, hello.adcBits) - 0.5) <= 0.02);
    assert.equal(moved.dmask, (expectedMask & ~(1 << 11)) | (1 << 1));

    // a hello repeats every two seconds, and '?' asks for one at once
    const hellosBefore = board.events.filter((e) => e.kind === 'hello').length;
    assert.equal(hellosBefore, 1);
    board.send('?');
    board.run(60);
    assert.equal(board.events.filter((e) => e.kind === 'hello').length, 2, "'?' is answered with a hello");
    board.run(2100);
    assert.equal(board.events.filter((e) => e.kind === 'hello').length, 3, 'and one follows unprompted two seconds later');
    assert.equal(board.decoder.bad + board.decoder.dropped, 0, 'still a clean stream after three seconds');
  });
