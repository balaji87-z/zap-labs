// The fabrication view of a design (P18): the board model, its routed copper
// and the copper check, computed together because every consumer (the PCB
// view, the export dialog, the layout worker) needs all three and they must
// agree. Derived on demand from the design; none of it is stored.

import type { Design } from './model';
import { boardOf } from './pcb.ts';
import type { Board } from './pcb.ts';
import { routeBoard, routeRulesOf } from './pcbroute.ts';
import type { RouteOptions, Routing } from './pcbroute.ts';
import { checkBoard } from './pcbcheck.ts';
import type { CheckReport } from './pcbcheck.ts';

export interface Copper { routing: Routing; check: CheckReport }
export interface Fab extends Copper { board: Board }

export function copperOf(design: Design | undefined, board: Board, opts?: RouteOptions): Copper {
  const routing = routeBoard(board, routeRulesOf(design, board), opts);
  return { routing, check: checkBoard(board, routing) };
}

export function fabOf(design: Design | undefined, refs: Map<string, string>, opts?: RouteOptions): Fab {
  const board = boardOf(design, refs);
  return { board, ...copperOf(design, board, opts) };
}
