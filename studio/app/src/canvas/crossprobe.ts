// Cross-probe scaffold (§9.5): selecting an object in one view pulses it in
// the others for 600 ms. Today only the schematic canvas exists; the PCB/3D
// tabs (P7) dispatch and listen through this module instead of wiring up
// their own events.

export const CROSSPROBE_EVENT = 'zs:crossprobe';

export function crossProbe(id: string | null): void {
  window.dispatchEvent(new CustomEvent(CROSSPROBE_EVENT, { detail: { id } }));
}

export function onCrossProbe(cb: (id: string | null) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent).detail || {};
    cb(detail.id ?? null);
  };
  window.addEventListener(CROSSPROBE_EVENT, handler);
  return () => window.removeEventListener(CROSSPROBE_EVENT, handler);
}
