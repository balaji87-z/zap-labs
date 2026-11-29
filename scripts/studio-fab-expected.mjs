// What the board model says each fabrication file must hold, in the export
// frame (millimetres, origin at the outline's lower-left corner, y up). The
// independent readers compare what they find in a file with this:
// scripts/studio-p18-fab-verify.mjs for the Studio's own Gerbers, and
// scripts/studio-p22-ipc2581-verify.mjs for the Gerbers another toolchain
// makes from the Studio's IPC-2581 file.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => path.join(ROOT, 'studio', 'app', p);
const { boardSize, copperLayer, exportX, exportY, padLayers, stackupOf } = await import(src('src/canvas/pcb.ts'));
const { GERBER_NAMES, MASK_EXPANSION, holesOf } = await import(src('src/canvas/gerber.ts'));
const { silkOf, TEXT_GAP, TEXT_HEIGHT } = await import(src('src/canvas/silk.ts'));
const { FACETS, HOLE_WALL, meshOf, solidsOf, volumeOf } = await import(src('src/canvas/solid.ts'));
const exporters = await import(src('src/panels/exporters.ts'));

function innerNeeded(routing, inner) {
  const isInner = (l) => inner.some((c) => c.layer === l);
  if (routing.tracks.some((t) => isInner(t.layer))) return true;
  if (!routing.byPlane) return false;
  return (routing.pours || []).every((p) => isInner(p.layer)) ? true : null;
}

export function expectations(fab) {
  const { board, routing } = fab;
  const at = (x, y) => [exportX(board, x), exportY(board, y)];
  // A pad as the flashes that draw it, grown by `grow` a side. A rectangle
  // with rounded corners is a cross of two rectangles and a circle in each corner.
  const flashesOf = (p, grow = 0) => {
    const w = p.w + 2 * grow;
    const h = p.h + 2 * grow;
    if (p.shape === 'circle') return [[...at(p.x, p.y), 'C', w, h]];
    if (!p.r) return [[...at(p.x, p.y), 'R', w, h]];
    const r = p.r + grow;
    return [
      [...at(p.x, p.y), 'R', w - 2 * r, h], [...at(p.x, p.y), 'R', w, h - 2 * r],
      ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => [...at(p.x + sx * (w / 2 - r), p.y + sy * (h / 2 - r)), 'C', 2 * r, 2 * r]),
    ];
  };
  const layer = (l) => {
    const pads = board.pads.filter((p) => padLayers(p, board.layers).includes(l));
    const tracks = routing.tracks.filter((t) => t.layer === l);
    return {
      flashes: [
        ...pads.flatMap((p) => flashesOf(p)),
        ...routing.vias.map((v) => [...at(v.x, v.y), 'C', v.d, v.d]),
      ],
      segments: tracks.reduce((n, t) => n + t.pts.length - 1, 0),
      strokes: tracks.flatMap((t) => t.pts.slice(1).map((p, i) => [...at(t.pts[i].x, t.pts[i].y), ...at(p.x, p.y), t.width])),
      length: tracks.reduce((n, t) => n + t.pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - t.pts[i].x, p.y - t.pts[i].y), 0), 0),
      mask: pads.flatMap((p) => flashesOf(p, MASK_EXPANSION)),
      // The same pads one entry each (with the corner radius), and the vias,
      // for a reader of files in which a rounded pad is one object.
      lands: pads.map((p) => [...at(p.x, p.y), p.shape === 'circle' ? 'C' : 'R', p.w, p.h, p.r || 0]),
      maskLands: pads.map((p) => [...at(p.x, p.y), p.shape === 'circle' ? 'C' : 'R', p.w + 2 * MASK_EXPANSION, p.h + 2 * MASK_EXPANSION, p.r ? p.r + MASK_EXPANSION : 0]),
      vias: routing.vias.map((v) => [...at(v.x, v.y), 'C', v.d, v.d]),
    };
  };
  const silkSide = (side) => {
    const silk = silkOf(board, side);
    return {
      segments: silk.lines.length,
      strokes: silk.lines.map(([x1, y1, x2, y2]) => [...at(x1, y1), ...at(x2, y2), silk.width]),
      dots: silk.dots.map((d) => [...at(d.x, d.y), 'C', d.d, d.d]),
      // Where each designator is lettered: the middle of the text and its baseline. The glyphs
      // themselves are not given: the readers compare the two sides' lettering with each other.
      text: board.parts.filter((p) => (p.side === 'bottom') === (side === 'bottom')).map((p) => ({ ref: p.ref.toUpperCase(), at: at(p.x, p.box.minY - TEXT_GAP), height: TEXT_HEIGHT })),
    };
  };
  const below = board.parts.filter((p) => p.side === 'bottom');
  const coppers = board.layers.map((l) => {
    const c = copperLayer(l, board.layers);
    return { layer: l, side: c.name, key: c.inner ? `inner${c.position - 1}Copper` : c.side === 'top' ? 'topCopper' : 'bottomCopper', file: c.gerber, function: c.gerberFunction.split(','), inner: c.inner, position: c.position, ipc: c.ipc, thickness: c.thickness };
  });
  const inner = coppers.filter((c) => c.inner);
  const solids = solidsOf(board);
  // A pad's net by name; a pad on no net is its own net.
  const netKey = (p) => (p.net >= 0 ? `net:${p.net}:${board.nets[p.net].name}` : `pad:${p.index}`);
  return {
    size: boardSize(board),
    // The outline: whether the design set it, and what the loop is made of. The readers get its
    // area and its extent from here and everything else about it from the files.
    outline: {
      set: board.shape.kind !== 'auto', kind: board.shape.kind, plain: board.shape.plain, text: board.shape.text, area: board.shape.area,
      lines: board.shape.edges.filter((e) => e.t === 'line').length, arcs: board.shape.edges.filter((e) => e.t === 'arc').length,
    },
    holeWall: HOLE_WALL,
    // Each pad: where, its net, whether it is drilled, and the copper layers it is on (0 = top).
    pads: board.pads.map((p) => [...at(p.x, p.y), netKey(p), p.drill > 0, [...padLayers(p, board.layers)]]),
    clearance: Object.fromEntries(board.pads.map((p) => [netKey(p), p.net >= 0 ? routing.rules.nets[p.net].clearance : routing.rules.clearance])),
    defaultClearance: routing.rules.clearance,
    minTrace: routing.rules.minTrace,
    pour: Object.fromEntries((routing.pours || []).map((p) => [copperLayer(p.layer, board.layers).name, {
      net: netKey({ net: p.net }), name: board.nets[p.net].name, rects: p.rects.length, area: p.area, thermalGap: p.thermalGap, relieved: p.relieved, relievedSmd: p.relievedSmd,
    }])),
    edge: routing.rules.edge,
    overlaps: board.overlaps.length,
    names: { ...GERBER_NAMES, ...Object.fromEntries(inner.map((c) => [c.key, c.file])) },
    // The copper layers from the top down: the number each has in the model, the name the
    // readers call it by (which is also the key of its data here), its file and its X2 function.
    copper: coppers,
    stackup: stackupOf(board.layers).map((sh) => ({ kind: sh.kind, name: sh.name, thickness: sh.thickness })),
    // Whether any net is joined by copper on an inner layer: without those layers the netlist must then come apart, and otherwise must not.
    // A plane that makes connections is needed too when every pour is on an inner layer; with one on an outer layer as well the model does not say (null).
    ...(inner.length ? { innerNeeded: innerNeeded(routing, inner) } : {}),
    byPlane: routing.byPlane || 0,
    top: layer(0),
    bottom: layer(1),
    ...Object.fromEntries(inner.map((c) => [c.side, layer(c.layer)])),
    silk: silkSide('top'),
    // Present only when a part is on the bottom: such a board has a bottom silkscreen file.
    ...(below.length ? { silkBottom: silkSide('bottom') } : {}),
    thickness: board.thickness,
    plated: holesOf(board, routing, true).map((h) => [...at(h.x, h.y), 'C', h.d, h.d]),
    nonPlated: holesOf(board, routing, false).map((h) => [...at(h.x, h.y), 'C', h.d, h.d]),
    parts: board.parts.map((p) => ({ ref: p.ref, x: exportX(board, p.x), y: exportY(board, p.y), rot: p.rot, side: p.side, pnpRot: exporters.pnpRotation(p), mount: p.fp.mount === 'smd' ? 'SMD' : 'THT', pkg: p.fp.id })),
    solids: solids.map((s) => ({ name: s.name, kind: s.kind, exact: volumeOf(s), faceted: volumeOf(s, FACETS), triangles: meshOf(s).length, holes: s.kind === 'cylinder' ? 0 : s.holes.length, z0: s.z0, z1: s.z1 })),
    step: typeof exporters.boardStep === 'function',
  };
}
