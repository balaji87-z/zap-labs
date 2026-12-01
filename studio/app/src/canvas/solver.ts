// Simulation solver (P9b/P10a, spec §10.14 beyond readiness): a modified-
// nodal-analysis DC operating point over the design's own nets. Linear types
// are stamped directly — supplies clamp their net, grounds anchor the
// reference, resistors stamp conductance, capacitors are open, inductors
// short (warned). P10a adds the nonlinear junction: LEDs and diodes solve by
// Newton–Raphson on the Shockley equation with a pn-junction step limiter
// (plan §4.2), reporting device current with overcurrent/reverse-bias
// warnings; buttons/switches conduct only when closed. Everything else (ICs,
// sensors…) still BLOCKS the solve with a named list — the solver never
// invents a number. Pure + deterministic; type-only imports so node --test
// can run it directly.
import type { CComp, Design } from './model';
import { symbolFor } from '../../../site/js/viewer/schematic.mjs';
import { bjtParams, mosParams, opampParams, GENERIC_MOS_NOTE } from './devices.ts';
import type { BjtParams, MosParams, OpampParams } from './devices.ts';

// ── Value parsing ───────────────────────────────────────────────────────────

// Case-sensitive SI prefixes — 'M' mega vs 'm' milli is a 9-orders difference.
const SI: Record<string, number> = {
  p: 1e-12, n: 1e-9, 'µ': 1e-6, 'μ': 1e-6, u: 1e-6, U: 1e-6,
  m: 1e-3, k: 1e3, M: 1e6, meg: 1e6, MEG: 1e6, Meg: 1e6, g: 1e9, G: 1e9,
};

/**
 * SI engineering strings → raw number: '10k' 10000, '4.7k' 4700, '100nF'
 * 1e-7, '1M' 1e6 ('M' is mega; milli is 'm'), '10µH' 1e-5, '220' 220, '0' 0.
 * Trailing unit letters (Ω/F/H/V/A) are allowed but not required.
 * Anything that doesn't parse (e.g. a colour name) returns NaN.
 */
export function parseValue(v: string | undefined | null): number {
  const s = String(v || '').trim();
  if (!s) return NaN;
  const m = s.match(/^([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(meg|[kKmMgGpPnµμuU])?\s*[ωΩohmfaѵhvr]*$/i);
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return NaN;
  const pfx = m[2] || '';
  return n * (pfx ? (SI[pfx] ?? NaN) : 1);
}

/** Source voltage from a part's value ('5V') or name ('5V Supply'). */
export function parseVolts(v: string | undefined | null): number | null {
  const m = String(v || '').match(/([+-]?\d+(?:\.\d+)?)\s*v/i);
  return m ? parseFloat(m[1]) : null;
}

// ── Junction model (P10a, plan §4.2) ────────────────────────────────────────
// Shockley: I = Is·(e^(V/(n·Vt)) − 1), Vt = 25.85 mV. An LED's Is is derived
// from its nominal Vf@If (n = 2, the plan's choice; Vf from the colour or a
// "2V" value, If = 20 mA per §3.2); a plain diode from 0.7 V @ 10 mA, n = 1.
// Newton–Raphson linearises the junction each step into a companion
// conductance + source; Vd steps through a SPICE pn-junction limiter. gmin
// bridges the junction only — never node-to-ground, so a floating island
// with no junction still reports honestly instead of quietly reading 0 V.
export const VT = 0.02585;
const GMIN = 1e-12;
const LED_IF = 0.020;
const DIODE_VF = 0.7;
const DIODE_IF = 0.010;
const LED_ABS_MAX = 0.030;   // §3.2: absolute max 20–30 mA
const LED_VR = 5;            // §3.2: reverse beyond ≈5 V fails the part
const EXP_CAP = 80;          // e^80 ≈ 5.5e34 — ONE clamp for the device equation, the
                             // Newton companion and the KCL residual, so all three
                             // describe the same junction and Newton stays self-consistent


export interface DioParams { is: number; n: number; vf: number; }

export function dioCurrent(p: DioParams, v: number): number {
  return p.is * (Math.exp(Math.min(v / (p.n * VT), EXP_CAP)) - 1);
}

const LED_VF: Array<[RegExp, number]> = [
  [/infrared|\bir\b/, 1.2], [/red|rgb/, 2.0], [/orange|amber|yellow/, 2.1],
  [/green/, 2.1], [/blue|cyan|uv|violet|white|pink/, 3.2],
];

/** Junction parameters for a placed LED/diode, honest about fallbacks. */
export function dioParams(kind: 'led' | 'diode', value: string | undefined, name: string): { p: DioParams; note?: string } {
  const v = String(value || '').trim().toLowerCase();
  const ifA = kind === 'led' ? LED_IF : DIODE_IF;
  const n = kind === 'led' ? 2 : 1;
  let vf = kind === 'led' ? NaN : DIODE_VF;
  let note: string | undefined;
  const volts = parseVolts(v);
  if (kind === 'led') {
    if (volts !== null && volts > 0.5 && volts < 6) vf = volts;
    else {
      const hit = LED_VF.find(([re]) => re.test(v))
        || LED_VF.find(([re]) => re.test(String(name || '').toLowerCase()));
      if (hit) {
        vf = hit[1];
        if (/rgb/.test(v)) note = 'RGB LED modelled on its red die';
      } else {
        vf = 2.0;
        note = `value "${value}" is neither a known colour nor a voltage — modelled as a 2.0 V red`;
      }
    }
  } else if (volts !== null && volts > 0.1 && volts < 3) {
    vf = volts;
  } else if (volts !== null) {
    note = `"${value}" isn't a forward voltage — modelled as a ${DIODE_VF} V silicon junction`;
  } else if (/zener|shunt/.test(v) || /zener|shunt/.test(String(name || '').toLowerCase())) {
    note = 'reverse breakdown (zener behaviour) is not modelled — reverse is an open circuit here';
  }
  return { p: { is: ifA / (Math.exp(vf / (n * VT)) - 1), n, vf }, note };
}

/** SPICE pn-junction step limiter — keeps Newton honest when Vd wants to jump.
    Returns the limited value and whether the limiter altered it (an iteration
    where the limiter fired is never a converged iteration). */
export function pnjLimit(vNew: number, vOld: number, vt: number, vcrit: number): { v: number; limited: boolean } {
  let limited = false;
  if (vNew > vcrit && Math.abs(vNew - vOld) > vt + vt) {
    if (vOld > 0) {
      const arg = 1 + (vNew - vOld) / vt;
      vNew = arg > 0 ? vOld + vt * Math.log(arg) : vcrit;
    } else {
      vNew = vt * Math.log(vNew / vt);
    }
    limited = true;
  }
  return { v: vNew, limited };
}

/** True junction current with the exponent clamped (~80) so the residual
    evaluation can never overflow — e^80 ≈ 5.5e34 is already astronomic. */
export function dioCurrentClamped(p: DioParams, v: number): number {
  return p.is * (Math.exp(Math.min(v / (p.n * VT), 80)) - 1);
}

// ── Part roles ──────────────────────────────────────────────────────────────

export type PartRole =
  | 'ground' | 'supply' | 'rail' | 'resistor' | 'potentiometer' | 'capacitor' | 'inductor' | 'current'
  | 'led' | 'diode' | 'switch'
  | 'bjt' | 'mosfet' | 'opamp'
  | 'mcu'
  | 'unsupported';

// The role of a part by the symbol it is drawn as, so a part is solved as
// what the schematic shows: a part number, a polarity or a channel is read
// from the type, the name and the value exactly as the schematic reads them.
const DEVICE_ROLE: Record<string, 'bjt' | 'mosfet' | 'opamp'> = {
  npn: 'bjt', pnp: 'bjt', nmos: 'mosfet', pmos: 'mosfet', opamp: 'opamp',
};
type Described = Pick<CComp, 'type' | 'name'> & Partial<Pick<CComp, 'value'>>;
const deviceRole = (c: Described): 'bjt' | 'mosfet' | 'opamp' | undefined => (
  DEVICE_ROLE[symbolFor({ type: c.type, name: c.name, value: c.value })]
);

/** True for a role the transient and AC solvers have no model for: such a
    part stamps nothing, is open, and is named in the result's warnings. */
const unmodelled = (role: PartRole): boolean => (
  role === 'unsupported' || role === 'bjt' || role === 'mosfet' || role === 'opamp'
);

/** The same for the DC solver, which models all three. */
const unmodelledAtDc = (role: PartRole): boolean => role === 'unsupported';

/** Classify a placed part. Catalog supplies land as type 'generic' + a
    supply-flavoured name (guessType has no power rule), so names decide too.
    A transistor, a MOSFET and an op-amp are known by type or by part number,
    in the name or in the value. */
export function roleOf(c: Described): PartRole {
  const t = String(c.type || '').toLowerCase();
  const n = String(c.name || '').toLowerCase();
  // A part whose type says transistor, MOSFET or op-amp is one whatever its
  // name goes on to say: "Q1 low-side switch" is no push button and a
  // "rail-to-rail op-amp" is no supply rail. The name still says which member
  // of the family it is.
  const device = deviceRole(c);
  if (device && deviceRole({ type: c.type, name: '', value: c.value })) return device;
  if (t === 'ground' || t === 'gnd' || /^(gnd|ground|earth|0v)$/i.test(n)) return 'ground';
  if (['supply', 'voltage', 'vsource', 'vdc', 'power', 'rail', 'battery'].includes(t)
    || /\b(dc|ac)\s+source\b|supply|battery|power rail/i.test(n)) return 'supply';
  // §4.5b — a named power net the user drops as a generic part (5V, 3.3V, VCC):
  // it is a rail, not an unknown part. Treating it as unsupported fails the
  // whole solve and silently kills every sim state the program drives.
  if (/^(5v|3\.3v|3v3|vcc|vdd|avs|aref|vin|bat|\+[\d.]+v?)$/i.test(n)) return 'rail';
  if (/\b(rail|power net)\b/i.test(n)) return 'rail';
  if (['current', 'isource', 'idc', 'current_source'].includes(t) || /\bcurrent\s+source\b/i.test(n)) return 'current';
  if (t === 'capacitor' || t === 'capacitance') return 'capacitor';
  if (t === 'inductor' || t === 'inductance' || t === 'coil') return 'inductor';
  // §5.4 — the potentiometer is a live control: its wiper moves during Run
  // (three nets: CCW/Wiper/CW). Named OR typed — the catalog's generic part
  // lands as a 'resistor' type with a potentiometer name, so this must beat
  // the resistor branch.
  if (t === 'potentiometer' || t === 'pot' || /pot(entiometer)?\b/i.test(n)) return 'potentiometer';
  if (t === 'resistor' || t === 'resistance') return 'resistor';
  if (t === 'led') return 'led';
  if (t === 'diode' || /diode|zener|rectifier|schottky|\b1n\d{4}\b/i.test(n)) return 'diode';
  if (t === 'button' || t === 'switch') return 'switch';
  // By name alone, ahead of the word "switch": a "2N7000 switch" is a MOSFET.
  if (device) return device;
  if (/button|switch/.test(n)) return 'switch';
  // P12b §6: the MCU drives its pins from a compiled program — during Run its
  // pin states enter as sources (pinSources). With none, its pins are Hi-Z,
  // so the MCU stamps nothing and never blocks the solve.
  if (['mcu', 'module', 'microcontroller'].includes(t)
    || /arduino|esp32|esp8266|rp2040|stm32|microcontroller|\bcpu\b/i.test(n)) return 'mcu';
  return 'unsupported';
}

// ── Measured models (P13) ───────────────────────────────────────────────────
// A part characterised on the real board (canvas/characterise.ts) carries what
// was measured in its simModel: "measured 1.81V", "measured 9.1µF". The solver
// then models the part as measured. `value` is what the BOM orders and is
// never rewritten.
const MEASURED = /^measured[:\s]+(\S.*)$/i;
export const measuredModel = (text: string): string => `measured ${text}`;

/** The measured value a part's simModel carries, when it is one this part can use. */
export function measuredValue(c: Pick<CComp, 'type' | 'name' | 'simModel'>): string | null {
  const m = String(c.simModel || '').trim().match(MEASURED);
  if (!m) return null;
  const text = m[1].trim();
  const role = roleOf(c);
  if (role === 'led' || role === 'diode') {
    const v = parseVolts(text);
    const [lo, hi] = role === 'led' ? [0.5, 6] : [0.1, 3];
    return v !== null && v > lo && v < hi ? text : null;
  }
  if (role === 'resistor' || role === 'capacitor' || role === 'inductor') {
    const v = parseValue(text);
    return Number.isFinite(v) && v > 0 ? text : null;
  }
  return null;
}

const asMeasured = (c: CComp): CComp => {
  const text = measuredValue(c);
  return text ? { ...c, value: text } : c;
};

function measuredNotes(placed: CComp[], refOf: (id: string) => string): string[] {
  const out: string[] = [];
  for (const c of placed) {
    const text = measuredValue(c);
    if (text) out.push(`${refOf(c.id)} is modelled as measured on the board (${text}), not from its design value${c.value ? ` "${c.value}"` : ''}`);
  }
  return out;
}

/** A driven MCU pin: the firmware's output becomes a voltage source on the
    pin's net (HIGH = the board voltage, LOW = 0 V — an Uno pin is a real
    rail when driven). */
export interface PinSource { comp: string; pin: string; volts: number }
export interface SolveOpts {
  pinSources?: PinSource[];
  /** §5.4 — live control values from the run (potentiometer wipers). */
  controls?: ControlValue[];
}

// ── §5.4 live controls (the potentiometer's wiper) ────────────────────────
// A control value is a per-part override the run holds in its transient
// state; the solver consumes it instead of a saved property, so dragging a
// control never edits the design. Pure: the caller decides persistence.
export interface ControlValue {
  /** the placed part's id */
  comp: string;
  /** the control's id on that part's PartDef */
  control: string;
  /** the value the user set (a slider's 0..1 wiper) */
  value: number;
}

/** A potentiometer's three pins, resolved from its net connections.
 *    `ccw`/`cw`    — the track's two ends
 *    `wiper`       — the moving contact
 *  Pin labels follow §3.4: named (CCW/Wiper/CW) or Pin1/Pin2/Pin3, falling
 *  back to net order when the nets carry no labels (never a silent guess —
 *  a warning names the assumption). */
export interface PotPins { ccw: string; cw: string; wiper: string }

/** Resolve a potentiometer's pins from its net connections. Returns null
 *    when the part doesn't have three distinct nets — the caller reports.
 *    Labels: CCW/Wiper/CW (§3.4) or Pin1/Pin2/Pin3; unlabelled nets fill the
 *    unnamed slots in sorted order (deterministic — never a coin flip). */
export function potPins(
  pinsOfComp: Array<{ net: string; pin: string }> | undefined,
  memberOf: Set<string> | undefined,
): PotPins | null {
  const cs = pinsOfComp || [];
  const uniq = [...(memberOf || new Set())];
  if (uniq.length !== 3) return null;
  const netOf = (re: RegExp) => cs.find((x) => re.test(String(x.pin || '')))?.net;
  const wiper = netOf(/^wiper$|^w$/i) ?? netOf(/^pin2$/i);
  const ccw = netOf(/^ccw$/i) ?? netOf(/^pin1$/i);
  const cw = netOf(/^cw$/i) ?? netOf(/^pin3$/i);
  const known = new Set([wiper, ccw, cw].filter(Boolean) as string[]);
  const rest = uniq.filter((n) => !known.has(n)).sort();
  const fill = <T,>(v: T | undefined): T | undefined => (v ?? rest.shift()) as T | undefined;
  const w = fill(wiper), a = fill(ccw), b = fill(cw);
  if (!w || !a || !b || w === a || w === b || a === b) return null;
  return { ccw: a, cw: b, wiper: w };
}

/** The potentiometer's total resistance, from its value ('10k' → 10 000 Ω).
 *    Junk → null (the caller blocks with the part's name). */
export function potTotalOhms(c: { value?: string }): number | null {
  const ohm = parseValue(c.value);
  return Number.isFinite(ohm) && ohm > 0 ? ohm : null;
}

/** §3.4 — the wiper position as a fraction 0..1 of the track, with the
 *    live control shadowing the saved value. Clamp + guard NaN: a control
 *    never silently drives the board off its rails. */
export function potPosition(c: { value?: string }, controls: ControlValue[] | undefined): number {
  const fromControl = controls?.find((cv) => cv.control === 'wiper')?.value;
  const pos = typeof fromControl === 'number'
    ? fromControl
    : (() => { const p = parseValue(c.value?.match(/pos(?:ition)?\s*=?\s*([\d.]+)/i)?.[1]); return Number.isFinite(p) ? p : 0.5; })();
  return Math.max(0, Math.min(1, Number.isFinite(pos) ? pos : 0.5));
}

// ── Solve ───────────────────────────────────────────────────────────────────

export interface NodeVolt { net: string; volts: number; }
export interface SourceCurrent { ref: string; amps: number; }
export interface PartCurrent { ref: string; kind: string; amps: number; ohms?: number; }

/** A junction reports its forward current and voltage. A transistor (kind
    'bjt') reports its collector current and its collector-emitter voltage, a
    MOSFET (kind 'mosfet') its drain current and its drain-source voltage:
    both positive when it conducts the way it is meant to, with its region. */
export interface DeviceCurrent { ref: string; kind: string; amps: number; volts: number; region?: BjtRegion | MosRegion; }

export type SolveResult =
  | { ok: true; nodes: NodeVolt[]; sources: SourceCurrent[]; devices: DeviceCurrent[]; partCurrents: PartCurrent[]; warnings: string[] }
  | { ok: false; kind: 'empty' | 'unsupported' | 'no-ground' | 'singular' | 'no-converge'; reason: string; parts?: string[] };

const LOW_OHM = 1e-3;          // modelled short/jumper (0Ω resistors, inductors at DC)
const PIVOT_FLOOR = 1e-13;     // singular detection — low enough that the node gmin (1e-12 S) still pivots

interface Row { n: number; a: Float64Array; b: number; }

// ── Bipolar transistor (P28 A-08) ───────────────────────────────────────────
// The Ebers-Moll transport model, in the transistor's own polarity (voltages
// and currents as an NPN has them; a PNP is the same device with every sign
// turned):
//   Ibe = (Is/βF)·(e^(Vbe/Vt) − 1)     Ibc = (Is/βR)·(e^(Vbc/Vt) − 1)
//   Ict = Is·(e^(Vbe/Vt) − e^(Vbc/Vt))
//   Ic = Ict − Ibc     Ib = Ibe + Ibc     Ie = −(Ict + Ibe)
// It has no Early effect, no breakdown, no junction capacitance and no change
// with temperature: the collector current of a transistor in its active region
// is β times the base current at any collector voltage.

export type BjtRegion = 'off' | 'active' | 'saturated';

/** Above this forward voltage a junction of a transistor counts as conducting. */
const BJT_JUNCTION_ON = 0.4;
/** A reverse collector current above this is worth a warning. */
const BJT_BACKWARDS = 1e-6;

/** The current into each terminal, and the slope of each junction's
    exponential (gmf for base-emitter, gmr for base-collector). */
export function bjtPoint(p: BjtParams, vbe: number, vbc: number): { ic: number; ib: number; ie: number; gmf: number; gmr: number } {
  const ef = Math.exp(Math.min(vbe / VT, EXP_CAP));
  const er = Math.exp(Math.min(vbc / VT, EXP_CAP));
  const ict = p.is * (ef - er);
  const ibe = (p.is / p.bf) * (ef - 1);
  const ibc = (p.is / p.br) * (er - 1);
  return { ic: ict - ibc, ib: ibe + ibc, ie: -(ict + ibe), gmf: (p.is * ef) / VT, gmr: (p.is * er) / VT };
}

/** Saturated when the base-collector junction conducts, off when neither
    junction does, active otherwise. */
export function bjtRegion(vbe: number, vbc: number): BjtRegion {
  if (vbc > BJT_JUNCTION_ON) return 'saturated';
  return vbe > BJT_JUNCTION_ON ? 'active' : 'off';
}

/** A transistor in the matrix: its three nodes (0 is ground), its polarity
    (1 NPN, −1 PNP) and its parameters. */
interface BjtStamp { b: number; c: number; e: number; s: 1 | -1; p: BjtParams; }

/** Stamp the transistor linearised about (vbe, vbc), which are in its own
    polarity. The current into terminal t is
      s·It(vbe, vbc) ≈ gbe_t·(Vb − Ve) + gbc_t·(Vb − Vc) + s·(It0 − gbe_t·vbe − gbc_t·vbc),
    so the conductances are the same for both polarities and only the
    constant term turns with s. */
function stampBjt(rows: Row[], q: BjtStamp, vbe: number, vbc: number): void {
  const at = bjtPoint(q.p, vbe, vbc);
  // Capped as the diode's companion is, for the same reason: a junction
  // forced far forward would otherwise swamp the elimination's pivots.
  const gmf = Math.min(at.gmf, 1e9), gmr = Math.min(at.gmr, 1e9);
  const gbe = gmf / q.p.bf + GMIN, gbc = gmr / q.p.br + GMIN;
  const terminals: Array<[number, number, number, number]> = [
    [q.c, at.ic, gmf, -(gmr + gbc)],
    [q.b, at.ib, gbe, gbc],
    [q.e, at.ie, -(gmf + gbe), gmr],
  ];
  for (const [node, i0, tbe, tbc] of terminals) {
    if (!node) continue;
    const row = rows[node - 1];
    if (q.b) row.a[q.b - 1] += tbe + tbc;
    if (q.e) row.a[q.e - 1] -= tbe;
    if (q.c) row.a[q.c - 1] -= tbc;
    row.b -= q.s * (i0 - tbe * vbe - tbc * vbc);
  }
}

const BJT_PIN_WORDS: Record<'B' | 'C' | 'E', string> = { B: 'base', C: 'collector', E: 'emitter' };

// ── MOSFET (P28 A-09) ───────────────────────────────────────────────────────
// The level-1 (Shichman-Hodges) enhancement MOSFET, in the device's own
// polarity (voltages and currents as an N-channel one has them; a P-channel
// one is the same device with every sign turned). With Vov = Vgs − Vth:
//   off         Vov ≤ 0          Id = 0
//   triode      Vds < Vov        Id = Kp·(Vov·Vds − Vds²/2)·(1 + λ·Vds)
//   saturation  Vds ≥ Vov        Id = (Kp/2)·Vov²·(1 + λ·Vds)
// With the drain below the source the channel works the other way round:
// the two ends change places. The gate takes no current. It has no body
// diode, no capacitance, no breakdown and no change with temperature.

export type MosRegion = 'off' | 'triode' | 'saturation';

/** 1 pS from drain to source, part of the model: an off MOSFET never leaves
    its drain without a path. */
const MOS_LEAK = 1e-12;
/** A drain this far below the source is where a real MOSFET's body diode conducts. */
const MOS_BODY_DIODE = 0.5;

/** The drain current (into the drain, out of the source) and its slopes
    against Vgs and Vds, with the region the channel is in. */
export function mosPoint(p: MosParams, vgs: number, vds: number): { id: number; gm: number; gds: number; region: MosRegion } {
  const forward = (g: number, d: number): { i: number; gm: number; gds: number; region: MosRegion } => {
    const vov = g - p.vth;
    if (vov <= 0) return { i: 0, gm: 0, gds: 0, region: 'off' };
    const clm = 1 + p.lambda * d;
    if (d < vov) {
      const core = vov * d - (d * d) / 2;
      return { i: p.kp * core * clm, gm: p.kp * d * clm, gds: p.kp * (vov - d) * clm + p.kp * core * p.lambda, region: 'triode' };
    }
    const half = (p.kp / 2) * vov * vov;
    return { i: half * clm, gm: p.kp * vov * clm, gds: half * p.lambda, region: 'saturation' };
  };
  if (vds >= 0) {
    const at = forward(vgs, vds);
    return { id: at.i + MOS_LEAK * vds, gm: at.gm, gds: at.gds + MOS_LEAK, region: at.region };
  }
  // The ends change places: the gate is measured from the drain, and the
  // current i(Vgs − Vds, −Vds) runs from the source to the drain.
  const at = forward(vgs - vds, -vds);
  return { id: -at.i + MOS_LEAK * vds, gm: -at.gm, gds: at.gm + at.gds + MOS_LEAK, region: at.region };
}

/** A MOSFET in the matrix: its three nodes (0 is ground), its polarity
    (1 N-channel, −1 P-channel) and its parameters. */
interface MosStamp { g: number; d: number; s: number; pol: 1 | -1; p: MosParams; }

/** Stamp the MOSFET linearised about (vgs, vds), which are in its own
    polarity. The current into the drain is
      pol·Id ≈ gm·(Vg − Vs) + gds·(Vd − Vs) + pol·(Id0 − gm·vgs − gds·vds),
    and the same current leaves by the source. */
function stampMos(rows: Row[], q: MosStamp, vgs: number, vds: number): void {
  const at = mosPoint(q.p, vgs, vds);
  const ieq = q.pol * (at.id - at.gm * vgs - at.gds * vds);
  for (const [node, sign] of [[q.d, 1], [q.s, -1]] as const) {
    if (!node) continue;
    const row = rows[node - 1];
    if (q.g) row.a[q.g - 1] += sign * at.gm;
    if (q.d) row.a[q.d - 1] += sign * at.gds;
    if (q.s) row.a[q.s - 1] -= sign * (at.gm + at.gds);
    row.b -= sign * ieq;
  }
}

// SPICE's two step limiters for a MOSFET (fetlim and limvds, from SPICE2 and
// kept in every SPICE since). A gate may move freely while the channel stays
// well on or well off, and only a few volts a step across its threshold; a
// drain may not fall through the knee in one step.
function fetLimit(vNew: number, vOld: number, vth: number): number {
  const hi = Math.abs(2 * (vOld - vth)) + 2, lo = hi / 2 + 2, wellOn = vth + 3.5;
  const dv = vNew - vOld;
  if (vOld >= vth) {
    if (vOld >= wellOn) {
      if (dv <= 0) return vNew >= wellOn ? (-dv > lo ? vOld - lo : vNew) : Math.max(vNew, vth + 2);
      return dv >= hi ? vOld + hi : vNew;
    }
    return dv <= 0 ? Math.max(vNew, vth - 0.5) : Math.min(vNew, vth + 4);
  }
  if (dv <= 0) return -dv > hi ? vOld - hi : vNew;
  if (vNew <= vth + 0.5) return dv > lo ? vOld + lo : vNew;
  return vth + 0.5;
}
function vdsLimit(vNew: number, vOld: number): number {
  if (vOld >= 3.5) {
    if (vNew > vOld) return Math.min(vNew, 3 * vOld + 2);
    return vNew < 3.5 ? Math.max(vNew, 2) : vNew;
  }
  return vNew > vOld ? Math.min(vNew, 4) : Math.max(vNew, -0.5);
}

/** The next estimate of (vgs, vds) from the solved pair, limited from the
    previous estimate; with the drain below the source the gate is limited
    from the drain, the end that then acts as the source. */
function mosLimit(now: { vgs: number; vds: number }, old: { vgs: number; vds: number }, vth: number): { vgs: number; vds: number; limited: boolean } {
  let vgs: number, vds: number;
  if (old.vds >= 0) {
    vgs = fetLimit(now.vgs, old.vgs, vth);
    vds = vdsLimit(now.vds, old.vds);
  } else {
    const vgd = fetLimit(now.vgs - now.vds, old.vgs - old.vds, vth);
    vds = -vdsLimit(-now.vds, -old.vds);
    vgs = vgd + vds;
  }
  return { vgs, vds, limited: Math.abs(vgs - now.vgs) > 1e-12 || Math.abs(vds - now.vds) > 1e-12 };
}

/** "the base", "the base and the emitter", "the base, the collector and the emitter". */
const listed = (items: string[]): string => (
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
);

// ── Op-amp (P28 A-10) ───────────────────────────────────────────────────────

// The output is a voltage source set by the two inputs and stopped short of
// the two supply pins:
//   Vout = clamp(A0·(Vin+ − Vin−), V− + headLow, V+ − headHigh)
// The inputs take no current. The current the output gives comes in at V+ and
// the current it takes goes out at V−, so a supply shows what the op-amp's
// load draws through it. The current the op-amp itself runs on, its input
// bias and offset, and any limit on its output current are not modelled.

// How far past a limit a solved output may be before it is taken to have
// reached it: at the limit itself both readings are the same solution, and
// rounding must not swap them for ever.
const OPAMP_EDGE = 1e-9;
// An output current below this has no direction worth following.
const OPAMP_IDLE = 1e-12;

/** Where an op-amp's output is: set by its inputs, stopped at its upper or
    its lower limit, or with no place to be, the two limits having crossed
    because the supply across V+ and V− is less than the two headrooms. */
export type OpampState = 'linear' | 'high' | 'low' | 'starved';

/** An op-amp's output voltage from the voltages on its four other pins. A
    starved one has none. */
export function opampOut(p: OpampParams, inP: number, inN: number, vPlus: number, vMinus: number): { state: OpampState; volts?: number } {
  const hi = vPlus - p.headHigh, lo = vMinus + p.headLow;
  if (hi < lo - OPAMP_EDGE) return { state: 'starved' };
  const want = p.a0 * (inP - inN);
  if (want > hi) return { state: 'high', volts: hi };
  if (want < lo) return { state: 'low', volts: lo };
  return { state: 'linear', volts: want };
}

/** An op-amp in the matrix: the node of each pin (0 is ground) and the column
    of its output current. */
interface OpampStamp { p: number; n: number; o: number; h: number; l: number; col: number; k: OpampParams; }
/** What the iteration holds an op-amp at: its state, and whether its output
    takes current in (which returns at V−) or gives it (which comes from V+).
    `released` is the limit it has just come off, and `bounced` says that it
    went straight back to it. */
interface OpampEst { state: OpampState; sinking: boolean; released?: 'high' | 'low'; bounced?: boolean; }

/** One op-amp's rows: its output current in the sums of the output net and
    of the supply net it returns through, and the equation of its state. */
function stampOpamp(rows: Row[], u: OpampStamp, est: OpampEst): void {
  const row = rows[u.col];
  if (u.o) { rows[u.o - 1].a[u.col] += 1; row.a[u.o - 1] += 1; }
  const back = est.sinking ? u.l : u.h;
  if (back) rows[back - 1].a[u.col] -= 1;
  if (est.state === 'linear') {
    if (u.p) row.a[u.p - 1] -= u.k.a0;
    if (u.n) row.a[u.n - 1] += u.k.a0;
  } else if (est.state === 'high') {
    if (u.h) row.a[u.h - 1] -= 1;
    row.b = -u.k.headHigh;
  } else if (est.state === 'low') {
    if (u.l) row.a[u.l - 1] -= 1;
    row.b = u.k.headLow;
  } else {
    // Starved: held midway between its supply pins while the rest settles;
    // the solve then leaves the op-amp out and says why.
    if (u.h) row.a[u.h - 1] -= 0.5;
    if (u.l) row.a[u.l - 1] -= 0.5;
  }
}

/** The nets of an op-amp's five pins. */
export interface OpampNets { inP: string; inN: string; out: string; vp: string; vn: string; }

/** An op-amp's nets by the pin names the symbol draws (IN+, IN-, OUT, V+,
    V-), or why it cannot be solved: its output is set by its supply pins,
    so one with no supply has none that can be stated, and neither has one
    with an input on nothing. What is said names the pins as the schematic
    prints them, V− and IN− with a minus sign. */
export function opampNets(pins: Array<{ net: string; pin: string }> | undefined): { nets: OpampNets } | { refused: string } {
  const netOf = (pin: string) => (pins || []).find((x) => x.pin === pin)?.net;
  const vp = netOf('V+'), vn = netOf('V-'), inP = netOf('IN+'), inN = netOf('IN-'), out = netOf('OUT');
  if (!vp || !vn) {
    return { refused: `the op-amp has no supply on ${listed([...(vp ? [] : ['V+']), ...(vn ? [] : ['V−'])])}, so its output is unknown` };
  }
  if (!inP || !inN) {
    const open = [...(inP ? [] : ['IN+']), ...(inN ? [] : ['IN−'])];
    return { refused: `the op-amp's ${listed(open)} ${open.length === 1 ? 'is' : 'are'} not connected, so its output is unknown` };
  }
  if (!out) return { refused: 'the op-amp\'s output is not connected, so it is left out' };
  return { nets: { inP, inN, out, vp, vn } };
}

/** Dense Gaussian elimination with partial pivoting — circuits here are tens
    of unknowns, so a dependency-free solver is all that's needed. Returns the
    unique solution, or null when the system is under-determined (a floating
    node) or inconsistent (two supplies fighting over one net, e.g. 5V and
    3.3V clamped together). */
export function elim(rows: Row[]): Float64Array | null {
  const n = rows.length;
  const x = new Float64Array(n);
  const pivCols: number[] = [];
  for (let col = 0, rank = 0; col < n && rank < n; col++) {
    let piv = rank;
    for (let r = rank + 1; r < n; r++) if (Math.abs(rows[r].a[col]) > Math.abs(rows[piv].a[col])) piv = r;
    if (Math.abs(rows[piv].a[col]) < PIVOT_FLOOR) continue;                 // free column
    if (piv !== rank) { const t = rows[piv]; rows[piv] = rows[rank]; rows[rank] = t; }
    const pv = rows[rank].a[col];
    for (let r = rank + 1; r < n; r++) {
      const f = rows[r].a[col] / pv;
      if (f === 0) continue;
      for (let c = col; c < n; c++) rows[r].a[c] -= f * rows[rank].a[c];
      rows[r].b -= f * rows[rank].b;
    }
    pivCols.push(col);
    rank++;
  }
  // rows below the rank are all-zero; a non-zero rhs there → unsatisfiable
  for (let r = pivCols.length; r < n; r++) {
    let any = false;
    for (let c = 0; c < n; c++) if (Math.abs(rows[r].a[c]) >= PIVOT_FLOOR) { any = true; break; }
    if (!any && Math.abs(rows[r].b) >= 1e-9) return null;
  }
  if (pivCols.length !== n) return null;                                    // under-determined
  for (let i = n - 1; i >= 0; i--) {
    const pc = pivCols[i];
    let s = rows[i].b;
    for (let c = pc + 1; c < n; c++) s -= rows[i].a[c] * x[c];
    x[pc] = s / rows[i].a[pc];
  }
  return x;
}

/** `starved` is the solver's own: the op-amps a solve before this one found
    with too little supply, by id, each with what is said of it. */
export function solveDc(design: Design | undefined, refs: Map<string, string>, opts?: SolveOpts, starved?: ReadonlyMap<string, string>): SolveResult {
  const placed = Array.isArray(design?.components) ? design!.components!.filter(Boolean) : [];
  const comps = placed.map(asMeasured);
  const nets = Array.isArray(design?.nets) ? design!.nets!.filter(Boolean) : [];
  if (!comps.length) return { ok: false, kind: 'empty', reason: 'The board has no components — nothing to solve.' };
  const refOf = (id: string): string => refs.get(id) || comps.find((c) => c.id === id)?.name || id;
  const netName = new Map(nets.map((n) => [n.id, n.name || n.id]));

  // members: componentId → nets this part connects to (with pin labels —
  // junction orientation must come from anode/cathode, never a silent guess)
  const memberOf = new Map<string, Set<string>>();
  const pinsOf = new Map<string, Array<{ net: string; pin: string }>>();
  for (const n of nets) for (const cn of Array.isArray(n.connections) ? n.connections : []) {
    if (!cn || !cn.componentId) continue;
    if (!memberOf.has(cn.componentId)) memberOf.set(cn.componentId, new Set());
    memberOf.get(cn.componentId)!.add(n.id);
    if (!pinsOf.has(cn.componentId)) pinsOf.set(cn.componentId, []);
    pinsOf.get(cn.componentId)!.push({ net: n.id, pin: String(cn.pinId || '') });
  }

  // 1 ▸ classify. A part with no DC model stamps nothing and carries no
  // current — it is open at DC, like an unmodelled IC on a real probe board.
  // Naming it in the warnings keeps the refusal honest (Checks + the toast
  // still say exactly which parts the solver skipped) without vetoing the
  // parts that DO have numbers: a Buzzer on the rail must not black out an
  // LED on the other side of the board, nor the MCU's live pin LEDs.
  const roles = comps.map((c) => ({ c, role: roleOf(c) }));
  const unsupported: string[] = [];
  for (const { c, role } of roles) if (unmodelledAtDc(role)) {
    const ref = refOf(c.id);
    unsupported.push(`${ref}${c.name && c.name !== ref ? ` · ${c.name}` : ''} (${c.type || 'generic'})`);
  }

  // 2 ▸ ground reference: every net a ground part touches is the 0 V reference
  const grounded = new Set<string>();
  for (const { c, role } of roles) if (role === 'ground') for (const nid of memberOf.get(c.id) || []) grounded.add(nid);

  // 2b ▸ P12b §6: driven MCU pins are voltage sources on their nets — an Uno
  // pin IS a strong 5 V (or 0 V) driver. Higher voltage drives the source.
  // §4.5b: a pin may appear twice — once as a boolean latch (HIGH/LOW) and once
  // as a PWM DC level. Two sources on one net would short, so keep one per pin:
  // the PWM entry (from pinVolts) is the honest drive when analogWrite() owns
  // the pin, so it shadows the latch.
  const controls = opts?.controls;
  const pinSrcs = [...(opts?.pinSources || [])]
    .sort((a, b) => a.pin.localeCompare(b.pin, undefined, { numeric: true }))
    .reduce<PinSource[]>((acc, ps) => {
      const k = `${ps.comp}|${ps.pin}`;
      const at = acc.findIndex((q) => `${q.comp}|${q.pin}` === k);
      if (at < 0) { acc.push(ps); return acc; }
      // a PWM DC level (not exactly 0 or 5) shadows the boolean latch
      if (ps.volts > 0 && ps.volts < 5) acc[at] = ps;
      return acc;
    }, []);
  const pinSrcEdges: Array<{ a: string; b: string | null; wave: { kind: 'dc'; volts: number }; ref: string }> = [];
  for (const ps of pinSrcs) {
    const hits = (pinsOf.get(ps.comp) || []).filter((x) => x.pin === ps.pin);
    for (const h of hits) {
      // A LOW output is a hard 0 V clamp — the chip's internal ground: the
      // net joins the grounded set so reachability stays honest through it.
      if (!(ps.volts > 0)) grounded.add(h.net);
      pinSrcEdges.push({ a: h.net, b: null, wave: { kind: 'dc', volts: Math.max(0, ps.volts) }, ref: `${refOf(ps.comp)}.${ps.pin}` });
    }
  }

  // 3 ▸ build elements (with honest warnings — never silent reinterpretation)
  const warnings: string[] = measuredNotes(placed, refOf);
  if (unsupported.length) {
    warnings.push(`These parts have no DC behaviour yet, so the solver treats them as open and invents no numbers for them: ${unsupported.join(', ')}.`);
  }
  // `of` is the part a conductance stands for, which its current is reported
  // under. The two halves of a potentiometer's track name none.
  interface ResElem { a: string; b: string; g: number; of?: { id: string; kind: 'resistor' | 'inductor' | 'switch' }; }
  interface VsrcElem { a: string; b: string | null; wave: { kind: 'dc'; volts: number } | { kind: 'sine'; vpk: number; freq: number }; ref: string; }
  interface IsrcElem { node: string; amps: number; ref: string; }
  const res: ResElem[] = [];
  const vsrc: VsrcElem[] = [];
  const isrc: IsrcElem[] = [];
  interface DioElem { a: string; b: string; p: DioParams; ref: string; kind: 'led' | 'diode'; }
  const dio: DioElem[] = [];
  const openSw: string[] = [];      // open switches — named in a floating-node failure
  interface BjtElem { b: string; c: string; e: string; s: 1 | -1; p: BjtParams; ref: string; }
  const bjt: BjtElem[] = [];
  interface MosElem { g: string | undefined; d: string; s: string; pol: 1 | -1; p: MosParams; ref: string; notes: string[]; }
  const mosWired: MosElem[] = [];   // every MOSFET with a drain and a source; the gates are judged below
  interface OpampElem extends OpampNets { p: OpampParams; ref: string; id: string; notes: string[]; }
  const ampWired: OpampElem[] = [];   // every op-amp with its five pins on nets; what holds them is judged below
  // What is said of each transistor, MOSFET and op-amp left out: a warning,
  // and part of the reason when a node that hung on it floats.
  const leftOut: string[] = [];
  const leaveOut = (why: string) => { warnings.push(why); leftOut.push(why); };

  for (const { c, role } of roles) {
    const ref = refOf(c.id);
    const ids = [...(memberOf.get(c.id) || [])];
    if (role === 'ground') continue;
    if (role === 'mcu') continue;   // the MCU drives via pinSources (P12b §6)
    if (role === 'opamp') {
      // By the pin names the symbol draws: IN+, IN-, OUT, V+ and V-.
      const wired = opampNets(pinsOf.get(c.id));
      const before = starved?.get(c.id);
      if (before) leaveOut(`${ref}: ${before}`);
      else if ('refused' in wired) leaveOut(`${ref}: ${wired.refused}`);
      else {
        const { p, note } = opampParams(c.value, c.name);
        ampWired.push({ ...wired.nets, p, ref, id: c.id, notes: note ? [`${ref}: ${note}`] : [] });
      }
      continue;
    }
    if (unmodelledAtDc(role)) continue;   // open at DC — named in warnings above
    if (role === 'bjt') {
      // By the pin names the symbol draws, B, C and E: a transistor is never
      // oriented by the order it was wired in.
      const cs = pinsOf.get(c.id) || [];
      const netOf = (pin: 'B' | 'C' | 'E') => cs.find((x) => x.pin === pin)?.net;
      const b = netOf('B'), col = netOf('C'), e = netOf('E');
      if (!b || !col || !e) {
        const missing = (['B', 'C', 'E'] as const).filter((pin) => !netOf(pin)).map((pin) => `the ${BJT_PIN_WORDS[pin]}`);
        leaveOut(`${ref}: ${listed(missing)} ${missing.length === 1 ? 'is' : 'are'} not connected, so the transistor is left out`);
        continue;
      }
      // NPN or PNP is what the schematic draws, which reads the type as well
      // as the part number; the parameters know only the value and the name.
      const s = symbolFor({ type: c.type, name: c.name, value: c.value }) === 'pnp' ? -1 : 1;
      const { p, note } = bjtParams(c.value, c.name);
      if (note) warnings.push(`${ref}: ${note}`);
      else if (p.polarity !== s) {
        warnings.push(`${ref}: drawn as ${s === 1 ? 'an NPN' : 'a PNP'} transistor, but its part number is ${s === 1 ? 'a PNP' : 'an NPN'} one; it is solved as drawn, with that part's gain`);
      }
      bjt.push({ b, c: col, e, s, p, ref });
      continue;
    }
    if (role === 'mosfet') {
      // By the pin names the symbol draws: G, D and S.
      const cs = pinsOf.get(c.id) || [];
      const netOf = (pin: 'G' | 'D' | 'S') => cs.find((x) => x.pin === pin)?.net;
      const d = netOf('D'), src = netOf('S');
      if (!d || !src) {
        const missing = [...(d ? [] : ['the drain']), ...(src ? [] : ['the source'])];
        leaveOut(`${ref}: ${listed(missing)} ${missing.length === 1 ? 'is' : 'are'} not connected, so the MOSFET is left out`);
        continue;
      }
      // N or P channel is what the schematic draws, as NPN or PNP is.
      const pol = symbolFor({ type: c.type, name: c.name, value: c.value }) === 'pmos' ? -1 : 1;
      const { p, note } = mosParams(c.value, c.name);
      const notes = note ? [`${ref}: ${note}`] : [];
      if (note !== GENERIC_MOS_NOTE && p.polarity !== pol) {
        notes.push(`${ref}: drawn as ${pol === 1 ? 'an N-channel' : 'a P-channel'} MOSFET, but its part number is ${pol === 1 ? 'a P-channel' : 'an N-channel'} one; it is solved as drawn, with that part's threshold and on-resistance`);
      }
      mosWired.push({ g: netOf('G'), d, s: src, pol, p, ref, notes });
      continue;
    }
    if (role === 'capacitor') { if (ids.length) warnings.push(`${ref} is open at DC — it shapes nothing in this result`); continue; }
    if (role === 'supply' || role === 'rail') {
      // One connected pin = node-to-ground rail; two = a FLOATING source
      // (bridge inputs, differential drives). Waveforms ride the value string.
      // §4.5b — a named rail (5V/3.3V/VCC) sources its own voltage from the
      // name when the value is empty (the catalog drops it as a generic part).
      const wave = parseWaveform(c.value) ?? parseWaveform(c.name);
      if (!wave && role === 'rail') {
        // the name itself is the voltage: "5V", "3.3V"
        const byName = parseWaveform(railVoltage(c.name));
        if (byName && ids.length >= 1) { vsrc.push({ a: ids[0], b: null, wave: byName, ref }); continue; }
      }
      if (!wave && ids.length >= 1 && ids.length <= 2) {
        return { ok: false, kind: 'unsupported', reason: `${ref} has no readable voltage (value "${c.value || c.name}") — set a value like "5V".`, parts: [ref] };
      }
      if (wave && wave.kind === 'sine') {
        return { ok: false, kind: 'unsupported', reason: `${ref} is a sine source — it has no DC operating point; run a transient instead.`, parts: [ref] };
      }
      if (ids.length === 1 && wave) {
        vsrc.push({ a: ids[0], b: null, wave, ref });
        continue;
      }
      if (ids.length === 2 && ids[0] !== ids[1] && wave) {
        vsrc.push({ a: ids[0], b: ids[1], wave, ref });
        continue;
      }
      warnings.push(`${ref} touches ${ids.length || 'no'} nets — a supply needs one connected pin (rail) or two (floating source)`);
      continue;
    }
    if (role === 'current') {
      if (ids.length !== 1) { warnings.push(`${ref} touches ${ids.length || 'no'} nets — a current source needs exactly one connected pin at DC`); continue; }
      const amps = parseValue(c.value);
      if (!Number.isFinite(amps) || amps === 0) return { ok: false, kind: 'unsupported', reason: `${ref} has no readable current (value "${c.value}") — set a value like "20mA".`, parts: [ref] };
      isrc.push({ node: ids[0], amps, ref });
      continue;
    }
    if (role === 'led' || role === 'diode') {
      const { p, note } = dioParams(role, c.value, c.name);
      if (note) warnings.push(`${ref}: ${note}`);
      const cs = pinsOf.get(c.id) || [];
      const pick = (re: RegExp) => cs.find((x) => re.test(x.pin))?.net;
      let A2 = pick(/anode|^a$|^pin1$/i);
      let K2 = pick(/cathode|^k$|^pin2$/i);
      if (!A2 || !K2 || A2 === K2) {
        const uniq = [...new Set(cs.map((x) => x.net))];
        if (uniq.length === 2) {
          A2 = uniq[0]; K2 = uniq[1];
          warnings.push(`${ref} pins don't label anode/cathode (${cs.map((x) => x.pin || '?').join(', ') || 'unlabelled'}) — orientation assumed from wiring order`);
        }
      }
      if (A2 && K2 && A2 !== K2) dio.push({ a: A2, b: K2, p, ref, kind: role });
      else warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs anode + cathode on two different nets) — ignored`);
      continue;
    }
    if (role === 'switch') {
      // Switches speak the part's NAME in their notes ("Start Button") — that
      // is the label the user sees on the canvas, while refs stay in tables.
      const label = c.name || ref;
      if (/closed|\bon\b|pressed/.test(String(c.value || '').toLowerCase())) {
        if (ids.length === 2 && ids[0] !== ids[1]) res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM, of: { id: c.id, kind: 'switch' } });
        else warnings.push(`${label} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`);
      } else {
        warnings.push(`${label} is open at rest — its branch carries nothing in this result`);
        openSw.push(label);
      }
      continue;
    }
    if (role === 'potentiometer') {
      // §5.4/§3.4 — the wiper splits the track into two resistors. A live
      // control (Run's slider) shadows the saved position; both leaves stay
      // real resistances, so the wiper's voltage divides by the ratio the
      // user set — this is the analog input the sketch reads.
      const label = c.name || ref;
      const pins = potPins(pinsOf.get(c.id), memberOf.get(c.id));
      const total = potTotalOhms(c);
      if (!pins) {
        warnings.push(`${label} needs 3 distinct nets (CCW, Wiper, CW) — ignored`);
        continue;
      }
      if (!total) {
        return { ok: false, kind: 'unsupported', reason: `${label} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
      }
      const pos = potPosition(c, controls);
      const rW = total * pos;              // wiper → CW
      const rCCW = total * (1 - pos);      // CCW → wiper
      res.push({ a: pins.cw, b: pins.wiper, g: 1 / Math.max(rW, 1e-3) });
      res.push({ a: pins.ccw, b: pins.wiper, g: 1 / Math.max(rCCW, 1e-3) });
      continue;
    }
    // resistors + inductors: exactly two distinct nets
    const ohm = role === 'inductor' ? LOW_OHM : parseValue(c.value);
    if (role === 'resistor' && !Number.isFinite(ohm)) {
      return { ok: false, kind: 'unsupported', reason: `${ref} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
    }
    if (ids.length !== 2) {
      warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`);
      continue;
    }
    const of = { id: c.id, kind: role === 'inductor' ? 'inductor' as const : 'resistor' as const };
    if (!Number.isFinite(ohm) || ohm <= 0) {
      warnings.push(`${ref} (${c.value || '0'}Ω) models as a ${LOW_OHM}Ω jumper`);
      res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM, of });
      continue;
    }
    if (role === 'inductor') warnings.push(`${ref} at DC is a short (${LOW_OHM}Ω)`);
    res.push({ a: ids[0], b: ids[1], g: 1 / ohm, of });
  }

  /** Grow a set of nets along the links: every net joined to one in it. */
  const spread = (nets: Set<string>, links: Array<[string, string]>): Set<string> => {
    let grew = true;
    while (grew) {
      grew = false;
      for (const [a, b] of links) {
        const ra = nets.has(a), rb = nets.has(b);
        if (ra && !rb) { nets.add(b); grew = true; }
        else if (rb && !ra) { nets.add(a); grew = true; }
      }
    }
    return nets;
  };
  // What carries current between two nets: a resistance, a junction (a
  // transistor's two are paths as a diode is).
  const paths: Array<[string, string]> = [
    ...res.map((e) => [e.a, e.b] as [string, string]),
    ...dio.map((d) => [d.a, d.b] as [string, string]),
    ...bjt.flatMap((q) => [[q.b, q.e], [q.b, q.c]] as Array<[string, string]>),
  ];

  // A gate takes no current, so nothing in the matrix would hold the net of a
  // gate that nothing else holds. A gate is held when its net is ground, is
  // set by a supply or a driven pin, or reaches one of those through parts
  // that conduct (a pull-down, a gate resistor, another MOSFET's channel). A
  // MOSFET whose gate is not held is left out, which can leave a second gate
  // unheld: the test is repeated until every gate left passes it.
  //
  // An op-amp's inputs take no current either, and its output is a source:
  // the net it is on is held, which is how the feedback net of a follower is.
  // An op-amp is left out when a supply pin or an input is on a net that
  // nothing holds, or when its output is on a net that something else sets.
  const drivers = [...vsrc, ...pinSrcEdges];
  const setBy = (net: string): string | undefined => (
    drivers.find((e) => !e.b && e.a === net)?.ref ?? (grounded.has(net) ? 'ground' : undefined)
  );
  const whyOut = new Map<OpampElem, string>();
  for (const u of ampWired) {
    const own = [...(u.out === u.vp ? ['V+'] : []), ...(u.out === u.vn ? ['V−'] : [])];
    const by = setBy(u.out);
    if (by) whyOut.set(u, `the op-amp's output is wired straight to ${by}, which sets that net, so it is left out`);
    else if (own.length) whyOut.set(u, `the op-amp's output is wired to its own ${listed(own)}, so it is left out`);
    else {
      const others = ampWired.filter((o) => o !== u && o.out === u.out).map((o) => o.ref);
      if (others.length) whyOut.set(u, `the op-amp's output is wired to the output of ${listed(others)}, so it is left out`);
    }
  }
  let mos = mosWired.filter((q) => q.g);
  let amps = ampWired.filter((u) => !whyOut.has(u));
  for (;;) {
    const held = spread(
      new Set([...grounded, ...drivers.filter((e) => !e.b).map((e) => e.a), ...amps.map((u) => u.out)]),
      [...paths, ...mos.map((q) => [q.d, q.s] as [string, string]), ...drivers.filter((e) => e.b).map((e) => [e.a, e.b!] as [string, string])],
    );
    const kept = mos.filter((q) => held.has(q.g!));
    const keptAmps = amps.filter((u) => {
      const unfed = [...(held.has(u.vp) ? [] : ['V+']), ...(held.has(u.vn) ? [] : ['V−'])];
      const open = [...(held.has(u.inP) ? [] : ['IN+']), ...(held.has(u.inN) ? [] : ['IN−'])];
      if (unfed.length) whyOut.set(u, `the op-amp has no supply on ${listed(unfed)}, so its output is unknown`);
      else if (open.length) whyOut.set(u, `the op-amp's ${listed(open)} ${open.length === 1 ? 'is' : 'are'} floating, so its output is unknown`);
      return !unfed.length && !open.length;
    });
    if (kept.length === mos.length && keptAmps.length === amps.length) break;
    mos = kept;
    amps = keptAmps;
  }
  for (const q of mosWired) {
    if (mos.includes(q)) warnings.push(...q.notes);
    else leaveOut(`${q.ref}: the gate is floating; a real one would switch at random`);
  }
  for (const u of ampWired) {
    if (amps.includes(u)) warnings.push(...u.notes);
    else leaveOut(`${u.ref}: ${whyOut.get(u)}`);
  }

  const inPlay = new Set<string>();
  for (const e of res) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of vsrc) { inPlay.add(e.a); if (e.b) inPlay.add(e.b); }
  for (const e of isrc) inPlay.add(e.node);
  for (const e of dio) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const q of bjt) { inPlay.add(q.b); inPlay.add(q.c); inPlay.add(q.e); }
  for (const q of mos) { inPlay.add(q.g!); inPlay.add(q.d); inPlay.add(q.s); }
  const ampNets = amps.flatMap((u) => [u.inP, u.inN, u.out, u.vp, u.vn]);
  for (const net of ampNets) inPlay.add(net);
  if (!inPlay.size) {
    return { ok: false, kind: 'empty', reason: 'Nothing drives the board — there is no supply or current path to solve.' };
  }
  // A driven pin's net is a node even when no modelled part sits on it (a
  // pin on a buzzer): without one its source would be read as clamped onto
  // 0 V and refuse the whole board.
  for (const e of pinSrcEdges) inPlay.add(e.a);
  vsrc.push(...pinSrcEdges);
  if (!grounded.size && !pinSrcEdges.length) {
    return { ok: false, kind: 'no-ground', reason: 'No ground on the board — the solver needs a 0 V reference (place GND and wire it into the circuit).' };
  }

  // Structural check MNA alone can't express honestly: a source with NO
  // conductance path to any grounded net drives nothing. When the gap is an
  // open switch we say so by name instead of reading a misleading railed node.
  // A MOSFET's channel is a path. Its gate is no path, and the net of a gate
  // that is held (above) counts as reached: it needs no return of its own,
  // and sits at the voltage of whatever holds it. So do the nets of an
  // op-amp's pins, each held (above) or set by the op-amp itself.
  const reachableGround = spread(
    new Set<string>([...grounded, ...mos.map((q) => q.g!), ...ampNets]),
    [...paths, ...mos.map((q) => [q.d, q.s] as [string, string])],
  );
  const drivenOk = (n: string) => grounded.has(n) || reachableGround.has(n);
  const openNote = (sw: string[]) => (sw.length
    ? ` ${sw.join(' and ')} ${sw.length === 1 ? 'is' : 'are'} open at rest, so nodes beyond ${sw.length === 1 ? 'it' : 'them'} float.`
    : '')
    + leftOut.map((why) => ` ${why}.`).join('');
  const srcDriven = (s: { a: string; b: string | null }) => drivenOk(s.a) || (s.b ? drivenOk(s.b) : false);
  if (vsrc.length + isrc.length > 0 && !vsrc.some(srcDriven) && !isrc.some((s) => drivenOk(s.node))) {
    return {
      ok: false, kind: 'singular',
      reason: `The circuit does not solve: every supply is cut off from ground.${openNote(openSw)} Check the wiring, then re-run.`,
    };
  }
  // 4 ▸ deterministic node indexing (ground nets fold into node 0)
  const ordered = [...inPlay].sort((a, b) => (netName.get(a) || a).localeCompare(netName.get(b) || b, undefined, { numeric: true }));
  // Stranded islands: nodes with no conductance path to any grounded net and
  // no source pinning them. gmin would quietly read them ~0 V — the honest
  // answer is that they float (plan §4.2 failure handling).
  const stranded = ordered.filter((id) => !grounded.has(id) && !reachableGround.has(id)
    && !vsrc.some((s) => s.a === id || s.b === id));
  if (stranded.length) {
    return {
      ok: false, kind: 'singular',
      reason: `The circuit does not solve: ${stranded.map((id) => netName.get(id) || id).join(', ')} ${stranded.length === 1 ? 'has' : 'have'} no path to ground.${openNote(openSw)} Check the wiring, then re-run.`,
    };
  }
  const idx = new Map<string, number>([['__gnd__', 0]]);
  let cursor = 1;
  for (const id of ordered) if (!grounded.has(id)) idx.set(id, cursor++);

  const nNodes = cursor - 1;
  const nSrc = vsrc.length;
  const size = nNodes + nSrc + amps.length;

  const vi = (id: string) => (grounded.has(id) ? 0 : idx.get(id)!);
  const bjtAt: BjtStamp[] = bjt.map((q) => ({ b: vi(q.b), c: vi(q.c), e: vi(q.e), s: q.s, p: q.p }));
  /** A transistor's two junction voltages, in its own polarity, at a solution. */
  const bjtVolts = (q: BjtStamp, x: Float64Array): { vbe: number; vbc: number } => {
    const vb = q.b ? x[q.b - 1] : 0;
    return { vbe: q.s * (vb - (q.e ? x[q.e - 1] : 0)), vbc: q.s * (vb - (q.c ? x[q.c - 1] : 0)) };
  };
  const mosAt: MosStamp[] = mos.map((q) => ({ g: vi(q.g!), d: vi(q.d), s: vi(q.s), pol: q.pol, p: q.p }));
  /** A MOSFET's gate and drain voltages from its source, in its own polarity, at a solution. */
  const mosVolts = (q: MosStamp, x: Float64Array): { vgs: number; vds: number } => {
    const vs = q.s ? x[q.s - 1] : 0;
    return { vgs: q.pol * ((q.g ? x[q.g - 1] : 0) - vs), vds: q.pol * ((q.d ? x[q.d - 1] : 0) - vs) };
  };
  const ampAt: OpampStamp[] = amps.map((u, i) => ({
    p: vi(u.inP), n: vi(u.inN), o: vi(u.out), h: vi(u.vp), l: vi(u.vn), col: nNodes + nSrc + i, k: u.p,
  }));
  /** What an op-amp is at in a solution, from what it was held at.
      One held linear is read from its solved output, which is A0 times a
      difference of two near-equal inputs and loses its last digits when
      worked out again from them: past a limit, it is moved to that limit.
      One held at a limit stays while its inputs call for more than the limit
      and is released to linear when they call for less, even for the other
      limit: where the feedback runs through a junction the output belongs
      between the two, and only a linear step finds it. With positive feedback
      that step lands past the limit it came from again; then, nothing else
      having moved, the op-amp goes to the other limit. */
  const ampNow = (u: OpampStamp, x: Float64Array, was: OpampEst, moved: boolean): OpampEst => {
    const v = (node: number) => (node ? x[node - 1] : 0);
    const j = x[u.col];
    const sinking = Math.abs(j) < OPAMP_IDLE ? was.sinking : j > 0;
    const called = opampOut(u.k, v(u.p), v(u.n), v(u.h), v(u.l)).state;
    if (called === 'starved') return { state: 'starved', sinking };
    if (was.state === 'linear') {
      const hi = v(u.h) - u.k.headHigh, lo = v(u.l) + u.k.headLow;
      const to = v(u.o) > hi + OPAMP_EDGE ? 'high' : v(u.o) < lo - OPAMP_EDGE ? 'low' : 'linear';
      return to === 'linear' ? { state: to, sinking } : { state: to, sinking, bounced: was.released === to && !moved };
    }
    if (was.state === 'starved') return { state: 'linear', sinking };
    if (called === was.state) return { ...was, sinking };
    if (was.bounced) return { state: was.state === 'high' ? 'low' : 'high', sinking };
    return { state: 'linear', sinking, released: was.state };
  };
  // One full MNA assembly: linear stamps + each junction's linearised
  // companion (Gd, Ieq) at its current operating-point estimate.
  const assemble = (vd: number[], vq: Array<{ vbe: number; vbc: number }>, vm: Array<{ vgs: number; vds: number }>, va: OpampEst[]): Row[] => {
    const rows: Row[] = Array.from({ length: size }, () => ({ n: size, a: new Float64Array(size), b: 0 }));
    for (const e of res) {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) continue;               // both ends grounded (or same net)
      const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
      if (ra) { ra.a[A - 1] += e.g; if (B) ra.a[B - 1] -= e.g; }
      if (rb) { rb.a[B - 1] += e.g; if (A) rb.a[A - 1] -= e.g; }
    }
    dio.forEach((d, i) => {
      const A = vi(d.a), B = vi(d.b);
      if (A === B) return;
      const v = Math.max(-LED_VR, vd[i]);            // deep reverse is just "off"
      // Companion conductance, capped: a junction jammed against a hard rail
      // would otherwise reach ~1e24 S and underflow the elimination's pivot
      // floor. Real junctions at useful currents are ≪1 S; the REPORTED
      // current still comes from the device equation, so nothing is hidden.
      const gd = Math.min(d.p.is * Math.exp(Math.min(v / (d.p.n * VT), EXP_CAP)) / (d.p.n * VT) + GMIN, 1e9);
      const ieq = dioCurrent(d.p, v) - gd * v;       // companion current source
      const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
      if (ra) { ra.a[A - 1] += gd; if (B) ra.a[B - 1] -= gd; ra.b -= ieq; }
      if (rb) { rb.a[B - 1] += gd; if (A) rb.a[A - 1] -= gd; rb.b += ieq; }
    });
    bjtAt.forEach((q, i) => stampBjt(rows, q, vq[i].vbe, vq[i].vbc));
    mosAt.forEach((q, i) => stampMos(rows, q, vm[i].vgs, vm[i].vds));
    ampAt.forEach((u, i) => stampOpamp(rows, u, va[i]));
    // gmin to every non-grounded node (plan §4.2): references floating source
    // pairs; floating ISLANDS are still caught structurally above.
    for (let i = 1; i <= nNodes; i++) rows[i - 1].a[i - 1] += GMIN;
    vsrc.forEach((e, k) => {
      const row = rows[nNodes + k];
      const A = vi(e.a), B = e.b ? vi(e.b) : 0;
      const val = e.wave.kind === 'dc' ? e.wave.volts : 0;   // DC point; sine refused earlier
      if (!A && !B) {                        // a source clamped onto the 0 V net
        if (Math.abs(val) >= 1e-12) row.b = val;   // conflict → elim:null
        else row.a[nNodes + k] = 1;                        // 0 V onto ground → pin I=0
        return;
      }
      row.b = val;                           // branch equation: V_A − V_B = val
      if (A) { row.a[A - 1] += 1; rows[A - 1].a[nNodes + k] += 1; }
      if (B) { row.a[B - 1] -= 1; rows[B - 1].a[nNodes + k] -= 1; }
    });
    isrc.forEach((e) => {
      const node = vi(e.node);
      if (!node) return;                     // feeding only ground: nothing to solve
      rows[node - 1].b += e.amps;            // current source injects into the node
    });
    return rows;
  };

  // TRUE-equation KCL residual at the actual node voltages: the linearized
  // companions satisfied the matrix; the REAL junction exponential may not —
  // this is what separates a converged solve from a falsely stable one.
  const kclOk = (x: Float64Array, va: OpampEst[]): boolean => {
    const sum = new Float64Array(nNodes);
    let maxI = 0;
    const add = (n: number, i: number) => { if (n) sum[n - 1] += i; maxI = Math.max(maxI, Math.abs(i)); };
    for (const e of res) {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) continue;
      const i = e.g * ((A ? x[A - 1] : 0) - (B ? x[B - 1] : 0));
      add(A, i); add(B, -i);
    }
    for (const e of dio) {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) continue;
      const v = (A ? x[A - 1] : 0) - (B ? x[B - 1] : 0);
      const i = dioCurrentClamped(e.p, v);
      add(A, i); add(B, -i);
    }
    for (const q of bjtAt) {
      const { vbe, vbc } = bjtVolts(q, x);
      const at = bjtPoint(q.p, vbe, vbc);
      add(q.c, q.s * at.ic); add(q.b, q.s * at.ib); add(q.e, q.s * at.ie);
    }
    for (const q of mosAt) {
      const { vgs, vds } = mosVolts(q, x);
      const i = q.pol * mosPoint(q.p, vgs, vds).id;
      add(q.d, i); add(q.s, -i);
    }
    for (const e of isrc) add(vi(e.node), -e.amps);
    ampAt.forEach((u, i) => {                // output current as solved, back through a supply pin
      add(u.o, x[u.col]);
      add(va[i].sinking ? u.l : u.h, -x[u.col]);
    });
    vsrc.forEach((e, k) => {                 // branch current as solved
      add(vi(e.a), x[nNodes + k]);
      if (e.b) add(vi(e.b), -x[nNodes + k]);
    });
    for (let i = 1; i <= nNodes; i++) {      // gmin leakage is part of the model
      add(i, GMIN * x[i - 1]);
    }
    return [...sum].every((s) => Math.abs(s) < 1e-9 + 1e-3 * maxI);
  };

  // Newton–Raphson on the junctions (plan §4.2: ≤50 iterations, 1e-6 V).
  // Convergence is declared only when ALL of these hold:
  //   · the limiter did NOT fire this iteration (noncon === false),
  //   · node voltages stopped moving (< 1e-6 vs the previous iterate),
  //   · the KCL residual evaluated with the TRUE junction equation at the
  //     actual node voltages is below 1e-9 + 1e-3·max|I| — a saturated
  //     limiter otherwise hides a non-solution behind "stable" voltages.
  const vdEst = dio.map(() => 0);
  // A transistor's two junctions are limited as a diode's one is, each from
  // its own previous estimate.
  const vqEst = bjtAt.map(() => ({ vbe: 0, vbc: 0 }));
  const vmEst = mosAt.map(() => ({ vgs: 0, vds: 0 }));
  // An op-amp starts as one that follows its inputs (ampNow says how it is
  // moved from there). The step is not settled while one has moved.
  const vaEst: OpampEst[] = ampAt.map(() => ({ state: 'linear', sinking: false }));
  let x: Float64Array | null = null;
  let settled = false;
  for (let it = 0; it < 50 && !settled; it++) {
    let noncon = false;
    const prev = x;
    const xi = elim(assemble(vdEst, vqEst, vmEst, vaEst));
    if (!xi) {
      return {
        ok: false, kind: 'singular',
        reason: `The circuit does not solve: a node floats without a path to ground, or two supplies fight over one net.${openNote(openSw)} Check the wiring, then re-run.`,
      };
    }
    x = xi;
    dio.forEach((d, i) => {
      const A = vi(d.a), B = vi(d.b);
      if (A === B) return;
      const vcrit = d.p.n * VT * Math.log((d.p.n * VT) / (Math.SQRT2 * d.p.is));
      const vdNew = (A ? xi[A - 1] : 0) - (B ? xi[B - 1] : 0);   // true junction voltage
      const { v, limited } = pnjLimit(vdNew, vdEst[i], d.p.n * VT, vcrit);
      if (limited) noncon = true;
      vdEst[i] = v;
    });
    bjtAt.forEach((q, i) => {
      const vcrit = VT * Math.log(VT / (Math.SQRT2 * q.p.is));
      const now = bjtVolts(q, xi);
      const be = pnjLimit(now.vbe, vqEst[i].vbe, VT, vcrit);
      const bc = pnjLimit(now.vbc, vqEst[i].vbc, VT, vcrit);
      if (be.limited || bc.limited) noncon = true;
      vqEst[i] = { vbe: be.v, vbc: bc.v };
    });
    mosAt.forEach((q, i) => {
      const next = mosLimit(mosVolts(q, xi), vmEst[i], q.p.vth);
      if (next.limited) noncon = true;
      vmEst[i] = { vgs: next.vgs, vds: next.vds };
    });
    const moved = noncon;
    ampAt.forEach((u, i) => {
      const next = ampNow(u, xi, vaEst[i], moved);
      if (next.state !== vaEst[i].state || next.sinking !== vaEst[i].sinking) noncon = true;
      vaEst[i] = next;
    });
    const vStable = prev ? x.every((v, i) => Math.abs(v - prev[i]) < 1e-6) : false;
    if (!noncon && vStable && kclOk(x, vaEst)) settled = true;
  }
  if (!x || !settled) {
    return {
      ok: false, kind: 'no-converge',
      reason: `The nonlinear solve did not settle in 50 steps${dio.length + bjt.length + mos.length + amps.length ? ` (${[...dio, ...bjt, ...mos, ...amps].map((d) => d.ref).join(', ')})` : ''} — check for impossible loops (a junction driven past both rails${bjt.length ? ', a transistor\'s base fed from a supply or a pin with no resistor' : ''}), then re-run.`,
    };
  }

  // An op-amp with less across its supply pins than its output stops short
  // of them has no output that can be stated. It is left out, with what was
  // found, and the board is solved again without it.
  const short = new Map(starved);
  ampAt.forEach((u, i) => {
    if (vaEst[i].state !== 'starved') return;
    const across = (u.h ? x![u.h - 1] : 0) - (u.l ? x![u.l - 1] : 0);
    short.set(amps[i].id, across < 0
      ? `the op-amp's V+ is ${fmtV(-across)} below its V−, so its output is unknown: check that its supply pins are not swapped`
      : `the op-amp has ${fmtV(across)} across V+ and V− and its output stops ${fmtV(u.k.headHigh + u.k.headLow)} short of them, so its output is unknown`);
  });
  if (short.size > (starved?.size || 0)) return solveDc(design, refs, opts, short);

  // A linear op-amp whose feedback is positive is at the point of balance
  // between its two limits, where a real one does not stay. It is found by
  // moving the output 1 V in the settled circuit: with negative feedback the
  // inputs then call for less, with positive feedback for more than was added.
  ampAt.forEach((u, i) => {
    if (vaEst[i].state !== 'linear' || !u.o) return;
    const rows = assemble(vdEst, vqEst, vmEst, vaEst);
    rows[u.col].a.fill(0);
    rows[u.col].a[u.o - 1] = 1;
    rows[u.col].b = x![u.o - 1] + 1;
    const nudged = elim(rows);
    if (!nudged) return;
    const across = (at: Float64Array) => (u.p ? at[u.p - 1] : 0) - (u.n ? at[u.n - 1] : 0);
    if (u.k.a0 * (across(nudged) - across(x!)) > 1) {
      warnings.push(`${amps[i].ref}: the op-amp's feedback is positive, so it does not rest at the ${fmtV(x![u.o - 1])} shown, which is the point of balance: a real one sits at its upper or its lower limit, whichever it reached last`);
    }
  });

  const nodes: NodeVolt[] = [
    ...[...grounded].filter((id) => inPlay.has(id)).map((id) => ({ net: netName.get(id) || id, volts: 0 })),
    ...ordered.filter((id) => !grounded.has(id)).map((id) => ({ net: netName.get(id) || id, volts: x[vi(id) - 1] })),
  ].sort((a, b) => a.net.localeCompare(b.net, undefined, { numeric: true }));
  // sources: delivered current = −(MNA branch unknown) for drivers,
  // and −I(current source) reads as its printed value
  const sources: SourceCurrent[] = [
    ...vsrc.map((e, k) => ({ ref: e.ref, amps: (vi(e.a) || (e.b ? vi(e.b) : 0)) ? -(x[nNodes + k]) : 0 })),
    ...isrc.map((e) => ({ ref: e.ref, amps: e.amps })),
  ].sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));

  // Per-part currents (P10c §3.1/§3.18): every two-terminal element reads
  // I = ΔV·G from the settled nodes — what the visual states (heat/overload)
  // and the probe's mA readouts drive. Each element names the part it stands
  // for: two parts across the same pair of nets (resistors in parallel, a
  // resistor beside a capacitor) each keep their own current.
  const partCurrents: PartCurrent[] = res.map((e) => {
    const A = vi(e.a), B = vi(e.b);
    const v = (A ? x![A - 1] : 0) - (B ? x![B - 1] : 0);
    return {
      ref: e.of ? refOf(e.of.id) : '?',
      kind: e.of ? e.of.kind : 'resistor',
      amps: Math.abs(v * e.g),
      ohms: e.g > 0 ? 1 / e.g : undefined,
    };
  });

  // Device currents from the settled operating point + honest fault notes
  // (§5.3.1 language): overcurrent past the absolute max, reverse bias.
  const devices: DeviceCurrent[] = [
    ...dio.map((d): DeviceCurrent => {
      const A = vi(d.a), B = vi(d.b);
      const v = (A ? x[A - 1] : 0) - (B ? x[B - 1] : 0);
      return { ref: d.ref, kind: d.kind, amps: dioCurrent(d.p, v), volts: v };
    }),
    ...bjtAt.map((q, i): DeviceCurrent => {
      const { vbe, vbc } = bjtVolts(q, x);
      const ic = bjtPoint(q.p, vbe, vbc).ic;
      const ref = bjt[i].ref;
      if (Math.abs(ic) > q.p.icMax) {
        warnings.push(`${ref} carries ${fmtA(Math.abs(ic))} in its collector, above its ${fmtA(q.p.icMax)} limit`);
      }
      // Only the base-collector junction conducts: the transistor works
      // backwards, as one with its collector and emitter swapped does.
      if (vbc > BJT_JUNCTION_ON && vbe <= BJT_JUNCTION_ON && ic < -BJT_BACKWARDS) {
        warnings.push(`${ref} conducts backwards: check that its collector and its emitter are not swapped`);
      }
      return { ref, kind: 'bjt', amps: ic, volts: vbe - vbc, region: bjtRegion(vbe, vbc) };
    }),
    ...mosAt.map((q, i): DeviceCurrent => {
      const { vgs, vds } = mosVolts(q, x);
      const at = mosPoint(q.p, vgs, vds);
      const ref = mos[i].ref;
      if (Math.abs(at.id) > q.p.idMax) {
        warnings.push(`${ref} carries ${fmtA(Math.abs(at.id))} in its drain, above its ${fmtA(q.p.idMax)} limit`);
      }
      if (vds < -MOS_BODY_DIODE) {
        warnings.push(`${ref} has its drain ${fmtV(-vds)} ${q.pol === 1 ? 'below' : 'above'} its source: a real MOSFET conducts through its body diode there, which is not modelled`);
      }
      return { ref, kind: 'mosfet', amps: at.id, volts: vds, region: at.region };
    }),
  ].sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  for (const d of devices) {
    if (d.kind === 'led' && d.amps > LED_ABS_MAX) {
      warnings.push(`${d.ref} conducts ${fmtA(d.amps)} — past its 30 mA absolute max. Add a series resistor sized for ≤20 mA.`);
    }
    // Reverse bias is normal for a rectifier; an LED past ≈5 V (§3.2) fails.
    if (d.kind === 'led' && d.volts <= -(LED_VR - 0.05)) {
      warnings.push(`${d.ref} is reverse-biased at ${fmtV(-d.volts)} — LEDs fail past ≈5 V reverse. Flip it or add protection.`);
    }
  }

  return { ok: true, nodes, sources, devices, partCurrents, warnings };
}

// ── Transient (P10b, plan §4.2/§4.4 foundation) ─────────────────────────────
// Time-stepping MNA with backward-Euler companion models (dt default 20 µs):
//   capacitor  G = C/Δt, J = G·V_prev   (uncharged at t = 0 — documented default)
//   inductor   G = Δt/L, J = I_prev
// Sources gain waveforms: 'dc' (plain "5V") and 'sine Vpk freq' ("sine 2.5 60");
// resistors/diodes/switches keep their DC models, junctions re-linearised each
// step. Samples are recorded on a bounded stride for the UI; the numeric truth
// is every step. Pure + deterministic — no clocks, no randomness.
export interface TransientOpts { stop: number; dt: number; controls?: ControlValue[] }          // seconds
export interface TransientSample { t: number; v: Record<string, number>; }

export type TransientResult =
  | { ok: true; samples: TransientSample[]; netNames: string[]; warnings: string[]; dt: number; stop: number }
  | { ok: false; kind: 'empty' | 'unsupported' | 'no-ground' | 'singular' | 'no-converge' | 'bad-opts'; reason: string; parts?: string[] };
/** Source waveform from a value string: '5V' → dc 5, 'sine 2.5 60' /
    'sine(2.5, 60)' / 'SINE 5 50Hz' → sine. Anything else → null (named). */
export function parseWaveform(value: string | undefined | null):
  { kind: 'dc'; volts: number } | { kind: 'sine'; vpk: number; freq: number } | null {
  const s = String(value || '').trim();
  const m = s.match(/^sine?\s*\(?\s*([+-]?\d+(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d+(?:\.\d+)?)\s*(?:hz)?\s*\)?$/i);
  if (m) return { kind: 'sine', vpk: parseFloat(m[1]), freq: parseFloat(m[2]) };
  const v = parseVolts(s);
  return v !== null ? { kind: 'dc', volts: v } : null;
}

/** §4.5b — a named power rail's voltage from its own name: '5V'/'5'/'VCC' →
    '5V' (parseWaveform then reads it). VCC/VDD/AREF default to the Uno's rails
    (5 V / 5 V / 5 V) so a labelled rail behaves without a typed value. */
export function railVoltage(name: string | undefined | null): string {
  const s = String(name || '').trim();
  if (/^vcc$|^vdd$|^aref$|^vin$/i.test(s)) return '5V';
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*v?$/i);
  if (m) return `${m[1]}V`;
  return s;
}

export function solveTransient(design: Design | undefined, refs: Map<string, string>, opts: TransientOpts): TransientResult {
  const { stop, dt } = opts;
  if (!Number.isFinite(stop) || !Number.isFinite(dt) || stop <= 0 || dt <= 0 || dt > stop) {
    return { ok: false, kind: 'bad-opts', reason: 'Transient needs a positive stop time and a step no longer than it.' };
  }
  const placed = Array.isArray(design?.components) ? design!.components!.filter(Boolean) : [];
  const comps = placed.map(asMeasured);
  const nets = Array.isArray(design?.nets) ? design!.nets!.filter(Boolean) : [];
  if (!comps.length) return { ok: false, kind: 'empty', reason: 'The board has no components — nothing to solve.' };
  const refOf = (id: string): string => refs.get(id) || comps.find((c) => c.id === id)?.name || id;
  const netName = new Map(nets.map((n) => [n.id, n.name || n.id]));

  const memberOf = new Map<string, Set<string>>();
  const pinsOf = new Map<string, Array<{ net: string; pin: string }>>();
  for (const n of nets) for (const cn of Array.isArray(n.connections) ? n.connections : []) {
    if (!cn || !cn.componentId) continue;
    if (!memberOf.has(cn.componentId)) memberOf.set(cn.componentId, new Set());
    memberOf.get(cn.componentId)!.add(n.id);
    if (!pinsOf.has(cn.componentId)) pinsOf.set(cn.componentId, []);
    pinsOf.get(cn.componentId)!.push({ net: n.id, pin: String(cn.pinId || '') });
  }

  // classify — a part with no model is open at DC/transient: it stamps nothing
  // and is named in the warnings (never a silent skip), but it does not veto
  // the parts that DO have numbers. Blocking the whole board over an
  // unmodelled part would black out the MCU's live pin LEDs too.
  const unsupported: string[] = [];
  let unsupportedWarn = '';
  const roles = comps.map((c) => ({ c, role: roleOf(c) }));
  for (const { c, role } of roles) if (unmodelled(role)) {
    const ref = refOf(c.id);
    unsupported.push(`${ref}${c.name && c.name !== ref ? ` · ${c.name}` : ''} (${c.type || 'generic'})`);
  }
  if (unsupported.length) {
    unsupportedWarn = `These parts have no model yet, so the solver treats them as open and invents no numbers for them: ${unsupported.join(', ')}.`;
  }

  const grounded = new Set<string>();
  for (const { c, role } of roles) if (role === 'ground') for (const nid of memberOf.get(c.id) || []) grounded.add(nid);

  // §5.4 — live control values (the potentiometer's wiper) shadow the saved
  // position while the run holds them.
  const controls = opts?.controls;

  const warnings: string[] = measuredNotes(placed, refOf);
  if (unsupportedWarn) warnings.push(unsupportedWarn);
  interface ResElem { a: string; b: string; g: number; }
  interface CapElem { a: string; b: string; c: number; ref: string; }
  interface IndElem { a: string; b: string; l: number; ref: string; }
  interface VsrcElem { a: string; b: string | null; wave: { kind: 'dc'; volts: number } | { kind: 'sine'; vpk: number; freq: number }; ref: string; }
  interface IsrcElem { node: string; amps: number; ref: string; }
  interface DioElem { a: string; b: string; p: DioParams; ref: string; }
  const res: ResElem[] = [];
  const caps: CapElem[] = [];
  const inds: IndElem[] = [];
  const vsrc: VsrcElem[] = [];
  const isrc: IsrcElem[] = [];
  const dio: DioElem[] = [];
  const openSw: string[] = [];

  for (const { c, role } of roles) {
    const ref = refOf(c.id);
    const ids = [...(memberOf.get(c.id) || [])];
    if (role === 'ground') continue;
    if (role === 'mcu') continue;   // P12b §6: the MCU drives via the workspace's pin sources (DC run)
    if (unmodelled(role)) continue;   // open at DC — named in warnings above
    if (role === 'supply' || role === 'rail') {
      // Same rail/floating split as DC; transient accepts sine waveforms too.
      // §4.5b — a named rail sources its voltage from its name.
      const wave = parseWaveform(c.value) ?? parseWaveform(c.name) ?? parseWaveform(railVoltage(c.name));
      if (!wave) return { ok: false, kind: 'unsupported', reason: `${ref} has no readable voltage or waveform (value "${c.value || c.name}") — set a value like "5V" or "sine 2.5 60".`, parts: [ref] };
      if (ids.length === 1) { vsrc.push({ a: ids[0], b: null, wave, ref }); continue; }
      if (ids.length === 2 && ids[0] !== ids[1]) { vsrc.push({ a: ids[0], b: ids[1], wave, ref }); continue; }
      warnings.push(`${ref} touches ${ids.length || 'no'} nets — a supply needs one connected pin (rail) or two (floating source)`);
      continue;
    }
    if (role === 'current') {
      if (ids.length !== 1) { warnings.push(`${ref} touches ${ids.length || 'no'} nets — a current source needs exactly one connected pin`); continue; }
      const amps = parseValue(c.value);
      if (!Number.isFinite(amps) || amps === 0) return { ok: false, kind: 'unsupported', reason: `${ref} has no readable current (value "${c.value}") — set a value like "20mA".`, parts: [ref] };
      if (amps !== 0) isrc.push({ node: ids[0], amps, ref });   // DC-valued in transient (documented)
      continue;
    }
    if (role === 'capacitor') {
      const farads = parseValue(c.value);
      if (!Number.isFinite(farads) || farads <= 0) {
        return { ok: false, kind: 'unsupported', reason: `${ref} has no readable capacitance (value "${c.value || '—'}") — set a value like "10µF".`, parts: [ref] };
      }
      if (ids.length !== 2) { warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`); continue; }
      caps.push({ a: ids[0], b: ids[1], c: farads, ref });
      continue;
    }
    if (role === 'inductor') {
      const henries = parseValue(c.value);
      if (!Number.isFinite(henries) || henries <= 0) {
        return { ok: false, kind: 'unsupported', reason: `${ref} has no readable inductance (value "${c.value || '—'}") — set a value like "10mH".`, parts: [ref] };
      }
      if (ids.length !== 2) { warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`); continue; }
      inds.push({ a: ids[0], b: ids[1], l: henries, ref });
      continue;
    }
    if (role === 'led' || role === 'diode') {
      const { p, note } = dioParams(role, c.value, c.name);
      if (note) warnings.push(`${ref}: ${note}`);
      const cs = pinsOf.get(c.id) || [];
      const pick = (re: RegExp) => cs.find((x) => re.test(x.pin))?.net;
      let A2 = pick(/anode|^a$|^pin1$/i);
      let K2 = pick(/cathode|^k$|^pin2$/i);
      if (!A2 || !K2 || A2 === K2) {
        const uniq = [...new Set(ids)];
        if (uniq.length === 2) {
          A2 = uniq[0]; K2 = uniq[1];
          warnings.push(`${ref} pins don't label anode/cathode (${cs.map((x) => x.pin || '?').join(', ') || 'unlabelled'}) — orientation assumed from wiring order`);
        }
      }
      if (A2 && K2 && A2 !== K2) dio.push({ a: A2, b: K2, p, ref });
      else warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs anode + cathode on two different nets) — ignored`);
      continue;
    }
    if (role === 'switch') {
      const label = c.name || ref;
      if (/closed|\bon\b|pressed/.test(String(c.value || '').toLowerCase())) {
        if (ids.length === 2 && ids[0] !== ids[1]) res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM });
        else warnings.push(`${label} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`);
      } else {
        warnings.push(`${label} is open at rest — its branch carries nothing in this result`);
        openSw.push(label);
      }
      continue;
    }
    if (role === 'potentiometer') {
      // §5.4 — same two-resistor split as the DC solve; the live control
      // shadows the saved position.
      const label = c.name || ref;
      const pins = potPins(pinsOf.get(c.id), memberOf.get(c.id));
      const total = potTotalOhms(c);
      if (!pins) { warnings.push(`${label} needs 3 distinct nets (CCW, Wiper, CW) — ignored`); continue; }
      if (!total) {
        return { ok: false, kind: 'unsupported', reason: `${label} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
      }
      const pos = potPosition(c, controls);
      res.push({ a: pins.cw, b: pins.wiper, g: 1 / Math.max(total * pos, 1e-3) });
      res.push({ a: pins.ccw, b: pins.wiper, g: 1 / Math.max(total * (1 - pos), 1e-3) });
      continue;
    }
    // resistor
    const ohm = parseValue(c.value);
    if (!Number.isFinite(ohm)) {
      return { ok: false, kind: 'unsupported', reason: `${ref} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
    }
    if (ids.length !== 2) { warnings.push(`${ref} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`); continue; }
    if (ohm <= 0) {
      warnings.push(`${ref} (${c.value || '0'}Ω) models as a ${LOW_OHM}Ω jumper`);
      res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM });
      continue;
    }
    res.push({ a: ids[0], b: ids[1], g: 1 / ohm });
  }

  const inPlay = new Set<string>();
  for (const e of res) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of caps) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of inds) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of vsrc) { inPlay.add(e.a); if (e.b) inPlay.add(e.b); }
  for (const e of isrc) inPlay.add(e.node);
  for (const e of dio) { inPlay.add(e.a); inPlay.add(e.b); }
  if (!inPlay.size) return { ok: false, kind: 'empty', reason: 'Nothing drives the board — there is no supply or current path to solve.' };
  if (!grounded.size) return { ok: false, kind: 'no-ground', reason: 'No ground on the board — the solver needs a 0 V reference (place GND and wire it into the circuit).' };

  // deterministic node indexing (ground nets fold into node 0)
  const ordered = [...inPlay].sort((a, b) => (netName.get(a) || a).localeCompare(netName.get(b) || b, undefined, { numeric: true }));
  const idx = new Map<string, number>([['__gnd__', 0]]);
  let cursor = 1;
  for (const id of ordered) if (!grounded.has(id)) idx.set(id, cursor++);
  const nNodes = cursor - 1;
  const size = nNodes + vsrc.length;
  const vi = (id: string) => (grounded.has(id) ? 0 : idx.get(id)!);

  const vPrev = new Float64Array(nNodes);        // node volts, uncharged at t=0
  const iPrev = new Float64Array(inds.length);   // inductor currents, 0 at t=0

  const steps = Math.max(1, Math.round(stop / dt));
  const stride = Math.max(1, Math.floor(steps / 60));
  const samples: TransientSample[] = [];
  // Step k integrates t_k → t_(k+1); the source is evaluated at the NEW time
  // (backward Euler is implicit) and the sample carries that time. Samples run
  // dt → stop on a bounded stride; the numeric truth is every step.
  for (let k = 0; k < steps; k++) {
    const t = (k + 1) * dt;
    // One step's assembly: linear stamps + junction companions at their
    // estimates. `gmin` is the aid conductance on every non-grounded node
    // (1e-12 in the real circuit; raised by the fallback ladder); `srcScale`
    // ramps the sources for source stepping.
    const assemble = (vd: number[], gmin: number, srcScale: number): Row[] => {
      const rows: Row[] = Array.from({ length: size }, () => ({ n: size, a: new Float64Array(size), b: 0 }));
      for (const e of res) {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) continue;
        if (A) { rows[A - 1].a[A - 1] += e.g; if (B) rows[A - 1].a[B - 1] -= e.g; }
        if (B) { rows[B - 1].a[B - 1] += e.g; if (A) rows[B - 1].a[A - 1] -= e.g; }
      }
      for (const e of caps) {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) continue;
        const g = e.c / dt;                              // backward-Euler companion
        const jp = g * ((A ? vPrev[A - 1] : 0) - (B ? vPrev[B - 1] : 0));
        if (A) { rows[A - 1].a[A - 1] += g; if (B) rows[A - 1].a[B - 1] -= e.c / dt; rows[A - 1].b += jp; }
        if (B) { rows[B - 1].a[B - 1] += g; if (A) rows[B - 1].a[A - 1] -= e.c / dt; rows[B - 1].b -= jp; }
      }
      inds.forEach((e, i) => {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) return;
        const g = dt / e.l;                              // backward-Euler companion
        if (A) { rows[A - 1].a[A - 1] += g; if (B) rows[A - 1].a[B - 1] -= g; rows[A - 1].b -= iPrev[i]; }
        if (B) { rows[B - 1].a[B - 1] += g; if (A) rows[B - 1].a[A - 1] -= g; rows[B - 1].b += iPrev[i]; }
      });
      dio.forEach((d, i) => {
        const A = vi(d.a), B = vi(d.b);
        if (A === B) return;
        const v = Math.max(-LED_VR, vd[i]);            // deep reverse is just "off"
        const gd = Math.min(d.p.is * Math.exp(Math.min(v / (d.p.n * VT), EXP_CAP)) / (d.p.n * VT) + gmin, 1e9);
        const ieq = dioCurrent(d.p, v) - gd * v;       // companion current source
        const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
        if (ra) { ra.a[A - 1] += gd; if (B) ra.a[B - 1] -= gd; ra.b -= ieq; }
        if (rb) { rb.a[B - 1] += gd; if (A) rb.a[A - 1] -= gd; rb.b += ieq; }
      });
      for (let i = 1; i <= nNodes; i++) rows[i - 1].a[i - 1] += gmin;   // plan §4.2 gmin (an aid)
      vsrc.forEach((e, sI) => {
        const row = rows[nNodes + sI];
        const A = vi(e.a), B = e.b ? vi(e.b) : 0;
        const val = (e.wave.kind === 'dc' ? e.wave.volts : e.wave.vpk * Math.sin(2 * Math.PI * e.wave.freq * t)) * srcScale;
        if (!A && !B) { if (Math.abs(val) >= 1e-12) row.b = val; else row.a[nNodes + sI] = 1; return; }
        row.b = val;                           // branch equation: V_A − V_B = val(t)
        if (A) { row.a[A - 1] += 1; rows[A - 1].a[nNodes + sI] += 1; }
        if (B) { row.a[B - 1] -= 1; rows[B - 1].a[nNodes + sI] -= 1; }
      });
      isrc.forEach((e) => {
        const node = vi(e.node);
        if (!node) return;
        rows[node - 1].b += e.amps;
      });
      return rows;
    };

    // TRUE-equation KCL residual at the actual node voltages — the same
    // separation of converged vs falsely-stable as the DC solve. The C/L
    // companions are exact per step; the junction exponential is the truth.
    const kclOk = (x: Float64Array, gmin: number): boolean => {
      const sum = new Float64Array(nNodes);
      let maxI = 0;
      const add = (n: number, i: number) => { if (n) sum[n - 1] += i; maxI = Math.max(maxI, Math.abs(i)); };
      for (const e of res) {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) continue;
        const i = e.g * ((A ? x[A - 1] : 0) - (B ? x[B - 1] : 0));
        add(A, i); add(B, -i);
      }
      for (const e of caps) {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) continue;
        const i = (e.c / dt) * (((A ? x[A - 1] : 0) - (B ? x[B - 1] : 0)) - ((A ? vPrev[A - 1] : 0) - (B ? vPrev[B - 1] : 0)));
        add(A, i); add(B, -i);
      }
      inds.forEach((e, i2) => {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) return;
        add(A, iPrev[i2] + (dt / e.l) * ((A ? x[A - 1] : 0) - (B ? x[B - 1] : 0)));
        add(B, -(iPrev[i2] + (dt / e.l) * ((A ? x[A - 1] : 0) - (B ? x[B - 1] : 0))));
      });
      for (const e of dio) {
        const A = vi(e.a), B = vi(e.b);
        if (A === B) continue;
        const v = (A ? x[A - 1] : 0) - (B ? x[B - 1] : 0);
        const i = dioCurrentClamped(e.p, v);
        add(A, i); add(B, -i);
      }
      for (const e of isrc) add(vi(e.node), -e.amps);
      vsrc.forEach((e, sI) => {
        add(vi(e.a), x[nNodes + sI]);
        if (e.b) add(vi(e.b), -x[nNodes + sI]);
      });
      for (let i = 1; i <= nNodes; i++) add(i, gmin * x[i - 1]);
      return [...sum].every((s) => Math.abs(s) < 1e-9 + 1e-3 * maxI);
    };

    // Newton–Raphson for one step. Convergence is declared only when ALL of:
    //   · the limiter did NOT fire this iteration (noncon === false),
    //   · node voltages stopped moving (< 1e-6 vs the previous iterate),
    //   · the TRUE-equation KCL residual is below 1e-9 + 1e-3·max|I|.
    const newton = (vd0: number[], gmin: number, srcScale: number): { xi: Float64Array | null; settled: boolean } => {
      const vdEst = [...vd0];
      let xi: Float64Array | null = null;
      let settled = false;
      for (let it = 0; it < 50 && !settled; it++) {
        let noncon = false;
        const prev = xi;
        xi = elim(assemble(vdEst, gmin, srcScale));
        if (!xi) return { xi: null, settled: false };
        dio.forEach((d, i) => {
          const A = vi(d.a), B = vi(d.b);
          if (A === B) return;
          const vdNew = (A ? xi![A - 1] : 0) - (B ? xi![B - 1] : 0);
          const vcrit = d.p.n * VT * Math.log((d.p.n * VT) / (Math.SQRT2 * d.p.is));
          const { v, limited } = pnjLimit(vdNew, vdEst[i], d.p.n * VT, vcrit);
          if (limited) noncon = true;
          vdEst[i] = v;
        });
        const vStable = prev ? xi!.every((v, i) => Math.abs(v - prev[i]) < 1e-6) : false;
        if (!noncon && vStable && kclOk(xi!, gmin)) settled = true;
      }
      return { xi, settled };
    };
    const vdFromX = (x: Float64Array | null): number[] => dio.map((d) => {
      const A = vi(d.a), B = vi(d.b);
      return (A ? x![A - 1] : 0) - (B ? x![B - 1] : 0);
    });

    // Warm start: each junction's bias from the previous converged NODE
    // voltages — a physically valid value. Limiter state never crosses steps.
    let r = newton(dio.map((d) => {
      const A = vi(d.a), B = vi(d.b);
      return Math.max(-LED_VR, (A ? vPrev[A - 1] : 0) - (B ? vPrev[B - 1] : 0));
    }), GMIN, 1);
    if (!r.settled) {
      // gmin stepping (the aid, plan §4.2): 1e-2 → 1e-12 in decades, each
      // solution the next start; the ladder ends at the real circuit's gmin.
      for (const g of [1e-2, 1e-4, 1e-6, 1e-8, 1e-10, 1e-12]) {
        r = newton(vdFromX(r.xi), g, 1);
      }
    }
    if (!r.settled) {
      // source stepping: ramp the sources 0 → 100 %, carrying each solution.
      for (const scale of [0.1, 0.25, 0.5, 0.75, 1]) {
        r = newton(vdFromX(r.xi), GMIN, scale);
      }
    }
    const xi = r.xi;
    if (!xi) {
      const open = openSw.length
        ? ` ${openSw.join(' and ')} ${openSw.length === 1 ? 'is' : 'are'} open at rest, so nodes beyond ${openSw.length === 1 ? 'it' : 'them'} float.`
        : '';
      return { ok: false, kind: 'singular', reason: `The circuit does not solve: a node floats without a path to ground, or two sources fight over one net.${open} Check the wiring, then re-run.` };
    }
    if (!r.settled) {
      return {
        ok: false, kind: 'no-converge',
        reason: `The nonlinear solve did not settle in 50 steps${dio.length ? ` (${dio.map((d) => d.ref).join(', ')})` : ''} — check for impossible loops (a junction driven past both rails), then re-run.`,
      };
    }

    // commit the step: node volts + inductor currents
    for (let i = 0; i < nNodes; i++) vPrev[i] = xi[i];
    inds.forEach((e, i) => {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) return;
      iPrev[i] = iPrev[i] + (dt / e.l) * ((A ? xi![A - 1] : 0) - (B ? xi![B - 1] : 0));
    });

    if ((k + 1) % stride === 0 || k + 1 === steps) {
      const v: Record<string, number> = {};
      for (const id of ordered) if (!grounded.has(id)) v[netName.get(id) || id] = xi[idx.get(id)! - 1];
      samples.push({ t, v });
    }
  }

  return {
    ok: true, samples,
    netNames: ordered.filter((id) => !grounded.has(id)).map((id) => netName.get(id) || id),
    warnings, dt, stop,
  };
}

// ── display formatting (kept here so dialog + tests agree) ─────────────────

export const fmtV = (v: number): string => {
  const a = Math.abs(v);
  if (a < 1e-9) return '0 V';
  if (a < 1e-3) return `${(v * 1e6).toFixed(3)} µV`;
  if (a < 1) return `${(v * 1e3).toFixed(3)} mV`;
  return `${v.toFixed(4)} V`;
};

export const fmtA = (a: number): string => {
  const m = Math.abs(a);
  if (m < 1e-12) return '0 A';
  if (m < 1e-6) return `${(a * 1e9).toFixed(3)} nA`;
  if (m < 1e-3) return `${(a * 1e6).toFixed(3)} µA`;
  if (m < 1) return `${(a * 1e3).toFixed(3)} mA`;
  return `${a.toFixed(4)} A`;
};

// ── §4.3 AC small-signal (Bode) ─────────────────────────────────────────────
// Phasor MNA: every node voltage is a complex phasor; the board is solved once
// per frequency. Linear parts carry their frequency-domain admittance:
//   · resistor      Y = 1/R
//   · capacitor     Y = jωC
//   · inductor      Y = 1/(jωL)
//   · voltage src   MNA branch (complex), its value a phasor with a phase
//   · current src   complex injection
// Junctions (LED/diode) are linearised about the DC operating point — their
// companion conductance gd at the bias, exactly like one Newton iterate, and
// they stay in the warnings because a small-signal model is an assumption.
// Switches/pots stamp as their DC conductances; parts with no model stay open.
//
// One probe: the user picks a net to read out, and the result is the transfer
// from a named AC source to that net. Gain and phase are reported together —
// the point of a Bode plot is both.
export interface Complex { re: number; im: number; }

const cx = (re: number, im = 0): Complex => ({ re, im });
const cAdd = (a: Complex, b: Complex): Complex => cx(a.re + b.re, a.im + b.im);
const cSub = (a: Complex, b: Complex): Complex => cx(a.re - b.re, a.im - b.im);
const cMul = (a: Complex, b: Complex): Complex => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const cInv = (a: Complex): Complex => {
  const d = a.re * a.re + a.im * a.im;
  return d > 0 ? cx(a.re / d, -a.im / d) : cx(0, 0);
};
const cAbs = (a: Complex): number => Math.hypot(a.re, a.im);
/** Phase in degrees. */
const cPhase = (a: Complex): number => (Math.atan2(a.im, a.re) * 180) / Math.PI;

/** One frequency's result for the probed net. */
export interface AcPoint {
  /** the frequency, in Hz */
  freq: number;
  /** |V(probe)| — the amplitude the probe reads at this frequency */
  mag: number;
  /** ∠V(probe) in degrees relative to the AC source's phase */
  phase: number;
  /** the gain as a ratio V(probe)/V(source) — 20·log10 of this is dB */
  ratio: number;
}

export type AcResult =
  | { ok: true; points: AcPoint[]; probeNet: string; sourceRef: string; warnings: string[] }
  | { ok: false; kind: 'empty' | 'unsupported' | 'no-ground' | 'singular' | 'bad-opts'; reason: string; parts?: string[] };

export interface AcOpts {
  /** the net to probe (by net id — the caller resolves the name) */
  probe: string;
  /** the AC source's component id (a supply/rail with a sine value) */
  source: string;
  /** the start frequency, Hz (the sweep is log-spaced) */
  fStart: number;
  /** the stop frequency, Hz */
  fStop: number;
  /** the number of points per decade */
  perDecade: number;
  /** live control values (the pot's wiper shadows the saved position) */
  controls?: ControlValue[];
}

/** Read a value string for its AC amplitude + frequency: 'sine 2.5 60' →
 *    { vpk: 2.5, freq: 60 }. DC-only values ('5V') have no AC component. */
export function parseAcSource(v: string | undefined | null): { vpk: number; freq: number } | null {
  const w = parseWaveform(v);
  if (w && w.kind === 'sine') return { vpk: w.vpk, freq: w.freq };
  return null;
}

/** §4.3 — the AC small-signal sweep. Complex MNA per frequency, log-spaced.
 *    The probe is the named net; the source is the named AC supply. */
export function solveAc(design: Design | undefined, refs: Map<string, string>, opts: AcOpts): AcResult {
  const placed = Array.isArray(design?.components) ? design!.components!.filter(Boolean) : [];
  const comps = placed.map(asMeasured);
  const nets = Array.isArray(design?.nets) ? design!.nets!.filter(Boolean) : [];
  if (!comps.length) return { ok: false, kind: 'empty', reason: 'The board has no components — nothing to solve.' };
  const { probe, source, fStart, fStop, perDecade } = opts;
  if (!Number.isFinite(fStart) || !Number.isFinite(fStop) || fStart <= 0 || fStop <= 0) {
    return { ok: false, kind: 'bad-opts', reason: 'AC needs positive start and stop frequencies (Hz).' };
  }
  if (!Number.isFinite(perDecade) || perDecade <= 0) {
    return { ok: false, kind: 'bad-opts', reason: 'AC needs a positive number of points per decade.' };
  }
  if (fStop < fStart) {
    return { ok: false, kind: 'bad-opts', reason: 'The stop frequency must be at or above the start frequency.' };
  }
  if (!probe || !nets.some((n) => n.id === probe)) {
    return { ok: false, kind: 'bad-opts', reason: 'Pick a net to probe — the AC sweep reads one node against the source.' };
  }
  const srcComp = comps.find((c) => c.id === source);
  if (!srcComp) {
    return { ok: false, kind: 'bad-opts', reason: 'Pick an AC source — the sweep needs the supply that drives the board.' };
  }
  const srcWave = parseAcSource(srcComp.value) ?? parseAcSource(srcComp.name);
  if (!srcWave) {
    return {
      ok: false, kind: 'unsupported',
      reason: `${refs.get(srcComp.id) || srcComp.name} has no AC component (value "${srcComp.value || srcComp.name}") — set a value like "sine 2.5 60" to sweep it.`,
      parts: [refs.get(srcComp.id) || srcComp.name],
    };
  }
  if (!nets.some((n) => (n.connections || []).some((cn) => cn.componentId === source))) {
    return { ok: false, kind: 'bad-opts', reason: `${refs.get(srcComp.id) || srcComp.name} is not wired into any net — connect it before sweeping.` };
  }

  const refOf = (id: string): string => refs.get(id) || comps.find((c) => c.id === id)?.name || id;
  const netName = new Map(nets.map((n) => [n.id, n.name || n.id]));
  const memberOf = new Map<string, Set<string>>();
  const pinsOf = new Map<string, Array<{ net: string; pin: string }>>();
  for (const n of nets) for (const cn of Array.isArray(n.connections) ? n.connections : []) {
    if (!cn || !cn.componentId) continue;
    if (!memberOf.has(cn.componentId)) memberOf.set(cn.componentId, new Set());
    memberOf.get(cn.componentId)!.add(n.id);
    if (!pinsOf.has(cn.componentId)) pinsOf.set(cn.componentId, []);
    pinsOf.get(cn.componentId)!.push({ net: n.id, pin: String(cn.pinId || '') });
  }

  const roles = comps.map((c) => ({ c, role: roleOf(c) }));
  const unsupported: string[] = [];
  for (const { c, role } of roles) if (unmodelled(role)) {
    const ref = refOf(c.id);
    unsupported.push(`${ref}${c.name && c.name !== ref ? ` · ${c.name}` : ''} (${c.type || 'generic'})`);
  }
  const grounded = new Set<string>();
  for (const { c, role } of roles) if (role === 'ground') for (const nid of memberOf.get(c.id) || []) grounded.add(nid);

  const warnings: string[] = measuredNotes(placed, refOf);
  if (unsupported.length) {
    warnings.push(`These parts have no model yet, so the AC solver treats them as open and invents no numbers for them: ${unsupported.join(', ')}.`);
  }

  // the linear admittances + sources. Junctions hold a bias conductance
  // linearised about the DC operating point (gd at the bias, as one Newton
  // iterate would); parts with no model stay open and are named above.
  interface YElem { a: string; b: string; y: (w: number) => Complex }
  interface VElem { a: string; b: string | null; ref: string; vpk: number; freq: number }
  interface IElem { node: string; amps: number; ref: string }
  interface DElem { a: string; b: string; gd: number; ref: string }
  const ys: YElem[] = [];
  const vacs: VElem[] = [];
  const iacs: IElem[] = [];
  const dacs: DElem[] = [];
  const controls = opts.controls;

  for (const { c, role } of roles) {
    const ref = refOf(c.id);
    const ids = [...(memberOf.get(c.id) || [])];
    if (role === 'ground' || role === 'mcu' || unmodelled(role)) continue;
    if (role === 'supply' || role === 'rail') {
      // the AC source itself — its sine value is the swept stimulus. Other
      // supplies are rails: an AC ground at their DC level (a decoupled rail
      // is a short to ground in small signal, so it stamps 0 V).
      if (c.id === source) {
        if (ids.length === 1) { vacs.push({ a: ids[0], b: null, ref, vpk: srcWave.vpk, freq: srcWave.freq }); continue; }
        if (ids.length === 2 && ids[0] !== ids[1]) { vacs.push({ a: ids[0], b: ids[1], ref, vpk: srcWave.vpk, freq: srcWave.freq }); continue; }
        warnings.push(`${ref} touches ${ids.length || 'no'} nets — an AC source needs one connected pin (rail) or two (floating)`);
        continue;
      }
      if (ids.length === 1) vacs.push({ a: ids[0], b: null, ref, vpk: 0, freq: 0 });
      continue;
    }
    if (role === 'current') {
      // a current source is DC-valued here: an AC current source would carry
      // its own phasor, and inventing one would be a silent lie.
      const amps = parseValue(c.value);
      if (!Number.isFinite(amps) || amps === 0) {
        return { ok: false, kind: 'unsupported', reason: `${ref} has no readable current (value "${c.value}") — set a value like "20mA".`, parts: [ref] };
      }
      if (ids.length === 1) iacs.push({ node: ids[0], amps, ref });
      else warnings.push(`${ref} touches ${ids.length || 'no'} nets — a current source needs exactly one connected pin`);
      continue;
    }
    if (role === 'capacitor' || role === 'inductor') {
      const val = parseValue(c.value);
      if (!Number.isFinite(val) || val <= 0) {
        return { ok: false, kind: 'unsupported', reason: `${ref} has no readable ${role === 'capacitor' ? 'capacitance' : 'inductance'} (value "${c.value || '—'}") — set a value like "10µF".`, parts: [ref] };
      }
      if (ids.length !== 2) { warnings.push(`${ref} touches ${ids.length || 'no'} nets (needs 2 connected pins) — ignored`); continue; }
      if (role === 'capacitor') {
        ys.push({ a: ids[0], b: ids[1], y: (w) => cx(0, w * val) });
      } else {
        ys.push({ a: ids[0], b: ids[1], y: (w) => cInv(cx(0, w * val)) });
      }
      continue;
    }
    if (role === 'led' || role === 'diode') {
      // linearised about the DC bias: gd at the operating point. The junction
      // stays in the warnings — the small-signal assumption is stated, not
      // hidden behind a silent ohmic resistor.
      const cs = pinsOf.get(c.id) || [];
      const pick = (re: RegExp) => cs.find((x) => re.test(x.pin))?.net;
      let A2 = pick(/anode|^a$|^pin1$/i);
      let K2 = pick(/cathode|^k$|^pin2$/i);
      if (!A2 || !K2 || A2 === K2) {
        const uniq = [...new Set(cs.map((x) => x.net))];
        if (uniq.length === 2) { A2 = uniq[0]; K2 = uniq[1]; }
      }
      if (A2 && K2 && A2 !== K2) {
        const { p } = dioParams(role, c.value, c.name);
        dacs.push({ a: A2, b: K2, gd: p.is / (p.n * VT) + GMIN, ref });
      } else warnings.push(`${ref} needs anode + cathode on two different nets — ignored`);
      continue;
    }
    if (role === 'switch') {
      if (/closed|\bon\b|pressed/.test(String(c.value || '').toLowerCase())) {
        if (ids.length === 2 && ids[0] !== ids[1]) ys.push({ a: ids[0], b: ids[1], y: () => cx(1 / LOW_OHM) });
        else warnings.push(`${c.name || ref} touches ${ids.length || 'no'} nets (needs 2 connected pins) — ignored`);
      } else warnings.push(`${c.name || ref} is open at rest — its branch carries nothing in this sweep`);
      continue;
    }
    if (role === 'potentiometer') {
      // §5.4 — the same two-resistor split as the DC solve; a live control
      // shadows the saved position.
      const pins = potPins(pinsOf.get(c.id), memberOf.get(c.id));
      const total = potTotalOhms(c);
      if (!pins) { warnings.push(`${c.name || ref} needs 3 distinct nets (CCW, Wiper, CW) — ignored`); continue; }
      if (!total) return { ok: false, kind: 'unsupported', reason: `${c.name || ref} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
      const pos = potPosition(c, controls);
      ys.push({ a: pins.cw, b: pins.wiper, y: () => cx(1 / Math.max(total * pos, 1e-3)) });
      ys.push({ a: pins.ccw, b: pins.wiper, y: () => cx(1 / Math.max(total * (1 - pos), 1e-3)) });
      continue;
    }
    // resistor — frequency-independent
    const ohm = parseValue(c.value);
    if (!Number.isFinite(ohm)) return { ok: false, kind: 'unsupported', reason: `${ref} has no readable resistance (value "${c.value || '—'}") — set a value like "10k".`, parts: [ref] };
    if (ids.length !== 2) { warnings.push(`${ref} touches ${ids.length || 'no'} nets (needs 2 connected pins) — ignored`); continue; }
    ys.push({ a: ids[0], b: ids[1], y: () => cx(1 / ohm) });
  }

  if (!vacs.length) {
    return { ok: false, kind: 'empty', reason: 'Nothing drives the board — the AC sweep needs a sine source to sweep.' };
  }
  if (!grounded.size) {
    return { ok: false, kind: 'no-ground', reason: 'No ground on the board — the solver needs a 0 V reference (place GND and wire it into the circuit).' };
  }

  // node indexing: ground nets fold into node 0, same deterministic order as DC
  const inPlay = new Set<string>();
  for (const e of ys) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of vacs) { inPlay.add(e.a); if (e.b) inPlay.add(e.b); }
  for (const e of iacs) inPlay.add(e.node);
  for (const e of dacs) { inPlay.add(e.a); inPlay.add(e.b); }
  if (!inPlay.has(probe)) {
    return { ok: false, kind: 'bad-opts', reason: `The probe net ${netName.get(probe) || probe} has no components with an AC model — nothing to read there.` };
  }

  const ordered = [...inPlay].sort((a, b) => (netName.get(a) || a).localeCompare(netName.get(b) || b, undefined, { numeric: true }));
  const idx = new Map<string, number>([['__gnd__', 0]]);
  let cursor = 1;
  for (const id of ordered) if (!grounded.has(id)) idx.set(id, cursor++);
  const nNodes = cursor - 1;
  const nSrc = vacs.length;
  const size = nNodes + nSrc;
  const vi = (id: string) => (grounded.has(id) ? 0 : idx.get(id)!);

  // ── the sweep: one complex MNA solve per frequency ──────────────────────
  // Frequency grid: log-spaced so a Bode plot reads as straight lines on the
  // decades. The source's own nominal frequency joins the grid only when it
  // falls inside the swept range — it is informational, not a boundary.
  const decades = Math.log10(fStop / fStart);
  const nPts = Math.max(2, Math.min(400, Math.round(decades * perDecade) + 1));
  const freqs: number[] = [];
  for (let i = 0; i < nPts; i++) freqs.push(fStart * Math.pow(10, (decades * i) / (nPts - 1)));
  if (srcWave.freq >= fStart && srcWave.freq <= fStop
    && !freqs.some((f) => Math.abs(f - srcWave.freq) / Math.max(srcWave.freq, 1e-9) < 1e-6)) {
    freqs.push(srcWave.freq);
  }
  freqs.sort((a, b) => a - b);

  const points: AcPoint[] = [];
  for (const f of freqs) {
    const w = 2 * Math.PI * f;
    // the stimulus: only the named source is non-zero; rails stamp 0 (an AC
    // ground at their DC level).
    const rows: Array<{ a: Complex[]; b: Complex }> = Array.from({ length: size }, () => ({
      a: Array.from({ length: size }, () => cx(0)),
      b: cx(0),
    }));
    for (const e of ys) {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) continue;
      const y = e.y(w);
      const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
      if (ra) { ra.a[A - 1] = cAdd(ra.a[A - 1], y); if (B) ra.a[B - 1] = cSub(ra.a[B - 1], y); }
      if (rb) { rb.a[B - 1] = cAdd(rb.a[B - 1], y); if (A) rb.a[A - 1] = cSub(rb.a[A - 1], y); }
    }
    for (const e of dacs) {
      const A = vi(e.a), B = vi(e.b);
      if (A === B) continue;
      const y = cx(e.gd);
      const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
      if (ra) { ra.a[A - 1] = cAdd(ra.a[A - 1], y); if (B) ra.a[B - 1] = cSub(ra.a[B - 1], y); }
      if (rb) { rb.a[B - 1] = cAdd(rb.a[B - 1], y); if (A) rb.a[A - 1] = cSub(rb.a[A - 1], y); }
    }
    // gmin to every non-grounded node — the same aid as DC, so floating
    // source pairs are referenced. Islands still fail honestly.
    for (let i = 1; i <= nNodes; i++) rows[i - 1].a[i - 1] = cAdd(rows[i - 1].a[i - 1], cx(GMIN));
    vacs.forEach((e, k) => {
      const row = rows[nNodes + k];
      const A = vi(e.a), B = e.b ? vi(e.b) : 0;
      // the stimulus: the source's amplitude drives every swept frequency
      // (a small-signal sweep re-drives the board at each point; the source's
      // own nominal frequency is informational, not a gate). Rails stamp 0 —
      // an AC ground at their DC level.
      const val = e.vpk;
      if (!A && !B) {
        if (Math.abs(val) >= 1e-12) row.b = cx(val);
        else row.a[nNodes + k] = cx(1);
        return;
      }
      row.b = cx(val);
      if (A) { row.a[A - 1] = cAdd(row.a[A - 1], cx(1)); rows[A - 1].a[nNodes + k] = cAdd(rows[A - 1].a[nNodes + k], cx(1)); }
      if (B) { row.a[B - 1] = cSub(row.a[B - 1], cx(1)); rows[B - 1].a[nNodes + k] = cSub(rows[B - 1].a[nNodes + k], cx(1)); }
    });
    iacs.forEach((e) => {
      const node = vi(e.node);
      if (node) rows[node - 1].b = cAdd(rows[node - 1].b, cx(e.amps));
    });
    const x = cElim(rows);
    if (!x) return { ok: false, kind: 'singular', reason: `The circuit does not solve at ${f.toFixed(3)} Hz: a node floats without a path to ground, or two supplies fight over one net. Check the wiring, then re-run.` };
    const pIdx = vi(probe);
    const v = pIdx ? x[pIdx - 1] : cx(0);
    const ratio = srcWave.vpk > 0 ? cAbs(v) / srcWave.vpk : 0;
    points.push({ freq: f, mag: cAbs(v), phase: cPhase(v), ratio });
  }

  return {
    ok: true, points,
    probeNet: netName.get(probe) || probe,
    sourceRef: refOf(source),
    warnings,
  };
}

/** Complex Gaussian elimination with partial pivoting — mirrors the real
 *    solver, but every entry is a phasor. Returns null on a singular system
 *    (a floating node or fighting sources), so the caller reports honestly. */
export function cElim(rows: Array<{ a: Complex[]; b: Complex }>): Complex[] | null {
  const n = rows.length;
  const x: Complex[] = Array.from({ length: n }, () => cx(0));
  const pivCols: number[] = [];
  for (let col = 0, rank = 0; col < n && rank < n; col++) {
    // pivot on the largest magnitude in the column
    let piv = rank;
    for (let r = rank + 1; r < n; r++) if (cAbs(rows[r].a[col]) > cAbs(rows[piv].a[col])) piv = r;
    if (cAbs(rows[piv].a[col]) < PIVOT_FLOOR) continue;                 // free column
    if (piv !== rank) { const t = rows[piv]; rows[piv] = rows[rank]; rows[rank] = t; }
    const pv = rows[rank].a[col];
    const pvInv = cInv(pv);
    for (let r = rank + 1; r < n; r++) {
      const f = cMul(rows[r].a[col], pvInv);
      if (f.re === 0 && f.im === 0) continue;
      for (let c = col; c < n; c++) rows[r].a[c] = cSub(rows[r].a[c], cMul(f, rows[rank].a[c]));
      rows[r].b = cSub(rows[r].b, cMul(f, rows[rank].b));
    }
    pivCols.push(col);
    rank++;
  }
  for (let r = pivCols.length; r < n; r++) {
    let any = false;
    for (let c = 0; c < n; c++) if (cAbs(rows[r].a[c]) >= PIVOT_FLOOR) { any = true; break; }
    if (!any && cAbs(rows[r].b) >= 1e-9) return null;
  }
  if (pivCols.length !== n) return null;                                // under-determined
  for (let i = n - 1; i >= 0; i--) {
    const pc = pivCols[i];
    let s = rows[i].b;
    for (let c = pc + 1; c < n; c++) s = cSub(s, cMul(rows[i].a[c], x[c]));
    x[pc] = cMul(s, cInv(rows[i].a[pc]));
  }
  return x;
}

/** §4.3 — a frequency in engineering Hz: 15.9, 159.15, 1.59 k, 15.92 k.
 *    Two decimals below 1 kHz keeps the corner visible; above that the SI
 *    prefix carries it. */
export const fmtFreq = (f: number): string => {
  const a = Math.abs(f);
  if (!Number.isFinite(a)) return '—';
  if (a < 1e3) return `${f.toFixed(2)} Hz`;
  if (a < 1e6) return `${(f / 1e3).toFixed(2)} kHz`;
  if (a < 1e9) return `${(f / 1e6).toFixed(2)} MHz`;
  return `${(f / 1e9).toFixed(2)} GHz`;
};

/** §4.3 — the gain in dB. Clipped at ±300 dB so a division by ~0 never prints
 *    an infinity the UI would render without context. */
export const gainDb = (ratio: number): number => {
  if (!Number.isFinite(ratio) || ratio <= 0) return -300;
  return Math.max(-300, Math.min(300, 20 * Math.log10(ratio)));
};
