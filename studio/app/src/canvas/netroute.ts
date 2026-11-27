// Routed net geometry for the editor canvas (P5c-2 parity). The math lives in
// the shared schematic core (studio/site/js/viewer/schematic.mjs) so the
// editor draws exactly what the public viewer draws; this adapter bridges the
// app's Design/NetGeo shapes onto it.
import { netColour, pinWorld, routeNet } from '../../../site/js/viewer/schematic.mjs';
import type { RPin } from '../../../site/js/viewer/schematic.mjs';
import { listComps, listNets } from './model';
import type { CComp, Design } from './model';

export interface NetRoute {
  id: string;
  name: string;
  colour: string | null;                                            // rail colour (GND/VCC/3V3…), null = default copper
  segs: Array<{ x1: number; y1: number; x2: number; y2: number }>;  // routed segments (hit tests)
  mid: { x: number; y: number } | null;                             // label anchor
  d: string;                                                        // rounded path
  junctions: Array<{ x: number; y: number }>;
}

/** Pin ids seen per component across all nets — feeds stable auto-layout. */
export function pinNamesByComp(d: Design | undefined): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const n of listNets(d)) {
    for (const cn of n.connections || []) {
      if (!cn || !cn.componentId || !cn.pinId) continue;
      if (!out.has(cn.componentId)) out.set(cn.componentId, new Set());
      out.get(cn.componentId)!.add(cn.pinId);
    }
  }
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/** Nets routed pin-to-pin with the shared core (side exits, rounded bends). */
export function netRoutes(d: Design | undefined): NetRoute[] {
  const byId = new Map(listComps(d).map((c) => [c.id, c as CComp]));
  const names = pinNamesByComp(d);
  return listNets(d).map((n) => {
    const pts: Array<RPin & { loose?: boolean }> = (n.connections || [])
      .map((cn): (RPin & { loose?: boolean }) | null => {
        if (!cn || !cn.componentId) return null;
        const c = byId.get(cn.componentId);
        if (!c) return null;
        if (cn.pinId) return pinWorld(c, cn.pinId, names.get(cn.componentId) || []);
        // Component-level (pinless) connection: anchor at the body center —
        // exit side chosen below, toward the net's other endpoints.
        return { x: c.x, y: c.y, side: 'left', loose: true };
      })
      .filter((p): p is RPin & { loose?: boolean } => !!p);
    if (pts.length) {
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      for (const p of pts) {
        if (p.loose) p.side = p.x <= cx ? 'right' : 'left';
      }
    }
    const { d: path, junctions, pts: chain } = routeNet(pts);
    const segs: NetRoute['segs'] = [];
    for (let i = 1; i < chain.length; i++) {
      segs.push({ x1: chain[i - 1].x, y1: chain[i - 1].y, x2: chain[i].x, y2: chain[i].y });
    }
    const mid = segs.length
      ? { x: (segs[0].x1 + segs[0].x2) / 2, y: (segs[0].y1 + segs[0].y2) / 2 }
      : pts.length === 1 ? { x: pts[0].x, y: pts[0].y } : null;
    return { id: n.id, name: n.name || '', colour: netColour(n), segs, mid, d: path, junctions };
  }).filter((n) => n.d);
}
