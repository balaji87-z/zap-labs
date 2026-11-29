// Editing the board's outline and its mounting holes (P26): what the PCB
// tab's Board control does to design.fab.outline and design.fab.holes, as
// pure functions. A handle is a point of the outline or a hole that can be
// picked and moved: the corners and edges of a rectangle, the centre and the
// rim of a circle, the corners of a polygon, the outline as a whole, each
// hole. Moving one gives the next outline; nothing here decides whether that
// outline may be stored (outline.ts says).

import type { Box, Pt } from './pcb.ts';
import type { StoredHole, StoredOutline } from './outline.ts';

export const EDIT_GRID = 0.5;          // mm: where a dragged handle comes to rest
export const NEW_HOLE_D = 3.2;         // mm: an added hole is M3 clearance, like the automatic ones

export interface Handle {
  id: string;                          // 'move', 'nw' … 'w', 'rim', 'v0' …, 'h0' …
  x: number;
  y: number;
  kind: 'move' | 'corner' | 'edge' | 'rim' | 'vertex' | 'hole';
  label: string;                       // "the top left corner", "corner 3 of 6", "hole 2, 3.2 mm"
}

const clean = (v: number): number => Math.round(v * 1000) / 1000 + 0;
const grid = (v: number): number => clean(Math.round(v / EDIT_GRID) * EDIT_GRID);
const mm = (v: number): string => String(clean(v));

export function boxOf(o: StoredOutline): Box {
  if (o.kind === 'rect') return { minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h };
  if (o.kind === 'circle') return { minX: o.cx - o.d / 2, minY: o.cy - o.d / 2, maxX: o.cx + o.d / 2, maxY: o.cy + o.d / 2 };
  const xs = o.pts.map((p) => p.x);
  const ys = o.pts.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** The outline of a kind that a board starts with when it had the box `b`: the box itself, the circle through its corners, or its four corners. */
export function startOutline(kind: StoredOutline['kind'], b: Box): StoredOutline {
  const w = clean(b.maxX - b.minX);
  const h = clean(b.maxY - b.minY);
  if (kind === 'rect') return { kind, x: clean(b.minX), y: clean(b.minY), w, h };
  if (kind === 'circle') return { kind, cx: clean((b.minX + b.maxX) / 2), cy: clean((b.minY + b.maxY) / 2), d: Math.ceil(Math.hypot(w, h) - 1e-9) };
  return { kind, pts: [{ x: clean(b.minX), y: clean(b.minY) }, { x: clean(b.maxX), y: clean(b.minY) }, { x: clean(b.maxX), y: clean(b.maxY) }, { x: clean(b.minX), y: clean(b.maxY) }] };
}

const RECT_HANDLES: Array<[string, number, number, string]> = [
  ['nw', 0, 0, 'the top left corner'], ['n', 0.5, 0, 'the top edge'], ['ne', 1, 0, 'the top right corner'], ['e', 1, 0.5, 'the right edge'],
  ['se', 1, 1, 'the bottom right corner'], ['s', 0.5, 1, 'the bottom edge'], ['sw', 0, 1, 'the bottom left corner'], ['w', 0, 0.5, 'the left edge'],
];

/** Every handle of an outline and its holes, in the order the keyboard goes through them. No outline: the holes only. */
export function handlesOf(o: StoredOutline | null, holes: StoredHole[]): Handle[] {
  const out: Handle[] = [];
  if (o) {
    const b = boxOf(o);
    out.push({ id: 'move', x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, kind: 'move', label: 'the whole outline' });
    if (o.kind === 'rect') {
      for (const [id, fx, fy, label] of RECT_HANDLES) out.push({ id, x: o.x + fx * o.w, y: o.y + fy * o.h, kind: id.length === 2 ? 'corner' : 'edge', label });
    } else if (o.kind === 'circle') {
      out.push({ id: 'rim', x: o.cx + o.d / 2, y: o.cy, kind: 'rim', label: 'the rim of the circle' });
    } else {
      o.pts.forEach((p, i) => out.push({ id: `v${i}`, x: p.x, y: p.y, kind: 'vertex', label: `corner ${i + 1} of ${o.pts.length}` }));
    }
  }
  holes.forEach((h, i) => out.push({ id: `h${i}`, x: h.x, y: h.y, kind: 'hole', label: `hole ${i + 1} of ${holes.length}, ${mm(h.d)} mm` }));
  return out;
}

/** Where the middle of each side of a polygon is: a press there adds a corner. */
export function midpointsOf(o: StoredOutline | null): Array<Pt & { after: number }> {
  if (!o || o.kind !== 'polygon') return [];
  return o.pts.map((p, i) => { const q = o.pts[(i + 1) % o.pts.length]; return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, after: i }; });
}

/**
 * The outline and the holes with the handle `id` moved by (dx, dy) from where
 * it was in `o` and `holes`. What is moved comes to rest on the 0.5 mm grid.
 * Moving the whole outline takes the holes along; an edge of a rectangle
 * moves along its own axis only; the rim of a circle changes its diameter.
 */
export function moveHandle(o: StoredOutline | null, holes: StoredHole[], id: string, dx: number, dy: number): { outline: StoredOutline | null; holes: StoredHole[] } {
  if (id[0] === 'h') {
    const i = Number(id.slice(1));
    return { outline: o, holes: holes.map((h, k) => (k === i ? { ...h, x: grid(h.x + dx), y: grid(h.y + dy) } : h)) };
  }
  if (!o) return { outline: o, holes };
  if (id === 'move') {
    // The outline keeps its shape: one shift, the same for everything, that puts its corner on the grid.
    const b = boxOf(o);
    const sx = grid(b.minX + dx) - b.minX;
    const sy = grid(b.minY + dy) - b.minY;
    const moved: StoredOutline = o.kind === 'rect' ? { ...o, x: clean(o.x + sx), y: clean(o.y + sy) }
      : o.kind === 'circle' ? { ...o, cx: clean(o.cx + sx), cy: clean(o.cy + sy) }
        : { ...o, pts: o.pts.map((p) => ({ x: clean(p.x + sx), y: clean(p.y + sy) })) };
    return { outline: moved, holes: holes.map((h) => ({ ...h, x: clean(h.x + sx), y: clean(h.y + sy) })) };
  }
  if (o.kind === 'rect') {
    let x0 = o.x;
    let y0 = o.y;
    let x1 = o.x + o.w;
    let y1 = o.y + o.h;
    if (id.includes('w')) x0 = grid(x0 + dx);
    if (id.includes('e')) x1 = grid(x1 + dx);
    if (id.includes('n')) y0 = grid(y0 + dy);
    if (id.includes('s')) y1 = grid(y1 + dy);
    return { outline: { ...o, x: clean(Math.min(x0, x1)), y: clean(Math.min(y0, y1)), w: clean(Math.abs(x1 - x0)), h: clean(Math.abs(y1 - y0)) }, holes };
  }
  if (o.kind === 'circle') {
    if (id !== 'rim') return { outline: o, holes };
    // The rim handle sits to the right of the centre; wherever it is taken, its distance from the centre is the radius.
    const r = Math.hypot(o.d / 2 + dx, dy);
    return { outline: { ...o, d: clean(2 * Math.round(r / EDIT_GRID) * EDIT_GRID) }, holes };
  }
  const i = Number(id.slice(1));
  return { outline: { ...o, pts: o.pts.map((p, k) => (k === i ? { x: grid(p.x + dx), y: grid(p.y + dy) } : p)) }, holes };
}

/** A polygon with a corner added in the middle of the side after corner `i`. */
export function addCorner(o: StoredOutline, i: number): StoredOutline {
  if (o.kind !== 'polygon') return o;
  const p = o.pts[i];
  const q = o.pts[(i + 1) % o.pts.length];
  const pts = [...o.pts.slice(0, i + 1), { x: clean((p.x + q.x) / 2), y: clean((p.y + q.y) / 2) }, ...o.pts.slice(i + 1)];
  return { ...o, pts };
}

/** A polygon without its corner `i`. */
export function removeCorner(o: StoredOutline, i: number): StoredOutline {
  return o.kind === 'polygon' ? { ...o, pts: o.pts.filter((_, k) => k !== i) } : o;
}

/** Where a new hole goes: the middle of the box, moved right in 5 mm steps until it is clear of the holes there are. */
export function newHole(b: Box, holes: StoredHole[]): StoredHole {
  let x = grid((b.minX + b.maxX) / 2);
  const y = grid((b.minY + b.maxY) / 2);
  while (holes.some((h) => Math.hypot(h.x - x, h.y - y) < (h.d + NEW_HOLE_D) / 2 + 1)) x = clean(x + 5);
  return { x, y, d: NEW_HOLE_D };
}

/** The outline in a few words with its numbers, for the status line and for a screen reader. */
export function outlineSize(o: StoredOutline | null): string {
  if (!o) return 'automatic: a rectangle round the parts';
  const round = o.kind !== 'circle' && o.r && o.r > 0 ? `, corners rounded to ${mm(o.r)} mm` : '';
  if (o.kind === 'rect') return `rectangle ${mm(o.w)} by ${mm(o.h)} mm${round}`;
  if (o.kind === 'circle') return `circle ${mm(o.d)} mm across`;
  return `polygon of ${o.pts.length} corners${round}`;
}
