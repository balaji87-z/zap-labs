// The board as solids (P18): the plate with its mounting holes and one body
// per part, for the 3D exports. Each solid is described exactly (a plate with
// round holes, a box, an upright cylinder, a slab with an edge of lines and
// arcs) so its volume is known in closed form; the STL writer facets the
// round faces and the faceted volume is known in closed form too. Nothing is
// approximated silently.
//
// The board is a `plate` when its outline is a rectangle and each hole has
// room for the square it is stitched into; any other board is a `slab`: the
// true outline as a loop, counter-clockwise seen from above. In the STL a
// slab's arcs are cut into flat sides, at least 48 to a full turn and none
// more than 0.01 mm inside its arc (outline.ts); its holes are 48-sided like
// every other circle here.
//
// Frame: the export frame of pcb.ts (origin at the outline's lower-left
// corner, x right, y up) with z up from the bottom face of the board. A part
// on the top stands on the top face (z from the thickness up); a part on the
// bottom hangs from the bottom face (z from 0 down to minus its height).
//
// Bodies are envelopes (a box or a cylinder of the package's nominal size),
// not vendor models. Pads, copper, drilled pad holes and leads are not
// modelled.

import type { Board } from './pcb.ts';
import { boardSize, exportX, exportY } from './pcb.ts';
import { facetCount, insetAt, reversed } from './outline.ts';

/** One edge of a slab's outline in the export frame (y up). `ccw`: counter-clockwise seen from above. */
export type LoopEdge =
  | { t: 'line'; x0: number; y0: number; x1: number; y1: number }
  | { t: 'arc'; x0: number; y0: number; x1: number; y1: number; cx: number; cy: number; r: number; ccw: boolean };

interface Hole { x: number; y: number; r: number }
export type Solid =
  | { kind: 'plate'; name: string; x0: number; y0: number; x1: number; y1: number; z0: number; z1: number; holes: Hole[] }
  | { kind: 'cylinder'; name: string; x: number; y: number; r: number; z0: number; z1: number }
  | { kind: 'slab'; name: string; loop: LoopEdge[]; z0: number; z1: number; holes: Hole[] };

export const FACETS = 48;   // sides of a faceted circle in the STL
export const HOLE_WALL = 0.25;   // mm of board a mounting hole needs between it and the edge or another hole, as the copper check asks

/** The side of the square a hole of a plate is stitched into, halved. */
const squareOf = (r: number): number => Math.max(r + 0.6, 1.25 * r);

/** The mounting holes that cannot be cut as drawn: too near the edge, across it, or too near another hole. Indexes into board.holes. */
export function holesAdrift(board: Pick<Board, 'holes' | 'shape'>): number[] {
  const out: number[] = [];
  board.holes.forEach((h, i) => {
    const edge = insetAt(board.shape, h.x, h.y) - h.d / 2 < HOLE_WALL - 1e-9;
    const other = board.holes.some((o, j) => j !== i && Math.hypot(o.x - h.x, o.y - h.y) - (o.d + h.d) / 2 < HOLE_WALL - 1e-9);
    if (edge || other) out.push(i);
  });
  return out;
}

export function solidsOf(board: Board): Solid[] {
  if (holesAdrift(board).length) throw new Error('solid: a mounting hole of the board is too close to its edge or to another hole');
  const size = boardSize(board);
  const t = board.thickness;
  const holes = board.holes.map((h) => ({ x: exportX(board, h.x), y: exportY(board, h.y), r: h.d / 2 }));
  const squared = holes.every((a, i) => a.x - squareOf(a.r) >= 0 && a.x + squareOf(a.r) <= size.w && a.y - squareOf(a.r) >= 0 && a.y + squareOf(a.r) <= size.h
    && holes.slice(i + 1).every((b) => Math.abs(a.x - b.x) >= squareOf(a.r) + squareOf(b.r) || Math.abs(a.y - b.y) >= squareOf(a.r) + squareOf(b.r)));
  const out: Solid[] = [board.shape.plain && squared
    ? { kind: 'plate', name: 'board', x0: 0, y0: 0, x1: size.w, y1: size.h, z0: 0, z1: t, holes }
    : {
      kind: 'slab', name: 'board', z0: 0, z1: t, holes,
      // The edge runs clockwise on screen; the other way round it is counter-clockwise in a frame whose y runs up.
      loop: reversed(board.shape.edges).map((e): LoopEdge => (e.t === 'line'
        ? { t: 'line', x0: exportX(board, e.x0), y0: exportY(board, e.y0), x1: exportX(board, e.x1), y1: exportY(board, e.y1) }
        : { t: 'arc', x0: exportX(board, e.x0), y0: exportY(board, e.y0), x1: exportX(board, e.x1), y1: exportY(board, e.y1), cx: exportX(board, e.cx), cy: exportY(board, e.cy), r: e.r, ccw: !e.cw })),
    }];
  for (const p of board.parts) {
    // A module pattern is rows of holes: nothing of it stands on the board.
    if (!(p.body.w > 0 && p.body.h > 0 && p.body.height > 0)) continue;
    const x = exportX(board, p.x);
    const y = exportY(board, p.y);
    const [z0, z1] = p.side === 'bottom' ? [-p.body.height, 0] : [t, t + p.body.height];
    if (p.body.round) out.push({ kind: 'cylinder', name: p.ref, x, y, r: p.body.w / 2, z0, z1 });
    else out.push({ kind: 'plate', name: p.ref, x0: x - p.body.w / 2, y0: y - p.body.h / 2, x1: x + p.body.w / 2, y1: y + p.body.h / 2, z0, z1, holes: [] });
  }
  return out;
}

const ngonArea = (r: number, n: number): number => (n / 2) * r * r * Math.sin((2 * Math.PI) / n);

type Arc = Extract<LoopEdge, { t: 'arc' }>;
/** How far an arc turns, radians. */
export function sweepOf(e: Arc): number {
  const a = Math.atan2(e.y1 - e.cy, e.x1 - e.cx) - Math.atan2(e.y0 - e.cy, e.x0 - e.cx);
  const turned = (((e.ccw ? a : -a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return turned < 1e-12 ? 2 * Math.PI : turned;
}

/** Area inside a counter-clockwise loop of lines and arcs, mm², exact. */
export function loopArea(loop: LoopEdge[]): number {
  let twice = 0;
  for (const e of loop) {
    twice += e.x0 * e.y1 - e.x1 * e.y0;
    if (e.t === 'arc') { const a = sweepOf(e); twice += (e.ccw ? 1 : -1) * e.r * e.r * (a - Math.sin(a)); }
  }
  return twice / 2;
}

/**
 * The loop as the polygon the STL holds, counter-clockwise: each arc in flat
 * sides (facetCount in outline.ts), every corner at a single-precision
 * number, which is what an STL file stores.
 */
export function loopPolygon(loop: LoopEdge[]): number[][] {
  const out: number[][] = [];
  for (const e of loop) {
    out.push([Math.fround(e.x0), Math.fround(e.y0)]);
    if (e.t !== 'arc') continue;
    const sweep = sweepOf(e);
    const n = facetCount(e.r, sweep);
    const a0 = Math.atan2(e.y0 - e.cy, e.x0 - e.cx);
    for (let k = 1; k < n; k++) {
      const a = a0 + (e.ccw ? 1 : -1) * (sweep * k) / n;
      out.push([Math.fround(e.cx + e.r * Math.cos(a)), Math.fround(e.cy + e.r * Math.sin(a))]);
    }
  }
  return out;
}

const polygonArea = (pts: number[][]): number => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/** Exact volume, mm³. With `facets`, the volume of the faceted solid the STL holds. */
export function volumeOf(s: Solid, facets?: number): number {
  const disc = (r: number) => (facets ? ngonArea(r, facets) : Math.PI * r * r);
  if (s.kind === 'cylinder') return disc(s.r) * (s.z1 - s.z0);
  let area = s.kind === 'slab' ? (facets ? polygonArea(loopPolygon(s.loop)) : loopArea(s.loop)) : (s.x1 - s.x0) * (s.y1 - s.y0);
  for (const h of s.holes) area -= disc(h.r);
  return area * (s.z1 - s.z0);
}

export type Tri = [number, number, number, number, number, number, number, number, number];

/**
 * A closed triangle mesh of one solid, outward-facing (counter-clockwise seen
 * from outside). The plate's faces are cut on the grid lines through each
 * hole's bounding square, and each square is stitched to its hole's polygon,
 * so every edge is shared by exactly two triangles.
 */
export function meshOf(s: Solid, facets = FACETS): Tri[] {
  const tris: Tri[] = [];
  const tri = (a: number[], b: number[], c: number[]) => { tris.push([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]]); };
  // A wall under the edge p → q of a loop: outward for a counter-clockwise outer loop.
  const wall = (p: number[], q: number[], z0: number, z1: number) => {
    tri([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1]);
    tri([p[0], p[1], z0], [q[0], q[1], z1], [p[0], p[1], z1]);
  };
  // The same flat triangle on the top face (as given) and on the bottom (reversed).
  const cap = (a: number[], b: number[], c: number[], z0: number, z1: number) => {
    tri([a[0], a[1], z1], [b[0], b[1], z1], [c[0], c[1], z1]);
    tri([a[0], a[1], z0], [c[0], c[1], z0], [b[0], b[1], z0]);
  };
  const ring = (x: number, y: number, r: number, start: number): number[][] =>
    Array.from({ length: facets }, (_, k) => {
      const a = start + (2 * Math.PI * k) / facets;
      return [x + r * Math.cos(a), y + r * Math.sin(a)];
    });

  if (s.kind === 'cylinder') {
    const pts = ring(s.x, s.y, s.r, 0);
    for (let k = 0; k < facets; k++) {
      const p = pts[k];
      const q = pts[(k + 1) % facets];
      cap([s.x, s.y], p, q, s.z0, s.z1);
      wall(p, q, s.z0, s.z1);
    }
    return tris;
  }

  if (s.kind === 'slab') {
    slabMesh(s, facets, cap, wall);
    return tris;
  }

  // Each hole sits in its own square; the squares must lie inside the plate and apart.
  const squares = s.holes.map((h) => ({ ...h, half: squareOf(h.r) }));
  squares.forEach((a, i) => {
    if (a.x - a.half < s.x0 || a.x + a.half > s.x1 || a.y - a.half < s.y0 || a.y + a.half > s.y1) throw new Error(`solid: a hole of ${s.name} is too close to its edge`);
    for (const b of squares.slice(i + 1)) {
      if (Math.abs(a.x - b.x) < a.half + b.half && Math.abs(a.y - b.y) < a.half + b.half) throw new Error(`solid: two holes of ${s.name} are too close`);
    }
  });
  const cuts = (lo: number, hi: number, extra: number[]) => [...new Set([lo, hi, ...extra])].sort((a, b) => a - b);
  const xs = cuts(s.x0, s.x1, squares.flatMap((q) => [q.x - q.half, q.x + q.half]));
  const ys = cuts(s.y0, s.y1, squares.flatMap((q) => [q.y - q.half, q.y + q.half]));

  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const cx = (xs[i] + xs[i + 1]) / 2;
      const cy = (ys[j] + ys[j + 1]) / 2;
      if (squares.some((q) => Math.abs(cx - q.x) < q.half && Math.abs(cy - q.y) < q.half)) continue;
      const a = [xs[i], ys[j]];
      const b = [xs[i + 1], ys[j]];
      const c = [xs[i + 1], ys[j + 1]];
      const d = [xs[i], ys[j + 1]];
      cap(a, b, c, s.z0, s.z1);
      cap(a, c, d, s.z0, s.z1);
    }
  }
  for (let i = 0; i + 1 < xs.length; i++) {
    wall([xs[i], s.y0], [xs[i + 1], s.y0], s.z0, s.z1);
    wall([xs[i + 1], s.y1], [xs[i], s.y1], s.z0, s.z1);
  }
  for (let j = 0; j + 1 < ys.length; j++) {
    wall([s.x1, ys[j]], [s.x1, ys[j + 1]], s.z0, s.z1);
    wall([s.x0, ys[j + 1]], [s.x0, ys[j]], s.z0, s.z1);
  }

  for (const q of squares) {
    // The square's boundary, counter-clockwise from its lower-left corner,
    // with the grid cuts that land on it.
    const within = (list: number[], lo: number, hi: number) => list.filter((v) => v > lo && v < hi);
    const x0 = q.x - q.half;
    const x1 = q.x + q.half;
    const y0 = q.y - q.half;
    const y1 = q.y + q.half;
    const outer: number[][] = [
      [x0, y0], ...within(xs, x0, x1).map((x) => [x, y0]),
      [x1, y0], ...within(ys, y0, y1).map((y) => [x1, y]),
      [x1, y1], ...within(xs, x0, x1).reverse().map((x) => [x, y1]),
      [x0, y1], ...within(ys, y0, y1).reverse().map((y) => [x0, y]),
    ];
    const m = outer.length;
    const angle = (p: number[]) => Math.atan2(p[1] - q.y, p[0] - q.x);
    const a0 = angle(outer[0]);
    const turn = (v: number) => { let d = v - a0; while (d < -1e-9) d += 2 * Math.PI; return d; };
    const oa = outer.map((p, k) => (k === 0 ? 0 : turn(angle(p))));
    oa.push(2 * Math.PI);
    const inner = ring(q.x, q.y, q.r, a0);     // starts on the ray through the first corner
    const ia = inner.map((_, k) => (2 * Math.PI * k) / facets);
    ia.push(2 * Math.PI);
    // Stitch the two loops by angle: each boundary point takes the hole
    // vertices nearer to it than to its neighbours, which it can always see.
    let i = 0;
    let j = 0;
    while (i < m || j < facets) {
      const takeInner = j < facets && (i === m || ia[j + 1] <= (oa[i] + oa[i + 1]) / 2 + 1e-9);
      if (takeInner) {
        cap(inner[(j + 1) % facets], inner[j % facets], outer[i % m], s.z0, s.z1);
        j += 1;
      } else {
        cap(outer[i % m], outer[(i + 1) % m], inner[j % facets], s.z0, s.z1);
        i += 1;
      }
    }
    for (let k = 0; k < facets; k++) wall(inner[(k + 1) % facets], inner[k], s.z0, s.z1);
  }
  return tris;
}

/**
 * A slab's faces. Its outline and its holes are cut by the vertical lines
 * through every corner into strips; between two neighbouring lines the board
 * is a stack of trapezoids, each between two edges. A trapezoid is cut into
 * triangles from the points every strip puts on its two upright sides, and
 * the walls are cut at the same points, so every edge of the mesh is shared
 * by exactly two triangles.
 */
function slabMesh(
  s: Extract<Solid, { kind: 'slab' }>, facets: number,
  cap: (a: number[], b: number[], c: number[], z0: number, z1: number) => void,
  wall: (p: number[], q: number[], z0: number, z1: number) => void,
) {
  const outer = loopPolygon(s.loop);
  // A hole runs clockwise, so that the board is on the left of every edge.
  const rings = s.holes.map((h) => Array.from({ length: facets }, (_, k) => {
    const a = -(2 * Math.PI * k) / facets;
    return [Math.fround(h.x + h.r * Math.cos(a)), Math.fround(h.y + h.r * Math.sin(a))];
  }));
  interface E { p: number[]; q: number[] }
  const edges: E[] = [];
  for (const ring of [outer, ...rings]) ring.forEach((p, i) => edges.push({ p, q: ring[(i + 1) % ring.length] }));
  const yAt = (e: E, x: number): number => (x === e.p[0] ? e.p[1] : x === e.q[0] ? e.q[1] : Math.fround(e.p[1] + ((x - e.p[0]) / (e.q[0] - e.p[0])) * (e.q[1] - e.p[1])));
  const xs = [...new Set(edges.map((e) => e.p[0]))].sort((a, b) => a - b);
  const at = new Map<number, Set<number>>(xs.map((x) => [x, new Set<number>()]));
  for (const e of edges) at.get(e.p[0])!.add(e.p[1]);

  // The trapezoids of each strip: pairs of edges, bottom and top, by the even-odd rule.
  const strips: Array<Array<[E, E]>> = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const xa = xs[i];
    const xb = xs[i + 1];
    const across = edges.filter((e) => Math.min(e.p[0], e.q[0]) <= xa && Math.max(e.p[0], e.q[0]) >= xb)
      .sort((e, f) => (yAt(e, xa) + yAt(e, xb)) - (yAt(f, xa) + yAt(f, xb)));
    if (across.length % 2) throw new Error(`solid: the outline of ${s.name} is not a closed loop clear of its holes`);
    const pairs: Array<[E, E]> = [];
    for (let k = 0; k < across.length; k += 2) pairs.push([across[k], across[k + 1]]);
    strips.push(pairs);
    for (const e of across) { at.get(xa)!.add(yAt(e, xa)); at.get(xb)!.add(yAt(e, xb)); }
  }
  const between = (x: number, lo: number, hi: number): number[] => [...at.get(x)!].filter((y) => y >= lo && y <= hi).sort((a, b) => a - b);
  strips.forEach((pairs, i) => {
    const xa = xs[i];
    const xb = xs[i + 1];
    for (const [lo, hi] of pairs) {
      const left = between(xa, yAt(lo, xa), yAt(hi, xa)).map((y) => [xa, y]);
      const right = between(xb, yAt(lo, xb), yAt(hi, xb)).map((y) => [xb, y]);
      let a = 0;
      let b = 0;
      while (a + 1 < left.length || b + 1 < right.length) {
        const upLeft = a + 1 < left.length && (b + 1 >= right.length || left[a + 1][1] <= right[b + 1][1]);
        if (upLeft) { cap(left[a], right[b], left[a + 1], s.z0, s.z1); a += 1; }
        else { cap(left[a], right[b], right[b + 1], s.z0, s.z1); b += 1; }
      }
    }
  });
  // Walls, cut where the strips cut the edge they stand under.
  for (const e of edges) {
    const upright = e.p[0] === e.q[0];
    const cuts = upright
      ? between(e.p[0], Math.min(e.p[1], e.q[1]), Math.max(e.p[1], e.q[1])).map((y) => [e.p[0], y])
      : xs.filter((x) => x >= Math.min(e.p[0], e.q[0]) && x <= Math.max(e.p[0], e.q[0])).map((x) => [x, yAt(e, x)]);
    const forward = upright ? e.q[1] > e.p[1] : e.q[0] > e.p[0];
    const run = forward ? cuts : cuts.reverse();
    for (let k = 0; k + 1 < run.length; k++) wall(run[k], run[k + 1], s.z0, s.z1);
  }
}

/** Volume enclosed by a mesh (divergence theorem); positive when it faces outward. */
export function meshVolume(tris: Tri[]): number {
  let v = 0;
  for (const t of tris) {
    v += t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6]);
  }
  return v / 6;
}

/** Binary STL of every solid, millimetres. */
export function stlOf(solids: Solid[], title = 'ZapLabs Studio board, millimetres'): Uint8Array {
  const tris = solids.flatMap((s) => meshOf(s));
  const out = new Uint8Array(84 + 50 * tris.length);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(title).slice(0, 80), 0);
  view.setUint32(80, tris.length, true);
  tris.forEach((t, k) => {
    const at = 84 + 50 * k;
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2];
    const vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    view.setFloat32(at, nx / len, true);
    view.setFloat32(at + 4, ny / len, true);
    view.setFloat32(at + 8, nz / len, true);
    for (let i = 0; i < 9; i++) view.setFloat32(at + 12 + 4 * i, t[i], true);
  });
  return out;
}
