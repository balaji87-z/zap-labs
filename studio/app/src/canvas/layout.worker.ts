// Heavy layout off the main thread (P8f; P18 routes here). fabwork.ts posts a
// design; this builds the board, routes it, runs the copper check and posts
// the result back. Thin by design: the logic lives in pcb.ts, pcbroute.ts and
// pcbcheck.ts (unit-tested); this file only wires the message channel so Vite
// emits it as its own chunk.
import type { Design } from './model';
import { listComps, refdesMap } from './model.ts';
import { boardOf } from './pcb.ts';
import { copperOf } from './fab.ts';
import type { Copper } from './fab.ts';

interface Req { id: number; design: Design }

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<Req>) => void) | null;
  postMessage: (m: { id: number; copper: Copper; ms: number }) => void;
};

ctx.onmessage = (e) => {
  const { id, design } = e.data;
  const t0 = performance.now();
  const copper = copperOf(design, boardOf(design, refdesMap(listComps(design))));
  ctx.postMessage({ id, copper, ms: performance.now() - t0 });
};
