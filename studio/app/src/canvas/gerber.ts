// Gerber and drill files (P18): the board model and its routed copper as the
// files a fabricator reads. Pure text builders; nothing here decides anything
// about the board.
//
// Gerber: RS-274X with X2 file attributes, millimetres, absolute coordinates,
// format 4.6 (six decimals written as integers). Pads are flashed with circle
// and rectangle apertures (a rounded rectangle with two of one and four of the
// other); tracks, silkscreen and the outline are drawn with
// round pens. A copper pour is drawn as regions (G36/G37), one closed
// rectangle each, carrying the X2 attributes that say what they are
// (.AperFunction Conductor) and whose (.N, the net). Only standard apertures
// and one polarity are used, and every move is linear but for the outline
// of a board with a round edge or rounded corners, which is drawn with true
// arcs (G02/G03, G75). The outline's origin is the lower-left corner of the
// box round it.
// Drills: Excellon, millimetres with explicit decimal points, one file for
// plated holes (through-hole pads and vias) and one for the non-plated
// mounting holes.
//
// One frame for every file: origin at the outline's lower-left corner seen
// from the top, x right, y up. The bottom layers are NOT mirrored: they are
// drawn as seen through the board from the top, which is the convention. So
// the lettering in the bottom silkscreen file is mirrored in the file, and
// reads the right way round on the board once it is turned over.
//
// A board with every part on the top has no bottom silkscreen file: there is
// nothing to print there. A four-layer board has a copper file for each inner
// layer between the top's and the bottom's; a layer's file name and its X2
// file function (L1 is the top, the highest number the bottom) come from
// copperLayer() in pcb.ts. Vias and through-hole pads are on every layer.

import type { Board, Side } from './pcb.ts';
import { BOTTOM_LAYER, boardSize, copperLayer, exportX, exportY, FOUR_LAYER_BUILD, FOUR_LAYER_CORE_PUBLISHED, layerName, padLayers, specText, stackupOf, TOP_LAYER } from './pcb.ts';
import { groundNetOf, notMade } from './pcbpour.ts';
import type { Routing } from './pcbroute.ts';
import type { CheckReport } from './pcbcheck.ts';
import { silkOf } from './silk.ts';
import type { Edge } from './outline.ts';

export interface FabFile { name: string; text: string }

export const MASK_EXPANSION = 0.05;   // soldermask opening beyond the pad, each side
export const OUTLINE_PEN = 0.1;
const SOFTWARE = '%TF.GenerationSoftware,ZapLabs,Studio,P18*%';

const coord = (v: number): string => String(Math.round(v * 1e6));
const dim = (v: number): string => v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');

class Plot {
  apertures = new Map<string, number>();
  body: string[] = [];
  current = 0;
  board: Board;
  constructor(board: Board) { this.board = board; }

  select(def: string) {
    let code = this.apertures.get(def);
    if (!code) { code = 10 + this.apertures.size; this.apertures.set(def, code); }
    if (code !== this.current) { this.body.push(`D${code}*`); this.current = code; }
  }
  at(x: number, y: number): string { return `X${coord(exportX(this.board, x))}Y${coord(exportY(this.board, y))}`; }
  circle(x: number, y: number, d: number) { this.select(`C,${dim(d)}`); this.body.push(`${this.at(x, y)}D03*`); }
  rect(x: number, y: number, w: number, h: number) { this.select(`R,${dim(w)}X${dim(h)}`); this.body.push(`${this.at(x, y)}D03*`); }
  /**
   * A pad, grown by `grow` on every side. A rectangle with rounded corners is
   * flashed as the two rectangles and the four circles that together are
   * exactly that shape, so the file still holds standard apertures only.
   */
  pad(p: { x: number; y: number; w: number; h: number; shape: string; r?: number }, grow = 0) {
    const w = p.w + 2 * grow;
    const h = p.h + 2 * grow;
    if (p.shape === 'circle') { this.circle(p.x, p.y, w); return; }
    if (!(p.r && p.r > 0)) { this.rect(p.x, p.y, w, h); return; }
    const r = p.r + grow;
    this.rect(p.x, p.y, w - 2 * r, h);
    this.rect(p.x, p.y, w, h - 2 * r);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) this.circle(p.x + sx * (w / 2 - r), p.y + sy * (h / 2 - r), 2 * r);
  }
  line(width: number, pts: Array<{ x: number; y: number }>) {
    if (pts.length < 2) return;
    this.select(`C,${dim(width)}`);
    this.body.push(`${this.at(pts[0].x, pts[0].y)}D02*`);
    for (let i = 1; i < pts.length; i++) this.body.push(`${this.at(pts[i].x, pts[i].y)}D01*`);
  }
  /**
   * A closed loop of straight edges and arcs, drawn with a round pen. An arc
   * is a true arc: G02 is clockwise and G03 counter-clockwise as the file is
   * drawn (which is as the board is seen from above), with the centre given
   * from the arc's start (I, J) and G75 saying an arc may span quadrants.
   */
  loop(width: number, edges: Edge[]) {
    if (!edges.length) return;
    this.select(`C,${dim(width)}`);
    if (edges.some((e) => e.t === 'arc')) this.body.push('G75*');
    this.body.push(`${this.at(edges[0].x0, edges[0].y0)}D02*`);
    let mode = 'G01';
    for (const e of edges) {
      const code = e.t === 'line' ? 'G01' : e.cw ? 'G02' : 'G03';
      if (code !== mode) { this.body.push(`${code}*`); mode = code; }
      // The file's y runs up where the board's runs down: an offset in y changes sign.
      this.body.push(e.t === 'line' ? `${this.at(e.x1, e.y1)}D01*` : `${this.at(e.x1, e.y1)}I${coord(e.cx - e.x0)}J${coord(e.y0 - e.cy)}D01*`);
    }
    if (mode !== 'G01') this.body.push('G01*');
  }
  /** Filled rectangles of one net: each its own region, so no contour touches or crosses another. */
  regions(net: string, rects: Array<{ x0: number; y0: number; x1: number; y1: number }>) {
    if (!rects.length) return;
    this.body.push('%TA.AperFunction,Conductor*%', `%TO.N,${net.replace(/[*%,\\\s]/g, '_')}*%`);
    for (const r of rects) {
      this.body.push('G36*', `${this.at(r.x0, r.y0)}D02*`, `${this.at(r.x1, r.y0)}D01*`, `${this.at(r.x1, r.y1)}D01*`, `${this.at(r.x0, r.y1)}D01*`, `${this.at(r.x0, r.y0)}D01*`, 'G37*');
    }
    this.body.push('%TD*%');
  }
  text(title: string, attributes: string[]): string {
    return [
      `G04 ${title}*`,
      SOFTWARE,
      '%TF.SameCoordinates,Original*%',
      ...attributes,
      '%FSLAX46Y46*%',
      '%MOMM*%',
      '%LPD*%',
      'G01*',
      ...[...this.apertures].map(([def, code]) => `%ADD${code}${def}*%`),
      ...this.body,
      'M02*',
      '',
    ].join('\n');
  }
}

/** Copper for one layer of the board, by its number (pcb.ts): 0 = top, 1 = bottom, 2 and 3 the inner ones. */
export function copperGerber(board: Board, routing: Routing, layer: number): string {
  const info = copperLayer(layer, board.layers);
  if (!info) throw new Error(`the board has no copper layer ${layer}`);
  const g = new Plot(board);
  for (const pour of routing.pours || []) if (pour.layer === layer) g.regions(board.nets[pour.net].name, pour.rects);
  for (const t of routing.tracks) if (t.layer === layer) g.line(t.width, t.pts);
  for (const p of board.pads) {
    if (!padLayers(p, board.layers).includes(layer)) continue;
    g.pad(p);
  }
  for (const v of routing.vias) g.circle(v.x, v.y, v.d);
  return g.text(info.inner ? `${info.title} copper, layer ${info.position} of ${info.count} from the top, seen from the top` : `${info.title} copper`, [
    `%TF.FileFunction,${info.gerberFunction}*%`,
    '%TF.FilePolarity,Positive*%',
  ]);
}

/** Soldermask openings: every pad on the layer, grown by the expansion. Vias stay covered. */
export function maskGerber(board: Board, layer: number): string {
  const g = new Plot(board);
  for (const p of board.pads) {
    if (!padLayers(p, board.layers).includes(layer)) continue;
    g.pad(p, MASK_EXPANSION);
  }
  return g.text(layer === TOP_LAYER ? 'Top soldermask openings' : 'Bottom soldermask openings', [
    `%TF.FileFunction,Soldermask,${layer === TOP_LAYER ? 'Top' : 'Bot'}*%`,
    '%TF.FilePolarity,Negative*%',
  ]);
}

/** The print of one side. The bottom is drawn as seen from the top, like every bottom layer, so its lettering is mirrored. */
export function silkGerber(board: Board, side: Side = 'top'): string {
  const g = new Plot(board);
  const silk = silkOf(board, side);
  for (const [x1, y1, x2, y2] of silk.lines) g.line(silk.width, [{ x: x1, y: y1 }, { x: x2, y: y2 }]);
  for (const d of silk.dots) g.circle(d.x, d.y, d.d);
  return side === 'bottom'
    ? g.text('Bottom silkscreen, seen from the top', ['%TF.FileFunction,Legend,Bot*%', '%TF.FilePolarity,Positive*%'])
    : g.text('Top silkscreen', ['%TF.FileFunction,Legend,Top*%', '%TF.FilePolarity,Positive*%']);
}

/** The parts mounted on the bottom of the board. */
export const bottomParts = (board: Board) => board.parts.filter((p) => p.side === 'bottom');

export function outlineGerber(board: Board): string {
  const g = new Plot(board);
  const o = board.outline;
  if (board.shape.plain) {
    g.line(OUTLINE_PEN, [
      { x: o.minX, y: o.minY }, { x: o.maxX, y: o.minY }, { x: o.maxX, y: o.maxY }, { x: o.minX, y: o.maxY }, { x: o.minX, y: o.minY },
    ]);
  } else g.loop(OUTLINE_PEN, board.shape.edges);
  return g.text('Board outline, centred on the board edge', ['%TF.FileFunction,Profile,NP*%', '%TF.FilePolarity,Positive*%']);
}

export interface Hole { x: number; y: number; d: number; use: 'ViaDrill' | 'ComponentDrill' | 'MechanicalDrill' }

/** The holes of one kind, in board coordinates. */
export function holesOf(board: Board, routing: Routing, plated: boolean): Hole[] {
  if (!plated) return board.holes.map((h) => ({ x: h.x, y: h.y, d: h.d, use: 'MechanicalDrill' as const }));
  return [
    ...board.pads.filter((p) => p.drill > 0).map((p) => ({ x: p.x, y: p.y, d: p.drill, use: 'ComponentDrill' as const })),
    ...routing.vias.map((v) => ({ x: v.x, y: v.y, d: v.drill, use: 'ViaDrill' as const })),
  ];
}

// Plating is stated three ways because readers differ in which they honour:
// the X2 file function, the X2 function of each tool, and the ;TYPE= comment.
export function drillFile(board: Board, routing: Routing, plated: boolean): string {
  const holes = holesOf(board, routing, plated);
  const toolOf = (h: Hole) => `${h.d.toFixed(3)} ${h.use}`;
  const tools = [...new Set(holes.map(toolOf))].sort((a, b) => parseFloat(a) - parseFloat(b) || a.localeCompare(b));
  const out = [
    'M48',
    `; ${plated ? 'Plated holes: through-hole pads and vias' : 'Non-plated holes: mounting holes'}`,
    '; FORMAT={-:-/ absolute / metric / decimal}',
    '; #@! TF.GenerationSoftware,ZapLabs,Studio,P18',
    '; #@! TF.SameCoordinates,Original',
    `; #@! TF.FileFunction,${plated ? 'Plated' : 'NonPlated'},1,${board.layers.length},${plated ? 'PTH' : 'NPTH'}`,
    `;TYPE=${plated ? 'PLATED' : 'NON_PLATED'}`,
    'FMAT,2',
    'METRIC',
  ];
  tools.forEach((t, i) => {
    const [size, use] = t.split(' ');
    out.push(`; #@! TA.AperFunction,${plated ? 'Plated,PTH' : 'NonPlated,NPTH'},${use}`, `T${i + 1}C${size}`);
  });
  out.push('%', 'G90', 'G05');
  tools.forEach((t, i) => {
    out.push(`T${i + 1}`);
    for (const h of holes) if (toolOf(h) === t) out.push(`X${exportX(board, h.x).toFixed(4)}Y${exportY(board, h.y).toFixed(4)}`);
  });
  out.push('M30', '');
  return out.join('\n');
}

export const GERBER_NAMES = {
  topCopper: 'F_Cu.gtl',
  bottomCopper: 'B_Cu.gbl',
  topMask: 'F_Mask.gts',
  bottomMask: 'B_Mask.gbs',
  topSilk: 'F_Silkscreen.gto',
  bottomSilk: 'B_Silkscreen.gbo',
  outline: 'Edge_Cuts.gm1',
  plated: 'PTH.drl',
  nonPlated: 'NPTH.drl',
} as const;

const mm = (v: number): string => String(Math.round(v * 1000) / 1000);
const mm4 = (v: number): string => String(Math.round(v * 10000) / 10000);

function pourLines(board: Board, routing: Routing): string[] {
  if (!routing.pours) return [];
  if (!routing.pours.length) return [`  ${notMade(routing.pourNote)}: asked for, not made: ${routing.pourNote || 'no reason given'}.`];
  const ground = groundNetOf(board);
  return [...routing.pours.map((p) => `  ${p.net === ground ? 'Ground pour' : `${board.nets[p.net].name} plane`}: ${layerName(p.layer, board.layers)} layer, joined to ${board.nets[p.net].name}, ${mm(p.area)} mm2 in ${p.rects.length} rectangles, no strip under ${mm(p.minWidth)} mm. `
    + `${p.relievedSmd ? `${p.relieved} pad${p.relieved === 1 ? '' : 's'} (${p.relievedSmd} of them surface-mount)` : `${p.relieved} through-hole pad${p.relieved === 1 ? '' : 's'}`} on thermal spokes (${mm(p.thermalGap)} mm gap, ${mm(p.spoke)} mm spokes); vias and tracks joined solid.`
    + `${p.islands ? ` ${p.islands} area${p.islands === 1 ? '' : 's'} that reached no ${board.nets[p.net].name} copper ${p.islands === 1 ? 'was' : 'were'} left out.` : ''}`),
  ...(routing.pourNote ? [`  Also asked for, not made: ${routing.pourNote}.`] : [])];
}

/** The inner copper layers of the board, from the top down. */
export const innerLayers = (board: Board): number[] => board.layers.filter((l) => copperLayer(l, board.layers)!.inner);

/** What a four-layer board is, layer by layer, for whoever orders it. Nothing for a two-layer one. */
function stackLines(board: Board): string[] {
  if (board.layers.length !== 4) return [];
  const sheets = stackupOf(board.layers);
  return [
    'Layers and stack-up, from the top down',
    ...sheets.map((sh) => {
      const c = sh.layer !== undefined ? copperLayer(sh.layer, board.layers)! : null;
      return c
        ? `  L${c.position} ${c.name} copper  ${c.gerber}  ${mm4(sh.thickness)} mm (${c.weightOz} oz)`
        : `     ${sh.note}  ${mm4(sh.thickness)} mm`;
    }),
    `  Together ${mm(board.thickness)} mm. These are the nominal figures of one fabricator's standard build (JLCPCB ${FOUR_LAYER_BUILD},`,
    `  as published), except the core: it is published as ${FOUR_LAYER_CORE_PUBLISHED} mm, which adds up to ${mm4(sheets.reduce((n, sh) => n + sh.thickness, 0) - sheets.find((sh) => sh.kind === 'core')!.thickness + FOUR_LAYER_CORE_PUBLISHED)} mm, and is written here`,
    `  as what brings the total to ${mm(board.thickness)} mm. A stack-up is the fabricator's to confirm: ask for theirs.`,
    '  Vias and through-hole pads go through all four layers. There are no blind or buried vias.',
    '',
  ];
}

/** What the README says of the board's shape beside its size: nothing for the automatic rectangle, whose size is the whole of it. */
export function shapeNote(board: Board): string {
  const s = board.shape;
  if (s.kind === 'auto') return '';
  if (s.plain) return ' (a rectangle of a set size)';
  const corners = s.text.match(/ with .* corners$/);
  if (s.kind === 'rect') return ` (a rectangle${corners ? corners[0] : ''})`;
  return ` (the box round ${s.text})`;
}

/** The mounting holes in words: how many, and of what sizes. */
export function holesNote(board: Board): string {
  const n = board.holes.length;
  if (!n) return 'none: the board has no mounting hole';
  const sizes = [...new Set(board.holes.map((h) => mm(h.d)))].sort((a, b) => Number(a) - Number(b));
  return `${n} mounting hole${n === 1 ? '' : 's'} of ${sizes.length > 1 ? `${sizes.slice(0, -1).join(', ')} and ${sizes[sizes.length - 1]}` : sizes[0]} mm`;
}

/** What the package is, for whoever opens the zip. Every number comes from the board. */
export function fabReadme(board: Board, routing: Routing, check: CheckReport, projectName: string): string {
  const size = boardSize(board);
  const widths = [...new Set(routing.tracks.map((t) => mm(t.width)))].sort((a, b) => Number(a) - Number(b));
  const generic = board.parts.filter((p) => p.fp.generic);
  const byHand = routing.tracks.filter((t) => t.manual).length;
  const below = bottomParts(board);
  const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const lines = [
    `${projectName || 'Board'}: fabrication files from ZapLabs Studio`,
    '',
    `Board: ${mm(size.w)} x ${mm(size.h)} mm${shapeNote(board)}, ${board.layers.length} copper layers, ${board.parts.length} parts, ${board.pads.length} pads.`,
    ...(below.length ? [`${below.length} of the parts ${below.length === 1 ? 'is' : 'are'} on the bottom side: ${below.map((p) => p.ref).sort(natural).join(', ')}.`] : []),
    'Units: millimetres. Origin: the lower-left corner of the outline seen from the top; x right, y up.',
    'Bottom-side files are drawn as seen from the top (not mirrored).',
    ...(below.length ? ['The lettering of the bottom silkscreen is therefore mirrored in its file; it reads the right way round on the board turned over.'] : []),
    '',
    'Files',
    `  ${GERBER_NAMES.topCopper}         top copper`,
    ...innerLayers(board).map((l) => { const c = copperLayer(l, board.layers)!; return `  ${c.gerber}        ${c.name} copper (layer ${c.position} from the top), seen from the top`; }),
    `  ${GERBER_NAMES.bottomCopper}         bottom copper`,
    `  ${GERBER_NAMES.topMask}       top soldermask openings (pads + ${mm(MASK_EXPANSION)} mm each side; vias are covered)`,
    `  ${GERBER_NAMES.bottomMask}       bottom soldermask openings`,
    `  ${GERBER_NAMES.topSilk} top silkscreen: part outlines, pin-1 dots, designators`,
    ...(below.length ? [`  ${GERBER_NAMES.bottomSilk} bottom silkscreen: the same for the parts on the bottom`] : []),
    `  ${GERBER_NAMES.outline}    board outline, a ${mm(OUTLINE_PEN)} mm line centred on the edge${board.shape.edges.some((e) => e.t === 'arc') ? '; its curves are true arcs (G02/G03)' : ''}`,
    `  ${GERBER_NAMES.plated}          plated holes (Excellon): ${holesOf(board, routing, true).length}`,
    `  ${GERBER_NAMES.nonPlated}         non-plated holes (Excellon): ${holesNote(board)}`,
    '',
    ...stackLines(board),
    'Copper',
    `  ${routing.routed} of ${routing.connections} connections routed, ${routing.tracks.length} tracks${byHand ? ` (${byHand} drawn by hand or locked)` : ''}, ${routing.vias.length} vias.`,
    `  Track widths: ${widths.length ? widths.join(', ') : 'none'} mm. Via: ${mm(routing.rules.viaDia)} mm pad, ${mm(routing.rules.viaDrill)} mm hole.`,
    `  Copper keeps ${mm(routing.rules.edge)} mm from the board edge and ${mm(routing.rules.hole)} mm from the mounting holes.`,
    ...pourLines(board, routing),
    ...(routing.byPlane ? [`  ${routing.byPlane} of the connections ${routing.byPlane === 1 ? 'is' : 'are'} made by a plane alone: the pad's own plated hole, or a via, stands in the plane, and no track is drawn for it.`] : []),
    check.ok
      ? `  Clearance check passed: ${check.features} copper shapes; smallest gap between nets ${check.minGap === null ? `over ${mm(check.window)}` : mm(check.minGap)} mm (rule ${mm(check.minGapRule)} mm).`
      : `  Clearance check FAILED: ${check.count} problem${check.count === 1 ? '' : 's'}.`,
    '',
  ];
  if (generic.length) {
    lines.push(
      'Generic footprints',
      '  These parts have a plain single-row pin header instead of their real footprint.',
      '  The part itself will not fit these holes; wire it to the header or fit a socket.',
      ...generic.flatMap((p) => [
        `  ${p.ref} ${p.name ? `(${p.name}) ` : ''}${p.fp.label}: pins ${p.pads.map((i) => `${board.pads[i].num}=${board.pads[i].pin || 'unused'}`).join(', ')}`,
        ...(p.reason ? [`    why: ${p.reason}`] : []),
      ]),
      '',
    );
  }
  if (board.labels.length) {
    lines.push(`Not on the board: ${board.labels.map((l) => l.name || l.ref).join(', ')} (net label${board.labels.length === 1 ? '' : 's'}, no footprint).`, '');
  }
  lines.push(
    below.length ? 'Not in this package: solder paste for either side, a fabrication drawing.' : 'Not in this package: solder paste, bottom silkscreen, a fabrication drawing.',
    `The board is specified as ${specText(board.layers)}; choose the same when ordering.`,
    'Material, finish and colours are chosen when ordering.',
    `The copper was placed by an autorouter${byHand ? ', apart from the tracks drawn by hand or locked' : ''}. Look at it in a Gerber viewer before ordering.`,
    '',
  );
  return lines.join('\n');
}

/** The whole package, in a fixed order. */
export function gerberFiles(board: Board, routing: Routing, check: CheckReport, projectName: string, slug: string): FabFile[] {
  const n = (suffix: string) => `${slug}-${suffix}`;
  return [
    { name: n(GERBER_NAMES.topCopper), text: copperGerber(board, routing, TOP_LAYER) },
    ...innerLayers(board).map((l) => ({ name: n(copperLayer(l, board.layers)!.gerber), text: copperGerber(board, routing, l) })),
    { name: n(GERBER_NAMES.bottomCopper), text: copperGerber(board, routing, BOTTOM_LAYER) },
    { name: n(GERBER_NAMES.topMask), text: maskGerber(board, TOP_LAYER) },
    { name: n(GERBER_NAMES.bottomMask), text: maskGerber(board, BOTTOM_LAYER) },
    { name: n(GERBER_NAMES.topSilk), text: silkGerber(board) },
    ...(bottomParts(board).length ? [{ name: n(GERBER_NAMES.bottomSilk), text: silkGerber(board, 'bottom') }] : []),
    { name: n(GERBER_NAMES.outline), text: outlineGerber(board) },
    { name: n(GERBER_NAMES.plated), text: drillFile(board, routing, true) },
    { name: n(GERBER_NAMES.nonPlated), text: drillFile(board, routing, false) },
    { name: 'README.txt', text: fabReadme(board, routing, check, projectName) },
  ];
}
