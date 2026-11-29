// Hand-drawn and locked copper (P20; attached to its pads P24). The
// autorouter's copper is derived each time and never stored; copper the user
// draws, or locks, is stored in the design and is fixed: the router routes the
// rest around it, and the copper check measures it like everything else.
//
//   design.fab.tracks = [{ id, net, layer, width, pts: [{ x, y }, …], route?, ends? }]   layer: 0 top, 1 bottom, 2 and 3 inner (pcb.ts)
//   design.fab.vias   = [{ id, net, x, y, d, drill, route? }]
//
// Board coordinates (mm, y down), the frame design.pcb uses. `net` is a design
// net id, so stored copper survives the board's nets being renumbered; copper
// whose net is gone is kept, drawn, and reported as a fault until it is
// deleted. So is a track on an inner layer of a board that has gone back to
// two layers: it is in no file, it is not altered, it is reported until the
// board has four layers again or it is deleted. `route` ties together the pieces of one hand-drawn connection (its
// tracks on each layer and the vias between them): deleting one deletes all.
//
// Stored copper is attached to the pads it ends on. `ends` names, for the
// first and the last point of a track, the pad that end is on: { part, pad }
// is the part's id and the pad's number on its footprint (`nth` picks among
// pads that share a number, `side: 'bottom'` says the part was on the bottom
// when the end was attached), null an end on no pad. A track stored without
// `ends` is read as attached wherever an end sits on the centre of a pad of
// its net.
//
// When the copper is derived (manualCopperOf), an attached end that is no
// longer on its pad is brought back to it: the part was moved or turned, its
// footprint changed, or an auto-placed part shifted. That is done a connection
// at a time (the pieces of one `route`, or a track that has none):
//   - both ends on one part that moved or turned as a whole, or on two parts
//     shifted alike: the connection moves with them, vias and all. A part
//     that was flipped to the other side takes it along as its mirror image,
//     each track on the layer opposite the one it was on;
//   - otherwise it is laid again between its two ends by the router's search
//     (RouteOptions.connect in pcbroute.ts), round the pads, the holes and the
//     other stored copper, at its own width: first on the layers it used,
//     then on any. Its ids and its `route` stay;
//   - where that finds no legal path, the end is stretched to the pad and the
//     copper check says what the stretched track crosses.
// Copper with no end on the part does not move, whatever passes under it.
//
// Deriving writes nothing. settleCopper returns the design with the attachments
// and the re-shaped copper stored, and the PCB tab commits that together with
// the move, so one undo takes back both. A stretched connection is not stored
// stretched: it stays as it was drawn, is tried again every time the board is
// derived, and is whole again if its part goes back.

import type { Design } from './model';
import { INNER_LAYERS, mirroredLayer, padLayers, rotate } from './pcb.ts';
import type { Board, BoardPad, Pt } from './pcb.ts';
import { routeBoard, routeRulesOf } from './pcbroute.ts';
import type { RouteEnd, RouteRules, Routing, Track, Via } from './pcbroute.ts';
import { edgeFault, edgeGauge, edgeInset, gapBetween } from './pcbcheck.ts';

/** A pad named so that it survives the part moving: the part's id and the pad's number on the footprint. */
export interface PadRef { part: string; pad: string; nth?: number; side?: 'bottom' }
export type TrackEnds = [PadRef | null, PadRef | null];

export interface StoredTrack { id: string; net: string; layer: number; width: number; pts: Pt[]; route?: string; ends?: TrackEnds }
export interface StoredVia { id: string; net: string; x: number; y: number; d: number; drill: number; route?: string }
export interface StoredCopper { tracks: StoredTrack[]; vias: StoredVia[] }

type FabKey = { pour?: unknown; tracks?: unknown; vias?: unknown };
const fabOf = (design: Design | undefined): FabKey => ((design as { fab?: FabKey } | undefined)?.fab) || {};
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const padRef = (v: unknown): PadRef | null => {
  const r = v as Partial<PadRef> | null;
  if (!r || typeof r.part !== 'string' || typeof r.pad !== 'string') return null;
  return { part: r.part, pad: r.pad, ...(Number.isInteger(r.nth) && (r.nth as number) > 0 ? { nth: r.nth } : {}), ...(r.side === 'bottom' ? { side: 'bottom' } : {}) };
};

const STORED_LAYERS: readonly number[] = [0, 1, ...INNER_LAYERS];

/** What the design stores, with anything malformed dropped. A track on an inner layer is kept whatever the board's layer count. */
export function storedCopper(design: Design | undefined): StoredCopper {
  const fab = fabOf(design);
  const tracks: StoredTrack[] = [];
  for (const t of Array.isArray(fab.tracks) ? fab.tracks as Array<Partial<StoredTrack> | null> : []) {
    if (!t || typeof t.id !== 'string' || typeof t.net !== 'string' || !STORED_LAYERS.includes(t.layer as number) || !num(t.width) || !(t.width > 0) || !Array.isArray(t.pts)) continue;
    const pts = t.pts.filter((p) => p && num(p.x) && num(p.y)).map((p) => ({ x: p.x, y: p.y }));
    if (pts.length < 2 || pts.length !== t.pts.length) continue;
    tracks.push({
      id: t.id, net: t.net, layer: t.layer as number, width: t.width, pts,
      ...(typeof t.route === 'string' ? { route: t.route } : {}),
      ...(Array.isArray(t.ends) && t.ends.length === 2 ? { ends: [padRef(t.ends[0]), padRef(t.ends[1])] as TrackEnds } : {}),
    });
  }
  const vias: StoredVia[] = [];
  for (const v of Array.isArray(fab.vias) ? fab.vias as Array<Partial<StoredVia> | null> : []) {
    if (!v || typeof v.id !== 'string' || typeof v.net !== 'string' || !num(v.x) || !num(v.y) || !num(v.d) || !num(v.drill) || !(v.d > v.drill) || !(v.drill > 0)) continue;
    vias.push({ id: v.id, net: v.net, x: v.x, y: v.y, d: v.d, drill: v.drill, ...(typeof v.route === 'string' ? { route: v.route } : {}) });
  }
  return { tracks, vias };
}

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

// ── copper that follows its pads ──────────────────────────────────────────────

const TOUCH = 1e-6;                 // mm: an end this near a pad's centre is on it
const FOLLOW_STEPS = 200_000;       // search steps one connection may use to reach a moved pad
const same = (a: Pt, b: Pt): boolean => Math.abs(a.x - b.x) <= TOUCH && Math.abs(a.y - b.y) <= TOUCH;
const micron = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** How many stored connections were re-shaped to reach a pad that had moved, by what was done to them. */
export interface Followed { moved: number; rerouted: number; stretched: number }

export interface ManualCopper {
  tracks: Track[];
  vias: Via[];
  orphans: string[];       // ids of the pieces whose net the board no longer has
  offLayer: string[];      // ids of the tracks on a layer the board does not have
  followed: Followed;
}

/**
 * The shift, with a quarter turn when `turns` allows one, that carries e0 to
 * p0 and e1 to p1, if there is one. `mirrored` looks for the move of a part
 * turned over instead: left and right swapped, then the shift and the turn.
 */
function rigid(e0: Pt, e1: Pt, p0: Pt, p1: Pt, turns: boolean, mirrored = false): ((q: Pt) => Pt) | null {
  if (same(e0, e1)) return null;
  const m = mirrored ? -1 : 1;
  for (const rot of turns ? [0, 90, 180, 270] : [0]) {
    const d = rotate(m * (e1.x - e0.x), e1.y - e0.y, rot);
    if (!same({ x: p0.x + d.x, y: p0.y + d.y }, p1)) continue;
    return (q) => {
      const o = rotate(m * (q.x - e0.x), q.y - e0.y, rot);
      return { x: micron(p0.x + o.x), y: micron(p0.y + o.y) };
    };
  }
  return null;
}

interface Follow extends ManualCopper { stored: StoredCopper }

function follow(design: Design | undefined, board: Board, given?: RouteRules): Follow {
  const stored = storedCopper(design);
  const T = stored.tracks;
  const layers = board.layers;
  const netOf = new Map<string, number>();
  // A track on a layer the board does not have is left exactly as it is, like one whose net is gone.
  board.nets.forEach((n, i) => { for (const id of n.ids) netOf.set(id, i); });
  const trackNet = (t: StoredTrack): number | undefined => (layers.includes(t.layer) ? netOf.get(t.net) : undefined);
  const partOf = new Map(board.parts.map((p) => [p.id, p]));
  const refOf = (pad: BoardPad): PadRef => {
    const nth = board.parts[pad.part].pads.filter((i) => board.pads[i].num === pad.num).indexOf(pad.index);
    return { part: board.parts[pad.part].id, pad: pad.num, ...(nth > 0 ? { nth } : {}), ...(pad.side === 'bottom' ? { side: 'bottom' as const } : {}) };
  };
  /** The attachment as it reads today: the side is the one the part is on now. */
  const current = (ref: PadRef | null, pad: BoardPad | undefined): PadRef | null => (!ref || !pad ? ref
    : { part: ref.part, pad: ref.pad, ...(ref.nth ? { nth: ref.nth } : {}), ...(pad.side === 'bottom' ? { side: 'bottom' as const } : {}) });
  const padOf = (ref: PadRef | null, net: number): BoardPad | undefined => {
    const part = ref ? partOf.get(ref.part) : undefined;
    const i = part?.pads.filter((k) => board.pads[k].num === ref!.pad)[ref!.nth || 0];
    return i !== undefined && board.pads[i].net === net ? board.pads[i] : undefined;
  };
  const tip = (t: StoredTrack, k: number): Pt => (k ? t.pts[t.pts.length - 1] : t.pts[0]);

  // Each track's net, its attachments (stored, or read off the board), and the pads those name today.
  const nets = T.map(trackNet);
  const ends = T.map((t, i): TrackEnds => {
    const n = nets[i];
    if (t.ends || n === undefined) return t.ends || [null, null];
    const on = (k: number) => {
      const pad = board.nets[n].pads.map((pi) => board.pads[pi]).find((q) => same(q, tip(t, k)) && padLayers(q, layers).includes(t.layer));
      return pad ? refOf(pad) : null;
    };
    return [on(0), on(1)];
  });
  const pads = T.map((_, i) => [0, 1].map((k) => (nets[i] === undefined ? undefined : padOf(ends[i][k], nets[i]!))));
  const off = (i: number, k: number): boolean => {
    const pad = pads[i][k];
    return !!pad && !(same(tip(T[i], k), pad) && padLayers(pad, layers).includes(T[i].layer));
  };
  const now = (i: number): TrackEnds => [current(ends[i][0], pads[i][0]), current(ends[i][1], pads[i][1])];
  /** The part this end is on was turned over since the end was attached. */
  const turnedOver = (i: number, k: number): boolean => !!pads[i][k] && (ends[i][k]?.side === 'bottom') !== (pads[i][k]!.side === 'bottom');

  // What each stored piece becomes: `kept` is what settleCopper stores, `shown` what is on the board.
  const kept: StoredTrack[][] = T.map((t, i) => [nets[i] === undefined ? t : { id: t.id, net: t.net, layer: t.layer, width: t.width, pts: t.pts, ...(t.route ? { route: t.route } : {}), ends: ends[i] }]);
  const shown: StoredTrack[][] = kept.map((list) => [...list]);
  const vias: StoredVia[][] = stored.vias.map((v) => [v]);
  const moreVias: StoredVia[] = [];

  const groups = new Map<string, number[]>();
  T.forEach((t, i) => {
    if (nets[i] === undefined) return;
    const key = t.route ? `r${t.route}` : `t${i}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  });
  const waiting = new Set([...groups].filter(([, g]) => g.some((i) => off(i, 0) || off(i, 1))).map(([key]) => key));
  // Copper that is where it should be is attached to its pads as they are now.
  for (const [key, g] of groups) if (!waiting.has(key)) for (const i of g) kept[i] = shown[i] = [{ ...kept[i][0], ends: now(i) }];
  const keyOfVia = (v: StoredVia) => (v.route ? `r${v.route}` : '');
  const followed: Followed = { moved: 0, rerouted: 0, stretched: 0 };
  const fresh = waiting.size ? freshIds(stored) : null;
  let rules = given;

  /** The stored copper as it stands now, without the connections still to be re-shaped. */
  const standing = (): { tracks: Track[]; vias: Via[] } => {
    const out = { tracks: [] as Track[], vias: [] as Via[] };
    for (const [key, g] of groups) {
      if (waiting.has(key)) continue;
      for (const i of g) for (const t of shown[i]) out.tracks.push({ net: nets[i]!, layer: t.layer, width: t.width, pts: t.pts, manual: true, id: t.id });
    }
    for (const v of [...vias.flat(), ...moreVias]) {
      const net = netOf.get(v.net);
      if (net !== undefined && !waiting.has(keyOfVia(v))) out.vias.push({ net, x: v.x, y: v.y, d: v.d, drill: v.drill, manual: true, id: v.id });
    }
    return out;
  };

  for (const key of [...waiting]) {
    const g = groups.get(key)!;
    const first = g[0];
    const last = g[g.length - 1];
    const net = nets[first]!;
    const route = T[first].route;
    const own = stored.vias.map((_, i) => i).filter((i) => !!route && stored.vias[i].route === route && netOf.get(stored.vias[i].net) === net);
    // One run from a first end to a last end, nothing in between attached to a pad that has moved.
    const chain = g.every((i, k) => nets[i] === net && (k === 0 || (same(tip(T[g[k - 1]], 1), tip(T[i], 0)) && !off(i, 0) && !off(g[k - 1], 1))));
    const p0 = pads[first][0];
    const p1 = pads[last][1];

    // Both ends on one part carry the connection through its move and its turn,
    // and through its being turned over, which swaps left and right and puts
    // each track on the opposite layer; ends on two parts carry it only when
    // both were shifted alike and neither was turned over.
    const over = turnedOver(first, 0) || turnedOver(last, 1);
    const onePart = !!p0 && !!p1 && p0.part === p1.part;
    const layerOf = (i: number): number => (over ? mirroredLayer(T[i].layer, layers) : T[i].layer);
    const whole = chain && p0 && p1 && (!over || onePart) && padLayers(p0, layers).includes(layerOf(first)) && padLayers(p1, layers).includes(layerOf(last))
      ? rigid(tip(T[first], 0), tip(T[last], 1), p0, p1, onePart, over) : null;
    if (whole) {
      g.forEach((i) => {
        const pts = T[i].pts.map(whole);
        if (i === first) pts[0] = { x: p0!.x, y: p0!.y };
        if (i === last) pts[pts.length - 1] = { x: p1!.x, y: p1!.y };
        kept[i] = shown[i] = [{ ...kept[i][0], layer: layerOf(i), pts, ends: now(i) }];
      });
      for (const i of own) vias[i] = [{ ...stored.vias[i], ...whole(stored.vias[i]) }];
      followed.moved += 1;
      waiting.delete(key);
      continue;
    }

    let found: { tracks: Track[]; vias: Via[] } | null = null;
    if (chain) {
      rules = rules || routeRulesOf(design, board);
      const width = T[first].width;
      const fixed = standing();
      const sized = { ...rules, nets: rules.nets.map((r, i) => (i === net ? { ...r, width } : r)) };
      const end = (i: number, k: number, any: boolean): RouteEnd => {
        const pad = pads[i][k];
        const at = pad || tip(T[i], k);
        return { x: at.x, y: at.y, layers: !pad ? [T[i].layer] : any || !padLayers(pad, layers).includes(T[i].layer) ? padLayers(pad, layers) : [T[i].layer] };
      };
      const tried = new Set<string>();
      for (const any of [false, true]) {
        const a = end(first, 0, any);
        const b = end(last, 1, any);
        const open = any ? layers : layers.filter((l) => g.some((i) => T[i].layer === l) || a.layers.includes(l) || b.layers.includes(l));
        const ask = JSON.stringify([a, b, open]);
        if (found || tried.has(ask)) continue;
        tried.add(ask);
        const r = routeBoard(board, sized, { fixed, connect: { net, a, b, layers: open }, perConnection: FOLLOW_STEPS });
        const laid = r.tracks.filter((t) => !t.manual);
        if (r.routed && laid.length) found = { tracks: laid, vias: r.vias.filter((v) => !v.manual) };
      }
    }
    if (found) {
      const id = fresh!;
      const tie = route || (found.tracks.length + found.vias.length > 1 ? id('r') : undefined);
      const laid = found.tracks.map((t, k): StoredTrack => ({
        id: k < g.length ? T[g[k]].id : id('t'), net: T[first].net, layer: t.layer, width: t.width, pts: t.pts.map((p) => ({ x: p.x, y: p.y })),
        ...(tie ? { route: tie } : {}),
        ends: [k === 0 ? now(first)[0] : null, k === found!.tracks.length - 1 ? now(last)[1] : null],
      }));
      const drilled = found.vias.map((v, k): StoredVia => ({ id: k < own.length ? stored.vias[own[k]].id : id('v'), net: T[first].net, x: v.x, y: v.y, d: v.d, drill: v.drill, ...(tie ? { route: tie } : {}) }));
      g.forEach((i) => { kept[i] = shown[i] = []; });
      kept[first] = shown[first] = laid;
      for (const i of own) vias[i] = [];
      if (own.length) vias[own[0]] = drilled; else moreVias.push(...drilled);
      followed.rerouted += 1;
    } else {
      for (const i of g) {
        const pts = T[i].pts.map((p) => ({ x: p.x, y: p.y }));
        if (off(i, 0)) pts[0] = { x: pads[i][0]!.x, y: pads[i][0]!.y };
        if (off(i, 1)) pts[pts.length - 1] = { x: pads[i][1]!.x, y: pads[i][1]!.y };
        shown[i] = [{ ...kept[i][0], pts }];
      }
      followed.stretched += 1;
    }
    waiting.delete(key);
  }

  const out: Follow = { tracks: [], vias: [], orphans: [], offLayer: [], followed, stored: { tracks: kept.flat(), vias: [...vias.flat(), ...moreVias] } };
  for (const t of shown.flat()) {
    const net = netOf.get(t.net);
    if (net === undefined) { out.orphans.push(t.id); continue; }
    if (!layers.includes(t.layer)) { out.offLayer.push(t.id); continue; }
    out.tracks.push({ net, layer: t.layer, width: t.width, pts: t.pts, manual: true, id: t.id });
  }
  for (const v of out.stored.vias) {
    const net = netOf.get(v.net);
    if (net === undefined) { out.orphans.push(v.id); continue; }
    out.vias.push({ net, x: v.x, y: v.y, d: v.d, drill: v.drill, manual: true, id: v.id });
  }
  return out;
}

/**
 * The stored copper on this board's nets, with every end brought to the pad it
 * is attached to, and the ids of the pieces whose net the board no longer has.
 */
export function manualCopperOf(design: Design | undefined, board: Board, rules?: RouteRules): ManualCopper {
  const { tracks, vias, orphans, offLayer, followed } = follow(design, board, rules);
  return { tracks, vias, orphans, offLayer, followed };
}

const withCopper = (design: Design, copper: StoredCopper): Design => {
  const fab: FabKey = { ...fabOf(design) };
  if (copper.tracks.length) fab.tracks = copper.tracks; else delete fab.tracks;
  if (copper.vias.length) fab.vias = copper.vias; else delete fab.vias;
  return { ...design, fab } as Design;
};

/** One point of a connection being drawn: where, and on which layer the track arrives there. */
export interface RoutePoint { x: number; y: number; layer: number }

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
  const flush = (layer: number) => {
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

/**
 * The design with its stored copper as the board now shows it: every track
 * says which pads it is attached to, and a connection that was moved or laid
 * again to reach its pad is stored that way. The design itself when nothing
 * differs. A stretched connection stays stored as it was drawn.
 */
export function settleCopper(design: Design, board: Board): { design: Design; followed: Followed } {
  const { stored, followed } = follow(design, board);
  if (JSON.stringify(stored) === JSON.stringify(storedCopper(design))) return { design, followed };
  return { design: withCopper(design, stored), followed };
}

/** What following did, as one clause for the PCB tab's status; '' when no connection had to follow a pad. */
export function followText(f: Followed): string {
  const said = ([[f.rerouted, 're-routed'], [f.moved, 'moved whole'], [f.stretched, 'stretched (no clear path: see the check)']] as Array<[number, string]>)
    .filter(([n]) => n > 0)
    .map(([n, how], i) => (i ? `${n} ${how}` : `${n} connection${n === 1 ? '' : 's'} ${how}`));
  return said.length ? `hand-drawn or locked copper followed its pads: ${said.join(', ')}` : '';
}

// ── a piece being drawn ───────────────────────────────────────────────────────

/** Copper not stored yet: a stroke from a to b of this width on these layers (a via: a and b the same place, its diameter, every layer). */
export interface Drawn { net: number; layers: number[]; a: Pt; b: Pt; width: number }

const mm = (v: number): string => String(Math.round(v * 1000) / 1000);

/**
 * What the copper check would hold against a piece drawn here, as the rest of
 * a sentence about it ("is 0.1 mm from R1 pad 2; the rule is 0.2 mm"), or ''
 * when it is clear. It is measured against what stays where it is once the piece is
 * stored: the pads, the stored copper of other nets, the board edge and the
 * mounting holes. The autorouter's tracks are left out: they are routed again
 * round whatever is drawn.
 */
export function drawnFault(board: Board, rules: RouteRules, fixed: { tracks: Track[]; vias: Via[] }, piece: Drawn): string {
  const r = piece.width / 2;
  const shape = { t: 's' as const, ax: piece.a.x, ay: piece.a.y, bx: piece.b.x, by: piece.b.y, r };
  const own = rules.nets[piece.net]?.clearance ?? rules.clearance;
  let worst: { gap: number; need: number; label: string } | null = null;
  const see = (gap: number, clearance: number, label: string) => {
    const need = Math.max(own, clearance);
    if (gap < need - TOUCH && (!worst || gap < worst.gap)) worst = { gap, need, label };
  };
  for (const p of board.pads) {
    if (p.net === piece.net || !padLayers(p, board.layers).some((l) => piece.layers.includes(l))) continue;
    const pad = p.shape === 'circle'
      ? { t: 'c' as const, x: p.x, y: p.y, r: p.w / 2 }
      : { t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, ...(p.r ? { k: p.r } : {}) };
    see(gapBetween(shape, pad), p.net >= 0 ? rules.nets[p.net].clearance : rules.clearance, `${board.parts[p.part].ref} pad ${p.num}`);
  }
  for (const t of fixed.tracks) {
    if (t.net === piece.net || !piece.layers.includes(t.layer)) continue;
    for (let k = 1; k < t.pts.length; k++) {
      see(gapBetween(shape, { t: 's', ax: t.pts[k - 1].x, ay: t.pts[k - 1].y, bx: t.pts[k].x, by: t.pts[k].y, r: t.width / 2 }), rules.nets[t.net].clearance, `a ${board.nets[t.net].name} track`);
    }
  }
  for (const v of fixed.vias) {
    if (v.net !== piece.net) see(gapBetween(shape, { t: 'c', x: v.x, y: v.y, r: v.d / 2 }), rules.nets[v.net].clearance, `a ${board.nets[v.net].name} via`);
  }
  const hit = worst as { gap: number; need: number; label: string } | null;
  if (hit) return hit.gap <= TOUCH ? `touches ${hit.label}` : `is ${mm(hit.gap)} mm from ${hit.label}; the rule is ${mm(hit.need)} mm`;
  const inset = edgeInset(edgeGauge(board), shape);
  if (inset < rules.edge - TOUCH) return edgeFault(inset, rules.edge);
  for (const h of board.holes) {
    const gap = gapBetween(shape, { t: 'c', x: h.x, y: h.y, r: h.d / 2 });
    if (gap < rules.hole - TOUCH) return `is ${mm(gap)} mm from a mounting hole; copper must stay ${mm(rules.hole)} mm clear`;
  }
  return '';
}
