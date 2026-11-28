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
//             resistance (the inductance itself is far too fast to follow)
//   pot       a potentiometer whose wiper nothing loads: where the wiper
//             sits, from the last steady reading
//
// Nothing is guessed. A part is only measured from nets that are read by an
// analog lead, are ground, or are a supply rail (taken at its design voltage
// and said so); a part that cannot be measured says which net needs a lead.
// Pure and deterministic: no DOM, no clocks.
import type { CComp, Design } from './model.ts';
import { VT, dioParams, measuredModel, measuredValue, parseValue, parseWaveform, potPins, railVoltage, roleOf } from './solver.ts';
import type { PartRole } from './solver.ts';
import { PROBE_ANALOG, countsToVolts, netKey } from './probe.ts';
import type { ProbeFrame, ProbeHello, ProbeMap } from './probe.ts';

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
  | { kind: 'pot'; position: number; uncertainty: number };   // 0..1 in the solver's sense: 0 at CW, 1 at CCW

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
  const speed = `The inductance itself settles far faster than ${hz} frames/s can follow, so it is not measured.`;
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

// ── the whole board ─────────────────────────────────────────────────────────

/**
 * Every part of the design a recording can measure, and what the recording
 * (when there is one) says about it. With `rec` null the findings say which
 * parts are ready and which need a lead moved first.
 */
export function characterise(design: Design, refs: Map<string, string>, map: ProbeMap, rec: Recording | null): Characterisation {
  const t = topology(design, refs);
  const leads = new Leads(t, map, rec ? rec.hello : null);
  const usable = rec && rec.frames.length ? rec : null;
  const ops = usable ? operatingPoints(usable.frames, usable.hello, leads.inUse()) : null;
  const findings: Finding[] = [];
  for (const c of t.comp.values()) {
    const role = t.role.get(c.id);
    let f: Finding | null = null;
    if (role === 'led' || role === 'diode') f = junctionFinding(t, leads, c, ops);
    else if (role === 'capacitor') f = rcFinding(t, leads, c, usable);
    else if (role === 'inductor') f = dcrFinding(t, leads, c, ops, usable ? usable.hello.hz : 100);
    else if (role === 'potentiometer') f = potFinding(t, leads, c, ops);
    if (f) findings.push(f);
  }
  for (const net of design.nets || []) {
    const f = net ? dividerFinding(t, leads, net.id, ops) : null;
    if (f) findings.push(f);
  }
  findings.sort((a, b) => natural(a.title, b.title));
  // the simulated probe hands back the solver's own numbers: nothing there to adopt
  if (usable?.simulated) for (const f of findings) { f.apply = null; f.control = null; }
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

/** One recording's measurements as a self-describing JSON document. */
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
    },
    recording: { frames: ch.frames, seconds: round(ch.seconds), operatingPoints: ch.points, movingShare: round(ch.moving) },
    ...(ch.simulated ? { warning: 'Recorded from the simulated probe: these are the solver\u2019s own numbers, not measurements of a board.' } : {}),
    units: { volts: 'V', amps: 'A', ohms: 'ohm', farads: 'F', tau: 's', position: '0 at the CW end to 1 at the CCW end', deviation: 'fraction of the design value', uncertainty: 'fraction', tolerance: 'fraction' },
    measurements: ch.findings.filter((f) => f.measured).map((f) => ({
      what: f.title,
      parts: f.partIds.map(part),
      result: f.line,
      ...numbers(f.measured!),
      assumptions: f.notes,
    })),
  }, null, 2)}\n`;
}
