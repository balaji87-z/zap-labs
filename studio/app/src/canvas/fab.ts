// The fabrication view of a design (P18): the board model, its routed copper
// and the copper check, computed together because every consumer (the PCB
// view, the export dialog, the layout worker) needs all three and they must
// agree. Derived on demand from the design; the result is not stored.
//
// design.fab holds what the user decided about the copper: layers: 4 makes it
// a four-layer board (pcb.ts; absent means two), pour asks for a ground pour
// and plane for a plane on a supply net (pcbpour.ts; absent means off), and
// tracks and vias hold hand-drawn and locked copper (pcbmanual.ts), which
// follows the pads it ends on, is left alone by the router and is measured by
// the check with the rest.
//
// Pours and connections. On a two-layer board the pour is laid over the
// finished routing and makes no connection: the router has drawn every one it
// could, and one it could not stays open whatever the pour happens to join.
// On a four-layer board a poured net (the ground pour's, a supply plane's) is
// connected by its plane where the plane reaches:
//   1. every other net is routed;
//   2. the pours are laid on that copper, and the copper check (padPieces in
//      pcbcheck.ts) says which pads of each poured net are one piece of
//      copper now;
//   3. the router joins the pieces that are left with tracks, as it joins
//      pads;
//   4. the pours are laid again over the finished copper (a new via has to be
//      cleared on the other planes), and the check is asked again.
// What is reported as connected is only ever the check's answer in step 4,
// read off the copper: a connection of a poured net is open exactly when its
// pads are in different pieces, whatever the router or the first pour had.

import type { Design } from './model';
import { boardOf } from './pcb.ts';
import type { Board } from './pcb.ts';
import { routeBoard, routeRulesOf } from './pcbroute.ts';
import type { RouteOptions, Routing, Unrouted } from './pcbroute.ts';
import { checkBoard, padPieces } from './pcbcheck.ts';
import type { CheckReport } from './pcbcheck.ts';
import { fabSettingsOf, pourOf, poursAsked } from './pcbpour.ts';
import { manualCopperOf } from './pcbmanual.ts';

export interface Copper { routing: Routing; check: CheckReport }
export interface Fab extends Copper { board: Board }

export function copperOf(design: Design | undefined, board: Board, opts?: RouteOptions): Copper {
  const rules = routeRulesOf(design, board);
  const manual = manualCopperOf(design, board, rules);
  const fixed = manual.tracks.length || manual.vias.length ? { tracks: manual.tracks, vias: manual.vias } : undefined;
  const set = fabSettingsOf(design);
  const { asks, notes } = set.pour || set.plane ? poursAsked(design, board) : { asks: [], notes: [] };
  const planes = board.layers.length === 4 && !opts?.connect ? [...new Set(asks.map((a) => a.net))] : [];
  const lay = (onto: Routing): { pours: NonNullable<Routing['pours']>; said: string[] } => {
    const pours: NonNullable<Routing['pours']> = [];
    const said = [...notes];
    for (const ask of asks) {
      const made = pourOf(board, onto, ask);
      if (made.pour) pours.push(made.pour); else said.push(made.note);
    }
    return { pours, said };
  };

  let routing: Routing;
  if (!planes.length) {
    routing = routeBoard(board, rules, fixed ? { ...opts, fixed } : opts);
    if (set.pour || set.plane) {
      const { pours, said } = lay(routing);
      routing.pours = pours;
      if (said.length) routing.pourNote = said.join('; ');
    }
  } else {
    // The pads of a net by the piece of copper they are in, as the check reads the copper.
    const piecesOf = (onto: Routing, net: number): number[][] => {
      const piece = padPieces(board, onto);
      const by = new Map<number, number[]>();
      for (const pi of board.nets[net].pads) { if (!by.has(piece[pi])) by.set(piece[pi], []); by.get(piece[pi])!.push(pi); }
      return [...by.values()];
    };
    /**
     * Routed copper with the pours laid over it, and the connections of the
     * poured nets as the copper has them. `open` is what the router left open
     * on the other nets; `byTracks` how many connections of each poured net
     * the router's own tracks made.
     */
    const finish = (routed: Routing, open: Unrouted[], byTracks: (net: number) => number): Routing => {
      const { pours, said } = lay(routed);
      const out: Routing = { ...routed, pours };
      const unrouted = [...open];
      let byPlane = 0;
      for (const net of planes) {
        const pieces = piecesOf(out, net);
        const reason = routed.unrouted.find((u) => u.net === net)?.reason || 'no-path';
        // Open: one connection for every piece beyond the first, named by a pad of each.
        for (const list of pieces.slice(1)) unrouted.push({ net, a: pieces[0][0], b: list[0], reason });
        byPlane += Math.max(0, board.nets[net].pads.length - pieces.length - byTracks(net));
      }
      out.connections = board.nets.reduce((n, net) => n + Math.max(0, net.pads.length - 1), 0);
      out.unrouted = unrouted;
      out.routed = out.connections - unrouted.length;
      out.byPlane = byPlane;
      if (said.length) out.pourNote = said.join('; '); else delete out.pourNote;
      return out;
    };
    const others = board.nets.map((_, i) => i).filter((i) => !planes.includes(i));
    const first = routeBoard(board, rules, { ...opts, ...(fixed ? { fixed } : {}), nets: others });
    const before = { ...first, pours: lay(first).pours };
    const piecesBefore = new Map(planes.map((net) => [net, piecesOf(before, net)]));
    const joined = planes.flatMap((net) => piecesBefore.get(net)!.filter((list) => list.length > 1));
    const second = routeBoard(board, rules, { ...opts, fixed: { tracks: first.tracks, vias: first.vias }, nets: planes, joined });
    routing = finish({
      ...second,
      expansions: first.expansions + second.expansions,
      ...(first.ripup || second.ripup ? { ripup: { tried: (first.ripup?.tried || 0) + (second.ripup?.tried || 0), kept: (first.ripup?.kept || 0) + (second.ripup?.kept || 0) } } : {}),
      outerLeft: (first.outerLeft || 0) + (second.outerLeft || 0),
    }, first.unrouted, (net) => piecesBefore.get(net)!.length - 1 - second.unrouted.filter((u) => u.net === net).length);
    // The poured nets were routed last, round everything else. Where that
    // leaves a connection open, the board is also routed with every net
    // taking its turn and the pours laid over the result, and the better of
    // the two is kept: a plane never costs a connection.
    if (routing.unrouted.length) {
      const plain = routeBoard(board, rules, fixed ? { ...opts, fixed } : opts);
      const alt = finish(plain, plain.unrouted.filter((u) => !planes.includes(u.net)),
        (net) => Math.max(0, board.nets[net].pads.length - 1) - plain.unrouted.filter((u) => u.net === net).length);
      if (alt.unrouted.length < routing.unrouted.length) routing = alt;
    }
  }
  if (manual.orphans.length) routing.orphans = manual.orphans;
  if (manual.offLayer.length) routing.offLayer = manual.offLayer;
  const { moved, rerouted, stretched } = manual.followed;
  if (moved || rerouted || stretched) routing.followed = manual.followed;
  return { routing, check: checkBoard(board, routing) };
}

export function fabOf(design: Design | undefined, refs: Map<string, string>, opts?: RouteOptions): Fab {
  const board = boardOf(design, refs);
  return { board, ...copperOf(design, board, opts) };
}
