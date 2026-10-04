// Panel-side design mutations shared by the Inspector quick actions and the
// Objects tree (P4c). Mirrors the canvas's own Delete/Duplicate semantics so
// both surfaces produce the same JSONB: deleting a part also drops pins from
// nets (and nets that lose every pin), duplicates offset by GRID × 4.
import { GRID, listComments, listComps, listNets, listTexts, listWires, newId } from '../canvas/model';
import type { Design } from '../canvas/model';

export function deleteObjects(design: Design, ids: string[]): Design {
  const del = new Set(ids);
  const next: Design = { ...design };
  const comps = listComps(design);
  const nets = listNets(design);
  let netsOut = nets;

  if (comps.some((c) => del.has(c.id))) {
    const kept = comps.filter((c) => !del.has(c.id));
    const keptIds = new Set(kept.map((c) => c.id));
    next.components = kept;
    netsOut = netsOut
      .map((n) => ({ ...n, connections: n.connections.filter((cn) => keptIds.has(cn.componentId)) }))
      .filter((n) => n.connections.length > 0);
  }
  const nets2 = netsOut.filter((n) => !del.has(n.id));
  if (nets2.length !== netsOut.length) next.nets = nets2;
  else if (next.nets !== nets) next.nets = netsOut;

  const wires = listWires(design);
  const wires2 = wires.filter((w) => !del.has(w.id));
  if (wires2.length !== wires.length) next.wires = wires2;

  const texts = listTexts(design);
  const texts2 = texts.filter((t) => !del.has(t.id));
  if (texts2.length !== texts.length) next.texts = texts2;

  const comments = listComments(design);
  const cm2 = comments.filter((c) => !del.has(c.id));
  if (cm2.length !== comments.length) next.comments = cm2;

  return next;
}

export function duplicateComps(design: Design, ids: string[]): { design: Design; ids: string[] } {
  const sel = new Set(ids);
  const all = listComps(design);
  const copies = all
    .filter((c) => sel.has(c.id))
    .map((c) => ({ ...c, id: newId('comp'), x: c.x + GRID * 4, y: c.y + GRID * 4, locked: false }));
  if (!copies.length) return { design, ids: [] };
  return {
    design: { ...design, components: [...all, ...copies] },
    ids: copies.map((c) => c.id),
  };
}
