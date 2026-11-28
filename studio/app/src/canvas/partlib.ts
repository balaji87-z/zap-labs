// P13 — the part library: measurements of real parts, kept across boards.
// A recording says what one LED or capacitor on one board is
// (characterise.ts); the library keeps those results by KIND of part, so the
// next board that uses the same part can start from what was measured rather
// than from the datasheet nominal.
//
// A part is identified by its manufacturer part number when it has one, and
// otherwise by what the design says it is ("LED red THT", "capacitor 10µF
// 0805"). A part the design says nothing about cannot be recognised again and
// is not stored. Pure: the browser storage lives in probelink.ts.
import type { CComp, Design } from './model.ts';
import { measuredModel, measuredValue, parseValue, parseVolts, roleOf } from './solver.ts';
import { engValue, fmtEng } from './characterise.ts';
import type { Finding } from './characterise.ts';

export const LIBRARY_FORMAT = 'zaplabs-part-library/1';
const MAX_ENTRIES = 200;
const MAX_SAMPLES = 12;      // per part: the newest are kept

export interface LibSample {
  boardId: string;
  board: string;        // the board's name when it was measured
  ref: string;          // the part's reference on that board
  partId: string;
  at: string;           // ISO 8601
  value: number;        // volts at the reference current, or farads
  plusMinus: number;    // same unit
}

export interface LibEntry {
  key: string;
  label: string;                         // "LED red THT", "LTL-307EE"
  quantity: 'forward-voltage' | 'capacitance';
  samples: LibSample[];
}

export interface PartLibrary { format: typeof LIBRARY_FORMAT; entries: LibEntry[] }

export const emptyLibrary = (): PartLibrary => ({ format: LIBRARY_FORMAT, entries: [] });

const clean = (s: string | undefined) => String(s || '').trim().replace(/\s+/g, ' ');

/** What makes two placed parts "the same part", or null when the design does not say enough. */
export function partKey(c: CComp): { key: string; label: string; quantity: LibEntry['quantity'] } | null {
  const role = roleOf(c);
  if (role !== 'led' && role !== 'diode' && role !== 'capacitor') return null;
  const quantity = role === 'capacitor' ? 'capacitance' : 'forward-voltage';
  const mpn = clean(c.partNumber);
  if (mpn) return { key: `mpn:${mpn.toLowerCase()}`, label: mpn, quantity };
  const fp = clean(c.footprint);
  if (role === 'capacitor') {
    const farads = parseValue(c.value);
    if (!Number.isFinite(farads) || farads <= 0) return null;
    const text = engValue(farads, 'F');
    return { key: `capacitor:${text}:${fp.toLowerCase()}`, label: `Capacitor ${text}${fp ? ` ${fp}` : ''}`, quantity };
  }
  // an LED or diode is told apart by what its value says besides a voltage: "red", "1N4148"
  const what = clean(String(c.value || '').replace(/[+-]?\d+(?:\.\d+)?\s*v\b/gi, ''));
  if (!what) return null;
  const noun = role === 'led' ? 'LED' : 'Diode';
  return { key: `${role}:${what.toLowerCase()}:${fp.toLowerCase()}`, label: `${noun} ${what}${fp ? ` ${fp}` : ''}`, quantity };
}

export interface LibMeta { boardId: string; board: string; at: string }

/**
 * Adds what a recording measured. One sample per placed part per board: a
 * part measured again replaces its earlier sample rather than counting twice.
 */
export function addMeasurements(
  lib: PartLibrary, findings: Finding[], design: Design, refs: Map<string, string>, meta: LibMeta,
): { lib: PartLibrary; added: number; skipped: string[] } {
  const comp = new Map((design.components || []).filter(Boolean).map((c) => [c.id, c]));
  const entries = lib.entries.map((e) => ({ ...e, samples: [...e.samples] }));
  let added = 0;
  const skipped: string[] = [];
  for (const f of findings) {
    const m = f.measured;
    if (!m || (m.kind !== 'junction' && m.kind !== 'rc')) continue;
    const c = comp.get(f.partIds[0]);
    if (!c) continue;
    const ref = refs.get(c.id) || c.name || c.id;
    const id = partKey(c);
    if (!id) { skipped.push(ref); continue; }
    const sample: LibSample = {
      boardId: meta.boardId, board: meta.board, ref, partId: c.id, at: meta.at,
      value: m.kind === 'junction' ? m.vf : m.farads,
      plusMinus: m.kind === 'junction' ? m.plusMinus : m.farads * m.uncertainty,
    };
    let entry = entries.find((e) => e.key === id.key);
    if (!entry) {
      entry = { key: id.key, label: id.label, quantity: id.quantity, samples: [] };
      entries.push(entry);
    }
    entry.samples = [...entry.samples.filter((s) => !(s.boardId === sample.boardId && s.partId === sample.partId)), sample].slice(-MAX_SAMPLES);
    added++;
  }
  entries.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { lib: { format: LIBRARY_FORMAT, entries: entries.slice(0, MAX_ENTRIES) }, added, skipped };
}

export interface EntryValue {
  value: number;
  spread: number;       // half the range over the samples; one sample: its own ±
  n: number;
  boards: number;
  text: string;         // "3.01 V", "8.2 µF"
  model: string;        // the simModel text that puts it to use
}

export function entryValue(e: LibEntry): EntryValue {
  const vs = e.samples.map((s) => s.value);
  const value = vs.reduce((a, b) => a + b, 0) / Math.max(1, vs.length);
  const spread = vs.length > 1 ? (Math.max(...vs) - Math.min(...vs)) / 2 : (e.samples[0]?.plusMinus ?? 0);
  const volts = e.quantity === 'forward-voltage';
  return {
    value, spread, n: vs.length, boards: new Set(e.samples.map((s) => s.boardId)).size,
    text: volts ? `${value.toFixed(2)} V` : fmtEng(value, 'F'),
    model: measuredModel(volts ? `${value.toFixed(2)}V` : engValue(value, 'F')),
  };
}

export interface LibMatch {
  entry: LibEntry;
  value: EntryValue;
  /** Parts on this board the entry describes that have no simulation model yet. */
  open: Array<{ id: string; ref: string }>;
  /** Parts on this board that already use it. */
  using: string[];
}

/** A measured model already in use that says the same thing as the library value. */
function sameAsLibrary(c: CComp, e: LibEntry, v: EntryValue): boolean {
  const used = measuredValue(c);
  if (used === null) return false;
  if (e.quantity === 'forward-voltage') return Math.abs((parseVolts(used) ?? NaN) - v.value) < 0.006;
  return Math.abs(parseValue(used) / v.value - 1) < 0.006;
}

/** Every library entry, with the parts of this board it applies to. */
export function libraryMatches(lib: PartLibrary, design: Design, refs: Map<string, string>): LibMatch[] {
  const byKey = new Map<string, CComp[]>();
  for (const c of (design.components || []).filter(Boolean)) {
    const id = partKey(c);
    if (id) byKey.set(id.key, [...(byKey.get(id.key) || []), c]);
  }
  const ref = (c: CComp) => refs.get(c.id) || c.name || c.id;
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  return lib.entries.map((entry) => {
    const value = entryValue(entry);
    const here = byKey.get(entry.key) || [];
    return {
      entry, value,
      // a part with a model of its own (its own measurement, or a linked one) keeps it
      open: here.filter((c) => !clean(c.simModel)).map((c) => ({ id: c.id, ref: ref(c) })).sort((a, b) => natural(a.ref, b.ref)),
      using: here.filter((c) => sameAsLibrary(c, entry, value)).map(ref).sort(natural),
    };
  });
}

export const removeEntry = (lib: PartLibrary, key: string): PartLibrary =>
  ({ format: LIBRARY_FORMAT, entries: lib.entries.filter((e) => e.key !== key) });

/** Reads a stored or imported library, keeping only what is well formed. Anything else yields an empty one. */
export function parseLibrary(raw: unknown): PartLibrary {
  let doc: unknown = raw;
  if (typeof raw === 'string') {
    try { doc = JSON.parse(raw); } catch { return emptyLibrary(); }
  }
  const d = doc as { format?: unknown; entries?: unknown };
  if (!d || d.format !== LIBRARY_FORMAT || !Array.isArray(d.entries)) return emptyLibrary();
  const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');
  const entries: LibEntry[] = [];
  for (const e of d.entries as Array<Record<string, unknown>>) {
    if (!e || typeof e.key !== 'string' || !e.key || !Array.isArray(e.samples)) continue;
    if (e.quantity !== 'forward-voltage' && e.quantity !== 'capacitance') continue;
    const [lo, hi] = e.quantity === 'forward-voltage' ? [0.1, 6] : [1e-13, 1];
    const samples: LibSample[] = [];
    for (const s of e.samples as Array<Record<string, unknown>>) {
      const value = Number(s?.value); const plusMinus = Number(s?.plusMinus);
      if (!s || !Number.isFinite(value) || value <= lo || value >= hi || !Number.isFinite(plusMinus) || plusMinus < 0) continue;
      samples.push({ boardId: str(s.boardId), board: str(s.board), ref: str(s.ref, 40), partId: str(s.partId), at: str(s.at, 40), value, plusMinus });
    }
    if (samples.length && !entries.some((x) => x.key === e.key)) {
      entries.push({ key: str(e.key, 200), label: str(e.label) || str(e.key), quantity: e.quantity, samples: samples.slice(-MAX_SAMPLES) });
    }
  }
  return { format: LIBRARY_FORMAT, entries: entries.slice(0, MAX_ENTRIES) };
}

/** Merges an imported library into this one: samples are joined per part, newest kept. */
export function mergeLibraries(mine: PartLibrary, theirs: PartLibrary): PartLibrary {
  const entries = mine.entries.map((e) => ({ ...e, samples: [...e.samples] }));
  for (const t of theirs.entries) {
    const e = entries.find((x) => x.key === t.key);
    if (!e) { entries.push({ ...t, samples: [...t.samples] }); continue; }
    if (e.quantity !== t.quantity) continue;
    const seen = new Set(e.samples.map((s) => `${s.boardId}|${s.partId}`));
    e.samples = [...e.samples, ...t.samples.filter((s) => !seen.has(`${s.boardId}|${s.partId}`))]
      .sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_SAMPLES);
  }
  entries.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { format: LIBRARY_FORMAT, entries: entries.slice(0, MAX_ENTRIES) };
}

export const libraryJson = (lib: PartLibrary): string => `${JSON.stringify(lib, null, 2)}\n`;

/** The design with the library's value in use for these parts (simModel only). */
export function withLibraryValue(design: Design, partIds: string[], model: string): Design {
  const ids = new Set(partIds);
  return { ...design, components: (design.components || []).map((c) => (c && ids.has(c.id) ? { ...c, simModel: model } : c)) };
}
