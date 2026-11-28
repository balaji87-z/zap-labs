// P13 — the probe firmware (studio/probe/zap_probe) against the Studio's
// decoder, with no hardware:
//   1. zap_frame.h compiled for the host: the C formatter and the TypeScript
//      encoder must produce the same bytes.
//   2. The real sketch compiled by avr-gcc and run on a simulated ATmega328P
//      (avr8js): what its USART transmits must decode to the voltages and
//      levels on its pins. Needs the vendored toolchain
//      (scripts/studio-p12-vendor-avr.sh); skipped without it.
//   3. The fast capture, on the same simulated chip, with a simulated RC or
//      RL circuit on its pins: the sketch drives the pin, captures the edge,
//      and the Studio's analysis must recover the circuit's parts.
//
// What the simulated chip does and does not show. avr8js runs the compiled
// code cycle for cycle, so the order and the cost of every instruction of the
// capture loop are real. Its converter is not: it samples the instant a
// conversion is asked for, and it does not wait for the converter's clock
// edge. For part 3 the converter is replaced by a stand-in with the
// datasheet's timing (a conversion starts on the next converter clock, samples
// a clock and a half later, ends 13 clocks after it started). So the sample
// spacing and the edge-to-sample delay checked here are the firmware's code
// against the datasheet as read, not against silicon. No real chip has run this.
// (One more stand-in, in boot(): avr8js loses a received byte when the sketch
// writes a serial control register while the byte waits. That only shows now
// that the host sends the probe whole lines.)
// Run: node --test studio/app/tests/probe-firmware.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  encodeFrame, encodeHello, encodeAsk, encodeBurst, encodeBurstHead, encodeBurstRequest, parseCommand,
  ProbeDecoder, BurstAssembler, countsToVolts, PROBE_BAUD, BURST_REFUSED, BURST_BUSY,
} from '../src/canvas/probe.ts';
import type { Burst, BurstRequest, ProbeEvent, ProbeFrame, ProbeHello } from '../src/canvas/probe.ts';
import { characterise, EDGE_LEAD_S, FAST_DEFAULT_CAPS } from '../src/canvas/characterise.ts';
import type { Finding } from '../src/canvas/characterise.ts';
import type { Design } from '../src/canvas/model.ts';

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
const FAST_HELLOS: ProbeHello[] = [
  { proto: 1, firmware: 'zap-probe/1.1', vrefMv: 4987, hz: 100, adcBits: 10, burst: { maxSamples: 512, rate: 71428, bits: 10 } },
  // the longest a hello can be: it must fit the firmware's line buffer
  { proto: 1, firmware: 'f'.repeat(40), vrefMv: 6000, hz: 1000, adcBits: 16, burst: { maxSamples: 4096, rate: 10000000, bits: 12 } },
];
const BURSTS: Burst[] = [
  { id: 1, status: 0, channel: 2, samples: 3, pin: 8, idle: 0, first: 1, flipAt: 2, elapsedUs: 42, bits: 10, data: [0, 5, 1023] },
  // a full line, a full line and a part line; a sum that wraps past 16 bits
  { id: 65535, status: 0, channel: 5, samples: 37, pin: 0, idle: 0, first: 0, flipAt: 0, elapsedUs: 518, bits: 10, data: Array.from({ length: 37 }, (_, i) => (i * 211 + 900) % 1024) },
  { id: 7, status: 0, channel: 0, samples: 120, pin: 13, idle: 1, first: 0, flipAt: 120, elapsedUs: 1680, bits: 10, data: Array.from({ length: 120 }, () => 1023) },
];
const REQUESTS: BurstRequest[] = [
  { id: 1, channel: 2, samples: 512, pin: 8, idle: 0, first: 1, restMs: 20, leadUs: 0, flipAt: 110 },
  { id: 65535, channel: 5, samples: 1, pin: 0, idle: 1, first: 0, restMs: 5000, leadUs: 400000, flipAt: 1 },
  { id: 0, channel: 0, samples: 64, pin: 13, idle: 0, first: 0, restMs: 0, leadUs: 0, flipAt: 16 },
];
const seal = (body: string) => { let x = 0; for (const ch of body) x ^= ch.charCodeAt(0); return `$${body}*${x.toString(16).toUpperCase().padStart(2, '0')}`; };
// what the host might send that is not a command: none of these may be read as one
const NOT_COMMANDS = [
  encodeBurstRequest(REQUESTS[0]).trim().replace(',512,', ',511,'),     // a changed byte: the checksum no longer holds
  seal('ZPC,B,1,2,512,8,0,1,20,0,110,'),                                // one field too many
  seal('ZPC,B,1,2,512,8,0,1,20,0'),                                     // one too few
  seal('ZPC,B,1,2,512,8,0,2,20,0,110'),                                 // a level that is not 0 or 1
  seal('ZPC,B,70000,2,512,8,0,1,20,0,110'),                             // an id past 16 bits
  seal('ZPC,B,1,2,512,8,0,1,20,4294967296,110'),                        // a lead past 32 bits
  seal('ZPC,B,1,2,,8,0,1,20,0,110'),                                    // an empty field
  seal('ZPC,B,1,2,5x2,8,0,1,20,0,110'),
  seal('ZPC,X'), seal('ZPF,1,2,3'), '$ZPC,H', 'hello', '$', '',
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
    const cString = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const request = (r: BurstRequest) => `{ ${r.id}, ${r.channel}, ${r.samples}, ${r.pin}, ${r.idle}, ${r.first}, ${r.restMs}, ${r.leadUs}UL, ${r.flipAt} }`;
    const head = (b: Burst) => `{ ${b.id}, ${b.channel}, ${b.samples}, ${b.pin}, ${b.idle}, ${b.first}, 0, 0, ${b.flipAt} }`;
    const calls = [
      ...FAST_HELLOS.map((h) => `n = zp_format_hello_caps(line, "${h.firmware}", ${h.vrefMv}, ${h.hz}, ${h.adcBits}, ${h.burst!.maxSamples}, ${h.burst!.rate}UL, ${h.burst!.bits}); fwrite(line, 1, n, stdout); if (n >= ZP_LINE_MAX) return 2;`),
      ...BURSTS.map((b) => `{ const zp_burst_request r = ${head(b)}; const uint16_t d[] = {${b.data.join(', ')}}; uint16_t sum = 0;
        n = zp_format_burst_head(line, &r, ${b.status}, ${b.elapsedUs}UL, ${b.bits}); fwrite(line, 1, n, stdout);
        for (uint16_t at = 0; at < ${b.data.length}; at += ZP_BURST_LINE_SAMPLES) {
          uint8_t count = ${b.data.length} - at < ZP_BURST_LINE_SAMPLES ? ${b.data.length} - at : ZP_BURST_LINE_SAMPLES;
          for (uint8_t i = 0; i < count; i++) sum += d[at + i];
          n = zp_format_burst_data(line, r.id, at, d + at, count); fwrite(line, 1, n, stdout); if (n >= ZP_LINE_MAX) return 2;
        }
        n = zp_format_burst_end(line, r.id, ${b.data.length}, sum); fwrite(line, 1, n, stdout); }`),
      `{ const zp_burst_request r = ${request(REQUESTS[1])}; n = zp_format_burst_head(line, &r, ZP_BURST_REFUSED, 0, 10); fwrite(line, 1, n, stdout); }`,
      // every command the Studio can send, and lines that are not commands, as the sketch's parser reads them
      ...[encodeAsk().trim(), ...REQUESTS.map((r) => encodeBurstRequest(r).trim()), ...NOT_COMMANDS].map((text) => `{ zp_burst_request r = { 0, 0, 0, 0, 0, 0, 0, 0, 0 }; const char *c = ${cString(text)};
        uint8_t kind = zp_parse_command(c, (uint8_t)strlen(c), &r);
        printf("cmd %u %u %u %u %u %u %u %u %lu %u\\n", kind, r.id, r.ch, r.n, r.pin, r.idle, r.first, r.rest_ms, (unsigned long)r.lead_us, r.flip_at); }`),
      ...HELLOS.map((h) => `n = zp_format_hello(line, "${h.firmware}", ${h.vrefMv}, ${h.hz}, ${h.adcBits}); fwrite(line, 1, n, stdout);`),
      ...FRAMES.map((f) => `{ const uint16_t a[6] = {${f.analog.join(', ')}}; n = zp_format_frame(line, ${f.seq}, ${f.ms}UL, a, ${f.dmask}); fwrite(line, 1, n, stdout); }`),
      // bits above D13 are not part of the mask
      '{ const uint16_t a[6] = {0, 0, 0, 0, 0, 0}; n = zp_format_frame(line, 7, 70, a, 0xF00F); fwrite(line, 1, n, stdout); }',
    ];
    fs.writeFileSync(path.join(dir, 'main.cpp'),
      `#include <stdio.h>\n#include <string.h>\n#include "zap_frame.h"\nint main() { char line[ZP_LINE_MAX]; uint8_t n;\n${calls.join('\n')}\nreturn 0; }\n`);
    const build = spawnSync(CXX!, ['-std=c++11', '-Wall', '-Wextra', '-Werror', `-I${SKETCH}`, 'main.cpp', '-o', 'main'], { cwd: dir, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const out = spawnSync(path.join(dir, 'main'), [], { encoding: 'utf8' });
    assert.equal(out.status, 0);
    const cmd = (kind: number, r: BurstRequest | null) => `cmd ${kind} ${r ? [r.id, r.channel, r.samples, r.pin, r.idle, r.first, r.restMs, r.leadUs, r.flipAt].join(' ') : '0 0 0 0 0 0 0 0 0'}\n`;
    const expected = [
      ...FAST_HELLOS.map(encodeHello),
      ...BURSTS.map(encodeBurst),
      encodeBurstHead({ id: REQUESTS[1].id, status: BURST_REFUSED, channel: REQUESTS[1].channel, samples: REQUESTS[1].samples, pin: REQUESTS[1].pin, idle: REQUESTS[1].idle, first: REQUESTS[1].first, flipAt: REQUESTS[1].flipAt, elapsedUs: 0, bits: 10 }),
      cmd(1, null),
      ...REQUESTS.map((r) => cmd(2, r)),
      ...NOT_COMMANDS.map(() => cmd(0, null)),
      ...HELLOS.map(encodeHello),
      ...FRAMES.map(encodeFrame),
      encodeFrame({ seq: 7, ms: 70, analog: [0, 0, 0, 0, 0, 0], dmask: 0x00f }),
    ].join('');
    assert.equal(out.stdout, expected);

    // the Studio reads the same lines the same way
    assert.deepEqual(parseCommand(encodeAsk()), { kind: 'ask' });
    for (const r of REQUESTS) assert.deepEqual(parseCommand(encodeBurstRequest(r)), { kind: 'burst', request: r });
    for (const text of NOT_COMMANDS) assert.equal(parseCommand(text), null, text);

    // and the decoder reads the C output back to the same values
    const d = new ProbeDecoder();
    const events = d.push(out.stdout.split('\n').filter((l) => !l.startsWith('cmd ')).join('\n'));
    const assembler = new BurstAssembler();
    const whole = events.map((e) => assembler.push(e)).filter((x) => x && 'burst' in x).map((x) => (x as { burst: Burst }).burst);
    assert.deepEqual(whole.slice(0, BURSTS.length), BURSTS, 'the captures come back whole');
    assert.deepEqual(events.filter((e) => e.kind === 'hello').map((e) => (e.kind === 'hello' ? e.hello : null)), [...FAST_HELLOS, ...HELLOS]);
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

type PinLevel = 'low' | 'high' | 'input' | 'pullup';
interface Board {
  run: (ms: number) => void;
  events: ProbeEvent[];
  decoder: ProbeDecoder;
  setAnalog: (ch: number, volts: number) => void;
  setDigital: (pin: number, high: boolean) => void;
  send: (text: string) => void;
  baud: () => number;
  /** Seconds since reset, by the chip's own clock. */
  seconds: () => number;
  /** What an Arduino pin D2…D13 is doing: an input, or an output at a level. */
  pin: (pin: number) => PinLevel;
  /** Called whenever a pin of port B or D changes what it is doing. */
  onPins: (fn: () => void) => void;
  /** Puts a circuit on an analog channel: its voltage at the instant the converter samples. */
  setSource: (ch: number, volts: (seconds: number) => number) => void;
  /** CPU cycle of every sample the converter took (only with the datasheet-timed stand-in). */
  sampledAt: number[];
  /** When each of `events` finished arriving, in seconds since reset. */
  arrivedAt: number[];
}

/**
 * `datasheetAdc` replaces avr8js's converter timing, which samples the moment
 * a conversion is asked for, with the datasheet's: the conversion starts on
 * the next converter clock edge, the input is sampled a clock and a half
 * later, and the result is there 13 clocks after the start.
 */
function boot(hex: string, { datasheetAdc = false } = {}): Board {
  const avr = require('avr8js');
  const cpu = new avr.CPU(hexToFlash(hex));
  // the timers and port C register themselves on the CPU; millis() needs timer 0
  for (const cfg of [avr.timer0Config, avr.timer1Config, avr.timer2Config]) new avr.AVRTimer(cpu, cfg);
  new avr.AVRIOPort(cpu, avr.portCConfig);
  const portB = new avr.AVRIOPort(cpu, avr.portBConfig);
  const portD = new avr.AVRIOPort(cpu, avr.portDConfig);
  const usart = new avr.AVRUSART(cpu, avr.usart0Config, CLOCK_HZ);
  // avr8js forgets a received byte that is waiting whenever the sketch writes
  // UCSR0A or UCSR0B, which the Arduino core does for every byte it sends. On
  // the chip the receive flag only clears when the byte is read, so it is kept
  // here too. (It never showed while the host sent one '?' at a time.)
  const UCSR0A = avr.usart0Config.UCSRA;
  for (const reg of [UCSR0A, avr.usart0Config.UCSRB]) {
    const write = cpu.writeHooks[reg];
    cpu.writeHooks[reg] = (value: number, old: number, addr: number, mask: number) => {
      const waiting = (cpu.data[UCSR0A] & 0x80) !== 0;
      const handled = write(value, old, addr, mask);
      if (waiting) cpu.setInterruptFlag(usart.RXC);
      return handled;
    };
  }
  const adc = new avr.AVRADC(cpu, avr.adcConfig);
  adc.avcc = 5;
  const sources = new Map<number, (seconds: number) => number>();
  const sampledAt: number[] = [];
  if (datasheetAdc) {
    adc.onADCRead = (input: { type: number; channel?: number; voltage?: number }) => {
      const clock = adc.prescaler;                              // CPU cycles in one converter clock
      const start = cpu.cycles + clock - (cpu.cycles % clock);  // the next converter clock edge
      const sample = start + 1.5 * clock;
      // clock events run at the end of the instruction that passes them, so the times are kept exact here
      cpu.addClockEvent(() => {
        sampledAt.push(sample);
        const source = input.type === avr.ADCMuxInputType.SingleEnded ? sources.get(input.channel!) : undefined;
        const volts = source ? source(sample / CLOCK_HZ)
          : input.type === avr.ADCMuxInputType.SingleEnded ? adc.channelValues[input.channel!] ?? 0
            : input.type === avr.ADCMuxInputType.Constant ? input.voltage! : 0;
        const code = Math.min(1023, Math.max(0, Math.floor((volts / adc.referenceVoltage) * 1024)));
        cpu.addClockEvent(() => adc.completeADCRead(code), start + 13 * clock - cpu.cycles);
      }, sample - cpu.cycles);
    };
  }
  const pinListeners: Array<() => void> = [];
  const pinsChanged = () => { for (const fn of pinListeners) fn(); };
  portB.addListener(pinsChanged);
  portD.addListener(pinsChanged);
  const decoder = new ProbeDecoder();
  const events: ProbeEvent[] = [];
  const arrivedAt: number[] = [];
  usart.onByteTransmit = (b: number) => {
    for (const ev of decoder.push(String.fromCharCode(b))) { events.push(ev); arrivedAt.push(cpu.cycles / CLOCK_HZ); }
  };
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
    seconds: () => cpu.cycles / CLOCK_HZ,
    pin(pin) {
      const state = pin < 8 ? portD.pinState(pin) : portB.pinState(pin - 8);
      return state === avr.PinState.Low ? 'low' : state === avr.PinState.High ? 'high' : state === avr.PinState.InputPullUp ? 'pullup' : 'input';
    },
    onPins(fn) { pinListeners.push(fn); },
    setSource(ch, volts) { sources.set(ch, volts); },
    sampledAt, arrivedAt,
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
    assert.equal(hello.firmware, 'zap-probe/1.1');
    assert.equal(hello.hz, 100);
    assert.equal(hello.adcBits, 10);
    assert.equal(hello.burst, undefined, 'a host that never asks gets the hello firmware 1.0 sent: no capability fields');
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
    assert.ok(board.events.every((e) => e.kind === 'hello' || e.kind === 'frame'), 'unasked, the probe says nothing but hellos and frames');
    for (let pin = 2; pin <= 13; pin++) assert.ok(board.pin(pin) === 'input', `D${pin} is an input`);
  });

// ── 3. the fast capture, on the simulated chip with a circuit on its pins ─────

// One build serves every test below.
let built: Promise<{ ok: boolean; hex: string; stderr: string; flashBytes: number }> | null = null;
function sketch() {
  if (!built) {
    const { buildSketch } = require(path.join(ROOT, 'server', 'studio-compile.js'));
    built = buildSketch(INO.replace('#include "zap_frame.h"', () => HEADER));
  }
  return built!;
}
const NO_TOOLCHAIN = TOOLCHAIN ? false : 'vendor/ toolchain not present (run scripts/studio-p12-vendor-avr.sh)';
const frames = (b: Board) => b.events.filter((e) => e.kind === 'frame').map((e) => (e as { kind: 'frame'; frame: ProbeFrame }).frame);
const hellos = (b: Board) => b.events.filter((e) => e.kind === 'hello').map((e) => (e as { kind: 'hello'; hello: ProbeHello }).hello);
/** How far the probe's millisecond clock is behind the chip's real time at each frame, in ms. A frame is stamped just before it is sent. */
const clockLag = (b: Board) => b.events.map((e, i) => (e.kind === 'frame' ? b.arrivedAt[i] * 1000 - e.frame.ms : null)).filter((x): x is number => x !== null);
function captures(b: Board) {
  const a = new BurstAssembler();
  return b.events.map((e) => a.push(e)).filter((x): x is { burst: Burst } => !!x && 'burst' in x).map((x) => x.burst);
}

/** A capacitor with series resistance, charged through a resistor from a probe pin whose own resistance differs high and low. */
class RcOnPin {
  vc = 0;
  private at = 0;
  private drive: number | null = null;         // volts; null while the pin is an input
  private rPin = 0;
  readonly edges: Array<{ at: number; level: PinLevel }> = [];
  private o: { ohms: number; farads: number; esr: number; pinHigh: number; pinLow: number };
  constructor(o: { ohms: number; farads: number; esr: number; pinHigh: number; pinLow: number }) { this.o = o; }
  private advance(t: number) {
    if (this.drive !== null) {
      const tau = (this.o.ohms + this.rPin + this.o.esr) * this.o.farads;
      this.vc = this.drive + (this.vc - this.drive) * Math.exp(-(t - this.at) / tau);
    }
    this.at = t;
  }
  set(level: PinLevel, t: number) {
    this.advance(t);
    this.drive = level === 'high' ? 5 : level === 'low' ? 0 : null;
    this.rPin = level === 'high' ? this.o.pinHigh : this.o.pinLow;
    this.edges.push({ at: t, level });
  }
  node(t: number): number {
    this.advance(t);
    if (this.drive === null) return this.vc;
    return this.vc + ((this.drive - this.vc) * this.o.esr) / (this.o.ohms + this.rPin + this.o.esr);
  }
}

/** An inductor with winding resistance between a probe pin and a grounded resistor; the node is between the two. */
class RlOnPin {
  amps = 0;
  private at = 0;
  private drive: number | null = null;
  private rPin = 0;
  releasedAt: number | null = null;            // the current still flowing when the pin was let go
  private o: { ohms: number; henries: number; dcr: number; pinHigh: number; pinLow: number };
  constructor(o: { ohms: number; henries: number; dcr: number; pinHigh: number; pinLow: number }) { this.o = o; }
  private advance(t: number) {
    if (this.drive !== null) {
      const loop = this.o.ohms + this.rPin + this.o.dcr;
      const end = this.drive / loop;
      this.amps = end + (this.amps - end) * Math.exp((-(t - this.at) * loop) / this.o.henries);
    }
    this.at = t;
  }
  set(level: PinLevel, t: number) {
    this.advance(t);
    if (level !== 'high' && level !== 'low' && this.drive !== null) this.releasedAt = this.amps;
    this.drive = level === 'high' ? 5 : level === 'low' ? 0 : null;
    this.rPin = level === 'high' ? this.o.pinHigh : this.o.pinLow;
  }
  node(t: number): number { this.advance(t); return this.amps * this.o.ohms; }
}

// The board the Studio is told about: D8 ── R1 ── N ── C1 ── GND, read on A2.
const rcDesign = (ohms: string, farads: string): Design => ({
  components: [
    { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
    { id: 'r1', type: 'resistor', name: 'R1', value: ohms, x: 0, y: 0 },
    { id: 'c1', type: 'capacitor', name: 'C1', value: farads, x: 0, y: 0 },
  ],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'n', name: 'N', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
});
// D8 ── L1 ── N ── R1 ── GND, read on A2.
const rlDesign = (ohms: string, henries: string): Design => ({
  components: [
    { id: 'g', type: 'ground', name: 'GND', x: 0, y: 0 },
    { id: 'r1', type: 'resistor', name: 'R1', value: ohms, x: 0, y: 0 },
    { id: 'l1', type: 'inductor', name: 'L1', value: henries, x: 0, y: 0 },
  ],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'l1', pinId: 'Pin1' }] },
    { id: 'n', name: 'N', connections: [{ componentId: 'l1', pinId: 'Pin2' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }] },
  ],
});
const refsOf = (d: Design) => new Map((d.components || []).map((c) => [c.id, c.name]));
const LEADS = { A2: 'n', D8: 'drv' };

/** The Studio's plan for a finding, as the request it would send. */
function planned(design: Design, kind: 'esr' | 'inductance', id: number): { finding: Finding; request: BurstRequest } {
  const finding = characterise(design, refsOf(design), LEADS, null, { caps: FAST_DEFAULT_CAPS, captures: {} }).findings.find((f) => f.kind === kind)!;
  assert.ok(finding && finding.fast, `${kind} can be planned: ${finding?.line}`);
  const p = finding.fast!;
  return { finding, request: { id, channel: p.channel, samples: p.samples, pin: p.pin, idle: p.idle, first: p.first, restMs: p.restMs, leadUs: p.leadUs, flipAt: p.flipAt } };
}
const measure = (design: Design, key: string, burst: Burst, request: BurstRequest, hello: ProbeHello) =>
  characterise(design, refsOf(design), LEADS, null, { caps: hello.burst!, captures: { [key]: { burst, request, caps: hello.burst!, vrefMv: hello.vrefMv } } }).findings.find((f) => f.key === key)!;

test('asked, the sketch says what its fast capture can do, and captures a steady lead at 14 converter clocks a sample',
  { skip: NO_TOOLCHAIN }, async () => {
    const b = await sketch();
    assert.equal(b.ok, true, b.stderr);
    const board = boot(b.hex, { datasheetAdc: true });
    board.setAnalog(3, 2.5);
    board.run(300);
    assert.equal(hellos(board)[0].burst, undefined);
    board.send(encodeAsk());
    board.run(60);
    const hello = hellos(board).pop()!;
    assert.deepEqual(hello.burst, FAST_DEFAULT_CAPS, 'the capabilities the Studio assumes are the ones the sketch states');
    assert.equal(hello.burst!.rate, Math.floor(CLOCK_HZ / 16 / 14), '16 MHz / 16 is the converter clock; one sample every 14 of them');
    board.run(2100);
    assert.deepEqual(hellos(board).pop()!.burst, FAST_DEFAULT_CAPS, 'and every later hello repeats them');

    const before = frames(board).length;
    const request: BurstRequest = { id: 41, channel: 3, samples: 512, pin: 0, idle: 0, first: 0, restMs: 0, leadUs: 0, flipAt: 0 };
    board.sampledAt.length = 0;
    board.send(encodeBurstRequest(request));
    board.run(600);
    const [burst] = captures(board);
    assert.ok(burst, 'the capture arrived whole, every line intact and the sum right');
    assert.deepEqual({ ...burst, data: [], elapsedUs: 0 }, { id: 41, status: 0, channel: 3, samples: 512, pin: 0, idle: 0, first: 0, flipAt: 0, elapsedUs: 0, bits: 10, data: [] });
    assert.ok(burst.data.every((v) => v === 512), `2.5 V of 5 V is 512 counts in every sample (${[...new Set(burst.data)].join(', ')})`);

    // the samples the converter took for the capture: the longest run 224 CPU cycles apart
    const gaps = board.sampledAt.slice(1).map((c, i) => c - board.sampledAt[i]);
    const first = gaps.findIndex((g, i) => g === 224 && gaps.slice(i, i + 511).every((x) => x === 224));
    assert.ok(first >= 0, `512 samples exactly 14 converter clocks (224 CPU cycles) apart (spacings seen: ${[...new Set(gaps.filter((g) => g < 400))].join(', ')})`);
    assert.ok(Math.abs(burst.elapsedUs - 512 * 14) <= 2, `the sketch\u2019s own timer says so too: ${burst.elapsedUs} \u00b5s for 512 samples`);

    // and the stream is as it was
    const after = frames(board);
    assert.ok(after.length - before >= 25, 'frames resume after the capture');
    after.forEach((f, i) => assert.equal(f.seq, i, 'no frame number is skipped or repeated'));
    assert.equal(board.decoder.bad + board.decoder.dropped, 0);
    const last = after[after.length - 1];
    assert.ok(Math.abs(countsToVolts(last.analog[3], hello.vrefMv, 10) - 2.5) <= 0.02, 'and still read at the stream\u2019s own converter speed');
    const lag = clockLag(board);
    const drift = lag[lag.length - 1] - lag[before - 1];
    assert.ok(Math.abs(drift) <= 2, `the probe\u2019s clock did not lose the 7 ms that interrupts were off for: it moved ${drift.toFixed(1)} ms against the chip\u2019s real time`);
  });

test('the sketch drives the edge, captures it, and the Studio reads the ESR and the capacitance back (simulated chip, simulated RC)',
  { skip: NO_TOOLCHAIN }, async () => {
    const b = await sketch();
    const board = boot(b.hex, { datasheetAdc: true });
    // as built: 9.1 µF with 3.3 Ω of ESR behind a 226 Ω resistor; the pin is 30 Ω high and 22 Ω low
    const circuit = new RcOnPin({ ohms: 226, farads: 9.1e-6, esr: 3.3, pinHigh: 30, pinLow: 22 });
    let was: PinLevel = 'input';
    const moved: Array<{ at: number; level: PinLevel; cycle: number }> = [];
    board.onPins(() => {
      const now = board.pin(8);
      if (now !== was) { was = now; circuit.set(now, board.seconds()); moved.push({ at: board.seconds(), level: now, cycle: Math.round(board.seconds() * CLOCK_HZ) }); }
    });
    board.setSource(2, (t) => circuit.node(t));
    board.run(300);
    board.send(encodeAsk());
    board.run(60);
    const hello = hellos(board).pop()!;

    const design = rcDesign('220', '10µF');
    const { finding, request } = planned(design, 'esr', 9);
    assert.equal(request.pin, 8);
    assert.equal(finding.state, 'ready');
    board.sampledAt.length = 0;
    board.send(encodeBurstRequest(request));
    board.run(request.restMs * 2 + 700);
    const [burst] = captures(board);
    assert.ok(burst && burst.status === 0, 'the capture arrived');

    // the pin: an input, low for the rest, high, low again, low for the rest, an input once more
    assert.deepEqual(moved.map((m) => m.level), ['low', 'high', 'low', 'input'], 'the pin is driven low, high, low and then released');
    assert.ok(moved[1].at - moved[0].at >= request.restMs / 1000 - 0.002, 'it rests low for the time asked before the edge');
    assert.ok(moved[3].at - moved[2].at >= request.restMs / 1000 - 0.002 && moved[3].at - moved[2].at < request.restMs / 1000 + 0.6, 'and again after, before it is let go');
    assert.equal(board.pin(8), 'input');
    for (let pin = 2; pin <= 13; pin++) if (pin !== 8) assert.equal(board.pin(pin), 'input', `D${pin} was never driven`);

    // the edge against the samples: the sample after the pin moved is taken about 2 µs later
    const at = (cycle: number) => board.sampledAt.findIndex((c) => c > cycle);
    const flipSample = board.sampledAt[at(moved[2].cycle)];
    const delay = (flipSample - moved[2].cycle) / CLOCK_HZ;
    assert.ok(Math.abs(delay - EDGE_LEAD_S) <= 0.6e-6, `the first sample after the edge is ${(delay * 1e6).toFixed(2)} \u00b5s after it; the analysis takes ${EDGE_LEAD_S * 1e6} \u00b5s`);
    const gaps = board.sampledAt.slice(1).map((c, i) => c - board.sampledAt[i]);
    const run = gaps.findIndex((g, i) => g === 224 && gaps.slice(i, i + request.samples - 1).every((x) => x === 224));
    assert.ok(run >= 0, `driving the pin does not disturb the spacing: every sample 224 cycles after the last (${[...new Set(gaps.filter((g) => g < 400))].join(', ')}; ${gaps.map((g, i) => (g !== 224 && g < 400 ? `${i}:${g}` : '')).filter(Boolean).join(' ')})`);
    assert.equal(at(moved[2].cycle) - (run), request.flipAt, 'and the pin flips just before the sample it was asked to');

    const f = measure(design, finding.key, burst, request, hello);
    assert.equal(f.state, 'measured', f.line);
    const m = f.measured!;
    if (m.kind !== 'esr') return assert.fail();
    assert.ok(m.ohms !== null && Math.abs(m.ohms - 3.3) <= m.plusMinus, `3.3 \u03a9 of ESR recovered within its own \u00b1: ${m.ohms?.toFixed(2)} \u00b1${m.plusMinus.toFixed(2)} \u03a9`);
    assert.ok(m.plusMinus < 1.5, 'and that \u00b1 is worth having');
    assert.ok(m.farads !== null && Math.abs(m.farads / 9.1e-6 - 1) <= m.faradsUncertainty, `9.1 \u00b5F recovered within its own \u00b1: ${((m.farads || 0) * 1e6).toFixed(2)} \u00b5F \u00b1${(m.faradsUncertainty * 100).toFixed(0)} %`);
    assert.ok(Math.abs(m.samplesPerSecond - 1e6 / 14) < 100, 'timed by the capture\u2019s own clock');

    // the stream carried on, in step with the chip's clock
    frames(board).forEach((fr, i) => assert.equal(fr.seq, i));
    const lag = clockLag(board);
    assert.ok(Math.abs(lag[lag.length - 1] - lag[5]) <= 2, 'and its clock kept time');
    assert.equal(board.decoder.bad + board.decoder.dropped, 0);
  });

test('an inductor: the current\u2019s rise is captured and the inductance read back; the pin is not let go while current flows',
  { skip: NO_TOOLCHAIN }, async () => {
    const b = await sketch();
    const board = boot(b.hex, { datasheetAdc: true });
    // as built: 82 mH with a 31 Ω winding above a 215 Ω resistor
    const circuit = new RlOnPin({ ohms: 215, henries: 0.082, dcr: 31, pinHigh: 30, pinLow: 22 });
    let was: PinLevel = 'input';
    const levels: PinLevel[] = [];
    board.onPins(() => {
      const now = board.pin(8);
      if (now !== was) { was = now; circuit.set(now, board.seconds()); levels.push(now); }
    });
    board.setSource(2, (t) => circuit.node(t));
    board.run(300);
    board.send(encodeAsk());
    board.run(60);
    const hello = hellos(board).pop()!;

    const design = rlDesign('220', '100mH');
    const { finding, request } = planned(design, 'inductance', 10);
    board.send(encodeBurstRequest(request));
    board.run(request.restMs * 2 + 700);
    const [burst] = captures(board);
    assert.ok(burst && burst.status === 0, 'the capture arrived');
    assert.deepEqual(levels, ['low', 'high', 'low', 'input']);
    assert.ok(circuit.releasedAt !== null && Math.abs(circuit.releasedAt) < 1e-6, `the current had died away before the pin was released (${((circuit.releasedAt || 0) * 1e6).toFixed(3)} \u00b5A): no flyback into the probe`);
    assert.ok(burst.data.slice(0, request.flipAt).every((v) => v === 0), 'the readings before the edge are the node at rest');

    const f = measure(design, finding.key, burst, request, hello);
    assert.equal(f.state, 'measured', f.line);
    const m = f.measured!;
    if (m.kind !== 'inductance') return assert.fail();
    assert.ok(Math.abs(m.henries / 0.082 - 1) <= m.uncertainty, `82 mH recovered within its own \u00b1: ${(m.henries * 1000).toFixed(1)} mH \u00b1${(m.uncertainty * 100).toFixed(0)} %`);
    assert.ok(m.uncertainty < 0.15);
    assert.ok(Math.abs(m.loopOhms - (215 + 31 + 30)) < 12, `the loop resistance is read from where the node settles: ${m.loopOhms.toFixed(0)} \u03a9`);
  });

test('a request the sketch cannot carry out is refused; a second one waits; line noise drives nothing',
  { skip: NO_TOOLCHAIN }, async () => {
    const b = await sketch();
    const board = boot(b.hex, { datasheetAdc: true });
    let driven = 0;
    board.onPins(() => { for (let pin = 2; pin <= 13; pin++) if (board.pin(pin) !== 'input') driven++; });
    board.run(300);
    const ok: BurstRequest = { id: 1, channel: 0, samples: 64, pin: 9, idle: 0, first: 1, restMs: 100, leadUs: 0, flipAt: 16 };
    for (const [bad, why] of [
      [{ ...ok, id: 2, samples: 513 }, 'more samples than it holds'],
      [{ ...ok, id: 3, samples: 0 }, 'no samples'],
      [{ ...ok, id: 4, channel: 6 }, 'a channel it does not have'],
      [{ ...ok, id: 5, pin: 1 }, 'the serial port\u2019s own pin'],
      [{ ...ok, id: 6, pin: 14 }, 'a pin past D13'],
      [{ ...ok, id: 7, restMs: 5001 }, 'too long a rest'],
      [{ ...ok, id: 8, leadUs: 400001 }, 'too long a lead'],
      [{ ...ok, id: 9, flipAt: 65 }, 'a flip past the end'],
    ] as Array<[BurstRequest, string]>) {
      const n = board.events.length;
      board.send(encodeBurstRequest(bad));
      board.run(40);
      const head = board.events.slice(n).find((e) => e.kind === 'burst-head');
      assert.ok(head && head.kind === 'burst-head' && head.head.id === bad.id && head.head.status === BURST_REFUSED, `${why} is refused`);
    }
    assert.equal(driven, 0, 'a refused request drives nothing');

    // damaged, cut and foreign lines
    const good = encodeBurstRequest({ ...ok, id: 20 });
    board.send(good.replace(',64,', ',65,') + good.slice(0, 20) + '\n' + 'AT+RESET\r\n' + `$${'9'.repeat(70)}\n` + good.trim().slice(0, -1) + '\n');
    board.run(300);
    assert.equal(driven, 0, 'a line whose checksum is wrong is not a command');
    assert.equal(captures(board).filter((c) => c.status === 0).length, 0);
    assert.equal(captures(board).length, 8, 'and it is not answered: only the eight refusals were');

    // the real one, and another on its heels
    board.send(good + encodeBurstRequest({ ...ok, id: 21 }));
    board.run(30);
    assert.equal(board.pin(9), 'low', 'the pin rests at its idle level first');
    const busy = board.events.find((e) => e.kind === 'burst-head' && e.head.id === 21);
    assert.ok(busy && busy.kind === 'burst-head' && busy.head.status === BURST_BUSY, 'a request that arrives during a capture is told to wait');
    board.run(500);
    const done = captures(board).filter((c) => c.status === 0);
    assert.equal(done.length, 1);
    assert.equal(done[0].id, 20);
    assert.equal(board.pin(9), 'input', 'and the pin is an input again');
    assert.equal(board.decoder.bad + board.decoder.dropped, 0);
  });

test('on avr8js\u2019s own converter model the capture is timed by the sketch\u2019s timer, whatever the spacing turns out to be',
  { skip: NO_TOOLCHAIN }, async () => {
    const b = await sketch();
    assert.equal(b.stderr, '', 'compiles with no warnings under -Wall');
    assert.ok(b.flashBytes < 8192, `flash ${b.flashBytes} B`);
    const board = boot(b.hex);
    board.setAnalog(0, 1.25);
    board.run(300);
    const from = board.seconds();
    board.send(encodeBurstRequest({ id: 3, channel: 0, samples: 512, pin: 0, idle: 0, first: 0, restMs: 0, leadUs: 0, flipAt: 0 }));
    board.run(40);
    const head = board.events.find((e) => e.kind === 'burst-head');
    assert.ok(head && head.kind === 'burst-head' && head.head.status === 0);
    if (!head || head.kind !== 'burst-head') return;
    // this model starts a conversion the moment it is asked for, so the spacing is 13 clocks plus the loop's own cycles
    const each = head.head.elapsedUs / 512;
    assert.ok(each > 13 && each < 14, `${each.toFixed(2)} \u00b5s a sample here, against 14 by the datasheet`);
    assert.ok(head.head.elapsedUs / 1e6 < board.seconds() - from, 'and no longer than the time that really passed');
    board.run(400);
    assert.ok(captures(board)[0].data.every((v) => v === 256));
  });
