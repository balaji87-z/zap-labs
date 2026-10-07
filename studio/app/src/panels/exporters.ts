// Export builders (P9a, spec §9.6): pure helpers the Export dialog assembles
// downloads from, kept unit-testable. Real formats per the plan: the native
// design JSON, the connectivity netlist (reuses canvas/sim netlistOf) and the
// BOM CSV (reuses canvas/bom csvOf); fabrication formats (Gerber/PnP/IPC-2581/
// STEP/STL) stay disabled with reasons until the fab package ships. The
// pre-export checklist is DERIVED from the design only — it never invents a
// result.
import type { Design } from '../canvas/model.ts';
import { bomGroups, missingGroups } from '../canvas/bom.ts';

// Same slug shape as sim.ts / bom.ts filenames (kept tiny + local on purpose).
const slug = (s: string): string =>
  String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ── Native design JSON ──────────────────────────────────────────────────────

export interface DesignExport {
  format: 'zaplabs-design';
  version: 1;
  name: string;
  revision: number;
  exportedAt: string;
  design: Design;
}

export function designExport(
  name: string,
  revision: number,
  design: Design,
  exportedAt = new Date().toISOString(),
): DesignExport {
  return { format: 'zaplabs-design', version: 1, name, revision, exportedAt, design };
}

export const designFilename = (projectName: string): string =>
  `${slug(projectName) || 'board'}.zaplabs.json`;

// ── Pre-export checklist (derived only) ─────────────────────────────────────

export type CheckLevel = 'ok' | 'warn' | 'fail';
export interface ExportCheck { key: string; level: CheckLevel; text: string; }

export function exportChecklist(design: Design | undefined, refs: Map<string, string>): ExportCheck[] {
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  const nets = Array.isArray(design?.nets) ? design!.nets! : [];
  const out: ExportCheck[] = [];
  out.push(comps.length
    ? { key: 'parts', level: 'ok', text: `${comps.length} component${comps.length === 1 ? '' : 's'} on the board` }
    : { key: 'parts', level: 'fail', text: 'The board is empty — place components before exporting' });
  if (!comps.length) return out;   // the rest would just echo the empty board
  out.push(nets.length
    ? { key: 'nets', level: 'ok', text: `${nets.length} net${nets.length === 1 ? '' : 's'} resolve into the netlist` }
    : { key: 'nets', level: 'warn', text: 'No nets yet — the netlist export will list the parts only' });
  const missing = missingGroups(bomGroups(design, refs)).length;
  out.push(missing
    ? { key: 'mpn', level: 'warn', text: `${missing} part group${missing === 1 ? '' : 's'} ${missing === 1 ? 'lacks' : 'lack'} an MPN — those BOM columns will be blank` }
    : { key: 'mpn', level: 'ok', text: 'Every BOM row has an MPN' });
  return out;
}

// A failed check gates the downloads (an empty design exports nothing real).
export const exportBlocked = (checks: ExportCheck[]): boolean =>
  checks.some((c) => c.level === 'fail');

// ── Fabrication formats (listed, disabled with reasons — §9.6 honest scope) ──

export const FAB_FORMATS: { key: string; label: string; reason: string }[] = [
  { key: 'gerber', label: 'Gerber (RS-274X)', reason: 'Fabrication packages are planned — this release exports the native design, netlist and BOM.' },
  { key: 'pnp', label: 'Pick & place (CSV)', reason: 'Centroid export ships with the fabrication package — the BOM CSV above has the placements it covers today.' },
  { key: 'ipc2581', label: 'IPC-2581', reason: 'IPC-2581 ships with the fabrication package — the native design JSON carries the same data meanwhile.' },
  { key: 'step', label: 'STEP (3D board)', reason: '3D model export is planned — the 3D tab gives a live preview today.' },
  { key: 'stl', label: 'STL (3D print)', reason: '3D model export is planned — the 3D tab gives a live preview today.' },
];
