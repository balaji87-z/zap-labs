// Pours (P20; any layer and a supply plane P27): copper that fills what is
// free of one layer and is tied to one net. The ground pour is on the bottom
// layer of a two-layer board and, unless the design says otherwise, on the
// inner layer under the top of a four-layer one; a four-layer board can also
// carry a plane on a named supply net on an inner layer the ground pour does
// not use. A pour is made after routing, from the finished copper, and it is
// only ever added: no connection the router made depends on it. On a
// two-layer board that is all it is. On a four-layer board the poured net is
// routed after its pour is laid, so the pour makes the connections it reaches
// and tracks make the rest: fab.ts has the order of work, and the copper
// check, not this file, says what a pour joins.
//
//   design.fab.pour  = true                              the ground pour, on its default layer
//                    | { layers: [2, 1] }                the ground pour on these layers (numbers as in pcb.ts; not the top)
//   design.fab.plane = { net: <design net id>, layer? }  a plane on that net; four layers only, an inner
//                                                        layer, by default the one the ground pour leaves free
//
// The pour is a set of axis-aligned rectangles on its own 0.25 mm raster (not
// the router's grid). A raster cell is copper when the whole cell keeps the
// clearance from every other net's copper on that layer, the edge distance
// from the outline and the hole distance from the mounting holes, each
// measured exactly from the cell's square to the shape.
//
// Ground pads on the pour's layer get thermal reliefs, through-hole pads and
// the surface-mount pads of bottom parts alike: the pour stops 0.5 mm short
// of the pad except for four spokes 0.5 mm wide (wider when the minimum track
// width is), so the pad can be brought up to temperature with an iron, and
// the two ends of a small chip part heat alike. Ground vias and ground tracks
// are not soldered and are joined solid.
//
// No strip of pour is narrower than the minimum track width (or 0.25 mm), and
// two areas that meet over less than that count as separate. Any area left
// with no ground pad, via or track in it is an island and is removed.
//
// pcbcheck.ts measures the rectangles this produces without knowing how they
// were made.

import type { Design } from './model';
import { BOTTOM_LAYER, INNER_LAYERS, layerName, padLayers } from './pcb.ts';
import type { Board, BoardPad } from './pcb.ts';
import type { Pour, PourRect, Routing } from './pcbroute.ts';
import { insetAt } from './outline.ts';

export const POUR_GRID = 0.25;
export const THERMAL_GAP = 0.5;
export const THERMAL_SPOKE = 0.5;
const SLACK = 0.005;                 // mm kept beyond every rule, against rounding
const GROUND_NAME = /^(gnd|ground|vss|0v|earth)$/i;

/** What the design asks for: the layers of the ground pour as stored (null: the default layer), and a plane on another net. */
export interface FabSettings { pour: boolean; pourLayers: number[] | null; plane: { net: string; layer: number | null } | null }

/** The per-board fabrication switches, stored in design.fab. */
export function fabSettingsOf(design: Design | undefined): FabSettings {
  const fab = (design as { fab?: { pour?: unknown; plane?: unknown } } | undefined)?.fab;
  const p = fab?.pour as { layers?: unknown } | true | undefined;
  const listed = !!p && p !== true && Array.isArray(p.layers) ? [...new Set(p.layers.filter((l): l is number => Number.isInteger(l) && l >= 1 && l <= 3))] : null;
  const pl = fab?.plane as { net?: unknown; layer?: unknown } | undefined;
  const plane = pl && typeof pl.net === 'string' && pl.net ? { net: pl.net, layer: INNER_LAYERS.includes(pl.layer as number) ? pl.layer as number : null } : null;
  return { pour: !!fab && (p === true || !!listed?.length), pourLayers: listed?.length ? listed : null, plane };
}

/** What was asked for and not made at all, to begin a sentence about it: the ground pour, unless the reason speaks of a supply plane alone. */
export const notMade = (note: string | undefined): string => (/supply plane/.test(note || '') && !/ground pour/.test(note || '') ? 'Supply plane' : 'Ground pour');

/** The layer a ground pour goes on when the design names none: the bottom of a two-layer board, the inner layer under the top of a four-layer one. */
export const defaultPourLayer = (layers: readonly number[]): number => (layers.length === 4 ? layers[1] : BOTTOM_LAYER);

/** One pour to make: the layer and the board net. */
export interface PourAsk { layer: number; net: number }

/**
 * The pours the design asks for on this board, in the order of the board's
 * layers, and what was asked for and cannot be made, in words. The ground
 * pour comes first on a layer both would take.
 */
export function poursAsked(design: Design | undefined, board: Board): { asks: PourAsk[]; notes: string[] } {
  const set = fabSettingsOf(design);
  const asks: PourAsk[] = [];
  const notes: string[] = [];
  if (set.pour) {
    const net = groundNetOf(board);
    if (net < 0) {
      const named = board.nets.filter((n) => GROUND_NAME.test(n.name)).length;
      notes.push(named > 1 ? 'more than one net is named as ground: nothing was poured' : 'the board has no ground net: nothing was poured');
    } else {
      const wanted = set.pourLayers || [defaultPourLayer(board.layers)];
      const here = board.layers.filter((l) => wanted.includes(l));
      for (const layer of here) asks.push({ layer, net });
      const missing = wanted.filter((l) => !board.layers.includes(l)).length;
      if (missing) notes.push(`the ground pour is asked for on ${missing === 1 ? 'an inner layer' : 'inner layers'} and the board has two layers: ${here.length ? 'that part of it was not made' : 'nothing was poured'}`);
    }
  }
  if (set.plane) {
    const net = board.nets.findIndex((n) => n.ids.includes(set.plane!.net));
    const free = INNER_LAYERS.filter((l) => board.layers.includes(l) && !asks.some((a) => a.layer === l));
    const layer = set.plane.layer ?? free[free.length - 1];
    if (board.layers.length !== 4) notes.push('a supply plane is asked for and the board has two layers: no plane was made');
    else if (net < 0) notes.push('the net the supply plane names is not on the board: no plane was made');
    else if (asks.some((a) => a.net === net)) notes.push(`the supply plane names ${board.nets[net].name}, which is the ground pour's net: no second plane was made`);
    else if (layer === undefined || asks.some((a) => a.layer === layer)) notes.push(`the ground pour is on ${layer === undefined ? 'both inner layers' : `the ${layerName(layer, board.layers)} layer`}: no ${board.nets[net].name} plane was made there`);
    else asks.push({ layer, net });
  }
  asks.sort((a, b) => board.layers.indexOf(a.layer) - board.layers.indexOf(b.layer));
  return { asks, notes };
}

/** The board's ground net: the one net called GND (or ground, VSS, 0V, earth); -1 when there is none or several. */
export function groundNetOf(board: Board): number {
  const named = board.nets.map((n, i) => (GROUND_NAME.test(n.name) ? i : -1)).filter((i) => i >= 0);
  return named.length === 1 ? named[0] : -1;
}

type Rect = [number, number, number, number];
type Gap = (r: Rect) => number;      // distance from a rectangle to a shape; 0 when they touch or overlap

const circleGap = (cx: number, cy: number, rad: number): Gap => (r) =>
  Math.max(0, Math.hypot(Math.max(r[0] - cx, 0, cx - r[2]), Math.max(r[1] - cy, 0, cy - r[3])) - rad);
const rectGap = (x0: number, y0: number, x1: number, y1: number): Gap => (r) =>
  Math.hypot(Math.max(x0 - r[2], 0, r[0] - x1), Math.max(y0 - r[3], 0, r[1] - y1));
const padGap = (p: BoardPad): Gap => (p.shape === 'circle'
  ? circleGap(p.x, p.y, p.w / 2)
  : rectGap(p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2));
/** A stroke from a to b with a round pen of radius `rad`. */
const strokeGap = (ax: number, ay: number, bx: number, by: number, rad: number): Gap => {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const toSeg = (x: number, y: number) => {
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
  };
  return (r) => {
    // Does the centre line enter the rectangle? Clip it against the four sides.
    let t0 = 0;
    let t1 = 1;
    let enters = true;
    for (const [p, q] of [[-dx, ax - r[0]], [dx, r[2] - ax], [-dy, ay - r[1]], [dy, r[3] - ay]]) {
      if (p === 0) { if (q < 0) { enters = false; break; } continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) { enters = false; break; }
    }
    if (enters) return 0;
    const ends = Math.min(
      Math.hypot(Math.max(r[0] - ax, 0, ax - r[2]), Math.max(r[1] - ay, 0, ay - r[3])),
      Math.hypot(Math.max(r[0] - bx, 0, bx - r[2]), Math.max(r[1] - by, 0, by - r[3])),
    );
    return Math.max(0, Math.min(ends, toSeg(r[0], r[1]), toSeg(r[2], r[1]), toSeg(r[0], r[3]), toSeg(r[2], r[3])) - rad);
  };
};

interface Copper { net: number; box: Rect; gap: Gap; clearance: number; pad?: BoardPad }

/** Why nothing was poured, or the pour. */
export type PourResult = { pour: Pour; note: '' } | { pour: null; note: string };

/**
 * One pour: `ask` names its layer and its net. With none it is the ground
 * pour on the bottom layer.
 */
export function pourOf(board: Board, routing: Routing, ask?: PourAsk): PourResult {
  const rules = routing.rules;
  const net = ask ? ask.net : groundNetOf(board);
  if (net < 0 || !board.nets[net]) {
    const named = board.nets.filter((n) => GROUND_NAME.test(n.name)).length;
    return { pour: null, note: named > 1 ? 'more than one net is named as ground: nothing was poured' : 'the board has no ground net: nothing was poured' };
  }
  const layer = ask ? ask.layer : BOTTOM_LAYER;
  if (!board.layers.includes(layer)) return { pour: null, note: 'the board has no such layer: nothing was poured' };
  const p = POUR_GRID;
  const o = board.outline;
  const nx = Math.floor((o.maxX - o.minX) / p + 1e-9);
  const ny = Math.floor((o.maxY - o.minY) / p + 1e-9);
  const cell = (i: number, j: number): Rect => [o.minX + i * p, o.minY + j * p, o.minX + (i + 1) * p, o.minY + (j + 1) * p];
  const own = rules.nets[net].clearance;

  // ── the copper already on this layer ─────────────────────────────────────────
  const others: Copper[] = [];
  const ground: Copper[] = [];
  const put = (n: number, box: Rect, gap: Gap, clearance: number, pad?: BoardPad) => (n === net ? ground : others).push({ net: n, box, gap, clearance, pad });
  for (const pad of board.pads) {
    if (!padLayers(pad, board.layers).includes(layer)) continue;
    put(pad.net, [pad.x - pad.w / 2, pad.y - pad.h / 2, pad.x + pad.w / 2, pad.y + pad.h / 2], padGap(pad),
      pad.net >= 0 ? rules.nets[pad.net].clearance : rules.clearance, pad);
  }
  for (const t of routing.tracks) {
    if (t.layer !== layer) continue;
    for (let k = 1; k < t.pts.length; k++) {
      const a = t.pts[k - 1];
      const b = t.pts[k];
      const hw = t.width / 2;
      put(t.net, [Math.min(a.x, b.x) - hw, Math.min(a.y, b.y) - hw, Math.max(a.x, b.x) + hw, Math.max(a.y, b.y) + hw],
        strokeGap(a.x, a.y, b.x, b.y, hw), rules.nets[t.net].clearance);
    }
  }
  for (const v of routing.vias) put(v.net, [v.x - v.d / 2, v.y - v.d / 2, v.x + v.d / 2, v.y + v.d / 2], circleGap(v.x, v.y, v.d / 2), rules.nets[v.net].clearance);
  for (const h of board.holes) others.push({ net: -1, box: [h.x - h.d / 2, h.y - h.d / 2, h.x + h.d / 2, h.y + h.d / 2], gap: circleGap(h.x, h.y, h.d / 2), clearance: rules.hole });

  // ── which cells may be copper ───────────────────────────────────────────────
  const fill = new Uint8Array(nx * ny);
  const edge = rules.edge + SLACK;
  if (board.shape.plain) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = cell(i, j);
        if (c[0] - o.minX >= edge && c[1] - o.minY >= edge && o.maxX - c[2] >= edge && o.maxY - c[3] >= edge) fill[j * nx + i] = 1;
      }
    }
  } else {
    // Any other outline: a cell is copper when its four corners are far
    // enough inside the true edge. Where the edge turns into the board the
    // middle of a cell's side can be nearer it than both corners, by at most
    // what half a side adds to the distance asked of them.
    const need = Math.hypot(edge, p / 2);
    const far = new Uint8Array((nx + 1) * (ny + 1));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) far[j * (nx + 1) + i] = insetAt(board.shape, o.minX + i * p, o.minY + j * p) >= need ? 1 : 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (far[j * (nx + 1) + i] && far[j * (nx + 1) + i + 1] && far[(j + 1) * (nx + 1) + i] && far[(j + 1) * (nx + 1) + i + 1]) fill[j * nx + i] = 1;
      }
    }
  }
  const eachCell = (box: Rect, reach: number, visit: (i: number, j: number, c: Rect) => void) => {
    const i0 = Math.max(0, Math.floor((box[0] - reach - o.minX) / p));
    const i1 = Math.min(nx - 1, Math.floor((box[2] + reach - o.minX) / p));
    const j0 = Math.max(0, Math.floor((box[1] - reach - o.minY) / p));
    const j1 = Math.min(ny - 1, Math.floor((box[3] + reach - o.minY) / p));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(i, j, cell(i, j));
  };
  for (const s of others) {
    // A mounting hole asks for its own distance; copper asks for the larger of the two nets' clearances.
    const need = (s.net === -1 && !s.pad ? s.clearance : Math.max(own, s.clearance)) + SLACK;
    eachCell(s.box, need, (i, j, c) => { if (fill[j * nx + i] && s.gap(c) < need) fill[j * nx + i] = 0; });
  }
  const minWidth = Math.max(rules.minTrace, p);
  const k = Math.ceil(minWidth / p - 1e-9);
  // Thermal reliefs: around a ground pad only the rows and columns of cells
  // through its centre stay, as wide as a spoke.
  const spokeCells = Math.max(Math.round(THERMAL_SPOKE / p), k);
  const relievedPads: BoardPad[] = [];
  for (const s of ground) {
    if (!s.pad) continue;
    const ci = Math.round((s.pad.x - o.minX) / p);
    const cj = Math.round((s.pad.y - o.minY) / p);
    const first = Math.ceil(spokeCells / 2);
    let cut = 0;
    eachCell(s.box, THERMAL_GAP, (i, j, c) => {
      const spoke = (i >= ci - first && i < ci - first + spokeCells) || (j >= cj - first && j < cj - first + spokeCells);
      if (!spoke && fill[j * nx + i] && s.gap(c) < THERMAL_GAP) { fill[j * nx + i] = 0; cut += 1; }
    });
    if (cut) relievedPads.push(s.pad);
  }

  // ── nothing narrower than the minimum width ───────────────────────────────────
  if (k > 1) {
    // A cell stays when some k × k block of copper cells holds it.
    const solid = new Uint8Array(nx * ny);
    for (let j = 0; j + k <= ny; j++) {
      for (let i = 0; i + k <= nx; i++) {
        let all = true;
        for (let b = 0; b < k && all; b++) for (let a = 0; a < k; a++) if (!fill[(j + b) * nx + i + a]) { all = false; break; }
        if (all) for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) solid[(j + b) * nx + i + a] = 1;
      }
    }
    fill.set(solid);
  }

  // ── rectangles: runs along x, grown down while the next row has the same run ──
  interface Piece { i0: number; i1: number; j0: number; j1: number }
  const pieces: Piece[] = [];
  let open = new Map<string, number>();        // "i0:i1" of the row above → piece
  const rows: number[][] = [];                 // pieces present in each row
  for (let j = 0; j < ny; j++) {
    const next = new Map<string, number>();
    const here: number[] = [];
    for (let i = 0; i < nx;) {
      if (!fill[j * nx + i]) { i += 1; continue; }
      let e = i;
      while (e + 1 < nx && fill[j * nx + e + 1]) e += 1;
      const key = `${i}:${e}`;
      const above = open.get(key);
      if (above !== undefined) pieces[above].j1 = j;
      else pieces.push({ i0: i, i1: e, j0: j, j1: j });
      const id = above !== undefined ? above : pieces.length - 1;
      next.set(key, id);
      here.push(id);
      i = e + 1;
    }
    open = next;
    rows.push(here);
  }

  // ── which pieces are one area, and which areas hold ground copper ─────────────
  const link = pieces.map((_, i) => i);
  const find = (i: number): number => (link[i] === i ? i : (link[i] = find(link[i])));
  for (let j = 1; j < ny; j++) {
    for (const a of rows[j - 1]) {
      for (const b of rows[j]) {
        if (a === b) continue;
        const shared = (Math.min(pieces[a].i1, pieces[b].i1) - Math.max(pieces[a].i0, pieces[b].i0) + 1) * p;
        if (shared >= k * p - 1e-9) link[find(a)] = find(b);
      }
    }
  }
  const rectOf = (q: Piece): Rect => [o.minX + q.i0 * p, o.minY + q.j0 * p, o.minX + (q.i1 + 1) * p, o.minY + (q.j1 + 1) * p];
  const tied = new Uint8Array(pieces.length);  // by area root
  const inset = p / 2;
  pieces.forEach((q, i) => {
    const r = rectOf(q);
    const core: Rect = [r[0] + inset, r[1] + inset, r[2] - inset, r[3] - inset];
    for (const s of ground) {
      if (s.box[0] > core[2] || s.box[2] < core[0] || s.box[1] > core[3] || s.box[3] < core[1]) continue;
      if (s.gap(core) <= 0) { tied[find(i)] = 1; break; }
    }
  });
  const rects: PourRect[] = [];
  const islands = new Set<number>();
  let area = 0;
  pieces.forEach((q, i) => {
    const root = find(i);
    if (!tied[root]) { islands.add(root); return; }
    const r = rectOf(q);
    rects.push({ x0: r[0], y0: r[1], x1: r[2], y1: r[3] });
    area += (r[2] - r[0]) * (r[3] - r[1]);
  });
  // A pad is on spokes when the pour was held back round it and what is left
  // still reaches it. Between the pads of a fine-pitch package no spoke fits:
  // such a ground pad is left to its track.
  const onSpokes = relievedPads.filter((pad) => {
    const gap = padGap(pad);
    return rects.some((r) => gap([r.x0 + inset, r.y0 + inset, r.x1 - inset, r.y1 - inset]) <= 0);
  });
  const relieved = onSpokes.length;
  const relievedSmd = onSpokes.filter((pad) => !(pad.drill > 0)).length;
  if (!rects.length) {
    return { pour: null, note: `${board.nets[net].name} has no pad, via or track on the ${layerName(layer, board.layers)} layer for a pour to join: nothing was poured` };
  }
  return {
    pour: { net, layer, rects, minWidth: k * p, area, islands: islands.size, relieved, relievedSmd, thermalGap: THERMAL_GAP, spoke: spokeCells * p },
    note: '',
  };
}
