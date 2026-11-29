// The board's edge (P26): the outline the user set, and the one closed path
// every consumer reads. Geometry only: no grid, no copper.
//
//   design.fab.outline = { kind: 'rect', x, y, w, h, r? }      top-left corner, size, corner radius
//                      | { kind: 'circle', cx, cy, d }
//                      | { kind: 'polygon', pts: [{ x, y }, …], r? }
//   design.fab.holes   = [{ x, y, d }, …]                      non-plated mounting holes
//
// Board coordinates: millimetres, x right, y DOWN, the frame design.pcb uses.
// No `outline` means the automatic rectangle round the parts; no `holes`
// means the holes that go with the outline (pcb.ts). An outline that cannot
// be a board is not used and the reason is kept: the board falls back to the
// automatic rectangle and says so.
//
// A Shape is one closed loop of straight edges and circular arcs, clockwise as
// drawn on screen. A corner radius rounds every corner of a rectangle or a
// polygon with an arc tangent to both sides: a convex corner bulges out, a
// corner that points into the board (the inside corner of an L) is rounded
// the other way. A circle is two half circles.

import type { Design } from './model';
import type { Box, Pt } from './pcb.ts';

export type StoredOutline =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r?: number }
  | { kind: 'circle'; cx: number; cy: number; d: number }
  | { kind: 'polygon'; pts: Pt[]; r?: number };

export interface StoredHole { x: number; y: number; d: number }

export interface LineEdge { t: 'line'; x0: number; y0: number; x1: number; y1: number }
/** An arc from (x0, y0) to (x1, y1) about (cx, cy). `cw`: clockwise as drawn on screen. `a0` is the angle of its start, `sweep` how far it turns. */
export interface ArcEdge {
  t: 'arc'; x0: number; y0: number; x1: number; y1: number; cx: number; cy: number; r: number; cw: boolean; a0: number; sweep: number;
  /** The arc cut at its highest and lowest points into pieces that only rise or only fall: for each, the y it starts at, the y it ends at, and +1 or -1 for the half of the circle it is on. */
  runs: number[];
}
export type Edge = LineEdge | ArcEdge;

export interface Shape {
  kind: 'auto' | 'rect' | 'circle' | 'polygon';
  edges: Edge[];
  box: Box;
  area: number;            // mm², exact for the lines and arcs
  plain: boolean;          // the loop is exactly the rectangle `box`
  text: string;            // "a rectangle 40 x 30 mm with 3 mm corners"
}

export const MIN_SIDE = 2;         // mm: the least width, height or diameter of a set outline
export const MAX_SIDE = 500;
export const MAX_CORNERS = 64;
export const MIN_EDGE = 0.5;       // mm: the shortest side of a polygon
export const MIN_HOLE = 0.5;       // mm: mounting hole diameters
export const MAX_HOLE = 20;
export const MAX_HOLES = 64;
export const FACET_TOLERANCE = 0.01;   // mm: how far inside its arc a flat side may lie
export const FACETS_A_TURN = 48;       // and never fewer flat sides than this to a full turn

const TAU = 2 * Math.PI;
const TINY = 1e-9;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const mm = (v: number): string => String(Math.round(v * 1000) / 1000);
const mod = (a: number): number => ((a % TAU) + TAU) % TAU;

// ── what the design stores ────────────────────────────────────────────────────

type FabKey = { outline?: unknown; holes?: unknown };
const fabOf = (design: Design | undefined): FabKey => ((design as { fab?: FabKey } | undefined)?.fab) || {};

/** The outline the design stores, or why what it stores cannot be a board. Nothing stored: no outline and no reason. */
export function storedOutline(design: Design | undefined): { outline: StoredOutline | null; refused: string } {
  const raw = fabOf(design).outline as Record<string, unknown> | null | undefined;
  if (raw === undefined || raw === null) return { outline: null, refused: '' };
  let read: StoredOutline | null = null;
  const r = raw.r === undefined ? {} : { r: raw.r as number };
  if (raw.kind === 'rect' && num(raw.x) && num(raw.y) && num(raw.w) && num(raw.h)) read = { kind: 'rect', x: raw.x, y: raw.y, w: raw.w, h: raw.h, ...r };
  else if (raw.kind === 'circle' && num(raw.cx) && num(raw.cy) && num(raw.d)) read = { kind: 'circle', cx: raw.cx, cy: raw.cy, d: raw.d };
  else if (raw.kind === 'polygon' && Array.isArray(raw.pts) && raw.pts.every((p) => p && num((p as Pt).x) && num((p as Pt).y))) {
    read = { kind: 'polygon', pts: (raw.pts as Pt[]).map((p) => ({ x: p.x, y: p.y })), ...r };
  }
  if (!read) return { outline: null, refused: 'what is stored is not a rectangle, a circle or a polygon with numbers for its size and place' };
  const fault = outlineFault(read);
  return fault ? { outline: null, refused: fault } : { outline: read, refused: '' };
}

/** The holes the design stores, with anything malformed dropped; null when it stores no list. */
export function storedHoles(design: Design | undefined): StoredHole[] | null {
  const raw = fabOf(design).holes;
  if (!Array.isArray(raw)) return null;
  const out: StoredHole[] = [];
  for (const h of raw as Array<Partial<StoredHole> | null>) {
    if (!h || !num(h.x) || !num(h.y) || !num(h.d) || h.d < MIN_HOLE || h.d > MAX_HOLE || out.length >= MAX_HOLES) continue;
    out.push({ x: h.x, y: h.y, d: h.d });
  }
  return out;
}

// ── validity ──────────────────────────────────────────────────────────────────

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

const pointSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

/** Distance between two segments; 0 when they cross or touch. */
function segSeg(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(pointSeg(ax, ay, cx, cy, dx, dy), pointSeg(bx, by, cx, cy, dx, dy), pointSeg(cx, cy, ax, ay, bx, by), pointSeg(dx, dy, ax, ay, bx, by));
}

/** Twice the area of a polygon, positive when it runs clockwise on screen (y down). */
const shoelace = (pts: Pt[]): number => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p.x * q.y - q.x * p.y; }, 0);

/** The polygon's corners clockwise on screen, whichever way they were given. */
const clockwise = (pts: Pt[]): Pt[] => (shoelace(pts) < 0 ? [...pts].reverse() : pts);

interface Fillet { t: number; arc: ArcEdge | null }

/** The arc that rounds corner `i` of a clockwise polygon with radius `r`, and how much of each side it takes. */
function filletAt(pts: Pt[], i: number, r: number): Fillet {
  const n = pts.length;
  const v = pts[i];
  const p = pts[(i + n - 1) % n];
  const q = pts[(i + 1) % n];
  const l1 = Math.hypot(v.x - p.x, v.y - p.y);
  const l2 = Math.hypot(q.x - v.x, q.y - v.y);
  const d1 = { x: (v.x - p.x) / l1, y: (v.y - p.y) / l1 };
  const d2 = { x: (q.x - v.x) / l2, y: (q.y - v.y) / l2 };
  const turn = Math.atan2(d1.x * d2.y - d1.y * d2.x, d1.x * d2.x + d1.y * d2.y);
  if (!(r > 0) || Math.abs(turn) < 1e-9) return { t: 0, arc: null };
  const t = r * Math.tan(Math.abs(turn) / 2);
  const cw = turn > 0;
  const x0 = v.x - d1.x * t;
  const y0 = v.y - d1.y * t;
  const cx = x0 + (cw ? -d1.y : d1.y) * r;
  const cy = y0 + (cw ? d1.x : -d1.x) * r;
  return { t, arc: arc(x0, y0, v.x + d2.x * t, v.y + d2.y * t, cx, cy, r, cw) };
}

function arc(x0: number, y0: number, x1: number, y1: number, cx: number, cy: number, r: number, cw: boolean): ArcEdge {
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  const turned = mod(cw ? a1 - a0 : a0 - a1);
  const sweep = turned < 1e-12 ? TAU : turned;
  const dir = cw ? 1 : -1;
  const cuts = [Math.PI / 2, -Math.PI / 2].map((a) => mod(dir * (a - a0))).filter((off) => off > 1e-12 && off < sweep - 1e-12).sort((p, q) => p - q);
  const stops = [0, ...cuts, sweep];
  const runs: number[] = [];
  for (let k = 0; k + 1 < stops.length; k++) {
    const yAt = (off: number) => (off === 0 ? y0 : off === sweep ? y1 : cy + (Math.sin(a0 + dir * off) > 0 ? r : -r));
    runs.push(yAt(stops[k]), yAt(stops[k + 1]), Math.cos(a0 + dir * (stops[k] + stops[k + 1]) / 2) >= 0 ? 1 : -1);
  }
  return { t: 'arc', x0, y0, x1, y1, cx, cy, r, cw, a0, sweep, runs };
}

/** Why this cannot be a board outline, or '' when it can. */
export function outlineFault(o: StoredOutline): string {
  const size = (what: string, v: number) => (v < MIN_SIDE ? `the ${what} is ${mm(v)} mm; the least is ${MIN_SIDE} mm` : v > MAX_SIDE ? `the ${what} is ${mm(v)} mm; the most is ${MAX_SIDE} mm` : '');
  if (o.kind === 'circle') return num(o.d) ? size('diameter', o.d) : 'the diameter is not a number';
  if (o.r !== undefined && !(num(o.r) && o.r >= 0)) return 'the corner radius is not a number of millimetres, zero or more';
  const r = o.r || 0;
  if (o.kind === 'rect') {
    const bad = size('width', o.w) || size('height', o.h);
    if (bad) return bad;
    if (r > Math.min(o.w, o.h) / 2 + TINY) return `a ${mm(r)} mm corner radius does not fit a ${mm(o.w)} x ${mm(o.h)} mm rectangle; the most is ${mm(Math.min(o.w, o.h) / 2)} mm`;
    return '';
  }
  const n = o.pts.length;
  if (n < 3) return `a polygon needs at least 3 corners; this one has ${n}`;
  if (n > MAX_CORNERS) return `a polygon may have ${MAX_CORNERS} corners; this one has ${n}`;
  const xs = o.pts.map((p) => p.x);
  const ys = o.pts.map((p) => p.y);
  const bad = size('width', Math.max(...xs) - Math.min(...xs)) || size('height', Math.max(...ys) - Math.min(...ys));
  if (bad) return bad;
  const pts = clockwise(o.pts);
  const name = (i: number) => o.pts.indexOf(pts[i]) + 1;          // corners are numbered as they were given
  const side = (i: number) => `the side from corner ${name(i)} to corner ${name((i + 1) % n)}`;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_EDGE - TINY) return `${side(i)} is ${mm(Math.hypot(b.x - a.x, b.y - a.y))} mm long; the least is ${MIN_EDGE} mm`;
  }
  for (let i = 0; i < n; i++) {
    const p = pts[(i + n - 1) % n];
    const v = pts[i];
    const q = pts[(i + 1) % n];
    const folded = Math.abs(cross(p.x, p.y, v.x, v.y, q.x, q.y)) < 1e-9 && (v.x - p.x) * (q.x - v.x) + (v.y - p.y) * (q.y - v.y) < 0;
    if (folded) return `the outline folds back on itself at corner ${name(i)}`;
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const a = pts[i], b = pts[(i + 1) % n], c = pts[j], d = pts[(j + 1) % n];
      if (segSeg(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y) < 1e-6) return `the outline crosses itself: ${side(i)} meets ${side(j)}`;
    }
  }
  if (Math.abs(shoelace(pts)) / 2 < 1) return 'the polygon encloses less than 1 mm² of board';
  if (!(r > 0)) return '';
  const fillets = pts.map((_, i) => filletAt(pts, i, r));
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const need = fillets[i].t + fillets[(i + 1) % n].t;
    if (need > len + TINY) return `a ${mm(r)} mm corner radius does not fit ${side(i)}: it is ${mm(len)} mm long and the two corners need ${mm(need)} mm`;
  }
  // The corner cut off by an arc must hold nothing else of the outline.
  for (let i = 0; i < n; i++) {
    const f = fillets[i].arc;
    if (!f) continue;
    const v = pts[i];
    for (let j = 0; j < n; j++) {
      if (j === i || j === (i + n - 1) % n) continue;
      const c = pts[j];
      const d = pts[(j + 1) % n];
      // The chord less its two ends, which lie on the corner's own sides.
      const ux = (f.x1 - f.x0) * 1e-6;
      const uy = (f.y1 - f.y0) * 1e-6;
      const touches = segSeg(f.x0 + ux, f.y0 + uy, f.x1 - ux, f.y1 - uy, c.x, c.y, d.x, d.y) < 1e-9;
      const s1 = cross(f.x0, f.y0, f.x1, f.y1, c.x, c.y);
      const s2 = cross(f.x1, f.y1, v.x, v.y, c.x, c.y);
      const s3 = cross(v.x, v.y, f.x0, f.y0, c.x, c.y);
      const within = j !== (i + 1) % n && ((s1 > 0 && s2 > 0 && s3 > 0) || (s1 < 0 && s2 < 0 && s3 < 0));
      if (touches || within) return `a ${mm(r)} mm corner radius at corner ${name(i)} would cut into ${side(j)}`;
    }
  }
  return '';
}

// ── the shape ─────────────────────────────────────────────────────────────────

const lineEdge = (a: Pt, b: Pt): LineEdge => ({ t: 'line', x0: a.x, y0: a.y, x1: b.x, y1: b.y });

/** The loop round a clockwise polygon with every corner rounded to `r` (0: no rounding). */
function loopOf(pts: Pt[], r: number): Edge[] {
  const n = pts.length;
  const fillets = pts.map((_, i) => filletAt(pts, i, r));
  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) {
    const f = fillets[i].arc;
    const g = fillets[(i + 1) % n].arc;
    if (f) edges.push(f);
    const from = f ? { x: f.x1, y: f.y1 } : pts[i];
    const to = g ? { x: g.x0, y: g.y0 } : pts[(i + 1) % n];
    if (Math.hypot(to.x - from.x, to.y - from.y) > 1e-9) edges.push(lineEdge(from, to));
  }
  return edges;
}

/** Is the angle of (x, y) seen from the arc's centre within the arc? */
const onArc = (e: ArcEdge, x: number, y: number): boolean => {
  const a = Math.atan2(y - e.cy, x - e.cx);
  return mod(e.cw ? a - e.a0 : e.a0 - a) <= e.sweep + 1e-12;
};

function boxOfEdges(edges: Edge[]): Box {
  const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const see = (x: number, y: number) => { b.minX = Math.min(b.minX, x); b.minY = Math.min(b.minY, y); b.maxX = Math.max(b.maxX, x); b.maxY = Math.max(b.maxY, y); };
  for (const e of edges) {
    see(e.x0, e.y0);
    see(e.x1, e.y1);
    if (e.t !== 'arc') continue;
    for (const [ux, uy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) if (onArc(e, e.cx + ux, e.cy + uy)) see(e.cx + ux * e.r, e.cy + uy * e.r);
  }
  // An arc's end is computed, a corner is given: a billionth of a millimetre of noise is not a size.
  const clean = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
  return { minX: clean(b.minX), minY: clean(b.minY), maxX: clean(b.maxX), maxY: clean(b.maxY) };
}

function areaOfEdges(edges: Edge[]): number {
  let twice = 0;
  for (const e of edges) {
    twice += e.x0 * e.y1 - e.x1 * e.y0;
    if (e.t === 'arc') twice += (e.cw ? 1 : -1) * e.r * e.r * (e.sweep - Math.sin(e.sweep));
  }
  return twice / 2;
}

const corners = (b: Box): Pt[] => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];

/** The automatic outline: the rectangle `box`. */
export function autoShape(box: Box): Shape {
  return { kind: 'auto', edges: loopOf(corners(box), 0), box, area: (box.maxX - box.minX) * (box.maxY - box.minY), plain: true, text: `a rectangle ${mm(box.maxX - box.minX)} x ${mm(box.maxY - box.minY)} mm` };
}

export function describeOutline(o: StoredOutline): string {
  if (o.kind === 'circle') return `a circle ${mm(o.d)} mm across`;
  const round = o.r && o.r > 0 ? ` with ${mm(o.r)} mm corners` : '';
  if (o.kind === 'rect') return `a rectangle ${mm(o.w)} x ${mm(o.h)} mm${round}`;
  return `a polygon of ${o.pts.length} corners${round}`;
}

/** The shape of a valid outline (outlineFault says whether it is one). */
export function shapeOf(o: StoredOutline): Shape {
  let edges: Edge[];
  if (o.kind === 'circle') {
    const r = o.d / 2;
    edges = [arc(o.cx - r, o.cy, o.cx + r, o.cy, o.cx, o.cy, r, true), arc(o.cx + r, o.cy, o.cx - r, o.cy, o.cx, o.cy, r, true)];
  } else if (o.kind === 'rect') {
    edges = loopOf(corners({ minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h }), o.r || 0);
  } else {
    edges = loopOf(clockwise(o.pts), o.r || 0);
  }
  const box = o.kind === 'rect' ? { minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h } : boxOfEdges(edges);
  return { kind: o.kind, edges, box, area: areaOfEdges(edges), plain: o.kind === 'rect' && !(o.r && o.r > 0), text: describeOutline(o) };
}

// ── measuring against the edge ────────────────────────────────────────────────

/** Distance from a point to one edge. */
function edgeDist(e: Edge, x: number, y: number): number {
  if (e.t === 'line') return pointSeg(x, y, e.x0, e.y0, e.x1, e.y1);
  if (onArc(e, x, y)) return Math.abs(Math.hypot(x - e.cx, y - e.cy) - e.r);
  return Math.min(Math.hypot(x - e.x0, y - e.y0), Math.hypot(x - e.x1, y - e.y1));
}

/** Distance from the segment a → b to one edge; 0 when they cross or touch. */
function segEdgeDist(e: Edge, ax: number, ay: number, bx: number, by: number): number {
  if (e.t === 'line') return segSeg(ax, ay, bx, by, e.x0, e.y0, e.x1, e.y1);
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - e.cx;
  const fy = ay - e.cy;
  const qa = dx * dx + dy * dy;
  if (qa > 0) {
    // Where the segment meets the arc's circle.
    const qb = 2 * (fx * dx + fy * dy);
    const disc = qb * qb - 4 * qa * (fx * fx + fy * fy - e.r * e.r);
    if (disc >= 0) {
      for (const t of [(-qb - Math.sqrt(disc)) / (2 * qa), (-qb + Math.sqrt(disc)) / (2 * qa)]) {
        if (t >= 0 && t <= 1 && onArc(e, ax + t * dx, ay + t * dy)) return 0;
      }
    }
  }
  let best = Math.min(edgeDist(e, ax, ay), edgeDist(e, bx, by), pointSeg(e.x0, e.y0, ax, ay, bx, by), pointSeg(e.x1, e.y1, ax, ay, bx, by));
  if (qa > 0) {
    // The point of the segment nearest the centre: the arc is nearest along that radius.
    const t = -(fx * dx + fy * dy) / qa;
    if (t > 0 && t < 1) {
      const px = ax + t * dx;
      const py = ay + t * dy;
      if (onArc(e, px, py)) best = Math.min(best, Math.abs(Math.hypot(px - e.cx, py - e.cy) - e.r));
    }
  }
  return best;
}

/** Is the point inside the loop? A point on the edge may read either way. */
export function contains(shape: Shape, x: number, y: number): boolean {
  // A ray to the right: each edge it crosses changes sides. An edge counts
  // where it passes from at-or-above the ray to below it, so a corner the ray
  // runs through is counted once.
  let inside = false;
  for (const e of shape.edges) {
    if (e.t === 'line') {
      if ((e.y0 > y) !== (e.y1 > y) && x < e.x0 + ((y - e.y0) / (e.y1 - e.y0)) * (e.x1 - e.x0)) inside = !inside;
      continue;
    }
    for (let k = 0; k < e.runs.length; k += 3) {
      if ((e.runs[k] > y) === (e.runs[k + 1] > y)) continue;
      if (x < e.cx + e.runs[k + 2] * Math.sqrt(Math.max(0, e.r * e.r - (y - e.cy) * (y - e.cy)))) inside = !inside;
    }
  }
  return inside;
}

/** How far inside the edge a point is, mm; negative outside. */
export function insetAt(shape: Shape, x: number, y: number): number {
  let d = Infinity;
  for (const e of shape.edges) d = Math.min(d, edgeDist(e, x, y));
  return contains(shape, x, y) ? d : -d;
}

/** How far inside the edge the whole segment a → b is, mm: 0 when it crosses the edge, negative when it lies outside. */
export function segInset(shape: Shape, ax: number, ay: number, bx: number, by: number): number {
  let d = Infinity;
  for (const e of shape.edges) d = Math.min(d, segEdgeDist(e, ax, ay, bx, by));
  if (d <= 0) return 0;
  return contains(shape, ax, ay) ? d : -d;
}

/** How far inside the edge a rectangle is, mm: 0 when the edge crosses it or lies in it, negative when it is wholly outside. */
export function boxInset(shape: Shape, b: Box): number {
  const c = corners(b);
  let d = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = segInset(shape, c[i].x, c[i].y, c[(i + 1) % 4].x, c[(i + 1) % 4].y);
    if (s === 0) return 0;
    d = Math.min(d, Math.abs(s));
  }
  if (contains(shape, c[0].x, c[0].y)) return d;
  // Wholly outside, unless the board lies inside the rectangle.
  const e = shape.edges[0];
  return e.x0 > b.minX && e.x0 < b.maxX && e.y0 > b.minY && e.y0 < b.maxY ? 0 : -d;
}

// ── the shape as others need it ───────────────────────────────────────────────

/**
 * How many flat sides stand for an arc of this radius and turn: at least
 * FACETS_A_TURN to a full turn, and none more than `tolerance` inside the
 * arc. An even number, so that the middle of the arc is a corner: the top of
 * a half circle is then as high as the circle.
 */
export function facetCount(r: number, sweep: number, tolerance = FACET_TOLERANCE): number {
  const byTurn = (sweep * FACETS_A_TURN) / TAU;
  const byDepth = r > tolerance ? sweep / (2 * Math.acos(1 - tolerance / r)) : 1;
  const n = Math.max(1, Math.ceil(Math.max(byTurn, byDepth) - 1e-9));
  return n > 1 ? n + (n % 2) : n;
}
export const facetsOf = (e: ArcEdge, tolerance = FACET_TOLERANCE): number => facetCount(e.r, e.sweep, tolerance);

/** The loop as a polygon, clockwise on screen, every arc cut into flat sides (facetsOf). */
export function flatten(shape: Shape, tolerance = FACET_TOLERANCE): Pt[] {
  const out: Pt[] = [];
  for (const e of shape.edges) {
    out.push({ x: e.x0, y: e.y0 });
    if (e.t !== 'arc') continue;
    const n = facetsOf(e, tolerance);
    for (let k = 1; k < n; k++) {
      const a = e.a0 + (e.cw ? 1 : -1) * (e.sweep * k) / n;
      out.push({ x: e.cx + e.r * Math.cos(a), y: e.cy + e.r * Math.sin(a) });
    }
  }
  return out;
}

/** The loop as the `d` of an SVG path, in board coordinates. */
export function pathOf(shape: Shape): string {
  const at = (x: number, y: number) => `${mm(x)},${mm(y)}`;
  return `M${at(shape.edges[0].x0, shape.edges[0].y0)}${shape.edges.map((e) => (e.t === 'line'
    ? `L${at(e.x1, e.y1)}`
    : `A${mm(e.r)} ${mm(e.r)} 0 ${e.sweep > Math.PI ? 1 : 0} ${e.cw ? 1 : 0} ${at(e.x1, e.y1)}`)).join('')}Z`;
}

/** The loop the other way round: counter-clockwise on screen. */
export function reversed(edges: Edge[]): Edge[] {
  return [...edges].reverse().map((e) => (e.t === 'line'
    ? { t: 'line', x0: e.x1, y0: e.y1, x1: e.x0, y1: e.y0 }
    : arc(e.x1, e.y1, e.x0, e.y0, e.cx, e.cy, e.r, !e.cw)));
}
