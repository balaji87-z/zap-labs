// P13 — from a probe recording to component models. The probe (probe.ts)
// records what is on the board's nets; this works out, for the parts whose
// behaviour those voltages pin down, what each part actually is:
//
//   junction  an LED or diode in series with a resistor: the resistor's drop
//             gives the current, so every steady stretch of the recording is
//             a point on the part's real V-I curve
//   divider   two resistors in series: the ratio of their drops is the ratio
//             of their values, whatever the current
//   rc        a capacitor charged through one resistor: the time constant of
//             each edge in the recording gives the capacitance
//   dcr       an inductor in series with a resistor: at rest the inductor is
//             only its winding, whose drop against the resistor's gives its
//             resistance (the inductance itself is far too fast for a
//             recording to follow)
//   pot       a potentiometer whose wiper nothing loads: where the wiper
//             sits, from the last steady reading
//
// Two more need the first fraction of a millisecond after an edge, which the
// 100 frames/s stream cannot show. They are read from a fast capture: one
// lead sampled at the converter's full speed while the probe itself drives
// the edge (see "fast capture" below):
//
//   esr         a capacitor charged through one resistor from a net the probe
//               drives: the jump across it when the drive is switched is its
//               series resistance, and the curve either side its capacitance
//   inductance  an inductor above a grounded resistor: the time constant of
//               the current's rise, against the loop resistance read from
//               where it settles
//
// Nothing is guessed. A part is only measured from nets that are read by an
// analog lead, are ground, or are a supply rail (taken at its design voltage
// and said so); a part that cannot be measured says which net needs a lead.
// Pure and deterministic: no DOM, no clocks.
import type { CComp, Design } from './model.ts';
import { VT, dioParams, measuredModel, measuredValue, parseValue, parseWaveform, potPins, railVoltage, roleOf } from './solver.ts';
import type { PartRole } from './solver.ts';
import { PROBE_ANALOG, PROBE_DIGITAL, BURST_LEAD_MAX_US, BURST_REST_MAX_MS, countsToVolts, netKey } from './probe.ts';
import type { Burst, BurstCaps, BurstRequest, ProbeFrame, ProbeHello, ProbeMap } from './probe.ts';

export interface Recording {
  frames: ProbeFrame[];
  hello: ProbeHello;
  /** the simulated probe: the "measurements" are the solver's own numbers */
  simulated?: boolean;
}

// ── the recording's steady stretches ────────────────────────────────────────

// A tenth of a second in which no lead in use moves by more than STEADY_V is
// one reading. Readings that agree within MERGE_V are the same operating
// point; a board that is swept (a pot turned, a supply stepped) yields many.
const STEADY_V = 0.1;
const MERGE_V = 0.02;
const MAX_POINTS = 64;

export interface OperatingPoint {
  volts: number[];     // mean of each analog channel, A0…A5
  frames: number;
}
export interface OperatingPoints {
  points: OperatingPoint[];
  steady: number;      // windows that held still
  moving: number;      // windows in which a lead in use was moving
  last: number;        // index of the point the recording ended on, -1 when it ended moving or has none
}

/** `use` lists the analog channel indexes that are on a net; the others float and are ignored. */
export function operatingPoints(frames: ProbeFrame[], hello: ProbeHello, use: number[]): OperatingPoints {
  const out: OperatingPoints = { points: [], steady: 0, moving: 0, last: -1 };
  if (!use.length) return out;
  const win = Math.max(5, Math.round(hello.hz / 10));
  const volt = (counts: number) => countsToVolts(counts, hello.vrefMv, hello.adcBits);
  for (let start = 0; start + win <= frames.length; start += win) {
    const mean = PROBE_ANALOG.map(() => 0);
    let still = true;
    for (const ch of use) {
      let sum = 0; let min = Infinity; let max = -Infinity;
      for (let i = start; i < start + win; i++) {
        const c = frames[i].analog[ch];
        sum += c; if (c < min) min = c; if (c > max) max = c;
      }
      if (volt(max - min) > STEADY_V) { still = false; break; }
      mean[ch] = volt(sum / win);
    }
    if (!still) { out.moving++; out.last = -1; continue; }
    out.steady++;
    const at = out.points.findIndex((p) => use.every((ch) => Math.abs(p.volts[ch] - mean[ch]) <= MERGE_V));
    if (at >= 0) {
      const same = out.points[at];
      for (const ch of use) same.volts[ch] = (same.volts[ch] * same.frames + mean[ch] * win) / (same.frames + win);
      same.frames += win;
      out.last = at;
    } else if (out.points.length < MAX_POINTS) {
      out.points.push({ volts: mean, frames: win });
      out.last = out.points.length - 1;
    } else {
      out.last = -1;
    }
  }
  return out;
}

// ── the board, as far as measuring needs it ─────────────────────────────────

interface Topo {
  comp: Map<string, CComp>;
  role: Map<string, PartRole>;
  netsOf: Map<string, string[]>;                          // part → its distinct nets
  pinsOf: Map<string, Array<{ net: string; pin: string }>>;
  onNet: Map<string, string[]>;                           // net → its distinct parts
  ground: Set<string>;
  rail: Map<string, number>;                              // net → design volts
  label: (netId: string) => string;
  ref: (compId: string) => string;
}

function topology(design: Design, refs: Map<string, string>): Topo {
  const comps = (design.components || []).filter(Boolean);
  const nets = (design.nets || []).filter(Boolean);
  const comp = new Map(comps.map((c) => [c.id, c]));
  const role = new Map(comps.map((c) => [c.id, roleOf(c)]));
  const netsOf = new Map<string, string[]>();
  const pinsOf = new Map<string, Array<{ net: string; pin: string }>>();
  const onNet = new Map<string, string[]>();
  for (const n of nets) {
    for (const cn of n.connections || []) {
      if (!cn || !comp.has(cn.componentId)) continue;
      const mine = netsOf.get(cn.componentId) || [];
      if (!mine.includes(n.id)) netsOf.set(cn.componentId, [...mine, n.id]);
      pinsOf.set(cn.componentId, [...(pinsOf.get(cn.componentId) || []), { net: n.id, pin: String(cn.pinId || '') }]);
      const here = onNet.get(n.id) || [];
      if (!here.includes(cn.componentId)) onNet.set(n.id, [...here, cn.componentId]);
    }
  }
  const ground = new Set<string>();
  for (const c of comps) if (role.get(c.id) === 'ground') for (const id of netsOf.get(c.id) || []) ground.add(id);
  // Supplies as the solver reads them: one pin is a rail against ground, two a
  // source whose grounded side fixes the other.
  const rail = new Map<string, number>();
  for (const c of comps) {
    const r = role.get(c.id);
    if (r !== 'supply' && r !== 'rail') continue;
    const wave = parseWaveform(c.value) ?? parseWaveform(c.name) ?? (r === 'rail' ? parseWaveform(railVoltage(c.name)) : null);
    if (!wave || wave.kind !== 'dc') continue;
    const ids = netsOf.get(c.id) || [];
    if (ids.length === 1 && !ground.has(ids[0])) rail.set(ids[0], wave.volts);
    else if (ids.length === 2 && ground.has(ids[1]) && !ground.has(ids[0])) rail.set(ids[0], wave.volts);
    else if (ids.length === 2 && ground.has(ids[0]) && !ground.has(ids[1])) rail.set(ids[1], -wave.volts);
  }
  const byId = new Map(nets.map((n) => [n.id, n]));
  return {
    comp, role, netsOf, pinsOf, onNet, ground, rail,
    label: (id) => { const n = byId.get(id); return n ? netKey(n) : id; },
    ref: (id) => refs.get(id) || comp.get(id)?.name || id,
  };
}

/** The value the simulation uses for a part: what was measured, when that is in use. */
const simValue = (c: CComp): string | undefined => measuredValue(c) ?? c.value;

const tolOf = (c: CComp, fallback: number): number => {
  const m = String(c.tolerance || '').match(/(\d+(?:\.\d+)?)/);
  const v = m ? parseFloat(m[1]) / 100 : NaN;
  return v > 0 && v < 1 ? v : fallback;
};
const RES_TOL = 0.05;     // the resistors most boards are built from
const CAP_TOL = 0.2;      // electrolytics and general-purpose ceramics
const RAIL_TOL = 0.05;    // a rail nobody measured: USB 5 V is 4.75 to 5.25 V
const LEAD_LSB = 1.5;     // a reading is good to about a count and a half

interface Series { r: CComp; ohms: number; other: string; inputs: string[] }

/**
 * The one resistor that shares `net` with `self` and nothing else that
 * conducts, so both carry the same current. Controller pins on the net are
 * taken to be inputs, and named so the finding can say so.
 */
function seriesResistor(t: Topo, net: string, self: string): Series | null {
  if (t.ground.has(net) || t.rail.has(net)) return null;
  const others = (t.onNet.get(net) || []).filter((id) => id !== self);
  const rest = others.filter((id) => t.role.get(id) !== 'mcu');
  if (rest.length !== 1 || t.role.get(rest[0]) !== 'resistor') return null;
  const r = t.comp.get(rest[0])!;
  const ids = t.netsOf.get(r.id) || [];
  const ohms = parseValue(simValue(r));
  if (ids.length !== 2 || !Number.isFinite(ohms) || ohms <= 0) return null;
  const inputs = others.filter((id) => t.role.get(id) === 'mcu').map((id) => {
    const pin = (t.pinsOf.get(id) || []).find((p) => p.net === net)?.pin;
    return `${t.ref(id)}${pin ? `.${pin}` : ''}`;
  });
  return { r, ohms, other: ids[0] === net ? ids[1] : ids[0], inputs };
}

// ── what is known about a net ───────────────────────────────────────────────

interface Known { volts: number; err: number }

class Leads {
  private channelOf = new Map<string, number>();
  private t: Topo;
  readonly lsb: number;
  /** Readings at or above this are the top of the probe's range: a lower bound, not a voltage. */
  readonly top: number;
  /** Nets whose lead read the top of the range in some reading. */
  readonly clipped = new Set<string>();

  constructor(t: Topo, map: ProbeMap, hello: ProbeHello | null) {
    this.t = t;
    PROBE_ANALOG.forEach((ch, i) => { if (map[ch] && !this.channelOf.has(map[ch])) this.channelOf.set(map[ch], i); });
    this.lsb = hello ? countsToVolts(1, hello.vrefMv, hello.adcBits) : 5 / 1023;
    this.top = hello ? hello.vrefMv / 1000 - LEAD_LSB * this.lsb : Infinity;
  }

  hasLead(net: string): boolean { return this.channelOf.has(net); }
  channel(net: string): number | null { return this.channelOf.get(net) ?? null; }
  inUse(): number[] { return [...new Set(this.channelOf.values())].sort((a, b) => a - b); }
  /** Can this net's voltage be had at all: a lead, ground, or a rail. */
  knowable(net: string): boolean { return this.hasLead(net) || this.t.ground.has(net) || this.t.rail.has(net); }
  /** A rail read from the design rather than by a lead. */
  assumed(net: string): boolean { return (!this.hasLead(net) || this.clipped.has(net)) && !this.t.ground.has(net) && this.t.rail.has(net); }

  /** The net's voltage in this reading; null when its lead is at the top of the range and nothing else fixes it. */
  at(net: string, p: OperatingPoint): Known | null {
    const ch = this.channelOf.get(net);
    if (ch !== undefined) {
      if (p.volts[ch] < this.top) return { volts: p.volts[ch], err: LEAD_LSB * this.lsb };
      this.clipped.add(net);
    }
    if (this.t.ground.has(net)) return { volts: 0, err: 0 };
    const rail = this.t.rail.get(net);
    return rail !== undefined ? { volts: rail, err: RAIL_TOL * Math.abs(rail) } : null;
  }
}

// ── findings ────────────────────────────────────────────────────────────────

export type FindingState =
  | 'needs-leads'   // a net this part is measured from has no analog lead
  | 'ready'         // measurable, nothing recorded yet
  | 'no-data'       // recorded, but the recording does not show it
  | 'unmeasurable'  // this probe cannot measure it on this board: the line says which limit is in the way
  | 'measured';

export type Measured =
  | {
    kind: 'junction'; part: 'led' | 'diode';
    points: Array<{ volts: number; amps: number }>;   // the measured V-I points, by current
    vf: number; atAmps: number; plusMinus: number;     // forward voltage at the solver's reference current
    modelVf: number;                                   // what the simulation uses now
    ideality: number | null;                           // fitted from the points, when they span enough current
  }
  | {
    kind: 'divider';
    ratio: number; designRatio: number; deviation: number;
    uncertainty: number; tolerance: number; within: boolean; points: number;
  }
  | {
    kind: 'rc';
    tau: number; ohms: number; farads: number; designFarads: number; deviation: number;
    uncertainty: number; tolerance: number; within: boolean; edges: number;
  }
  | { kind: 'dcr'; ohms: number; uncertainty: number; amps: number; points: number }
  | { kind: 'pot'; position: number; uncertainty: number }   // 0..1 in the solver's sense: 0 at CW, 1 at CCW
  | {
    kind: 'esr';
    ohms: number | null;                // null: the step was too small to tell from none
    plusMinus: number;                  // ohms
    under: number | null;               // when ohms is null: the most the ESR can be
    stepVolts: number; stepCounts: number; stepUncertaintyCounts: number;
    seriesOhms: number;                 // the resistor plus the probe pin's own resistance
    tau: number;
    farads: number | null;              // from the same capture; null when it is too short to time
    faradsUncertainty: number; designFarads: number; deviation: number | null; tolerance: number; within: boolean | null;
    samplesPerSecond: number;
  }
  | {
    kind: 'inductance';
    henries: number; uncertainty: number; designHenries: number; deviation: number; tolerance: number; within: boolean;
    tau: number; loopOhms: number; seriesOhms: number; samplesPerSecond: number;
  };

/** What a fast capture for one finding asks of the probe. */
export interface FastPlan {
  channel: number;              // the analog lead on the node, 0…5
  lead: string;                 // its name: "A2"
  pin: number;                  // the digital lead the probe drives, 2…13
  drive: string;                // its name: "D8"
  driveNet: string;             // the net it is on
  samples: number;
  idle: 0 | 1;
  first: 0 | 1;
  restMs: number;
  leadUs: number;
  flipAt: number;
  seconds: number;              // from the request to the probe being an input again
  warning: string;              // what the probe will drive, and what must not
  /** The same circuit with the design's own values: what the simulated probe plays back. */
  model: { kind: 'rc'; ohms: number; farads: number } | { kind: 'rl'; ohms: number; henries: number };
}

/** A captured edge, for drawing: the readings, the fitted curve where one was fitted, and when the drive switched. */
export interface Trace {
  seconds: number[];
  volts: number[];
  fit: Array<number | null>;
  edges: number[];              // seconds
  top: number;                  // the probe's reference: the top of the plot
}

export interface Finding {
  key: string;
  kind: Measured['kind'];
  title: string;
  partIds: string[];            // the measured part first
  state: FindingState;
  line: string;                 // the result, or what is missing
  notes: string[];              // what the result assumes
  /** A model the simulation can use instead of the design value (simModel text). */
  apply: { partId: string; model: string; label: string } | null;
  /** The simulation already uses a measured model for this part. */
  inUse: boolean;
  /** A live control the running simulation can be set to (never saved in the design). */
  control: { partId: string; control: 'wiper'; value: number; label: string } | null;
  measured: Measured | null;
  /** Read from a fast capture, not from a recording: what one would ask of the probe. Null when it cannot be made. */
  fast?: FastPlan | null;
  /** The last fast capture for this finding, whether or not it measured anything. */
  trace?: Trace | null;
  /** That capture came from the simulated probe. */
  simulated?: boolean;
}

export interface Characterisation {
  findings: Finding[];
  frames: number;
  seconds: number;
  points: number;        // distinct steady operating points
  moving: number;        // share of the recording in which the leads were moving, 0..1
  simulated: boolean;
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const volts2 = (v: number) => `${v.toFixed(2)} V`;
const pct = (x: number) => `${(Math.abs(x) * 100).toFixed(Math.abs(x) < 0.0995 ? 1 : 0)} %`;
const offBy = (dev: number) => (Math.abs(dev) < 0.0005 ? 'as designed' : `${pct(dev)} ${dev > 0 ? 'high' : 'low'}`);

/** 0.0000091 → "9.1 µ": three significant figures with an SI prefix. */
function eng(x: number): { text: string; prefix: string } {
  const steps: Array<[number, string]> = [[1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
  const [scale, prefix] = steps.find(([s]) => Math.abs(x) >= s * 0.9995) || steps[steps.length - 1];
  return { text: String(Number((x / scale).toPrecision(3))), prefix };
}
export const fmtEng = (x: number, unit: string): string => { const e = eng(x); return `${e.text} ${e.prefix}${unit}`; };
/** The same number as a value the solver parses: "9.1µF". */
export const engValue = (x: number, unit: string): string => { const e = eng(x); return `${e.text}${e.prefix}${unit}`; };
const fmtAmps = (a: number) => fmtEng(a, 'A');

const inputNote = (inputs: string[], net: string) =>
  (inputs.length ? [`Takes ${list(inputs)} on ${net} to be ${inputs.length === 1 ? 'an input' : 'inputs'} that draw${inputs.length === 1 ? 's' : ''} no current.`] : []);
const railNote = (t: Topo, leads: Leads, nets: string[]) => {
  const assumed = [...new Set(nets)].filter((n) => leads.assumed(n));
  return assumed.map((n) => (leads.clipped.has(n)
    ? `The lead on ${t.label(n)} reads the top of the probe\u2019s range, so ${t.label(n)} is taken at its design ${volts2(t.rail.get(n)!)}.`
    : `Takes ${t.label(n)} at its design ${volts2(t.rail.get(n)!)}: put an analog lead on it for a tighter result.`));
};
/** Why nothing could be read, when the reason is a lead at the top of the probe's range. */
const clippedLine = (t: Topo, leads: Leads, nets: string[]): string | null => {
  const hit = [...new Set(nets)].filter((n) => leads.clipped.has(n) && !leads.assumed(n)).map(t.label).sort(natural);
  return hit.length
    ? `The lead on ${list(hit)} reads the top of the probe\u2019s range (${volts2(leads.top + LEAD_LSB * leads.lsb)}): the net may be above what the probe can read.`
    : null;
};

const needLine = (t: Topo, nets: string[]) => {
  const names = [...new Set(nets)].map(t.label).sort(natural);
  return `Put an analog lead on ${list(names)}.`;
};

const NO_STEADY = 'Nothing in the recording held still for a tenth of a second. A signal that switches faster than that, such as PWM, cannot be measured this way.';

// ── junction: an LED or diode beside its series resistor ────────────────────

function junctionFinding(t: Topo, leads: Leads, c: CComp, ops: OperatingPoints | null): Finding | null {
  const part = t.role.get(c.id) as 'led' | 'diode';
  const pins = t.pinsOf.get(c.id) || [];
  const pick = (re: RegExp) => pins.find((p) => re.test(p.pin))?.net;
  let a = pick(/anode|^a$|^pin1$/i);
  let k = pick(/cathode|^k$|^pin2$/i);
  let guessed = false;
  if (!a || !k || a === k) {
    const two = t.netsOf.get(c.id) || [];
    if (two.length !== 2) return null;
    [a, k] = two;
    guessed = true;
  }
  const onAnode = seriesResistor(t, a, c.id);
  const series = onAnode || seriesResistor(t, k, c.id);
  if (!series) return null;                       // no resistor to read the current from
  const node = onAnode ? a : k;
  const ref = t.ref(c.id);
  const rRef = t.ref(series.r.id);
  const model = dioParams(part, simValue(c), c.name).p;
  const atAmps = part === 'led' ? 0.02 : 0.01;
  const inUse = measuredValue(c) !== null;
  const base: Finding = {
    key: `junction:${c.id}`, kind: 'junction', title: `${ref} forward voltage`, partIds: [c.id, series.r.id],
    state: 'ready', line: `Ready. Record while ${ref} is lit.`, notes: [], apply: null, inUse, control: null, measured: null,
  };
  const used = [a, k, series.other];
  const missing = used.filter((n) => !leads.knowable(n));
  if (missing.length) return { ...base, state: 'needs-leads', line: needLine(t, missing) };
  if (!ops) return base;
  if (!ops.points.length) return { ...base, state: 'no-data', line: NO_STEADY };

  const tolR = tolOf(series.r, RES_TOL);
  const points: Array<{ volts: number; amps: number; err: number }> = [];
  for (const p of ops.points) {
    const va = leads.at(a, p); const vk = leads.at(k, p); const vo = leads.at(series.other, p);
    if (!va || !vk || !vo) continue;
    const vn = onAnode ? va : vk;
    const drop = onAnode ? vo.volts - va.volts : vk.volts - vo.volts;
    const dropErr = vo.err + vn.err;
    if (drop <= 3 * dropErr || drop <= 0) continue;      // no current the leads can resolve
    const amps = drop / series.ohms;
    points.push({ volts: va.volts - vk.volts, amps, err: va.err + vk.err + model.n * VT * (tolR + dropErr / drop) });
  }
  if (!points.length) return { ...base, state: 'no-data', line: clippedLine(t, leads, used) || `${ref} carried no current the leads could resolve during the recording.` };
  points.sort((x, y) => x.amps - y.amps);

  // Each point, carried to the reference current along the solver's diode law;
  // the points nearest that current count for most.
  let w = 0; let vf = 0; let plusMinus = 0;
  for (const p of points) {
    vf += p.amps * (p.volts + model.n * VT * Math.log(atAmps / p.amps));
    plusMinus += p.amps * p.err;
    w += p.amps;
  }
  vf /= w; plusMinus /= w;

  // With the current spread over a factor of three, the slope of ln I against V is the ideality.
  let ideality: number | null = null;
  const lo = points[0]; const hi = points[points.length - 1];
  if (points.length >= 3 && hi.amps / lo.amps >= 3) {
    const xs = points.map((p) => p.volts); const ys = points.map((p) => Math.log(p.amps));
    const fit = regress(xs, ys);
    if (fit && fit.slope > 0 && fit.r2 >= 0.9) ideality = 1 / (fit.slope * VT);
  }

  const span = points.length === 1
    ? `Read ${volts2(lo.volts)} at ${fmtAmps(lo.amps)} through ${rRef}.`
    : `${points.length} points from ${fmtAmps(lo.amps)} to ${fmtAmps(hi.amps)} through ${rRef}.`;
  const differs = Math.abs(vf - model.vf) > Math.max(plusMinus, 0.01);
  const notes = [
    span,
    ...(ideality !== null && Math.abs(ideality - model.n) / model.n > 0.25
      ? [`The points fit an ideality of ${ideality.toFixed(1)}; the solver uses ${model.n}, so away from these currents the curve will differ.`] : []),
    ...(guessed ? [`${ref}\u2019s pins are not labelled anode and cathode: the direction is taken from the wiring order.`] : []),
    ...inputNote(series.inputs, t.label(node)),
    ...railNote(t, leads, used),
    'An absolute voltage is only as good as the probe\u2019s reference: calibrate it against a multimeter.',
  ];
  const text = `${vf.toFixed(2)}V`;
  return {
    ...base, state: 'measured', notes,
    line: `${volts2(vf)} at ${fmtAmps(atAmps)}, \u00b1${plusMinus.toFixed(2)} V. The simulation uses ${volts2(model.vf)}${inUse ? ', as measured' : ''}.`,
    apply: differs ? { partId: c.id, model: measuredModel(text), label: `Use ${volts2(vf)}` } : null,
    measured: {
      kind: 'junction', part, points: points.map((p) => ({ volts: p.volts, amps: p.amps })),
      vf, atAmps, plusMinus, modelVf: model.vf, ideality,
    },
  };
}

// ── divider: two resistors in series ────────────────────────────────────────

function dividerFinding(t: Topo, leads: Leads, net: string, ops: OperatingPoints | null): Finding | null {
  if (t.ground.has(net) || t.rail.has(net)) return null;
  const here = t.onNet.get(net) || [];
  const rest = here.filter((id) => t.role.get(id) !== 'mcu');
  if (rest.length !== 2 || rest.some((id) => t.role.get(id) !== 'resistor')) return null;
  const [id1, id2] = [...rest].sort((x, y) => natural(t.ref(x), t.ref(y)));
  const s1 = seriesResistor(t, net, id2);       // the resistor that is not id2, i.e. id1
  const s2 = seriesResistor(t, net, id1);
  if (!s1 || !s2 || s1.other === s2.other || s1.other === net || s2.other === net) return null;
  const [r1, r2] = [t.ref(id1), t.ref(id2)];
  const base: Finding = {
    key: `divider:${net}`, kind: 'divider', title: `${r1} / ${r2} ratio`, partIds: [id1, id2],
    state: 'ready', line: 'Ready. Record while the board is powered.', notes: [], apply: null, inUse: false, control: null, measured: null,
  };
  // The middle has to be read: without it the recording says nothing about the pair.
  const missing = [...(leads.hasLead(net) ? [] : [net]), ...[s1.other, s2.other].filter((n) => !leads.knowable(n))];
  if (missing.length) return { ...base, state: 'needs-leads', line: needLine(t, missing) };
  if (!ops) return base;
  if (!ops.points.length) return { ...base, state: 'no-data', line: NO_STEADY };

  let w = 0; let ratio = 0; let unc = 0; let n = 0;
  for (const p of ops.points) {
    const va = leads.at(s1.other, p); const vj = leads.at(net, p); const vb = leads.at(s2.other, p);
    if (!va || !vj || !vb) continue;
    const v1 = va.volts - vj.volts; const v2 = vj.volts - vb.volts;
    const across = Math.abs(va.volts - vb.volts);
    if (across < 0.2 || v1 * v2 <= 0 || Math.abs(v2) <= 3 * (vj.err + vb.err) || Math.abs(v1) <= 3 * (va.err + vj.err)) continue;
    const r = v1 / v2;
    // worst case: each voltage off by its own error, in the direction that moves the ratio most
    const dr = va.err / Math.abs(v2) + vj.err * across / (v2 * v2) + vb.err * Math.abs(v1) / (v2 * v2);
    ratio += across * r; unc += across * (dr / r); w += across; n++;
  }
  if (!n) return { ...base, state: 'no-data', line: clippedLine(t, leads, [s1.other, net, s2.other]) || `No current the leads could resolve flowed through ${r1} and ${r2} during the recording.` };
  ratio /= w; unc /= w;
  const designRatio = s1.ohms / s2.ohms;
  const deviation = ratio / designRatio - 1;
  const tolerance = tolOf(s1.r, RES_TOL) + tolOf(s2.r, RES_TOL);
  const within = Math.abs(deviation) <= tolerance + unc;
  const fmtRatio = (x: number) => (x >= 0.01 && x < 1000 ? x.toFixed(3) : x.toPrecision(3));
  return {
    ...base, state: 'measured',
    line: `${fmtRatio(ratio)} measured, ${fmtRatio(designRatio)} designed: ${offBy(deviation)}, ${within ? 'inside' : 'outside'} the pair\u2019s \u00b1${pct(tolerance)}.`,
    notes: [
      `Good to \u00b1${pct(unc)} over ${n} reading${n === 1 ? '' : 's'}. If ${r2} is exactly ${fmtEng(s2.ohms, '\u03a9')}, ${r1} is ${fmtEng(ratio * s2.ohms, '\u03a9')}.`,
      ...inputNote(s1.inputs, t.label(net)),
      ...railNote(t, leads, [s1.other, s2.other]),
    ],
    measured: { kind: 'divider', ratio, designRatio, deviation, uncertainty: unc, tolerance, within, points: n },
  };
}

// ── rc: a capacitor charged through one resistor ────────────────────────────

const MIN_SWING = 0.5;        // volts: a smaller step is not an edge
const FIT_LO = 0.08;          // the part of an edge that is fitted, as the share still to go
const FIT_HI = 0.95;

interface Fit { slope: number; intercept: number; r2: number }

function regress(xs: number[], ys: number[]): Fit | null {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0; let sxy = 0; let syy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); syy += (ys[i] - my) ** 2; }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx, r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy) };
}

export interface EdgeFits { taus: number[]; edges: number; tooFast: number; clipped: number }

/**
 * The time constant of every edge in one channel: a level, an exponential
 * approach, a new level. `seconds` and `volts` are the samples in order. An
 * edge that settles at or above `top` (the top of the probe's range) has its
 * end cut off and is not fitted.
 */
export function edgeFits(seconds: number[], volts: number[], lsb: number, hz: number, top = Infinity): EdgeFits {
  const out: EdgeFits = { taus: [], edges: 0, tooFast: 0, clipped: 0 };
  const k = Math.max(4, Math.round(hz * 0.05));           // samples that make a level
  const flatSpan = Math.max(0.03, 4 * lsb);
  const n = volts.length;
  // levels: maximal runs of windows of k samples that hold still
  const levels: Array<{ from: number; to: number }> = [];
  let open: { from: number; to: number } | null = null;
  for (let i = 0; i + k <= n; i++) {
    let min = Infinity; let max = -Infinity;
    for (let j = i; j < i + k; j++) { if (volts[j] < min) min = volts[j]; if (volts[j] > max) max = volts[j]; }
    if (max - min <= flatSpan) {
      if (open) open.to = i + k - 1; else open = { from: i, to: i + k - 1 };
    } else if (open) { levels.push(open); open = null; }
  }
  if (open) levels.push(open);
  const tail = (lv: { from: number; to: number }) => {
    let s = 0;
    for (let j = lv.to - k + 1; j <= lv.to; j++) s += volts[j];
    return s / k;
  };
  for (let i = 0; i + 1 < levels.length; i++) {
    const before = tail(levels[i]);
    const after = tail(levels[i + 1]);       // the most settled samples of the new level
    const swing = after - before;
    if (Math.abs(swing) < MIN_SWING) continue;
    out.edges++;
    if (after >= top) { out.clipped++; continue; }
    // The new level is read from its last samples, which are still a little
    // short of where the edge is heading; the first fit says by how much, and
    // the second is made against the corrected level.
    const first = levels[i].to - k + 1;
    const last = levels[i + 1].to;
    const tailAt = (seconds[last - k + 1] + seconds[last]) / 2;
    let target = after;
    let tau: number | null = null;
    let fitted = 0;
    for (let pass = 0; pass < 3; pass++) {
      const xs: number[] = []; const ys: number[] = [];
      let ordered = true;
      for (let j = first; j <= last; j++) {
        const left = (target - volts[j]) / (target - before);   // 1 before the edge, 0 once settled
        if (left < FIT_LO || left > FIT_HI) continue;
        if (xs.length && seconds[j] <= xs[xs.length - 1]) { ordered = false; break; }   // the probe's clock restarted
        xs.push(seconds[j]); ys.push(Math.log(left));
      }
      if (!ordered) { tau = null; fitted = Infinity; break; }
      fitted = xs.length;
      const fit = fitted >= 4 ? regress(xs, ys) : null;
      if (!fit || fit.slope >= 0 || fit.r2 < 0.95) { tau = null; break; }
      tau = -1 / fit.slope;
      const short = Math.min(0.2, Math.exp(fit.intercept + fit.slope * tailAt));   // share of the swing still to go at the tail
      target = before + (after - before) / (1 - short);
    }
    if (tau !== null) out.taus.push(tau);
    else if (fitted < 4) out.tooFast++;
  }
  return out;
}

function rcFinding(t: Topo, leads: Leads, c: CComp, rec: Recording | null): Finding | null {
  const ids = t.netsOf.get(c.id) || [];
  const designFarads = parseValue(c.value);
  const simFarads = parseValue(simValue(c));
  if (ids.length !== 2 || !Number.isFinite(designFarads) || designFarads <= 0) return null;
  // one plate on a fixed net, the other fed through a single resistor
  const fixed = (n: string) => t.ground.has(n) || t.rail.has(n);
  const node = fixed(ids[1]) && !fixed(ids[0]) ? ids[0] : fixed(ids[0]) && !fixed(ids[1]) ? ids[1] : null;
  const series = node ? seriesResistor(t, node, c.id) : null;
  if (!node || !series) return null;
  const ref = t.ref(c.id);
  const rRef = t.ref(series.r.id);
  const inUse = measuredValue(c) !== null;
  const base: Finding = {
    key: `rc:${c.id}`, kind: 'rc', title: `${ref} capacitance`, partIds: [c.id, series.r.id],
    state: 'ready', line: `Ready. Record while what drives ${rRef} switches, so ${ref} charges or discharges.`,
    notes: [], apply: null, inUse, control: null, measured: null,
  };
  if (!leads.hasLead(node)) return { ...base, state: 'needs-leads', line: needLine(t, [node]) };
  if (!rec) return base;

  const ch = leads.channel(node)!;
  const { hello, frames } = rec;
  const fits = edgeFits(
    frames.map((f) => f.ms / 1000),
    frames.map((f) => countsToVolts(f.analog[ch], hello.vrefMv, hello.adcBits)),
    leads.lsb, hello.hz, leads.top,
  );
  const expected = series.ohms * designFarads;
  if (!fits.taus.length) {
    const here = t.label(node);
    let line: string;
    if (rec.simulated && (fits.tooFast || !fits.edges)) {
      line = 'The simulated probe replays the solver\u2019s settled voltages, so it shows no charging curve. A capacitor can only be measured on a real board.';
    } else if (fits.edges && fits.clipped === fits.edges) {
      line = `${here} only ever rises to the top of the probe\u2019s range (${volts2(hello.vrefMv / 1000)}), which cuts the end off each edge. Record a falling edge as well.`;
    } else if (fits.tooFast) {
      line = `${here} settles too quickly to time at ${hello.hz} frames/s. The design\u2019s time constant is ${fmtEng(expected, 's')}; the probe needs about ${fmtEng(2 / hello.hz, 's')} or more.`;
    } else if (fits.edges) {
      line = `The edges on ${here} are not clean exponentials, so no time constant was read from them.`;
    } else {
      line = `${here} never stepped by ${MIN_SWING} V or more and settled again. Switch what drives ${rRef} while recording.`;
    }
    return { ...base, state: 'no-data', line };
  }
  const tau = fits.taus.reduce((s, v) => s + v, 0) / fits.taus.length;
  const scatter = (Math.max(...fits.taus) - Math.min(...fits.taus)) / (2 * tau);
  const uncertainty = tolOf(series.r, RES_TOL) + Math.max(scatter, 0.03);
  const farads = tau / series.ohms;
  const deviation = farads / designFarads - 1;
  const tolerance = tolOf(c, CAP_TOL);
  const within = Math.abs(deviation) <= tolerance + uncertainty;
  const differs = Math.abs(farads / simFarads - 1) > 0.03;
  return {
    ...base, state: 'measured',
    line: `${fmtEng(farads, 'F')} measured, ${fmtEng(designFarads, 'F')} designed: ${offBy(deviation)}, ${within ? 'inside' : 'outside'} its \u00b1${pct(tolerance)}.${inUse ? ` The simulation uses ${fmtEng(simFarads, 'F')}, as measured.` : ''}`,
    notes: [
      `Time constant ${fmtEng(tau, 's')} through ${rRef} (${fmtEng(series.ohms, '\u03a9')}) over ${fits.taus.length} edge${fits.taus.length === 1 ? '' : 's'}, good to \u00b1${pct(uncertainty)} with ${rRef}\u2019s own tolerance.`,
      ...(series.ohms < 2500 ? [`What drives ${rRef} adds its own resistance (a controller pin is about 25 \u03a9), which reads as extra capacitance.`] : []),
      ...inputNote(series.inputs, t.label(node)),
    ],
    apply: differs ? { partId: c.id, model: measuredModel(engValue(farads, 'F')), label: `Use ${fmtEng(farads, 'F')}` } : null,
    measured: { kind: 'rc', tau, ohms: series.ohms, farads, designFarads, deviation, uncertainty, tolerance, within, edges: fits.taus.length },
  };
}

// ── dcr: an inductor's winding, at rest, beside its series resistor ───────────

function dcrFinding(t: Topo, leads: Leads, c: CComp, ops: OperatingPoints | null, hz: number): Finding | null {
  const ids = t.netsOf.get(c.id) || [];
  if (ids.length !== 2) return null;
  const s0 = seriesResistor(t, ids[0], c.id);
  const series = s0 || seriesResistor(t, ids[1], c.id);
  if (!series) return null;
  const node = s0 ? ids[0] : ids[1];
  const far = s0 ? ids[1] : ids[0];
  if (far === series.other) return null;          // the pair is in parallel, not in series
  const ref = t.ref(c.id);
  const rRef = t.ref(series.r.id);
  const base: Finding = {
    key: `dcr:${c.id}`, kind: 'dcr', title: `${ref} winding resistance`, partIds: [c.id, series.r.id],
    state: 'ready', line: `Ready. Record while a steady current flows through ${ref}.`,
    notes: [], apply: null, inUse: false, control: null, measured: null,
  };
  const used = [node, far, series.other];
  const missing = [...(leads.hasLead(node) ? [] : [node]), ...[far, series.other].filter((n) => !leads.knowable(n))];
  if (missing.length) return { ...base, state: 'needs-leads', line: needLine(t, missing) };
  if (!ops) return base;
  if (!ops.points.length) return { ...base, state: 'no-data', line: NO_STEADY };

  const tolR = tolOf(series.r, RES_TOL);
  let w = 0; let ohms = 0; let unc = 0; let n = 0; let amps = 0;
  let bound = Infinity;                 // when the drop is too small to read: the most the winding can be
  for (const p of ops.points) {
    const vn = leads.at(node, p); const vf = leads.at(far, p); const vo = leads.at(series.other, p);
    if (!vn || !vf || !vo) continue;
    const vr = vo.volts - vn.volts;                 // across the resistor, in the direction of the current
    const vl = vn.volts - vf.volts;                 // across the winding, the same way
    const rErr = vo.err + vn.err; const lErr = vn.err + vf.err;
    if (Math.abs(vr) <= 3 * rErr) continue;         // no current the leads can resolve
    const i = Math.abs(vr) / series.ohms;
    if (vl * vr <= 0 || Math.abs(vl) <= 3 * lErr) { bound = Math.min(bound, (3 * lErr) / i); amps = Math.max(amps, i); continue; }
    ohms += Math.abs(vr) * (series.ohms * vl / vr);
    unc += Math.abs(vr) * (tolR + lErr / Math.abs(vl) + rErr / Math.abs(vr));
    w += Math.abs(vr); n++; amps = Math.max(amps, i);
  }
  const speed = `The inductance itself settles far faster than ${hz} frames/s can follow, so a recording does not measure it. That takes a fast capture.`;
  if (!n) {
    return {
      ...base, state: 'no-data',
      line: clippedLine(t, leads, used) || (Number.isFinite(bound)
        ? `${ref}\u2019s winding drops too little to read at ${fmtAmps(amps)}: it is under ${fmtEng(bound, '\u03a9')}.`
        : `No current the leads could resolve flowed through ${ref} during the recording.`),
      notes: Number.isFinite(bound) ? [speed] : [],
    };
  }
  ohms /= w; unc /= w;
  return {
    ...base, state: 'measured',
    line: `${fmtEng(ohms, '\u03a9')}, \u00b1${pct(unc)}. The simulation treats ${ref} as a plain wire at rest.`,
    notes: [
      `Its drop against ${rRef}\u2019s (${fmtEng(series.ohms, '\u03a9')}) at up to ${fmtAmps(amps)}, over ${n} reading${n === 1 ? '' : 's'}.`,
      speed,
      ...inputNote(series.inputs, t.label(node)),
      ...railNote(t, leads, used),
    ],
    measured: { kind: 'dcr', ohms, uncertainty: unc, amps, points: n },
  };
}

// ── pot: where an unloaded wiper sits ────────────────────────────────────────

function potFinding(t: Topo, leads: Leads, c: CComp, ops: OperatingPoints | null): Finding | null {
  const pins = potPins(t.pinsOf.get(c.id), new Set(t.netsOf.get(c.id) || []));
  if (!pins) return null;
  // anything else that conducts on the wiper pulls it off the track's own ratio
  const others = (t.onNet.get(pins.wiper) || []).filter((id) => id !== c.id);
  if (others.some((id) => t.role.get(id) !== 'mcu') || t.ground.has(pins.wiper) || t.rail.has(pins.wiper)) return null;
  const ref = t.ref(c.id);
  const base: Finding = {
    key: `pot:${c.id}`, kind: 'pot', title: `${ref} wiper position`, partIds: [c.id],
    state: 'ready', line: `Ready. Record with ${ref}\u2019s knob where you want it read.`,
    notes: [], apply: null, inUse: false, control: null, measured: null,
  };
  const missing = [...(leads.hasLead(pins.wiper) ? [] : [pins.wiper]), ...[pins.ccw, pins.cw].filter((n) => !leads.knowable(n))];
  if (missing.length) return { ...base, state: 'needs-leads', line: needLine(t, missing) };
  if (!ops) return base;
  if (!ops.points.length) return { ...base, state: 'no-data', line: NO_STEADY };
  if (ops.last < 0) return { ...base, state: 'no-data', line: `The recording ended while the leads were still moving. Let ${ref} rest for a moment before stopping.` };

  const p = ops.points[ops.last];
  const vw = leads.at(pins.wiper, p); const va = leads.at(pins.ccw, p); const vc = leads.at(pins.cw, p);
  const used = [pins.wiper, pins.ccw, pins.cw];
  if (!vw || !va || !vc) return { ...base, state: 'no-data', line: clippedLine(t, leads, used) || `The leads on ${ref} gave no reading.` };
  const span = vc.volts - va.volts;
  if (Math.abs(span) < 0.5) return { ...base, state: 'no-data', line: `There is under 0.5 V across ${ref}\u2019s track, too little to place the wiper.` };
  // The solver's wiper position: 0 puts the wiper at the CW end, 1 at the CCW end.
  const position = Math.max(0, Math.min(1, (vc.volts - vw.volts) / span));
  const uncertainty = (vw.err + position * va.err + (1 - position) * vc.err) / Math.abs(span);
  const percent = Math.round(position * 100);
  const inputs = others.map((id) => {
    const pin = (t.pinsOf.get(id) || []).find((x) => x.net === pins.wiper)?.pin;
    return `${t.ref(id)}${pin ? `.${pin}` : ''}`;
  });
  return {
    ...base, state: 'measured',
    line: `The wiper sits at ${percent} %, \u00b1${Math.max(1, Math.ceil(uncertainty * 100))} %, when the recording ends.`,
    notes: [
      `${volts2(vw.volts)} on the wiper between ${volts2(va.volts)} and ${volts2(vc.volts)} at the track\u2019s ends. Read as the simulation\u2019s control shows it.`,
      ...inputNote(inputs, t.label(pins.wiper)),
      ...railNote(t, leads, used),
    ],
    control: { partId: c.id, control: 'wiper', value: position, label: `Set the simulation\u2019s wiper to ${percent} %` },
    measured: { kind: 'pot', position, uncertainty },
  };
}

// ── fast capture: what the stream is too slow to show ────────────────────────
//
// The probe samples one analog lead at its converter's full speed and itself
// switches a digital lead to make the edge, so the capture is aligned to the
// edge. Everything below is worked out from three things the firmware states
// (the sample rate, the resolution, how many samples it holds), the capture's
// own measured length, and the series resistor. A value those cannot resolve
// is refused with the limit that is in the way; it is never given as a number.

/** What zap-probe/1.1 does on a 16 MHz board: assumed until a probe says what it can do. */
export const FAST_DEFAULT_CAPS: BurstCaps = { maxSamples: 512, rate: 71428, bits: 10 };

// The probe's pin is not an ideal switch. At 5 V the ATmega328P datasheet
// guarantees at most 0.9 V lost sinking 20 mA and 0.8 V sourcing it (45 and
// 40 Ω); its typical curves show about 25 Ω. It characterises a pin at 20 mA
// and forbids more than 40 mA: 25 mA admits the common 220 Ω resistor.
export const PIN_OHMS = 25;
const PIN_OHMS_ERR = 20;
const PIN_MAX_AMPS = 0.025;
const PIN_VOLTS = 5;
const MIN_DRIVE_OHMS = PIN_VOLTS / PIN_MAX_AMPS - PIN_OHMS;
// The reading after an edge is taken a converter clock and a half after its
// conversion starts (datasheet, table 24-1), and the firmware moves the pin
// under a clock before that: about 2 µs at a 1 MHz converter clock. Nothing
// has measured it on a real chip, so the whole 2 µs is carried as uncertainty.
export const EDGE_LEAD_S = 2e-6;
const EDGE_ERR_S = 2e-6;
// The converter's step-size error is specified only up to a 200 kHz clock
// (0.25 counts). At the capture's 1 MHz, one count is assumed for the
// difference of two nearby readings.
const STEP_FLOOR_COUNTS = 1;
// Readings this close to either end of the range are not fitted: the
// converter's offset and gain errors, up to 4.5 counts at this clock, live there.
const RAIL_GUARD_COUNTS = 8;
const ESR_MIN_TAU_SAMPLES = 12;   // samples per time constant needed to follow the curve either side of the step
const L_MIN_TAU_SAMPLES = 4;      // an inductor's rise is timed from its slope alone
const FIT_MIN_ROWS = 5;
const CHARGE_SHARE = 0.7;         // the capacitor is switched back after 0.7 time constants: about half charged
const L_PRE_SAMPLES = 16;         // readings before the edge: the node at rest
const MOVE_MIN_COUNTS = 8;        // a capacitor must be seen to charge and discharge by this much, or nothing shows the probe is what moves it

export interface FastCapture {
  burst: Burst;
  request: BurstRequest;
  caps: BurstCaps;
  vrefMv: number;
  /** the simulated probe: the capture is the design's own values played back */
  simulated?: boolean;
}
export interface FastInput {
  /** What the connected probe says its fast capture can do; null when it has not said. */
  caps: BurstCaps | null;
  /** The last capture made for each finding, by the finding's key. */
  captures: Record<string, FastCapture>;
}

function invert(m: number[][]): number[][] | null {
  const n = m.length;
  const a = m.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let best = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[best][col])) best = r;
    if (!(Math.abs(a[best][col]) > 1e-300)) return null;
    [a[col], a[best]] = [a[best], a[col]];
    const d = a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (f !== 0) for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }
  const out = a.map((row) => row.slice(n));
  return out.every((row) => row.every(Number.isFinite)) ? out : null;
}

/** One reading of a curve that is, for the right tau, linear in its amplitudes: y = Σ (c0[j] + c1[j]·e^(−t/tau))·beta[j]. */
interface ExpRow { t: number; y: number; c0: number[]; c1: number[] }
interface ExpFit {
  beta: number[];
  tau: number;
  rms: number;                 // of the residuals, in the units of y
  cov: number[][] | null;      // of [beta…, tau]; null when the readings do not pin them down
  at: (row: ExpRow) => number;
}

/**
 * Least squares for a sum of exponentials that share one time constant: for a
 * given tau the amplitudes are a linear solve, so tau is the only thing
 * searched for. `sigmaFloor` is the least each reading can be good to
 * (quantisation), whatever the residuals say.
 */
function fitExponentials(rows: ExpRow[], p: number, tauLo: number, tauHi: number, sigmaFloor: number): ExpFit | null {
  if (rows.length < p + 2 || !(tauHi > tauLo) || !(tauLo > 0)) return null;
  const solve = (tau: number): { beta: number[]; sse: number } | null => {
    const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    const xty = new Array<number>(p).fill(0);
    const xs = rows.map((r) => { const e = Math.exp(-r.t / tau); return r.c0.map((c, j) => c + r.c1[j] * e); });
    rows.forEach((r, i) => {
      for (let j = 0; j < p; j++) { xty[j] += xs[i][j] * r.y; for (let k = 0; k < p; k++) xtx[j][k] += xs[i][j] * xs[i][k]; }
    });
    const inv = invert(xtx);
    if (!inv) return null;
    const beta = inv.map((row) => row.reduce((s, v, k) => s + v * xty[k], 0));
    let sse = 0;
    rows.forEach((r, i) => { sse += (r.y - xs[i].reduce((s, v, j) => s + v * beta[j], 0)) ** 2; });
    return Number.isFinite(sse) ? { beta, sse } : null;
  };
  const sseAt = (lnTau: number) => solve(Math.exp(lnTau))?.sse ?? Infinity;
  const STEPS = 96;
  const lo = Math.log(tauLo); const hi = Math.log(tauHi);
  let bestI = 0; let bestSse = Infinity;
  for (let i = 0; i <= STEPS; i++) {
    const v = sseAt(lo + ((hi - lo) * i) / STEPS);
    if (v < bestSse) { bestSse = v; bestI = i; }
  }
  if (!Number.isFinite(bestSse)) return null;
  let a = lo + ((hi - lo) * Math.max(0, bestI - 1)) / STEPS;
  let b = lo + ((hi - lo) * Math.min(STEPS, bestI + 1)) / STEPS;
  const G = (Math.sqrt(5) - 1) / 2;
  let x1 = b - G * (b - a); let x2 = a + G * (b - a);
  let f1 = sseAt(x1); let f2 = sseAt(x2);
  for (let i = 0; i < 48; i++) {
    if (f1 <= f2) { b = x2; x2 = x1; f2 = f1; x1 = b - G * (b - a); f1 = sseAt(x1); }
    else { a = x1; x1 = x2; f1 = f2; x2 = a + G * (b - a); f2 = sseAt(x2); }
  }
  const tau = Math.exp((a + b) / 2);
  const best = solve(tau);
  if (!best) return null;
  const { beta, sse } = best;
  const model = (r: ExpRow) => { const e = Math.exp(-r.t / tau); return r.c0.reduce((s, c, j) => s + (c + r.c1[j] * e) * beta[j], 0); };
  // how far each parameter can move before the fit is visibly worse
  const jtj = Array.from({ length: p + 1 }, () => new Array<number>(p + 1).fill(0));
  for (const r of rows) {
    const e = Math.exp(-r.t / tau);
    const j = [...r.c0.map((c, k) => c + r.c1[k] * e), r.c1.reduce((s, c, k) => s + c * beta[k], 0) * e * r.t / (tau * tau)];
    for (let u = 0; u <= p; u++) for (let v = 0; v <= p; v++) jtj[u][v] += j[u] * j[v];
  }
  const sigma2 = Math.max(sse / Math.max(1, rows.length - p - 1), sigmaFloor * sigmaFloor);
  const inv = invert(jtj);
  return {
    beta, tau, rms: Math.sqrt(sse / rows.length),
    cov: inv ? inv.map((row) => row.map((v) => v * sigma2)) : null,
    at: model,
  };
}

const twoSig = (x: number, up: boolean) => {
  if (!(x > 0)) return x;
  const scale = 10 ** (Math.floor(Math.log10(x)) - 1);
  return (up ? Math.ceil(x / scale - 1e-9) : Math.floor(x / scale + 1e-9)) * scale;
};
const fmtRate = (hz: number) => `${Math.round(hz).toLocaleString('en-US')} samples a second`;
const fmtCounts = (x: number) => `${x.toFixed(Math.abs(x) < 9.95 ? 1 : 0)} count${Math.abs(x) >= 0.95 && Math.abs(x) < 1.05 ? '' : 's'}`;

function digitalLead(map: ProbeMap, net: string): { pin: number; name: string } | null {
  for (const ch of PROBE_DIGITAL) if (map[ch] === net) return { pin: Number(ch.slice(1)), name: ch };
  return null;
}
const analogLead = (leads: Leads, net: string): { channel: number; name: string } | null => {
  const ch = leads.channel(net);
  return ch === null ? null : { channel: ch, name: PROBE_ANALOG[ch] };
};

/** Why the probe cannot be what switches `net`, or null when it can. `own` are the parts the edge is meant for. */
function driveProblem(t: Topo, net: string, own: string[], fedRef: string): string | null {
  if (t.ground.has(net) || t.rail.has(net)) {
    return `${fedRef} is fed from ${t.label(net)}, which the probe cannot switch. A fast capture needs ${fedRef} fed from a net the probe can drive on its own.`;
  }
  const others = (t.onNet.get(net) || []).filter((id) => !own.includes(id) && t.role.get(id) !== 'mcu').map(t.ref).sort(natural);
  if (others.length) {
    return `${t.label(net)} also feeds ${list(others)}: the probe would be driving ${others.length === 1 ? 'that' : 'those'} too, so the edge would not be ${fedRef}\u2019s alone.`;
  }
  return null;
}

const controllerPins = (t: Topo, net: string): string[] =>
  (t.onNet.get(net) || []).filter((id) => t.role.get(id) === 'mcu').map((id) => {
    const pin = (t.pinsOf.get(id) || []).find((x) => x.net === net)?.pin;
    return `${t.ref(id)}${pin ? `.${pin}` : ''}`;
  });

function driveWarning(t: Topo, net: string, drive: string, shape: string): string {
  const pins = controllerPins(t, net);
  const here = t.label(net);
  return `The probe will drive ${here} from lead ${drive}: ${shape}. Nothing else may drive ${here} meanwhile`
    + `${pins.length ? `: ${list(pins)} must be an input, or the board\u2019s controller unpowered` : ''}.`;
}

const fastLeadsLine = (t: Topo, node: string | null, drive: string | null) => {
  const want = [
    ...(node ? [`an analog lead on ${t.label(node)}`] : []),
    ...(drive ? [`a digital lead (D2 to D13) on ${t.label(drive)}`] : []),
  ];
  return `Put ${want.join(' and ')}${drive ? `: the probe drives ${t.label(drive)} to make the edge` : ''}.`;
};

/** The capture's own clock: seconds per sample by the probe's timer, or why it cannot be trusted. */
function captureClock(cap: FastCapture): { ts: number } | { line: string } {
  const { burst, request, caps } = cap;
  const n = burst.data.length;
  if (burst.status !== 0 || !n || n !== request.samples || burst.channel !== request.channel || burst.flipAt !== request.flipAt || burst.pin !== request.pin) {
    return { line: 'The probe answered with a capture that is not the one asked for, so nothing was read from it.' };
  }
  const ts = (burst.elapsedUs * 1e-6) / n;
  if (!(Math.abs(ts * caps.rate - 1) <= 0.08)) {
    return { line: `The capture took ${burst.elapsedUs.toLocaleString('en-US')} µs for ${n} samples, which is not the ${fmtRate(caps.rate)} this firmware states. Its timing cannot be trusted, so nothing was read from it.` };
  }
  return { ts };
}

/** `curve` gives the fitted share of the range at sample k, or null where nothing was fitted. */
function traceOf(cap: FastCapture, ts: number, full: number, edges: number[], curve: (k: number) => number | null): Trace {
  const top = cap.vrefMv / 1000;
  return {
    seconds: cap.burst.data.map((_, k) => (k - cap.request.flipAt) * ts + EDGE_LEAD_S),
    volts: cap.burst.data.map((c) => (c / full) * top),
    fit: cap.burst.data.map((_, k) => { const v = curve(k); return v === null ? null : v * top; }),
    edges, top,
  };
}

interface SideFit { amp: number; varAmp: number; tau: number; dTau: number; wide: ExpFit }

/**
 * One side of a switched edge: a single exponential whose value at the edge
 * (t = 0) is wanted. The time constant comes from the whole side. The value
 * at the edge is refitted from the readings nearest it, because further out
 * whatever the model leaves out (the pin's resistance differs high and low,
 * a real capacitor is not one capacitance) pulls a single curve off.
 */
function sideFit(rows: ExpRow[], ts: number, sigmaFloor: number): SideFit | null {
  if (rows.length < FIT_MIN_ROWS) return null;
  const span = Math.max(...rows.map((r) => Math.abs(r.t)));
  const wide = fitExponentials(rows, 1, Math.max(2 * ts, span / 60), 2000 * span, sigmaFloor);
  if (!wide) return null;
  const reach = Math.max(0.5 * wide.tau, 2 * FIT_MIN_ROWS * ts);
  const near = rows.filter((r) => Math.abs(r.t) <= reach);
  const local = near.length >= FIT_MIN_ROWS && near.length < rows.length
    ? fitExponentials(near, 1, Math.max(2 * ts, reach / 60), 2000 * reach, sigmaFloor) || wide : wide;
  return {
    amp: local.beta[0],
    varAmp: local.cov ? local.cov[0][0] : (4 * sigmaFloor * sigmaFloor) / near.length,
    tau: wide.tau,
    dTau: wide.cov ? (2 * Math.sqrt(Math.max(0, wide.cov[1][1]))) / wide.tau : Infinity,
    wide,
  };
}

// ── esr: the jump across a capacitor when its series resistor is switched ────

/** The smallest ESR whose step stands clear of its own uncertainty, through `rt` ohms in total. */
function esrFloor(rt: number, tolR: number, ohms: number, tau: number, full: number): number {
  const ds = (STEP_FLOOR_COUNTS + 0.6) / full + EDGE_ERR_S / tau;
  const dRt = (ohms * tolR + PIN_OHMS_ERR) / rt;
  return (rt * ds) / Math.max(0.05, 1 - dRt);
}

function esrFinding(t: Topo, leads: Leads, map: ProbeMap, c: CComp, fast: FastInput): Finding | null {
  const ids = t.netsOf.get(c.id) || [];
  const designFarads = parseValue(c.value);
  const simFarads = parseValue(simValue(c));
  if (ids.length !== 2 || !Number.isFinite(designFarads) || designFarads <= 0) return null;
  const fixed = (n: string) => t.ground.has(n) || t.rail.has(n);
  const node = fixed(ids[1]) && !fixed(ids[0]) ? ids[0] : fixed(ids[0]) && !fixed(ids[1]) ? ids[1] : null;
  const series = node ? seriesResistor(t, node, c.id) : null;
  if (!node || !series) return null;
  const plate = node === ids[0] ? ids[1] : ids[0];
  const ref = t.ref(c.id);
  const rRef = t.ref(series.r.id);
  const inUse = measuredValue(c) !== null;
  const base: Finding = {
    key: `esr:${c.id}`, kind: 'esr', title: `${ref} ESR`, partIds: [c.id, series.r.id],
    state: 'ready', line: '', notes: [], apply: null, inUse, control: null, measured: null, fast: null, trace: null,
  };
  const refuse = (line: string): Finding => ({ ...base, state: 'unmeasurable', line });

  const caps = fast.caps ?? FAST_DEFAULT_CAPS;
  const full = (1 << caps.bits) - 1;
  const ts = 1 / caps.rate;
  const tolR = tolOf(series.r, RES_TOL);
  const rt = series.ohms + PIN_OHMS;
  const tau = rt * simFarads;
  const half = Math.floor(caps.maxSamples / 2);

  if (!t.ground.has(plate)) return refuse(`A fast capture needs ${ref}\u2019s other plate on ground; it is on ${t.label(plate)}.`);
  const blocked = driveProblem(t, series.other, [series.r.id], rRef);
  if (blocked) return refuse(blocked);
  if (series.ohms < MIN_DRIVE_OHMS) {
    return refuse(`${rRef} is ${fmtEng(series.ohms, '\u03a9')}: switching it into ${ref} would ask the probe\u2019s pin for ${fmtAmps(PIN_VOLTS / rt)}, and it may supply ${fmtAmps(PIN_MAX_AMPS)}. Use ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')} or more.`);
  }
  const tauMin = ESR_MIN_TAU_SAMPLES * ts;
  if (tau < tauMin) {
    const need = twoSig(tauMin / simFarads - PIN_OHMS, true);
    const floor = esrFloor(need + PIN_OHMS, tolR, need, tauMin, full);
    return refuse(`${ref} charges through ${rRef} in about ${fmtEng(tau, 's')}; at ${fmtRate(caps.rate)} the probe needs ${fmtEng(tauMin, 's')} or more to follow it. ${rRef} would have to be ${fmtEng(need, '\u03a9')} or more, and through that an ESR under ${fmtEng(twoSig(floor, true), '\u03a9')} would not show.`);
  }
  // half charged, the node moves by half the range in one time constant: slower than this and a capture shows almost nothing moving
  const tauMax = Math.min((BURST_LEAD_MAX_US / 1e6 + half * ts) / CHARGE_SHARE, (half * ts * full) / (2 * MOVE_MIN_COUNTS));
  if (tau > tauMax) {
    const most = twoSig(tauMax / simFarads - PIN_OHMS, false);
    const slow = `${ref} takes about ${fmtEng(tau, 's')} to charge through ${rRef}: in the ${fmtEng(caps.maxSamples * ts, 's')} a capture holds, the node would move by under ${MOVE_MIN_COUNTS} counts either side of the edge.`;
    return refuse(most >= MIN_DRIVE_OHMS
      ? `${slow} Use a series resistor of ${fmtEng(most, '\u03a9')} or less; the probe can drive down to ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')}.`
      : `${slow} Even through ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')}, the least the probe can drive, ${ref} is too large to measure this way.`);
  }

  const a = analogLead(leads, node);
  const d = digitalLead(map, series.other);
  if (!a || !d) return { ...base, state: 'needs-leads', line: fastLeadsLine(t, a ? null : node, d ? null : series.other) };

  const charge = CHARGE_SHARE * tau;
  const short = charge <= half * ts;
  const flipAt = short ? Math.min(half, Math.max(ESR_MIN_TAU_SAMPLES, Math.round(charge / ts))) : half;
  const leadUs = short ? 0 : Math.min(BURST_LEAD_MAX_US, Math.round((charge - half * ts) * 1e6));
  const samples = short ? Math.min(caps.maxSamples, flipAt + Math.max(48, Math.ceil((2 * tau) / ts))) : caps.maxSamples;
  const restMs = Math.min(BURST_REST_MAX_MS, Math.max(20, Math.ceil(5 * tau * 1000)));
  const pulse = leadUs / 1e6 + flipAt * ts;
  const plan: FastPlan = {
    channel: a.channel, lead: a.name, pin: d.pin, drive: d.name, driveNet: t.label(series.other),
    samples, idle: 0, first: 1, restMs, leadUs, flipAt,
    seconds: (2 * restMs) / 1000 + pulse + (samples - flipAt) * ts + samples / 2600 + 0.05,
    warning: driveWarning(t, series.other, d.name, `0 V for ${fmtEng(restMs / 1000, 's')}, the probe\u2019s supply for ${fmtEng(pulse, 's')}, then 0 V again`),
    model: { kind: 'rc', ohms: series.ohms, farads: simFarads },
  };
  const floor = esrFloor(rt, tolR, series.ohms, tau, full);
  const ready: Finding = {
    ...base, fast: plan,
    line: `Ready for a fast capture through ${rRef}: an ESR above about ${fmtEng(twoSig(floor, true), '\u03a9')} will show.`,
  };
  const cap = fast.captures[base.key];
  if (!cap) return ready;

  // ── what the capture says ──
  const clock = captureClock(cap);
  if ('line' in clock) return { ...ready, state: 'no-data', line: clock.line, simulated: !!cap.simulated };
  const top = (1 << cap.burst.bits) - 1;
  const flip = cap.request.flipAt;
  const data = cap.burst.data;
  const when = (k: number) => (k - flip) * clock.ts + EDGE_LEAD_S;
  const rise: ExpRow[] = [];                       // before the drive is switched back: V − B·e^(−t/τ)
  const fall: ExpRow[] = [];                       // after: A·e^(−t/τ)
  const rowOf = new Map<number, ExpRow>();
  const usable = (v: number) => v >= RAIL_GUARD_COUNTS && v <= top - RAIL_GUARD_COUNTS;
  // the reading straight after an edge is taken while the node is still arriving: it is left out
  const from = cap.request.leadUs ? 0 : 1;
  for (let k = from; k < data.length; k++) {
    if (k === flip || !usable(data[k])) continue;
    const row: ExpRow = k < flip
      ? { t: when(k), y: data[k] / top - 1, c0: [0], c1: [-1] }
      : { t: when(k), y: data[k] / top, c0: [0], c1: [1] };
    (k < flip ? rise : fall).push(row);
    rowOf.set(k, row);
  }
  const edges = cap.request.leadUs ? [0] : [-flip * clock.ts, 0];
  const swing = (Math.max(...data) - Math.min(...data));
  const here = t.label(node);
  const fail = (line: string): Finding => ({
    ...ready, state: 'no-data', line, simulated: !!cap.simulated,
    trace: traceOf(cap, clock.ts, top, edges, () => null),
  });
  const leadsLine = `Check that ${plan.drive} is clipped to ${plan.driveNet} and ${plan.lead} to ${here}.`;
  if (Math.max(...data) < 2 * RAIL_GUARD_COUNTS) return fail(`${here} stayed at 0 V when ${plan.drive} drove ${plan.driveNet}. ${leadsLine}`);
  if (rise.length < FIT_MIN_ROWS || fall.length < FIT_MIN_ROWS) {
    return fail(`${here} left the middle of the probe\u2019s range too quickly: ${rise.length} reading${rise.length === 1 ? '' : 's'} before the drive was switched back and ${fall.length} after are too few to fit. ${ref} is far smaller than its ${fmtEng(designFarads, 'F')}, or is not connected.`);
  }
  const up = sideFit(rise, clock.ts, 0.5 / top);
  const down = sideFit(fall, clock.ts, 0.5 / top);
  const limit = Math.max(6, 0.03 * swing);
  if (!up || !down || up.wide.rms * top > limit || down.wide.rms * top > limit) {
    return fail(`The edge on ${here} is not the curve one resistor and one capacitor make, so nothing was read from it.`);
  }
  // a node that the probe really drives is seen charging before the switch and discharging after it
  if (!(up.dTau <= 0.5) || !(down.dTau <= 0.5) || up.amp <= 0 || down.amp <= 0) {
    return fail(`${here} was not seen to charge and then discharge as ${plan.drive} switched ${plan.driveNet}, so nothing shows that the probe is what moves it. ${leadsLine}`);
  }
  // the limit a capture is planned by holds for what was captured, too
  const seen = Math.min(up.tau, down.tau);
  if (seen < ESR_MIN_TAU_SAMPLES * clock.ts) {
    return fail(`${ref} charged through ${rRef} in about ${fmtEng(seen, 's')}; at ${fmtRate(1 / clock.ts)} the probe needs ${fmtEng(ESR_MIN_TAU_SAMPLES * clock.ts, 's')} or more to follow it. ${ref} is far smaller than its ${fmtEng(designFarads, 'F')}, or is not connected.`);
  }
  const s = 1 - down.amp - up.amp;                 // the jump, as a share of the drive's swing
  const dsFit = 2 * Math.sqrt(Math.max(0, up.varAmp + down.varAmp));
  const dsStep = STEP_FLOOR_COUNTS / top;
  // the two curves leave the edge at different slopes: a timing error moves their difference
  const dsTime = EDGE_ERR_S * Math.abs(up.amp / up.tau + down.amp / down.tau);
  const ds = dsFit + dsStep + dsTime;
  const sPos = Math.max(0, s);
  const dRt = series.ohms * tolR + PIN_OHMS_ERR;
  const esr = (rt * sPos) / (1 - sPos);
  const dEsr = (rt * ds) / (1 - sPos) ** 2 + (esr * dRt) / rt;
  const resolved = s > 0 && dEsr < esr && sPos + ds < 0.98;
  const under = resolved ? null : ((rt + dRt) * Math.min(0.98, sPos + ds)) / (1 - Math.min(0.98, sPos + ds));
  const vref = cap.vrefMv / 1000;

  // the capacitance from the same curves, when the capture is long enough to time them.
  // Charging goes through the pin's high side and discharging through its low side, so the two differ a little.
  const tauBoth = (up.tau + down.tau) / 2;
  const dTau = Math.max(up.dTau, down.dTau) + Math.abs(up.tau - down.tau) / (up.tau + down.tau);
  const timed = dTau <= 0.1;
  const farads = timed ? tauBoth / (rt + esr) : null;
  const dFarads = timed ? Math.max(dTau, 0.02) + (dRt + (rt * ds) / (1 - sPos) ** 2) / (rt + esr) : 0;
  const tolerance = tolOf(c, CAP_TOL);
  const deviation = farads !== null ? farads / designFarads - 1 : null;
  const within = deviation !== null ? Math.abs(deviation) <= tolerance + dFarads : null;
  const differs = farads !== null && Math.abs(farads / simFarads - 1) > Math.max(0.03, dFarads);
  const curve = (k: number) => {
    const r = rowOf.get(k);
    return !r ? null : k < flip ? up.wide.at(r) + 1 : down.wide.at(r);
  };

  const stepText = `${fmtEng(Math.abs(s) * vref, 'V')} (${fmtCounts(Math.abs(s) * top)})`;
  const goodTo = `good to \u00b1${fmtCounts(ds * top)}: ${fmtCounts(dsStep * top)} of converter error, ${(dsTime * top).toFixed(1)} for the ${fmtEng(EDGE_ERR_S, 's')} the edge\u2019s timing is known to, ${(dsFit * top).toFixed(1)} from the fit`;
  const smallerR = series.ohms > MIN_DRIVE_OHMS * 1.15
    ? ` A smaller series resistor makes the jump larger: through ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')}, the least the probe can drive, an ESR above about ${fmtEng(twoSig(esrFloor(MIN_DRIVE_OHMS + PIN_OHMS, tolR, MIN_DRIVE_OHMS, (MIN_DRIVE_OHMS + PIN_OHMS) * simFarads, top), true), '\u03a9')} would show.`
    : ` ${rRef} is already about the least the probe can drive, so this probe cannot read an ESR that small.`;
  const esrLine = resolved
    ? `${fmtEng(esr, '\u03a9')}, \u00b1${fmtEng(dEsr, '\u03a9')}.`
    : `Too small to read through ${rRef}: under ${fmtEng(twoSig(under!, true), '\u03a9')}.`;
  const capLine = farads !== null
    ? ` The same edge gives ${fmtEng(farads, 'F')} \u00b1${pct(dFarads)}: ${offBy(deviation!)} against the ${fmtEng(designFarads, 'F')} designed, ${within ? 'inside' : 'outside'} its \u00b1${pct(tolerance)}.${inUse ? ` The simulation uses ${fmtEng(simFarads, 'F')}, as measured.` : ''}`
    : '';
  return {
    ...ready, state: 'measured', simulated: !!cap.simulated,
    line: `${esrLine}${capLine}`,
    notes: [
      resolved
        ? `${here} jumped ${stepText} when ${plan.driveNet} was switched, ${goodTo}.`
        : `The jump on ${here} when ${plan.driveNet} was switched was ${stepText}, and the capture is ${goodTo}. A jump that does not stand clear of that is not a reading.${smallerR}`,
      `The jump is the ESR\u2019s share of ${rRef} (${fmtEng(series.ohms, '\u03a9')} \u00b1${pct(tolR)}) plus the probe pin\u2019s own resistance, taken as ${PIN_OHMS} \u03a9 give or take ${PIN_OHMS_ERR}.`,
      `Sampled at ${fmtRate(1 / clock.ts)} by the probe\u2019s own timer, ${cap.burst.bits} bits. At that speed the converter\u2019s absolute accuracy is 4.5 counts (2 at the stream\u2019s speed), so readings within ${RAIL_GUARD_COUNTS} counts of either end of the range are left out.`,
      'This is the ESR over the first tens of microseconds after an edge: nearer a 10 kHz to 100 kHz figure than a 120 Hz one.',
      farads !== null
        ? `Time constant ${fmtEng(up.tau, 's')} charging and ${fmtEng(down.tau, 's')} discharging. The capacitance carries ${rRef}\u2019s tolerance and the pin\u2019s resistance, which is why it is looser than the ESR.`
        : `The capture is too short against ${ref}\u2019s time constant to give its capacitance. A recording of slower edges does that.`,
      ...inputNote(series.inputs, here),
      `The simulation models ${ref} as a capacitance with no ESR, so the ESR is kept in the dataset and the part library and is not used by the simulation.`,
    ],
    apply: differs ? { partId: c.id, model: measuredModel(engValue(farads!, 'F')), label: `Use ${fmtEng(farads!, 'F')}` } : null,
    measured: {
      kind: 'esr', ohms: resolved ? esr : null, plusMinus: resolved ? dEsr : 0, under,
      stepVolts: s * vref, stepCounts: s * top, stepUncertaintyCounts: ds * top,
      seriesOhms: rt, tau: tauBoth,
      farads, faradsUncertainty: dFarads, designFarads, deviation, tolerance, within,
      samplesPerSecond: 1 / clock.ts,
    },
    trace: traceOf(cap, clock.ts, top, edges, curve),
  };
}

// ── inductance: the rise of the current through an inductor ──────────────────

const IND_TOL = 0.2;          // unshielded and ferrite inductors are commonly ±20 %

function inductanceFinding(t: Topo, leads: Leads, map: ProbeMap, c: CComp, fast: FastInput, dcr: Finding | null): Finding | null {
  const ids = t.netsOf.get(c.id) || [];
  const designHenries = parseValue(c.value);
  const simHenries = parseValue(simValue(c));
  if (ids.length !== 2 || !Number.isFinite(designHenries) || designHenries <= 0) return null;
  const s0 = seriesResistor(t, ids[0], c.id);
  const series = s0 || seriesResistor(t, ids[1], c.id);
  if (!series) return null;
  const node = s0 ? ids[0] : ids[1];
  const far = s0 ? ids[1] : ids[0];
  if (far === series.other) return null;          // the pair is in parallel, not in series
  const ref = t.ref(c.id);
  const rRef = t.ref(series.r.id);
  const inUse = measuredValue(c) !== null;
  const base: Finding = {
    key: `inductance:${c.id}`, kind: 'inductance', title: `${ref} inductance`, partIds: [c.id, series.r.id],
    state: 'ready', line: '', notes: [], apply: null, inUse, control: null, measured: null, fast: null, trace: null,
  };
  const refuse = (line: string): Finding => ({ ...base, state: 'unmeasurable', line });

  const caps = fast.caps ?? FAST_DEFAULT_CAPS;
  const ts = 1 / caps.rate;
  const tolR = tolOf(series.r, RES_TOL);
  const loop = series.ohms + PIN_OHMS;
  const tau = simHenries / loop;

  if (!t.ground.has(series.other)) {
    return refuse(t.ground.has(far)
      ? `With ${ref} on the ground side of ${rRef}, the node between them swings below ground when the current is switched off, which the probe\u2019s input must not see. A fast capture needs ${rRef} between ${ref} and ground.`
      : `A fast capture needs ${rRef} between ${ref} and ground, so that the node between them stays inside the probe\u2019s range.`);
  }
  const blocked = driveProblem(t, far, [c.id], ref);
  if (blocked) return refuse(blocked);
  if (series.ohms < MIN_DRIVE_OHMS) {
    return refuse(`${rRef} is ${fmtEng(series.ohms, '\u03a9')}: the current through ${ref} would settle near ${fmtAmps(PIN_VOLTS / loop)}, and the probe\u2019s pin may supply ${fmtAmps(PIN_MAX_AMPS)}. Use ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')} or more.`);
  }
  const tauMin = L_MIN_TAU_SAMPLES * ts;
  if (tau < tauMin) {
    const most = twoSig(simHenries / tauMin - PIN_OHMS, false);
    const least = (MIN_DRIVE_OHMS + PIN_OHMS) * tauMin;
    return refuse(`The current through ${ref} and ${rRef} settles in about ${fmtEng(tau, 's')}; at ${fmtRate(caps.rate)} the probe needs ${fmtEng(tauMin, 's')} or more to time it. `
      + (most >= MIN_DRIVE_OHMS
        ? `A smaller ${rRef} slows it: ${fmtEng(most, '\u03a9')} or less would do, and the probe can drive down to ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')}.`
        : `A smaller ${rRef} would slow it, but under ${fmtEng(MIN_DRIVE_OHMS, '\u03a9')} the probe\u2019s pin would be overloaded: an inductor under about ${fmtEng(twoSig(least, true), 'H')} cannot be measured by this probe.`));
  }
  const room = (caps.maxSamples - L_PRE_SAMPLES) * ts;
  if (3 * tau > room) {
    const need = twoSig((3 * simHenries) / room - PIN_OHMS, true);
    return refuse(`The current through ${ref} and ${rRef} takes about ${fmtEng(3 * tau, 's')} to settle, and a capture holds ${fmtEng(room, 's')}. A larger ${rRef} speeds it up: ${fmtEng(need, '\u03a9')} or more would do.`);
  }

  const a = analogLead(leads, node);
  const d = digitalLead(map, far);
  if (!a || !d) return { ...base, state: 'needs-leads', line: fastLeadsLine(t, a ? null : node, d ? null : far) };

  const samples = Math.min(caps.maxSamples, Math.max(64, L_PRE_SAMPLES + Math.ceil((8 * tau) / ts)));
  const restMs = Math.min(BURST_REST_MAX_MS, Math.max(20, Math.ceil(10 * tau * 1000)));
  const high = (samples - L_PRE_SAMPLES) * ts;
  const plan: FastPlan = {
    channel: a.channel, lead: a.name, pin: d.pin, drive: d.name, driveNet: t.label(far),
    samples, idle: 0, first: 0, restMs, leadUs: 0, flipAt: L_PRE_SAMPLES,
    seconds: (2 * restMs) / 1000 + samples * ts + samples / 2600 + 0.05,
    warning: driveWarning(t, far, d.name, `0 V for ${fmtEng(restMs / 1000, 's')}, the probe\u2019s supply for ${fmtEng(high, 's')}, then 0 V again`),
    model: { kind: 'rl', ohms: series.ohms, henries: simHenries },
  };
  const ready: Finding = { ...base, fast: plan, line: `Ready for a fast capture through ${rRef}.` };
  const cap = fast.captures[base.key];
  if (!cap) return ready;

  // ── what the capture says ──
  const clock = captureClock(cap);
  if ('line' in clock) return { ...ready, state: 'no-data', line: clock.line, simulated: !!cap.simulated };
  const top = (1 << cap.burst.bits) - 1;
  const flip = cap.request.flipAt;
  const data = cap.burst.data;
  const when = (k: number) => (k - flip) * clock.ts + EDGE_LEAD_S;
  const rows: ExpRow[] = [];
  const rowOf = new Map<number, ExpRow>();
  for (let k = flip + 1; k < data.length; k++) {
    if (data[k] > top - RAIL_GUARD_COUNTS) continue;
    const row: ExpRow = { t: when(k), y: data[k] / top, c0: [1, 0], c1: [0, -1] };   // X − D·e^(−t/τ)
    rows.push(row); rowOf.set(k, row);
  }
  const here = t.label(node);
  const fail = (line: string): Finding => ({
    ...ready, state: 'no-data', line, simulated: !!cap.simulated,
    trace: traceOf(cap, clock.ts, top, [0], () => null),
  });
  const pre = data.slice(0, flip);
  const rest = pre.length ? pre.reduce((x, v) => x + v, 0) / pre.length : 0;
  const swing = Math.max(...data) - Math.min(...data);
  if (swing < 2 * RAIL_GUARD_COUNTS) {
    return fail(`${here} did not move when ${plan.drive} drove ${plan.driveNet}. Check that ${plan.drive} is clipped to ${plan.driveNet} and ${plan.lead} to ${here}.`);
  }
  if (rest > 0.05 * top) {
    return fail(`${here} was at ${volts2((rest / top) * (cap.vrefMv / 1000))} before the edge, not at rest. Something else is driving current through ${ref}.`);
  }
  const span = rows.length ? rows[rows.length - 1].t : 0;
  const fit = rows.length >= FIT_MIN_ROWS ? fitExponentials(rows, 2, clock.ts / 2, 50 * span, 0.5 / top) : null;
  if (!fit || fit.rms * top > Math.max(6, 0.03 * swing)) {
    return fail(`The edge on ${here} is not the rise one inductor and one resistor make, so nothing was read from it.`);
  }
  const [level, drop] = fit.beta;
  const settled = level - rest / top;                 // where the node ends up, as a share of the drive
  // the readings that are still on the way up are what time it
  const rising = rows.filter((r) => { const left = (level - r.y) / drop; return left >= 0.05 && left <= 0.95; }).length;
  if (!(settled > 0.1) || !(drop > 0) || rising < 3 || !fit.cov) {
    return fail(rising < 3
      ? `${here} had settled by the second reading: ${ref} with ${rRef} is faster than ${fmtRate(1 / clock.ts)} can time. ${ref} is smaller than its ${fmtEng(designHenries, 'H')}, or is bridged.`
      : `${here} settles at ${volts2(Math.max(0, settled) * (cap.vrefMv / 1000))}, too low to read the loop\u2019s resistance from. ${ref}\u2019s winding is far larger than ${rRef}.`);
  }
  const dTau = (2 * Math.sqrt(Math.max(0, fit.cov[2][2]))) / fit.tau;
  const dLevel = (2 * Math.sqrt(Math.max(0, fit.cov[0][0])) + 1.5 / top) / settled;
  if (span < 1.5 * fit.tau || dTau > 0.25) {
    return fail(`${here} was still rising when the capture ended (${fmtEng(span, 's')} against a time constant near ${fmtEng(fit.tau, 's')}), so where it settles, and with it the inductance, cannot be read. A larger ${rRef} speeds it up.`);
  }
  const loopOhms = series.ohms / settled;
  const henries = fit.tau * loopOhms;
  const uncertainty = Math.max(dTau, 0.02) + tolR + dLevel;
  const tolerance = tolOf(c, IND_TOL);
  const deviation = henries / designHenries - 1;
  const within = Math.abs(deviation) <= tolerance + uncertainty;
  const differs = Math.abs(henries / simHenries - 1) > Math.max(0.03, uncertainty);
  const extra = loopOhms - series.ohms;
  const winding = dcr?.measured?.kind === 'dcr' ? dcr.measured.ohms : null;
  return {
    ...ready, state: 'measured', simulated: !!cap.simulated,
    line: `${fmtEng(henries, 'H')} \u00b1${pct(uncertainty)}: ${offBy(deviation)} against the ${fmtEng(designHenries, 'H')} designed, ${within ? 'inside' : 'outside'} its \u00b1${pct(tolerance)}.${inUse ? ` The simulation uses ${fmtEng(simHenries, 'H')}, as measured.` : ''}`,
    notes: [
      `The current rose with a time constant of ${fmtEng(fit.tau, 's')}, timed from ${rising} reading${rising === 1 ? '' : 's'} on the way up, good to \u00b1${pct(Math.max(dTau, 0.02))}.`,
      `${here} settles at ${pct(settled)} of the drive, which puts the loop at ${fmtEng(loopOhms, '\u03a9')}: ${rRef} (${fmtEng(series.ohms, '\u03a9')} \u00b1${pct(tolR)}) plus ${fmtEng(Math.max(0, extra), '\u03a9')} of winding and probe pin${winding !== null ? `, of which the recording put the winding at ${fmtEng(winding, '\u03a9')}` : ''}. The inductance is the time constant times that.`,
      `Sampled at ${fmtRate(1 / clock.ts)} by the probe\u2019s own timer, ${cap.burst.bits} bits.`,
      `Measured at up to ${fmtAmps((settled * (cap.vrefMv / 1000)) / series.ohms)}. An inductor that saturates at a higher current will read lower there.`,
      ...inputNote(series.inputs, here),
    ],
    apply: differs ? { partId: c.id, model: measuredModel(engValue(henries, 'H')), label: `Use ${fmtEng(henries, 'H')}` } : null,
    measured: {
      kind: 'inductance', henries, uncertainty, designHenries, deviation, tolerance, within,
      tau: fit.tau, loopOhms, seriesOhms: series.ohms, samplesPerSecond: 1 / clock.ts,
    },
    trace: traceOf(cap, clock.ts, top, [0], (k) => { const r = rowOf.get(k); return r ? fit.at(r) : null; }),
  };
}

// ── the whole board ─────────────────────────────────────────────────────────

/**
 * Every part of the design a recording or a fast capture can measure, and
 * what the recording and the captures (when there are any) say about it. With
 * `rec` null the findings say which parts are ready and which need a lead
 * moved first.
 */
export function characterise(
  design: Design, refs: Map<string, string>, map: ProbeMap, rec: Recording | null,
  fast: FastInput = { caps: null, captures: {} },
): Characterisation {
  const t = topology(design, refs);
  const leads = new Leads(t, map, rec ? rec.hello : null);
  const usable = rec && rec.frames.length ? rec : null;
  const ops = usable ? operatingPoints(usable.frames, usable.hello, leads.inUse()) : null;
  const findings: Finding[] = [];
  const quick: Finding[] = [];
  for (const c of t.comp.values()) {
    const role = t.role.get(c.id);
    let f: Finding | null = null;
    let q: Finding | null = null;
    if (role === 'led' || role === 'diode') f = junctionFinding(t, leads, c, ops);
    else if (role === 'capacitor') { f = rcFinding(t, leads, c, usable); q = esrFinding(t, leads, map, c, fast); }
    else if (role === 'inductor') { f = dcrFinding(t, leads, c, ops, usable ? usable.hello.hz : 100); q = inductanceFinding(t, leads, map, c, fast, f); }
    else if (role === 'potentiometer') f = potFinding(t, leads, c, ops);
    if (f) findings.push(f);
    if (q) quick.push(q);
  }
  for (const net of design.nets || []) {
    const f = net ? dividerFinding(t, leads, net.id, ops) : null;
    if (f) findings.push(f);
  }
  // the simulated probe hands back the solver's own numbers: nothing there to adopt
  if (usable?.simulated) for (const f of findings) { f.apply = null; f.control = null; }
  for (const f of quick) if (f.simulated) f.apply = null;
  findings.push(...quick);
  findings.sort((a, b) => natural(a.title, b.title));
  const frames = usable ? usable.frames.length : 0;
  const windows = ops ? ops.steady + ops.moving : 0;
  return {
    findings, frames,
    seconds: usable ? frames / usable.hello.hz : 0,
    points: ops ? ops.points.length : 0,
    moving: windows ? ops!.moving / windows : 0,
    simulated: !!usable?.simulated,
  };
}

/** The design with a part's measured model set, or (model null) removed. Only simModel changes. */
export function withMeasuredModel(design: Design, partId: string, model: string | null): Design {
  return {
    ...design,
    components: (design.components || []).map((c) => {
      if (!c || c.id !== partId) return c;
      if (model !== null) return { ...c, simModel: model };
      if (measuredValue(c) === null) return c;       // some other model: not ours to remove
      const rest = { ...c };
      delete rest.simModel;
      return rest;
    }),
  };
}

// ── the dataset ─────────────────────────────────────────────────────────────

export interface DatasetMeta {
  board: string;
  recordedAt: string;      // ISO 8601
  source: string;          // 'serial' | 'relay' | 'sim'
  hello: ProbeHello;
}

/** What one recording and the fast captures measured, as a self-describing JSON document. */
export function datasetJson(ch: Characterisation, design: Design, refs: Map<string, string>, meta: DatasetMeta): string {
  const comp = new Map((design.components || []).filter(Boolean).map((c) => [c.id, c]));
  const part = (id: string) => {
    const c = comp.get(id);
    return {
      ref: refs.get(id) || c?.name || id,
      name: c?.name || '',
      type: c?.type || '',
      value: c?.value || '',
      ...(c?.tolerance ? { tolerance: c.tolerance } : {}),
      ...(c?.partNumber ? { partNumber: c.partNumber } : {}),
      ...(c?.manufacturer ? { manufacturer: c.manufacturer } : {}),
    };
  };
  const round = (x: number) => Number(x.toPrecision(6));
  const numbers = (m: Measured) => JSON.parse(JSON.stringify(m, (_k, v) => (typeof v === 'number' ? round(v) : v)));
  return `${JSON.stringify({
    format: 'zaplabs-characterisation/1',
    board: meta.board,
    recordedAt: meta.recordedAt,
    probe: {
      firmware: meta.hello.firmware, source: meta.source, referenceVolts: meta.hello.vrefMv / 1000,
      framesPerSecond: meta.hello.hz, adcBits: meta.hello.adcBits,
      ...(meta.hello.burst ? { fastCapture: { samplesPerSecond: meta.hello.burst.rate, bits: meta.hello.burst.bits, samples: meta.hello.burst.maxSamples } } : {}),
    },
    recording: { frames: ch.frames, seconds: round(ch.seconds), operatingPoints: ch.points, movingShare: round(ch.moving) },
    ...(ch.simulated ? { warning: 'Recorded from the simulated probe: these are the solver\u2019s own numbers, not measurements of a board.' } : {}),
    units: {
      volts: 'V', amps: 'A', ohms: 'ohm', farads: 'F', henries: 'H', tau: 's', position: '0 at the CW end to 1 at the CCW end',
      deviation: 'fraction of the design value', uncertainty: 'fraction', tolerance: 'fraction', plusMinus: 'the unit of the value it follows',
    },
    measurements: ch.findings.filter((f) => f.measured).map((f) => ({
      what: f.title,
      parts: f.partIds.map(part),
      method: f.fast !== undefined ? 'fast capture' : 'recording',
      ...(f.simulated ? { warning: 'Captured from the simulated probe: the design\u2019s own values played back, not a measurement of a board.' } : {}),
      result: f.line,
      ...numbers(f.measured!),
      assumptions: f.notes,
    })),
  }, null, 2)}\n`;
}
