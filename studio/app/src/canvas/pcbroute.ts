// Two-layer autorouter (P18). Deterministic: the same board always routes the
// same way. It turns the board's nets into real copper (tracks and vias) or
// says which connections it could not make; it never draws copper it did not
// find a legal path for.
//
// Method: each net's pads are joined by a minimum spanning tree; the tree's
// connections are routed shortest first over a square grid (8 directions, two
// layers, vias at a cost) with A*. A connection may start from and end on any
// copper its two sides already have, so nets branch.
//
// Clearance is kept by distance, not by counting cells: every grid node
// records its exact distance to the nearest copper of the nearest net and to
// the nearest copper of any other net. A node is usable by a net when a track
// centred there keeps the rule from everyone else's copper; the test is
// widened by half a grid diagonal so the straight run between two usable
// nodes is clear too (a point d away from both ends of a segment of length L
// is at least sqrt(d² − L²/4) from its middle).
//
// Not here: rip-up and retry, length matching, copper pours, manual editing.
// The result is derived from the design each time and is not stored.
// pcbcheck.ts re-measures the finished copper without this grid.

import type { Design } from './model';
import type { Board, BoardPad, Pt } from './pcb.ts';
import { minClearanceMm, minDrillMm, minTraceMm, parseSelector, rulesOf, selMatches, widthChain } from './rules.ts';
import type { RuleRow } from './rules.ts';

export interface NetRule { width: number; clearance: number }

export interface RouteRules {
  nets: NetRule[];          // per board net
  minTrace: number;
  minClearance: number;
  minDrill: number;
  clearance: number;        // for copper that is on no net (unused pads)
  viaDrill: number;
  viaDia: number;
  edge: number;             // copper to board edge
  hole: number;             // copper to a non-plated hole's wall
}

export interface Track { net: number; layer: 0 | 1; width: number; pts: Pt[] }   // layer 0 = top
export interface Via { net: number; x: number; y: number; d: number; drill: number }
export interface Unrouted { net: number; a: number; b: number; reason: 'blocked' | 'no-path' | 'budget' }

export interface Routing {
  tracks: Track[];
  vias: Via[];
  unrouted: Unrouted[];     // pad index pairs the router could not join
  connections: number;
  routed: number;
  grid: number;
  expansions: number;
  rules: RouteRules;
}

export const DEFAULT_TRACK = 0.25;
export const DEFAULT_CLEARANCE = 0.2;
export const EDGE_KEEPOUT = 0.5;
export const HOLE_KEEPOUT = 0.3;
const VIA_DRILL = 0.4;
const VIA_ANNULAR = 0.2;

const positive = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Width and clearance per board net from the design rules: a width rule or the
 * net's own width wins over the default; nothing goes under the fab minimums.
 * A board net that stands for several design nets takes the widest of them.
 */
export function routeRulesOf(design: Design | undefined, board: Board): RouteRules {
  const meta = rulesOf(design);
  const minTrace = minTraceMm(meta);
  const minClearance = minClearanceMm(meta);
  const minDrill = minDrillMm(meta);
  const rows = (Array.isArray(meta.rules) ? meta.rules : []) as RuleRow[];
  const dnets = new Map((Array.isArray(design?.nets) ? design!.nets! : []).filter(Boolean).map((n) => [n.id, n]));
  const defaultClr = Math.max(DEFAULT_CLEARANCE, minClearance);

  const nets = board.nets.map((bn) => {
    let width = 0;
    let clearance = 0;
    for (const id of bn.ids) {
      const n = dnets.get(id);
      if (!n) continue;
      const chain = widthChain(design, { ownWidth: n.width, ownWidthLabel: 'net', netName: n.name, netClass: n.netClass });
      if (chain.length > 1) width = Math.max(width, chain[chain.length - 1].mm);
      let clr: number | null = null;
      for (const important of [false, true]) {
        for (const row of rows) {
          const p = parseSelector(row.sel);
          const mm = positive(row.mm);
          if (!p || mm === null || row.prop !== 'clearance' || !!row.important !== important) continue;
          if (selMatches(p, { netName: n.name, netClass: n.netClass })) clr = mm;
        }
      }
      if (clr !== null) clearance = Math.max(clearance, clr);
    }
    return {
      width: Math.max(minTrace, width || DEFAULT_TRACK),
      clearance: Math.max(minClearance, clearance || defaultClr),
    };
  });
  const viaDrill = Math.max(VIA_DRILL, minDrill);
  return {
    nets, minTrace, minClearance, minDrill, clearance: defaultClr,
    viaDrill, viaDia: viaDrill + 2 * VIA_ANNULAR, edge: EDGE_KEEPOUT, hole: HOLE_KEEPOUT,
  };
}

/** A net's pads as a minimum spanning tree: pad index pairs with their length. */
export function spanningTree(pads: BoardPad[], members: number[]): Array<{ a: number; b: number; len: number }> {
  const out: Array<{ a: number; b: number; len: number }> = [];
  if (members.length < 2) return out;
  const inTree = new Array<boolean>(members.length).fill(false);
  const best = new Array<number>(members.length).fill(Infinity);
  const link = new Array<number>(members.length).fill(0);
  inTree[0] = true;
  let last = 0;
  for (let step = 1; step < members.length; step++) {
    const p = pads[members[last]];
    let pick = -1;
    for (let i = 0; i < members.length; i++) {
      if (inTree[i]) continue;
      const q = pads[members[i]];
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d < best[i]) { best[i] = d; link[i] = last; }
      if (pick < 0 || best[i] < best[pick]) pick = i;
    }
    inTree[pick] = true;
    out.push({ a: members[link[pick]], b: members[pick], len: best[pick] });
    last = pick;
  }
  return out;
}

export interface RouteOptions {
  grid?: number;            // mm; default 0.25, doubled until the board fits MAX_NODES
  budget?: number;          // A* expansions for the whole board
  perConnection?: number;   // A* expansions for one connection
}

const MAX_NODES = 1_200_000;      // per layer; also keeps layer*N + node under 2^22 for the heap key
const SLACK = 0.005;              // mm kept beyond every rule, against rounding
const STRAIGHT = 1000;
const DIAGONAL = 1414;
const TURN = 300;
const VIA_COST_MM = 4;            // a via costs as much as this much track
const GREED = 1.05;
const HEAP_SHIFT = 4194304;       // 2^22
const DIRS: Array<[number, number, number]> = [
  [1, 0, STRAIGHT], [-1, 0, STRAIGHT], [0, 1, STRAIGHT], [0, -1, STRAIGHT],
  [1, 1, DIAGONAL], [1, -1, DIAGONAL], [-1, 1, DIAGONAL], [-1, -1, DIAGONAL],
];

/** Min-heap of numbers (f · 2^22 + state): ties break on the state, so order is fixed. */
class Heap {
  a: number[] = [];
  push(v: number) {
    const a = this.a;
    let i = a.length;
    a.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p] <= v) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = v;
  }
  pop(): number {
    const a = this.a;
    const top = a[0];
    const v = a.pop()!;
    const n = a.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && a[c + 1] < a[c]) c += 1;
        if (a[c] >= v) break;
        a[i] = a[c];
        i = c;
      }
      a[i] = v;
    }
    return top;
  }
  get size() { return this.a.length; }
}

export function routeBoard(board: Board, rules: RouteRules, opts: RouteOptions = {}): Routing {
  const { outline, pads } = board;
  const W = outline.maxX - outline.minX;
  const H = outline.maxY - outline.minY;
  let g = opts.grid && opts.grid > 0 ? opts.grid : 0.25;
  while ((Math.floor(W / g) + 1) * (Math.floor(H / g) + 1) > MAX_NODES) g *= 2;
  const nx = Math.floor(W / g) + 1;
  const ny = Math.floor(H / g) + 1;
  const N = nx * ny;
  const X = (ix: number) => outline.minX + ix * g;
  const Y = (iy: number) => outline.minY + iy * g;

  const K = board.nets.length;
  const HOLE = K + pads.length;                    // one id for every non-plated hole
  const idOf = (pad: BoardPad) => (pad.net >= 0 ? pad.net : K + pad.index);
  const clr = new Float64Array(HOLE + 1).fill(rules.clearance);
  rules.nets.forEach((r, i) => { clr[i] = r.clearance; });
  clr[HOLE] = rules.hole;
  let clrMax = rules.hole;
  for (let i = 0; i < HOLE; i++) clrMax = Math.max(clrMax, clr[i]);
  const viaR = rules.viaDia / 2;
  let halfMax = viaR;
  for (const r of rules.nets) halfMax = Math.max(halfMax, r.width / 2);
  const half = g * Math.SQRT1_2;                   // half a grid diagonal: the longest step and the longest stub
  const REACH = halfMax + clrMax + 2 * half + 4 * SLACK;

  // Per layer and node: nearest copper's net and distance, and the distance to
  // the nearest copper of any OTHER net than that one.
  const n1 = new Int32Array(2 * N).fill(-1);
  const d1 = new Float32Array(2 * N).fill(Infinity);
  const d2 = new Float32Array(2 * N).fill(Infinity);
  const noVia = new Uint8Array(N);
  const viaNet = new Int32Array(N).fill(-1);

  const mark = (layer: number, id: number, box: [number, number, number, number], dist: (x: number, y: number) => number, reach = REACH) => {
    const ix0 = Math.max(0, Math.ceil((box[0] - reach - outline.minX) / g));
    const ix1 = Math.min(nx - 1, Math.floor((box[2] + reach - outline.minX) / g));
    const iy0 = Math.max(0, Math.ceil((box[1] - reach - outline.minY) / g));
    const iy1 = Math.min(ny - 1, Math.floor((box[3] + reach - outline.minY) / g));
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const d = dist(X(ix), Y(iy));
        if (d >= reach) continue;
        const s = layer * N + iy * nx + ix;
        if (n1[s] === id) { if (d < d1[s]) d1[s] = d; }
        else if (d < d1[s]) { d2[s] = d1[s]; d1[s] = d; n1[s] = id; }
        else if (d < d2[s]) d2[s] = d;
      }
    }
  };
  const padDist = (p: BoardPad) => (x: number, y: number) => {
    if (p.shape === 'circle') return Math.max(0, Math.hypot(x - p.x, y - p.y) - p.w / 2);
    return Math.hypot(Math.max(0, Math.abs(x - p.x) - p.w / 2), Math.max(0, Math.abs(y - p.y) - p.h / 2));
  };
  const forbidVias = (box: [number, number, number, number], dist: (x: number, y: number) => number, within: number) => {
    const ix0 = Math.max(0, Math.ceil((box[0] - within - outline.minX) / g));
    const ix1 = Math.min(nx - 1, Math.floor((box[2] + within - outline.minX) / g));
    const iy0 = Math.max(0, Math.ceil((box[1] - within - outline.minY) / g));
    const iy1 = Math.min(ny - 1, Math.floor((box[3] + within - outline.minY) / g));
    for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) if (dist(X(ix), Y(iy)) < within) noVia[iy * nx + ix] = 1;
  };

  for (const p of pads) {
    const box: [number, number, number, number] = [p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2];
    mark(0, idOf(p), box, padDist(p));
    if (p.drill > 0) mark(1, idOf(p), box, padDist(p));
    // No via in or against a pad, whoever's it is: solder wicks into one, and
    // its hole must not meet the pad's.
    forbidVias(box, padDist(p), viaR + 0.2);
  }
  for (const h of board.holes) {
    const box: [number, number, number, number] = [h.x - h.d / 2, h.y - h.d / 2, h.x + h.d / 2, h.y + h.d / 2];
    const dist = (x: number, y: number) => Math.max(0, Math.hypot(x - h.x, y - h.y) - h.d / 2);
    mark(0, HOLE, box, dist);
    mark(1, HOLE, box, dist);
  }

  /** Can copper of half-width `hw` on net `net` sit on this node (and `extra` mm around it)? */
  const free = (layer: number, i: number, net: number, hw: number, extra: number): boolean => {
    const ix = i % nx;
    const iy = (i - ix) / nx;
    const edge = Math.min(ix * g, W - ix * g, iy * g, H - iy * g);
    if (edge < hw + rules.edge + SLACK + extra) return false;
    const s = layer * N + i;
    const near = n1[s];
    if (near < 0) return true;
    const need = (c: number) => {
      const base = hw + c + SLACK;
      return Math.max(Math.sqrt(base * base + half * half), base + extra);
    };
    const own = clr[net];
    const all = need(Math.max(own, clrMax));
    if (near === net) return d2[s] >= all;
    if (d1[s] >= all) return true;
    if (d1[s] < need(Math.max(own, clr[near]))) return false;
    return d2[s] >= all;   // rules differ between nets: stay clear of whatever else is near
  };

  // ── connections, shortest first ──────────────────────────────────────────────
  const jobs: Array<{ net: number; a: number; b: number; len: number }> = [];
  board.nets.forEach((net, i) => { for (const e of spanningTree(pads, net.pads)) jobs.push({ net: i, ...e }); });
  jobs.sort((p, q) => (p.len - q.len) || (p.net - q.net) || (p.a - q.a) || (p.b - q.b));

  // Copper already joined: pads by union-find, plus the grid states their tracks cover.
  const group = pads.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  const groupPads = new Map<number, number[]>(pads.map((_, i) => [i, [i]]));
  const groupStates = new Map<number, number[]>();

  const gCost = new Int32Array(2 * N);
  const seen = new Int32Array(2 * N);        // search id that wrote gCost
  const done = new Int32Array(2 * N);        // search id that settled the state
  const goal = new Int32Array(2 * N);        // search id for which the state is a target
  const from = new Int32Array(2 * N);
  const dirOf = new Int8Array(2 * N);

  const tracks: Track[] = [];
  const vias: Via[] = [];
  const unrouted: Unrouted[] = [];
  const budget = opts.budget ?? 4_000_000;
  const perConnection = opts.perConnection ?? 400_000;
  const viaCost = Math.round((VIA_COST_MM / g) * STRAIGHT);
  let expansions = 0;
  let search = 0;

  /** The grid states where a group's copper can be picked up, with the pad a stub must reach (-1: none). */
  const access = (r: number, net: number, hw: number): Map<number, number> => {
    const out = new Map<number, number>();
    for (const pi of groupPads.get(r) || []) {
      const p = pads[pi];
      const fx = (p.x - outline.minX) / g;
      const fy = (p.y - outline.minY) / g;
      for (const ix of new Set([Math.floor(fx), Math.ceil(fx)])) {
        for (const iy of new Set([Math.floor(fy), Math.ceil(fy)])) {
          if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) continue;
          const i = iy * nx + ix;
          const stub = Math.hypot(X(ix) - p.x, Y(iy) - p.y);
          for (const layer of p.drill > 0 ? [0, 1] : [0]) {
            if (free(layer, i, net, hw, stub) && !out.has(layer * N + i)) out.set(layer * N + i, pi);
          }
        }
      }
    }
    // A point on the group's own track is a junction only while a new run
    // leaving it would still be clear of what was routed since.
    for (const s of groupStates.get(r) || []) if (free(s >= N ? 1 : 0, s % N, net, hw, 0)) out.set(s, -1);
    return out;
  };

  const addTrack = (net: number, layer: number, width: number, pts: Pt[]) => {
    const clean: Pt[] = [];
    for (const p of pts) {
      const last = clean[clean.length - 1];
      if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) continue;
      // Drop the middle of three points on one line.
      const prev = clean[clean.length - 2];
      if (prev && Math.abs((last.x - prev.x) * (p.y - last.y) - (last.y - prev.y) * (p.x - last.x)) < 1e-9
        && (last.x - prev.x) * (p.x - last.x) + (last.y - prev.y) * (p.y - last.y) > 0) clean.pop();
      clean.push({ x: p.x, y: p.y });
    }
    if (clean.length < 2) return;
    tracks.push({ net, layer: layer as 0 | 1, width, pts: clean });
    const hw = width / 2;
    for (let k = 1; k < clean.length; k++) {
      const a = clean[k - 1];
      const b = clean[k];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      mark(layer, net, [Math.min(a.x, b.x) - hw, Math.min(a.y, b.y) - hw, Math.max(a.x, b.x) + hw, Math.max(a.y, b.y) + hw], (x, y) => {
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
        return Math.max(0, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) - hw);
      });
    }
  };

  for (const job of jobs) {
    const ra = root(job.a);
    const rb = root(job.b);
    if (ra === rb) continue;
    const rule = rules.nets[job.net];
    const hw = rule.width / 2;
    const starts = access(ra, job.net, hw);
    const ends = access(rb, job.net, hw);
    if (!starts.size || !ends.size) { unrouted.push({ net: job.net, a: job.a, b: job.b, reason: 'blocked' }); continue; }
    if (expansions >= budget) { unrouted.push({ net: job.net, a: job.a, b: job.b, reason: 'budget' }); continue; }

    search += 1;
    const target = pads[job.b];
    const tx = Math.round((target.x - outline.minX) / g);
    const ty = Math.round((target.y - outline.minY) / g);
    const estimate = (i: number) => {
      const ix = i % nx;
      const dx = Math.abs(ix - tx);
      const dy = Math.abs((i - ix) / nx - ty);
      // Slightly overweighted: on open board every staircase between two pads
      // costs the same, and an exact estimate would walk all of them.
      return Math.round(GREED * Math.max(0, STRAIGHT * Math.abs(dx - dy) + DIAGONAL * Math.min(dx, dy) - 2 * DIAGONAL));
    };
    for (const s of ends.keys()) goal[s] = search;
    const heap = new Heap();
    for (const s of starts.keys()) {
      gCost[s] = 0; seen[s] = search; from[s] = -1; dirOf[s] = -1;
      heap.push(estimate(s % N) * HEAP_SHIFT + s);
    }

    let hit = -1;
    let used = 0;
    let reason: Unrouted['reason'] = 'no-path';
    while (heap.size) {
      const s = heap.pop() % HEAP_SHIFT;
      if (done[s] === search) continue;
      done[s] = search;
      if (goal[s] === search) { hit = s; break; }
      used += 1;
      if (used > perConnection || expansions + used > budget) { reason = 'budget'; break; }
      const layer = s >= N ? 1 : 0;
      const i = s - layer * N;
      const ix = i % nx;
      const iy = (i - ix) / nx;
      const cost = gCost[s];
      for (let d = 0; d < 8; d++) {
        const jx = ix + DIRS[d][0];
        const jy = iy + DIRS[d][1];
        if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) continue;
        const j = jy * nx + jx;
        const t = layer * N + j;
        if (done[t] === search) continue;
        const c = cost + DIRS[d][2] + (dirOf[s] >= 0 && dirOf[s] !== d ? TURN : 0);
        if (seen[t] === search && gCost[t] <= c) continue;
        if (goal[t] !== search && !free(layer, j, job.net, hw, 0)) continue;
        gCost[t] = c; seen[t] = search; from[t] = s; dirOf[t] = d;
        heap.push((c + estimate(j)) * HEAP_SHIFT + t);
      }
      // Change layer: free through this net's own via, otherwise a new via if one fits.
      const t = (1 - layer) * N + i;
      if (done[t] !== search) {
        const reuse = viaNet[i] === job.net;
        const c = cost + (reuse ? 0 : viaCost);
        if (!(seen[t] === search && gCost[t] <= c)
          && (reuse
            ? free(1 - layer, i, job.net, hw, 0)
            : !noVia[i] && free(0, i, job.net, viaR, 0) && free(1, i, job.net, viaR, 0))) {
          gCost[t] = c; seen[t] = search; from[t] = s; dirOf[t] = -1;
          heap.push((c + estimate(i)) * HEAP_SHIFT + t);
        }
      }
    }
    expansions += used;
    if (hit < 0) { unrouted.push({ net: job.net, a: job.a, b: job.b, reason }); continue; }

    // ── the path as copper ────────────────────────────────────────────────────────
    const path: number[] = [];
    for (let s = hit; s >= 0; s = from[s]) path.push(s);
    path.reverse();
    const pt = (s: number): Pt => { const i = s % N; const ix = i % nx; return { x: X(ix), y: Y((i - ix) / nx) }; };
    const startPad = starts.get(path[0])!;
    const endPad = ends.get(hit)!;
    let run: Pt[] = startPad >= 0 ? [{ x: pads[startPad].x, y: pads[startPad].y }] : [];
    let runLayer = path[0] >= N ? 1 : 0;
    for (let k = 0; k < path.length; k++) {
      const s = path[k];
      const layer = s >= N ? 1 : 0;
      if (layer !== runLayer) {
        addTrack(job.net, runLayer, rule.width, run);
        const i = s % N;
        if (viaNet[i] !== job.net) {
          const c = pt(s);
          vias.push({ net: job.net, x: c.x, y: c.y, d: rules.viaDia, drill: rules.viaDrill });
          viaNet[i] = job.net;
          const box: [number, number, number, number] = [c.x - viaR, c.y - viaR, c.x + viaR, c.y + viaR];
          const dist = (x: number, y: number) => Math.max(0, Math.hypot(x - c.x, y - c.y) - viaR);
          mark(0, job.net, box, dist);
          mark(1, job.net, box, dist);
          forbidVias(box, dist, viaR + 0.25);
        }
        run = [];
        runLayer = layer;
      }
      run.push(pt(s));
    }
    if (endPad >= 0) run.push({ x: pads[endPad].x, y: pads[endPad].y });
    addTrack(job.net, runLayer, rule.width, run);

    const merged = [...(groupStates.get(ra) || []), ...(groupStates.get(rb) || []), ...path];
    const mergedPads = [...(groupPads.get(ra) || []), ...(groupPads.get(rb) || [])];
    group[rb] = ra;
    groupStates.delete(rb);
    groupPads.delete(rb);
    groupStates.set(ra, merged);
    groupPads.set(ra, mergedPads);
  }

  return {
    tracks, vias, unrouted,
    connections: jobs.length, routed: jobs.length - unrouted.length,
    grid: g, expansions, rules,
  };
}
