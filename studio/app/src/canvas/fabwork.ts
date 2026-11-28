// Routing off the render thread (P18). The PCB view and the Export dialog
// both need the routed copper for a design; routing a board can take from a
// few milliseconds to seconds, so it runs in the layout worker and the answer
// is kept per design object: panning, zooming and opening the dialog never
// route again, and the view and the dialog cannot disagree.
//
// With no Worker (or a worker chunk that fails to load) the same code runs
// here on a timer instead, so nothing is ever left unrouted for lack of one.
import type { Design } from './model';
import { listComps, refdesMap } from './model.ts';
import { boardOf } from './pcb.ts';
import { copperOf } from './fab.ts';
import type { Copper } from './fab.ts';

export interface CopperResult extends Copper { ms: number; mode: 'worker' | 'fallback' }

const cache = new WeakMap<Design, Promise<CopperResult>>();
const waiting = new Map<number, { design: Design; resolve: (r: CopperResult) => void }>();
let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;

function here(design: Design): CopperResult {
  const t0 = performance.now();
  const copper = copperOf(design, boardOf(design, refdesMap(listComps(design))));
  return { ...copper, ms: performance.now() - t0, mode: 'fallback' };
}

function layoutWorker(): Worker | null {
  if (worker || workerBroken) return worker;
  try {
    worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { id: number; copper: Copper; ms: number };
      const job = waiting.get(d.id);
      if (!job) return;
      waiting.delete(d.id);
      job.resolve({ ...d.copper, ms: d.ms, mode: 'worker' });
    };
    // A worker that cannot start answers nobody: route what is waiting here
    // and stop asking it.
    worker.onerror = () => {
      workerBroken = true;
      worker?.terminate();
      worker = null;
      for (const [id, job] of [...waiting]) { waiting.delete(id); job.resolve(here(job.design)); }
    };
  } catch {
    workerBroken = true;
    worker = null;
  }
  return worker;
}

/** The routed copper and its check for this design object. */
export function copperFor(design: Design): Promise<CopperResult> {
  const hit = cache.get(design);
  if (hit) return hit;
  const job = new Promise<CopperResult>((resolve) => {
    const w = layoutWorker();
    if (!w) { setTimeout(() => resolve(here(design)), 0); return; }
    seq += 1;
    waiting.set(seq, { design, resolve });
    w.postMessage({ id: seq, design });
  });
  cache.set(design, job);
  return job;
}
