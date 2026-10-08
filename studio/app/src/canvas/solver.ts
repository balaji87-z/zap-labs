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
const VT = 0.02585;
const GMIN = 1e-12;
const LED_IF = 0.020;
const DIODE_VF = 0.7;
const DIODE_IF = 0.010;
const LED_ABS_MAX = 0.030;   // §3.2: absolute max 20–30 mA
const LED_VR = 5;            // §3.2: reverse beyond ≈5 V fails the part
const EXP_CAP = 350;         // e^350 stays finite in doubles; past that the
                             // current is already absurd — cap it, warn, move on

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

/** SPICE pn-junction step limiter — keeps Newton honest when Vd wants to jump. */
function pnjLimit(vNew: number, vOld: number, vt: number, vcrit: number): number {
  if (vNew > vcrit && Math.abs(vNew - vOld) > vt + vt) {
    if (vOld > 0) {
      const arg = 1 + (vNew - vOld) / vt;
      vNew = arg > 0 ? vOld + vt * Math.log(arg) : vcrit;
    } else {
      vNew = vt * Math.log(vNew / vt);
    }
  }
  return vNew;
}

// ── Part roles ──────────────────────────────────────────────────────────────

export type PartRole =
  | 'ground' | 'supply' | 'resistor' | 'capacitor' | 'inductor' | 'current'
  | 'led' | 'diode' | 'switch'
  | 'unsupported';

/** Classify a placed part. Catalog supplies land as type 'generic' + a
    supply-flavoured name (guessType has no power rule), so names decide too. */
export function roleOf(c: Pick<CComp, 'type' | 'name'>): PartRole {
  const t = String(c.type || '').toLowerCase();
  const n = String(c.name || '').toLowerCase();
  if (t === 'ground' || t === 'gnd' || /^(gnd|ground|earth|0v)$/i.test(n)) return 'ground';
  if (['supply', 'voltage', 'vsource', 'vdc', 'power', 'rail', 'battery'].includes(t)
    || /supply|battery|power rail/.test(n)) return 'supply';
  if (['current', 'isource', 'idc', 'current_source'].includes(t)) return 'current';
  if (t === 'resistor' || t === 'resistance') return 'resistor';
  if (t === 'capacitor' || t === 'capacitance') return 'capacitor';
  if (t === 'inductor' || t === 'inductance' || t === 'coil') return 'inductor';
  if (t === 'led') return 'led';
  if (t === 'diode' || /diode|zener|rectifier|schottky|\b1n\d{4}\b/i.test(n)) return 'diode';
  if (t === 'button' || t === 'switch' || /button|switch/.test(n)) return 'switch';
  return 'unsupported';
}

// ── Solve ───────────────────────────────────────────────────────────────────

export interface NodeVolt { net: string; volts: number; }
export interface SourceCurrent { ref: string; amps: number; }

export interface DeviceCurrent { ref: string; kind: string; amps: number; volts: number; }

export type SolveResult =
  | { ok: true; nodes: NodeVolt[]; sources: SourceCurrent[]; devices: DeviceCurrent[]; warnings: string[] }
  | { ok: false; kind: 'empty' | 'unsupported' | 'no-ground' | 'singular' | 'no-converge'; reason: string; parts?: string[] };

const LOW_OHM = 1e-3;          // modelled short/jumper (0Ω resistors, inductors at DC)
const PIVOT_FLOOR = 1e-11;     // singular detection during elimination

interface Row { n: number; a: Float64Array; b: number; }

/** Dense Gaussian elimination with partial pivoting — circuits here are tens
    of unknowns, so a dependency-free solver is all that's needed. Returns the
    unique solution, or null when the system is under-determined (a floating
    node) or inconsistent (two supplies fighting over one net, e.g. 5V and
    3.3V clamped together). */
function elim(rows: Row[]): Float64Array | null {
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

export function solveDc(design: Design | undefined, refs: Map<string, string>): SolveResult {
  const comps = Array.isArray(design?.components) ? design!.components!.filter(Boolean) : [];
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

  // 1 ▸ classify; anything without DC behaviour blocks with its named refs
  const unsupported: string[] = [];
  const roles = comps.map((c) => ({ c, role: roleOf(c) }));
  for (const { c, role } of roles) if (role === 'unsupported') {
    const ref = refOf(c.id);
    unsupported.push(`${ref}${c.name && c.name !== ref ? ` · ${c.name}` : ''} (${c.type || 'generic'})`);
  }
  if (unsupported.length) {
    return {
      ok: false, kind: 'unsupported',
      reason: `These parts have no DC behaviour yet, so the solver can't invent numbers: ${unsupported.join(', ')}. Remove them or wait for behavioural models.`,
      parts: unsupported,
    };
  }

  // 2 ▸ ground reference: every net a ground part touches is the 0 V reference
  const grounded = new Set<string>();
  for (const { c, role } of roles) if (role === 'ground') for (const nid of memberOf.get(c.id) || []) grounded.add(nid);

  // 3 ▸ build elements (with honest warnings — never silent reinterpretation)
  const warnings: string[] = [];
  interface ResElem { a: string; b: string; g: number; }
  interface VsrcElem { node: string; volts: number; ref: string; }
  interface IsrcElem { node: string; amps: number; ref: string; }
  const res: ResElem[] = [];
  const vsrc: VsrcElem[] = [];
  const isrc: IsrcElem[] = [];
  interface DioElem { a: string; b: string; p: DioParams; ref: string; kind: 'led' | 'diode'; }
  const dio: DioElem[] = [];
  const openSw: string[] = [];      // open switches — named in a floating-node failure

  for (const { c, role } of roles) {
    const ref = refOf(c.id);
    const ids = [...(memberOf.get(c.id) || [])];
    if (role === 'ground') continue;
    if (role === 'capacitor') { if (ids.length) warnings.push(`${ref} is open at DC — it shapes nothing in this result`); continue; }
    if (role === 'supply') {
      if (ids.length !== 1) { warnings.push(`${ref} touches ${ids.length || 'no'} nets — a supply needs exactly one connected pin`); continue; }
      const volts = parseVolts(c.value) ?? parseVolts(c.name);
      if (volts === null) return { ok: false, kind: 'unsupported', reason: `${ref} has no readable voltage (value "${c.value || c.name}") — set a value like "3.3V".`, parts: [ref] };
      vsrc.push({ node: ids[0], volts, ref });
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
        if (ids.length === 2 && ids[0] !== ids[1]) res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM });
        else warnings.push(`${label} touches ${ids.length || 'no'} net${ids.length === 1 ? '' : 's'} (needs 2 connected pins) — ignored`);
      } else {
        warnings.push(`${label} is open at rest — its branch carries nothing in this result`);
        openSw.push(label);
      }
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
    if (!Number.isFinite(ohm) || ohm <= 0) {
      warnings.push(`${ref} (${c.value || '0'}Ω) models as a ${LOW_OHM}Ω jumper`);
      res.push({ a: ids[0], b: ids[1], g: 1 / LOW_OHM });
      continue;
    }
    if (role === 'inductor') warnings.push(`${ref} at DC is a short (${LOW_OHM}Ω)`);
    res.push({ a: ids[0], b: ids[1], g: 1 / ohm });
  }

  const inPlay = new Set<string>();
  for (const e of res) { inPlay.add(e.a); inPlay.add(e.b); }
  for (const e of vsrc) inPlay.add(e.node);
  for (const e of isrc) inPlay.add(e.node);
  for (const e of dio) { inPlay.add(e.a); inPlay.add(e.b); }
  if (!inPlay.size) {
    return { ok: false, kind: 'empty', reason: 'Nothing drives the board — there is no supply or current path to solve.' };
  }
  if (!grounded.size) {
    return { ok: false, kind: 'no-ground', reason: 'No ground on the board — the solver needs a 0 V reference (place GND and wire it into the circuit).' };
  }

  // Structural check MNA alone can't express honestly: a source with NO
  // conductance path to any grounded net drives nothing. When the gap is an
  // open switch we say so by name instead of reading a misleading railed node.
  const reachableGround = new Set<string>(grounded);
  const edges: Array<[string, string]> = [
    ...res.map((e) => [e.a, e.b] as [string, string]),
    ...dio.map((d) => [d.a, d.b] as [string, string]),
  ];
  let grew = true;
  while (grew) {
    grew = false;
    for (const [a, b] of edges) {
      const ra = reachableGround.has(a), rb = reachableGround.has(b);
      if (ra && !rb) { reachableGround.add(b); grew = true; }
      else if (rb && !ra) { reachableGround.add(a); grew = true; }
    }
  }
  const drivenOk = (n: string) => grounded.has(n) || reachableGround.has(n);
  const openNote = (sw: string[]) => sw.length
    ? ` ${sw.join(' and ')} ${sw.length === 1 ? 'is' : 'are'} open at rest, so nodes beyond ${sw.length === 1 ? 'it' : 'them'} float.`
    : '';
  if (vsrc.length + isrc.length > 0 && !vsrc.some((s) => drivenOk(s.node)) && !isrc.some((s) => drivenOk(s.node))) {
    return {
      ok: false, kind: 'singular',
      reason: `The circuit does not solve: every supply is cut off from ground.${openNote(openSw)} Check the wiring, then re-run.`,
    };
  }
  // 4 ▸ deterministic node indexing (ground nets fold into node 0)
  const ordered = [...inPlay].sort((a, b) => (netName.get(a) || a).localeCompare(netName.get(b) || b, undefined, { numeric: true }));
  const idx = new Map<string, number>([['__gnd__', 0]]);
  let cursor = 1;
  for (const id of ordered) if (!grounded.has(id)) idx.set(id, cursor++);

  const nNodes = cursor - 1;
  const nSrc = vsrc.length;
  const size = nNodes + nSrc;

  const vi = (id: string) => (grounded.has(id) ? 0 : idx.get(id)!);
  // One full MNA assembly: linear stamps + each junction's linearised
  // companion (Gd, Ieq) at its current operating-point estimate.
  const assemble = (vd: number[]): Row[] => {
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
    vsrc.forEach((e, k) => {
      const row = rows[nNodes + k];          // KCL-extended branch row
      const node = vi(e.node);
      if (!node) {                           // a supply clamped onto the 0 V net
        if (Math.abs(e.volts) >= 1e-12) row.b = e.volts;   // conflict → elim:null
        else row.a[nNodes + k] = 1;                        // 0 V onto ground → pin I=0
        return;
      }
      row.a[node - 1] = 1; row.b = e.volts;  // branch equation: V_node = volts
      rows[node - 1].a[nNodes + k] += 1;     // branch current leaves the node
    });
    isrc.forEach((e) => {
      const node = vi(e.node);
      if (!node) return;                     // feeding only ground: nothing to solve
      rows[node - 1].b += e.amps;            // current source injects into the node
    });
    return rows;
  };

  // Newton–Raphson on the junctions (plan §4.2: ≤50 iterations, 1e-6 V).
  const vdEst = dio.map(() => 0);
  let x: Float64Array | null = null;
  let settled = false;
  for (let it = 0; it < 50 && !settled; it++) {
    const xi = elim(assemble(vdEst));
    if (!xi) {
      const open = openSw.length
        ? ` ${openSw.join(' and ')} ${openSw.length === 1 ? 'is' : 'are'} open at rest, so nodes beyond ${openSw.length === 1 ? 'it' : 'them'} float.`
        : '';
      return {
        ok: false, kind: 'singular',
        reason: `The circuit does not solve: a node floats without a path to ground, or two supplies fight over one net.${open} Check the wiring, then re-run.`,
      };
    }
    x = xi;
    let moving = false;
    dio.forEach((d, i) => {
      const A = vi(d.a), B = vi(d.b);
      if (A === B) return;
      const vcrit = d.p.n * VT * Math.log((d.p.n * VT) / (Math.SQRT2 * d.p.is));
      const vdNew = (A ? xi[A - 1] : 0) - (B ? xi[B - 1] : 0);   // true estimate; assemble clamps
      const lim = pnjLimit(vdNew, vdEst[i], d.p.n * VT, vcrit);
      if (Math.abs(lim - vdEst[i]) > 1e-6) moving = true;
      vdEst[i] = lim;
    });
    if (!moving) settled = true;
  }
  if (!x || !settled) {
    return {
      ok: false, kind: 'no-converge',
      reason: `The nonlinear solve did not settle in 50 steps${dio.length ? ` (${dio.map((d) => d.ref).join(', ')})` : ''} — check for impossible loops (a junction driven past both rails), then re-run.`,
    };
  }

  const nodes: NodeVolt[] = [
    ...[...grounded].filter((id) => inPlay.has(id)).map((id) => ({ net: netName.get(id) || id, volts: 0 })),
    ...ordered.filter((id) => !grounded.has(id)).map((id) => ({ net: netName.get(id) || id, volts: x[vi(id) - 1] })),
  ].sort((a, b) => a.net.localeCompare(b.net, undefined, { numeric: true }));
  // sources: delivered current = −(MNA branch unknown) for drivers,
  // and −I(current source) reads as its printed value
  const sources: SourceCurrent[] = [
    ...vsrc.map((e, k) => ({ ref: e.ref, amps: vi(e.node) ? -(x[nNodes + k]) : 0 })),
    ...isrc.map((e) => ({ ref: e.ref, amps: e.amps })),
  ].sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));

  // Device currents from the settled operating point + honest fault notes
  // (§5.3.1 language): overcurrent past the absolute max, reverse bias.
  const devices: DeviceCurrent[] = dio.map((d) => {
    const A = vi(d.a), B = vi(d.b);
    const v = (A ? x[A - 1] : 0) - (B ? x[B - 1] : 0);
    return { ref: d.ref, kind: d.kind, amps: dioCurrent(d.p, v), volts: v };
  }).sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
  for (const d of devices) {
    if (d.kind === 'led' && d.amps > LED_ABS_MAX) {
      warnings.push(`${d.ref} conducts ${fmtA(d.amps)} — past its 30 mA absolute max. Add a series resistor sized for ≤20 mA.`);
    }
    // Reverse bias is normal for a rectifier; an LED past ≈5 V (§3.2) fails.
    if (d.kind === 'led' && d.volts <= -(LED_VR - 0.05)) {
      warnings.push(`${d.ref} is reverse-biased at ${fmtV(-d.volts)} — LEDs fail past ≈5 V reverse. Flip it or add protection.`);
    }
  }

  return { ok: true, nodes, sources, devices, warnings };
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
