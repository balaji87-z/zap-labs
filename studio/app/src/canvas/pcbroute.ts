// The autorouter (P18; rip-up and retry P20; four layers P27). It routes on
// the copper layers the board has (board.layers: two, or four), and every
// layer is a signal layer. A via goes through the whole board, so it takes
// its place on every layer. Deterministic: the same
// board always routes the same way.
//
// Four layers are used in two steps. First the board is routed on its two
// outer layers alone, rip-up included: that is, track for track, what the
// same board gets on two layers. Only if connections are then still open are
// the inner layers opened, the open connections tried again on all four, and
// rip-up run once more. So a four-layer board is never left with more open
// connections than the same board on two layers, and its inner layers carry
// tracks only where the outer two did not suffice, which leaves them whole
// for planes otherwise. It turns the board's nets into real copper
// (tracks and vias) or says which connections it could not make; it never
// draws copper it did not find a legal path for.
//
// Method: each net's pads are joined by a minimum spanning tree; the tree's
// connections are routed shortest first over a square grid (8 directions, the
// board's layers, vias at a cost) with A*. A connection may start from and end on any
// copper its two sides already have, so nets branch.
//
// Clearance is kept by distance, not by counting cells. Every grid node
// records, per layer, how far the nearest copper is and whose it is, and how
// far the nearest copper of any other net is; and the same pair again with
// each copper's own clearance taken off its distance, so a net with a wide
// clearance pushes others back without everyone else paying for it. A node is
// usable by a net when a track centred there keeps the larger of the two
// nets' clearances from everyone else's copper; the test is widened by half a
// grid diagonal so the straight run between two usable nodes is clear too (a
// point d away from both ends of a segment of length L is at least
// sqrt(d² − L²/4) from its middle).
//
// Rip-up and retry: a connection that found no way is searched for again with
// other nets' tracks and vias passable at a price (pads, holes and the edge
// stay solid). The nets that path runs into are taken up, the connection is
// routed, and those nets are routed again. The result is kept if fewer
// connections are left unrouted than before, and a few times when the count
// is the same but a different connection is now the open one (it gets its own
// retry); otherwise the board is put back exactly as it was. So a retry never
// leaves more unrouted than it found. Retries are bounded: a fixed number of
// attempts, and no more search steps than the first pass used (with a floor
// for small boards and a ceiling for large ones).
//
// Fixed copper (hand-drawn or locked tracks and vias, pcbmanual.ts) is on the
// board before the first connection is routed. Other nets keep their clearance
// from it like from a pad, rip-up never takes it up, and pads it already joins
// are not joined again. Whether it joins them is judged from where its ends
// lie (in a pad, in a via, on another fixed track of the net); anything subtler
// is left to pcbcheck.ts, and the worst a missed join costs is a spare track.
//
// One given connection (RouteOptions.connect): instead of the board's nets,
// a single path is searched between two given ends, round the pads, the holes
// and the fixed copper, and returned like routed copper. pcbmanual.ts lays
// stored copper again with it when the pad it ended on has moved. It is on
// the same grid as the board's routing, and an end on a fine-pitch pad leaves
// it the same way.
//
// Planes (fab.ts): on a four-layer board a poured net is routed after the
// pour is laid. RouteOptions.nets names the nets to route and
// RouteOptions.joined the pads a plane already joins, which are then one
// piece of copper from the start; the connections left are those between
// such pieces, shortest first. What a plane really joins is decided by the
// copper check from the finished copper, never here.
//
// Not here: length matching. The ground pour is laid over the finished routing
// by pcbpour.ts. Apart from fixed copper the result is derived from the design
// each time and is not stored. pcbcheck.ts re-measures the finished copper
// without this grid.

import type { Design } from './model';
import { padLayers } from './pcb.ts';
import type { Board, BoardPad, Pt } from './pcb.ts';
import { insetAt, segInset } from './outline.ts';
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

// `manual`: stored in the design (hand-drawn or locked), not the router's to move; `id` is its stored id.
export interface Track { net: number; layer: number; width: number; pts: Pt[]; manual?: boolean; id?: string }   // layer: 0 top, 1 bottom, 2 and 3 inner (pcb.ts)
export interface Via { net: number; x: number; y: number; d: number; drill: number; manual?: boolean; id?: string }
export interface Unrouted { net: number; a: number; b: number; reason: 'blocked' | 'no-path' | 'budget' }

/** One rectangle of poured copper, board coordinates (y down), mm. */
export interface PourRect { x0: number; y0: number; x1: number; y1: number }

/** A copper pour: the union of its rectangles, all on one layer and one net. */
export interface Pour {
  net: number;
  layer: number;
  rects: PourRect[];
  minWidth: number;         // no strip of it is narrower
  area: number;             // mm²
  islands: number;          // areas that reached no copper of the net and were removed
  relieved: number;         // pads of the net the pour reaches by thermal spokes
  relievedSmd: number;      // how many of those are surface-mount pads (of parts on the pour's side)
  thermalGap: number;
  spoke: number;
}

export interface Routing {
  tracks: Track[];
  vias: Via[];
  unrouted: Unrouted[];     // pad index pairs the router could not join
  connections: number;
  routed: number;
  grid: number;
  expansions: number;
  rules: RouteRules;
  ripup?: { tried: number; kept: number };   // rip-up attempts made, and how many improved the board
  outerLeft?: number;       // four layers: the connections still open when only the outer two had been used
  byPlane?: number;         // four layers with a pour: the connections a plane makes, with no track of their own (fab.ts)
  pours?: Pour[];           // present when the board asks for a pour; empty when none could be made
  pourNote?: string;        // why no pour was made
  orphans?: string[];       // ids of stored copper whose net the board no longer has
  offLayer?: string[];      // ids of stored tracks on a layer the board does not have (an inner layer of a board that is back to two)
  followed?: { moved: number; rerouted: number; stretched: number };   // stored connections re-shaped to reach a pad that moved (pcbmanual.ts)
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

/**
 * The shortest links that make one piece of a net whose pads are already
 * partly joined: `pieceOf` gives each pad's piece. Pads in one piece get no
 * link; the pieces are joined by the shortest pad-to-pad links between them.
 */
export function piecesTree(pads: BoardPad[], members: number[], pieceOf: (pad: number) => number): Array<{ a: number; b: number; len: number }> {
  const links: Array<{ a: number; b: number; len: number }> = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      if (pieceOf(members[i]) === pieceOf(members[j])) continue;
      const p = pads[members[i]];
      const q = pads[members[j]];
      links.push({ a: members[i], b: members[j], len: Math.hypot(p.x - q.x, p.y - q.y) });
    }
  }
  links.sort((p, q) => (p.len - q.len) || (p.a - q.a) || (p.b - q.b));
  const link = new Map<number, number>();
  const find = (i: number): number => { const up = link.get(i); if (up === undefined || up === i) return i; const r = find(up); link.set(i, r); return r; };
  const out: Array<{ a: number; b: number; len: number }> = [];
  for (const e of links) {
    const ra = find(pieceOf(e.a));
    const rb = find(pieceOf(e.b));
    if (ra === rb) continue;
    link.set(ra, rb);
    out.push(e);
  }
  return out;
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
  ripup?: number;           // rip-up attempts for the board; 0 routes each connection once and stops
  fixed?: { tracks: Track[]; vias: Via[] };   // copper that is already there and stays: routed around, never taken up
  connect?: Connect;        // route this one connection and nothing else
  nets?: readonly number[]; // route the connections of these nets only; absent: every net
  joined?: number[][];      // pads (by index, each list one net's) that copper outside the router's hands already joins: a plane
}

/** Where a given connection ends: a point (a pad's centre, or a place on other copper of the net) and the layers it may be reached on. */
export interface RouteEnd { x: number; y: number; layers: readonly number[] }

/** One connection between two given ends, at the net's width; `layers` are the ones its path may use (absent: all). */
export interface Connect { net: number; a: RouteEnd; b: RouteEnd; layers?: readonly number[] }

const MAX_NODES = 1_200_000;      // per layer; two layers of them stay under 2^22 for the heap key, four under 2^23
const SLACK = 0.005;              // mm kept beyond every rule, against rounding
const STRAIGHT = 1000;
const DIAGONAL = 1414;
const TURN = 300;
const VIA_COST_MM = 4;            // a via costs as much as this much track
const GREED = 1.05;
const HEAP_SHIFT_2 = 4194304;     // 2^22: the heap key's room for a state on two layers,
const HEAP_SHIFT_4 = 8388608;     // 2^23: and on four
const RIP_ATTEMPTS = 40;          // rip-up attempts per board
const RIP_ROUNDS = 3;             // passes over the connections still unrouted
const RIP_BUDGET = 1_500_000;     // A* expansions the rip-up pass may add at most,
const RIP_SHARE = 1;               // and at most this many times what the first pass used,
const RIP_FLOOR = 150_000;        // but always this many
const RIP_MM = 12;                // crossing one blocked node costs as much as this much track: few nets are taken up
const RIP_SIDEWAYS = 4;           // retries kept although they only moved which connection is open
const NARROW_PAD = 0.5;           // mm: a surface-mount pad narrower than this is one the grid is lined up with
const ESCAPE_REACH = 1;           // mm beyond a pad's end its track may run on the pad's axis before it joins the grid
const ESCAPE_STEP = 0.05;         // mm between the points such a run is measured at
const PENDING = 0;
const ROUTED = 1;
const FAILED = 2;
const DIRS: Array<[number, number, number]> = [
  [1, 0, STRAIGHT], [-1, 0, STRAIGHT], [0, 1, STRAIGHT], [0, -1, STRAIGHT],
  [1, 1, DIAGONAL], [1, -1, DIAGONAL], [-1, 1, DIAGONAL], [-1, -1, DIAGONAL],
];

/** Min-heap of numbers (f · shift + state): ties break on the state, so order is fixed. */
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

type Dist = (x: number, y: number) => number;
type Rect = [number, number, number, number];
/** One piece of copper (or a hole) on one layer, as the grid sees it. */
interface Shape { id: number; layer: number; box: Rect; dist: Dist; alive: boolean }
interface Field { nA: Int32Array; a1: Float32Array; a2: Float32Array; nB: Int32Array; b1: Float32Array; b2: Float32Array }
interface Job {
  net: number; a: number; b: number; len: number;
  state: number;
  reason: Unrouted['reason'];
  tracks: Track[];
  vias: Via[];
  shapes: Shape[];
  viaNodes: number[];
  path: number[];
  flood: number;            // expansions its last failed search used
}

export function routeBoard(board: Board, rules: RouteRules, opts: RouteOptions = {}): Routing {
  const { outline, pads } = board;
  const W = outline.maxX - outline.minX;
  const H = outline.maxY - outline.minY;
  let g = opts.grid && opts.grid > 0 ? opts.grid : 0.25;
  while ((Math.floor(W / g) + 1) * (Math.floor(H / g) + 1) > MAX_NODES) g *= 2;
  // The grid starts at the outline's corner, moved by less than a step so
  // that its lines run down the middle of the board's narrow surface-mount
  // pads: a fine-pitch pad can only be left along its own axis, and a track
  // that is on a grid line there needs no step sideways beside its
  // neighbours. A board with no such pad keeps the corner itself.
  const lineUp = (alongX: boolean): number => {
    const votes = new Map<number, number>();
    for (const p of pads) {
      if (p.drill > 0 || p.shape !== 'rect' || (p.w > p.h) !== alongX || Math.min(p.w, p.h) >= NARROW_PAD) continue;
      const off = alongX ? p.y - outline.minY : p.x - outline.minX;
      // Counted in tenths of a micron, finer than any pad position in the library.
      const step = Math.round((off - Math.floor(off / g) * g) * 1e4) % Math.round(g * 1e4);
      votes.set(step, (votes.get(step) || 0) + 1);
    }
    let best = 0;
    for (const [step, n] of votes) if (n > (votes.get(best) || 0) || (n === votes.get(best) && step < best)) best = step;
    return best / 1e4;
  };
  const offX = lineUp(false);
  const offY = lineUp(true);
  const x0 = outline.minX + offX;
  const y0 = outline.minY + offY;
  const nx = Math.floor((W - offX) / g) + 1;
  const ny = Math.floor((H - offY) / g) + 1;
  const N = nx * ny;
  const layers = board.layers;
  const L = layers.length;                         // states are layer number * N + node; the numbers are 0 … L − 1
  const HEAP_SHIFT = L > 2 ? HEAP_SHIFT_4 : HEAP_SHIFT_2;
  const layerAt = (s: number): number => (s >= N ? Math.floor(s / N) : 0);
  const X = (ix: number) => x0 + ix * g;
  const Y = (iy: number) => y0 + iy * g;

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

  // Per layer and node, two measures of the copper around it. A: the distance
  // to the nearest copper, whose it is, and the distance to the nearest copper
  // of any OTHER net. B: the same three for sqrt(d² − half²) less that copper's
  // own clearance, which is what is left for a track's half-width when the
  // other net's rule is the larger one.
  const newField = (): Field => ({
    nA: new Int32Array(L * N).fill(-1), a1: new Float32Array(L * N).fill(Infinity), a2: new Float32Array(L * N).fill(Infinity),
    nB: new Int32Array(L * N).fill(-1), b1: new Float32Array(L * N).fill(Infinity), b2: new Float32Array(L * N).fill(Infinity),
  });
  const cur = newField();                          // every piece of copper on the board
  let base: Field | null = null;                   // pads and holes only: what a rip-up cannot move
  const noViaFixed = new Uint8Array(N);
  const noViaRouted = new Uint16Array(N);          // how many routed vias forbid a new one here
  const viaNet = new Int32Array(N).fill(-1);

  const span = (box: Rect, reach: number): Rect => [
    Math.max(0, Math.ceil((box[0] - reach - x0) / g)),
    Math.max(0, Math.ceil((box[1] - reach - y0) / g)),
    Math.min(nx - 1, Math.floor((box[2] + reach - x0) / g)),
    Math.min(ny - 1, Math.floor((box[3] + reach - y0) / g)),
  ];
  /** Record a shape in a field, inside `clip` (grid indices) when given. The result does not depend on the order shapes arrive in. */
  const mark = (f: Field, sh: Shape, clip?: Rect) => {
    let [ix0, iy0, ix1, iy1] = span(sh.box, REACH);
    if (clip) { ix0 = Math.max(ix0, clip[0]); iy0 = Math.max(iy0, clip[1]); ix1 = Math.min(ix1, clip[2]); iy1 = Math.min(iy1, clip[3]); }
    const id = sh.id;
    const c = clr[id];
    const off = sh.layer * N;
    const { nA, a1, a2, nB, b1, b2 } = f;
    for (let iy = iy0; iy <= iy1; iy++) {
      const y = Y(iy);
      for (let ix = ix0; ix <= ix1; ix++) {
        const d = sh.dist(X(ix), y);
        if (d >= REACH) continue;
        const s = off + iy * nx + ix;
        if (nA[s] === id) { if (d < a1[s]) a1[s] = d; }
        else if (d < a1[s]) { a2[s] = a1[s]; a1[s] = d; nA[s] = id; }
        else if (d < a2[s]) a2[s] = d;
        const b = Math.sqrt(Math.max(0, d * d - half * half)) - c;
        if (nB[s] === id) { if (b < b1[s]) b1[s] = b; }
        else if (b < b1[s]) { b2[s] = b1[s]; b1[s] = b; nB[s] = id; }
        else if (b < b2[s]) b2[s] = b;
      }
    }
  };
  const padDist = (p: BoardPad): Dist => (x, y) => {
    if (p.shape === 'circle') return Math.max(0, Math.hypot(x - p.x, y - p.y) - p.w / 2);
    // A rounded rectangle is its inner rectangle grown by the corner radius.
    const k = p.r || 0;
    return Math.max(0, Math.hypot(Math.max(0, Math.abs(x - p.x) - (p.w / 2 - k)), Math.max(0, Math.abs(y - p.y) - (p.h / 2 - k))) - k);
  };
  const circleDist = (cx: number, cy: number, r: number): Dist => (x, y) => Math.max(0, Math.hypot(x - cx, y - cy) - r);
  const eachNear = (box: Rect, dist: Dist, within: number, visit: (i: number) => void) => {
    const [ix0, iy0, ix1, iy1] = span(box, within);
    for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) if (dist(X(ix), Y(iy)) < within) visit(iy * nx + ix);
  };

  const fixedShapes: Shape[] = [];
  for (const p of pads) {
    const box: Rect = [p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2];
    const dist = padDist(p);
    for (const layer of padLayers(p, layers)) fixedShapes.push({ id: idOf(p), layer, box, dist, alive: true });
    // No via in or against a pad, whoever's it is: solder wicks into one, and
    // its hole must not meet the pad's.
    eachNear(box, dist, viaR + 0.2, (i) => { noViaFixed[i] = 1; });
  }
  for (const h of board.holes) {
    const box: Rect = [h.x - h.d / 2, h.y - h.d / 2, h.x + h.d / 2, h.y + h.d / 2];
    const dist = circleDist(h.x, h.y, h.d / 2);
    for (const layer of layers) fixedShapes.push({ id: HOLE, layer, box, dist, alive: true });
  }
  const strokeDist = (a: Pt, b: Pt, hw: number): Dist => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    return (x, y) => {
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
      return Math.max(0, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) - hw);
    };
  };
  const strokeBox = (a: Pt, b: Pt, hw: number): Rect => [Math.min(a.x, b.x) - hw, Math.min(a.y, b.y) - hw, Math.max(a.x, b.x) + hw, Math.max(a.y, b.y) + hw];
  const fixedTracks = (opts.fixed?.tracks || []).filter((t) => t.net >= 0 && t.net < K && layers.includes(t.layer) && t.pts.length >= 2 && t.width > 0);
  const fixedVias = (opts.fixed?.vias || []).filter((v) => v.net >= 0 && v.net < K && v.d > 0);
  for (const t of fixedTracks) {
    for (let k = 1; k < t.pts.length; k++) {
      fixedShapes.push({ id: t.net, layer: t.layer, box: strokeBox(t.pts[k - 1], t.pts[k], t.width / 2), dist: strokeDist(t.pts[k - 1], t.pts[k], t.width / 2), alive: true });
    }
  }
  for (const v of fixedVias) {
    const box: Rect = [v.x - v.d / 2, v.y - v.d / 2, v.x + v.d / 2, v.y + v.d / 2];
    const dist = circleDist(v.x, v.y, v.d / 2);
    for (const layer of layers) fixedShapes.push({ id: v.net, layer, box, dist, alive: true });
    eachNear(box, dist, viaR + 0.25, (i) => { noViaFixed[i] = 1; });
  }
  for (const sh of fixedShapes) mark(cur, sh);

  /** What a track of half-width `hw` on `net` needs of measure A at a node it is centred on. */
  const needOf = (net: number, hw: number): number => {
    const b = hw + clr[net] + SLACK;
    return Math.sqrt(b * b + half * half);
  };
  const clearIn = (f: Field, s: number, net: number, needA: number, needB: number): boolean =>
    (f.nA[s] === net ? f.a2[s] : f.a1[s]) >= needA && (f.nB[s] === net ? f.b2[s] : f.b1[s]) >= needB;
  // The board edge. A rectangle is four limits. Any other outline is measured
  // at every node: how far inside the true edge it is. Between two nodes a
  // corner that points into the board can be nearer than at either of them,
  // so a node on such a board must be clear by the same margin of half a
  // step that needOf keeps from copper.
  const edgeIn = board.shape.plain ? null : new Float32Array(N);
  if (edgeIn) for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) edgeIn[iy * nx + ix] = insetAt(board.shape, X(ix), Y(iy));
  const edgeNeed = (m: number): number => Math.sqrt(m * m + half * half);
  const inside = (ix: number, iy: number, hw: number): boolean => {
    const m = hw + rules.edge + SLACK;
    if (edgeIn) return edgeIn[iy * nx + ix] >= edgeNeed(m);
    const px = offX + ix * g;
    const py = offY + iy * g;
    return px >= m && W - px >= m && py >= m && H - py >= m;
  };
  /** Does a stub from p to q of half-width `hw` stay inside the edge? On a rectangle the two ends say so; elsewhere it is measured whole. */
  const stubInside = (p: Pt, q: Pt, hw: number): boolean => !edgeIn || segInset(board.shape, p.x, p.y, q.x, q.y) >= hw + rules.edge + SLACK;

  // ── connections, shortest first ──────────────────────────────────────────────
  const jobs: Job[] = [];
  // Pads a plane joins are one piece before anything is routed: the piece is named by its first pad.
  const planePiece = new Map<number, number>();
  for (const list of opts.joined || []) for (const pi of list) planePiece.set(pi, list[0]);
  board.nets.forEach((net, i) => {
    if (opts.nets && !opts.nets.includes(i)) return;
    const tree = planePiece.size && net.pads.some((pi) => planePiece.has(pi))
      ? piecesTree(pads, net.pads, (pi) => planePiece.get(pi) ?? pi)
      : spanningTree(pads, net.pads);
    for (const e of tree) jobs.push({ net: i, ...e, state: PENDING, reason: 'no-path', tracks: [], vias: [], shapes: [], viaNodes: [], path: [], flood: 0 });
  });
  jobs.sort((p, q) => (p.len - q.len) || (p.net - q.net) || (p.a - q.a) || (p.b - q.b));
  const netJobs: number[][] = board.nets.map(() => []);
  jobs.forEach((j, i) => netJobs[j.net].push(i));

  // Copper already joined: pads by union-find, plus the grid states their tracks cover.
  const group = pads.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  const groupPads = new Map<number, number[]>(pads.map((_, i) => [i, [i]]));
  const groupStates = new Map<number, number[]>();

  // Pads the fixed copper joins before anything is routed. A fixed track joins
  // whatever one of its points lies in: a pad on its layer, a via, another
  // fixed track of the net on its layer; a via joins the pad it stands in.
  if (fixedTracks.length || fixedVias.length) {
    const TOUCH = 1e-6;
    board.nets.forEach((net, ni) => {
      const ts = fixedTracks.filter((t) => t.net === ni);
      const vs = fixedVias.filter((v) => v.net === ni);
      if (!ts.length && !vs.length) return;
      // Nodes: the net's pads, then its fixed tracks, then its fixed vias.
      const P = net.pads.length;
      const link = Array.from({ length: P + ts.length + vs.length }, (_, i) => i);
      const find = (i: number): number => (link[i] === i ? i : (link[i] = find(link[i])));
      const join = (a: number, b: number) => { link[find(a)] = find(b); };
      const onTrack = (t: Track, x: number, y: number): boolean => {
        for (let k = 1; k < t.pts.length; k++) if (strokeDist(t.pts[k - 1], t.pts[k], t.width / 2)(x, y) <= TOUCH) return true;
        return false;
      };
      ts.forEach((t, ti) => {
        for (const q of t.pts) {
          net.pads.forEach((pi, k) => { if (padLayers(pads[pi], layers).includes(t.layer) && padDist(pads[pi])(q.x, q.y) <= TOUCH) join(P + ti, k); });
          vs.forEach((v, vi) => { if (Math.hypot(q.x - v.x, q.y - v.y) <= v.d / 2 + TOUCH) join(P + ti, P + ts.length + vi); });
          ts.forEach((u, ui) => { if (ui !== ti && u.layer === t.layer && onTrack(u, q.x, q.y)) join(P + ti, P + ui); });
        }
      });
      vs.forEach((v, vi) => {
        net.pads.forEach((pi, k) => { if (padDist(pads[pi])(v.x, v.y) <= TOUCH) join(P + ts.length + vi, k); });
      });
      const first = new Map<number, number>();     // component → its first pad
      net.pads.forEach((pi, k) => {
        const c = find(k);
        if (!first.has(c)) { first.set(c, pi); return; }
        const head = first.get(c)!;
        group[pi] = head;
        groupPads.get(head)!.push(pi);
        groupPads.delete(pi);
      });
    });
  }
  for (const list of opts.joined || []) {
    const head = root(list[0]);
    for (const pi of list.slice(1)) {
      const r = root(pi);
      if (r === head) continue;
      group[r] = head;
      groupPads.get(head)!.push(...(groupPads.get(r) || []));
      groupPads.delete(r);
    }
  }
  const group0 = group.slice();
  const groupPads0 = new Map([...groupPads].map(([r, list]) => [r, list.slice()]));
  let routedShapes: Shape[] = [];

  const gCost = new Int32Array(L * N);
  const seen = new Int32Array(L * N);        // search id that wrote gCost
  const done = new Int32Array(L * N);        // search id that settled the state
  const goal = new Int32Array(L * N);        // search id for which the state is a target
  const from = new Int32Array(L * N);
  const dirOf = new Int8Array(L * N);

  const budget = opts.budget ?? 4_000_000;
  const perConnection = opts.perConnection ?? 400_000;
  const viaCost = Math.round((VIA_COST_MM / g) * STRAIGHT);
  const ripCost = Math.round((RIP_MM / g) * STRAIGHT);
  let limit = budget;                        // expansions the board may have used by now
  let expansions = 0;
  let search = 0;
  let lastReason: Unrouted['reason'] = 'no-path';
  let lastUsed = 0;

  // ── leaving a pad ───────────────────────────────────────────────────────────
  // A track ends on the pad's centre, which is rarely a grid node, so its last
  // run is a short stub from one of the nodes around the centre. The stub is
  // measured against the copper near it directly: at three points, which bounds
  // its distance to a shape from below to within a few microns.
  const stubGap = (sh: Shape, p: Pt, q: Pt): number => {
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len > 2 * half + 1e-9) {
      // A run along a pad's axis is longer than a stub: more points, the same bound between each two.
      const n = Math.ceil(len / ESCAPE_STEP);
      const h2 = (len / (2 * n)) ** 2;
      let best = Infinity;
      let prev = sh.dist(p.x, p.y);
      for (let i = 1; i <= n; i++) {
        const d = sh.dist(p.x + ((q.x - p.x) * i) / n, p.y + ((q.y - p.y) * i) / n);
        best = Math.min(best, Math.sqrt(Math.max(0, Math.min(prev, d) ** 2 - h2)));
        prev = d;
      }
      return best;
    }
    const dp = sh.dist(p.x, p.y);
    const dm = sh.dist((p.x + q.x) / 2, (p.y + q.y) / 2);
    const dq = sh.dist(q.x, q.y);
    const h = Math.hypot(q.x - p.x, q.y - p.y) / 4;
    const lo = (a: number, b: number) => Math.sqrt(Math.max(0, Math.min(a, b) ** 2 - h * h));
    return Math.min(lo(dp, dm), lo(dm, dq));
  };
  /** The nets whose copper in `list` a stub from p to q on this layer would be too close to. */
  const stubHits = (list: Shape[], layer: number, net: number, hw: number, p: Pt, q: Pt, into?: Set<number>): boolean => {
    let hit = false;
    for (const sh of list) {
      if (sh.layer !== layer || sh.id === net) continue;
      const need = hw + Math.max(clr[net], clr[sh.id]) + SLACK;
      const r = need + g;
      if (Math.max(p.x, q.x) < sh.box[0] - r || Math.min(p.x, q.x) > sh.box[2] + r || Math.max(p.y, q.y) < sh.box[1] - r || Math.min(p.y, q.y) > sh.box[3] + r) continue;
      if (stubGap(sh, p, q) >= need) continue;
      if (!into) return true;
      into.add(sh.id);
      hit = true;
    }
    return hit;
  };
  const nearFixed = new Map<number, Shape[]>();
  const fixedNear = (pi: number): Shape[] => {
    let list = nearFixed.get(pi);
    if (!list) {
      const p = pads[pi];
      const r = REACH + g;
      list = fixedShapes.filter((sh) => sh.id !== idOf(p) && p.x >= sh.box[0] - r && p.x <= sh.box[2] + r && p.y >= sh.box[1] - r && p.y <= sh.box[3] + r);
      nearFixed.set(pi, list);
    }
    return list;
  };

  // ── leaving a fine-pitch pad ───────────────────────────────────────────────
  // Between the pads of a 0.5 mm pitch package no grid node is far enough from
  // the neighbours for a track to be centred on it, yet a track down the
  // middle of the pad clears them. So when none of the nodes round a
  // surface-mount pad's centre can be used, the track may run along the pad's
  // long axis to beyond its end and step across to a node there. Both runs
  // are measured against the copper near them like any stub. `elbow` holds
  // the point where such a run turns, by node and pad.
  const elbow = new Map<number, Pt>();
  const elbowKey = (s: number, pi: number): number => s * pads.length + pi;
  const stubRun = (pi: number, s: number): Pt[] => {
    const e = elbow.get(elbowKey(s, pi));
    return e ? [pads[pi], e, pt(s)] : [pads[pi], pt(s)];
  };

  /** Adds to `out`, under `tag` (a pad, or -1), the grid states round the point `p` from which a stub to it is clear on one of `layers`. */
  const stubStates = (out: Map<number, number>, tag: number, p: Pt, layers: readonly number[], near: Shape[], net: number, hw: number, soft: boolean) => {
    const f = soft ? base! : cur;
    const needA = needOf(net, hw);
    const needB = hw + SLACK;
    const fx = (p.x - x0) / g;
    const fy = (p.y - y0) / g;
    for (const ix of new Set([Math.floor(fx), Math.ceil(fx)])) {
      for (const iy of new Set([Math.floor(fy), Math.ceil(fy)])) {
        if (ix < 0 || iy < 0 || ix >= nx || iy >= ny || !inside(ix, iy, hw)) continue;
        const i = iy * nx + ix;
        const q = { x: X(ix), y: Y(iy) };
        for (const layer of layers) {
          const s = layer * N + i;
          if (out.has(s) || !clearIn(f, s, net, needA, needB)) continue;
          if (!stubInside(p, q, hw)) continue;
          if (stubHits(near, layer, net, hw, p, q)) continue;
          if (!soft && stubHits(routedShapes, layer, net, hw, p, q)) continue;
          out.set(s, tag);
          if (tag >= 0) elbow.delete(elbowKey(s, tag));
        }
      }
    }
  };

  const nearAxis = new Map<number, Shape[]>();
  /** Adds to `out` the first node on `layer` beyond each end of the surface-mount pad `pi` that a run along its axis and a step across can reach. */
  const escapes = (out: Map<number, number>, pi: number, layer: number, net: number, hw: number, soft: boolean) => {
    const f = soft ? base! : cur;
    const needA = needOf(net, hw);
    const needB = hw + SLACK;
    const p = pads[pi];
    const along = p.w > p.h;                      // the long axis is x
    const halfLen = (along ? p.w : p.h) / 2;
    let near = nearAxis.get(pi);
    if (!near) {
      const r = halfLen + ESCAPE_REACH + REACH + g;
      near = fixedShapes.filter((sh) => sh.id !== idOf(p) && p.x >= sh.box[0] - r && p.x <= sh.box[2] + r && p.y >= sh.box[1] - r && p.y <= sh.box[3] + r);
      nearAxis.set(pi, near);
    }
    const centre = along ? p.x : p.y;
    const origin = along ? x0 : y0;
    const across = ((along ? p.y : p.x) - (along ? y0 : x0)) / g;
    // The grid line nearer the axis first, and the lower one when they are
    // equally near: every pad of a row then steps the same way, and their
    // tracks stay a pitch apart. The other line only if that one has no node.
    const lo = Math.floor(across);
    const rows = across === lo ? [lo] : across - lo <= 0.5 ? [lo, lo + 1] : [lo + 1, lo];
    for (const dir of [-1, 1]) {
      const first = dir > 0 ? Math.ceil((centre + halfLen - origin) / g) : Math.floor((centre - halfLen - origin) / g);
      let found = false;
      for (const row of rows) {
        for (let k = 0; !found && k * g <= ESCAPE_REACH; k++) {
          const ix = along ? first + dir * k : row;
          const iy = along ? row : first + dir * k;
          if (ix < 0 || iy < 0 || ix >= nx || iy >= ny || !inside(ix, iy, hw)) break;
          const s = layer * N + iy * nx + ix;
          if (out.has(s) || !clearIn(f, s, net, needA, needB)) continue;
          const q = { x: X(ix), y: Y(iy) };
          const e = along ? { x: q.x, y: p.y } : { x: p.x, y: q.y };
          if (!stubInside(p, e, hw) || !stubInside(e, q, hw)) continue;
          if (stubHits(near, layer, net, hw, p, e) || stubHits(near, layer, net, hw, e, q)) continue;
          if (!soft && (stubHits(routedShapes, layer, net, hw, p, e) || stubHits(routedShapes, layer, net, hw, e, q))) continue;
          out.set(s, pi);
          elbow.set(elbowKey(s, pi), e);
          found = true;
        }
      }
    }
  };

  /**
   * Adds to `out` the grid states from which the pad `pi` can be reached on
   * one of `layers`: the nodes round its centre, or, when a surface-mount pad
   * has none of those, the ones beyond its ends.
   */
  const padStates = (out: Map<number, number>, pi: number, layers: readonly number[], net: number, hw: number, soft: boolean) => {
    const p = pads[pi];
    const before = out.size;
    stubStates(out, pi, p, layers, fixedNear(pi), net, hw, soft);
    if (out.size === before && p.drill === 0 && p.shape === 'rect' && p.w !== p.h) {
      for (const layer of padLayers(p, board.layers)) if (layers.includes(layer)) escapes(out, pi, layer, net, hw, soft);
    }
  };

  /**
   * The grid states where a group's copper can be picked up, with the pad a
   * stub must reach (-1: none). `soft` asks only that pads and holes allow it.
   */
  const access = (r: number, net: number, hw: number, soft: boolean): Map<number, number> => {
    const out = new Map<number, number>();
    const f = soft ? base! : cur;
    const needA = needOf(net, hw);
    const needB = hw + SLACK;
    for (const pi of groupPads.get(r) || []) padStates(out, pi, padLayers(pads[pi], layers).filter((l) => layerOpen[l]), net, hw, soft);
    // A point on the group's own track is a junction only while a new run
    // leaving it would still be clear of what was routed since.
    for (const s of groupStates.get(r) || []) {
      const i = s % N;
      const ix = i % nx;
      if (layerOpen[layerAt(s)] && inside(ix, (i - ix) / nx, hw) && clearIn(f, s, net, needA, needB)) out.set(s, -1);
    }
    return out;
  };

  // ── the search ────────────────────────────────────────────────────────────────
  // The layers a path may run on. One given connection: the ones it names. A
  // four-layer board: the outer two until they have been tried, then all.
  const outerFirst = L > 2 && !opts.connect;
  const layerOpen = Array.from({ length: L }, (_, l) => (opts.connect ? !opts.connect.layers || opts.connect.layers.includes(l) : !outerFirst || l === layers[0] || l === layers[L - 1]));
  /** Is a via of this net clear of everything in the field at node i, on every layer it goes through? */
  const viaClear = (f: Field, i: number, net: number, viaA: number, viaB: number): boolean => {
    for (let l = 0; l < L; l++) if (!clearIn(f, l * N + i, net, viaA, viaB)) return false;
    return true;
  };
  // `soft`: other nets' tracks and vias may be crossed at ripCost a node; pads,
  // holes, the edge and other vias' keep-outs stay solid. Returns the state it
  // reached, or -1 with lastReason set. `cap` bounds this one search.
  const astar = (job: Pick<Job, 'net'>, target: Pt, starts: Map<number, number>, ends: Map<number, number>, soft: boolean, cap = perConnection): number => {
    search += 1;
    const net = job.net;
    const hw = rules.nets[net].width / 2;
    const needA = needOf(net, hw);
    const needB = hw + SLACK;
    const viaA = needOf(net, viaR);
    const viaB = viaR + SLACK;
    const mT = hw + rules.edge + SLACK;
    const mV = viaR + rules.edge + SLACK;
    const nT = edgeNeed(mT);
    const hard = soft ? base! : cur;
    const tx = Math.round((target.x - x0) / g);
    const ty = Math.round((target.y - y0) / g);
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

    let used = 0;
    lastReason = 'no-path';
    while (heap.size) {
      const s = heap.pop() % HEAP_SHIFT;
      if (done[s] === search) continue;
      done[s] = search;
      if (goal[s] === search) { expansions += used; lastUsed = used; return s; }
      used += 1;
      if (used > cap || expansions + used > limit) { lastReason = 'budget'; break; }
      const layer = layerAt(s);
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
        let c = cost + DIRS[d][2] + (dirOf[s] >= 0 && dirOf[s] !== d ? TURN : 0);
        if (seen[t] === search && gCost[t] <= c) continue;
        if (soft || goal[t] !== search) {
          if (edgeIn) {
            if (edgeIn[j] < nT) continue;
          } else {
            const px = offX + jx * g;
            const py = offY + jy * g;
            if (px < mT || W - px < mT || py < mT || H - py < mT) continue;
          }
          if (!clearIn(hard, t, net, needA, needB)) continue;
          if (soft && !clearIn(cur, t, net, needA, needB)) {
            c += ripCost;
            if (seen[t] === search && gCost[t] <= c) continue;
          }
        }
        gCost[t] = c; seen[t] = search; from[t] = s; dirOf[t] = d;
        heap.push((c + estimate(j)) * HEAP_SHIFT + t);
      }
      // Change layer: free through this net's own via, otherwise a new via if
      // one fits. A via goes through the board, so it reaches every layer and
      // must be clear on every layer.
      for (let other = 0; other < L; other++) {
        if (other === layer || !layerOpen[other]) continue;
        const t = other * N + i;
        if (done[t] === search) continue;
        const reuse = viaNet[i] === net;
        let c = cost + (reuse ? 0 : viaCost);
        if (seen[t] === search && gCost[t] <= c) continue;
        if (reuse) {
          if (!clearIn(hard, t, net, needA, needB)) continue;
          if (soft && !clearIn(cur, t, net, needA, needB)) c += ripCost;
        } else {
          if (noViaFixed[i] || noViaRouted[i]) break;
          if (edgeIn) {
            if (edgeIn[i] < mV) break;
          } else {
            const px = offX + ix * g;
            const py = offY + iy * g;
            if (px < mV || W - px < mV || py < mV || H - py < mV) break;
          }
          if (!viaClear(hard, i, net, viaA, viaB)) break;
          if (soft && !viaClear(cur, i, net, viaA, viaB)) c += 2 * ripCost;
        }
        if (seen[t] === search && gCost[t] <= c) continue;
        gCost[t] = c; seen[t] = search; from[t] = s; dirOf[t] = -1;
        heap.push((c + estimate(i)) * HEAP_SHIFT + t);
      }
    }
    expansions += used;
    lastUsed = used;
    return -1;
  };

  const pathTo = (hit: number): number[] => {
    const path: number[] = [];
    for (let s = hit; s >= 0; s = from[s]) path.push(s);
    return path.reverse();
  };
  const pt = (s: number): Pt => { const i = s % N; const ix = i % nx; return { x: X(ix), y: Y((i - ix) / nx) }; };

  // ── paths as copper ─────────────────────────────────────────────────────────
  const lay = (sh: Shape, job: Job) => {
    mark(cur, sh);
    job.shapes.push(sh);
    routedShapes.push(sh);
  };
  const addTrack = (job: Job, layer: number, width: number, pts: Pt[]) => {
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
    job.tracks.push({ net: job.net, layer, width, pts: clean });
    const hw = width / 2;
    for (let k = 1; k < clean.length; k++) {
      const a = clean[k - 1];
      const b = clean[k];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      lay({
        id: job.net, layer, alive: true,
        box: [Math.min(a.x, b.x) - hw, Math.min(a.y, b.y) - hw, Math.max(a.x, b.x) + hw, Math.max(a.y, b.y) + hw],
        dist: (x, y) => {
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
          return Math.max(0, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) - hw);
        },
      }, job);
    }
  };
  const viaBox = (c: Pt): Rect => [c.x - viaR, c.y - viaR, c.x + viaR, c.y + viaR];
  const viaKeepOut = (i: number, delta: number) => {
    const c = pt(i);
    eachNear(viaBox(c), circleDist(c.x, c.y, viaR), viaR + 0.25, (j) => { noViaRouted[j] += delta; });
  };
  const addVia = (job: Job, i: number) => {
    const c = pt(i);
    job.vias.push({ net: job.net, x: c.x, y: c.y, d: rules.viaDia, drill: rules.viaDrill });
    job.viaNodes.push(i);
    viaNet[i] = job.net;
    const dist = circleDist(c.x, c.y, viaR);
    for (const layer of layers) lay({ id: job.net, layer, box: viaBox(c), dist, alive: true }, job);
    viaKeepOut(i, 1);
  };

  /** Route one connection on the board as it stands. True when its two pads are joined. */
  const routeJob = (job: Job): boolean => {
    const ra = root(job.a);
    const rb = root(job.b);
    if (ra === rb) { job.state = ROUTED; return true; }
    job.state = FAILED;
    const rule = rules.nets[job.net];
    const hw = rule.width / 2;
    const starts = access(ra, job.net, hw, false);
    const ends = access(rb, job.net, hw, false);
    if (!starts.size || !ends.size) { job.reason = 'blocked'; return false; }
    if (expansions >= limit) { job.reason = 'budget'; return false; }
    const hit = astar(job, pads[job.b], starts, ends, false);
    if (hit < 0) { job.reason = lastReason; job.flood = lastUsed; return false; }

    const path = pathTo(hit);
    const startPad = starts.get(path[0])!;
    const endPad = ends.get(hit)!;
    let run: Pt[] = startPad >= 0 ? stubRun(startPad, path[0]).slice(0, -1).map((q) => ({ x: q.x, y: q.y })) : [];
    let runLayer = layerAt(path[0]);
    for (const s of path) {
      const layer = layerAt(s);
      if (layer !== runLayer) {
        addTrack(job, runLayer, rule.width, run);
        if (viaNet[s % N] !== job.net) addVia(job, s % N);
        run = [];
        runLayer = layer;
      }
      run.push(pt(s));
    }
    if (endPad >= 0) for (const q of stubRun(endPad, hit).slice(0, -1).reverse()) run.push({ x: q.x, y: q.y });
    addTrack(job, runLayer, rule.width, run);
    job.path = path;
    job.state = ROUTED;

    const merged = [...(groupStates.get(ra) || []), ...(groupStates.get(rb) || []), ...path];
    const mergedPads = [...(groupPads.get(ra) || []), ...(groupPads.get(rb) || [])];
    group[rb] = ra;
    groupStates.delete(rb);
    groupPads.delete(rb);
    groupStates.set(ra, merged);
    groupPads.set(ra, mergedPads);
    return true;
  };

  // ── one given connection: its two ends are points, reached by a stub like a pad ──
  if (opts.connect) {
    const c = opts.connect;
    const width = rules.nets[c.net].width;
    const job: Job = { net: c.net, a: -1, b: -1, len: 0, state: FAILED, reason: 'no-path', tracks: [], vias: [], shapes: [], viaNodes: [], path: [], flood: 0 };
    // An end at the centre of one of the net's pads is reached as the
    // autorouter reaches that pad, along its axis when it is a fine-pitch one.
    const [starts, ends] = [c.a, c.b].map((e) => {
      const out = new Map<number, number>();
      const open = e.layers.filter((l) => layers.includes(l));
      const pi = pads.findIndex((p) => p.net === c.net && Math.abs(p.x - e.x) <= 1e-6 && Math.abs(p.y - e.y) <= 1e-6);
      if (pi >= 0) {
        padStates(out, pi, open, c.net, width / 2, false);
      } else {
        const r = REACH + g;
        const near = fixedShapes.filter((sh) => e.x >= sh.box[0] - r && e.x <= sh.box[2] + r && e.y >= sh.box[1] - r && e.y <= sh.box[3] + r);
        stubStates(out, -1, e, open, near, c.net, width / 2, false);
      }
      return out;
    });
    const hit = starts.size && ends.size ? astar(job, c.b, starts, ends, false) : -1;
    if (hit >= 0) {
      const path = pathTo(hit);
      // From an end to its node: the stub, by way of the turn beyond a fine-pitch pad when there is one.
      const lead = (e: RouteEnd, pi: number, s: number): Pt[] => [{ x: e.x, y: e.y }, ...(pi >= 0 ? stubRun(pi, s).slice(1, -1).map((q) => ({ x: q.x, y: q.y })) : [])];
      let run: Pt[] = lead(c.a, starts.get(path[0])!, path[0]);
      let runLayer = -1;
      for (const s of path) {
        const layer = layerAt(s);
        if (runLayer >= 0 && layer !== runLayer) {
          addTrack(job, runLayer, width, run);
          addVia(job, s % N);
          run = [];
        }
        runLayer = layer;
        run.push(pt(s));
      }
      run.push(...lead(c.b, ends.get(hit)!, hit).reverse());
      addTrack(job, runLayer, width, run);
    }
    return {
      tracks: [...fixedTracks, ...job.tracks], vias: [...fixedVias, ...job.vias], unrouted: [],
      connections: 1, routed: hit >= 0 ? 1 : 0, grid: g, expansions, rules,
    };
  }

  for (const job of jobs) routeJob(job);

  // ── rip-up and retry ──────────────────────────────────────────────────────────
  const left = () => { let n = 0; for (const j of jobs) if (j.state !== ROUTED) n += 1; return n; };

  /** Take up every track and via of these nets; their connections are open again. */
  const rip = (nets: number[]) => {
    const dirty: Array<[number, Rect]> = [];
    for (const k of nets) {
      for (const ji of netJobs[k]) {
        const job = jobs[ji];
        for (const sh of job.shapes) { sh.alive = false; dirty.push([sh.layer, span(sh.box, REACH)]); }
        for (const i of job.viaNodes) { viaNet[i] = -1; viaKeepOut(i, -1); }
        job.tracks = []; job.vias = []; job.shapes = []; job.viaNodes = []; job.path = [];
        job.state = PENDING;
      }
      for (const p of board.nets[k].pads) {
        group[p] = group0[p];
        const its = groupPads0.get(p);
        if (its) groupPads.set(p, its.slice()); else groupPads.delete(p);
        groupStates.delete(p);
      }
    }
    routedShapes = routedShapes.filter((sh) => sh.alive);
    // Where the copper lay, the field goes back to pads and holes and takes
    // again whatever routed copper is still there.
    const b = base!;
    for (const [layer, r] of dirty) {
      for (let iy = r[1]; iy <= r[3]; iy++) {
        const s0 = layer * N + iy * nx + r[0];
        const s1 = layer * N + iy * nx + r[2] + 1;
        cur.nA.set(b.nA.subarray(s0, s1), s0); cur.a1.set(b.a1.subarray(s0, s1), s0); cur.a2.set(b.a2.subarray(s0, s1), s0);
        cur.nB.set(b.nB.subarray(s0, s1), s0); cur.b1.set(b.b1.subarray(s0, s1), s0); cur.b2.set(b.b2.subarray(s0, s1), s0);
      }
    }
    for (const [layer, r] of dirty) {
      const x0 = X(r[0]) - REACH, y0 = Y(r[1]) - REACH, x1 = X(r[2]) + REACH, y1 = Y(r[3]) + REACH;
      for (const sh of routedShapes) {
        if (sh.layer !== layer || sh.box[2] < x0 || sh.box[0] > x1 || sh.box[3] < y0 || sh.box[1] > y1) continue;
        mark(cur, sh, r);
      }
    }
  };

  type Saved = { jobs: Array<[Job, Pick<Job, 'state' | 'reason' | 'tracks' | 'vias' | 'shapes' | 'viaNodes' | 'path'>]>; groups: Array<[number, number, number[] | undefined, number[] | undefined]> };
  const save = (nets: number[]): Saved => {
    const out: Saved = { jobs: [], groups: [] };
    for (const k of nets) {
      for (const ji of netJobs[k]) {
        const j = jobs[ji];
        out.jobs.push([j, { state: j.state, reason: j.reason, tracks: [...j.tracks], vias: [...j.vias], shapes: [...j.shapes], viaNodes: [...j.viaNodes], path: j.path }]);
      }
      for (const p of board.nets[k].pads) out.groups.push([p, group[p], groupPads.get(p), groupStates.get(p)]);
    }
    return out;
  };
  /** Put these nets back exactly as they were saved. */
  const restore = (nets: number[], saved: Saved) => {
    rip(nets);
    for (const [job, was] of saved.jobs) {
      Object.assign(job, was);
      for (const sh of job.shapes) { sh.alive = true; mark(cur, sh); routedShapes.push(sh); }
      for (const i of job.viaNodes) { viaNet[i] = job.net; viaKeepOut(i, 1); }
    }
    for (const [p, to, itsPads, itsStates] of saved.groups) {
      group[p] = to;
      if (itsPads) groupPads.set(p, itsPads); else groupPads.delete(p);
      if (itsStates) groupStates.set(p, itsStates); else groupStates.delete(p);
    }
  };

  /** The nets whose routed copper stands in the way of this path for this connection. */
  const blockersOf = (job: Job, path: number[], startPad: number, endPad: number): number[] => {
    const net = job.net;
    const hw = rules.nets[net].width / 2;
    const found = new Set<number>();
    const scan = (layer: number, s: number, r: number) => {
      if (clearIn(cur, layer * N + (s % N), net, needOf(net, r), r + SLACK)) return;
      const c = pt(s);
      for (const sh of routedShapes) {
        if (sh.layer !== layer || sh.id === net || found.has(sh.id)) continue;
        const b = r + Math.max(clr[net], clr[sh.id]) + SLACK;
        const need = Math.sqrt(b * b + half * half);
        if (c.x < sh.box[0] - need || c.x > sh.box[2] + need || c.y < sh.box[1] - need || c.y > sh.box[3] + need) continue;
        if (sh.dist(c.x, c.y) < need) found.add(sh.id);
      }
    };
    for (let k = 0; k < path.length; k++) {
      const s = path[k];
      const layer = layerAt(s);
      scan(layer, s, hw);
      if (k > 0 && layerAt(path[k - 1]) !== layer && viaNet[s % N] !== net) for (const l of layers) scan(l, s, viaR);
    }
    const last = path[path.length - 1];
    for (const [pad, s] of [[startPad, path[0]], [endPad, last]]) {
      if (pad < 0) continue;
      const run = stubRun(pad, s);
      for (let k = 1; k < run.length; k++) stubHits(routedShapes, layerAt(s), net, hw, run[k - 1], run[k], found);
    }
    return [...found].sort((p, q) => p - q);
  };

  const hopeless = new Uint8Array(jobs.length);    // no way even through other nets' tracks: pads fence it in
  let sideways = 0;
  /** 2: fewer connections are open; 1: as many, but another one; 0: nothing changed. */
  const tryRip = (ji: number): number => {
    const job = jobs[ji];
    const hw = rules.nets[job.net].width / 2;
    let starts = access(root(job.a), job.net, hw, true);
    let ends = access(root(job.b), job.net, hw, true);
    if (!starts.size || !ends.size) { hopeless[ji] = 1; return 0; }
    // The search that pays to cross copper first walks everything it can
    // reach for nothing, so it starts from the side that is shut in: the one
    // with no way out at all, or the one whose own search ran dry sooner.
    let target = pads[job.b];
    let swap = false;
    if (job.reason === 'blocked') swap = access(root(job.a), job.net, hw, false).size > 0;
    else if (job.flood > 2000) {
      const back = access(root(job.b), job.net, hw, false);
      const fwd = access(root(job.a), job.net, hw, false);
      if (back.size && fwd.size) swap = astar(job, pads[job.a], back, fwd, false, job.flood) < 0 && lastReason === 'no-path';
    }
    if (swap) { [starts, ends] = [ends, starts]; target = pads[job.a]; }
    const hit = astar(job, target, starts, ends, true);
    if (hit < 0) { if (lastReason === 'no-path') hopeless[ji] = 1; return 0; }
    const path = pathTo(hit);
    const blockers = blockersOf(job, path, starts.get(path[0])!, ends.get(hit)!);
    if (!blockers.length) return routeJob(job) ? 2 : 0;

    const touched = [...blockers, job.net].sort((p, q) => p - q);
    const before = left();
    const saved = save(touched);
    rip(blockers);
    if (routeJob(job)) {
      const again = blockers.flatMap((k) => netJobs[k]).sort((p, q) => p - q);
      for (const jj of again) routeJob(jobs[jj]);
      const now = left();
      if (now < before) return 2;
      if (now === before && sideways < RIP_SIDEWAYS) { sideways += 1; return 1; }
    }
    restore(touched, saved);
    return 0;
  };

  const attempts = opts.ripup ?? RIP_ATTEMPTS;
  const ripup = { tried: 0, kept: 0 };
  const retry = () => {
    if (!(attempts > 0 && jobs.some((j) => j.state === FAILED && j.reason !== 'budget'))) return;
    if (!base) {
      base = newField();
      for (const sh of fixedShapes) mark(base, sh);
    }
    const start = ripup.tried;
    limit = Math.min(budget, expansions + Math.min(RIP_BUDGET, Math.max(RIP_FLOOR, RIP_SHARE * expansions)));
    for (let round = 0; round < RIP_ROUNDS; round++) {
      let progress = false;
      for (let ji = 0; ji < jobs.length; ji++) {
        const job = jobs[ji];
        if (job.state !== FAILED || job.reason === 'budget' || hopeless[ji]) continue;
        if (ripup.tried - start >= attempts || expansions >= limit) break;
        ripup.tried += 1;
        const gain = tryRip(ji);
        if (gain === 2) ripup.kept += 1;
        if (gain) progress = true;
      }
      if (!progress) break;
    }
  };
  retry();

  // Four layers: what the outer two could not finish is tried again with the
  // inner layers open, and rip-up gets a second go with them.
  let outerLeft: number | undefined;
  if (outerFirst) {
    outerLeft = left();
    if (outerLeft) {
      layerOpen.fill(true);
      hopeless.fill(0);
      sideways = 0;
      limit = budget;
      for (const job of jobs) if (job.state !== ROUTED) routeJob(job);
      retry();
    }
  }

  const tracks: Track[] = [...fixedTracks];
  const vias: Via[] = [...fixedVias];
  const unrouted: Unrouted[] = [];
  for (const job of jobs) {
    for (const t of job.tracks) tracks.push(t);
    for (const v of job.vias) vias.push(v);
    if (job.state !== ROUTED) unrouted.push({ net: job.net, a: job.a, b: job.b, reason: job.reason });
  }
  return {
    tracks, vias, unrouted,
    connections: jobs.length, routed: jobs.length - unrouted.length,
    grid: g, expansions, rules,
    ...(ripup.tried ? { ripup } : {}),
    ...(outerLeft !== undefined ? { outerLeft } : {}),
  };
}
