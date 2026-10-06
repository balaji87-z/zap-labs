// Design rules (P7d, spec §10.7): fabricator minimums plus selector rules
// that cascade — global minimum → matching selector rows (later rows win) →
// the object's own value, with !important outranking the object too. Pure
// functions only: parse selectors, match/count them against a design, walk
// the cascade chain for display (beaten values render struck through), and
// synthesise local check rows the Checks panel merges with the server's
// validations. Widths are millimetres. Type-only imports keep this file
// runnable under node --test type stripping (studio/app/tests/rules.test.mts).

import type { Design } from './model';
import type { ValidationRow } from '../api';

export type RuleProp = 'width' | 'clearance';

export interface RuleRow {
  id: string;
  sel: string;
  prop: RuleProp;
  mm: number;
  important?: boolean;
}

export interface ParsedSel { field: 'net' | 'netClass' | 'type'; op: '==' | '!='; value: string }

export interface RulesMeta {
  fab?: string;
  layers?: number;
  minTraceMm?: number;
  minClearanceMm?: number;
  minDrillMm?: number;
  rules?: RuleRow[];
}

export interface FabTemplate { id: string; label: string; minTraceMm: number; minClearanceMm: number; minDrillMm: number }

// Published standard-service specs (JLCPCB's two-layer cheapest tier and
// OSH Park's 2-layer service); editing any number switches the panel to a
// custom setup.
export const FAB_TEMPLATES: FabTemplate[] = [
  { id: 'jlcpcb', label: 'JLCPCB standard', minTraceMm: 0.127, minClearanceMm: 0.127, minDrillMm: 0.3 },
  { id: 'oshpark', label: 'OSH Park 2-layer', minTraceMm: 0.152, minClearanceMm: 0.152, minDrillMm: 0.33 },
];

// Sensible no-template starting point (typical prototype house floor).
export const DEFAULT_MIN_TRACE = 0.2;
export const DEFAULT_MIN_CLEARANCE = 0.2;
export const DEFAULT_MIN_DRILL = 0.3;

export const SEL_PLACEHOLDER = 'net == "VCC"';
export const SEL_SYNTAX = 'net == "VCC" · netClass == "HV" · type == "led" (double quotes, == or !=)';

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const pos = (v: unknown, fallback: number): number => num(v) ?? fallback;
export const fmtMm = (v: number): string => String(Math.round(v * 1000) / 1000);

export function rulesOf(design?: Design): RulesMeta {
  const m = design?.meta && (design.meta as { rules?: unknown }).rules;
  return m && typeof m === 'object' ? m as RulesMeta : {};
}
export const minTraceMm = (r: RulesMeta): number => pos(r.minTraceMm, DEFAULT_MIN_TRACE);
export const minClearanceMm = (r: RulesMeta): number => pos(r.minClearanceMm, DEFAULT_MIN_CLEARANCE);
export const minDrillMm = (r: RulesMeta): number => pos(r.minDrillMm, DEFAULT_MIN_DRILL);

/** `net == "VCC"` / `netClass != "HV"` / `type == "led"` — anything else is null. */
export function parseSelector(sel: string): ParsedSel | null {
  const m = /^\s*(net|netClass|type)\s*(==|!=)\s*"([^"]*)"\s*$/.exec(sel || '');
  if (!m || !m[3]) return null;
  return { field: m[1] as ParsedSel['field'], op: m[2] as ParsedSel['op'], value: m[3] };
}

interface Target { netName?: string; netClass?: string; type?: string }

/**
 * A selector only matches objects where its field actually applies and is
 * non-empty — an unclassed net has no class to compare, and wires have no
 * `type`, so those combinations never claim a match either way.
 */
export function selMatches(p: ParsedSel, t: Target): boolean {
  const raw = p.field === 'net' ? t.netName : p.field === 'netClass' ? t.netClass : t.type;
  if (raw === undefined || raw === null || raw === '') return false;
  const eq = raw === p.value;
  return p.op === '==' ? eq : !eq;
}

/** How many nets / wires / components the selector matches right now. */
export function matchCount(design: Design | undefined, p: ParsedSel): number {
  let n = 0;
  const nets = Array.isArray(design?.nets) ? design!.nets! : [];
  const wires = Array.isArray(design?.wires) ? design!.wires! : [];
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  for (const t of nets) {
    if (p.field === 'net' && selMatches(p, { netName: t.name })) n++;
    else if (p.field === 'netClass' && selMatches(p, { netClass: t.netClass })) n++;
  }
  if (p.field === 'net') for (const w of wires) if (selMatches(p, { netName: w.net })) n++;
  if (p.field === 'type') for (const c of comps) if (selMatches(p, { type: c.type })) n++;
  return n;
}

// ── Cascade ────────────────────────────────────────────────────────────────

export interface ChainStep { src: 'global' | 'rule' | 'object'; label: string; mm: number; beaten: boolean }

export interface ChainTarget {
  ownWidth?: string;        // the object's own width field
  ownWidthLabel?: string;   // 'trace' / 'net …' for the display chip
  netName?: string;         // context a selector can match against
  netClass?: string;
}

/**
 * The full precedence walk for an object's width, oldest → newest:
 * global minimum → non-important matching rows in order (later wins) →
 * the object's own value → !important matches (last one wins). Every step
 * that got superseded carries `beaten: true` — the UI strikes those through.
 */
export function widthChain(design: Design | undefined, t: ChainTarget): ChainStep[] {
  const r = rulesOf(design);
  const steps: ChainStep[] = [];
  let cur: ChainStep = {
    src: 'global',
    label: r.fab ? `global minimum · ${r.fab}` : 'global minimum',
    mm: minTraceMm(r),
    beaten: false,
  };
  steps.push(cur);
  const apply = (next: Omit<ChainStep, 'beaten'>) => {
    cur.beaten = true;
    cur = { ...next, beaten: false };
    steps.push(cur);
  };
  const rows = Array.isArray(r.rules) ? r.rules : [];
  const valid = rows.map((row) => ({ row, p: parseSelector(row.sel) }))
    .filter((x): x is { row: RuleRow; p: ParsedSel } => !!x.p && num(x.row.mm) !== null);
  const matches = (x: { row: RuleRow; p: ParsedSel }) =>
    selMatches(x.p, { netName: t.netName, netClass: t.netClass });

  for (const x of valid) if (x.row.prop === 'width' && !x.row.important && matches(x)) {
    apply({ src: 'rule', label: `rule ${x.row.sel}`, mm: num(x.row.mm)! });
  }
  if (t.ownWidth) {
    const own = num(t.ownWidth);
    if (own !== null) apply({ src: 'object', label: `${t.ownWidthLabel || 'object'} value`, mm: own });
  }
  for (const x of valid) if (x.row.prop === 'width' && x.row.important && matches(x)) {
    apply({ src: 'rule', label: `rule ${x.row.sel} !important`, mm: num(x.row.mm)! });
  }
  return steps;
}

/**
 * Effective value for a rule row's prop from rows [0, index) — what this row
 * supersedes. Takes the (possibly still-local) meta so the dialog previews
 * unsaved template edits against their own floor.
 */
export function effectiveBefore(meta: RulesMeta, rows: RuleRow[], index: number, prop: RuleProp): number {
  let v = prop === 'width' ? minTraceMm(meta) : minClearanceMm(meta);
  for (let i = 0; i < index && i < rows.length; i++) {
    const row = rows[i];
    if (row.prop !== prop || row.important || !parseSelector(row.sel)) continue;
    const mm = num(row.mm);
    if (mm !== null) v = mm;
  }
  return v;
}

// ── Local check rows (merged with the server's validations) ────────────────

/**
 * Client-side findings the server can't see (it doesn't read meta.rules):
 * traces whose effective width — the cascade's winning value — lands under
 * the global minimum, selector rows that undercut the very minimum they
 * undercut the very minimum they inherit from, and selectors matching
 * nothing. Messages are deterministic so waivers (checkKey = category|message)
 * stay stable across edits.
 */
export function ruleChecks(design?: Design): ValidationRow[] {
  const r = rulesOf(design);
  const out: ValidationRow[] = [];
  const seen = new Set<string>();
  const push = (row: ValidationRow) => {
    const k = `${row.severity}|${row.message}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(row);
  };
  const mt = minTraceMm(r);
  const mc = minClearanceMm(r);
  const fabNote = r.fab ? ` (${r.fab})` : '';

  const wires = Array.isArray(design?.wires) ? design!.wires! : [];
  const nets = Array.isArray(design?.nets) ? design!.nets! : [];
  for (const w of wires) {
    if (num(w.width) === null) continue;   // only traces that state a width
    // Flag the *effective* value from the cascade: an !important rule that
    // lifts the trace above the floor clears it, while a matching rule that
    // lands under the floor reports on its own row below instead.
    const net = nets.find((n) => n.name === w.net);
    const chain = widthChain(design, { ownWidth: w.width, netName: net?.name ?? w.net, netClass: net?.netClass });
    const eff = chain[chain.length - 1];
    if (eff.src !== 'object' || eff.mm >= mt) continue;
    push({
      id: `rule-trace-${w.id}`,
      severity: 'warning',
      category: 'rules',
      message: `Trace${w.net ? ` on ${w.net}` : ''} is ${fmtMm(eff.mm)} mm — under the ${fmtMm(mt)} mm minimum${fabNote}`,
    });
  }

  const rows = Array.isArray(r.rules) ? r.rules : [];
  rows.forEach((row, i) => {
    const p = parseSelector(row.sel);
    if (!p) return;                    // invalid rows are blocked at save time
    const mm = num(row.mm);
    const floor = row.prop === 'width' ? mt : mc;
    if (mm !== null && mm < floor) {
      push({
        id: `rule-under-${row.id || i}`,
        severity: 'warning',
        category: 'rules',
        message: `Rule "${row.sel}" ${row.prop} ${fmtMm(mm)} mm is under the ${fmtMm(floor)} mm minimum${fabNote}`,
      });
    } else if (matchCount(design, p) === 0) {
      push({
        id: `rule-empty-${row.id || i}`,
        severity: 'info',
        category: 'rules',
        message: `Rule "${row.sel}" matches nothing on this board`,
      });
    }
  });
  return out;
}

/** null in → null out (checks still loading); otherwise server rows + local rule rows. */
export function mergeChecks(design: Design | undefined, server: ValidationRow[] | null): ValidationRow[] | null {
  if (server === null) return null;
  return [...server, ...ruleChecks(design)];
}
