// Realistic breadboard art builders (P11, plan §3.15): every builder returns
// plain SVG geometry in HOLE UNITS (1 hole pitch = 1 unit) — the stage scales
// and positions, the builders never invent connectivity. Colours are
// ZapLabs' own; the resistor's bands come from partdefs' value parsing.
import type { BreadKind } from './partdefs.ts';
import { resistorBands, ledDomeColor } from './partdefs.ts';

export type Pt = { x: number; y: number };

// ── Board geometry ──────────────────────────────────────────────────────────

export interface BreadGeo {
  pitch: number;         // hole spacing in SVG units
  cols: number;          // numbered columns
  rowsTop: number[];     // a–e hole rows (y)
  rowsBottom: number[];  // f–j hole rows (y)
  railTopY: number;      // the + rail's hole row
  railBottomY: number;   // the − rail's hole row
  originX: number;       // first column's x
  originY: number;       // row a's y
  boardX: number;        // the substrate's top-left corner…
  boardY: number;
  boardW: number;        // …and its size: the holes plus an even margin
  boardH: number;
}

/** Board geometry for `cols` numbered columns: rails outside the rows, the
    centre channel between e and f. */
export function breadGeo(cols: number): BreadGeo {
  const pitch = 10;
  const rowsTop = [0, 1, 2, 3, 4].map((i) => i * pitch);
  const rowsBottom = [0, 1, 2, 3, 4].map((i) => (i + 6) * pitch);
  return {
    pitch,
    cols,
    rowsTop,
    rowsBottom,
    railTopY: -2.5 * pitch,
    railBottomY: 11.5 * pitch,
    originX: 0,
    originY: 0,
    // The substrate hugs the hole field: 2.2 pitches of margin left and right
    // of the columns, and from above the column numbers (5.5 px type on a
    // baseline 6 above the + rail) to just below the − rail's stripe.
    // Everything that draws or fits the board reads these.
    boardX: -2.2 * pitch,
    boardY: -3.8 * pitch,
    boardW: (cols - 1) * pitch + 4.4 * pitch,
    boardH: 16 * pitch,
  };
}

// ── §3 realistic part art (hole units, centred on the part's origin) ────────

export interface BandMark { x: number; color: string }
export interface ArtBase { w: number; h: number }

/** Axial resistor: beige body with the value's own colour bands + leads. */
export function resistorArt(value: string | undefined): {
  base: ArtBase; body: { x: number; y: number; w: number; h: number; rx: number };
  bands: BandMark[]; lead: { x1: number; y1: number; x2: number; y2: number };
} {
  const bands = resistorBands(value);
  const w = 7, h = 3.4;
  const xs = [-w * 0.22, -w * 0.06, w * 0.1, w * 0.28];
  return {
    base: { w: w + 6, h: h + 2 },
    body: { x: -w / 2, y: -h / 2, w, h, rx: 1.5 },
    bands: (bands || []).map((color, i) => ({ x: xs[i], color })),
    lead: { x1: -w / 2 - 3, y1: 0, x2: w / 2 + 3, y2: 0 },
  };
}

/** LED dome (top view: the physical round lens) + legs. */
export function ledArt(value: string | undefined, name: string): {
  base: ArtBase; dome: { cx: number; cy: number; r: number }; color: string;
  legs: Array<{ x1: number; y1: number; x2: number; y2: number }>;
} {
  return {
    base: { w: 10, h: 10 },
    dome: { cx: 0, cy: 0, r: 4 },
    color: ledDomeColor(value, name),
    legs: [
      { x1: -1.8, y1: 3, x2: -1.8, y2: 6.5 },
      { x1: 1.8, y1: 3, x2: 1.8, y2: 6.5 },
    ],
  };
}

/** Capacitor: an electrolytic can (polarity stripe + minus marks) for ≥1 µF,
    a ceramic disc otherwise. */
export function capArt(kind: 'electrolytic' | 'ceramic'): {
  base: ArtBase; can: { cx: number; cy: number; r: number } | null;
  disc: { cx: number; cy: number; rx: number; ry: number } | null; stripe: number;
} {
  if (kind === 'electrolytic') {
    return { base: { w: 10, h: 10 }, can: { cx: 0, cy: 0, r: 4.4 }, disc: null, stripe: -4.4 };
  }
  return { base: { w: 9, h: 7 }, can: null, disc: { cx: 0, cy: 0, rx: 3.6, ry: 2.6 }, stripe: 0 };
}

/** Tactile push button: square base + round cap. */
export function buttonArt(): {
  base: ArtBase; body: { x: number; y: number; w: number; h: number; rx: number }; cap: { cx: number; cy: number; r: number };
} {
  return {
    base: { w: 10, h: 10 },
    body: { x: -3.6, y: -3.6, w: 7.2, h: 7.2, rx: 0.8 },
    cap: { cx: 0, cy: 0, r: 2.2 },
  };
}

/** DIP-style body for ICs/sensors: a dark slab with a pin-1 notch. */
export function icArt(pinCount: number): {
  base: ArtBase; body: { x: number; y: number; w: number; h: number; rx: number }; notch: { cx: number; cy: number; r: number };
} {
  const h = 6.4;
  const w = Math.max(9, pinCount * 2.2);
  return {
    base: { w: w + 2, h: h + 2 },
    body: { x: -w / 2, y: -h / 2, w, h, rx: 1 },
    notch: { cx: -w / 2 + 1.6, cy: 0, r: 0.9 },
  };
}

/** Rail tag for the supply (a red-striped connector) / ground (black). */
export function railTagArt(color: string): { base: ArtBase; tag: { x: number; y: number; w: number; h: number; rx: number }; color: string } {
  return { base: { w: 12, h: 6 }, tag: { x: -5, y: -2.4, w: 10, h: 4.8, rx: 1 }, color };
}

// ── §3.15 placement ─────────────────────────────────────────────────────────

export interface PartPlace {
  id: string;
  kind: BreadKind;
  x: number;               // the part's origin (hole units)
  y: number;
  pinHoles: Record<string, Pt>;   // pinId → the hole its lead sits in
  w: number;
  h: number;
}

const PINLESS = 'PINLESS';

/** Deterministic breadboard placement from the design's own order: 2-pin
    parts straddle the centre channel column by column (the way every
    breadboard photo reads), ICs sit DIP-style with their pins down the e/f
    rows, the supply tags the + rail and ground the − rail. */
export function placeParts(
  comps: Array<{ id: string; type?: string; name?: string; value?: string }>,
  kindOfFn: (c: { type?: string; name?: string; value?: string }) => BreadKind,
  pinsByComp: Map<string, string[]>,
): PartPlace[] {
  const geo = breadGeo(Math.max(10, comps.length + 2));
  const out: PartPlace[] = [];
  let col = 0;
  let icCol = 2;   // ICs start past the first couple of discrete columns
  for (const c of comps) {
    const kind = kindOfFn(c);
    const pins = (pinsByComp.get(c.id) || []).filter(Boolean);
    const place = (x: number, y: number, holes: Record<string, Pt>, w: number, h: number): PartPlace =>
      ({ id: c.id, kind, x, y, pinHoles: holes, w, h });

    if (kind === 'supply') {
      out.push(place(geo.originX + 1 * geo.pitch, geo.railTopY, pinHolesFor(pins, geo.originX + 1 * geo.pitch, geo.railTopY, geo), 12, 6));
      continue;
    }
    if (kind === 'gnd') {
      out.push(place(geo.originX + 1 * geo.pitch, geo.railBottomY, pinHolesFor(pins, geo.originX + 1 * geo.pitch, geo.railBottomY, geo), 12, 6));
      continue;
    }
    if (kind === 'ic' || pins.length > 2) {
      // DIP style: even-index pins down the e row, odd down the f row.
      const holes: Record<string, Pt> = {};
      pins.forEach((pn, i) => {
        const row = i % 2 === 0 ? geo.rowsTop[4] : geo.rowsBottom[0];
        holes[pn] = { x: geo.originX + (icCol + Math.floor(i / 2)) * geo.pitch, y: row };
      });
      holes[PINLESS] = { x: geo.originX + icCol * geo.pitch, y: geo.rowsTop[2] };
      const art = icArt(pins.length);
      out.push(place(geo.originX + icCol * geo.pitch + (art.base.w - 2 * geo.pitch) / 2, geo.rowsTop[2], holes, art.base.w, art.base.h));
      icCol += Math.max(2, Math.ceil(pins.length / 2)) + 1;
      col = Math.max(col, icCol);
      continue;
    }
    // 2-pin parts straddle the channel at the next free column.
    const holeA = { x: geo.originX + col * geo.pitch, y: geo.rowsTop[4] };
    const holeB = { x: geo.originX + col * geo.pitch, y: geo.rowsBottom[0] };
    const holes: Record<string, Pt> = {};
    if (pins[0]) holes[pins[0]] = holeA;
    if (pins[1]) holes[pins[1]] = holeB;
    if (pins.length < 2) holes[PINLESS] = holeA;
    out.push(place(holeA.x, (holeA.y + holeB.y) / 2, holes, 13, 12));
    col += 1;
  }
  return out;
}

function pinHolesFor(pins: string[], x: number, y: number, geo: BreadGeo): Record<string, Pt> {
  const holes: Record<string, Pt> = {};
  if (!pins.length) { holes[PINLESS] = { x, y }; return holes; }
  pins.forEach((pn, i) => { holes[pn] = { x: x + i * geo.pitch * 0.9, y }; });
  return holes;
}

export { PINLESS };

/** A jumper wire between two holes: a smooth arc that lifts off the board
    (the way a real jumper bends). */
export function strandPath(a: Pt, b: Pt): string {
  const lift = 2.6;
  const c1 = { x: a.x, y: a.y < b.y ? a.y - lift : a.y + lift };
  const c2 = { x: b.x, y: b.y < a.y ? b.y - lift : b.y + lift };
  return `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`;
}

/** Net strand colours: red for the supply rail, black for ground, a warm
    ZapLabs palette for the rest (cycled by net order). */
export const STRAND_COLORS = ['#C2410C', '#3C6EA8', '#5A8A3C', '#E8C23A', '#7A5AC2', '#E08A2E', '#2B2420', '#9A9A9A'];
export function strandColor(netName: string, index: number): string {
  const n = String(netName || '').toLowerCase();
  if (/^(vcc|vdd|vin|3v3|3\.3v|5v|\+)$/.test(n)) return '#C0392B';
  if (/^(gnd|ground|vss|0v|−|-)$/.test(n)) return '#2B2420';
  return STRAND_COLORS[index % STRAND_COLORS.length];
}
