// The board as solids (P18): the plate with its mounting holes and one body
// per part, for the 3D exports. Each solid is described exactly (a plate with
// round holes, a box, an upright cylinder) so its volume is known in closed
// form; the STL writer facets the round faces and the faceted volume is known
// in closed form too. Nothing is approximated silently.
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

export type Solid =
  | { kind: 'plate'; name: string; x0: number; y0: number; x1: number; y1: number; z0: number; z1: number; holes: Array<{ x: number; y: number; r: number }> }
  | { kind: 'cylinder'; name: string; x: number; y: number; r: number; z0: number; z1: number };

export const FACETS = 48;   // sides of a faceted circle in the STL

export function solidsOf(board: Board): Solid[] {
  const size = boardSize(board);
  const t = board.thickness;
  const out: Solid[] = [{
    kind: 'plate', name: 'board', x0: 0, y0: 0, x1: size.w, y1: size.h, z0: 0, z1: t,
    holes: board.holes.map((h) => ({ x: exportX(board, h.x), y: exportY(board, h.y), r: h.d / 2 })),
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

/** Exact volume, mm³. With `facets`, the volume of the faceted solid the STL holds. */
export function volumeOf(s: Solid, facets?: number): number {
  const disc = (r: number) => (facets ? ngonArea(r, facets) : Math.PI * r * r);
  if (s.kind === 'cylinder') return disc(s.r) * (s.z1 - s.z0);
  let area = (s.x1 - s.x0) * (s.y1 - s.y0);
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

  // Each hole sits in its own square; the squares must lie inside the plate and apart.
  const squares = s.holes.map((h) => ({ ...h, half: Math.max(h.r + 0.6, 1.25 * h.r) }));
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
