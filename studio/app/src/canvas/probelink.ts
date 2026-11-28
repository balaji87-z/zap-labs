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
//
// The link is two-way for one purpose: asking the probe for a fast capture
// (and, first, whether its firmware has one). A transport that can only
// listen has no `send`, and the panel then says a fast capture cannot be made.
import { create } from 'zustand';
import {
  ProbeSession, encodeFrame, encodeHello, encodeAsk, encodeBurst, encodeBurstHead, encodeBurstRequest, parseCommand, burstRequestError,
  compareProbe, tallyCompare, suggestMap, cleanMap, recordingCsv, netKey,
  PROBE_BAUD, PROBE_ANALOG, PROBE_DIGITAL, BURST_OK, BURST_REFUSED, BURST_BUSY,
} from './probe.ts';
import type {
  ProbeSnapshot, ProbeMap, CompareRow, CompareTally, ProbeHello, ProbeFrame, Burst, BurstCaps, BurstRequest,
} from './probe.ts';
import { characterise, datasetJson, EDGE_LEAD_S, FAST_DEFAULT_CAPS, PIN_OHMS } from './characterise.ts';
import type { Characterisation, FastCapture, FastPlan } from './characterise.ts';
import { addMeasurements, emptyLibrary, libraryJson, mergeLibraries, parseLibrary, removeEntry } from './partlib.ts';
import type { PartLibrary } from './partlib.ts';
import type { Design } from './model.ts';

export type ProbeSource = 'serial' | 'relay' | 'sim';

export interface ProbeTransport {
  readonly source: ProbeSource;
  /** Resolves once bytes can flow. `onClose` fires only for a close the caller did not ask for. */
  open(onData: (text: string) => void, onClose: (reason: string) => void): Promise<void>;
  close(): Promise<void>;
  /** Bytes to the probe. A transport without it can only listen. */
  send?(text: string): void;
  /** What to tell the user when `open` has neither succeeded nor failed after a few seconds. */
  readonly slowNote?: string;
}

/** The user closed the browser's port picker: not an error, nothing to report. */
export class ProbeCancelled extends Error {}

// ── USB serial (WebSerial: Chromium browsers) ────────────────────────────────

interface SerialPortLike {
  open(opts: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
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
  private sending: Promise<void> = Promise.resolve();

  /** One write at a time: the port hands out a single writer. A failed write is the pump's to report. */
  send(text: string): void {
    this.sending = this.sending.then(async () => {
      const writable = this.port?.writable;
      if (!writable || this.closing) return;
      const writer = writable.getWriter();
      try { await writer.write(new TextEncoder().encode(text)); } finally { writer.releaseLock(); }
    }).catch(() => {});
  }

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
    await this.sending;
    await this.port?.close().catch(() => {});
    this.port = null;
  }
}

// ── the relay (studio/probe/relay.js) for browsers without WebSerial ─────────

// The address is fixed: the studio host's Content-Security-Policy allows exactly this one.
// `ws://localhost:8787` was measured too: no browser that refuses this address accepts that one.
export const RELAY_URL = 'ws://127.0.0.1:8787';

/** What the browser showed of a relay connection that never opened. */
export interface RelayRefusal {
  /** The page's Content-Security-Policy refused the address (the browser reported a violation for it). */
  policy: boolean;
  /** A close event arrived: the browser went as far as the network, or its own permission check. */
  closed: boolean;
  /** The page itself was loaded over https. */
  httpsPage: boolean;
  /** The browser's setting for this site reaching this computer's own ports, where it keeps one (Chromium, Firefox). */
  permission: 'granted' | 'denied' | 'prompt' | null;
}

/**
 * Why the relay could not be reached, and what to do about it. A browser
 * never tells a page why a WebSocket failed; these are the cases that look
 * different from the page (studio/probe/README.md has what each browser does).
 */
export function relayRefusalText(r: RelayRefusal, url: string = RELAY_URL): string {
  if (r.policy) {
    return `The browser blocked the connection to ${url}: this site\u2019s Content-Security-Policy does not allow that address, so the relay cannot be used here. Whoever runs this site has to add it to connect-src. Until then, use Chrome or Edge with Connect USB probe, or open the Studio locally.`;
  }
  // Blocked before the network with no policy to blame: an insecure connection from a secure page (WebKit).
  if (!r.closed && r.httpsPage) {
    return 'This browser does not let an https page connect to a program on this computer, so the relay cannot be reached from here. Use Chrome or Edge with Connect USB probe, use the relay from Firefox, or open the Studio locally over http.';
  }
  if (r.permission === 'denied') {
    return 'This browser has been told not to let this site connect to programs on this computer. Allow it in the site\u2019s permissions (the icon beside the address), then use the relay again.';
  }
  return `No relay answered at ${url}. Start it with: node studio/probe/relay.js. If it is running, the browser is blocking the connection: allow this site to reach devices on your local network.`;
}

async function loopbackPermission(): Promise<RelayRefusal['permission']> {
  const permissions = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
  if (!permissions) return null;
  // Firefox calls it loopback-network. Chromium answers to that and to its first name for it,
  // local-network-access, separately: a refusal under either is a refusal.
  let state: RelayRefusal['permission'] = null;
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      const found = (await permissions.query({ name: name as PermissionName })).state;
      if (found === 'denied') return 'denied';
      state = state || found;
    } catch { /* this browser keeps no such setting under this name */ }
  }
  return state;
}

// An error with no close after it, or a constructor that threw: how long the
// policy violation or the close event that explains it is waited for.
const RELAY_SETTLE_MS = 300;

export class RelayTransport implements ProbeTransport {
  readonly source = 'relay' as const;
  // Chromium and Firefox hold the connection open, silently, while they ask the user about it.
  readonly slowNote = 'Still waiting for the browser. If it is asking whether this site may connect to apps or devices on this computer, allow it. Cancel stops waiting.';
  private ws: WebSocket | null = null;
  private closing = false;
  private url: string;
  private abandon: (() => void) | null = null;

  constructor(url: string = RELAY_URL) { this.url = url; }

  /** The relay passes a command on to the probe only when it is a well-formed one. */
  send(text: string): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(text);
  }

  open(onData: (text: string) => void, onClose: (reason: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      let opened = false;
      let settled = false;
      let policy = false;
      const page = typeof document !== 'undefined' ? document : null;
      const target = this.url.replace(/\/$/, '');
      const onViolation = (e: SecurityPolicyViolationEvent) => {
        if (String(e.blockedURI || '').replace(/\/$/, '') === target) policy = true;
      };
      page?.addEventListener('securitypolicyviolation', onViolation);
      const settle = () => {
        if (settled) return false;
        settled = true;
        this.abandon = null;
        page?.removeEventListener('securitypolicyviolation', onViolation);
        return true;
      };
      const refused = (closed: boolean) => {
        if (!settle()) return;
        const httpsPage = typeof location !== 'undefined' && location.protocol === 'https:';
        void loopbackPermission().then((permission) => {
          reject(new Error(relayRefusalText({ policy, closed, httpsPage, permission }, this.url)));
        });
      };
      this.abandon = () => { if (settle()) reject(new ProbeCancelled()); };

      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch {
        // Firefox and WebKit throw for an address the policy refuses; the violation is reported just after
        setTimeout(() => refused(false), RELAY_SETTLE_MS);
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const decoder = new TextDecoder();
      ws.onopen = () => { if (settle()) { opened = true; resolve(); } };
      ws.onmessage = (e) => {
        onData(typeof e.data === 'string' ? e.data : decoder.decode(e.data as ArrayBuffer, { stream: true }));
      };
      // A connection the browser itself blocks (Chromium by policy, WebKit as insecure) ends in an error and no close event
      ws.onerror = () => { if (!opened) setTimeout(() => refused(false), RELAY_SETTLE_MS); };
      ws.onclose = () => {
        if (this.closing) return;
        if (opened) onClose('The relay closed the connection.');
        else refused(true);
      };
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.abandon?.();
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

/** What the simulated probe says once it has been asked what its fast capture can do. */
export const SIM_HELLO_FAST: ProbeHello = { ...SIM_HELLO, burst: FAST_DEFAULT_CAPS };

/** A circuit on the probe's leads, as a fast capture sees it. Voltages are shares of the probe's supply. */
export type BurstCircuit =
  | { kind: 'rc'; ohms: number; farads: number; esr?: number; pinOhms?: number }      // pin ── R ── node ── C(+ESR) ── ground
  | { kind: 'rl'; ohms: number; henries: number; dcr?: number; pinOhms?: number }     // pin ── L(+winding) ── node ── R ── ground
  | { kind: 'level'; share: number };                                                  // a lead on a steady voltage

/**
 * The readings a probe would capture from `circuit` for this request: the
 * pin's levels as the firmware drives them, the circuit's own exponentials,
 * and the converter's quantisation with a count of noise. A circuit the
 * request does not drive stays where it rests.
 */
export function simulateBurst(circuit: BurstCircuit, req: BurstRequest, caps: BurstCaps, rand: () => number = Math.random): number[] {
  const ts = 1 / caps.rate;
  const codes = 1 << caps.bits;
  const driven = req.pin !== 0;
  const flips = driven && req.flipAt >= 1 && req.flipAt < req.samples;
  // sample k is taken at k·ts; an edge leads the sample after it by EDGE_LEAD_S
  const firstAt = -req.leadUs * 1e-6 - EDGE_LEAD_S;
  const flipAt = flips ? req.flipAt * ts - EDGE_LEAD_S : Infinity;
  const pin = circuit.kind === 'level' ? 0 : circuit.pinOhms ?? PIN_OHMS;
  const loop = circuit.kind === 'rc' ? circuit.ohms + pin + (circuit.esr ?? 0)
    : circuit.kind === 'rl' ? circuit.ohms + pin + (circuit.dcr ?? 0) : 1;
  const tau = circuit.kind === 'rc' ? loop * circuit.farads : circuit.kind === 'rl' ? circuit.henries / loop : 1;
  let state = driven ? req.idle : 0;         // the capacitor's voltage, or the inductor's current against its final value
  let at = -Infinity;
  let drive: number = driven ? req.idle : 0;
  const advance = (to: number) => {
    if (at !== -Infinity) state = drive + (state - drive) * Math.exp(-(to - at) / tau);
    at = to;
  };
  const out: number[] = [];
  for (let k = 0; k < req.samples; k++) {
    const t = k * ts;
    if (driven && at < firstAt && t >= firstAt) { advance(firstAt); drive = req.first; }
    if (at < flipAt && t >= flipAt) { advance(flipAt); drive = req.first ? 0 : 1; }
    advance(t);
    const share = circuit.kind === 'level' ? circuit.share
      : circuit.kind === 'rc' ? state + ((drive - state) * (circuit.esr ?? 0)) / loop
        : (state * circuit.ohms) / loop;
    const noise = Math.floor(rand() * 3) - 1;
    out.push(Math.max(0, Math.min(codes - 1, Math.floor(share * codes) + noise)));
  }
  return out;
}

export class SimulatedTransport implements ProbeTransport {
  readonly source = 'sim' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private capture: ReturnType<typeof setTimeout> | null = null;
  private read: () => { volts: Record<string, number | undefined>; fault: string | null };
  private burst: (req: BurstRequest) => number[];
  private onData: (text: string) => void = () => {};
  private asked = false;
  private helloNow = false;

  /** `burst` gives the readings for a capture request; without it every capture reads 0 V. */
  constructor(
    read: () => { volts: Record<string, number | undefined>; fault: string | null },
    burst: (req: BurstRequest) => number[] = (req) => simulateBurst({ kind: 'level', share: 0 }, req, FAST_DEFAULT_CAPS),
  ) { this.read = read; this.burst = burst; }

  async open(onData: (text: string) => void): Promise<void> {
    this.onData = onData;
    const started = performance.now();
    let sent = 0;
    let mask = 0;
    this.timer = setInterval(() => {
      const ms = performance.now() - started;
      const due = Math.min(Math.floor((ms * SIM_HELLO.hz) / 1000) - sent + 1, 50);
      let bytes = '';
      for (let i = 0; i < due; i++) {
        if (sent % (2 * SIM_HELLO.hz) === 0 || this.helloNow) bytes += encodeHello(this.asked ? SIM_HELLO_FAST : SIM_HELLO);
        this.helloNow = false;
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

  /** Answers what the firmware answers: '?', the capability question, a capture request. */
  send(text: string): void {
    for (const line of text.split('\n')) {
      const cmd = parseCommand(line);
      if (!cmd) continue;
      if (cmd.kind === 'hello') this.helloNow = true;
      else if (cmd.kind === 'ask') { this.asked = true; this.helloNow = true; }
      else this.answer(cmd.request);
    }
  }

  private answer(req: BurstRequest): void {
    const head = { id: req.id, channel: req.channel, samples: req.samples, pin: req.pin, idle: req.idle, first: req.first, flipAt: req.flipAt, elapsedUs: 0, bits: FAST_DEFAULT_CAPS.bits };
    if (burstRequestError(req, FAST_DEFAULT_CAPS)) { this.onData(encodeBurstHead({ ...head, status: BURST_REFUSED })); return; }
    if (this.capture) { this.onData(encodeBurstHead({ ...head, status: BURST_BUSY })); return; }
    // no board to wait for: the rest is cut short
    this.capture = setTimeout(() => {
      this.capture = null;
      const data = this.burst(req);
      this.onData(encodeBurst({ ...head, status: BURST_OK, elapsedUs: Math.round((req.samples * 1e6) / FAST_DEFAULT_CAPS.rate), data }));
    }, Math.min(req.restMs, 150) + 30);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.capture) clearTimeout(this.capture);
    this.timer = null;
    this.capture = null;
  }
}

// ── the store and the controller ─────────────────────────────────────────────

export interface ProbeState {
  phase: 'off' | 'connecting' | 'on';
  source: ProbeSource | null;
  error: string | null;
  /** Said while connecting takes long: what the connection may be waiting for. */
  waiting: string | null;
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
  /** A fast capture is held. */
  captured: boolean;
  fast: FastState;
  /** Measured parts kept across boards, in this browser. */
  library: PartLibrary;
}

export interface FastState {
  /**
   * Whether the connected probe can make a fast capture: not known until it
   * has answered, or been given time to; 'no' is firmware without one;
   * 'read-only' a connection that cannot carry a request to the probe.
   */
  support: 'unknown' | 'yes' | 'no' | 'read-only';
  /** The finding a capture is under way for. */
  busy: string | null;
  /** Why the last capture gave nothing, and for which finding. */
  error: { key: string; text: string } | null;
}
const NO_FAST: FastState = { support: 'unknown', busy: null, error: null };
// Firmware that knows the question answers within a frame or two. One that has
// said nothing by now never will: it predates fast capture.
export const FAST_ASK_MS = 1500;
// A relay on this machine answers at once. A connection still opening after
// this long is waiting on something the page cannot see: a browser prompt.
export const CONNECT_SLOW_MS = 4000;

const EMPTY_TALLY: CompareTally = { mapped: 0, match: 0, diverges: 0, unsafe: 0 };
const EMPTY_MEASURE: Characterisation = { findings: [], frames: 0, seconds: 0, points: 0, moving: 0, simulated: false };

interface Recorded { frames: ProbeFrame[]; hello: ProbeHello; source: ProbeSource; at: string }
interface Captured extends FastCapture { hello: ProbeHello; source: ProbeSource; at: string }
interface Pending { id: number; key: string; request: BurstRequest; plan: FastPlan; deadline: number }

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
  phase: 'off', source: null, error: null, waiting: null, snap: null, openMs: 0, recording: false, fault: null,
  map: {}, mapEdited: false, rows: [], tally: EMPTY_TALLY, measure: EMPTY_MEASURE, recorded: false,
  captured: false, fast: NO_FAST,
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
  private opening: ProbeTransport | null = null;      // a connection that has not opened yet
  private attempt = 0;
  private session: ProbeSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private openedAt = 0;
  private design: Design = {};
  private refs: Map<string, string> = new Map();
  private predicted: Record<string, number> | null = null;
  private projectId: string | null = null;
  private recorded: Recorded | null = null;
  private captures = new Map<string, Captured>();     // by finding key
  private capturesVersion = 0;
  private pending: Pending | null = null;
  private nextBurstId = 0;
  private askedHello = -1;                            // the hello count the capability question was last sent at
  private askedAt: number | null = null;
  private measuredFor: unknown[] = [];
  private now: () => number;
  private slowMs: number;

  constructor(now: () => number = () => performance.now(), slowMs: number = CONNECT_SLOW_MS) { this.now = now; this.slowMs = slowMs; }

  /** The board, the solver's latest net voltages (null: nothing is solved) and the parts' reference designators. */
  setContext(projectId: string, design: Design, predicted: Record<string, number> | null, refs: Map<string, string> = this.refs): void {
    if (projectId !== this.projectId) {
      this.projectId = projectId;
      this.recorded = null;          // a recording belongs to the board it was made on
      this.captures.clear();
      this.capturesVersion++;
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
    const attempt = ++this.attempt;
    this.askedHello = -1;
    this.askedAt = null;
    this.opening = transport;
    useProbe.setState({ phase: 'connecting', source: transport.source, error: null, waiting: null, snap: null, openMs: 0, recording: false, fault: null, fast: NO_FAST });
    const note = transport.slowNote;
    const slow = note ? setTimeout(() => { if (this.opening === transport) useProbe.setState({ waiting: note }); }, this.slowMs) : null;
    let failure: unknown = null;
    try {
      await transport.open(
        (text) => session.feed(text, this.now()),
        (reason) => { if (this.transport === transport) void this.disconnect(reason); },
      );
    } catch (e) {
      failure = e || new Error('The connection failed.');
    }
    if (slow) clearTimeout(slow);
    // given up on while it was still opening (Cancel, or another connection): its outcome is nobody's news
    if (attempt !== this.attempt) { await transport.close().catch(() => {}); return; }
    this.opening = null;
    if (failure) {
      await transport.close().catch(() => {});
      useProbe.setState({ phase: 'off', source: null, waiting: null, error: failure instanceof ProbeCancelled ? null : (failure as Error).message });
      return;
    }
    useProbe.setState({ waiting: null });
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
    const t = this.transport || this.opening;
    this.attempt++;
    this.keepRecording();              // a recording cut short by an unplugged cable is still a recording
    this.transport = null;
    this.opening = null;
    this.session = null;
    this.pending = null;
    if (t) await t.close().catch(() => {});
    useProbe.setState({ phase: 'off', source: null, waiting: null, snap: null, openMs: 0, recording: false, fault: null, error, fast: NO_FAST });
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

  /**
   * The simulated probe's fast capture: the circuit the request was planned
   * for, with the design's own values (the solver models no ESR and no
   * winding), or the solver's steady voltage on the lead for any other request.
   */
  simulatedBurst(req: BurstRequest): number[] {
    const model = this.pending && this.pending.id === req.id ? this.pending.plan.model : null;
    if (model) return simulateBurst(model, req, FAST_DEFAULT_CAPS);
    const volts = this.simulatedInputs().volts[PROBE_ANALOG[req.channel]] ?? 0;
    return simulateBurst({ kind: 'level', share: Math.max(0, Math.min(1, volts / SIM_VREF)) }, req, FAST_DEFAULT_CAPS);
  }

  /** Asks the probe for the fast capture this finding is read from. The answer arrives through refresh(). */
  fastCapture(key: string): void {
    const f = useProbe.getState().measure.findings.find((x) => x.key === key);
    const plan = f?.fast;
    const t = this.transport;
    if (!plan || !t || !t.send || !this.session?.lastHello?.burst || this.pending || useProbe.getState().recording) return;
    this.nextBurstId = (this.nextBurstId % 65535) + 1;
    const request: BurstRequest = {
      id: this.nextBurstId, channel: plan.channel, samples: plan.samples, pin: plan.pin,
      idle: plan.idle, first: plan.first, restMs: plan.restMs, leadUs: plan.leadUs, flipAt: plan.flipAt,
    };
    this.pending = { id: request.id, key, request, plan, deadline: this.now() + plan.seconds * 1000 + 3000 };
    t.send(encodeBurstRequest(request));
    useProbe.setState({ fast: { ...useProbe.getState().fast, busy: key, error: null } });
  }

  /** Forgets the capture held for a finding. */
  discardCapture(key: string): void {
    if (!this.captures.delete(key)) return;
    this.capturesVersion++;
    this.measure();
  }

  /** Finds out whether the probe has a fast capture, and collects the captures that have arrived. */
  private pollFast(now: number): void {
    const s = this.session;
    const t = this.transport;
    if (!s || !t) return;
    const state = useProbe.getState().fast;
    const hello = s.lastHello;
    let support: FastState['support'] = 'unknown';
    if (hello?.burst) {
      support = 'yes';
      this.askedAt = null;
    } else if (hello) {
      if (!t.send) support = 'read-only';
      else {
        // asked again at every hello that says nothing of it: a question lost on the way costs two seconds, not the feature
        if (this.askedHello !== s.hellos) {
          this.askedHello = s.hellos;
          t.send(encodeAsk());
          if (this.askedAt === null) this.askedAt = now;
        }
        if (this.askedAt !== null && now - this.askedAt >= FAST_ASK_MS) support = 'no';
      }
    }
    let { busy, error } = state;
    let changed = false;
    for (const c of s.takeCaptures()) {
      const p = this.pending;
      const id = 'burst' in c ? c.burst.id : c.failure.id;
      if (!p || id !== p.id) continue;                   // not one this page asked for
      this.pending = null;
      busy = null;
      if ('failure' in c) {
        error = { key: p.key, text: `The capture did not arrive whole: ${c.failure.reason}. Try again.` };
      } else if (c.burst.status !== BURST_OK) {
        error = {
          key: p.key,
          text: c.burst.status === BURST_BUSY
            ? 'The probe is still finishing another capture. Try again in a moment.'
            : 'The probe refused the capture: its firmware cannot carry out this request.',
        };
      } else if (hello?.burst) {
        const source = useProbe.getState().source || 'serial';
        this.captures.set(p.key, {
          burst: c.burst as Burst, request: p.request, caps: hello.burst, vrefMv: hello.vrefMv,
          simulated: source === 'sim', hello, source, at: new Date().toISOString(),
        });
        this.capturesVersion++;
        error = null;
        changed = true;
      }
    }
    if (this.pending && now > this.pending.deadline) {
      error = { key: this.pending.key, text: 'The probe did not answer the capture request. Check the connection, then try again.' };
      this.pending = null;
      busy = null;
    }
    if (support !== state.support || busy !== state.busy || error !== state.error) useProbe.setState({ fast: { support, busy, error } });
    if (changed || support !== state.support) this.measure();
  }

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
    const caps = this.session?.lastHello?.burst ?? null;
    const key = [this.design, this.refs, this.recorded, JSON.stringify(map), this.capturesVersion, JSON.stringify(caps)];
    if (key.every((v, i) => v === this.measuredFor[i])) return;
    this.measuredFor = key;
    const rec = this.recorded;
    useProbe.setState({
      measure: characterise(
        this.design, this.refs, map,
        rec ? { frames: rec.frames, hello: rec.hello, simulated: rec.source === 'sim' } : null,
        { caps, captures: Object.fromEntries(this.captures) },
      ),
      recorded: !!rec,
      captured: this.captures.size > 0,
    });
  }

  /** The newest of the recording and the fast captures: what a dataset or a library sample is dated by. */
  private newest(): { hello: ProbeHello; source: ProbeSource; at: string } | null {
    const all = [...(this.recorded ? [this.recorded] : []), ...this.captures.values()];
    return all.reduce<{ hello: ProbeHello; source: ProbeSource; at: string } | null>((best, x) => (!best || x.at > best.at ? x : best), null);
  }

  /** What the held recording and fast captures measured, as a dataset document, or null when they measured nothing. */
  datasetJson(board: string): string | null {
    const rec = this.recorded;
    const from = rec || this.newest();
    const { measure } = useProbe.getState();
    if (!from || !measure.findings.some((f) => f.measured)) return null;
    return datasetJson(measure, this.design, this.refs, { board, recordedAt: from.at, source: from.source, hello: from.hello });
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

  /** Files what the held recording and fast captures measured under each part's kind. What the simulated probe gave is left out. */
  saveToLibrary(board: string): { added: number; skipped: string[] } {
    const rec = this.recorded;
    const newest = this.newest();
    if (!newest || !this.projectId) return { added: 0, skipped: [] };
    const { measure, library } = useProbe.getState();
    const real = measure.findings.filter((f) => (f.fast !== undefined ? !f.simulated : !!rec && rec.source !== 'sim'));
    const out = addMeasurements(library, real, this.design, this.refs, { boardId: this.projectId, board, at: newest.at });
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
    this.pollFast(now);
    const snap = this.session ? this.session.snapshot(now) : null;
    const rows = compareProbe(this.design, useProbe.getState().map, snap ? snap.summary : null, this.predicted);
    useProbe.setState({ snap, openMs: this.session ? now - this.openedAt : 0, rows, tally: tallyCompare(rows) });
  }
}

export const probe = new ProbeController();
