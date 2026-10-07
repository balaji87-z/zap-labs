// P8f — pure PCB ratsnest/copper layout, extracted from PcbStage so the
// work can run memoized on the render thread for ordinary boards and inside
// a Web Worker (layout.worker.ts) for heavy ones — the plan's "worker threads
// for heavy layout work". Nearest-neighbour chaining is O(n²) over a net's
// pads, so a fat net (a big GND pour's 800 pads → 640k distance ops) is real
// main-thread work that must not run per render.
import type { CNet } from './model';

export interface Pad { pin: string; dx: number; dy: number }   // offsets in mm
export interface Pt { x: number; y: number }
export interface Footprint { w: number; h: number; pads: Pad[] }
export type PlaceMap = Map<string, Pt>;
export type FpMap = Map<string, Footprint>;

/** One net's visual: nearest-neighbour chain, its pad points, copper path. */
export interface NetArt {
  id: string;
  chain: Array<[Pt, Pt]>;
  pts: Array<{ pin: string; at: Pt }>;
  d: string;
}

/** Total connection points across all nets — reported for diagnostics. */
export function totalPts(nets: CNet[]): number {
  let t = 0;
  for (const n of nets) t += n.connections ? n.connections.length : 0;
  return t;
}

/**
 * Σ p² over nets — the real cost proxy for ratChain (each net's chaining is
 * O(p²)). Bench (node, 2026-10-07): 100k ≈ 3.4ms, 364k ≈ 3.2ms, 810k ≈ 9ms,
 * 2.25M ≈ 11.7ms (median) / 23.8ms (max) — so ~500k is where main-thread
 * work starts to threaten the frame budget and the worker earns its keep.
 */
export function chainCost(nets: CNet[]): number {
  let t = 0;
  for (const n of nets) {
    const p = n.connections ? n.connections.length : 0;
    t += p * p;
  }
  return t;
}

/** Nearest-neighbour chain over a net's pads — the ratsnest hairball, tamed. */
export function ratChain(points: Pt[]): Array<[Pt, Pt]> {
  if (points.length < 2) return [];
  const pts = [...points];
  const out: Array<[Pt, Pt]> = [];
  let cur = pts.shift()!;
  while (pts.length) {
    let bi = 0, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.hypot(p.x - cur.x, p.y - cur.y); if (d < bd) { bd = d; bi = i; } });
    const nx = pts.splice(bi, 1)[0];
    out.push([cur, nx]);
    cur = nx;
  }
  return out;
}

/**
 * Ratsnest + estimated copper per net (mm coordinates; the view scales them).
 * `roundPath` is injected (PcbStage passes schematic.mjs's roundedPath) so the
 * worker and the unit tests share this module without pulling viewer assets.
 */
export function computeNetArt(
  nets: CNet[],
  place: PlaceMap,
  fpMap: FpMap,
  roundPath: (pts: Pt[], r: number) => string,
): NetArt[] {
  const out: NetArt[] = [];
  for (const n of nets) {
    const pts: Array<{ pin: string; at: Pt }> = [];
    for (const cn of n.connections || []) {
      if (!cn || !cn.componentId) continue;
      const p = place.get(cn.componentId);
      const fp = fpMap.get(cn.componentId);
      if (!p || !fp) continue;
      const pad = fp.pads.find((x) => x.pin === cn.pinId) || fp.pads[0];
      if (pad) pts.push({ pin: cn.pinId || pad.pin, at: { x: p.x + pad.dx, y: p.y + pad.dy } });
    }
    if (pts.length < 2) continue;
    const chain = ratChain(pts.map((p) => p.at));
    const d = roundPath(chain.map(([a]) => a).concat(chain.length ? [chain[chain.length - 1][1]] : []), 1.2);
    out.push({ id: n.id, chain, pts, d });
  }
  return out;
}
