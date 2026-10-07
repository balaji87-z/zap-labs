// Simulation — basic (spec §10.14, P7f): the honest, derivable half of a
// simulator run — the analysis setup persisted with the board, per-part
// model coverage (a part either has a simModel link or it doesn't; nothing
// is invented), and a deterministic connectivity netlist drawn from the
// design's own nets/connections. No physics is solved here — the solver
// and waveform view ship later. Pure functions; type-only imports so
// node --test can run them (studio/app/tests/sim.test.mts).

import type { Design } from './model';

export type Analysis = 'DC' | 'AC' | 'Transient';
export const ANALYSES: Analysis[] = ['DC', 'AC', 'Transient'];
export const DEFAULT_ANALYSIS: Analysis = 'DC';
export const DEFAULT_TEMP = '27';

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

const slug = (s: string): string =>
  (s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The board's persisted setup, tolerating missing or junk meta. */
export function simSetup(design: Design | undefined): { analysis: Analysis; temp: string } {
  const s = design?.meta?.simulation || {};
  return {
    analysis: (ANALYSES as string[]).includes(s.analysis) ? s.analysis : DEFAULT_ANALYSIS,
    temp: s.temp === undefined || s.temp === null || s.temp === '' ? DEFAULT_TEMP : String(s.temp),
  };
}

// ── Model coverage ──────────────────────────────────────────────────────────

export interface SimPart {
  ref: string;
  id: string;
  type: string;
  value?: string;
  model?: string;
}

export interface Coverage {
  total: number;
  withModel: number;
  parts: SimPart[];         // natural refdes order
}

export function coverage(design: Design | undefined, refs: Map<string, string>): Coverage {
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  const parts: SimPart[] = comps.map((c) => ({
    ref: refs.get(c.id) || c.name || c.id,
    id: c.id,
    type: c.type,
    value: c.value,
    model: c.simModel || undefined,
  }));
  parts.sort((a, b) => natural(a.ref, b.ref));
  return { total: parts.length, withModel: parts.filter((p) => p.model).length, parts };
}

export const missingModels = (cov: Coverage): SimPart[] => cov.parts.filter((p) => !p.model);

/** Agent hand-off: link models for the parts that lack one, touch nothing else. */
export function fillSimPrompt(cov: Coverage): string {
  const lines = missingModels(cov).map((p) =>
    `- ${p.ref} ${p.type}${p.value ? ` ${p.value}` : ''}`);
  return `Link simulation models (the simModel field) for these parts:\n${lines.join('\n')}\nKeep every existing model, value and footprint unchanged.`;
}

// ── Netlist ─────────────────────────────────────────────────────────────────

/**
 * Deterministic connectivity netlist: a `comp` line per part (type, value,
 * footprint, model when linked) then a `net` line per net naming its
 * members as `Ref.pin`. Design order for nets, natural refdes for parts.
 */
export function netlistOf(design: Design | undefined, refs: Map<string, string>, project = 'board'): string {
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  const nets = Array.isArray(design?.nets) ? design!.nets! : [];
  const refOf = (id: string): string => {
    const c = comps.find((x) => x.id === id);
    return refs.get(id) || c?.name || id;
  };
  const sorted = [...comps].sort((a, b) => natural(refOf(a.id), refOf(b.id)));
  const lines: string[] = [
    `* ${project} — connectivity netlist (basic)`,
    `* ${comps.length} part${comps.length === 1 ? '' : 's'} · ${nets.length} net${nets.length === 1 ? '' : 's'}`,
  ];
  for (const c of sorted) {
    const bits = [c.type, c.value, c.footprint].filter(Boolean);
    lines.push(`comp ${refOf(c.id)}${bits.length ? ` ${bits.join(' ')}` : ''}${c.simModel ? ` model=${c.simModel}` : ''}`);
  }
  lines.push('');
  for (const n of nets) {
    const members = (Array.isArray(n.connections) ? n.connections : [])
      .map((cn) => `${refOf(cn.componentId)}.${cn.pinId}`);
    lines.push(`net ${n.name || n.id}${n.netClass ? ` (${n.netClass})` : ''}: ${members.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}

export const netlistFilename = (projectName: string): string =>
  `${slug(projectName) || 'board'}.net`;
