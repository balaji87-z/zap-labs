// Bill of materials (P7e, spec §10.12): honest grouping of a design's parts —
// same type + value + footprint + part number collapse into one line carrying
// its designators, parts without a part number surface as missing-MPN chips
// (never silently merged with a keyed group) — plus the CSV export and the
// distributor / alternates search URLs. Pure functions; type-only imports so
// node --test can run them (studio/app/tests/bom.test.mts). Queries are
// search links only — no price or stock is ever invented here.

import type { Design } from './model';

export interface BomGroup {
  key: string;
  refs: string[];            // designators in natural order (R2 before R10)
  qty: number;
  type: string;
  value?: string;
  footprint?: string;
  partNumber?: string;
  manufacturer?: string;
  missingMpn: boolean;
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Group the design's parts; `refs` maps component id → designator (refdesMap). */
export function bomGroups(design: Design | undefined, refs: Map<string, string>): BomGroup[] {
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  const byKey = new Map<string, BomGroup>();
  for (const c of comps) {
    const key = [c.type, c.value || '', c.footprint || '', c.partNumber || ''].join('|');
    let g = byKey.get(key);
    if (!g) {
      g = {
        key, refs: [], qty: 0, type: c.type,
        value: c.value, footprint: c.footprint,
        partNumber: c.partNumber, manufacturer: c.manufacturer,
        missingMpn: !c.partNumber,
      };
      byKey.set(key, g);
    }
    g.refs.push(refs.get(c.id) || c.name || c.id);
    g.qty += 1;
  }
  const out = [...byKey.values()];
  for (const g of out) g.refs.sort(natural);
  out.sort((a, b) => natural(a.refs[0] || '', b.refs[0] || ''));
  return out;
}

export const missingGroups = (groups: BomGroup[]): BomGroup[] => groups.filter((g) => g.missingMpn);

// ── CSV ─────────────────────────────────────────────────────────────────────

const esc = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CSV_HEADER = 'Refs,Qty,Type,Value,Footprint,MPN,Manufacturer';

/** RFC-4180-ish CSV: quoted only when needed, CRLF-free, one trailing newline. */
export function csvOf(groups: BomGroup[]): string {
  const rows = groups.map((g) =>
    [g.refs.join(' '), g.qty, g.type, g.value || '', g.footprint || '',
      g.partNumber || '', g.manufacturer || ''].map(esc).join(','));
  return rows.length ? `${CSV_HEADER}\n${rows.join('\n')}\n` : `${CSV_HEADER}\n`;
}

export const csvFilename = (projectName: string): string =>
  `${(projectName || 'board').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'board'}-bom.csv`;

// ── Distributor / alternates searches ───────────────────────────────────────

export type Distributor = 'lcsc' | 'digikey' | 'mouser' | 'findchips';

/** Search text: the part number when known, else type + value + footprint. */
export const bomQuery = (g: BomGroup): string =>
  (g.partNumber || [g.type, g.value, g.footprint].filter(Boolean).join(' ')).trim();

export function searchUrl(d: Distributor, query: string): string {
  const e = encodeURIComponent(query);
  switch (d) {
    case 'lcsc': return `https://www.lcsc.com/search?q=${e}`;
    case 'digikey': return `https://www.digikey.com/en/products/result?keywords=${e}`;
    case 'mouser': return `https://www.mouser.com/c/?q=${e}`;
    case 'findchips': return `https://www.findchips.com/search/${e}`;
  }
}

/** The agent hand-off: fill the missing part numbers without touching what's set. */
export function fixMpnPrompt(groups: BomGroup[]): string {
  const lines = missingGroups(groups).map((g) =>
    `- ${[g.type, g.value, g.footprint].filter(Boolean).join(' ')} (${g.refs.join(' ')})`);
  return `Fill in the missing MPN part numbers for these BOM groups:\n${lines.join('\n')}\nKeep every existing part number, value and footprint unchanged.`;
}
