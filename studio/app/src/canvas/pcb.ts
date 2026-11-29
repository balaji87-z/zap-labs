// The board model (P18): one description of the physical board, derived from
// the design, that the PCB view, the 3D view and every fabrication export
// read. What is exported is what is drawn because both come from here.
//
// Millimetres throughout; x to the right, y DOWN (the PCB view's axes). The
// exports flip y and move the origin to the outline's lower-left corner.
//
// Placement: design.pcb[partId] = { x, y, rot?, side? } is the part's centre.
// A part with no stored position is auto-placed on rows below the stored ones,
// the same way for every consumer. `rot` is degrees counter-clockwise seen from
// above, in steps of 90; absent means 0. The schematic's own rotation is a
// drawing choice and is not applied to the board.
//
// Sides: `side: 'bottom'` puts the part on the bottom of the board; anything
// else is the top. The model stays in the one frame, the board seen from
// above. A bottom part is its footprint mirrored left to right (footprint x
// becomes -x) and then turned by `rot`, still counter-clockwise as seen from
// above, through the board. So at rot 0 pad 1 of a bottom part is at the
// right in this frame, and at the left for someone who turns the board over
// about its vertical axis and looks at the part. Every exporter converts from
// this one definition.
//
// Copper layers. A board has two of them, or four when the design says so
// (design.fab.layers = 4; anything else is two). A layer is named by a number
// that never changes meaning: 0 is the top, 1 is the bottom, 2 is the inner
// layer next under the top and 3 the inner layer next above the bottom. So
// copper stored on layer 1 is on the bottom whatever the layer count, and the
// order from the top down is 0, 1 on two layers and 0, 2, 3, 1 on four.
// board.layers lists the board's layers in that order. copperLayer() is the
// one place that says where a layer lies in the board and what it is called
// on screen and in each export; padLayers() is the one place that says which
// layers a pad is on. Vias and through-hole pads go through every layer:
// there are no blind or buried vias.
//
// The outline is the automatic rectangle round the parts unless the design
// stores one (design.fab.outline, outline.ts): a rectangle, a circle or a
// polygon, with or without rounded corners. `shape` is the true edge and
// `outline` its bounding box, which is the frame of every export. With a set
// outline the board no longer grows with the parts: a part that reaches the
// edge or lies beyond it is named in `overEdge`, and is left where it is.
// Mounting holes are the design's list (design.fab.holes) when it has one;
// otherwise four at the corners of a rectangle and none on any other shape.
//
// Net labels are not parts. A ground symbol or a named rail (5V, VCC) gets no
// footprint; the nets that touch ground symbols become one net, and so do the
// nets that touch rails of the same name, because that is what the labels
// mean. A supply becomes a two-pin header so the board can be powered; with
// one wired pin its second pad goes to ground, as the solver reads it.

import { listComps, listNets } from './model.ts';
import type { CComp, Design } from './model';
import { roleOf } from './solver.ts';
import { footprintFor } from './footprints.ts';
import type { BodyDef, FootprintDef, PadShape } from './footprints.ts';
import { autoShape, boxInset, insetAt, shapeOf, storedHoles, storedOutline } from './outline.ts';
import type { Shape, StoredOutline } from './outline.ts';

export interface Pt { x: number; y: number }
export type Side = 'top' | 'bottom';
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

export interface BoardPad {
  index: number;
  part: number;            // index into board.parts
  num: string;             // pad number on the footprint
  pin: string;             // the schematic pin it serves; '' when none is named
  x: number;
  y: number;
  w: number;               // extents along the board's x and y, after rotation
  h: number;
  shape: PadShape;
  r?: number;              // corner radius of a rect pad; absent = square corners
  drill: number;           // plated hole through the board; 0 = surface-mount, on its part's side only
  side: Side;              // the side its part is mounted on
  net: number;             // index into board.nets, -1 = not connected
}

export interface BoardPart {
  id: string;
  ref: string;
  name: string;
  value: string;
  type: string;
  partNumber: string;      // the manufacturer's part number as the design has it, '' when it has none
  manufacturer: string;    // '' when the design names none
  fp: FootprintDef;
  x: number;
  y: number;
  rot: number;
  side: Side;
  auto: boolean;           // placed by the Studio, not by the user
  reason: string;          // why a generic header stands in, when one does
  box: Box;                // courtyard on the board
  body: BodyDef;           // body extents on the board (w/h swap at 90°)
  pads: number[];
}

export interface BoardNet {
  name: string;
  ids: string[];           // the design nets this board net stands for
  pads: number[];
}

export interface BoardHole { x: number; y: number; d: number }

/** A part of the design that is not on the board, and why. */
export interface OffBoard { id: string; ref: string; name: string; reason: string }

export interface Board {
  parts: BoardPart[];
  pads: BoardPad[];
  nets: BoardNet[];
  outline: Box;            // the bounding box of the edge: the frame of every export
  shape: Shape;            // the edge itself: the automatic rectangle, or the outline the design stores
  outlineRefused: string;  // why the outline the design stores is not the one in use; '' when it is, or none is stored
  overEdge: Array<{ ref: string; how: 'across' | 'outside' }>;   // parts that are not wholly on a set outline
  noRoom: string[];        // designators of parts with no stored place that found none on a set outline
  holes: BoardHole[];      // non-plated mounting holes
  thickness: number;
  layers: readonly number[];   // its copper layers by number, from the top down: [0, 1] or [0, 2, 3, 1]
  labels: OffBoard[];      // ground symbols and named rails
  noFootprint: OffBoard[]; // parts whose pins are unknown
  conflicts: string[];     // one pin wired to two different nets
  notes: string[];         // derived connections worth saying out loud
  overlaps: Array<[string, string]>;
}

export const OUTLINE_MARGIN = 6;     // board edge to the nearest courtyard
export const MOUNT_HOLE_D = 3.2;     // M3 clearance
export const MOUNT_HOLE_INSET = 3.5; // hole centre from each edge
export const BOARD_THICKNESS = 1.6;
// Finished copper on each outer layer: 1 oz/ft². An ounce of copper over
// a square foot is 28.35 g / (929.03 cm² x 8.96 g/cm³) = 34.1 µm thick, and
// fabricators quote it as 35 µm (JLCPCB, "Copper Weight (Thickness) Guide":
// "1oz copper = copper thickness of 35 µm"). BOARD_THICKNESS includes the copper.
export const COPPER_THICKNESS = 0.035;
export const COPPER_WEIGHT_OZ = 1;
export const COURTYARD = 0.25;

// A four-layer board is specified as one fabricator's published standard
// build of that thickness: JLCPCB's JLC04161H-7628 ("4-Layer Impedance Control
// Stackup", 1.6 mm, 1 oz outer and 0.5 oz inner copper, jlcpcb.com/impedance,
// read 28 November 2026): top copper 0.035 mm, prepreg 7628 x 1 0.2104 mm,
// inner copper 0.0152 mm, core 1.065 mm, inner copper 0.0152 mm, prepreg
// 0.2104 mm, bottom copper 0.035 mm. Those seven add up to 1.5862 mm and the
// build is sold as 1.6 mm, so the core is written here as what is left of
// BOARD_THICKNESS once the copper and the prepreg are taken off (1.0788 mm):
// the layers then add up to the thickness every other file states. A stack-up
// is the fabricator's to confirm.
export const INNER_COPPER_THICKNESS = 0.0152;
export const INNER_COPPER_WEIGHT_OZ = 0.5;
export const PREPREG_THICKNESS = 0.2104;
export const PREPREG_STYLE = '7628';
export const FOUR_LAYER_CORE_PUBLISHED = 1.065;
export const FOUR_LAYER_BUILD = 'JLC04161H-7628';

export const TOP_LAYER = 0;
export const BOTTOM_LAYER = 1;
export const INNER_LAYERS: readonly number[] = [2, 3];
const TWO_LAYERS: readonly number[] = [TOP_LAYER, BOTTOM_LAYER];
const FOUR_LAYERS: readonly number[] = [TOP_LAYER, INNER_LAYERS[0], INNER_LAYERS[1], BOTTOM_LAYER];

/** The copper layers of a board with this many, by number, from the top down. Anything but 4 is two layers. */
export const copperLayers = (count: unknown): readonly number[] => (count === 4 ? FOUR_LAYERS : TWO_LAYERS);

/** How many copper layers the design asks for: 4 when design.fab.layers is 4, otherwise 2. */
export const layerCountOf = (design: Design | undefined): 2 | 4 =>
  ((design as { fab?: { layers?: unknown } } | undefined)?.fab?.layers === 4 ? 4 : 2);

/** One copper layer of a board: where it lies and what every reader calls it. */
export interface CopperLayer {
  layer: number;           // its number, as stored
  position: number;        // 1 = the top layer, counting down to the bottom
  count: number;           // how many copper layers the board has
  name: string;            // on screen and in sentences: top, inner 1, inner 2, bottom
  title: string;           // the same, capitalised
  inner: boolean;
  side: Side | null;       // the side of the board an outer layer is; null for an inner one
  thickness: number;       // finished copper, mm
  weightOz: number;
  gerber: string;          // file name suffix in the Gerber package
  gerberFunction: string;  // the X2 file function
  ipc: string;             // layer name in IPC-2581
  ipcSide: 'TOP' | 'INTERNAL' | 'BOTTOM';
}

/**
 * The one place a layer number becomes a position in the board and a name.
 * `layers` is the board's list (board.layers), or a layer count. null when
 * the board has no such layer.
 */
export function copperLayer(layer: number, layers: readonly number[] | number): CopperLayer | null {
  const order = typeof layers === 'number' ? copperLayers(layers) : layers;
  const at = order.indexOf(layer);
  if (at < 0) return null;
  const count = order.length;
  const position = at + 1;
  if (at === 0) {
    return { layer, position, count, name: 'top', title: 'Top', inner: false, side: 'top', thickness: COPPER_THICKNESS, weightOz: COPPER_WEIGHT_OZ, gerber: 'F_Cu.gtl', gerberFunction: `Copper,L${position},Top`, ipc: 'F_Cu', ipcSide: 'TOP' };
  }
  if (at === count - 1) {
    return { layer, position, count, name: 'bottom', title: 'Bottom', inner: false, side: 'bottom', thickness: COPPER_THICKNESS, weightOz: COPPER_WEIGHT_OZ, gerber: 'B_Cu.gbl', gerberFunction: `Copper,L${position},Bot`, ipc: 'B_Cu', ipcSide: 'BOTTOM' };
  }
  return { layer, position, count, name: `inner ${at}`, title: `Inner ${at}`, inner: true, side: null, thickness: INNER_COPPER_THICKNESS, weightOz: INNER_COPPER_WEIGHT_OZ, gerber: `In${at}_Cu.g${position}`, gerberFunction: `Copper,L${position},Inr`, ipc: `In${at}_Cu`, ipcSide: 'INTERNAL' };
}

/** A layer's name in a sentence ("top", "inner 1"); a layer the board does not have is named by its number. */
export const layerName = (layer: number, layers: readonly number[] | number): string => copperLayer(layer, layers)?.name ?? `missing (number ${layer})`;

/** One sheet of the board, from the top down: copper, or the dielectric between two copper layers. */
export interface StackSheet { kind: 'copper' | 'prepreg' | 'core'; layer?: number; name: string; thickness: number; note: string }

/**
 * What the board is specified as, from the top down. The sheets add up to
 * BOARD_THICKNESS. Two layers: copper on each side of a core. Four: the
 * published build named above, its core taking up the difference.
 */
export function stackupOf(layers: readonly number[] | number): StackSheet[] {
  const order = typeof layers === 'number' ? copperLayers(layers) : layers;
  const copper = (layer: number): StackSheet => {
    const c = copperLayer(layer, order)!;
    return { kind: 'copper', layer, name: c.ipc, thickness: c.thickness, note: `${c.weightOz} oz copper` };
  };
  if (order.length !== 4) {
    return [copper(order[0]), { kind: 'core', name: 'Core', thickness: BOARD_THICKNESS - 2 * COPPER_THICKNESS, note: 'core' }, copper(order[order.length - 1])];
  }
  const core = BOARD_THICKNESS - 2 * COPPER_THICKNESS - 2 * PREPREG_THICKNESS - 2 * INNER_COPPER_THICKNESS;
  return [
    copper(order[0]),
    { kind: 'prepreg', name: 'Prepreg_1', thickness: PREPREG_THICKNESS, note: `prepreg ${PREPREG_STYLE}` },
    copper(order[1]),
    { kind: 'core', name: 'Core', thickness: core, note: 'core' },
    copper(order[2]),
    { kind: 'prepreg', name: 'Prepreg_2', thickness: PREPREG_THICKNESS, note: `prepreg ${PREPREG_STYLE}` },
    copper(order[3]),
  ];
}

/** The board's specification in a few words, as the README and the Export dialog state it. */
export function specText(layers: readonly number[] | number): string {
  const order = typeof layers === 'number' ? copperLayers(layers) : layers;
  return order.length === 4
    ? `${BOARD_THICKNESS} mm, 4 layers, ${COPPER_WEIGHT_OZ} oz copper on the outer layers and ${INNER_COPPER_WEIGHT_OZ} oz on the inner ones`
    : `${BOARD_THICKNESS} mm, 2 layers, ${COPPER_WEIGHT_OZ} oz copper`;
}

const ONLY_TOP: readonly number[] = [TOP_LAYER];
const ONLY_BOTTOM: readonly number[] = [BOTTOM_LAYER];

/** The outer copper layer of a side of the board. */
export const layerOfSide = (side: Side | undefined): number => (side === 'bottom' ? BOTTOM_LAYER : TOP_LAYER);

/**
 * The copper layers a pad is on, of the board's `layers`: every layer for a
 * drilled pad, the outer layer of its part's side for a surface-mount one. A
 * pad with no side stated is on the top.
 */
export const padLayers = (pad: Pick<BoardPad, 'drill'> & { side?: Side }, layers: readonly number[]): readonly number[] =>
  (pad.drill > 0 ? layers : pad.side === 'bottom' ? ONLY_BOTTOM : ONLY_TOP);

/** The layer a piece of copper is on once the part that carries it is turned over: as far from the bottom as it was from the top. */
export const mirroredLayer = (layer: number, layers: readonly number[]): number => {
  const at = layers.indexOf(layer);
  return at < 0 ? layer : layers[layers.length - 1 - at];
};

type Stored = Record<string, { x?: number; y?: number; rot?: number; side?: unknown } | undefined>;

export const storedPcb = (design: Design | undefined): Stored =>
  ((design as { pcb?: Stored } | undefined)?.pcb) || {};

export const quarter = (deg: unknown): number => {
  const n = Math.round((Number(deg) || 0) / 90);
  return (((n % 4) + 4) % 4) * 90;
};

export const sideOf = (side: unknown): Side => (side === 'bottom' ? 'bottom' : 'top');

/** Footprint-local point → board offset for a part on this side turned by `rot`: a bottom part is mirrored left to right first. */
export const placed = (x: number, y: number, rot: number, side: Side | undefined): Pt =>
  (side === 'bottom' ? rotate(-x + 0, y, rot) : rotate(x, y, rot));

/** Footprint-local point → board offset for a rotation in quarter turns. */
export function rotate(x: number, y: number, rot: number): Pt {
  // "+ 0" keeps a negated zero from becoming -0 in coordinates.
  switch (quarter(rot)) {
    case 90: return { x: y, y: -x + 0 };
    case 180: return { x: -x + 0, y: -y + 0 };
    case 270: return { x: -y + 0, y: x };
    default: return { x, y };
  }
}

/** Half-extents of the courtyard: pads and body, plus the margin. */
export function courtyardOf(fp: FootprintDef): { w: number; h: number } {
  let hx = fp.body.w / 2;
  let hy = fp.body.h / 2;
  for (const p of fp.pads) {
    hx = Math.max(hx, Math.abs(p.x) + p.w / 2);
    hy = Math.max(hy, Math.abs(p.y) + p.h / 2);
  }
  return { w: 2 * (hx + COURTYARD), h: 2 * (hy + COURTYARD) };
}

/**
 * The board a part occupies: its courtyard, or for a module pattern one box
 * per header row (the board between the rows is free for other parts).
 */
export function partAreas(part: Pick<BoardPart, 'fp' | 'x' | 'y' | 'rot' | 'box'> & { side?: Side }): Box[] {
  if (!part.fp.rows) return [part.box];
  const turned = quarter(part.rot) % 180 !== 0;
  return part.fp.rows.map((r) => {
    const o = placed(r.x, r.y, part.rot, part.side);
    const hw = (turned ? r.h : r.w) / 2 + COURTYARD;
    const hh = (turned ? r.w : r.h) / 2 + COURTYARD;
    return { minX: part.x + o.x - hw, minY: part.y + o.y - hh, maxX: part.x + o.x + hw, maxY: part.y + o.y + hh };
  });
}

/**
 * What of a part goes through the board: each drilled pad with the courtyard
 * margin round it. Its leads come out on the other side, so nothing mounted
 * there may sit on them.
 */
export function throughAreas(board: Pick<Board, 'pads'>, part: Pick<BoardPart, 'pads'>): Box[] {
  return part.pads.map((i) => board.pads[i]).filter((p) => p.drill > 0)
    .map((p) => ({ minX: p.x - p.w / 2 - COURTYARD, minY: p.y - p.h / 2 - COURTYARD, maxX: p.x + p.w / 2 + COURTYARD, maxY: p.y + p.h / 2 + COURTYARD }));
}

/** Row placement for parts with no stored position (centres, mm): rows share a centre line. */
export function autoPlace(sizes: Array<{ id: string; w: number; h: number }>, startY: number): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const perRow = Math.max(4, Math.ceil(Math.sqrt(sizes.length || 1)) + 1);
  let y = startY;
  for (let i = 0; i < sizes.length; i += perRow) {
    const row = sizes.slice(i, i + perRow);
    const rowH = Math.max(...row.map((s) => s.h));
    let x = 0;
    for (const s of row) {
      out.set(s.id, { x: x + s.w / 2, y: y + rowH / 2 });
      x += s.w + 8;
    }
    y += rowH + 7;
  }
  return out;
}

/** How far in from both edges a corner hole of a rectangle sits: as far from a rounded corner's arc as from a straight edge. */
export const cornerInset = (r = 0): number => Math.max(MOUNT_HOLE_INSET, r * (1 - Math.SQRT1_2) + MOUNT_HOLE_INSET * Math.SQRT1_2);

/**
 * The holes that go with an outline when the design lists none: four at the
 * corners of a rectangle that has room for them, and none on a circle or a
 * polygon, where no corner is the obvious place.
 */
export function defaultHoles(o: StoredOutline | Box): BoardHole[] {
  const box: Box | null = 'kind' in o ? (o.kind === 'rect' ? { minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h } : null) : o;
  if (!box) return [];
  const inset = cornerInset('kind' in o && o.kind === 'rect' ? o.r : 0);
  const least = 2 * inset + MOUNT_HOLE_D + 1;
  if (box.maxX - box.minX < least || box.maxY - box.minY < least) return [];
  return [
    [box.minX + inset, box.minY + inset],
    [box.maxX - inset, box.minY + inset],
    [box.minX + inset, box.maxY - inset],
    [box.maxX - inset, box.maxY - inset],
  ].map(([x, y]) => ({ x, y, d: MOUNT_HOLE_D }));
}

const PLACE_EDGE = 1;                // a courtyard placed automatically keeps this far from a set edge and from a hole
const PLACE_GAPS = [4, 2, 1];        // between courtyards placed automatically: the widest that still fits
const PLACE_STEP = 0.5;              // the grid a dragged part sits on

/**
 * Places for parts with no stored position on a set outline: each takes the
 * first free spot, row by row from the top left, that keeps its courtyard on
 * the board and clear of the holes and of every part already placed. Those
 * that find none come back in `left`.
 */
export function placeInside(shape: Shape, holes: BoardHole[], sizes: Array<{ id: string; w: number; h: number }>, taken: Box[]): { at: Map<string, Pt>; left: Array<{ id: string; w: number; h: number }> } {
  const at = new Map<string, Pt>();
  const left: Array<{ id: string; w: number; h: number }> = [];
  const used = [...taken];
  const b = shape.box;
  const step = Math.max(PLACE_STEP, Math.ceil(Math.max(b.maxX - b.minX, b.maxY - b.minY) / 200 / PLACE_STEP) * PLACE_STEP);
  const up = (v: number) => Math.ceil(v / PLACE_STEP - 1e-9) * PLACE_STEP;
  for (const s of sizes) {
    let found: Pt | null = null;
    for (const gap of PLACE_GAPS) {
      for (let y = up(b.minY + PLACE_EDGE + s.h / 2); !found && y <= b.maxY - PLACE_EDGE - s.h / 2 + 1e-9; y += step) {
        for (let x = up(b.minX + PLACE_EDGE + s.w / 2); x <= b.maxX - PLACE_EDGE - s.w / 2 + 1e-9; x += step) {
          const box: Box = { minX: x - s.w / 2, minY: y - s.h / 2, maxX: x + s.w / 2, maxY: y + s.h / 2 };
          const hit = used.find((t) => box.minX < t.maxX + gap && t.minX < box.maxX + gap && box.minY < t.maxY + gap && t.minY < box.maxY + gap);
          if (hit) { x = Math.max(x, up(hit.maxX + gap + s.w / 2) - step); continue; }
          if (insetAt(shape, x, y) < PLACE_EDGE + Math.min(s.w, s.h) / 2) continue;
          if (holes.some((h) => Math.hypot(Math.max(box.minX - h.x, 0, h.x - box.maxX), Math.max(box.minY - h.y, 0, h.y - box.maxY)) < h.d / 2 + PLACE_EDGE)) continue;
          if (boxInset(shape, box) < PLACE_EDGE - 1e-9) continue;
          found = { x, y };
          used.push(box);
          break;
        }
      }
      if (found) break;
    }
    if (found) at.set(s.id, found); else left.push(s);
  }
  return { at, left };
}

const GROUND_NAME = /^(gnd|ground|vss|0v|earth)$/i;

export function boardOf(design: Design | undefined, refs: Map<string, string>): Board {
  const comps = listComps(design);
  const dnets = listNets(design);
  const byId = new Map(comps.map((c) => [c.id, c]));
  const refOf = (c: CComp) => refs.get(c.id) || c.name || c.id;

  // ── board nets: design nets, joined where labels say they are one net ─────
  const parent = dnets.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a: number, b: number) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const labelNets = new Map<string, number[]>();   // 'ground' or 'rail:<NAME>' → design net indexes
  dnets.forEach((n, i) => {
    for (const cn of n.connections || []) {
      const c = cn && byId.get(cn.componentId);
      if (!c) continue;
      const role = roleOf(c);
      const key = role === 'ground' ? 'ground' : role === 'rail' ? `rail:${String(c.name || '').trim().toUpperCase()}` : '';
      if (!key) continue;
      if (!labelNets.has(key)) labelNets.set(key, []);
      labelNets.get(key)!.push(i);
    }
  });
  for (const list of labelNets.values()) for (const i of list) join(list[0], i);
  const groundRoot = labelNets.has('ground') ? find(labelNets.get('ground')![0]) : -1;

  const netIndex = new Map<number, number>();      // union root → board net index
  const nets: BoardNet[] = [];
  dnets.forEach((n, i) => {
    const r = find(i);
    if (!netIndex.has(r)) { netIndex.set(r, nets.length); nets.push({ name: '', ids: [], pads: [] }); }
    nets[netIndex.get(r)!].ids.push(n.id);
  });
  for (const [key, list] of labelNets) {
    const net = nets[netIndex.get(find(list[0]))!];
    if (key === 'ground') net.name = 'GND';
    else if (!net.name && new Set(list).size > 1) net.name = key.slice(5);
  }
  dnets.forEach((n, i) => {
    const net = nets[netIndex.get(find(i))!];
    if (!net.name) net.name = n.name || n.id;
  });
  const boardNetOf = (i: number) => netIndex.get(find(i))!;

  // ── the pins each part has on nets, in wiring order ─────────────────────────
  // A connection that names no pin still joins the part to the net; it takes
  // its own pad, keyed by the net.
  const pinsOf = new Map<string, Map<string, number>>();   // part id → pin key → board net
  const conflicts: string[] = [];
  dnets.forEach((n, i) => {
    const bn = boardNetOf(i);
    for (const cn of n.connections || []) {
      const c = cn && byId.get(cn.componentId);
      if (!c) continue;
      const key = cn.pinId ? String(cn.pinId) : `~${bn}`;
      if (!pinsOf.has(c.id)) pinsOf.set(c.id, new Map());
      const m = pinsOf.get(c.id)!;
      const had = m.get(key);
      if (had === undefined) m.set(key, bn);
      else if (had !== bn) conflicts.push(`${refOf(c)} pin ${key} is on two nets (${nets[had].name} and ${nets[bn].name})`);
    }
  });

  // ── footprints ───────────────────────────────────────────────────────────────
  const labels: OffBoard[] = [];
  const noFootprint: OffBoard[] = [];
  const notes: string[] = [];
  const chosen: Array<{ c: CComp; fp: FootprintDef; pinPad: Map<string, number>; reason: string }> = [];
  for (const c of comps) {
    const pins = [...(pinsOf.get(c.id)?.keys() || [])];
    const choice = footprintFor(c, pins);
    if (!choice.fp) {
      (choice.skip === 'label' ? labels : noFootprint).push({ id: c.id, ref: refOf(c), name: c.name || '', reason: choice.reason });
      continue;
    }
    chosen.push({ c, fp: choice.fp, pinPad: choice.pinPad, reason: choice.fp.generic ? choice.reason : '' });
  }

  // ── placement ────────────────────────────────────────────────────────────────
  const read = storedOutline(design);
  const set = read.outline ? shapeOf(read.outline) : null;
  const listed = storedHoles(design);
  const stored = storedPcb(design);
  const at = new Map<string, { x: number; y: number; rot: number; auto: boolean }>();
  const sideAt = (id: string): Side => sideOf(stored[id]?.side);
  const fresh: Array<{ id: string; w: number; h: number }> = [];
  const taken: Box[] = [];
  let maxY = -Infinity;
  for (const { c, fp } of chosen) {
    const s = stored[c.id];
    const size = courtyardOf(fp);
    if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const rot = quarter(s.rot);
      const x = s.x as number;
      const y = s.y as number;
      at.set(c.id, { x, y, rot, auto: false });
      const w = rot % 180 ? size.h : size.w;
      const h = rot % 180 ? size.w : size.h;
      taken.push({ minX: x - w / 2, minY: y - h / 2, maxX: x + w / 2, maxY: y + h / 2 });
      maxY = Math.max(maxY, y + h / 2);
    } else fresh.push({ id: c.id, ...size });
  }
  const noRoomIds = new Set<string>();
  if (set) {
    // A set outline does not move for the parts: they are put on it where there is room.
    const inside = placeInside(set, listed || defaultHoles(read.outline!), fresh, taken);
    for (const [id, p] of inside.at) at.set(id, { ...p, rot: 0, auto: true });
    for (const [id, p] of autoPlace(inside.left, Math.max(maxY, set.box.maxY) + 10)) {
      at.set(id, { x: p.x + set.box.minX, y: p.y, rot: 0, auto: true });
      noRoomIds.add(id);
    }
  } else {
    for (const [id, p] of autoPlace(fresh, Number.isFinite(maxY) ? maxY + 10 : 0)) at.set(id, { ...p, rot: 0, auto: true });
  }

  // ── parts and pads ───────────────────────────────────────────────────────────
  const parts: BoardPart[] = [];
  const pads: BoardPad[] = [];
  const groundNet = groundRoot >= 0
    ? netIndex.get(groundRoot)!
    : (() => { const named = nets.map((n, i) => (GROUND_NAME.test(n.name) ? i : -1)).filter((i) => i >= 0); return named.length === 1 ? named[0] : -1; })();
  for (const { c, fp, pinPad, reason } of chosen) {
    const p = at.get(c.id)!;
    const size = courtyardOf(fp);
    const turned = p.rot % 180 !== 0;
    const w = turned ? size.h : size.w;
    const h = turned ? size.w : size.h;
    const part: BoardPart = {
      id: c.id, ref: refOf(c), name: c.name || '', value: c.value || '', type: c.type || '',
      partNumber: String(c.partNumber || '').trim(), manufacturer: String(c.manufacturer || '').trim(),
      fp, x: p.x, y: p.y, rot: p.rot, side: sideAt(c.id), auto: p.auto, reason,
      box: { minX: p.x - w / 2, minY: p.y - h / 2, maxX: p.x + w / 2, maxY: p.y + h / 2 },
      body: { ...fp.body, w: turned ? fp.body.h : fp.body.w, h: turned ? fp.body.w : fp.body.h },
      pads: [],
    };
    const pinOfPad = new Map<number, string>();
    for (const [pin, idx] of pinPad) pinOfPad.set(idx, pin);
    const wired = pinsOf.get(c.id) || new Map<string, number>();
    fp.pads.forEach((pd, i) => {
      const o = placed(pd.x, pd.y, p.rot, part.side);
      const key = pinOfPad.get(i);
      const net = key !== undefined && wired.has(key) ? wired.get(key)! : -1;
      const pad: BoardPad = {
        index: pads.length, part: parts.length, num: pd.num,
        pin: key && !/^~\d+$/.test(key) ? key : '',
        x: p.x + o.x, y: p.y + o.y,
        w: turned ? pd.h : pd.w, h: turned ? pd.w : pd.h,
        shape: pd.shape, drill: pd.drill, side: part.side, net,
        ...(pd.r ? { r: pd.r } : {}),
      };
      part.pads.push(pad.index);
      pads.push(pad);
    });
    // A supply wired by one pin is a rail to ground: its second pad is the return.
    if (roleOf(c) === 'supply' && !fp.generic && wired.size === 1) {
      const second = pads[part.pads[1]];
      const first = pads[part.pads[0]];
      if (groundNet >= 0 && groundNet !== first.net) {
        second.net = groundNet;
        notes.push(`${part.ref} is a two-pin power header: pad 1 on ${nets[first.net]?.name || 'its net'}, pad 2 on ${nets[groundNet].name}`);
      } else {
        notes.push(`${part.ref} is a two-pin power header, but the design has no ground net for its second pad: that pad is not connected`);
      }
    }
    parts.push(part);
  }
  for (const pad of pads) if (pad.net >= 0) nets[pad.net].pads.push(pad.index);

  // ── outline and mounting holes ───────────────────────────────────────────────
  let shape: Shape;
  if (set) shape = set;
  else {
    let b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const part of parts) {
      b = { minX: Math.min(b.minX, part.box.minX), minY: Math.min(b.minY, part.box.minY), maxX: Math.max(b.maxX, part.box.maxX), maxY: Math.max(b.maxY, part.box.maxY) };
    }
    if (!parts.length) b = { minX: 0, minY: 0, maxX: 60, maxY: 40 };
    shape = autoShape({ minX: b.minX - OUTLINE_MARGIN, minY: b.minY - OUTLINE_MARGIN, maxX: b.maxX + OUTLINE_MARGIN, maxY: b.maxY + OUTLINE_MARGIN });
  }
  const outline = shape.box;
  const holes: BoardHole[] = listed || defaultHoles(read.outline || outline);

  // On a set outline a part can reach the edge or lie beyond it. Measured on
  // its pads and body: the courtyard's margin may hang over.
  const overEdge: Board['overEdge'] = [];
  if (set) {
    for (const part of parts) {
      const insets = partAreas(part).map((a) => boxInset(set, { minX: a.minX + COURTYARD, minY: a.minY + COURTYARD, maxX: a.maxX - COURTYARD, maxY: a.maxY - COURTYARD }));
      if (insets.every((d) => d > 1e-9)) continue;
      overEdge.push({ ref: part.ref, how: insets.every((d) => d < 0) ? 'outside' : 'across' });
    }
  }
  const noRoom = parts.filter((part) => noRoomIds.has(part.id)).map((part) => part.ref);

  // Two parts on one side overlap where their areas cross. Two parts on
  // opposite sides may share board, except where one goes through it: a
  // drilled pad of either may not lie in the other's area.
  const overlaps: Array<[string, string]> = [];
  const areas = parts.map(partAreas);
  const twoSided = new Set(parts.map((part) => part.side)).size > 1;
  const through = parts.map((part) => (twoSided ? throughAreas({ pads }, part) : []));
  const cross = (p: Box, q: Box) => p.minX < q.maxX && q.minX < p.maxX && p.minY < q.maxY && q.minY < p.maxY;
  const meet = (a: Box[], b: Box[]) => a.some((p) => b.some((q) => cross(p, q)));
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const clash = parts[i].side === parts[j].side
        ? meet(areas[i], areas[j])
        : meet(through[i], areas[j]) || meet(through[j], areas[i]);
      if (clash) overlaps.push([parts[i].ref, parts[j].ref]);
    }
  }

  return { parts, pads, nets, outline, shape, outlineRefused: read.refused, overEdge, noRoom, holes, thickness: BOARD_THICKNESS, layers: copperLayers(layerCountOf(design)), labels, noFootprint, conflicts, notes, overlaps };
}

/** The pad-to-pad connections a finished board must make: Σ (pads − 1) over its nets. */
export function connectionCount(board: Board): number {
  let n = 0;
  for (const net of board.nets) n += Math.max(0, net.pads.length - 1);
  return n;
}

// ── Export coordinates ─────────────────────────────────────────────────────────────
// Every export shares one frame: origin at the outline's lower-left corner as
// seen from the top, x to the right, y UP.

export const exportX = (board: Board, x: number): number => x - board.outline.minX;
export const exportY = (board: Board, y: number): number => board.outline.maxY - y;
export const boardSize = (board: Board): { w: number; h: number } =>
  ({ w: board.outline.maxX - board.outline.minX, h: board.outline.maxY - board.outline.minY });
