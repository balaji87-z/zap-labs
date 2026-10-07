// Simulation solver (P9b, spec §10.14 beyond readiness): a modified-nodal-
// analysis DC operating point over the design's own nets. Types that carry
// real DC behaviour are solved — supplies clamp their net, grounds anchor the
// reference, resistors stamp conductance, capacitors are open and inductors
// short (warned). Everything else (ICs, sensors, LEDs, buttons…) BLOCKS the
// solve with a named list — the solver never invents a number. Pure +
// deterministic; type-only imports so node --test can run it directly.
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

// ── Part roles ──────────────────────────────────────────────────────────────

export type PartRole =
  | 'ground' | 'supply' | 'resistor' | 'capacitor' | 'inductor' | 'current'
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
  return 'unsupported';
}

// ── Solve ───────────────────────────────────────────────────────────────────

export interface NodeVolt { net: string; volts: number; }
export interface SourceCurrent { ref: string; amps: number; }

export type SolveResult =
  | { ok: true; nodes: NodeVolt[]; sources: SourceCurrent[]; warnings: string[] }
  | { ok: false; kind: 'empty' | 'unsupported' | 'no-ground' | 'singular'; reason: string; parts?: string[] };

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

  // members: componentId → nets this part connects to
  const memberOf = new Map<string, Set<string>>();
  for (const n of nets) for (const cn of Array.isArray(n.connections) ? n.connections : []) {
    if (!cn || !cn.componentId) continue;
    if (!memberOf.has(cn.componentId)) memberOf.set(cn.componentId, new Set());
    memberOf.get(cn.componentId)!.add(n.id);
  }

  // 1 ▸ classify; anything without DC behaviour blocks with its named refs
  const unsupported: string[] = [];
  const roles = comps.map((c) => ({ c, role: roleOf(c) }));
  for (const { c, role } of roles) if (role === 'unsupported') unsupported.push(`${refOf(c.id)} (${c.type || 'generic'})`);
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
  if (!inPlay.size) {
    return { ok: false, kind: 'empty', reason: 'Nothing drives the board — there is no supply or current path to solve.' };
  }
  if (!grounded.size) {
    return { ok: false, kind: 'no-ground', reason: 'No ground on the board — the solver needs a 0 V reference (place GND and wire it into the circuit).' };
  }

  // 4 ▸ deterministic node indexing (ground nets fold into node 0)
  const ordered = [...inPlay].sort((a, b) => (netName.get(a) || a).localeCompare(netName.get(b) || b, undefined, { numeric: true }));
  const idx = new Map<string, number>([['__gnd__', 0]]);
  let cursor = 1;
  for (const id of ordered) if (!grounded.has(id)) idx.set(id, cursor++);

  const nNodes = cursor - 1;
  const nSrc = vsrc.length;
  const size = nNodes + nSrc;
  const rows: Row[] = Array.from({ length: size }, () => ({ n: size, a: new Float64Array(size), b: 0 }));

  const vi = (id: string) => (grounded.has(id) ? 0 : idx.get(id)!);
  for (const e of res) {
    const A = vi(e.a), B = vi(e.b);
    if (A === B) continue;                 // both ends grounded (or same net)
    const ra = A ? rows[A - 1] : null, rb = B ? rows[B - 1] : null;
    if (ra) { ra.a[A - 1] += e.g; if (B) ra.a[B - 1] -= e.g; }
    if (rb) { rb.a[B - 1] += e.g; if (A) rb.a[A - 1] -= e.g; }
  }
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

  const x = size ? elim(rows) : new Float64Array(0);
  if (!x) {
    return {
      ok: false, kind: 'singular',
      reason: 'The circuit does not solve: a node floats without a path to ground, or two supplies fight over one net. Check the wiring, then re-run.',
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

  return { ok: true, nodes, sources, warnings };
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
