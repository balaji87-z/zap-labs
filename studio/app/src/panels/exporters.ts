// Export builders (P9a, spec §9.6; fabrication P18): pure helpers the Export
// dialog assembles downloads from, kept unit-testable. Native formats: the
// design JSON, the connectivity netlist (reuses canvas/sim netlistOf) and the
// BOM CSV (reuses canvas/bom csvOf). Fabrication formats: the Gerber and
// drill package, pick and place, STL, STEP and IPC-2581, all built from the
// one board model (canvas/pcb.ts); a format that no independent reader has
// checked stays listed and disabled with the reason. The pre-export checklist is
// DERIVED from the design only — it never invents a result.
import type { Design } from '../canvas/model.ts';
import { bomGroups, missingGroups } from '../canvas/bom.ts';
import type { Fab } from '../canvas/fab.ts';
import type { Board, BoardPart } from '../canvas/pcb.ts';
import { BOARD_THICKNESS, copperLayer, COPPER_WEIGHT_OZ, exportX, exportY, FOUR_LAYER_BUILD, INNER_COPPER_WEIGHT_OZ, layerName } from '../canvas/pcb.ts';
import { groundNetOf, notMade } from '../canvas/pcbpour.ts';
import { bottomParts, gerberFiles, holesNote } from '../canvas/gerber.ts';
import { zipText } from '../canvas/zip.ts';
import { holesAdrift, solidsOf, stlOf } from '../canvas/solid.ts';
import { stepOf } from '../canvas/step.ts';
import { ipc2581Of } from '../canvas/ipc2581.ts';

// Same slug shape as sim.ts / bom.ts filenames (kept tiny + local on purpose).
const slug = (s: string): string =>
  String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ── Native design JSON ──────────────────────────────────────────────────────

export interface DesignExport {
  format: 'zaplabs-design';
  version: 1;
  name: string;
  revision: number;
  exportedAt: string;
  design: Design;
}

export function designExport(
  name: string,
  revision: number,
  design: Design,
  exportedAt = new Date().toISOString(),
): DesignExport {
  return { format: 'zaplabs-design', version: 1, name, revision, exportedAt, design };
}

export const designFilename = (projectName: string): string =>
  `${slug(projectName) || 'board'}.zaplabs.json`;

// ── Pre-export checklist (derived only) ─────────────────────────────────────

export type CheckLevel = 'ok' | 'warn' | 'fail';
export type FabKey = 'gerber' | 'pnp' | 'stl' | 'step' | 'ipc2581';
export interface ExportCheck {
  key: string;
  level: CheckLevel;
  text: string;
  /** A failed check that only stops these fabrication downloads, not the native ones. */
  blocks?: FabKey[];
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const mm = (v: number): string => String(Math.round(v * 1000) / 1000);
const listed = (items: string[], max = 4): string =>
  items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`;
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const EVERY_FAB: FabKey[] = ['gerber', 'pnp', 'stl', 'step', 'ipc2581'];
// The files that carry copper: a fault in the copper stops these and nothing else.
const COPPER_FAB: FabKey[] = ['gerber', 'ipc2581'];

/**
 * A fine-pitch pad its net's track is too wide to leave: the pads beside it on
 * the same part are nearer its middle than half the track plus the clearance.
 * `max` is a track width that does fit, to a hundredth of a millimetre.
 */
export function tightPad(fab: Fab, index: number): { gap: number; width: number; clearance: number; max: number } | null {
  const { board, routing } = fab;
  const p = board.pads[index];
  if (p.drill > 0 || p.shape !== 'rect' || p.w === p.h || p.net < 0) return null;
  const along = p.w > p.h;
  let gap = Infinity;
  let clearance = routing.rules.nets[p.net].clearance;
  for (const i of board.parts[p.part].pads) {
    const o = board.pads[i];
    if (i === index || o.net === p.net) continue;
    const beside = along ? Math.abs(o.x - p.x) < (o.w + p.w) / 2 : Math.abs(o.y - p.y) < (o.h + p.h) / 2;
    const d = along ? Math.abs(o.y - p.y) - (o.h + p.h) / 2 : Math.abs(o.x - p.x) - (o.w + p.w) / 2;
    if (!beside || d >= gap) continue;
    gap = d;
    clearance = Math.max(routing.rules.nets[p.net].clearance, o.net >= 0 ? routing.rules.nets[o.net].clearance : routing.rules.clearance);
  }
  const width = routing.rules.nets[p.net].width;
  // The router keeps 0.005 mm beyond the clearance; the width suggested leaves twice that.
  const room = gap + Math.min(p.w, p.h) / 2 - clearance - 0.005;
  return width / 2 < room - 1e-9 ? null : { gap, width, clearance, max: Math.max(0, Math.floor(2 * (room - 0.005) * 100 + 1e-6) / 100) };
}

/** The fabrication rows: footprints, routing and the copper check, straight from the board. */
export function fabChecklist(fab: Fab): ExportCheck[] {
  const { board, routing, check } = fab;
  const out: ExportCheck[] = [];
  const padName = (i: number) => `${board.parts[board.pads[i].part].ref} pad ${board.pads[i].num}`;

  if (!board.parts.length) {
    out.push({ key: 'footprints', level: 'fail', blocks: EVERY_FAB, text: 'No part on this board has a footprint, so there is nothing to fabricate' });
  } else {
    const generic = board.parts.filter((p) => p.fp.generic);
    out.push(generic.length
      ? { key: 'footprints', level: 'warn', text: `${plural(generic.length, 'part')} ${generic.length === 1 ? 'has' : 'have'} a generic pin header instead of a real footprint: ${listed(generic.map((p) => `${p.ref}${p.name ? ` (${p.name})` : ''} 1×${p.pads.length}`))}. The part will not drop into those holes` }
      : { key: 'footprints', level: 'ok', text: `${board.parts.length === 1 ? 'The part has' : `All ${board.parts.length} parts have`} a real land pattern` });
  }
  if (board.labels.length) {
    out.push({ key: 'labels', level: 'ok', text: `${listed(board.labels.map((l) => l.name || l.ref))} ${board.labels.length === 1 ? 'is a net label' : 'are net labels'}: no footprint, the nets are still routed` });
  }
  if (board.noFootprint.length) {
    out.push({ key: 'nofootprint', level: 'warn', text: `${listed(board.noFootprint.map((p) => `${p.ref}${p.name ? ` (${p.name})` : ''}`))} ${board.noFootprint.length === 1 ? 'is' : 'are'} left off the board: none of ${board.noFootprint.length === 1 ? 'its' : 'their'} pins is on a net, so the pins are unknown` });
  }
  board.notes.forEach((text, i) => out.push({ key: `power-${i}`, level: /not connected/.test(text) ? 'warn' : 'ok', text }));
  if (board.conflicts.length) {
    out.push({ key: 'conflicts', level: 'fail', blocks: COPPER_FAB, text: `${listed(board.conflicts, 2)}. A pad can only be on one net: fix the schematic` });
  }
  const below = bottomParts(board);
  if (below.length) {
    const tht = below.filter((p) => p.fp.mount !== 'smd').length;
    out.push({
      key: 'sides', level: 'ok',
      text: `${plural(below.length, 'part')} ${below.length === 1 ? 'is' : 'are'} on the bottom side: ${listed(below.map((p) => p.ref).sort(natural))}. `
        + `${below.length === 1 ? 'It is' : 'They are'} mirrored in every file, printed on the bottom silkscreen and marked bottom in the pick & place file`
        + `${tht ? `; ${tht === below.length ? (tht === 1 ? 'it is' : 'they are') : `${tht} of them ${tht === 1 ? 'is' : 'are'}`} through-hole and soldered from the top` : ''}`,
    });
  }
  if (board.overlaps.length) {
    const sideOfRef = new Map(board.parts.map((p) => [p.ref, p.side]));
    const name = (ref: string) => (below.length ? `${ref} (${sideOfRef.get(ref) === 'bottom' ? 'bottom' : 'top'})` : ref);
    out.push({ key: 'overlaps', level: 'warn', text: `${listed(board.overlaps.map(([a, b]) => `${name(a)} and ${name(b)}`))} overlap on the PCB: move them apart on the PCB tab${below.length ? '. Parts on opposite sides may share board, but not where a through-hole pad of one lies under the other' : ''}` });
  }
  // A set outline does not grow with the parts, so each of these can be wrong and is said, not mended.
  if (board.outlineRefused) {
    out.push({ key: 'outline', level: 'fail', blocks: EVERY_FAB, text: `The outline stored for this board cannot be used: ${board.outlineRefused}. The board is shown and would be made as the automatic rectangle instead: set the outline again on the PCB tab (Board), or choose Automatic there` });
  } else if (board.shape.kind !== 'auto') {
    out.push({ key: 'outline', level: 'ok', text: `The outline is set by hand: ${board.shape.text}, ${mm(board.shape.area)} mm². Mounting holes: ${holesNote(board)}. It does not grow with the parts` });
  }
  if (board.overEdge.length) {
    const beside = board.overEdge.filter((e) => board.noRoom.includes(e.ref)).map((e) => e.ref);
    const placed = board.overEdge.filter((e) => !board.noRoom.includes(e.ref));
    const said = [
      ...(placed.length ? [`${listed(placed.map((e) => `${e.ref} ${e.how === 'outside' ? 'is outside the board' : 'lies across the board edge'}`))}: move ${placed.length === 1 ? 'it' : 'them'} onto the board on the PCB tab, or make the outline larger`] : []),
      ...(beside.length ? [`${listed(beside)} found no room on the board and ${beside.length === 1 ? 'was' : 'were'} put beside it: make room, or make the outline larger`] : []),
    ];
    out.push({ key: 'overedge', level: 'warn', text: `${said.join('. ')}. Copper outside the edge fails the clearance check` });
  }
  const adrift = holesAdrift(board);
  if (adrift.length) {
    out.push({ key: 'holes', level: 'fail', blocks: ['stl', 'step'], text: `${plural(adrift.length, 'mounting hole')} ${adrift.length === 1 ? 'is' : 'are'} too near the board edge or another hole to be drilled as drawn: move ${adrift.length === 1 ? 'it' : 'them'} on the PCB tab (Board). The 3D files are not built until then` });
  }
  if (!board.parts.length) return out;

  const four = board.layers.length === 4;
  if (four) {
    out.push({ key: 'layers', level: 'ok', text: `Four copper layers, from the top down: ${board.layers.map((l) => layerName(l, board.layers)).join(', ')}. Vias and through-hole pads go through all four. The files specify ${BOARD_THICKNESS} mm with ${COPPER_WEIGHT_OZ} oz copper outside and ${INNER_COPPER_WEIGHT_OZ} oz inside, the nominal figures of one fabricator's standard build (JLCPCB ${FOUR_LAYER_BUILD}): the stack-up is the fabricator's to confirm` });
  }
  if (!routing.connections) {
    out.push({ key: 'routing', level: 'warn', text: 'No net joins two pads, so the copper layers hold pads only' });
  } else if (routing.unrouted.length) {
    const names = routing.unrouted.map((u) => `${padName(u.a)} to ${padName(u.b)} (${board.nets[u.net].name})`);
    // Moving parts does not help a pad its own track cannot leave: say what does.
    const tight = routing.unrouted.flatMap((u) => [u.a, u.b]).map((i) => ({ i, t: tightPad(fab, i) })).find((x) => x.t);
    const advice = tight && tight.t
      ? `${padName(tight.i)} has ${mm(tight.t.gap)} mm to the pads beside it: a ${mm(tight.t.width)} mm track cannot leave it and stay ${mm(tight.t.clearance)} mm clear of them. `
        + (tight.t.max >= 0.05
          ? `In Design rules give its net a width of ${mm(tight.t.max)} mm or less, and a minimum track that allows it`
          : 'No track fits between pads that close at this clearance')
      : 'Move the parts apart on the PCB tab';
    out.push({
      key: 'routing', level: 'fail', blocks: COPPER_FAB,
      text: `${routing.routed} of ${routing.connections} connections routed; ${routing.unrouted.length} ${routing.unrouted.length === 1 ? 'is' : 'are'} not: ${listed(names, 3)}. ${advice}`,
    });
  } else {
    out.push({ key: 'routing', level: 'ok', text: `${routing.routed} of ${plural(routing.connections, 'connection')} routed on ${board.layers.length} layers (${plural(routing.tracks.length, 'track')}${four ? `, ${routing.tracks.filter((t) => copperLayer(t.layer, board.layers)?.inner).length} of them on the inner layers` : ''}, ${plural(routing.vias.length, 'via')})${routing.byPlane ? `; ${routing.byPlane} of the connections ${routing.byPlane === 1 ? 'is' : 'are'} made by a plane, through a pad's own hole or a via, with no track` : ''}` });
  }
  if (routing.pours) {
    const ground = groundNetOf(board);
    routing.pours.forEach((pour, i) => {
      const name = board.nets[pour.net].name;
      out.push({
        key: i ? `pour-${i + 1}` : 'pour', level: 'ok',
        text: `${pour.net === ground ? 'Ground pour' : `${name} plane`} on the ${layerName(pour.layer, board.layers)} layer, joined to ${name}: ${mm(pour.area)} mm², ${pour.relievedSmd ? `${plural(pour.relieved, 'pad')} (${pour.relievedSmd} of them surface-mount)` : plural(pour.relieved, 'through-hole pad')} on thermal spokes`,
      });
    });
    if (!routing.pours.length) out.push({ key: 'pour', level: 'warn', text: `${notMade(routing.pourNote)} asked for, not made: ${routing.pourNote || 'no reason given'}` });
    else if (routing.pourNote) out.push({ key: 'pour-note', level: 'warn', text: `Asked for and not made: ${routing.pourNote}` });
  }
  out.push(check.ok
    ? {
      key: 'clearance', level: 'ok',
      text: `Clearance check passed: ${plural(check.features, 'copper shape')} measured, ${check.minGap === null
        ? `no two nets within ${mm(check.window)} mm`
        : `smallest gap between nets ${mm(check.minGap)} mm (rule ${mm(check.minGapRule)} mm)`}`,
    }
    : {
      key: 'clearance', level: 'fail', blocks: COPPER_FAB,
      text: `Clearance check failed (${plural(check.count, 'problem')}): ${check.violations[0]?.text || 'see the PCB tab'}`,
    });
  return out;
}

export function exportChecklist(design: Design | undefined, refs: Map<string, string>, fab?: Fab): ExportCheck[] {
  const comps = Array.isArray(design?.components) ? design!.components! : [];
  const nets = Array.isArray(design?.nets) ? design!.nets! : [];
  const out: ExportCheck[] = [];
  out.push(comps.length
    ? { key: 'parts', level: 'ok', text: `${comps.length} component${comps.length === 1 ? '' : 's'} on the board` }
    : { key: 'parts', level: 'fail', text: 'The board is empty — place components before exporting' });
  if (!comps.length) return out;   // the rest would just echo the empty board
  out.push(nets.length
    ? { key: 'nets', level: 'ok', text: `${nets.length} net${nets.length === 1 ? '' : 's'} resolve into the netlist` }
    : { key: 'nets', level: 'warn', text: 'No nets yet — the netlist export will list the parts only' });
  const missing = missingGroups(bomGroups(design, refs)).length;
  out.push(missing
    ? { key: 'mpn', level: 'warn', text: `${missing} part group${missing === 1 ? '' : 's'} ${missing === 1 ? 'lacks' : 'lack'} an MPN — those BOM columns will be blank` }
    : { key: 'mpn', level: 'ok', text: 'Every BOM row has an MPN' });
  if (fab) out.push(...fabChecklist(fab));
  return out;
}

// A failed check gates the downloads (an empty design exports nothing real).
// A check that names the fabrication files it blocks leaves the rest alone.
export const exportBlocked = (checks: ExportCheck[]): boolean =>
  checks.some((c) => c.level === 'fail' && !c.blocks);

/** Why a fabrication download is refused, or null when it may go ahead. */
export function fabBlocked(checks: ExportCheck[], key: FabKey): string | null {
  const hit = checks.find((c) => c.level === 'fail' && c.blocks?.includes(key));
  return hit ? hit.text : null;
}

// ── Fabrication formats (§9.6 honest scope) ─────────────────────────────────
// `ready` formats are built here and were read back by tools that are not
// this code (studio/FABRICATION.md says which). The rest stay listed and
// disabled, each with the real reason.

export interface FabFormat { key: string; label: string; ready: boolean; note: string }

/** The fabrication formats, each with what it holds for a board of this many copper layers. */
export function fabFormats(layers = 2): FabFormat[] {
  const four = layers === 4;
  return [
    { key: 'gerber', label: 'Gerber + drill (zip)', ready: true, note: `RS-274X with X2 attributes: top and bottom copper${four ? ' and the two inner copper layers between them' : ''}, top and bottom soldermask, the silkscreen of each side that has parts and the outline, plus Excellon files for plated and non-plated holes and a README${four ? ' that lists the four layers in order with the stack-up' : ''}. Millimetres; origin at the lower-left corner of the outline.` },
    { key: 'pnp', label: 'Pick & place (CSV)', ready: true, note: 'Ref, Value, Package, X, Y, Rotation, Side, Mount for every part with a footprint. Millimetres from the lower-left corner of the outline seen from the top, Y up, for both sides. Rotation is counter-clockwise seen from the top, as a KiCad position file states it (for a bottom part, 0 is the footprint flipped top to bottom). Through-hole parts are listed with Mount = THT; a placement machine wants the SMD rows.' },
    { key: 'stl', label: 'STL (3D print)', ready: true, note: 'Binary STL in millimetres: the 1.6 mm board in its outline with its mounting holes, and one closed box or cylinder per part body, below the board for a part on the bottom. Round edges are cut into flat sides, none more than 0.01 mm inside its arc. Pads, copper and pad holes are not modelled.' },
    { key: 'step', label: 'STEP (3D board)', ready: true, note: 'AP214 B-rep solids in millimetres: the same board and part bodies as the STL, exact, with true round mounting holes and true arcs where the outline is curved. For checking the fit in mechanical CAD.' },
    { key: 'ipc2581', label: 'IPC-2581 (XML)', ready: true, note: `One IPC-2581 revision C file: the same copper, holes, soldermask and silkscreen as the Gerber package, with the parts, their packages and pins, the nets and a BOM with the part numbers and manufacturers the design has. Millimetres; origin at the lower-left corner of the outline. It specifies a ${BOARD_THICKNESS} mm board with ${four ? `four copper layers, ${COPPER_WEIGHT_OZ} oz on the outer two and ${INNER_COPPER_WEIGHT_OZ} oz on the inner two, with the prepreg and core between them (the nominal figures of JLCPCB's ${FOUR_LAYER_BUILD} build; a stack-up is the fabricator's to confirm)` : `${COPPER_WEIGHT_OZ} oz copper on both layers`}. It states no material, finish or tolerance: choose those with the fabricator.` },
  ];
}

export const FAB_FORMATS: FabFormat[] = fabFormats(2);

// ── Pick and place ──────────────────────────────────────────────────────────

const csvCell = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const PNP_HEADER = 'Ref,Value,Package,X(mm),Y(mm),Rotation(deg),Side,Mount,Note';

/**
 * A part's rotation as the pick and place file states it: the orientation
 * KiCad's position file gives a footprint, which is what assembly houses
 * read. Top: the board's own, counter-clockwise seen from the top, 0 = the
 * footprint as drawn. Bottom: still counter-clockwise seen from the top, but
 * 0 is the footprint flipped top to bottom, where the board model's 0 is the
 * footprint mirrored left to right; the two differ by half a turn.
 */
export const pnpRotation = (part: Pick<BoardPart, 'rot' | 'side'>): number => (part.side === 'bottom' ? (part.rot + 180) % 360 : part.rot);

/**
 * One row per part with a footprint, by designator. X and Y are the part's
 * centre in the export frame (origin at the outline's lower-left corner seen
 * from the top, Y up) for both sides: a bottom part's X is not negated.
 * Rotation is pnpRotation; Side is top or bottom.
 */
export function pnpCsv(board: Board): string {
  const rows = [...board.parts].sort((a, b) => natural(a.ref, b.ref)).map((p) => [
    p.ref, p.value, p.fp.id,
    exportX(board, p.x).toFixed(3), exportY(board, p.y).toFixed(3), pnpRotation(p),
    p.side === 'bottom' ? 'bottom' : 'top', p.fp.mount === 'smd' ? 'SMD' : 'THT',
    p.fp.generic ? 'generic pin header' : '',
  ].map(csvCell).join(','));
  return `${PNP_HEADER}\n${rows.length ? `${rows.join('\n')}\n` : ''}`;
}

// ── Fabrication downloads ───────────────────────────────────────────────────

export const gerberZipFilename = (projectName: string): string => `${slug(projectName) || 'board'}-gerbers.zip`;
export const pnpFilename = (projectName: string): string => `${slug(projectName) || 'board'}-pick-and-place.csv`;
export const stlFilename = (projectName: string): string => `${slug(projectName) || 'board'}-board.stl`;
export const stepFilename = (projectName: string): string => `${slug(projectName) || 'board'}-board.step`;
export const ipc2581Filename = (projectName: string): string => `${slug(projectName) || 'board'}-ipc2581.xml`;

/** The Gerber and drill package as one stored zip. */
export function gerberZip(fab: Fab, projectName: string): Uint8Array {
  return zipText(gerberFiles(fab.board, fab.routing, fab.check, projectName, slug(projectName) || 'board'));
}

export const boardStl = (board: Board): Uint8Array => stlOf(solidsOf(board));

/** The same solids as the STL, exact: true round holes and bodies. */
export const boardStep = (board: Board, projectName: string, timestamp?: string): string =>
  stepOf(solidsOf(board), slug(projectName) || 'board', timestamp);

/** The board, its copper, parts, nets and BOM as one IPC-2581 revision C document. */
export const boardIpc2581 = (fab: Fab, projectName: string, revision: number, timestamp: string): string =>
  ipc2581Of(fab, { name: projectName, revision, timestamp });
