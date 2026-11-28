// Hand-drawn and locked copper (P20). The autorouter's copper is derived each
// time and never stored; copper the user draws, or locks, is stored in the
// design and is fixed: the router routes the rest around it, and the copper
// check measures it like everything else.
//
//   design.fab.tracks = [{ id, net, layer, width, pts: [{ x, y }, …], route? }]
//   design.fab.vias   = [{ id, net, x, y, d, drill, route? }]
//
// Board coordinates (mm, y down), the frame design.pcb uses. `net` is a design
// net id, so stored copper survives the board's nets being renumbered; copper
// whose net is gone is kept, drawn, and reported as a fault until it is
// deleted. `route` ties together the pieces of one hand-drawn connection (its
// tracks on each layer and the vias between them): deleting one deletes all.
//
// Stored copper does not move with the parts. A part dragged away from a
// hand-drawn track leaves it where it was, and the check says what is wrong.

import type { Design } from './model';
import type { Board, Pt } from './pcb.ts';
import type { Routing, Track, Via } from './pcbroute.ts';

export interface StoredTrack { id: string; net: string; layer: 0 | 1; width: number; pts: Pt[]; route?: string }
export interface StoredVia { id: string; net: string; x: number; y: number; d: number; drill: number; route?: string }
export interface StoredCopper { tracks: StoredTrack[]; vias: StoredVia[] }

type FabKey = { pour?: unknown; tracks?: unknown; vias?: unknown };
const fabOf = (design: Design | undefined): FabKey => ((design as { fab?: FabKey } | undefined)?.fab) || {};
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** What the design stores, with anything malformed dropped. */
export function storedCopper(design: Design | undefined): StoredCopper {
  const fab = fabOf(design);
  const tracks: StoredTrack[] = [];
  for (const t of Array.isArray(fab.tracks) ? fab.tracks as Array<Partial<StoredTrack> | null> : []) {
    if (!t || typeof t.id !== 'string' || typeof t.net !== 'string' || (t.layer !== 0 && t.layer !== 1) || !num(t.width) || !(t.width > 0) || !Array.isArray(t.pts)) continue;
    const pts = t.pts.filter((p) => p && num(p.x) && num(p.y)).map((p) => ({ x: p.x, y: p.y }));
    if (pts.length < 2 || pts.length !== t.pts.length) continue;
    tracks.push({ id: t.id, net: t.net, layer: t.layer, width: t.width, pts, ...(typeof t.route === 'string' ? { route: t.route } : {}) });
  }
  const vias: StoredVia[] = [];
  for (const v of Array.isArray(fab.vias) ? fab.vias as Array<Partial<StoredVia> | null> : []) {
    if (!v || typeof v.id !== 'string' || typeof v.net !== 'string' || !num(v.x) || !num(v.y) || !num(v.d) || !num(v.drill) || !(v.d > v.drill) || !(v.drill > 0)) continue;
    vias.push({ id: v.id, net: v.net, x: v.x, y: v.y, d: v.d, drill: v.drill, ...(typeof v.route === 'string' ? { route: v.route } : {}) });
  }
  return { tracks, vias };
}

export interface ManualCopper { tracks: Track[]; vias: Via[]; orphans: string[] }

/** The stored copper on this board's nets, and the ids of the pieces whose net the board no longer has. */
export function manualCopperOf(design: Design | undefined, board: Board): ManualCopper {
  const stored = storedCopper(design);
  const index = new Map<string, number>();
  board.nets.forEach((n, i) => { for (const id of n.ids) index.set(id, i); });
  const out: ManualCopper = { tracks: [], vias: [], orphans: [] };
  for (const t of stored.tracks) {
    const net = index.get(t.net);
    if (net === undefined) { out.orphans.push(t.id); continue; }
    out.tracks.push({ net, layer: t.layer, width: t.width, pts: t.pts, manual: true, id: t.id });
  }
  for (const v of stored.vias) {
    const net = index.get(v.net);
    if (net === undefined) { out.orphans.push(v.id); continue; }
    out.vias.push({ net, x: v.x, y: v.y, d: v.d, drill: v.drill, manual: true, id: v.id });
  }
  return out;
}

const withCopper = (design: Design, copper: StoredCopper): Design => {
  const fab: FabKey = { ...fabOf(design) };
  if (copper.tracks.length) fab.tracks = copper.tracks; else delete fab.tracks;
  if (copper.vias.length) fab.vias = copper.vias; else delete fab.vias;
  return { ...design, fab } as Design;
};

/** An id no stored piece has yet: the smallest free number after the prefix. */
function freshIds(copper: StoredCopper): (prefix: string) => string {
  const used = new Set<string>([...copper.tracks.map((t) => t.id), ...copper.vias.map((v) => v.id), ...copper.tracks.map((t) => t.route || ''), ...copper.vias.map((v) => v.route || '')]);
  return (prefix) => {
    let n = 1;
    while (used.has(`${prefix}${n}`)) n += 1;
    used.add(`${prefix}${n}`);
    return `${prefix}${n}`;
  };
}

/** One point of a connection being drawn: where, and on which layer the track arrives there. */
export interface RoutePoint { x: number; y: number; layer: 0 | 1 }

/**
 * Store a hand-drawn connection: its points in order, a track for each run on
 * one layer and a via wherever two consecutive points share a place and
 * differ in layer. `via` gives the size of those vias.
 */
export function addRoute(design: Design, netId: string, width: number, points: RoutePoint[], via: { d: number; drill: number }): Design {
  const copper = storedCopper(design);
  const id = freshIds(copper);
  const route = id('r');
  let run: Pt[] = [];
  const flush = (layer: 0 | 1) => {
    if (run.length >= 2) copper.tracks.push({ id: id('t'), net: netId, layer, width, pts: run, route });
    run = [];
  };
  points.forEach((p, i) => {
    const prev = points[i - 1];
    if (prev && prev.layer !== p.layer) {
      flush(prev.layer);
      copper.vias.push({ id: id('v'), net: netId, x: prev.x, y: prev.y, d: via.d, drill: via.drill, route });
      run = [{ x: prev.x, y: prev.y }];
    }
    const last = run[run.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) run.push({ x: p.x, y: p.y });
  });
  if (points.length) flush(points[points.length - 1].layer);
  return withCopper(design, copper);
}

/**
 * Delete a stored track, with the rest of the connection it was drawn as, and
 * any stored via of its net that no stored track ends on any more.
 */
export function deleteTrack(design: Design, trackId: string): Design {
  const copper = storedCopper(design);
  const hit = copper.tracks.find((t) => t.id === trackId);
  if (!hit) return design;
  const gone = (x: { id: string; route?: string }) => x.id === trackId || (!!hit.route && x.route === hit.route);
  const tracks = copper.tracks.filter((t) => !gone(t));
  const vias = copper.vias.filter((v) => !gone(v)).filter((v) => v.net !== hit.net
    || tracks.some((t) => t.net === v.net && t.pts.some((p) => Math.hypot(p.x - v.x, p.y - v.y) <= v.d / 2)));
  return withCopper(design, { tracks, vias });
}

/**
 * Lock a net: store the copper the autorouter gave it, as it is, so it stays
 * put from now on. Each track is its own piece and can be deleted on its own.
 */
export function lockNet(design: Design, board: Board, routing: Routing, net: number): Design {
  const netId = board.nets[net]?.ids[0];
  if (!netId) return design;
  const copper = storedCopper(design);
  const id = freshIds(copper);
  for (const t of routing.tracks) {
    if (t.net !== net || t.manual) continue;
    copper.tracks.push({ id: id('t'), net: netId, layer: t.layer, width: t.width, pts: t.pts.map((p) => ({ x: p.x, y: p.y })) });
  }
  for (const v of routing.vias) {
    if (v.net !== net || v.manual) continue;
    copper.vias.push({ id: id('v'), net: netId, x: v.x, y: v.y, d: v.d, drill: v.drill });
  }
  return withCopper(design, copper);
}

/** Delete every stored piece of a net: its copper goes back to the autorouter. */
export function unlockNet(design: Design, board: Board, net: number): Design {
  const ids = new Set(board.nets[net]?.ids || []);
  const copper = storedCopper(design);
  return withCopper(design, { tracks: copper.tracks.filter((t) => !ids.has(t.net)), vias: copper.vias.filter((v) => !ids.has(v.net)) });
}

/** Delete stored copper by id, whatever net it names: the way out for copper whose net is gone. */
export function deleteStored(design: Design, ids: string[]): Design {
  const drop = new Set(ids);
  const copper = storedCopper(design);
  return withCopper(design, { tracks: copper.tracks.filter((t) => !drop.has(t.id)), vias: copper.vias.filter((v) => !drop.has(v.id)) });
}
