// The fabrication view of a design (P18): the board model, its routed copper
// and the copper check, computed together because every consumer (the PCB
// view, the export dialog, the layout worker) needs all three and they must
// agree. Derived on demand from the design; the result is not stored.
//
// design.fab holds what the user decided about the copper: { pour: true } asks
// for a ground pour on the bottom layer (pcbpour.ts; absent means off), and
// tracks and vias hold hand-drawn and locked copper (pcbmanual.ts), which
// follows the pads it ends on, is left alone by the router and is measured by
// the check with the rest.

import type { Design } from './model';
import { boardOf } from './pcb.ts';
import type { Board } from './pcb.ts';
import { routeBoard, routeRulesOf } from './pcbroute.ts';
import type { RouteOptions, Routing } from './pcbroute.ts';
import { checkBoard } from './pcbcheck.ts';
import type { CheckReport } from './pcbcheck.ts';
import { fabSettingsOf, pourOf } from './pcbpour.ts';
import { manualCopperOf } from './pcbmanual.ts';

export interface Copper { routing: Routing; check: CheckReport }
export interface Fab extends Copper { board: Board }

export function copperOf(design: Design | undefined, board: Board, opts?: RouteOptions): Copper {
  const rules = routeRulesOf(design, board);
  const manual = manualCopperOf(design, board, rules);
  const fixed = manual.tracks.length || manual.vias.length ? { tracks: manual.tracks, vias: manual.vias } : undefined;
  const routing = routeBoard(board, rules, fixed ? { ...opts, fixed } : opts);
  if (manual.orphans.length) routing.orphans = manual.orphans;
  const { moved, rerouted, stretched } = manual.followed;
  if (moved || rerouted || stretched) routing.followed = manual.followed;
  if (fabSettingsOf(design).pour) {
    const made = pourOf(board, routing);
    routing.pours = made.pour ? [made.pour] : [];
    if (made.note) routing.pourNote = made.note;
  }
  return { routing, check: checkBoard(board, routing) };
}

export function fabOf(design: Design | undefined, refs: Map<string, string>, opts?: RouteOptions): Fab {
  const board = boardOf(design, refs);
  return { board, ...copperOf(design, board, opts) };
}
