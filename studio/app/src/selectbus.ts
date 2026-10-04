// P4c selection bus — one window-level event carries canvas↔panel selection
// and library→canvas place requests, in the same style as the cross-probe
// scaffold (canvas/crossprobe.ts). The canvas stays the source of truth: it
// echoes every selection change with source 'canvas'; panels apply only
// 'panel' events, so neither side can echo itself into a loop.
//
// Detail shapes:
//   zs:select → { ids: string[], source: 'canvas' | 'panel', focus?: boolean }
//               focus=true asks the canvas to centre the object (Checks will
//               use it from P4d; the Objects panel uses plain select).
//   zs:place  → { spec: PlaceSpec }  — place at the current view centre.

export const SELECT_EVENT = 'zs:select';
export const PLACE_EVENT = 'zs:place';

export interface PlaceSpec {
  type: string;
  name: string;
  value?: string;
  footprint?: string;
  partNumber?: string;
  manufacturer?: string;
  datasheet?: string;
}

export interface SelectDetail {
  ids: string[];
  source: 'canvas' | 'panel';
  focus?: boolean;
}

export function selectFrom(ids: string[], source: 'canvas' | 'panel', focus = false): void {
  window.dispatchEvent(new CustomEvent(SELECT_EVENT, { detail: { ids, source, focus } }));
}

export function onSelect(cb: (d: SelectDetail) => void): () => void {
  const handler = (e: Event) => {
    const d = (e as CustomEvent).detail as SelectDetail | undefined;
    if (d && Array.isArray(d.ids)) cb(d);
  };
  window.addEventListener(SELECT_EVENT, handler);
  return () => window.removeEventListener(SELECT_EVENT, handler);
}

export function requestPlace(spec: PlaceSpec): void {
  window.dispatchEvent(new CustomEvent(PLACE_EVENT, { detail: { spec } }));
}

export function onPlace(cb: (spec: PlaceSpec) => void): () => void {
  const handler = (e: Event) => {
    const d = (e as CustomEvent).detail as { spec?: PlaceSpec } | undefined;
    if (d?.spec) cb(d.spec);
  };
  window.addEventListener(PLACE_EVENT, handler);
  return () => window.removeEventListener(PLACE_EVENT, handler);
}
