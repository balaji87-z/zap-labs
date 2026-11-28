// P4b canvas model — the design JSONB shape the editor reads/writes plus the
// pure geometry the interaction engine needs (hit tests, grid/alignment
// snapping, net lookup, bounding boxes). No React, no side effects.

export interface CComp {
  id: string;
  type: string;
  name: string;
  x: number;
  y: number;
  rotation?: number;
  locked?: boolean;
  hidden?: boolean;         // Objects-tree visibility toggle (P4c)
  // Inspector-editable part fields (§10.6) — plain strings on the JSONB.
  value?: string;
  footprint?: string;
  partNumber?: string;
  manufacturer?: string;
  tolerance?: string;
  rating?: string;
  model3d?: string;
  datasheet?: string;
  notes?: string;
  simModel?: string;      // Inspector: Simulation section model link (§10.6)
}
export interface CNetConn { componentId: string; pinId?: string }
export interface CNet {
  id: string;
  name: string;
  connections: CNetConn[];
  hidden?: boolean;
  netClass?: string;        // Inspector: class / width / impedance / colour (§10.6)
  width?: string;
  impedance?: string;
  color?: string;
}
export interface CWire {
  id: string;
  points: number[];         // [x0,y0,x1,y1,…] world units
  hidden?: boolean;
  layer?: string;
  width?: string;
  net?: string;
  curve?: string;
}
export interface CComment { id: string; x: number; y: number; text: string; hidden?: boolean }
export interface CText {
  id: string;
  x: number;
  y: number;
  text: string;
  hidden?: boolean;
  size?: string;
  layer?: string;
  rotation?: number;
}

export interface Design {
  components?: CComp[];
  nets?: CNet[];
  wires?: CWire[];
  comments?: CComment[];
  texts?: CText[];
  stackup?: Stackup;         // P7c §10.13 — layer stack (absent = 2-layer default)
  meta?: Record<string, any>;
}

// ── Stackup / layers (P7c, spec §10.13) ────────────────────────────────────
// Copper layers use the Inspector's existing vocabulary ('top'/'bottom') plus
// 'in1'…'in4' for the 4- and 6-layer presets; 'silk' is the always-present
// non-copper row. Objects without a layer behave as 'top'.
export interface StackLayer {
  id: string;
  name: string;
  kind: 'signal' | 'inner' | 'silk';
  visible: boolean;
  locked: boolean;
}
export interface Stackup {
  preset: 2 | 4 | 6;
  active: string;
  layers: StackLayer[];
}

const CU_BY_PRESET: Record<number, string[]> = {
  2: ['top', 'bottom'],
  4: ['top', 'in1', 'in2', 'bottom'],
  6: ['top', 'in1', 'in2', 'in3', 'in4', 'bottom'],
};
// Every id the model can name — used to decide which layers are *absent*
// from a stackup (orphans hide; ids outside this vocabulary stay visible so
// nothing can strand itself invisibly).
export const ALL_LAYER_IDS = ['top', 'in1', 'in2', 'in3', 'in4', 'bottom', 'silk'];

export function stackLayers(preset: number): StackLayer[] {
  const cu = CU_BY_PRESET[preset] || CU_BY_PRESET[2];
  const rows: StackLayer[] = cu.map((id) => ({
    id,
    name: id === 'top' ? 'Top copper' : id === 'bottom' ? 'Bottom copper' : `Inner ${id.slice(2)}`,
    kind: id === 'top' || id === 'bottom' ? 'signal' : 'inner',
    visible: true,
    locked: false,
  }));
  rows.push({ id: 'silk', name: 'Silkscreen', kind: 'silk', visible: true, locked: false });
  return rows;
}

export function stackOf(d: Design | undefined): Stackup {
  const s = d?.stackup;
  if (s && Array.isArray(s.layers) && s.layers.length) {
    return { preset: s.preset || 2, active: s.active || 'top', layers: s.layers };
  }
  return { preset: 2, active: 'top', layers: stackLayers(2) };
}

// Preset change: rebuild the layer list, carrying visibility/lock state over
// for layers that survive. Objects on dropped layers keep their saved layer —
// the panel surfaces them as orphans rather than rewriting the design.
export function stackSetPreset(cur: Stackup, preset: number): Stackup {
  const prev = new Map(cur.layers.map((l) => [l.id, l]));
  const layers = stackLayers(preset).map((l) => {
    const old = prev.get(l.id);
    return old ? { ...l, visible: old.visible, locked: old.locked } : l;
  });
  const active = layers.some((l) => l.id === cur.active) ? cur.active : 'top';
  return { preset: preset as 2 | 4 | 6, active, layers };
}

export const GRID = 10;        // world units per grid step — 10 units = 1 mm
export const UNIT = 10;        // world units per display mm (status-bar coords)
export const PART_W = 92;      // default schematic body, world units
export const PART_H = 44;
export const MIN_K = 0.25;
export const MAX_K = 6;

let idSeq = 0;
export function newId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}${idSeq.toString(36)}`;
}

export function listComps(d: Design | undefined): CComp[] {
  return Array.isArray(d?.components) ? d!.components!.filter(Boolean) : [];
}
export function listNets(d: Design | undefined): CNet[] {
  return Array.isArray(d?.nets) ? d!.nets!.filter(Boolean) : [];
}
export function listWires(d: Design | undefined): CWire[] {
  return Array.isArray(d?.wires) ? d!.wires!.filter(Boolean) : [];
}
export function listComments(d: Design | undefined): CComment[] {
  return Array.isArray(d?.comments) ? d!.comments!.filter(Boolean) : [];
}
export function listTexts(d: Design | undefined): CText[] {
  return Array.isArray(d?.texts) ? d!.texts!.filter(Boolean) : [];
}

// Deterministic refdes by type prefix (R/C/L/D/U/…), numbered in board order
// (y then x) so labels are stable across re-renders and reloads.
const PREFIX: Array<[RegExp, string]> = [
  [/resistor/i, 'R'],
  [/capacitor/i, 'C'],
  [/inductor/i, 'L'],
  [/diode|led/i, 'D'],
  [/supply|regulator|battery/i, 'V'],
  [/gnd/i, 'GND'],
];
export function prefixOf(type: string, name: string): string {
  const hay = `${type} ${name}`;
  for (const [re, p] of PREFIX) if (re.test(hay)) return p;
  return 'U';
}
export function refdesMap(comps: CComp[]): Map<string, string> {
  const sorted = [...comps].sort((a, b) => (a.y - b.y) || (a.x - b.x) || a.id.localeCompare(b.id));
  const counters = new Map<string, number>();
  const out = new Map<string, string>();
  for (const c of sorted) {
    const p = prefixOf(c.type, c.name);
    const n = (counters.get(p) || 0) + 1;
    counters.set(p, n);
    out.set(c.id, p === 'GND' ? 'GND' : `${p}${n}`);
  }
  return out;
}

export function snapGrid(v: number): number {
  return Math.round(v / GRID) * GRID;
}

export function hitPart(d: Design | undefined, wx: number, wy: number): CComp | null {
  const comps = listComps(d);
  for (let i = comps.length - 1; i >= 0; i--) {
    const c = comps[i];
    if (c.hidden) continue;   // invisible parts can't be clicked (Objects tree still lists them)
    if (Math.abs(wx - c.x) <= PART_W / 2 && Math.abs(wy - c.y) <= PART_H / 2) return c;
  }
  return null;
}

export function netsTouching(d: Design | undefined, compId: string): string[] {
  return listNets(d).filter((n) => n.connections.some((cn) => cn.componentId === compId)).map((n) => n.id);
}

export interface NetGeo {
  id: string;
  name: string;
  segs: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  mid: { x: number; y: number } | null;
}

// Net polylines through component centers (same drawing the thumbnails use).
export function netGeometry(d: Design | undefined): NetGeo[] {
  const byId = new Map(listComps(d).map((c) => [c.id, c]));
  return listNets(d).map((n) => {
    const pts = n.connections
      .map((cn) => byId.get(cn.componentId))
      .filter((c): c is CComp => !!c)
      .map((c) => ({ x: c.x, y: c.y }));
    const segs: NetGeo['segs'] = [];
    for (let i = 1; i < pts.length; i++) {
      segs.push({ x1: pts[i - 1].x, y1: pts[i - 1].y, x2: pts[i].x, y2: pts[i].y });
    }
    const mid = segs.length
      ? { x: (segs[0].x1 + segs[0].x2) / 2, y: (segs[0].y1 + segs[0].y2) / 2 }
      : pts.length === 1 ? { x: pts[0].x, y: pts[0].y } : null;
    return { id: n.id, name: n.name, segs, mid };
  });
}

export function segDistance(px: number, py: number, s: { x1: number; y1: number; x2: number; y2: number }): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - s.x1, py - s.y1);
  let t = ((px - s.x1) * dx + (py - s.y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
}

export interface Guide { axis: 'v' | 'h'; at: number; from: number; to: number }

// Relative (alignment) snapping: after an optional grid snap, line the moving
// body's edges/centers up against every other body within the threshold and
// report the green guides that justify the snap.
export function alignPart(
  raw: { x: number; y: number },
  others: CComp[],
  threshold: number,
  snapOn: boolean,
): { x: number; y: number; guides: Guide[]; snapped: boolean } {
  let x = snapOn ? snapGrid(raw.x) : raw.x;
  let y = snapOn ? snapGrid(raw.y) : raw.y;
  const guides: Guide[] = [];
  let snapped = false;

  const tryAxis = (axis: 'v' | 'h') => {
    const half = axis === 'v' ? PART_W / 2 : PART_H / 2;
    const moving = axis === 'v' ? [x - half, x, x + half] : [y - half, y, y + half];
    let best: { delta: number; at: number; from: number; to: number } | null = null;
    for (const o of others) {
      const oHalf = axis === 'v' ? PART_W / 2 : PART_H / 2;
      const targets = axis === 'v' ? [o.x - oHalf, o.x, o.x + oHalf] : [o.y - oHalf, o.y, o.y + oHalf];
      for (const m of moving) {
        for (const t of targets) {
          const delta = t - m;
          if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) {
            const lo = Math.min(axis === 'v' ? o.y : o.x, axis === 'v' ? y : x) - (axis === 'v' ? PART_H : PART_W) / 2;
            const hi = Math.max(axis === 'v' ? o.y : o.x, axis === 'v' ? y : x) + (axis === 'v' ? PART_H : PART_W) / 2;
            best = { delta, at: t, from: lo - 8, to: hi + 8 };
          }
        }
      }
    }
    if (best) {
      snapped = true;
      if (axis === 'v') x += best.delta;
      else y += best.delta;
      guides.push({ axis, at: best.at, from: best.from, to: best.to });
    }
  };
  tryAxis('v');
  tryAxis('h');
  return { x, y, guides, snapped };
}

export function bboxOf(d: Design | undefined): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const c of listComps(d)) {
    xs.push(c.x - PART_W / 2, c.x + PART_W / 2);
    ys.push(c.y - PART_H / 2, c.y + PART_H / 2);
  }
  for (const w of listWires(d)) {
    for (let i = 0; i < w.points.length; i += 2) { xs.push(w.points[i]); ys.push(w.points[i + 1]); }
  }
  for (const c of listComments(d)) { xs.push(c.x); ys.push(c.y); }
  for (const t of listTexts(d)) { xs.push(t.x); ys.push(t.y); }
  if (!xs.length) return null;
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
