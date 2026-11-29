// The copper check (P18; pours P20): measures a routed board from its shapes
// alone and says whether it is fit to fabricate. It shares nothing with the
// router or the pour generator but the result types: no grid, no cost fields.
// Pads are circles and rectangles, some with rounded corners; tracks are
// stadiums (a segment with a round pen), vias are circles, a pour is a set of
// rectangles; every distance below is exact for those shapes. A rounded
// rectangle is measured as what it is: the rectangle through its corner
// centres, grown by the corner radius. The board edge is the loop of straight
// lines and arcs the model gives (board.shape); copper is measured against
// each line and each arc as such, with the code in this file: it uses neither
// the router's grid nor the measuring functions of outline.ts, which the
// router, the pour and the placement use.
//
// It proves, or names the first places where it is not true, that
//   - copper of different nets is at least the clearance apart on each layer
//     the board has, inner ones included: a through-hole pad and a via are
//     measured on every layer, a surface-mount pad on its own,
//   - copper stays the edge distance inside the outline and off the mounting
//     holes, drilled holes do not run into each other, and a mounting hole
//     has board all round it,
//   - every connection the router says it made is made: the pads are joined
//     through copper that actually touches,
//   - no track is narrower and no via hole smaller than the fab minimum,
//   - every area of a pour is joined to a pad, via or track of its net. Pour
//     copper is measured like any other for clearance, edge and holes. Two
//     rectangles of a pour are one area only where they overlap or share an
//     edge at least the minimum track width long, and a pour joins other
//     copper only where it overlaps it by half that width: a hairline neck or
//     a corner touching a pad is not a connection,
//   - copper stored in the design (hand-drawn or locked) is measured exactly
//     like the router's, is named as hand-drawn where it is at fault, must
//     reach a pad of its net, and must belong to a net and lie on a layer
//     the board still has.

import { layerName, padLayers } from './pcb.ts';
import type { Board } from './pcb.ts';
import type { Edge } from './outline.ts';
import type { Routing } from './pcbroute.ts';

export interface Violation {
  kind: 'clearance' | 'edge' | 'hole' | 'drill' | 'open' | 'width' | 'pour' | 'manual';
  text: string;
  at?: { x: number; y: number };   // where on the board (board coordinates), when it is one place
}

export interface CheckReport {
  ok: boolean;
  violations: Violation[];   // at most MAX_LISTED, in a fixed order
  count: number;             // all violations found
  features: number;          // copper shapes measured
  pairs: number;             // different-net pairs close enough to need measuring
  minGap: number | null;     // smallest different-net gap among them, mm
  minGapRule: number;        // the clearance that pair had to keep
  window: number;            // pairs further apart than this were not measured: they pass
}

const MAX_LISTED = 12;
const EPS = 1e-6;
const DRILL_GAP = 0.25;      // wall to wall between two drilled holes

type Shape =
  | { t: 'c'; x: number; y: number; r: number }
  | { t: 'r'; x0: number; y0: number; x1: number; y1: number; k?: number }   // k = corner radius
  | { t: 's'; ax: number; ay: number; bx: number; by: number; r: number };

interface Feature {
  shape: Shape;
  owner: number;             // net index, or a unique negative id for copper on no net
  layers: number;            // the copper layers it is on, one bit each
  clearance: number;
  label: string;
  pad: number;               // pad index, -1 for tracks and vias
  pour: boolean;
  manual: boolean;
  box: [number, number, number, number];
}

const pointSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Distance between two segments: 0 when they cross, else the nearest end to the other segment. */
function segSeg(a: [number, number, number, number], b: [number, number, number, number]): number {
  const d1 = cross(a[0], a[1], a[2], a[3], b[0], b[1]);
  const d2 = cross(a[0], a[1], a[2], a[3], b[2], b[3]);
  const d3 = cross(b[0], b[1], b[2], b[3], a[0], a[1]);
  const d4 = cross(b[0], b[1], b[2], b[3], a[2], a[3]);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(
    pointSeg(a[0], a[1], b[0], b[1], b[2], b[3]), pointSeg(a[2], a[3], b[0], b[1], b[2], b[3]),
    pointSeg(b[0], b[1], a[0], a[1], a[2], a[3]), pointSeg(b[2], b[3], a[0], a[1], a[2], a[3]),
  );
}

const pointRect = (px: number, py: number, r: { x0: number; y0: number; x1: number; y1: number }): number =>
  Math.hypot(Math.max(r.x0 - px, 0, px - r.x1), Math.max(r.y0 - py, 0, py - r.y1));

function segRect(s: [number, number, number, number], r: { x0: number; y0: number; x1: number; y1: number }): number {
  if (pointRect(s[0], s[1], r) === 0 || pointRect(s[2], s[3], r) === 0) return 0;
  return Math.min(
    segSeg(s, [r.x0, r.y0, r.x1, r.y0]), segSeg(s, [r.x1, r.y0, r.x1, r.y1]),
    segSeg(s, [r.x1, r.y1, r.x0, r.y1]), segSeg(s, [r.x0, r.y1, r.x0, r.y0]),
  );
}

type RectShape = Extract<Shape, { t: 'r' }>;
/** The rectangle through the corner centres of a rounded rectangle (the rectangle itself when it has square corners). */
const core = (r: RectShape): RectShape => (r.k ? { t: 'r', x0: r.x0 + r.k, y0: r.y0 + r.k, x1: r.x1 - r.k, y1: r.y1 - r.k } : r);

/** Copper-to-copper gap between two shapes; zero or less means they touch or overlap. */
export function gapBetween(a: Shape, b: Shape): number {
  if (a.t === 'c' && b.t === 'c') return Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
  if (a.t === 'c' && b.t === 'r') return pointRect(a.x, a.y, core(b)) - a.r - (b.k || 0);
  if (a.t === 'c' && b.t === 's') return pointSeg(a.x, a.y, b.ax, b.ay, b.bx, b.by) - a.r - b.r;
  if (a.t === 'r' && b.t === 'r') {
    const p = core(a);
    const q = core(b);
    return Math.hypot(Math.max(p.x0 - q.x1, 0, q.x0 - p.x1), Math.max(p.y0 - q.y1, 0, q.y0 - p.y1)) - (a.k || 0) - (b.k || 0);
  }
  if (a.t === 'r' && b.t === 's') return segRect([b.ax, b.ay, b.bx, b.by], core(a)) - b.r - (a.k || 0);
  if (a.t === 's' && b.t === 's') return segSeg([a.ax, a.ay, a.bx, a.by], [b.ax, b.ay, b.bx, b.by]) - a.r - b.r;
  return gapBetween(b, a);
}

const boxOf = (s: Shape): [number, number, number, number] => {
  if (s.t === 'c') return [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r];
  if (s.t === 'r') return [s.x0, s.y0, s.x1, s.y1];
  return [Math.min(s.ax, s.bx) - s.r, Math.min(s.ay, s.by) - s.r, Math.max(s.ax, s.bx) + s.r, Math.max(s.ay, s.by) + s.r];
};

// ── the board edge ────────────────────────────────────────────────────────────

type Arc = Extract<Edge, { t: 'arc' }>;
const TURN = 2 * Math.PI;
/** How far round the arc, from its start and in its own direction, the point (x, y) is seen from the centre. */
const along = (e: Arc, x: number, y: number): number => {
  const a = Math.atan2(y - e.cy, x - e.cx) - Math.atan2(e.y0 - e.cy, e.x0 - e.cx);
  return (((e.cw ? a : -a) % TURN) + TURN) % TURN;
};
const turnOf = (e: Arc): number => along(e, e.x1, e.y1) || TURN;

const pointArc = (px: number, py: number, e: Arc): number =>
  (along(e, px, py) <= turnOf(e)
    ? Math.abs(Math.hypot(px - e.cx, py - e.cy) - e.r)
    : Math.min(Math.hypot(px - e.x0, py - e.y0), Math.hypot(px - e.x1, py - e.y1)));

/** Distance between a segment and an arc: 0 when they meet. */
function segArc(s: [number, number, number, number], e: Arc): number {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  const len2 = dx * dx + dy * dy;
  const ox = s[0] - e.cx;
  const oy = s[1] - e.cy;
  let best = Math.min(pointArc(s[0], s[1], e), pointArc(s[2], s[3], e), pointSeg(e.x0, e.y0, s[0], s[1], s[2], s[3]), pointSeg(e.x1, e.y1, s[0], s[1], s[2], s[3]));
  if (!(len2 > 0)) return best;
  // Where the segment's line cuts the circle, and where it comes nearest the centre.
  const b = ox * dx + oy * dy;
  const disc = b * b - len2 * (ox * ox + oy * oy - e.r * e.r);
  if (disc >= 0) {
    for (const t of [(-b - Math.sqrt(disc)) / len2, (-b + Math.sqrt(disc)) / len2]) {
      if (t >= 0 && t <= 1 && along(e, s[0] + t * dx, s[1] + t * dy) <= turnOf(e)) return 0;
    }
  }
  const t = -b / len2;
  if (t > 0 && t < 1) best = Math.min(best, pointArc(s[0] + t * dx, s[1] + t * dy, e));
  return best;
}

const pointEdge = (px: number, py: number, e: Edge): number => (e.t === 'line' ? pointSeg(px, py, e.x0, e.y0, e.x1, e.y1) : pointArc(px, py, e));
const segEdge = (s: [number, number, number, number], e: Edge): number => (e.t === 'line' ? segSeg(s, [e.x0, e.y0, e.x1, e.y1]) : segArc(s, e));

/** Copper-to-edge gap between a shape and one line or arc of the outline; zero or less means the edge touches or cuts the copper. */
function gapToEdge(a: Shape, e: Edge): number {
  if (a.t === 'c') return pointEdge(a.x, a.y, e) - a.r;
  if (a.t === 's') return segEdge([a.ax, a.ay, a.bx, a.by], e) - a.r;
  const q = core(a);
  if (pointRect(e.x0, e.y0, q) === 0) return -(a.k || 0);
  return Math.min(segEdge([q.x0, q.y0, q.x1, q.y0], e), segEdge([q.x1, q.y0, q.x1, q.y1], e), segEdge([q.x1, q.y1, q.x0, q.y1], e), segEdge([q.x0, q.y1, q.x0, q.y0], e)) - (a.k || 0);
}

/** The loop as a chain of points, each arc in steps short enough to lie within a micron of it. */
function chainOf(edges: Edge[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const e of edges) {
    out.push([e.x0, e.y0]);
    if (e.t !== 'arc') continue;
    const turn = turnOf(e);
    const n = Math.max(2, Math.ceil(turn / (2 * Math.acos(Math.max(-1, 1 - 1e-3 / e.r)))));
    const a0 = Math.atan2(e.y0 - e.cy, e.x0 - e.cx);
    for (let k = 1; k < n; k++) {
      const a = a0 + (e.cw ? 1 : -1) * (turn * k) / n;
      out.push([e.cx + e.r * Math.cos(a), e.cy + e.r * Math.sin(a)]);
    }
  }
  return out;
}

/** Does the chain go round the point? The angles it turns through, seen from there, add up to a full turn or to nothing. */
function goesRound(chain: Array<[number, number]>, x: number, y: number): boolean {
  let turn = 0;
  for (let i = 0; i < chain.length; i++) {
    const a = chain[i];
    const b = chain[(i + 1) % chain.length];
    turn += Math.atan2((a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x), (a[0] - x) * (b[0] - x) + (a[1] - y) * (b[1] - y));
  }
  return Math.abs(turn) > Math.PI;
}

/** The board edge prepared for measuring. */
export interface EdgeGauge { edges: Edge[]; chain: Array<[number, number]> }
export const edgeGauge = (board: Pick<Board, 'shape'>): EdgeGauge => ({ edges: board.shape.edges, chain: chainOf(board.shape.edges) });

/**
 * How far inside the board edge a piece of copper is, mm: the least distance
 * from the copper to any line or arc of the outline. 0 when the edge touches
 * or cuts it, negative (its distance from the edge) when it lies outside.
 */
export function edgeInset(gauge: EdgeGauge, a: Shape): number {
  let gap = Infinity;
  for (const e of gauge.edges) gap = Math.min(gap, gapToEdge(a, e));
  if (gap <= 0) return 0;
  const [x, y] = a.t === 'c' ? [a.x, a.y] : a.t === 's' ? [a.ax, a.ay] : [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2];
  return goesRound(gauge.chain, x, y) ? gap : -gap;
}

/** The rest of a sentence about copper that is too near the edge, across it or beyond it. */
export const edgeFault = (inset: number, rule: number): string =>
  (inset > 0 ? `is ${mm(inset)} mm from the board edge` : inset === 0 ? 'crosses the board edge' : 'lies outside the board edge')
  + `; copper must stay ${mm(rule)} mm inside`;

const mm = (v: number): string => String(Math.round(v * 1000) / 1000);
const bits = (layers: readonly number[]): number => layers.reduce((m, l) => m | (1 << l), 0);

type Report = (kind: Violation['kind'], text: string, f?: Feature) => void;

/** Every piece of copper on the board as a shape on its layers: pads, tracks, vias, pour rectangles. Malformed pours are reported and left out. */
function featuresOf(board: Board, routing: Routing, report: Report): { feats: Feature[]; strays: number } {
  const rules = routing.rules;
  const EVERY_LAYER = bits(board.layers);
  const feats: Feature[] = [];
  const add = (shape: Shape, owner: number, layers: number, clearance: number, label: string, pad: number, pour = false, manual = false) => {
    feats.push({ shape, owner, layers, clearance, label, pad, pour, manual, box: boxOf(shape) });
  };

  for (const p of board.pads) {
    const part = board.parts[p.part];
    const shape: Shape = p.shape === 'circle'
      ? { t: 'c', x: p.x, y: p.y, r: p.w / 2 }
      : { t: 'r', x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, ...(p.r ? { k: p.r } : {}) };
    add(shape, p.net >= 0 ? p.net : -1 - p.index, bits(padLayers(p, board.layers)),
      p.net >= 0 ? rules.nets[p.net].clearance : rules.clearance, `${part.ref} pad ${p.num}`, p.index);
  }
  let strays = 0;
  for (const t of routing.tracks) {
    if (!board.layers.includes(t.layer)) { strays += 1; continue; }
    for (let k = 1; k < t.pts.length; k++) {
      const a = t.pts[k - 1];
      const b = t.pts[k];
      add({ t: 's', ax: a.x, ay: a.y, bx: b.x, by: b.y, r: t.width / 2 }, t.net, 1 << t.layer,
        rules.nets[t.net].clearance, `${board.nets[t.net].name} ${t.manual ? 'hand-drawn track' : 'track'}`, -1, false, !!t.manual);
    }
  }
  for (const v of routing.vias) {
    add({ t: 'c', x: v.x, y: v.y, r: v.d / 2 }, v.net, EVERY_LAYER, rules.nets[v.net].clearance, `${board.nets[v.net].name} ${v.manual ? 'hand-drawn via' : 'via'}`, -1, false, !!v.manual);
  }
  for (const pour of routing.pours || []) {
    const net = board.nets[pour.net];
    if (!net || !board.layers.includes(pour.layer)) { report('pour', 'a pour names a net or a layer the board does not have'); continue; }
    for (const r of pour.rects) {
      if (!(r.x1 > r.x0 && r.y1 > r.y0)) { report('pour', `the ${net.name} pour has a piece with no area`); continue; }
      add({ t: 'r', x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }, pour.net, 1 << pour.layer,
        rules.nets[pour.net].clearance, `${net.name} pour`, -1, true);
    }
  }
  return { feats, strays };
}

/**
 * Which copper is one piece: every two shapes of one net that share a layer
 * and touch are joined (a pour only where it laps by half the minimum track
 * width, two pour rectangles only along an edge that long). `other` is told
 * of every two shapes of different nets that share a layer and lie within
 * `window` of each other. Returns the piece each shape is in.
 */
function joinCopper(feats: Feature[], neck: number, window: number, other?: (a: Feature, b: Feature, gap: number) => void): (i: number) => number {
  const order = feats.map((_, i) => i).sort((i, j) => feats[i].box[0] - feats[j].box[0] || i - j);
  const link = feats.map((_, i) => i);
  const find = (i: number): number => (link[i] === i ? i : (link[i] = find(link[i])));
  // Same-net copper where at least one side is pour: is it really one piece?
  const joined = (a: Feature, b: Feature): boolean => {
    if (a.pour && b.pour) {
      const ox = Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0]);
      const oy = Math.min(a.box[3], b.box[3]) - Math.max(a.box[1], b.box[1]);
      return (ox >= neck - EPS && oy >= -EPS) || (oy >= neck - EPS && ox >= -EPS);
    }
    const [pour, rest] = a.pour ? [a, b] : [b, a];
    const [x0, y0, x1, y1] = pour.box;
    const dx = Math.min(neck / 2, (x1 - x0) / 2);
    const dy = Math.min(neck / 2, (y1 - y0) / 2);
    return gapBetween({ t: 'r', x0: x0 + dx, y0: y0 + dy, x1: x1 - dx, y1: y1 - dy }, rest.shape) <= EPS;
  };
  for (let oi = 0; oi < order.length; oi++) {
    const a = feats[order[oi]];
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = feats[order[oj]];
      if (b.box[0] > a.box[2] + window) break;
      if (!(a.layers & b.layers)) continue;
      if (b.box[1] > a.box[3] + window || a.box[1] > b.box[3] + window) continue;
      if (a.owner === b.owner && (a.pour || b.pour)) {
        if (joined(a, b)) link[find(order[oi])] = find(order[oj]);
        continue;
      }
      if (a.owner !== b.owner && !other) continue;
      const gap = gapBetween(a.shape, b.shape);
      if (a.owner === b.owner) {
        if (gap <= EPS) link[find(order[oi])] = find(order[oj]);
        continue;
      }
      if (gap > window) continue;
      other!(a, b, gap);
    }
  }
  return find;
}

/**
 * The piece of copper each pad is in, by pad index, from the copper alone:
 * two pads have the same number exactly when touching copper of their net
 * joins them, through any layers, pours included. This is the check's own
 * reading of what is connected; fab.ts uses it to say which connections a
 * plane has made, and checkBoard holds the claim to it.
 */
export function padPieces(board: Board, routing: Routing): Int32Array {
  const { feats } = featuresOf(board, routing, () => {});
  const find = joinCopper(feats, routing.rules.minTrace, 0);
  const out = new Int32Array(board.pads.length).fill(-1);
  feats.forEach((f, i) => { if (f.pad >= 0) out[f.pad] = find(i); });
  return out;
}

export function checkBoard(board: Board, routing: Routing): CheckReport {
  const rules = routing.rules;
  const violations: Violation[] = [];
  let count = 0;
  const report: Report = (kind, text, f) => {
    count += 1;
    if (violations.length < MAX_LISTED) violations.push(f ? { kind, text, at: { x: (f.box[0] + f.box[2]) / 2, y: (f.box[1] + f.box[3]) / 2 } } : { kind, text });
  };
  const { feats, strays } = featuresOf(board, routing, report);
  const where = (f: Feature) => {
    const cx = (f.box[0] + f.box[2]) / 2 - board.outline.minX;
    const cy = board.outline.maxY - (f.box[1] + f.box[3]) / 2;
    return `near x ${mm(cx)}, y ${mm(cy)} mm`;
  };

  // ── clearance between nets, and which copper touches ─────────────────────────
  let clrMax = rules.clearance;
  for (const f of feats) clrMax = Math.max(clrMax, f.clearance);
  const window = clrMax + 1;
  let pairs = 0;
  let minGap: number | null = null;
  let minGapRule = rules.clearance;
  const find = joinCopper(feats, rules.minTrace, window, (a, b, gap) => {
    pairs += 1;
    const need = Math.max(a.clearance, b.clearance);
    if (minGap === null || gap < minGap) { minGap = gap; minGapRule = need; }
    if (gap < need - EPS) {
      const layer = layerName(board.layers.find((l) => a.layers & b.layers & (1 << l))!, board.layers);
      // A pour rectangle can span the board: say where the other shape is.
      const place = a.pour && !b.pour ? b : a;
      const at = where(place);
      report('clearance', gap <= EPS
        ? `${a.label} touches ${b.label} on the ${layer} layer (${at})`
        : `${a.label} is ${mm(gap)} mm from ${b.label} on the ${layer} layer; the rule is ${mm(need)} mm (${at})`, place);
    }
  });

  // ── outline, mounting holes, drilled holes ───────────────────────────────────
  const gauge = edgeGauge(board);
  for (const f of feats) {
    const inset = edgeInset(gauge, f.shape);
    if (inset < rules.edge - EPS) report('edge', `${f.label} ${edgeFault(inset, rules.edge)} (${where(f)})`, f);
    for (const h of board.holes) {
      const gap = gapBetween(f.shape, { t: 'c', x: h.x, y: h.y, r: h.d / 2 });
      if (gap < rules.hole - EPS) report('hole', `${f.label} is ${mm(gap)} mm from a mounting hole; copper must stay ${mm(rules.hole)} mm clear (${where(f)})`, f);
    }
  }
  const drills: Array<{ x: number; y: number; r: number; label: string }> = [];
  for (const p of board.pads) if (p.drill > 0) drills.push({ x: p.x, y: p.y, r: p.drill / 2, label: `${board.parts[p.part].ref} pad ${p.num}` });
  for (const v of routing.vias) drills.push({ x: v.x, y: v.y, r: v.drill / 2, label: `${board.nets[v.net].name} via` });
  for (const h of board.holes) drills.push({ x: h.x, y: h.y, r: h.d / 2, label: 'a mounting hole' });
  // A mounting hole is drilled, not routed: it needs board all round it.
  for (const h of board.holes) {
    const inset = edgeInset(gauge, { t: 'c', x: h.x, y: h.y, r: h.d / 2 });
    if (inset >= DRILL_GAP - EPS) continue;
    const at = `x ${mm(h.x - board.outline.minX)}, y ${mm(board.outline.maxY - h.y)} mm`;
    count += 1;
    if (violations.length < MAX_LISTED) {
      violations.push({
        kind: 'drill', at: { x: h.x, y: h.y },
        text: `the mounting hole at ${at} ${inset > 0 ? `is ${mm(inset)} mm from the board edge` : inset === 0 ? 'crosses the board edge' : 'lies outside the board edge'}; a hole needs ${mm(DRILL_GAP)} mm of board round it`,
      });
    }
  }
  drills.sort((a, b) => a.x - b.x);
  for (let i = 0; i < drills.length; i++) {
    for (let j = i + 1; j < drills.length && drills[j].x - drills[i].x < drills[i].r + drills[j].r + DRILL_GAP; j++) {
      const gap = Math.hypot(drills[i].x - drills[j].x, drills[i].y - drills[j].y) - drills[i].r - drills[j].r;
      if (gap < DRILL_GAP - EPS) report('drill', `the holes of ${drills[i].label} and ${drills[j].label} are ${mm(Math.max(0, gap))} mm apart; drilled holes need ${mm(DRILL_GAP)} mm between them`);
    }
  }

  // ── connections: a net's pads fall into exactly as many pieces as the
  //    router left it in ─────────────────────────────────────────────────────────
  const left = new Map<number, number>();
  for (const u of routing.unrouted) left.set(u.net, (left.get(u.net) || 0) + 1);
  const padFeature = new Map<number, number>();
  feats.forEach((f, i) => { if (f.pad >= 0) padFeature.set(f.pad, i); });
  board.nets.forEach((net, ni) => {
    if (net.pads.length < 2) return;
    const pieces = new Set(net.pads.map((p) => find(padFeature.get(p)!)));
    const expected = 1 + (left.get(ni) || 0);
    if (pieces.size > expected) {
      report('open', `${net.name} is in ${pieces.size} separate pieces of copper where ${expected === 1 ? 'one piece is' : `${expected} pieces are`} expected: a routed connection does not actually join its pads`);
    }
  });

  // ── pours: every area holds copper of its net that is not pour ────────────────
  const anchored = new Set<number>();
  feats.forEach((f, i) => { if (!f.pour) anchored.add(find(i)); });
  const islands = new Map<number, Feature>();
  feats.forEach((f, i) => { if (f.pour && !anchored.has(find(i)) && !islands.has(find(i))) islands.set(find(i), f); });
  for (const f of islands.values()) {
    report('pour', `an area of the ${f.label} is joined to no pad, via or track of its net: it would float (${where(f)})`, f);
  }

  // ── stored copper: it reaches a pad of its net, and its net exists ───────────
  const padded = new Set<number>();
  feats.forEach((f, i) => { if (f.pad >= 0) padded.add(find(i)); });
  const adrift = new Map<number, Feature>();
  feats.forEach((f, i) => { if (f.manual && !padded.has(find(i)) && !adrift.has(find(i))) adrift.set(find(i), f); });
  for (const f of adrift.values()) {
    report('manual', `a ${f.label} reaches no pad of its net: it would float (${where(f)})`, f);
  }
  const orphans = routing.orphans?.length || 0;
  if (orphans) {
    report('manual', `${orphans} hand-drawn piece${orphans === 1 ? '' : 's'} of copper ${orphans === 1 ? 'belongs' : 'belong'} to a net the board no longer has: delete ${orphans === 1 ? 'it' : 'them'} on the PCB tab`);
  }

  if (strays) report('manual', `${strays} track${strays === 1 ? ' is' : 's are'} on a copper layer this board does not have`);
  const offLayer = routing.offLayer?.length || 0;
  if (offLayer) {
    report('manual', `${offLayer} hand-drawn piece${offLayer === 1 ? '' : 's'} of copper ${offLayer === 1 ? 'is' : 'are'} on an inner layer, and the board has two layers: ${offLayer === 1 ? 'it is' : 'they are'} in no file. Set the board to four layers again, or delete ${offLayer === 1 ? 'it' : 'them'} on the PCB tab`);
  }

  // ── fab minimums ───────────────────────────────────────────────────────────
  for (const t of routing.tracks) {
    if (t.width < rules.minTrace - EPS) { report('width', `a ${board.nets[t.net].name} track is ${mm(t.width)} mm wide; the minimum is ${mm(rules.minTrace)} mm`); break; }
  }
  for (const v of routing.vias) {
    if (v.drill < rules.minDrill - EPS) { report('width', `a via hole is ${mm(v.drill)} mm; the minimum drill is ${mm(rules.minDrill)} mm`); break; }
  }
  for (const p of board.pads) {
    if (p.drill > 0 && p.drill < rules.minDrill - EPS) { report('width', `${board.parts[p.part].ref} pad ${p.num} has a ${mm(p.drill)} mm hole; the minimum drill is ${mm(rules.minDrill)} mm`); break; }
  }

  return { ok: count === 0, violations, count, features: feats.length, pairs, minGap, minGapRule, window };
}
