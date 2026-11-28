// The fabrication view of a design (P18): the board model, its routed copper
// and the copper check, computed together because every consumer (the PCB
// view, the export dialog, the layout worker) needs all three and they must
// agree. Derived on demand from the design; none of it is stored.
//
// design.fab holds the per-board switches: { pour: true } asks for a ground
// pour on the bottom layer (pcbpour.ts). Absent means off.

import type { Design } from './model';
import { boardOf } from './pcb.ts';
import type { Board } from './pcb.ts';
import { routeBoard, routeRulesOf } from './pcbroute.ts';
import type { RouteOptions, Routing } from './pcbroute.ts';
import { checkBoard } from './pcbcheck.ts';
import type { CheckReport } from './pcbcheck.ts';
import { fabSettingsOf, pourOf } from './pcbpour.ts';

export interface Copper { routing: Routing; check: CheckReport }
export interface Fab extends Copper { board: Board }

export function copperOf(design: Design | undefined, board: Board, opts?: RouteOptions): Copper {
  const routing = routeBoard(board, routeRulesOf(design, board), opts);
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
