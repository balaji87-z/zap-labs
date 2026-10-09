// MCU worker (P12b §6/§4.4): boots the compiled sketch on an ATmega328P and
// ticks it while the sim runs. Pin state changes (D0–D13, the pins a program
// can drive) are posted to the main thread, which re-solves the board with
// those pins as sources — the classic blink visibly blinks the canvas LED.
//
// avr8js 0.21.1 in THIS build (the P12a harness proved it): `new CPU(words)`
// takes the program as a Uint16Array; `avrInstruction(cpu)` is void and
// advances pc/cycles in place; peripherals self-register clock events with
// `cpu.addClockEvent` and fire via `cpu.tick()` — WITHOUT attached timer +
// port + USART peripherals, Arduino's `delay()` never returns (the P12b
// debug: D13 went HIGH and stayed: timer0's overflow ISR feeds millis()).
// Peripherals must also stay referenced at module scope (GC safety).
import { CPU, avrInstruction, AVRTimer, AVRIOPort, AVRUSART, timer0Config, portBConfig, portCConfig, portDConfig, usart0Config } from 'avr8js';

const CLOCK_HZ = 16_000_000;
const TICK_MS = 40;                             // real-time tick
const CYCLES_PER_TICK = CLOCK_HZ * TICK_MS / 1000;  // TRUE 1× (56+ Mcyc/s measured → ~11 ms wall per tick)
const DDRB = 0x24, PORTB = 0x25, DDRD = 0x2a, PORTD = 0x2b;

export function hexToFlash(hex: string): Uint16Array {
  const raw = new Uint8Array(32768);            // ATmega328P: 32 KB = 16 K words
  for (const line of String(hex || '').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    if (!s.startsWith(':')) throw new Error('bad record start');
    const bytes: number[] = [];
    for (let i = 1; i < s.length; i += 2) bytes.push(parseInt(s.slice(i, i + 2), 16));
    const [len, hi, lo, type] = bytes;
    if (bytes.length !== len + 5) throw new Error('record length mismatch');
    const sum = bytes.reduce((a, b) => a + b, 0) & 0xff;
    if (sum !== 0) throw new Error('checksum mismatch');
    if (type === 0) {
      const addr = (hi << 8) | lo;
      for (let i = 0; i < len; i++) raw[addr + i] = bytes[4 + i];
    } else if (type === 1) break;
  }
  return new Uint16Array(raw.buffer);
}

let cpu: CPU | null = null;
// Peripheral singletons — constructed per boot and kept reachable so their
// clock events / pin listeners never get collected mid-run.
let timer0: AVRTimer | null = null;
let portB: AVRIOPort | null = null;
let portC: AVRIOPort | null = null;
let portD: AVRIOPort | null = null;
let usart0: AVRUSART | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
// remembered output latch for change detection: pin → high?
let lastOut: Record<string, boolean> = {};
let simMs = 0;

function pollPins(): Array<{ pin: string; high: boolean }> {
  if (!cpu) return [];
  const out: Array<{ pin: string; high: boolean }> = [];
  const dDDR = cpu.data[DDRD], dPort = cpu.data[PORTD];
  for (let i = 0; i <= 7; i++) {
    const name = `D${i}`;
    const high = (dDDR & (1 << i)) !== 0 && (dPort & (1 << i)) !== 0;   // only driven outputs notify
    const prev = lastOut[name];
    if (prev === undefined ? high : prev !== high) out.push({ pin: name, high });
    lastOut[name] = high;
  }
  const bDDR = cpu.data[DDRB], bPort = cpu.data[PORTB];
  for (let i = 0; i <= 5; i++) {
    const name = `D${i + 8}`;
    const high = (bDDR & (1 << i)) !== 0 && (bPort & (1 << i)) !== 0;
    const prev = lastOut[name];
    if (prev === undefined ? high : prev !== high) out.push({ pin: name, high });
    lastOut[name] = high;
  }
  return out;
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data || {};
  if (m.type === 'start') {
    try {
      cpu = new CPU(hexToFlash(m.hex));
      timer0 = new AVRTimer(cpu, timer0Config);
      portB = new AVRIOPort(cpu, portBConfig);
      portC = new AVRIOPort(cpu, portCConfig);
      portD = new AVRIOPort(cpu, portDConfig);
      usart0 = new AVRUSART(cpu, usart0Config, CLOCK_HZ);
    } catch (err) {
      (self as unknown as Worker).postMessage({ type: 'error', message: String(err) });
      return;
    }
    lastOut = {};
    simMs = 0;
    (self as unknown as Worker).postMessage({ type: 'boot', ok: true });
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (!cpu || !timer0 || !portB || !portC || !portD || !usart0) return;   // peripherals referenced → GC-safe
      for (let i = 0; i < CYCLES_PER_TICK; i++) {
        avrInstruction(cpu);
        cpu.tick();   // timers → interrupts fire on schedule (delay() works)
      }
      simMs += TICK_MS;
      const changed = pollPins();
      (self as unknown as Worker).postMessage({
        type: 'tick', simMs: +simMs.toFixed(2), cycles: cpu.cycles, pins: changed,
      });
    }, TICK_MS);
    return;
  }
  if (m.type === 'stop') {
    if (timer) clearInterval(timer);
    timer = null;
    cpu = null;
    timer0 = portB = portC = portD = usart0 = null;
    (self as unknown as Worker).postMessage({ type: 'stopped' });
  }
};
