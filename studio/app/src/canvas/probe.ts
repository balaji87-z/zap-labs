// P13 — the physical telemetry bridge, pure half: the wire protocol the probe
// firmware speaks (studio/probe/zap_probe), the stream decoder, the rolling
// per-channel summary and the comparison against the solver. No DOM, no
// React — the transports live in probelink.ts, the UI in ProbePanel.tsx.
//
// Protocol ZP1 — one ASCII line per message, NMEA-style:
//   $ZPH,1,<firmware>,<vref mV>,<frames/s>,<adc bits>*CS      hello
//   $ZPF,<seq>,<ms>,<a0>,…,<a5>,<digital mask hex>*CS         frame
// CS is the XOR of every byte between '$' and '*', two upper-case hex digits.
// seq wraps at 65536; the digital mask's bit 0 is D2, bit 11 is D13. Text
// rather than binary so any serial monitor can read it and a dropped byte
// costs one line, never the stream.
import type { Design } from './model.ts';
import { roleOf } from './solver.ts';

export const PROBE_BAUD = 115200;
export const PROBE_ANALOG = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'] as const;
export const PROBE_DIGITAL = ['D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13'] as const;
export const PROBE_CHANNELS: readonly string[] = [...PROBE_ANALOG, ...PROBE_DIGITAL];
const DIGITAL_MASK = (1 << PROBE_DIGITAL.length) - 1;
const MAX_LINE = 160;          // a frame is at most 60 bytes; longer is noise
const SEQ_MOD = 65536;
const RESTART_GAP = 1000;      // ten seconds of frames at 100 Hz

export interface ProbeHello {
  proto: number;
  firmware: string;
  vrefMv: number;      // the probe's measured supply = its ADC reference
  hz: number;          // frames per second
  adcBits: number;
}
export interface ProbeFrame {
  seq: number;
  ms: number;          // the probe's clock (millis)
  analog: number[];    // raw ADC counts, A0…A5
  dmask: number;       // bit 0 = D2 … bit 11 = D13
}

export function checksum(body: string): string {
  let x = 0;
  for (let i = 0; i < body.length; i++) x ^= body.charCodeAt(i) & 0xff;
  return x.toString(16).toUpperCase().padStart(2, '0');
}

const seal = (body: string) => `$${body}*${checksum(body)}\r\n`;

/** The exact bytes the firmware sends — the simulated probe and the tests use these. */
export function encodeHello(h: ProbeHello): string {
  return seal(`ZPH,${h.proto},${h.firmware},${h.vrefMv},${h.hz},${h.adcBits}`);
}
export function encodeFrame(f: ProbeFrame): string {
  const a = PROBE_ANALOG.map((_, i) => Math.max(0, Math.round(f.analog[i] || 0)));
  const mask = (f.dmask & DIGITAL_MASK).toString(16).toUpperCase();
  return seal(`ZPF,${f.seq % SEQ_MOD},${f.ms >>> 0},${a.join(',')},${mask}`);
}

export type ProbeEvent =
  | { kind: 'hello'; hello: ProbeHello }
  | { kind: 'frame'; frame: ProbeFrame }
  | { kind: 'bad'; reason: string }
  | { kind: 'other'; text: string };   // not ours: another sketch's Serial output

const UINT = /^\d{1,10}$/;
const uint = (s: string): number | null => (UINT.test(s) ? Number(s) : null);

export function parseLine(raw: string): ProbeEvent {
  const line = raw.trim();
  if (!line.startsWith('$ZP')) return { kind: 'other', text: line };
  const star = line.lastIndexOf('*');
  if (star < 0 || line.length - star !== 3) return { kind: 'bad', reason: 'truncated line' };
  const body = line.slice(1, star);
  if (checksum(body) !== line.slice(star + 1).toUpperCase()) return { kind: 'bad', reason: 'checksum mismatch' };
  const f = body.split(',');
  if (f[0] === 'ZPH') {
    if (f.length !== 6) return { kind: 'bad', reason: 'malformed hello' };
    const [proto, vrefMv, hz, adcBits] = [uint(f[1]), uint(f[3]), uint(f[4]), uint(f[5])];
    if (proto === null || vrefMv === null || hz === null || adcBits === null) return { kind: 'bad', reason: 'malformed hello' };
    if (proto !== 1) return { kind: 'bad', reason: `protocol ${proto} is not supported (this Studio speaks 1)` };
    if (vrefMv < 1000 || vrefMv > 6000 || hz < 1 || hz > 1000 || adcBits < 8 || adcBits > 16) return { kind: 'bad', reason: 'hello out of range' };
    return { kind: 'hello', hello: { proto, firmware: f[2].slice(0, 40), vrefMv, hz, adcBits } };
  }
  if (f[0] === 'ZPF') {
    if (f.length !== 4 + PROBE_ANALOG.length) return { kind: 'bad', reason: 'malformed frame' };
    const seq = uint(f[1]);
    const ms = uint(f[2]);
    const analog = f.slice(3, 3 + PROBE_ANALOG.length).map(uint);
    const maskText = f[3 + PROBE_ANALOG.length];
    if (seq === null || ms === null || seq >= SEQ_MOD || analog.some((v) => v === null || v > 65535) || !/^[0-9A-Fa-f]{1,3}$/.test(maskText)) {
      return { kind: 'bad', reason: 'malformed frame' };
    }
    return { kind: 'frame', frame: { seq, ms, analog: analog as number[], dmask: parseInt(maskText, 16) & DIGITAL_MASK } };
  }
  return { kind: 'bad', reason: 'unknown message' };
}

/** Reassembles lines from arbitrary chunks and counts what the stream lost. */
export class ProbeDecoder {
  frames = 0;
  bad = 0;
  dropped = 0;       // frames the sequence numbers say never arrived
  private buf = '';
  private skipping = false;
  private lastSeq: number | null = null;

  push(chunk: string): ProbeEvent[] {
    const out: ProbeEvent[] = [];
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.indexOf('\n');
      if (nl < 0) break;
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (this.skipping) { this.skipping = false; this.bad++; out.push({ kind: 'bad', reason: 'over-long line' }); continue; }
      if (!line.trim()) continue;
      const ev = parseLine(line);
      if (ev.kind === 'bad') this.bad++;
      if (ev.kind === 'frame') {
        if (this.lastSeq !== null) {
          const gap = (ev.frame.seq - this.lastSeq + SEQ_MOD) % SEQ_MOD;
          // gap 0 is a repeat; a jump this large is the probe restarting, not a loss
          if (gap > 1 && gap < RESTART_GAP) this.dropped += gap - 1;
        }
        this.lastSeq = ev.frame.seq;
        this.frames++;
      }
      if (ev.kind === 'hello') this.lastSeq = null;   // a (re)boot restarts the count
      out.push(ev);
    }
    // a line with no end in sight is not ours — drop it up to the next newline
    if (this.buf.length > MAX_LINE) { this.buf = ''; this.skipping = true; }
    return out;
  }
}

export const countsToVolts = (counts: number, vrefMv: number, adcBits: number) =>
  (counts / ((1 << adcBits) - 1)) * (vrefMv / 1000);

// ── the rolling summary ─────────────────────────────────────────────────────

export interface AnalogSummary { volts: number; min: number; max: number }
export interface DigitalSummary { high: boolean; toggling: boolean }
export interface ProbeSummary {
  analog: Record<string, AnalogSummary>;
  digital: Record<string, DigitalSummary>;
  samples: number;
  vref: number;        // volts
}

/** Mean / min / max of each analog channel and the level of each digital one over `frames`. */
export function summarise(frames: ProbeFrame[], hello: ProbeHello): ProbeSummary | null {
  if (!frames.length) return null;
  const analog: Record<string, AnalogSummary> = {};
  PROBE_ANALOG.forEach((ch, i) => {
    let sum = 0; let min = Infinity; let max = -Infinity;
    for (const f of frames) {
      const v = countsToVolts(f.analog[i], hello.vrefMv, hello.adcBits);
      sum += v; if (v < min) min = v; if (v > max) max = v;
    }
    analog[ch] = { volts: sum / frames.length, min, max };
  });
  const digital: Record<string, DigitalSummary> = {};
  const last = frames[frames.length - 1].dmask;
  PROBE_DIGITAL.forEach((ch, i) => {
    const bit = 1 << i;
    digital[ch] = { high: (last & bit) !== 0, toggling: frames.some((f) => (f.dmask & bit) !== (last & bit)) };
  });
  return { analog, digital, samples: frames.length, vref: hello.vrefMv / 1000 };
}

// ── the session: decoder + window + liveness, driven by whoever owns the clock ─

export type ProbeStatus = 'waiting' | 'live' | 'stale';
export interface ProbeSnapshot {
  status: ProbeStatus;
  hello: ProbeHello | null;
  summary: ProbeSummary | null;
  frames: number;
  bad: number;
  dropped: number;
  foreign: number;       // lines that were not probe messages at all
  recorded: number;
}

export const PROBE_WINDOW_MS = 500;     // the averaging window
export const PROBE_STALE_MS = 1000;     // no frame for this long → stale
export const PROBE_RECORD_CAP = 120_000; // 20 min at 100 frames/s

export class ProbeSession {
  private decoder = new ProbeDecoder();
  private hello: ProbeHello | null = null;
  private window: { at: number; frame: ProbeFrame }[] = [];
  private lastFrameAt = -Infinity;
  private foreign = 0;
  private recording = false;
  private record: ProbeFrame[] = [];

  feed(chunk: string, now: number): void {
    for (const ev of this.decoder.push(chunk)) {
      if (ev.kind === 'hello') this.hello = ev.hello;
      else if (ev.kind === 'other') this.foreign++;
      else if (ev.kind === 'frame') {
        this.lastFrameAt = now;
        this.window.push({ at: now, frame: ev.frame });
        if (this.recording && this.record.length < PROBE_RECORD_CAP) this.record.push(ev.frame);
      }
    }
    const cutoff = now - PROBE_WINDOW_MS;
    while (this.window.length && this.window[0].at < cutoff) this.window.shift();
  }

  snapshot(now: number): ProbeSnapshot {
    const fresh = now - this.lastFrameAt <= PROBE_STALE_MS;
    // frames are only volts once the hello has said what a count is worth
    const usable = !!this.hello && fresh;
    const cutoff = now - PROBE_WINDOW_MS;
    const frames = this.window.filter((w) => w.at >= cutoff).map((w) => w.frame);
    return {
      status: usable ? 'live' : this.decoder.frames > 0 && this.hello ? 'stale' : 'waiting',
      hello: this.hello,
      summary: usable && this.hello ? summarise(frames, this.hello) : null,
      frames: this.decoder.frames,
      bad: this.decoder.bad,
      dropped: this.decoder.dropped,
      foreign: this.foreign,
      recorded: this.record.length,
    };
  }

  setRecording(on: boolean): void {
    if (on && !this.recording) this.record = [];
    this.recording = on;
  }
  get isRecording(): boolean { return this.recording; }
  recordedFrames(): ProbeFrame[] { return this.record; }
  get lastHello(): ProbeHello | null { return this.hello; }
}

// ── which probe lead is on which net ─────────────────────────────────────────

/** channel → net id. A channel that is absent is not connected. */
export type ProbeMap = Record<string, string>;

export const netKey = (n: { id: string; name?: string }) => n.name || n.id;

/**
 * The obvious starting point: when the design has a controller, a probe lead
 * named like one of its pins sits on that pin's net.
 */
export function suggestMap(design: Design): ProbeMap {
  const map: ProbeMap = {};
  const mcu = (design.components || []).find((c) => c && roleOf(c) === 'mcu');
  if (!mcu) return map;
  for (const net of design.nets || []) {
    for (const cn of net.connections || []) {
      if (cn.componentId !== mcu.id) continue;
      const pin = String(cn.pinId || '').toUpperCase();
      if (PROBE_CHANNELS.includes(pin) && !(pin in map)) map[pin] = net.id;
    }
  }
  return map;
}

/** Drops entries whose channel or net no longer exists. */
export function cleanMap(map: ProbeMap, design: Design): ProbeMap {
  const ids = new Set((design.nets || []).map((n) => n.id));
  const out: ProbeMap = {};
  for (const ch of PROBE_CHANNELS) if (map[ch] && ids.has(map[ch])) out[ch] = map[ch];
  return out;
}

// ── compare: what the solver predicts vs. what the probe reads ───────────────

// An analog reading agrees when it is within ±(0.10 V + 5 %) of the prediction:
// the ADC and its reference are good to a few tens of mV, and 5 % is the
// tolerance of the resistors most boards are built from.
export const PROBE_TOL_ABS = 0.1;
export const PROBE_TOL_REL = 0.05;
export const toleranceFor = (predicted: number) => PROBE_TOL_ABS + PROBE_TOL_REL * Math.abs(predicted);

// A swing this large inside one window is a signal that is moving (PWM, a
// blink), so the mean is what is compared and the row says so.
const SWING_V = 0.5;
// The ATmega328P's input thresholds: below 0.3·Vcc reads LOW, above 0.6·Vcc HIGH.
const VIL = 0.3;
const VIH = 0.6;
// Its inputs are only rated from −0.5 V to Vcc + 0.5 V.
const OVER_V = 0.5;

export type CompareStatus =
  | 'match' | 'diverges'
  | 'unsafe'          // the design puts a voltage on this net the probe input must not see
  | 'changing'        // a digital line that toggled inside the window — not compared
  | 'no-prediction'   // mapped, but the solver has no voltage for the net
  | 'no-signal'       // mapped, but the probe is not delivering frames
  | 'unmapped';

export interface CompareRow {
  channel: string;
  kind: 'analog' | 'digital';
  netId: string | null;
  net: string | null;          // the net's label
  measured: string;            // formatted reading, '—' when there is none
  measuredVolts: number | null;
  predicted: string;
  predictedVolts: number | null;
  delta: number | null;        // measured − predicted, analog only
  status: CompareStatus;
  note: string;
}

const fmtVolts = (v: number) => `${v.toFixed(2)} V`;

function analogNote(measured: number, predicted: number, vref: number): string {
  const tol = toleranceFor(predicted);
  if (measured <= PROBE_TOL_ABS && predicted > tol) {
    return 'Reads 0 V. The lead may be off the net, or the net is unpowered or shorted to ground.';
  }
  if (measured >= vref - PROBE_TOL_ABS && predicted < vref - tol) {
    return 'Reads the supply rail. Look for a short to supply or an open path to ground.';
  }
  const pct = predicted !== 0 ? Math.round((Math.abs(measured - predicted) / Math.abs(predicted)) * 100) : null;
  const dir = measured > predicted ? 'above' : 'below';
  return pct !== null && pct < 1000
    ? `${pct} % ${dir} the prediction. A fitted part differs from the design, or is out of tolerance.`
    : `${fmtVolts(Math.abs(measured - predicted))} ${dir} the prediction.`;
}

/**
 * One row per probe channel. `predicted` is the solver's net voltages keyed by
 * netKey(); null means there is no solve to compare against.
 */
export function compareProbe(
  design: Design,
  map: ProbeMap,
  summary: ProbeSummary | null,
  predicted: Record<string, number> | null,
): CompareRow[] {
  const nets = new Map((design.nets || []).map((n) => [n.id, n]));
  return PROBE_CHANNELS.map((channel): CompareRow => {
    const kind = channel.startsWith('A') ? 'analog' : 'digital';
    const a = summary?.analog[channel];
    const d = summary?.digital[channel];
    const measuredVolts = kind === 'analog' && a ? a.volts : null;
    const measured = kind === 'analog'
      ? (a ? fmtVolts(a.volts) : '—')
      : (d ? (d.toggling ? 'toggling' : d.high ? 'HIGH' : 'LOW') : '—');
    const net = map[channel] ? nets.get(map[channel]) : undefined;
    const base = {
      channel, kind, netId: net ? net.id : null, net: net ? netKey(net) : null,
      measured, measuredVolts, predicted: '—', predictedVolts: null, delta: null, note: '',
    } satisfies Partial<CompareRow>;
    if (!net) return { ...base, status: 'unmapped' };

    const pv = predicted ? predicted[netKey(net)] : undefined;
    const has = typeof pv === 'number' && Number.isFinite(pv);
    const vref = summary?.vref ?? 5;
    if (has && (pv > vref + OVER_V || pv < -OVER_V)) {
      return {
        ...base, predicted: fmtVolts(pv), predictedVolts: pv, status: 'unsafe',
        note: `The design puts ${fmtVolts(pv)} on this net. The probe input is rated 0 to ${vref.toFixed(1)} V: do not connect it here without a divider.`,
      };
    }
    if (!summary) return { ...base, predicted: has ? fmtVolts(pv) : '—', predictedVolts: has ? pv : null, status: 'no-signal' };
    if (!has) {
      return { ...base, status: 'no-prediction', note: predicted ? 'The solver has no voltage for this net.' : '' };
    }

    if (kind === 'analog' && a) {
      const delta = a.volts - pv;
      const swing = a.max - a.min > SWING_V;
      const ok = Math.abs(delta) <= toleranceFor(pv);
      return {
        ...base, predicted: fmtVolts(pv), predictedVolts: pv, delta,
        status: ok ? 'match' : 'diverges',
        note: ok
          ? (swing ? 'The signal is moving; its average is compared.' : '')
          : analogNote(a.volts, pv, vref),
      };
    }
    const level = pv >= VIH * vref ? 'HIGH' : pv <= VIL * vref ? 'LOW' : null;
    const predictedText = level || fmtVolts(pv);
    if (!d) return { ...base, predicted: predictedText, predictedVolts: pv, status: 'no-signal' };
    if (!level) {
      return {
        ...base, predicted: predictedText, predictedVolts: pv, status: 'no-prediction',
        note: 'The predicted voltage is between the logic thresholds, so neither level is expected. Use an analog lead here.',
      };
    }
    if (d.toggling) {
      return { ...base, predicted: predictedText, predictedVolts: pv, status: 'changing', note: 'The line is toggling, so a single level is not compared.' };
    }
    const ok = (level === 'HIGH') === d.high;
    return {
      ...base, predicted: predictedText, predictedVolts: pv,
      status: ok ? 'match' : 'diverges',
      note: ok ? '' : `Reads ${d.high ? 'HIGH' : 'LOW'} where ${level} is predicted. Check the wiring on this net and that the same program is running.`,
    };
  });
}

export interface CompareTally { mapped: number; match: number; diverges: number; unsafe: number }
export function tallyCompare(rows: CompareRow[]): CompareTally {
  const t = { mapped: 0, match: 0, diverges: 0, unsafe: 0 };
  for (const r of rows) {
    if (r.status === 'unmapped') continue;
    t.mapped++;
    if (r.status === 'match') t.match++;
    else if (r.status === 'diverges') t.diverges++;
    else if (r.status === 'unsafe') t.unsafe++;
  }
  return t;
}

// ── recording ───────────────────────────────────────────────────────────────

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The recorded frames as CSV: volts per analog channel, 0/1 per digital one. */
export function recordingCsv(frames: ProbeFrame[], hello: ProbeHello, design: Design, map: ProbeMap): string {
  const nets = new Map((design.nets || []).map((n) => [n.id, n]));
  const label = (ch: string) => {
    const n = map[ch] ? nets.get(map[ch]) : undefined;
    return n ? `${ch} (${netKey(n)})` : ch;
  };
  const head = ['seq', 'probe_ms', ...PROBE_ANALOG.map((ch) => `${label(ch)} [V]`), ...PROBE_DIGITAL.map(label)];
  const lines = [
    `# ${hello.firmware}, reference ${(hello.vrefMv / 1000).toFixed(3)} V, ${hello.hz} frames/s, ${hello.adcBits}-bit ADC`,
    head.map(csvCell).join(','),
  ];
  for (const f of frames) {
    lines.push([
      f.seq, f.ms,
      ...PROBE_ANALOG.map((_, i) => countsToVolts(f.analog[i], hello.vrefMv, hello.adcBits).toFixed(4)),
      ...PROBE_DIGITAL.map((_, i) => ((f.dmask >> i) & 1)),
    ].join(','));
  }
  return lines.join('\n') + '\n';
}
