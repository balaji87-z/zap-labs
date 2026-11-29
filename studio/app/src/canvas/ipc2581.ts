// IPC-2581 revision C (P22): the board model and its routed copper as one XML
// document. A pure text builder, like gerber.ts: nothing here decides anything
// about the board, and the copper it describes is the copper the Gerbers draw
// (the same pads, tracks, vias, pour rectangles, holes, mask openings and
// silkscreen strokes, read from the same model).
//
// One frame, the Gerbers' frame: millimetres, origin at the outline's
// lower-left corner seen from the top, x right, y up. Rotation is degrees
// counter-clockwise seen from the top.
//
// A part on the bottom is a Component on the bottom copper layer whose Xform
// says mirror. A package is in its footprint's own frame, and a reader places
// it by turning it first and mirroring it left to right second, where the
// board model mirrors first and turns second by `rot`: the same placement is
// rotation = -rot with mirror. A board with a bottom part has a bottom
// silkscreen layer; a board with none is written as it was before parts had
// sides.
//
// The stackup is the board the Studio designs for (stackupOf in pcb.ts):
// every copper layer the board has, from the top down, with the dielectric
// between each two, adding up to BOARD_THICKNESS. A four-layer board has two
// inner conductor layers; vias and through-hole pads have a land on each, and
// the drill layer spans from the top copper to the bottom. A layer's name
// comes from copperLayer() in pcb.ts.
//
// A part number goes where the schema puts one: the BOM item names the part by
// the Studio's own key (OEMDesignNumberRef), and the approved-vendor list (Avl)
// gives that key its part number and, through an Enterprise, its manufacturer.
// A part with no part number has no Avl entry.
//
// The schema requires some values the Studio has no basis for. Each takes the
// schema's neutral value and is listed in studio/FABRICATION.md:
//   every tolerance (stackup, holes) is 0; the stackup is PROPOSED and
//   measured OTHER; the sender's enterprise and person are UNKNOWN, and so is
//   the vendor of a part number with no manufacturer; every package is type
//   OTHER with pinOneOrientation OTHER.
//
// Names: IPC-2581 names allow at most one colon and must not be empty, and
// net, package and designator names are keys, so a name is cleaned and, where
// two would collide, numbered.

import type { Fab } from './fab.ts';
import type { BoardPad, BoardPart, Side } from './pcb.ts';
import { boardSize, copperLayer, exportX, exportY, layerOfSide, padLayers, stackupOf } from './pcb.ts';
import type { FootprintDef, PadShape } from './footprints.ts';
import { MASK_EXPANSION } from './gerber.ts';
import { partSilk } from './silk.ts';
import { reversed } from './outline.ts';

export const IPC2581_LAYERS = {
  topCopper: 'F_Cu',
  core: 'Core',
  bottomCopper: 'B_Cu',
  topMask: 'F_Mask',
  bottomMask: 'B_Mask',
  topSilk: 'F_Silkscreen',
  bottomSilk: 'B_Silkscreen',
  drill: 'Drill',
} as const;
export const IPC2581_STEP = 'board';
export const IPC2581_BOM = 'bom';
export const IPC2581_STACKUP = 'stackup';
export const IPC2581_AVL = 'avl';
export const IPC2581_SOFTWARE = { name: 'ZapLabs Studio', vendor: 'ZapLabs', revision: 'P22' } as const;
const NAMESPACE = 'http://webstds.ipc.org/2581';
const ROLE = 'sender';
const UNKNOWN = 'UNKNOWN';

export interface Ipc2581Meta {
  name: string;        // project name
  revision: number;    // project revision
  timestamp: string;   // an xsd:dateTime, e.g. 2026-11-27T12:00:00Z
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

/** Attribute text: the five XML entities; characters XML 1.0 cannot carry are dropped. */
export const xmlEscape = (s: string): string => String(s)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');

/** A number as the file writes it: at most six decimals, no trailing zeros, never -0. */
export const ipcNum = (v: number): string => {
  const s = v.toFixed(6).replace(/\.?0+$/, '');
  return s === '-0' || s === '' ? '0' : s;
};

/** A name the schema accepts (qualifiedNameType): not empty, no control characters, at most one colon. */
export function ipcName(text: string, fallback: string): string {
  const s = String(text ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
  if (!s) return fallback;
  const first = s.indexOf(':');
  if (first < 0) return s;
  const head = s.slice(0, first);
  const tail = s.slice(first + 1).replace(/:/g, '_');
  return head && tail ? `${head}:${tail}` : `${head}_${tail}`.replace(/^_|_$/g, '') || fallback;
}

/** Names made unique in order: the second "N" becomes "N_2". */
function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let out = name;
    for (let k = 2; used.has(out); k++) out = `${name}_${k}`;
    used.add(out);
    return out;
  });
}

type Attrs = Record<string, string | number | boolean | undefined>;

class Xml {
  lines: string[] = [];
  depth = 0;
  tag(name: string, attrs: Attrs): string {
    let s = `<${name}`;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined) continue;
      s += ` ${k}="${typeof v === 'number' ? ipcNum(v) : xmlEscape(String(v))}"`;
    }
    return s;
  }
  leaf(name: string, attrs: Attrs = {}) { this.lines.push(`${'  '.repeat(this.depth)}${this.tag(name, attrs)}/>`); }
  open(name: string, attrs: Attrs = {}) { this.lines.push(`${'  '.repeat(this.depth)}${this.tag(name, attrs)}>`); this.depth += 1; }
  close(name: string) { this.depth -= 1; this.lines.push(`${'  '.repeat(this.depth)}</${name}>`); }
  within(name: string, attrs: Attrs, body: () => void) { this.open(name, attrs); body(); this.close(name); }
}

// `r` is the corner radius of a rectangle; 0 is a plain one.
const shapeId = (shape: PadShape, w: number, h: number, r = 0): string =>
  (shape === 'circle' ? `CIRCLE_${ipcNum(w)}` : `RECT_${ipcNum(w)}x${ipcNum(h)}${r > 0 ? `_R${ipcNum(r)}` : ''}`);

interface Stack { name: string; shape: PadShape; w: number; h: number; r: number; drill: number; via: boolean; layers: readonly number[] }

const padStackName = (shape: PadShape, w: number, h: number, r: number, drill: number, side: Side): string =>
  `${drill > 0 ? 'THT' : side === 'bottom' ? 'SMD_BOTTOM' : 'SMD'}_${shapeId(shape, w, h, r)}${drill > 0 ? `_D${ipcNum(drill)}` : ''}`;

/** A part's Xform rotation: the board's own on the top; on the bottom, where the reader mirrors after turning, the board's taken the other way. */
export const ipcRotation = (part: Pick<BoardPart, 'rot' | 'side'>): number => (part.side === 'bottom' ? (360 - part.rot) % 360 : part.rot);
const viaStackName = (d: number, drill: number): string => `VIA_${ipcNum(d)}_D${ipcNum(drill)}`;

/** Two footprints are one package only when their pads and body are the same. */
const geometryOf = (fp: FootprintDef): string => JSON.stringify([fp.pads, fp.body, fp.rows || null, fp.mount]);

/** What a BOM line groups by: two parts that differ in part number or manufacturer are not one line. */
const bomKeyOf = (p: BoardPart): string => JSON.stringify([p.type, p.name, p.value, p.fp.id, p.fp.generic, p.partNumber, p.manufacturer]);

/** A part number the Avl can carry: AvlMpn names it, and a name holds at most one colon. */
const avlNumber = (p: BoardPart): string => (p.partNumber && ipcName(p.partNumber, '') === p.partNumber ? p.partNumber : '');

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * The whole board as an IPC-2581 revision C document. The caller decides
 * whether the board may be exported (the checklist gates it like the Gerbers);
 * this only writes what the model holds.
 */
export function ipc2581Of(fab: Fab, meta: Ipc2581Meta): string {
  const { board, routing } = fab;
  if (!DATE_TIME.test(meta.timestamp)) throw new Error(`IPC-2581 needs an ISO 8601 date and time, got "${meta.timestamp}"`);
  const L = IPC2581_LAYERS;
  const copperName = (layer: number): string => copperLayer(layer, board.layers)!.ipc;
  const sheets = stackupOf(board.layers);
  const maskName = (layer: number): string => (layer === layerOfSide('top') ? L.topMask : L.bottomMask);
  const twoSided = board.parts.some((p) => p.side === 'bottom');
  const X = (x: number) => exportX(board, x);
  const Y = (y: number) => exportY(board, y);
  const size = boardSize(board);
  const project = String(meta.name || '').trim() || 'board';
  const revision = String(Number.isFinite(meta.revision) ? meta.revision : 0);

  // ── names ─────────────────────────────────────────────────────────────────
  const refs = uniqueNames(board.parts.map((p, i) => ipcName(p.ref, `PART${i + 1}`)));
  const netNames = uniqueNames(board.nets.map((n, i) => ipcName(n.name, `NET${i + 1}`)));
  const netOf = (i: number): string | undefined => (i >= 0 ? netNames[i] : undefined);

  // Packages: one per distinct footprint geometry, named by the footprint's id.
  const packages: Array<{ name: string; fp: FootprintDef }> = [];
  const packageByGeometry = new Map<string, number>();
  const packageOfPart = board.parts.map((p) => {
    const key = `${p.fp.id}\n${geometryOf(p.fp)}`;
    let at = packageByGeometry.get(key);
    if (at === undefined) { at = packages.length; packageByGeometry.set(key, at); packages.push({ name: '', fp: p.fp }); }
    return at;
  });
  uniqueNames(packages.map((p, i) => ipcName(p.fp.id, `PACKAGE${i + 1}`))).forEach((name, i) => { packages[i].name = name; });

  // BOM items: parts of one type, name, value, package, part number and manufacturer.
  const itemOf = new Map<string, number[]>();
  board.parts.forEach((p, i) => { const k = bomKeyOf(p); if (!itemOf.has(k)) itemOf.set(k, []); itemOf.get(k)!.push(i); });
  const items = [...itemOf.values()].map((parts) => [...parts].sort((a, b) => natural(refs[a], refs[b]))).sort((a, b) => natural(refs[a[0]], refs[b[0]]));
  const itemNames = uniqueNames(items.map((parts) => {
    const p = board.parts[parts[0]];
    return `${p.value || p.name || p.type || 'part'} ${packages[packageOfPart[parts[0]]].name}`.replace(/\s+/g, ' ').trim();
  }));
  const itemOfPart: string[] = [];
  items.forEach((parts, i) => { for (const p of parts) itemOfPart[p] = itemNames[i]; });

  // The approved-vendor list: one entry per BOM item that has a part number,
  // and one Enterprise per manufacturer those items name.
  const makers: string[] = [];
  const avl = items.flatMap((parts, i) => {
    const p = board.parts[parts[0]];
    const number = avlNumber(p);
    if (!number) return [];
    if (p.manufacturer && !makers.includes(p.manufacturer)) makers.push(p.manufacturer);
    return [{ item: itemNames[i], number, vendor: p.manufacturer ? `MANUFACTURER_${makers.indexOf(p.manufacturer) + 1}` : UNKNOWN }];
  });

  // ── dictionary shapes and padstacks, collected as they are used ───────────
  const shapes = new Map<string, { shape: PadShape; w: number; h: number; r: number }>();
  const useShape = (shape: PadShape, w: number, h: number, r = 0): string => {
    const id = shapeId(shape, w, h, r);
    if (!shapes.has(id)) shapes.set(id, { shape, w, h, r });
    return id;
  };
  // A rounded rectangle grown by the expansion is one with that much more radius.
  const maskShape = (shape: PadShape, w: number, h: number, r = 0): string =>
    useShape(shape, w + 2 * MASK_EXPANSION, h + 2 * MASK_EXPANSION, r > 0 ? r + MASK_EXPANSION : 0);
  const stacks = new Map<string, Stack>();
  const padStack = (p: BoardPad): string => {
    const name = padStackName(p.shape, p.w, p.h, p.r || 0, p.drill, p.side);
    if (!stacks.has(name)) stacks.set(name, { name, shape: p.shape, w: p.w, h: p.h, r: p.r || 0, drill: p.drill, via: false, layers: padLayers(p, board.layers) });
    return name;
  };
  const viaStack = (d: number, drill: number): string => {
    const name = viaStackName(d, drill);
    if (!stacks.has(name)) stacks.set(name, { name, shape: 'circle', w: d, h: d, r: 0, drill, via: true, layers: board.layers });
    return name;
  };

  // ── the step (written first: it fills the dictionary) ─────────────────────
  const step = new Xml();
  step.depth = 3;
  const location = (x: number, y: number) => step.leaf('Location', { x: X(x), y: Y(y) });
  const padOf = (p: BoardPad, shape: string) => {
    step.within('Pad', { padstackDefRef: padStack(p) }, () => {
      location(p.x, p.y);
      step.leaf('StandardPrimitiveRef', { id: shape });
      step.leaf('PinRef', { componentRef: refs[p.part], pin: p.num, title: p.pin || undefined });
    });
  };
  // Pads of one net share a Set; the Sets come in the order the nets first appear.
  const padSets = (pads: BoardPad[], attrs: Attrs, shape: (p: BoardPad) => string, withNet: boolean) => {
    const groups = new Map<number, BoardPad[]>();
    for (const p of pads) { const k = withNet ? p.net : -1; if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(p); }
    for (const [net, list] of groups) step.within('Set', { net: withNet ? netOf(net) : undefined, ...attrs }, () => { for (const p of list) padOf(p, shape(p)); });
  };

  const copperFeatures = (layer: number) => {
    const pads = board.pads.filter((p) => padLayers(p, board.layers).includes(layer));
    const tracks = routing.tracks.filter((t) => t.layer === layer);
    const pours = (routing.pours || []).filter((p) => p.layer === layer && p.rects.length);
    if (!pads.length && !tracks.length && !pours.length && !routing.vias.length) return;
    step.within('LayerFeature', { layerRef: copperName(layer) }, () => {
      for (const pour of pours) {
        step.within('Set', { net: netOf(pour.net) }, () => {
          for (const r of pour.rects) {
            step.within('Features', {}, () => step.within('Contour', {}, () => step.within('Polygon', {}, () => {
              step.leaf('PolyBegin', { x: X(r.x0), y: Y(r.y0) });
              for (const [x, y] of [[r.x0, r.y1], [r.x1, r.y1], [r.x1, r.y0], [r.x0, r.y0]]) step.leaf('PolyStepSegment', { x: X(x), y: Y(y) });
              step.leaf('FillDesc', { fillProperty: 'FILL' });
            })));
          }
        });
      }
      for (const t of tracks) {
        if (t.pts.length < 2) continue;
        step.within('Set', { net: netOf(t.net) }, () => step.within('Features', {}, () => step.within('Polyline', {}, () => {
          step.leaf('PolyBegin', { x: X(t.pts[0].x), y: Y(t.pts[0].y) });
          for (const p of t.pts.slice(1)) step.leaf('PolyStepSegment', { x: X(p.x), y: Y(p.y) });
          step.leaf('LineDesc', { lineEnd: 'ROUND', lineWidth: t.width });
        })));
      }
      padSets(pads, { padUsage: 'TERMINATION' }, (p) => useShape(p.shape, p.w, p.h, p.r), true);
      for (const v of routing.vias) {
        step.within('Set', { net: netOf(v.net), padUsage: 'VIA' }, () => step.within('Pad', { padstackDefRef: viaStack(v.d, v.drill) }, () => {
          location(v.x, v.y);
          step.leaf('StandardPrimitiveRef', { id: useShape('circle', v.d, v.d) });
        }));
      }
    });
  };

  const maskLayer = (layer: number) => {
    const pads = board.pads.filter((p) => padLayers(p, board.layers).includes(layer));
    if (!pads.length) return;
    step.within('LayerFeature', { layerRef: maskName(layer) }, () => {
      padSets(pads, { padUsage: 'MASK' }, (p) => maskShape(p.shape, p.w, p.h, p.r), false);
    });
  };

  const silkLayer = (side: Side) => {
    const prints = board.parts.map((part) => (part.side === side ? partSilk(board, part) : null));
    if (!prints.some((s) => s && (s.lines.length || s.dots.length))) return;
    step.within('LayerFeature', { layerRef: side === 'bottom' ? L.bottomSilk : L.topSilk }, () => {
      prints.forEach((silk, i) => {
        if (!silk || (!silk.lines.length && !silk.dots.length)) return;
        step.within('Set', { componentRef: refs[i] }, () => {
          for (const [x1, y1, x2, y2] of silk.lines) {
            step.within('Features', {}, () => step.within('Line', { startX: X(x1), startY: Y(y1), endX: X(x2), endY: Y(y2) }, () => {
              step.leaf('LineDesc', { lineEnd: 'ROUND', lineWidth: silk.width });
            }));
          }
          for (const d of silk.dots) {
            step.within('Features', {}, () => { location(d.x, d.y); step.leaf('StandardPrimitiveRef', { id: useShape('circle', d.d, d.d) }); });
          }
        });
      });
    });
  };

  const drillLayer = () => {
    const tht = board.pads.filter((p) => p.drill > 0);
    if (!tht.length && !routing.vias.length && !board.holes.length) return;
    let n = 0;
    const hole = (x: number, y: number, d: number, platingStatus: string) =>
      step.leaf('Hole', { name: `H${++n}`, diameter: d, platingStatus, plusTol: 0, minusTol: 0, x: X(x), y: Y(y) });
    step.within('LayerFeature', { layerRef: L.drill }, () => {
      for (const p of tht) step.within('Set', { net: netOf(p.net), geometry: padStack(p) }, () => hole(p.x, p.y, p.drill, 'PLATED'));
      for (const v of routing.vias) step.within('Set', { net: netOf(v.net), geometry: viaStack(v.d, v.drill) }, () => hole(v.x, v.y, v.drill, 'VIA'));
      for (const h of board.holes) step.within('Set', {}, () => hole(h.x, h.y, h.d, 'NONPLATED'));
    });
  };

  for (const layer of board.layers) copperFeatures(layer);
  for (const side of ['top', 'bottom'] as Side[]) maskLayer(layerOfSide(side));
  silkLayer('top');
  if (twoSided) silkLayer('bottom');
  drillLayer();
  const features = step.lines.splice(0);

  // Packages in the footprint's own frame, turned to y up.
  for (const { name, fp } of packages) {
    step.within('Package', { name, type: 'OTHER', pinOne: fp.pads[0]?.num, pinOneOrientation: 'OTHER' }, () => {
      step.within('Outline', {}, () => {
        // The body where the footprint has one, otherwise the box round its pads.
        let hw = fp.body.w / 2;
        let hh = fp.body.h / 2;
        const round = fp.body.round && hw > 0;
        if (!(hw > 0 && hh > 0) && !round) {
          hw = Math.max(0, ...fp.pads.map((p) => Math.abs(p.x) + p.w / 2));
          hh = Math.max(0, ...fp.pads.map((p) => Math.abs(p.y) + p.h / 2));
        }
        step.within('Polygon', {}, () => {
          if (round) {
            step.leaf('PolyBegin', { x: -hw, y: 0 });
            step.leaf('PolyStepCurve', { x: hw, y: 0, centerX: 0, centerY: 0, clockwise: false });
            step.leaf('PolyStepCurve', { x: -hw, y: 0, centerX: 0, centerY: 0, clockwise: false });
          } else {
            step.leaf('PolyBegin', { x: -hw, y: -hh });
            for (const [x, y] of [[hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]]) step.leaf('PolyStepSegment', { x, y });
          }
        });
        step.leaf('LineDesc', { lineEnd: 'ROUND', lineWidth: 0 });
      });
      for (const pd of fp.pads) {
        step.within('Pin', { number: ipcName(pd.num, '0'), type: pd.drill > 0 ? 'THRU' : 'SURFACE', electricalType: 'ELECTRICAL' }, () => {
          step.leaf('Location', { x: pd.x, y: -pd.y });
          step.leaf('StandardPrimitiveRef', { id: useShape(pd.shape, pd.w, pd.h, pd.r) });
        });
      }
    });
  }
  board.parts.forEach((p, i) => {
    step.within('Component', { refDes: refs[i], packageRef: packages[packageOfPart[i]].name, part: itemOfPart[i], layerRef: copperName(layerOfSide(p.side)), mountType: p.fp.mount === 'smd' ? 'SMT' : 'THMT' }, () => {
      const rotation = ipcRotation(p);
      if (rotation || p.side === 'bottom') step.leaf('Xform', { rotation: rotation || undefined, mirror: p.side === 'bottom' ? true : undefined });
      location(p.x, p.y);
    });
  });
  board.nets.forEach((net, i) => {
    if (!net.pads.length) return;
    step.within('LogicalNet', { name: netNames[i] }, () => {
      for (const k of net.pads) step.leaf('PinRef', { componentRef: refs[board.pads[k].part], pin: board.pads[k].num, title: board.pads[k].pin || undefined });
    });
  });
  const parts = step.lines.splice(0);

  // Padstacks: what each pad or via is on every layer it touches.
  for (const s of stacks.values()) {
    step.within('PadStackDef', { name: s.name }, () => {
      if (s.drill > 0) step.leaf('PadstackHoleDef', { name: `${s.name}_HOLE`, diameter: s.drill, platingStatus: s.via ? 'VIA' : 'PLATED', plusTol: 0, minusTol: 0, x: 0, y: 0 });
      const land = (layerRef: string, id: string) => step.within('PadstackPadDef', { layerRef, padUse: 'REGULAR' }, () => {
        step.leaf('Location', { x: 0, y: 0 });
        step.leaf('StandardPrimitiveRef', { id });
      });
      const copper = useShape(s.shape, s.w, s.h, s.r);
      for (const layer of s.layers) land(copperName(layer), copper);
      // Vias are covered by soldermask: no opening. A pad is opened on each outer layer it is on.
      if (!s.via) {
        for (const side of ['top', 'bottom'] as Side[]) if (s.layers.includes(layerOfSide(side))) land(maskName(layerOfSide(side)), maskShape(s.shape, s.w, s.h, s.r));
      }
    });
  }
  const padstacks = step.lines.splice(0);

  // ── the document ──────────────────────────────────────────────────────────
  const x = new Xml();
  x.lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  x.open('IPC-2581', { revision: 'C', xmlns: NAMESPACE });

  x.within('Content', { roleRef: ROLE }, () => {
    x.leaf('FunctionMode', { mode: 'ASSEMBLY' });
    x.leaf('StepRef', { name: IPC2581_STEP });
    for (const name of [...sheets.map((sh) => sh.name), L.topMask, L.bottomMask, L.topSilk, ...(twoSided ? [L.bottomSilk] : []), L.drill]) x.leaf('LayerRef', { name });
    if (board.parts.length) x.leaf('BomRef', { name: IPC2581_BOM });
    if (avl.length) x.leaf('AvlRef', { name: IPC2581_AVL });
    x.within('DictionaryStandard', { units: 'MILLIMETER' }, () => {
      for (const [id, s] of shapes) {
        x.within('EntryStandard', { id }, () => {
          const [tag, attrs]: [string, Attrs] = s.shape === 'circle' ? ['Circle', { diameter: s.w }]
            : s.r > 0 ? ['RectRound', { width: s.w, height: s.h, radius: s.r, upperRight: true, upperLeft: true, lowerLeft: true, lowerRight: true }]
            : ['RectCenter', { width: s.w, height: s.h }];
          x.within(tag, attrs, () => {
            x.leaf('FillDesc', { fillProperty: 'FILL' });
          });
        });
      }
    });
  });

  x.within('LogisticHeader', {}, () => {
    x.leaf('Role', { id: ROLE, roleFunction: 'SENDER' });
    x.leaf('Enterprise', { id: UNKNOWN, code: 'NONE' });
    makers.forEach((name, i) => x.leaf('Enterprise', { id: `MANUFACTURER_${i + 1}`, name, code: 'NONE' }));
    x.leaf('Person', { name: UNKNOWN, enterpriseRef: UNKNOWN, roleRef: ROLE });
  });

  x.within('HistoryRecord', { number: '1', origination: meta.timestamp, software: IPC2581_SOFTWARE.name, lastChange: meta.timestamp }, () => {
    x.within('FileRevision', { fileRevisionId: revision, comment: `${project}, project revision ${revision}` }, () => {
      x.within('SoftwarePackage', { ...IPC2581_SOFTWARE }, () => x.leaf('Certification', { certificationStatus: 'SELFTEST' }));
    });
  });

  if (board.parts.length) {
    x.within('Bom', { name: IPC2581_BOM }, () => {
      x.within('BomHeader', { assembly: project, revision }, () => x.leaf('StepRef', { name: IPC2581_STEP }));
      items.forEach((list, i) => {
        const p = board.parts[list[0]];
        x.within('BomItem', { OEMDesignNumberRef: itemNames[i], quantity: String(list.length), pinCount: p.pads.length, category: 'ELECTRICAL', description: p.name || undefined }, () => {
          for (const k of list) x.leaf('RefDes', { name: refs[k], packageRef: packages[packageOfPart[k]].name, populate: true, layerRef: copperName(layerOfSide(board.parts[k].side)) });
          x.within('Characteristics', { category: 'ELECTRICAL' }, () => {
            const textual = (name: string, value: string) => x.leaf('Textual', { definitionSource: IPC2581_SOFTWARE.name, textualCharacteristicName: name, textualCharacteristicValue: value });
            if (p.value) textual('Value', p.value);
            textual('Package', packages[packageOfPart[list[0]]].name);
            if (p.fp.generic) textual('Note', 'generic pin header');
            // What the Avl cannot carry stays readable here: a part number that is not a name, a manufacturer with no part number.
            if (!avlNumber(p)) {
              if (p.partNumber) textual('Part number', p.partNumber);
              if (p.manufacturer) textual('Manufacturer', p.manufacturer);
            }
          });
        });
      });
    });
  }

  x.within('Ecad', { name: ipcName(project, 'board') }, () => {
    x.leaf('CadHeader', { units: 'MILLIMETER' });
    x.within('CadData', {}, () => {
      for (const sh of sheets) {
        x.leaf('Layer', sh.layer !== undefined
          ? { name: sh.name, layerFunction: 'CONDUCTOR', side: copperLayer(sh.layer, board.layers)!.ipcSide, polarity: 'POSITIVE' }
          : { name: sh.name, layerFunction: sh.kind === 'prepreg' ? 'DIELPREG' : 'DIELCORE', side: 'INTERNAL', polarity: 'POSITIVE' });
      }
      x.leaf('Layer', { name: L.topMask, layerFunction: 'SOLDERMASK', side: 'TOP', polarity: 'POSITIVE' });
      x.leaf('Layer', { name: L.bottomMask, layerFunction: 'SOLDERMASK', side: 'BOTTOM', polarity: 'POSITIVE' });
      x.leaf('Layer', { name: L.topSilk, layerFunction: 'SILKSCREEN', side: 'TOP', polarity: 'POSITIVE' });
      if (twoSided) x.leaf('Layer', { name: L.bottomSilk, layerFunction: 'SILKSCREEN', side: 'BOTTOM', polarity: 'POSITIVE' });
      x.within('Layer', { name: L.drill, layerFunction: 'DRILL', side: 'ALL', polarity: 'POSITIVE' }, () => x.leaf('Span', { fromLayer: L.topCopper, toLayer: L.bottomCopper }));
      x.within('Stackup', { name: IPC2581_STACKUP, overallThickness: board.thickness, tolPlus: 0, tolMinus: 0, whereMeasured: 'OTHER', stackupStatus: 'PROPOSED' }, () => {
        x.within('StackupGroup', { name: `${IPC2581_STACKUP}_group`, thickness: board.thickness, tolPlus: 0, tolMinus: 0 }, () => {
          sheets.forEach((sh, i) => x.leaf('StackupLayer', { layerOrGroupRef: sh.name, thickness: sh.thickness, tolPlus: 0, tolMinus: 0, sequence: i + 1 }));
        });
      });
      x.within('Step', { name: IPC2581_STEP, type: 'BOARD', stackupRef: IPC2581_STACKUP }, () => {
        x.lines.push(...padstacks);
        x.leaf('Datum', { x: 0, y: 0 });
        x.within('Profile', {}, () => x.within('Polygon', {}, () => {
          if (board.shape.plain) {
            x.leaf('PolyBegin', { x: 0, y: 0 });
            for (const [px, py] of [[size.w, 0], [size.w, size.h], [0, size.h], [0, 0]]) x.leaf('PolyStepSegment', { x: px, y: py });
            return;
          }
          // The true edge, counter-clockwise like the rectangle: a straight
          // edge is a segment, an arc the standard's curve with its centre.
          const loop = reversed(board.shape.edges);
          x.leaf('PolyBegin', { x: X(loop[0].x0), y: Y(loop[0].y0) });
          for (const e of loop) {
            if (e.t === 'line') x.leaf('PolyStepSegment', { x: X(e.x1), y: Y(e.y1) });
            else x.leaf('PolyStepCurve', { x: X(e.x1), y: Y(e.y1), centerX: X(e.cx), centerY: Y(e.cy), clockwise: e.cw });
          }
        }));
        x.lines.push(...parts, ...features);
      });
    });
  });

  if (avl.length) {
    x.within('Avl', { name: IPC2581_AVL }, () => {
      x.leaf('AvlHeader', { title: project, source: IPC2581_SOFTWARE.name, author: UNKNOWN, datetime: meta.timestamp, version: String(Math.max(1, Math.floor(Number(revision)))) });
      for (const entry of avl) {
        x.within('AvlItem', { OEMDesignNumber: entry.item }, () => x.within('AvlVmpn', {}, () => {
          x.leaf('AvlMpn', { name: entry.number });
          x.leaf('AvlVendor', { enterpriseRef: entry.vendor });
        }));
      }
    });
  }

  x.close('IPC-2581');
  return `${x.lines.join('\n')}\n`;
}
