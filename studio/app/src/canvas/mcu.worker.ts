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
import { CPU, avrInstruction, AVRTimer, AVRIOPort, AVRUSART, AVRADC, timer0Config, timer1Config, timer2Config, portBConfig, portCConfig, portDConfig, usart0Config, adcConfig } from 'avr8js';

const CLOCK_HZ = 16_000_000;
const TICK_MS = 40;                             // real-time wall tick
const BASE_CYCLES_PER_TICK = CLOCK_HZ * TICK_MS / 1000;  // TRUE 1× (56+ Mcyc/s measured → ~11 ms wall per tick)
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
let timer1: AVRTimer | null = null;
let timer2: AVRTimer | null = null;
let portB: AVRIOPort | null = null;
let portC: AVRIOPort | null = null;
let portD: AVRIOPort | null = null;
let usart0: AVRUSART | null = null;
let adc: AVRADC | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
// remembered output latch for change detection: pin → high?
let lastOut: Record<string, boolean> = {};
// §4.5b — the last PWM duty posted per pin (so a level change re-solves)
let lastVolts: Record<string, number> = {};
let simMs = 0;
let speed = 1;                                  // §4.4 — cycles-per-tick multiplier
/* §4.5b — the analog pins' latest known voltages (A0–A5 → volts). The main
   thread posts these from the solver's node voltages after every solve, so
   analogRead() measures the actual circuit the user drew. Default 0 V. */
let analogVolts: Record<string, number> = { A0: 0, A1: 0, A2: 0, A3: 0, A4: 0, A5: 0 };

/** Push the solver's node voltages into the ADC's channel registers. The
    mapping A0–A5 → channels 0–5 is the ATmega328P's datasheet default. */
function applyAnalogVolts(): void {
  if (!adc) return;
  for (const [pin, v] of Object.entries(analogVolts)) {
    const ch = Number(pin.slice(1));
    if (Number.isInteger(ch) && ch >= 0 && ch < (adcConfig.numChannels || 8)) {
      adc.channelValues[ch] = Math.max(0, Math.min(v, adc.avcc));
    }
  }
}

/* §4.5b — PWM duty tracking. analogWrite() drives a pin through the timer's
   hardware output compare, which toggles ~490 Hz — far faster than the 25 Hz
   tick pollPins runs at. Edge detection on PORTB/PORTD therefore never sees a
   stable level (the waveform cancels between samples) and the solver never
   learns the pin is driven. Instead, sample the timer's duty directly and post
   the pin as a level: the average of the PWM waveform is the honest drive.
   lastDuty[pin] holds the last duty posted, so a level change re-solves. */
const PWM_PINS: Record<string, { timer: () => AVRTimer | null; ch: 'A' | 'B' }> = {
  // timer1 (16-bit): OC1A → D9, OC1B → D10
  D9: { timer: () => timer1, ch: 'A' },
  D10: { timer: () => timer1, ch: 'B' },
  // timer2 (8-bit): OC2A → D11, OC2B → D3
  D11: { timer: () => timer2, ch: 'A' },
  D3: { timer: () => timer2, ch: 'B' },
  // timer0 has no PWM output pins wired on the Uno.
};

/** A timer's current duty cycle (0–255) when it is running in fast-PWM mode,
    else null. avr8js 0.21.1 exposes the running counters on the instance. */
function timerDuty(t: AVRTimer | null, ch: 'A' | 'B'): number | null {
  if (!t) return null;
  // avr8js tracks OCR/TCNT internally; read them through the CPU's data space
  // (the peripheral's register addresses) so we see the live waveform state.
  const duty = ch === 'A' ? (t as unknown as { ocrA: number }).ocrA : (t as unknown as { ocrB: number }).ocrB;
  const top = (t as unknown as { topValue: number }).topValue;
  const mode = (t as unknown as { timerMode: number }).timerMode;
  // fast PWM: duty 0 → always low, duty == top → always high (non-inverting).
  if (typeof duty !== 'number' || typeof top !== 'number' || top <= 0) return null;
  if (mode === undefined) return null;
  return Math.max(0, Math.min(255, Math.round((duty / top) * 255)));
}

function pollPins(): Array<{ pin: string; high: boolean; volts?: number }> {
  if (!cpu) return [];
  const out: Array<{ pin: string; high: boolean; volts?: number }> = [];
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
  // §4.5b — PWM pins post their average DC level (duty/255 × Vcc), not an edge.
  for (const [pin, cfg] of Object.entries(PWM_PINS)) {
    const duty = timerDuty(cfg.timer(), cfg.ch);
    if (duty === null) continue;
    const volts = Math.max(0, Math.min(5, (duty / 255) * 5));
    const prev = lastVolts[pin];
    if (prev === undefined || Math.abs(prev - volts) > 0.05) out.push({ pin, high: volts > 0, volts: +volts.toFixed(3) });
    lastVolts[pin] = volts;
  }
  return out;
}

// One virtual-time tick: `speed` × the 1× cycle budget. Posts pin edges so the
// main thread re-solves the board. The virtual dt advances TICK_MS × speed — a
// 10× clock runs 400 virtual ms per 40 ms wall tick. Exported for unit tests.
export function runTick(): number {
  if (!cpu || !timer0 || !timer1 || !timer2 || !portB || !portC || !portD || !usart0 || !adc) return 0;   // peripherals referenced → GC-safe
  applyAnalogVolts();                        // §4.5b — the ADC reads the solved board
  const cycles = BASE_CYCLES_PER_TICK * speed;
  for (let i = 0; i < cycles; i++) {
    avrInstruction(cpu);
    cpu.tick();   // timers → interrupts fire on schedule (delay() works)
  }
  const dt = TICK_MS * speed;
  simMs += dt;
  const changed = pollPins();
  (self as unknown as Worker).postMessage({
    type: 'tick', simMs: +simMs.toFixed(2), cycles: cpu.cycles, pins: changed,
  });
  return dt;
}

function arm(intervalMs: number) {
  if (timer) clearInterval(timer);
  timer = setInterval(() => { runTick(); }, intervalMs);
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data || {};
  if (m.type === 'start') {
    try {
      cpu = new CPU(hexToFlash(m.hex));
      timer0 = new AVRTimer(cpu, timer0Config);
      timer1 = new AVRTimer(cpu, timer1Config);   // §4.5b — OC1A/OC1B PWM (D9/D10)
      timer2 = new AVRTimer(cpu, timer2Config);   // §4.5b — OC2A/OC2B PWM (D3/D11)
      portB = new AVRIOPort(cpu, portBConfig);
      portC = new AVRIOPort(cpu, portCConfig);    // the analog pins live on PORTC
      portD = new AVRIOPort(cpu, portDConfig);
      usart0 = new AVRUSART(cpu, usart0Config, CLOCK_HZ);
      adc = new AVRADC(cpu, adcConfig);
      adc.avcc = 5;                               // the Uno's reference rail
      // §4.5a — every line the sketch prints lands in the Serial monitor.
      usart0.onLineTransmit = (line: string) => {
        (self as unknown as Worker).postMessage({ type: 'serial', line });
      };
      applyAnalogVolts();
    } catch (err) {
      (self as unknown as Worker).postMessage({ type: 'error', message: String(err) });
      return;
    }
    lastOut = {};
    lastVolts = {};
    simMs = 0;
    speed = m.speed ?? 1;
    (self as unknown as Worker).postMessage({ type: 'boot', ok: true });
    arm(TICK_MS);
    return;
  }
  // §4.4 — virtual-time controls. The main thread owns the phase; the worker
  // only re-scales or halts its loop to match.
  if (m.type === 'speed') {
    speed = m.speed ?? speed;
    if (timer) arm(TICK_MS);                    // re-arm with the new cycle budget
    return;
  }
  if (m.type === 'pause') {
    if (timer) clearInterval(timer);
    timer = null;
    return;
  }
  if (m.type === 'resume') {
    if (!timer && cpu) arm(TICK_MS);
    return;
  }
  if (m.type === 'analog') {
    // §4.5b — the solver's node voltages, applied to the ADC each tick.
    const v = m.volts as Record<string, number> | undefined;
    if (v) for (const k of Object.keys(analogVolts)) if (typeof v[k] === 'number') analogVolts[k] = v[k];
    return;
  }
  if (m.type === 'step') {
    if (!timer && cpu) {
      runTick();                                 // exactly one tick, then hold
    }
    return;
  }
  if (m.type === 'stop') {
    if (timer) clearInterval(timer);
    timer = null;
    cpu = null;
    timer0 = timer1 = timer2 = null;
    portB = portC = portD = null;
    usart0 = null;
    adc = null;
    (self as unknown as Worker).postMessage({ type: 'stopped' });
  }
};
