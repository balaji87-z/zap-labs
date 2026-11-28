// Silkscreen strokes (P18): each part's outline, its pin-1 dot and its
// designator, as line segments and dots in board coordinates. The PCB view
// draws these and the Gerber legend file plots these, so the print on the
// board is the print on the screen.
//
// Each part prints on its own side. Everything here is in the board's one
// frame, seen from above, so a bottom part's designator is lettered mirrored
// left to right: it reads the right way round once the board is turned over.
//
// The designator is lettered in a small built-in stroke font (capitals,
// digits, a few marks) because a Gerber has no text: letters must be drawn.

import type { Board, BoardPart, Side } from './pcb.ts';
import { partAreas } from './pcb.ts';

export const SILK_WIDTH = 0.15;      // pen width, mm
export const TEXT_HEIGHT = 1.0;
export const PIN1_DOT = 0.5;
const TEXT_GAP = 0.45;               // courtyard to the text's baseline
const DOT_GAP = 0.5;                 // courtyard to the dot's centre

// Glyphs on a 4 × 6 grid, baseline at y = 0, y up. Each string is one
// polyline; each pair of digits is a point (x then y).
const GLYPHS: Record<string, string[]> = {
  0: ['10 30 41 45 36 16 05 01 10', '01 45'],
  1: ['15 26 20', '10 30'],
  2: ['05 16 36 45 44 00 40'],
  3: ['05 16 36 45 44 33 42 41 30 10 01', '23 33'],
  4: ['30 36 02 42'],
  5: ['46 06 03 33 42 41 30 10 01'],
  6: ['36 16 05 01 10 30 41 42 33 03'],
  7: ['06 46 10'],
  8: ['13 04 05 16 36 45 44 33 13 02 01 10 30 41 42 33'],
  9: ['10 30 41 45 36 16 05 04 13 43'],
  A: ['00 04 26 44 40', '02 42'],
  B: ['00 06 36 45 44 33 03', '33 42 41 30 00'],
  C: ['45 36 16 05 01 10 30 41'],
  D: ['00 06 26 44 42 20 00'],
  E: ['40 00 06 46', '03 33'],
  F: ['00 06 46', '03 33'],
  G: ['45 36 16 05 01 10 30 41 43 23'],
  H: ['00 06', '40 46', '03 43'],
  I: ['10 30', '20 26', '16 36'],
  J: ['01 10 30 41 46'],
  K: ['00 06', '46 03 40'],
  L: ['06 00 40'],
  M: ['00 06 23 46 40'],
  N: ['00 06 40 46'],
  O: ['10 30 41 45 36 16 05 01 10'],
  P: ['00 06 36 45 44 33 03'],
  Q: ['10 30 41 45 36 16 05 01 10', '22 40'],
  R: ['00 06 36 45 44 33 03', '23 40'],
  S: ['45 36 16 05 04 13 33 42 41 30 10 01'],
  T: ['06 46', '20 26'],
  U: ['06 01 10 30 41 46'],
  V: ['06 20 46'],
  W: ['06 10 23 30 46'],
  X: ['00 46', '06 40'],
  Y: ['06 23 46', '23 20'],
  Z: ['06 46 00 40'],
  '-': ['13 33'],
  '+': ['13 33', '21 25'],
  _: ['00 40'],
};
const CELL = 6;        // glyph grid units per text height
const ADVANCE = 6;     // 4 wide plus 2 of space

export type Seg = [number, number, number, number];

/**
 * Text as strokes, centred on cx, baseline at y (board coordinates, y down).
 * `mirrored` letters it right to left with each glyph reversed, which is how
 * print on the bottom of the board looks from above.
 */
export function textStrokes(text: string, cx: number, baseline: number, height = TEXT_HEIGHT, mirrored = false): Seg[] {
  const u = height / CELL;
  const chars = [...text.toUpperCase()];
  const width = (chars.length * ADVANCE - 2) * u;
  const out: Seg[] = [];
  chars.forEach((ch, i) => {
    const x0 = cx - width / 2 + i * ADVANCE * u;
    for (const line of GLYPHS[ch] || []) {
      const pts = line.split(' ').map((p) => [x0 + Number(p[0]) * u, baseline - Number(p[1]) * u]);
      for (let k = 1; k < pts.length; k++) out.push([pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]]);
    }
  });
  if (mirrored) return out.map(([x1, y1, x2, y2]): Seg => [2 * cx - x1, y1, 2 * cx - x2, y2]);
  return out;
}

/** Characters the font cannot draw; a designator made only of these prints nothing. */
export const undrawable = (text: string): string[] => [...text.toUpperCase()].filter((ch) => ch !== ' ' && !GLYPHS[ch]);

export interface Silk {
  lines: Seg[];
  dots: Array<{ x: number; y: number; d: number }>;
  width: number;
}

/**
 * One part's print, on the side the part is on: its courtyard outline (each
 * header row of a module pattern), the pin-1 dot beside pad 1, the designator
 * above, mirrored for a bottom part.
 */
export function partSilk(board: Board, part: BoardPart): Silk & { outline: number } {
  const b = part.box;
  const areas = partAreas(part);
  const lines: Seg[] = areas.flatMap((a): Seg[] => [[a.minX, a.minY, a.maxX, a.minY], [a.maxX, a.minY, a.maxX, a.maxY], [a.maxX, a.maxY, a.minX, a.maxY], [a.minX, a.maxY, a.minX, a.minY]]);
  const dots: Silk['dots'] = [];
  const pad1 = board.pads[part.pads[0]];
  if (pad1) {
    // Beside the outline pad 1 is in, on the side pad 1 is nearer to.
    const a = areas.find((r) => pad1.x >= r.minX && pad1.x <= r.maxX && pad1.y >= r.minY && pad1.y <= r.maxY) || b;
    const mid = areas.length > 1 ? (a.minX + a.maxX) / 2 : part.x;
    dots.push({ x: pad1.x > mid + 1e-6 ? a.maxX + DOT_GAP : a.minX - DOT_GAP, y: pad1.y, d: PIN1_DOT });
  }
  const outline = lines.length;      // the strokes before this are the outline, the rest the designator
  lines.push(...textStrokes(part.ref, part.x, b.minY - TEXT_GAP, TEXT_HEIGHT, part.side === 'bottom'));
  return { lines, dots, width: SILK_WIDTH, outline };
}

/** The print of one side of the board. */
export function silkOf(board: Board, side: Side = 'top'): Silk {
  const each = board.parts.filter((part) => (part.side === 'bottom') === (side === 'bottom')).map((part) => partSilk(board, part));
  return { lines: each.flatMap((s) => s.lines), dots: each.flatMap((s) => s.dots), width: SILK_WIDTH };
}
