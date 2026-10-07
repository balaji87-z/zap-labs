// P8f — heavy layout off the main thread. PcbStage posts the net/footprint
// inputs for boards at or above the heavy threshold; this computes the
// nearest-neighbour chains + copper paths and posts the result back. Thin by
// design — the logic lives in netart.ts (unit-tested); this file only wires
// the message channel so Vite emits it as its own chunk.
import type { CNet } from './model';
import type { FpMap, NetArt, PlaceMap } from './netart';
import { computeNetArt } from './netart';
import { roundedPath } from '../../../site/js/viewer/schematic.mjs';

interface Req {
  id: number;
  nets: CNet[];
  place: PlaceMap;
  fpMap: FpMap;
}

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<Req>) => void) | null;
  postMessage: (m: { id: number; art: NetArt[]; ms: number }) => void;
};

ctx.onmessage = (e) => {
  const { id, nets, place, fpMap } = e.data;
  const t0 = performance.now();
  const art = computeNetArt(nets, place, fpMap, (pts, r) => roundedPath(pts, r));
  ctx.postMessage({ id, art, ms: performance.now() - t0 });
};
