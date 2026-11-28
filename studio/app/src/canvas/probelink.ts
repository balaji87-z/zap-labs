// P13 — the telemetry bridge's live half: where the probe's bytes come from
// (a USB serial port, a local WebSocket relay, or a simulated probe that needs
// no hardware), and the controller that owns one connection for the whole
// workspace. The connection outlives the Probe panel, which is unmounted
// whenever another dock tab is showing.
//
// The probe is a run-scoped accessory: nothing here touches the saved design.
// Only the lead-to-net map is kept, in this browser, per project. The last
// recording is kept in memory, and what it says about the board's parts
// (characterise.ts) is published beside the comparison.
import { create } from 'zustand';
import {
  ProbeSession, encodeFrame, encodeHello, compareProbe, tallyCompare, suggestMap, cleanMap, recordingCsv, netKey,
  PROBE_BAUD, PROBE_ANALOG, PROBE_DIGITAL,
} from './probe.ts';
import type { ProbeSnapshot, ProbeMap, CompareRow, CompareTally, ProbeHello, ProbeFrame } from './probe.ts';
import { characterise, datasetJson } from './characterise.ts';
import type { Characterisation } from './characterise.ts';
import { addMeasurements, emptyLibrary, libraryJson, mergeLibraries, parseLibrary, removeEntry } from './partlib.ts';
import type { PartLibrary } from './partlib.ts';
import type { Design } from './model.ts';

export type ProbeSource = 'serial' | 'relay' | 'sim';

export interface ProbeTransport {
  readonly source: ProbeSource;
  /** Resolves once bytes can flow. `onClose` fires only for a close the caller did not ask for. */
  open(onData: (text: string) => void, onClose: (reason: string) => void): Promise<void>;
  close(): Promise<void>;
}

/** The user closed the browser's port picker: not an error, nothing to report. */
export class ProbeCancelled extends Error {}

// ── USB serial (WebSerial: Chromium browsers) ────────────────────────────────

interface SerialPortLike {
  open(opts: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
}
interface SerialLike { requestPort(): Promise<SerialPortLike> }

const serialApi = (): SerialLike | null =>
  (typeof navigator !== 'undefined' && (navigator as unknown as { serial?: SerialLike }).serial) || null;

export const webSerialAvailable = () => !!serialApi();

export class WebSerialTransport implements ProbeTransport {
  readonly source = 'serial' as const;
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private closing = false;

  async open(onData: (text: string) => void, onClose: (reason: string) => void): Promise<void> {
    const serial = serialApi();
    if (!serial) throw new Error('This browser has no serial port access. Use Chrome or Edge, or the relay.');
    let port: SerialPortLike;
    try {
      port = await serial.requestPort();
    } catch (e) {
      if ((e as { name?: string }).name === 'NotFoundError') throw new ProbeCancelled();
      throw new Error('This page is not allowed to use serial ports.');
    }
    try {
      await port.open({ baudRate: PROBE_BAUD });
    } catch {
      throw new Error('Could not open the port. Close anything else that is using it, such as the Arduino IDE\u2019s Serial Monitor, then try again.');
    }
    this.port = port;
    void this.pump(port, onData, onClose);
  }

  private async pump(port: SerialPortLike, onData: (text: string) => void, onClose: (reason: string) => void) {
    const decoder = new TextDecoder();
    let failures = 0;
    let ended = false;
    // A framing or overrun error fails one read and the port hands out a new
    // stream; a lost device leaves `readable` null or ends the stream.
    while (port.readable && !this.closing && !ended && failures < 5) {
      const reader = port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { ended = true; break; }
          if (value) { failures = 0; onData(decoder.decode(value, { stream: true })); }
        }
      } catch {
        failures++;
      } finally {
        reader.releaseLock();
        this.reader = null;
      }
    }
    if (this.closing) return;
    await port.close().catch(() => {});
    onClose('The probe stopped responding. Check the USB cable, then connect again.');
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.reader?.cancel().catch(() => {});
    await this.port?.close().catch(() => {});
    this.port = null;
  }
}

// ── the relay (studio/probe/relay.js) for browsers without WebSerial ─────────

// The address is fixed: the studio host's Content-Security-Policy allows exactly this one.
export const RELAY_URL = 'ws://127.0.0.1:8787';

export class RelayTransport implements ProbeTransport {
  readonly source = 'relay' as const;
  private ws: WebSocket | null = null;
  private closing = false;
  private url: string;

  constructor(url: string = RELAY_URL) { this.url = url; }

  open(onData: (text: string) => void, onClose: (reason: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      let opened = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch {
        reject(new Error(`${this.url} is not an address the relay can be reached at.`));
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const decoder = new TextDecoder();
      ws.onopen = () => { opened = true; resolve(); };
      ws.onmessage = (e) => {
        onData(typeof e.data === 'string' ? e.data : decoder.decode(e.data as ArrayBuffer, { stream: true }));
      };
      ws.onclose = () => {
        if (this.closing) return;
        if (opened) onClose('The relay closed the connection.');
        else reject(new Error(`No relay answered at ${this.url}. Start it with: node studio/probe/relay.js. If it is running, the browser is blocking the connection: allow this site to reach devices on your local network.`));
      };
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.ws?.close();
    this.ws = null;
  }
}

// ── the simulated probe: no hardware ────────────────────────────────────────

export const SIM_HELLO: ProbeHello = { proto: 1, firmware: 'simulated-probe/1.0', vrefMv: 5000, hz: 100, adcBits: 10 };
const SIM_VREF = SIM_HELLO.vrefMv / 1000;
const SIM_FULL = (1 << SIM_HELLO.adcBits) - 1;

/**
 * One frame of what a probe on these node voltages would send: 10-bit
 * conversions with a count of noise, and digital inputs with the ATmega's
 * thresholds (a voltage between them keeps the previous level). A lead with
 * no voltage, or the faulted one, reads 0 V.
 */
export function simulateFrame(
  seq: number, ms: number, volts: Record<string, number | undefined>, prevMask: number,
  fault: string | null, rand: () => number = Math.random,
) {
  const at = (ch: string) => (ch === fault ? 0 : Math.max(0, Math.min(SIM_VREF, volts[ch] ?? 0)));
  const analog = PROBE_ANALOG.map((ch) => {
    const noise = Math.floor(rand() * 3) - 1;
    return Math.max(0, Math.min(SIM_FULL, Math.round((at(ch) / SIM_VREF) * SIM_FULL) + noise));
  });
  let dmask = 0;
  PROBE_DIGITAL.forEach((ch, i) => {
    const v = at(ch);
    const high = v >= 0.6 * SIM_VREF ? true : v <= 0.3 * SIM_VREF ? false : (prevMask & (1 << i)) !== 0;
    if (high) dmask |= 1 << i;
  });
  return { seq, ms, analog, dmask };
}

export class SimulatedTransport implements ProbeTransport {
  readonly source = 'sim' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private read: () => { volts: Record<string, number | undefined>; fault: string | null };

  constructor(read: () => { volts: Record<string, number | undefined>; fault: string | null }) { this.read = read; }

  async open(onData: (text: string) => void): Promise<void> {
    const started = performance.now();
    let sent = 0;
    let mask = 0;
    this.timer = setInterval(() => {
      const ms = performance.now() - started;
      const due = Math.min(Math.floor((ms * SIM_HELLO.hz) / 1000) - sent + 1, 50);
      let bytes = '';
      for (let i = 0; i < due; i++) {
        if (sent % (2 * SIM_HELLO.hz) === 0) bytes += encodeHello(SIM_HELLO);
        const { volts, fault } = this.read();
        const f = simulateFrame(sent, Math.round((sent * 1000) / SIM_HELLO.hz), volts, mask, fault);
        mask = f.dmask;
        bytes += encodeFrame(f);
        sent++;
      }
      // a serial port delivers bytes in pieces that ignore line boundaries
      const cut = Math.floor(bytes.length / 3);
      if (cut) onData(bytes.slice(0, cut));
      if (bytes.length > cut) onData(bytes.slice(cut));
    }, 40);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// ── the store and the controller ─────────────────────────────────────────────

export interface ProbeState {
  phase: 'off' | 'connecting' | 'on';
  source: ProbeSource | null;
  error: string | null;
  snap: ProbeSnapshot | null;
  openMs: number;            // how long the connection has been up
  recording: boolean;
  fault: string | null;      // simulated probe only: the lead that reads 0 V
  map: ProbeMap;
  mapEdited: boolean;        // false: the map is the suggestion and follows the design
  rows: CompareRow[];
  tally: CompareTally;
  /** The parts a recording can measure, and what the last recording says about them. */
  measure: Characterisation;
  /** A finished recording is held (it outlives the connection). */
  recorded: boolean;
  /** Measured parts kept across boards, in this browser. */
  library: PartLibrary;
}

const EMPTY_TALLY: CompareTally = { mapped: 0, match: 0, diverges: 0, unsafe: 0 };
const EMPTY_MEASURE: Characterisation = { findings: [], frames: 0, seconds: 0, points: 0, moving: 0, simulated: false };

interface Recorded { frames: ProbeFrame[]; hello: ProbeHello; source: ProbeSource; at: string }

const LIBRARY_KEY = 'zs-part-library';

function loadStoredLibrary(): PartLibrary {
  if (typeof localStorage === 'undefined') return emptyLibrary();     // not in a browser
  try {
    return parseLibrary(localStorage.getItem(LIBRARY_KEY));
  } catch {
    return emptyLibrary();
  }
}

export const useProbe = create<ProbeState>(() => ({
  phase: 'off', source: null, error: null, snap: null, openMs: 0, recording: false, fault: null,
  map: {}, mapEdited: false, rows: [], tally: EMPTY_TALLY, measure: EMPTY_MEASURE, recorded: false,
  library: loadStoredLibrary(),
}));

const PUBLISH_MS = 100;
const mapKey = (projectId: string) => `zs-probe-map:${projectId}`;

function loadStoredMap(projectId: string): ProbeMap | null {
  try {
    const raw = localStorage.getItem(mapKey(projectId));
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? (v as ProbeMap) : null;
  } catch {
    return null;
  }
}

export class ProbeController {
  private transport: ProbeTransport | null = null;
  private session: ProbeSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private openedAt = 0;
  private design: Design = {};
  private refs: Map<string, string> = new Map();
  private predicted: Record<string, number> | null = null;
  private projectId: string | null = null;
  private recorded: Recorded | null = null;
  private measuredFor: unknown[] = [];
  private now: () => number;

  constructor(now: () => number = () => performance.now()) { this.now = now; }

  /** The board, the solver's latest net voltages (null: nothing is solved) and the parts' reference designators. */
  setContext(projectId: string, design: Design, predicted: Record<string, number> | null, refs: Map<string, string> = this.refs): void {
    if (projectId !== this.projectId) {
      this.projectId = projectId;
      this.recorded = null;          // a recording belongs to the board it was made on
      const stored = loadStoredMap(projectId);
      useProbe.setState({ map: stored ? cleanMap(stored, design) : suggestMap(design), mapEdited: !!stored });
    } else {
      const { map, mapEdited } = useProbe.getState();
      useProbe.setState({ map: mapEdited ? cleanMap(map, design) : suggestMap(design) });
    }
    this.design = design;
    this.refs = refs;
    this.predicted = predicted;
    this.refresh();
    this.measure();
  }

  /** Puts a lead on a net, or takes it off (netId null). */
  setLead(channel: string, netId: string | null): void {
    const map = { ...useProbe.getState().map };
    if (netId) map[channel] = netId; else delete map[channel];
    useProbe.setState({ map, mapEdited: true });
    if (this.projectId) {
      try { localStorage.setItem(mapKey(this.projectId), JSON.stringify(map)); } catch { /* best-effort */ }
    }
    this.refresh();
    this.measure();
  }

  /** Back to the suggestion: each lead on the controller pin with its name. */
  resetMap(): void {
    if (this.projectId) {
      try { localStorage.removeItem(mapKey(this.projectId)); } catch { /* best-effort */ }
    }
    useProbe.setState({ map: suggestMap(this.design), mapEdited: false });
    this.refresh();
    this.measure();
  }

  async connect(transport: ProbeTransport): Promise<void> {
    await this.disconnect();
    const session = new ProbeSession();
    useProbe.setState({ phase: 'connecting', source: transport.source, error: null, snap: null, openMs: 0, recording: false, fault: null });
    try {
      await transport.open(
        (text) => session.feed(text, this.now()),
        (reason) => { if (this.transport === transport) void this.disconnect(reason); },
      );
    } catch (e) {
      await transport.close().catch(() => {});
      useProbe.setState({ phase: 'off', source: null, error: e instanceof ProbeCancelled ? null : (e as Error).message });
      return;
    }
    this.transport = transport;
    this.session = session;
    this.openedAt = this.now();
    useProbe.setState({ phase: 'on' });
    this.timer = setInterval(() => this.refresh(), PUBLISH_MS);
    this.refresh();
  }

  async disconnect(error: string | null = null): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const t = this.transport;
    this.keepRecording();              // a recording cut short by an unplugged cable is still a recording
    this.transport = null;
    this.session = null;
    if (t) await t.close().catch(() => {});
    useProbe.setState({ phase: 'off', source: null, snap: null, openMs: 0, recording: false, fault: null, error });
    this.refresh();
    this.measure();
  }

  /** The simulated probe's leads: the solver's own voltage on each mapped net. */
  simulatedInputs(): { volts: Record<string, number | undefined>; fault: string | null } {
    const { map, fault } = useProbe.getState();
    const nets = new Map((this.design.nets || []).map((n) => [n.id, n]));
    const volts: Record<string, number | undefined> = {};
    for (const [ch, id] of Object.entries(map)) {
      const net = nets.get(id);
      if (net && this.predicted) volts[ch] = this.predicted[netKey(net)];
    }
    return { volts, fault };
  }

  setFault(channel: string | null): void { useProbe.setState({ fault: channel }); }

  setRecording(on: boolean): void {
    if (!this.session) return;
    if (on) this.recorded = null; else this.keepRecording();
    this.session.setRecording(on);
    useProbe.setState({ recording: on });
    this.refresh();
    this.measure();
  }

  /** Holds on to what the session has recorded, so it can be measured after the probe is gone. */
  private keepRecording(): void {
    const s = this.session;
    const hello = s?.lastHello;
    const source = useProbe.getState().source;
    if (!s || !hello || !source || !s.isRecording || !s.recordedFrames().length) return;
    this.recorded = { frames: s.recordedFrames(), hello, source, at: new Date().toISOString() };
  }

  /** Works out what the held recording says about the board's parts. Skipped when nothing it depends on changed. */
  private measure(): void {
    const map = useProbe.getState().map;
    const key = [this.design, this.refs, this.recorded, JSON.stringify(map)];
    if (key.every((v, i) => v === this.measuredFor[i])) return;
    this.measuredFor = key;
    const rec = this.recorded;
    useProbe.setState({
      measure: characterise(this.design, this.refs, map, rec ? { frames: rec.frames, hello: rec.hello, simulated: rec.source === 'sim' } : null),
      recorded: !!rec,
    });
  }

  /** The held recording's measurements as a dataset document, or null when it measured nothing. */
  datasetJson(board: string): string | null {
    const rec = this.recorded;
    const { measure } = useProbe.getState();
    if (!rec || !measure.findings.some((f) => f.measured)) return null;
    return datasetJson(measure, this.design, this.refs, { board, recordedAt: rec.at, source: rec.source, hello: rec.hello });
  }

  /** The recording as CSV, or null when there is nothing recorded. */
  recordingCsv(): string | null {
    const s = this.session;
    const hello = s?.lastHello;
    if (!s || !hello || !s.recordedFrames().length) return null;
    return recordingCsv(s.recordedFrames(), hello, this.design, useProbe.getState().map);
  }

  // ── the part library ───────────────────────────────────────────────────────

  private storeLibrary(library: PartLibrary): void {
    useProbe.setState({ library });
    try { localStorage.setItem(LIBRARY_KEY, libraryJson(library)); } catch { /* best-effort */ }
  }

  /** Files what the held recording measured under each part's kind. A simulated recording is refused. */
  saveToLibrary(board: string): { added: number; skipped: string[] } {
    const rec = this.recorded;
    if (!rec || rec.source === 'sim' || !this.projectId) return { added: 0, skipped: [] };
    const { measure, library } = useProbe.getState();
    const out = addMeasurements(library, measure.findings, this.design, this.refs, { boardId: this.projectId, board, at: rec.at });
    if (out.added) this.storeLibrary(out.lib);
    return { added: out.added, skipped: out.skipped };
  }

  removeFromLibrary(key: string): void { this.storeLibrary(removeEntry(useProbe.getState().library, key)); }
  clearLibrary(): void { this.storeLibrary(emptyLibrary()); }
  libraryJson(): string { return libraryJson(useProbe.getState().library); }

  /** Merges a library file into this browser's. Returns how many parts the file held (0: not a library). */
  importLibrary(text: string): number {
    const theirs = parseLibrary(text);
    if (theirs.entries.length) this.storeLibrary(mergeLibraries(useProbe.getState().library, theirs));
    return theirs.entries.length;
  }

  /** Publishes the session's state and the comparison. */
  refresh(): void {
    const now = this.now();
    const snap = this.session ? this.session.snapshot(now) : null;
    const rows = compareProbe(this.design, useProbe.getState().map, snap ? snap.summary : null, this.predicted);
    useProbe.setState({ snap, openMs: this.session ? now - this.openedAt : 0, rows, tally: tallyCompare(rows) });
  }
}

export const probe = new ProbeController();
