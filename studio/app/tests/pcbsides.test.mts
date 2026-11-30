// Parts on the bottom side (P25). One definition runs through everything: the
// board is seen from above, and a bottom part is its footprint mirrored left
// to right and then turned. These tests hold the model, the router, the
// pour, the copper check, stored copper and every exporter to it, with parts
// whose pads tell left from right (SOT-23, SOIC-8, DIP-8, a polarised LED);
// and they pin the bytes every export gave for the boards that have no
// bottom part, so that sides change nothing for them.
// Run: node --test studio/app/tests/pcbsides.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf, copperLayers, exportX, exportY, layerOfSide, padLayers as layersOfPad, partAreas, placed, rotate, throughAreas } from '../src/canvas/pcb.ts';

// Every board in this file has two copper layers.
const COPPER_LAYERS = copperLayers(2);
const padLayers = (pad: Parameters<typeof layersOfPad>[0]) => layersOfPad(pad, COPPER_LAYERS);
import type { Board, BoardPad, BoardPart } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import type { Fab } from '../src/canvas/fab.ts';
import { checkBoard, gapBetween } from '../src/canvas/pcbcheck.ts';
import { THERMAL_GAP } from '../src/canvas/pcbpour.ts';
import { drawnFault, settleCopper, storedCopper } from '../src/canvas/pcbmanual.ts';
import { copperGerber, fabReadme, gerberFiles, GERBER_NAMES, maskGerber, MASK_EXPANSION, silkGerber } from '../src/canvas/gerber.ts';
import { partSilk, silkOf, textStrokes } from '../src/canvas/silk.ts';
import { meshOf, meshVolume, solidsOf, volumeOf, FACETS } from '../src/canvas/solid.ts';
import { ipc2581Of, ipcRotation } from '../src/canvas/ipc2581.ts';
import { boardIpc2581, boardStep, boardStl, fabChecklist, gerberZip, pnpCsv, pnpRotation } from '../src/panels/exporters.ts';
import {
  FIXTURES, P19_FIXTURES, P20_FIXTURES, P22_FIXTURES, P23_FIXTURES, P24_FIXTURES, P25_FIXTURES,
  blink, byHandBelow, byHandPlaced, dipTimer, looped, megaQfn, mixed, qfnBelow, smdBelow, soicTimer, thtBelow, twoSidedPour,
} from './fab-fixtures.mts';

const STAMP = '2026-11-27T12:00:00Z';
const board = (d: Design) => boardOf(d, refdesMap(listComps(d)));
const fab = (d: Design) => fabOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const count = (text: string, re: RegExp) => (text.match(re) || []).length;
const partOf = (b: Board, id: string): BoardPart => b.parts.find((p) => p.id === id)!;
const padsOf = (b: Board, id: string): BoardPad[] => partOf(b, id).pads.map((i) => b.pads[i]);
const padOf = (b: Board, id: string, num: string): BoardPad => padsOf(b, id).find((p) => p.num === num)!;
/** The design with these entries merged into design.pcb. */
const at = (d: Design, pcb: Record<string, object>): Design => ({ ...d, pcb: { ...((d as { pcb?: object }).pcb || {}), ...pcb } } as Design);
/** Which way round three points run: positive one way, negative the other. A mirror image changes the sign; a turn does not. */
const handed = (a: BoardPad, b: BoardPad, c: BoardPad): number => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

// ── the model ────────────────────────────────────────────────────────────────

test('a bottom part is its footprint mirrored left to right, then turned counter-clockwise as seen from above', () => {
  for (const [make, id] of [[dipTimer, 'q1'], [dipTimer, 'u1'], [soicTimer, 'u1'], [dipTimer, 'q2']] as Array<[() => Design, string]>) {
    for (const rot of [0, 90, 180, 270]) {
      const top = board(at(make(), { [id]: { x: 40, y: 30, rot } }));
      const bottom = board(at(make(), { [id]: { x: 40, y: 30, rot, side: 'bottom' } }));
      const part = partOf(bottom, id);
      assert.equal(part.side, 'bottom');
      assert.equal(partOf(top, id).side, 'top');
      assert.equal(part.rot, rot);
      part.fp.pads.forEach((pd, k) => {
        const pad = bottom.pads[part.pads[k]];
        const o = rotate(-pd.x, pd.y, rot);
        near(pad.x, 40 + o.x);
        near(pad.y, 30 + o.y);
        assert.deepEqual(placed(pd.x, pd.y, rot, 'bottom'), { x: o.x + 0, y: o.y + 0 });
        assert.equal(pad.side, 'bottom');
        assert.equal(pad.num, pd.num);
        // The same pad of the same part on the top, in the same frame: mirrored across the part's centre line at rot 0 and 180, across the other at 90 and 270.
        const twin = top.pads[partOf(top, id).pads[k]];
        near(pad.x, rot % 180 ? twin.x : 80 - twin.x);
        near(pad.y, rot % 180 ? 60 - twin.y : twin.y);
        assert.deepEqual([pad.w, pad.h, pad.shape, pad.drill, pad.net, pad.pin], [twin.w, twin.h, twin.shape, twin.drill, twin.net, twin.pin]);
      });
      // Same courtyard and body; only the handedness of the pads differs.
      assert.deepEqual(part.box, partOf(top, id).box);
      assert.deepEqual(part.body, partOf(top, id).body);
      const [a, b, c] = padsOf(bottom, id);
      const [ta, tb, tc] = padsOf(top, id);
      if (handed(ta, tb, tc) !== 0) assert.equal(handed(a, b, c), -handed(ta, tb, tc), `${id} at ${rot}: mirrored`);
    }
  }
  // At rot 0, pad 1 of a top part is at the left and pad 1 of a bottom part at the right.
  const b = board(at(blink(), { r1: { x: 20, y: 5, side: 'bottom' }, d1: { x: 30, y: 5 } }));
  assert.ok(padOf(b, 'r1', '1').x > 20 && padOf(b, 'r1', '2').x < 20);
  assert.ok(padOf(b, 'd1', '1').x < 30 && padOf(b, 'd1', '2').x > 30);
});

test('the side is stored beside the place: only "bottom" is the bottom, and it holds without a stored place', () => {
  const plain = board(mixed());
  for (const side of ['top', 'Bottom', 'BOTTOM', '', null, 1, true, {}]) {
    const b = board(at(mixed(), { r1: { side } }));
    assert.deepEqual(b, plain, `side ${JSON.stringify(side)} is the top`);
  }
  // No stored place: the part is auto-placed where it always was, and is on the bottom.
  const flipped = board(at(mixed(), { r1: { side: 'bottom' }, r3: { side: 'bottom' } }));
  assert.deepEqual(flipped.parts.map((p) => [p.id, p.x, p.y, p.rot, p.auto, p.box]), plain.parts.map((p) => [p.id, p.x, p.y, p.rot, p.auto, p.box]));
  assert.deepEqual(flipped.outline, plain.outline);
  assert.deepEqual(flipped.parts.filter((p) => p.side === 'bottom').map((p) => p.id), ['r1', 'r3']);
  assert.deepEqual(flipped.overlaps, []);
  // The auto-placer does not use the second side: no two parts share board unless the user puts them there.
  for (const [i, p] of flipped.parts.entries()) for (const q of flipped.parts.slice(i + 1)) {
    assert.ok(p.box.maxX <= q.box.minX || q.box.maxX <= p.box.minX || p.box.maxY <= q.box.minY || q.box.maxY <= p.box.minY, `${p.ref} and ${q.ref} are apart`);
  }
});

test('padLayers is the one answer to which copper layers a pad is on', () => {
  assert.deepEqual(COPPER_LAYERS, [0, 1]);
  assert.deepEqual([layerOfSide('top'), layerOfSide('bottom'), layerOfSide(undefined)], [0, 1, 0]);
  assert.deepEqual(padLayers({ drill: 0, side: 'top' }), [0]);
  assert.deepEqual(padLayers({ drill: 0, side: 'bottom' }), [1]);
  assert.deepEqual(padLayers({ drill: 0.8, side: 'top' }), [0, 1]);
  assert.deepEqual(padLayers({ drill: 0.8, side: 'bottom' }), [0, 1]);
  assert.deepEqual(padLayers({ drill: 0 }), [0]);                       // a pad with no side stated is on the top
  const b = board(thtBelow());
  for (const p of b.pads) {
    assert.equal(p.side, b.parts[p.part].side);
    assert.deepEqual(padLayers(p), p.drill > 0 ? [0, 1] : [b.parts[p.part].side === 'bottom' ? 1 : 0]);
  }
  assert.ok(b.pads.some((p) => p.side === 'bottom' && p.drill > 0) && b.pads.some((p) => p.side === 'bottom' && !p.drill) && b.pads.some((p) => p.side === 'top' && !p.drill));
});

test('overlap: parts on one side by their courtyards; on opposite sides only where a drilled pad of one lies in the other', () => {
  const two = (pcb: Record<string, object>) => board(at(dipTimer(), pcb)).overlaps.map((o) => o.join('+'));
  const base = { v1: { x: 0, y: 60 }, u1: { x: 20, y: 60 }, r1: { x: 40, y: 60 }, r2: { x: 60, y: 60 }, c1: { x: 80, y: 60 }, q2: { x: 100, y: 60 }, q3: { x: 120, y: 60 } };
  // q1 (SOT-23) and r3 (0603) are surface-mount; r2 is an axial resistor, leads 10.16 mm apart.
  assert.deepEqual(two({ ...base, q1: { x: 10, y: 10 }, r3: { x: 10.5, y: 10 } }), ['Q1+R3'], 'two surface-mount parts on the top, on each other');
  assert.deepEqual(two({ ...base, q1: { x: 10, y: 10, side: 'bottom' }, r3: { x: 10.5, y: 10, side: 'bottom' } }), ['Q1+R3'], 'and both on the bottom');
  assert.deepEqual(two({ ...base, q1: { x: 10, y: 10, side: 'bottom' }, r3: { x: 10.5, y: 10 } }), [], 'one above, one below: they share the board');
  assert.deepEqual(two({ ...base, q1: { x: 10, y: 10 }, r3: { x: 10.5, y: 10, side: 'bottom' } }), []);
  // Under the body of a through-hole part, between its leads, there is room on the other side.
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r3: { x: 10, y: 10 } }), ['R2+R3'], 'on the same side the resistor is in the way');
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r3: { x: 10, y: 10, side: 'bottom' } }), [], 'below it, between the leads, it is not');
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10, side: 'bottom' }, r3: { x: 10, y: 10 } }), [], 'nor the other way up');
  // But not on its pads: the leads come through.
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r3: { x: 15.08, y: 10, side: 'bottom' } }), ['R2+R3'], 'a chip part under a lead of the resistor');
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10, side: 'bottom' }, r3: { x: 4.92, y: 10 } }), ['R2+R3']);
  // The margin round the drilled pad is the courtyard's: 0.25 mm.
  const pad = 15.08 + 0.8;                                             // the outer edge of the resistor's second pad
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r3: { x: pad + 0.25 + 1.475 + 0.01, y: 10, side: 'bottom' } }), []);
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r3: { x: pad + 0.25 + 1.475 - 0.01, y: 10, side: 'bottom' } }), ['R2+R3']);
  // Two through-hole parts back to back: their bodies may cross, their pads may not meet the other part.
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r1: { x: 10, y: 10, rot: 90, side: 'bottom' } }), [], 'two axial resistors crossed, one on each side');
  assert.deepEqual(two({ ...base, r2: { x: 10, y: 10 }, r1: { x: 10, y: 10, side: 'bottom' } }), ['R1+R2'], 'one exactly behind the other: pad on pad');
  // throughAreas: the drilled pads, grown by the margin; a surface-mount part has none.
  const b = board(at(dipTimer(), { ...base, r2: { x: 10, y: 10 } }));
  const through = throughAreas(b, partOf(b, 'r2'));
  assert.equal(through.length, 2);
  [[3.87, 8.95, 5.97, 11.05], [14.03, 8.95, 16.13, 11.05]].forEach((want, i) => [through[i].minX, through[i].minY, through[i].maxX, through[i].maxY].forEach((v, k) => near(v, want[k])));
  assert.deepEqual(throughAreas(b, partOf(b, 'r3')), []);
});

test('a header pattern on the bottom: its rows are mirrored with it, and only its rows are taken', () => {
  const uno = (pcb: Record<string, object>): Design => ({
    components: [
      { id: 'u1', type: 'module', name: 'Arduino Uno', footprint: 'Arduino_UNO_R3_Shield', x: 0, y: 0 },
      { id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0603', x: 100, y: 0 },
    ],
    nets: [{ id: 'a', name: 'A', connections: [{ componentId: 'u1', pinId: 'D13' }, { componentId: 'r1', pinId: 'Pin1' }] }],
    wires: [], texts: [], pcb,
  } as Design);
  const top = board(uno({ u1: { x: 40, y: 40 }, r1: { x: 100, y: 40 } }));
  const bottom = board(uno({ u1: { x: 40, y: 40, side: 'bottom' }, r1: { x: 100, y: 40 } }));
  const mirrored = partAreas(partOf(top, 'u1')).map((a) => ({ minX: 80 - a.maxX, minY: a.minY, maxX: 80 - a.minX, maxY: a.maxY }));
  const areas = partAreas(partOf(bottom, 'u1'));
  assert.equal(areas.length, mirrored.length);
  areas.forEach((a, i) => { near(a.minX, mirrored[i].minX); near(a.maxX, mirrored[i].maxX); near(a.minY, mirrored[i].minY); near(a.maxY, mirrored[i].maxY); });
  // Every pad of the mirrored pattern is inside one of the mirrored rows.
  for (const p of padsOf(bottom, 'u1')) assert.equal(areas.filter((a) => p.x > a.minX && p.x < a.maxX && p.y > a.minY && p.y < a.maxY).length, 1);
  // A chip part on the top over a header row of the pattern on the bottom sits on its pins; between the rows it does not.
  const d13 = padOf(bottom, 'u1', padsOf(bottom, 'u1').find((p) => p.pin === 'D13')!.num);
  assert.deepEqual(board(uno({ u1: { x: 40, y: 40, side: 'bottom' }, r1: { x: d13.x, y: d13.y } })).overlaps, [['U1', 'R1']]);
  assert.deepEqual(board(uno({ u1: { x: 40, y: 40, side: 'bottom' }, r1: { x: 40, y: 40 } })).overlaps, []);
});

test('silkscreen: a bottom part prints on the bottom, its designator lettered backwards, its pin-1 dot beside pad 1', () => {
  const f = fab(smdBelow());
  const { board: b } = f;
  const u1 = partOf(b, 'u1');
  const silk = partSilk(b, u1);
  assert.equal(silk.outline, 4);
  // The designator as a top part would print it, mirrored about the part's centre.
  const plain = textStrokes(u1.ref, u1.x, u1.box.minY - 0.45);
  assert.deepEqual(silk.lines.slice(silk.outline), plain.map(([x1, y1, x2, y2]) => [2 * u1.x - x1, y1, 2 * u1.x - x2, y2]));
  assert.deepEqual(textStrokes(u1.ref, u1.x, u1.box.minY - 0.45, 1, true), silk.lines.slice(silk.outline));
  assert.notDeepEqual(silk.lines.slice(silk.outline), plain);
  // Mirrored twice is the text again, and a top part's is not mirrored.
  assert.deepEqual(textStrokes('R12', 5, 2, 1, true).map(([x1, y1, x2, y2]) => [10 - x1, y1, 10 - x2, y2]), textStrokes('R12', 5, 2));
  const r1 = partOf(b, 'r1');
  assert.deepEqual(partSilk(b, r1).lines.slice(4), textStrokes(r1.ref, r1.x, r1.box.minY - 0.45));
  // The dot is beside the outline on pad 1's side, at pad 1's height.
  const pad1 = b.pads[u1.pads[0]];
  assert.equal(silk.dots.length, 1);
  near(silk.dots[0].y, pad1.y);
  assert.ok(Math.abs(silk.dots[0].x - pad1.x) < Math.abs(silk.dots[0].x - (2 * u1.x - pad1.x)), 'the dot is on the side pad 1 is on');
  // Each side prints its own parts and no others.
  const top = silkOf(b);
  const bottom = silkOf(b, 'bottom');
  const below = b.parts.filter((p) => p.side === 'bottom');
  assert.equal(below.length, 3);
  assert.equal(bottom.lines.length, below.reduce((n, p) => n + partSilk(b, p).lines.length, 0));
  assert.equal(top.lines.length + bottom.lines.length, b.parts.reduce((n, p) => n + partSilk(b, p).lines.length, 0));
  assert.equal(bottom.dots.length, 3);
  assert.equal(top.dots.length, b.parts.length - 3);
  assert.deepEqual(silkOf(b, 'top'), top);
});

// ── the router and the check ─────────────────────────────────────────────────

/** The pad whose centre a track ends on, if any. */
const endsOn = (b: Board, p: { x: number; y: number }, net: number) => b.pads.find((q) => q.net === net && Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6);

for (const [name, make] of Object.entries(P25_FIXTURES)) {
  test(`${name}: every connection is routed, every track meets a pad on a layer the pad has, and the check passes`, () => {
    const f = fab(make());
    const { board: b, routing } = f;
    assert.ok(b.parts.some((p) => p.side === 'bottom'));
    assert.deepEqual(routing.unrouted, []);
    assert.ok(routing.connections > 0 && routing.routed === routing.connections);
    assert.deepEqual(f.check.violations, []);
    assert.equal(f.check.ok, true);
    assert.deepEqual(b.overlaps, []);
    let met = 0;
    for (const t of routing.tracks) {
      for (const p of [t.pts[0], t.pts[t.pts.length - 1]]) {
        const pad = endsOn(b, p, t.net);
        if (!pad) continue;
        met += 1;
        assert.ok(padLayers(pad).includes(t.layer), `a ${b.nets[t.net].name} track on layer ${t.layer} ends on ${b.parts[pad.part].ref} pad ${pad.num}, which is on ${padLayers(pad)}`);
      }
    }
    assert.ok(met >= routing.connections);
    // Every surface-mount pad on a net is reached on its own layer.
    for (const pad of b.pads) {
      if (pad.drill > 0 || pad.net < 0 || b.nets[pad.net].pads.length < 2) continue;
      const [layer] = padLayers(pad);
      assert.ok(routing.tracks.some((t) => t.net === pad.net && t.layer === layer && [t.pts[0], t.pts[t.pts.length - 1]].some((p) => endsOn(b, p, t.net) === pad)),
        `${b.parts[pad.part].ref} pad ${pad.num} is left on the ${layer ? 'bottom' : 'top'} layer`);
    }
    // No via stands in a pad, whichever side the pad is on.
    for (const v of routing.vias) for (const pad of b.pads) {
      const shape = pad.shape === 'circle' ? { t: 'c' as const, x: pad.x, y: pad.y, r: pad.w / 2 } : { t: 'r' as const, x0: pad.x - pad.w / 2, y0: pad.y - pad.h / 2, x1: pad.x + pad.w / 2, y1: pad.y + pad.h / 2 };
      assert.ok(gapBetween({ t: 'c', x: v.x, y: v.y, r: v.d / 2 }, shape) > 0, `a via at ${v.x}, ${v.y} is clear of ${b.parts[pad.part].ref} pad ${pad.num}`);
    }
  });
}

test('two surface-mount parts back to back are routed on their own layers and never shorted', () => {
  // C2 on the bottom lies exactly under R2 on the top: their pads all but coincide and are on four different nets.
  const f = fab(smdBelow());
  const { board: b, routing } = f;
  const [c2, r3] = [partOf(b, 'c2'), partOf(b, 'r3')];
  assert.deepEqual([c2.x, c2.y, c2.side, r3.side], [r3.x, r3.y, 'bottom', 'top']);
  const nets = new Set([...padsOf(b, 'c2'), ...padsOf(b, 'r3')].map((p) => p.net));
  assert.equal(nets.size, 4);
  for (const pad of padsOf(b, 'c2')) assert.ok(routing.tracks.some((t) => t.net === pad.net && t.layer === 1 && endsOn(b, t.pts[0], t.net) === pad || t.net === pad.net && t.layer === 1 && endsOn(b, t.pts[t.pts.length - 1], t.net) === pad));
  assert.equal(f.check.ok, true);
  // The same two parts on one side are a short the check reports and the placement warns of.
  const same = fab(at(smdBelow(), { c2: { x: 23.825, y: 14.4 } }));
  assert.equal(same.check.ok, false);
  assert.deepEqual(same.board.overlaps, [['C2', 'R2']]);
});

test('a QFN on the bottom: its rounded fine-pitch pads are mirrored onto the bottom layer, each is left along its own axis, and the exports carry them there', () => {
  const f = fab(qfnBelow());
  const { board: b, routing } = f;
  assert.deepEqual(routing.unrouted, []);
  assert.equal(f.check.ok, true, JSON.stringify(f.check.violations.map((v) => v.text)));
  const u1 = partOf(b, 'u1');
  const twin = board(at(megaQfn(), { u1: { x: u1.x, y: u1.y, rot: 90 } }));
  const pads = padsOf(b, 'u1');
  const tops = padsOf(twin, 'u1');
  assert.equal(pads.length, 33);
  pads.forEach((pad, k) => {
    // The same pad, mirrored across the part's centre line (at a quarter turn that is top to bottom), with its corners still rounded.
    near(pad.x, tops[k].x);
    near(pad.y, 2 * u1.y - tops[k].y);
    assert.deepEqual([pad.w, pad.h, pad.r, pad.num, pad.net, pad.drill], [tops[k].w, tops[k].h, tops[k].r, tops[k].num, tops[k].net, 0]);
    assert.deepEqual(padLayers(pad), [1]);
  });
  const narrow = pads.filter((p) => p.w !== p.h);
  assert.equal(narrow.length, 32);
  assert.ok(narrow.every((p) => p.r === 0.0625 && Math.min(p.w, p.h) === 0.25));
  assert.deepEqual([pads[32].w, pads[32].h, pads[32].r, b.nets[pads[32].net].name], [3.1, 3.1, undefined, 'GND']);
  // Every track that ends on one of the fine-pitch pads is on the bottom layer and leaves along the pad's long axis.
  let left = 0;
  for (const pad of narrow.filter((p) => p.net >= 0)) {
    for (const t of routing.tracks.filter((x) => x.net === pad.net)) {
      for (const [p0, p1] of [[t.pts[0], t.pts[1]], [t.pts[t.pts.length - 1], t.pts[t.pts.length - 2]]]) {
        if (endsOn(b, p0, t.net) !== pad) continue;
        left += 1;
        assert.equal(t.layer, 1, `${pad.num} is left on the bottom layer`);
        near(pad.w > pad.h ? p1.y - p0.y : p1.x - p0.x, 0, 1e-9);
      }
    }
    assert.ok(routing.tracks.some((t) => t.net === pad.net && [t.pts[0], t.pts[t.pts.length - 1]].some((q) => endsOn(b, q, t.net) === pad)), `pad ${pad.num} is reached`);
  }
  assert.ok(left >= 12);

  // Gerbers: six flashes for each rounded pad, on the bottom copper and mask and not on the top ones.
  const sixFor = (pad: BoardPad, grow = 0) => {
    const dim = (v: number) => v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
    const [w, h, r] = [pad.w + 2 * grow, pad.h + 2 * grow, pad.r! + grow];
    return [`R,${dim(w - 2 * r)}X${dim(h)}`, `R,${dim(w)}X${dim(h - 2 * r)}`, `C,${dim(2 * r)}`];
  };
  const countAt = (text: string, pad: BoardPad) => flashes(text).filter(([x, y]) => Math.abs(x - exportX(b, pad.x)) < pad.w / 2 + 0.06 && Math.abs(y - exportY(b, pad.y)) < pad.h / 2 + 0.06);
  for (const [layerText, grow] of [[copperGerber(b, routing, 1), 0], [maskGerber(b, 1), MASK_EXPANSION]] as Array<[string, number]>) {
    for (const pad of narrow) {
      const here = countAt(layerText, pad);
      assert.equal(here.length, 6, `pad ${pad.num}: ${here.length} flashes`);
      const [a, c, d] = sixFor(pad, grow);
      assert.deepEqual(here.map((x) => x[2]).sort(), [a, c, d, d, d, d].sort());
    }
    assert.equal(countAt(layerText, pads[32]).filter((x) => /^R,3\.[12]X3\.[12]$/.test(x[2])).length, 1, 'the exposed pad is one square');
  }
  // On the top files there is nothing of them: at most a via stands there.
  for (const text of [copperGerber(b, routing, 0), maskGerber(b, 0)]) for (const pad of narrow) assert.equal(countAt(text, pad).filter((x) => x[2] !== 'C,0.8').length, 0);

  // IPC-2581: a mirrored component on B_Cu, its pads RectRound under a bottom padstack.
  const root = parse(doc(f, 'qfn'));
  const step = stepOf(root);
  const c = kids(step, 'Component').find((x) => x.at.refDes === u1.ref)!;
  assert.deepEqual([c.at.layerRef, kid(c, 'Xform').at.mirror, kid(c, 'Xform').at.rotation], ['B_Cu', 'true', '270']);
  const stacks = kids(step, 'PadStackDef').filter((x) => /^SMD_BOTTOM_/.test(x.at.name));
  assert.deepEqual(stacks.map((x) => x.at.name).sort(), ['SMD_BOTTOM_RECT_0.25x0.875_R0.0625', 'SMD_BOTTOM_RECT_0.875x0.25_R0.0625', 'SMD_BOTTOM_RECT_0.9x0.95', 'SMD_BOTTOM_RECT_3.1x3.1']);
  assert.ok(stacks.every((x) => kids(x, 'PadstackPadDef').map((l) => l.at.layerRef).join() === 'B_Cu,B_Mask'));
  const onBottom = all(kids(step, 'LayerFeature').find((l) => l.at.layerRef === 'B_Cu')!, 'Pad').filter((x) => kid(x, 'PinRef')?.at.componentRef === u1.ref);
  assert.equal(onBottom.length, 33);
  assert.ok(doc(f, 'qfn').includes('<RectRound '));

  // The pour: clear of every pad of another net on its layer, measured to the rounded pad, and joined to the exposed pad by spokes.
  const pour = routing.pours![0];
  const rect = (r: { x0: number; y0: number; x1: number; y1: number }) => ({ t: 'r' as const, ...r });
  const shapeOf = (p: BoardPad) => rect({ x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2 });
  const gnd = pour.net;
  for (const pad of pads.filter((p) => p.net !== gnd)) {
    const gap = Math.min(...pour.rects.map((r) => gapBetween(rect(r), shapeOf(pad))));
    assert.ok(gap >= (pad.net >= 0 ? routing.rules.nets[pad.net].clearance : routing.rules.clearance) - 1e-9, `pad ${pad.num}: ${gap}`);
  }
  assert.equal(Math.min(...pour.rects.map((r) => gapBetween(rect(r), shapeOf(pads[32])))), 0, 'a spoke reaches the exposed pad');
  // Between the pads of the package no spoke fits: its three ground pins are left to their tracks and are not counted as on spokes.
  const pins = narrow.filter((p) => p.net === gnd);
  assert.deepEqual(pins.map((p) => p.num), ['3', '5', '21']);
  for (const pad of pins) assert.ok(Math.min(...pour.rects.map((r) => gapBetween(rect(r), shapeOf(pad)))) > 0, `pin ${pad.num}`);
  assert.deepEqual([pour.relieved, pour.relievedSmd], [3, 2]);                 // the supply header's ground pin, the exposed pad, the capacitor's ground pad
  assert.ok(fabReadme(b, routing, f.check, 'qfn').includes('3 pads (2 of them surface-mount) on thermal spokes'));
});

test('the check measures a bottom pad on the bottom layer, and only there', () => {
  const f = fab(smdBelow());
  const { board: b, routing } = f;
  const pad = padOf(b, 'd1', '2');                                     // a bottom surface-mount pad, on LEDA
  assert.deepEqual(padLayers(pad), [1]);
  const other = b.nets.findIndex((n) => n.name === 'VCC');
  const across = (layer: 0 | 1) => checkBoard(b, { ...routing, tracks: [...routing.tracks, { net: other, layer, width: 0.25, pts: [{ x: pad.x - 2, y: pad.y - 3 }, { x: pad.x, y: pad.y }], manual: true, id: 'x' }] });
  const onBottom = across(1);
  assert.equal(onBottom.ok, false);
  assert.ok(onBottom.violations.some((v) => v.kind === 'clearance' && /D1 pad 2/.test(v.text) && / on the bottom layer /.test(v.text)), JSON.stringify(onBottom.violations.map((v) => v.text)));
  const onTop = across(0);
  assert.ok(!onTop.violations.some((v) => /D1 pad 2/.test(v.text)), 'the same track on the top layer is nowhere near that pad');
  // A track that reaches a bottom pad on the wrong layer joins nothing: the net is in pieces.
  const wrong = { ...routing, tracks: routing.tracks.map((t) => (t.net === pad.net && t.layer === 1 && [t.pts[0], t.pts[t.pts.length - 1]].some((p) => endsOn(b, p, t.net) === pad) ? { ...t, layer: 0 as const } : t)) };
  assert.notDeepEqual(wrong.tracks, routing.tracks);
  const report = checkBoard(b, wrong);
  assert.equal(report.ok, false);
  assert.ok(report.violations.some((v) => v.kind === 'open' && /LEDA/.test(v.text)), JSON.stringify(report.violations.map((v) => v.text)));
  // And the top pad of the part above it is measured on the top layer only.
  const above = padOf(b, 'r3', '1');
  const under = checkBoard(b, { ...routing, tracks: [...routing.tracks, { net: other, layer: 1, width: 0.25, pts: [{ x: above.x, y: above.y - 3 }, { x: above.x, y: above.y - 0.9 }], manual: true, id: 'y' }] });
  assert.ok(!under.violations.some((v) => /R2 pad 1/.test(v.text)));
});

test('a piece being drawn is measured against a bottom pad on the bottom layer only', () => {
  const f = fab(smdBelow());
  const { board: b, routing } = f;
  const pad = padOf(b, 'd1', '1');
  const net = b.nets.findIndex((n) => n.name === 'VCC');
  const piece = (layers: number[]) => drawnFault(b, routing.rules, { tracks: [], vias: [] }, { net, layers, a: { x: pad.x, y: pad.y - 2 }, b: { x: pad.x, y: pad.y }, width: 0.25 });
  assert.equal(piece([1]), 'touches D1 pad 1');
  assert.equal(piece([0]), '');
  assert.equal(piece([0, 1]), 'touches D1 pad 1');                     // a via
});

// ── the ground pour ──────────────────────────────────────────────────────────

test('the pour keeps clear of a bottom surface-mount pad of another net and meets a ground one on thermal spokes', () => {
  const f = fab(twoSidedPour());
  const { board: b, routing, check } = f;
  const pour = routing.pours![0];
  assert.equal(check.ok, true);
  assert.deepEqual(check.violations, []);
  assert.equal(pour.layer, 1);
  const gnd = pour.net;
  const rect = (r: { x0: number; y0: number; x1: number; y1: number }) => ({ t: 'r' as const, ...r });
  const shapeOf = (p: BoardPad) => (p.shape === 'circle' ? { t: 'c' as const, x: p.x, y: p.y, r: p.w / 2 } : rect({ x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2 }));
  const gapTo = (p: BoardPad) => Math.min(...pour.rects.map((r) => gapBetween(rect(r), shapeOf(p))));
  const below = b.pads.filter((p) => p.side === 'bottom' && !p.drill);
  assert.equal(below.length, 8);
  // Other nets' pads on the bottom: the pour keeps the clearance from each.
  const others = below.filter((p) => p.net !== gnd);
  assert.equal(others.length, 6);
  for (const p of others) assert.ok(gapTo(p) >= routing.rules.nets[p.net].clearance - 1e-9, `${b.parts[p.part].ref} pad ${p.num}: ${gapTo(p)}`);
  // Surface-mount pads on the top are not on the pour's layer: it runs under them.
  const above = b.pads.filter((p) => p.side === 'top' && !p.drill && p.net !== gnd);
  assert.ok(above.length > 0 && above.some((p) => gapTo(p) === 0), 'the pour passes under a top pad of another net');
  // The two ground pads of bottom chip parts: the pour reaches each, and within the relief gap it is spokes only.
  const mine = below.filter((p) => p.net === gnd);
  assert.deepEqual(mine.map((p) => `${b.parts[p.part].ref}.${p.num}`), ['C1.2', 'C2.2']);
  assert.equal(pour.relievedSmd, 2);
  assert.equal(pour.relieved, 2 + b.pads.filter((p) => p.drill > 0 && p.net === gnd).length);
  for (const p of mine) {
    assert.equal(gapTo(p), 0, 'a spoke reaches the pad');
    const shape = shapeOf(p);
    const o = b.outline;
    const centre = [Math.round((p.x - o.minX) / 0.25) * 0.25 + o.minX, Math.round((p.y - o.minY) / 0.25) * 0.25 + o.minY];
    let spokes = 0;
    for (const r of pour.rects) {
      if (gapBetween(rect(r), shape) >= THERMAL_GAP - 1e-9) continue;
      // What is this near the pad lies in the row or the column of cells through its centre.
      const row = r.y0 >= centre[1] - 0.25 - 1e-9 && r.y1 <= centre[1] + 0.25 + 1e-9;
      const column = r.x0 >= centre[0] - 0.25 - 1e-9 && r.x1 <= centre[0] + 0.25 + 1e-9;
      const clipped = { x0: Math.max(r.x0, p.x - p.w / 2 - THERMAL_GAP), y0: Math.max(r.y0, p.y - p.h / 2 - THERMAL_GAP), x1: Math.min(r.x1, p.x + p.w / 2 + THERMAL_GAP), y1: Math.min(r.y1, p.y + p.h / 2 + THERMAL_GAP) };
      const inRow = clipped.y0 >= centre[1] - 0.25 - 1e-9 && clipped.y1 <= centre[1] + 0.25 + 1e-9;
      const inColumn = clipped.x0 >= centre[0] - 0.25 - 1e-9 && clipped.x1 <= centre[0] + 0.25 + 1e-9;
      assert.ok(row || column || inRow || inColumn, `${b.parts[p.part].ref} pad ${p.num}: pour at ${JSON.stringify(r)} is in the relief gap and is not a spoke`);
      spokes += 1;
    }
    assert.ok(spokes >= 1);
  }
  // What the package and the checklist say about it.
  const readme = fabReadme(b, routing, check, 'two');
  assert.ok(readme.includes(`${pour.relieved} pads (2 of them surface-mount) on thermal spokes (0.5 mm gap, 0.5 mm spokes); vias and tracks joined solid.`), readme);
  assert.ok(fabChecklist(f).find((c) => c.key === 'pour')!.text.endsWith(`${pour.relieved} pads (2 of them surface-mount) on thermal spokes`));
  // With no bottom surface-mount ground pad the wording is the one it always was.
  const plain = fab({ ...mixed(), fab: { pour: true } } as Design);
  assert.equal(plain.routing.pours![0].relievedSmd, 0);
  assert.ok(fabChecklist(plain).find((c) => c.key === 'pour')!.text.endsWith(`${plain.routing.pours![0].relieved} through-hole pads on thermal spokes`));
});

test('a pour with only a bottom surface-mount ground pad to hold it is made, and one with none is not', () => {
  // blink has a through-hole header on GND; with it gone the LED's cathode is the only ground copper.
  const lone = (side?: 'bottom'): Design => ({
    components: [
      { id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0603', x: 0, y: 0 },
      { id: 'd1', type: 'led', name: 'LED', footprint: '0805', x: 100, y: 0 },
      { id: 'c1', type: 'capacitor', name: 'Capacitor', footprint: '0603', x: 200, y: 0 },
    ],
    nets: [
      { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin1' }, { componentId: 'd1', pinId: 'Anode' }] },
      { id: 'g', name: 'GND', connections: [{ componentId: 'd1', pinId: 'Cathode' }, { componentId: 'c1', pinId: 'Pin2' }] },
      { id: 'b', name: 'B', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    ],
    wires: [], texts: [],
    pcb: { r1: { x: 5, y: 5 }, d1: { x: 12, y: 5, ...(side ? { side } : {}) }, c1: { x: 19, y: 5, ...(side ? { side } : {}) } },
    fab: { pour: true },
  } as Design);
  const below = fab(lone('bottom'));
  assert.equal(below.routing.pours!.length, 1);
  assert.equal(below.routing.pours![0].relievedSmd, 2);
  assert.equal(below.check.ok, true);
  const above = fab(lone());
  // Every pad is on the top: the pour has only what the router put on the bottom layer to join, if anything.
  if (above.routing.tracks.some((t) => t.layer === 1 && above.board.nets[t.net].name === 'GND') || above.routing.vias.some((v) => above.board.nets[v.net].name === 'GND')) assert.equal(above.routing.pours!.length, 1);
  else {
    assert.deepEqual(above.routing.pours, []);
    assert.match(above.routing.pourNote!, /no pad, via or track on the bottom layer/);
  }
});

// ── stored copper on a part that is turned over ──────────────────────────────

test('a part turned over under copper drawn to its pad: the connection is laid again from the pad\'s new layer', () => {
  const start = byHandPlaced();
  const flipped = at(start, { r1: { x: 17.595, y: 1.52, side: 'bottom' } });
  const f = fab(flipped);
  const { board: b, routing } = f;
  assert.deepEqual(routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.equal(f.check.ok, true);
  assert.deepEqual(routing.unrouted, []);
  const pad = padOf(b, 'r1', '1');
  assert.deepEqual(padLayers(pad), [1]);
  const mine = routing.tracks.filter((t) => t.manual);
  const first = mine.find((t) => endsOn(b, t.pts[0], t.net) === pad)!;
  assert.ok(first, 'a stored track starts on the pad where it now is');
  assert.equal(first.layer, 1, 'on the bottom layer, where the pad now is');
  assert.ok(!mine.some((t) => t.layer === 0 && [t.pts[0], t.pts[t.pts.length - 1]].some((p) => endsOn(b, p, t.net) === pad)));
  // Stored, the attachment says the part is on the bottom, and nothing is left to follow.
  const settled = settleCopper(flipped, b);
  assert.deepEqual(settled.followed, { moved: 0, rerouted: 1, stretched: 0 });
  const kept = storedCopper(settled.design);
  assert.deepEqual(kept.tracks[0].ends![0], { part: 'r1', pad: '1', side: 'bottom' });
  assert.deepEqual(kept.tracks.map((t) => t.id), mine.map((t) => t.id));
  assert.equal(fab(settled.design).routing.followed, undefined);
  assert.deepEqual(fab(settled.design).routing.tracks.filter((t) => t.manual), mine);
  // Turned back, it is laid again on the top; the stored attachment loses its side.
  const back = at(settled.design, { r1: { x: 17.595, y: 1.52 } });
  const g = fab(back);
  assert.deepEqual(g.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.equal(g.check.ok, true);
  const again = g.routing.tracks.filter((t) => t.manual).find((t) => endsOn(g.board, t.pts[0], t.net) === padOf(g.board, 'r1', '1'))!;
  assert.equal(again.layer, 0);
  assert.deepEqual(storedCopper(settleCopper(back, g.board).design).tracks[0].ends![0], { part: 'r1', pad: '1' });
});

test('a through-hole part turned over takes the copper between its own pins with it: mirrored, on the opposite layer', () => {
  const start = looped();
  const drawn = storedCopper(start).tracks[0];
  const flipped = at(start, { j1: { x: 10, y: 10, side: 'bottom' } });
  const f = fab(flipped);
  assert.deepEqual(f.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  assert.equal(f.check.ok, true);
  const loop = f.routing.tracks.find((t) => t.manual)!;
  assert.equal(loop.layer, 1);
  assert.equal(drawn.layer, 0);
  assert.equal(loop.pts.length, drawn.pts.length);
  loop.pts.forEach((p, i) => { near(p.x, 20 - drawn.pts[i].x, 1e-6); near(p.y, drawn.pts[i].y, 1e-6); });
  // It still starts on pad 1 and ends on pad 3, which have changed places with 4 and 2.
  assert.equal(endsOn(f.board, loop.pts[0], loop.net), padOf(f.board, 'j1', '1'));
  assert.equal(endsOn(f.board, loop.pts[loop.pts.length - 1], loop.net), padOf(f.board, 'j1', '3'));
  const settled = settleCopper(flipped, f.board).design;
  assert.deepEqual(storedCopper(settled).tracks[0].ends, [{ part: 'j1', pad: '1', side: 'bottom' }, { part: 'j1', pad: '3', side: 'bottom' }]);
  assert.equal(fab(settled).routing.followed, undefined);
  // Turned over and turned a quarter in one step: mirrored first, then turned about the part's centre.
  const both = fab(at(start, { j1: { x: 10, y: 10, rot: 90, side: 'bottom' } }));
  assert.deepEqual(both.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  both.routing.tracks.find((t) => t.manual)!.pts.forEach((p, i) => {
    const o = rotate(-(drawn.pts[i].x - 10), drawn.pts[i].y - 10, 90);
    near(p.x, 10 + o.x, 1e-6);
    near(p.y, 10 + o.y, 1e-6);
  });
  assert.equal(both.check.ok, true);
  // Turned back over, the loop is the drawn loop again, on the layer it was drawn on.
  const back = fab(at(settled, { j1: { x: 10, y: 10 } }));
  assert.deepEqual(back.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  const restored = back.routing.tracks.find((t) => t.manual)!;
  assert.equal(restored.layer, 0);
  restored.pts.forEach((p, i) => { near(p.x, drawn.pts[i].x, 1e-6); near(p.y, drawn.pts[i].y, 1e-6); });
});

test('a surface-mount part turned over takes a track between two of its own pads to the other layer, with its via', () => {
  // Pins 2 and 6 of the timer are one net (THR). Joined by hand under the body: top layer, a via, bottom layer, a via, top layer.
  const base = at(soicTimer(), { v1: { x: 2.79, y: 2.7 }, u1: { x: 17.28, y: 2.7 }, r1: { x: 30.455, y: 2.7 }, r2: { x: 41.405, y: 2.7 }, c1: { x: 1.7, y: 13.375 }, c2: { x: 12.875, y: 13.375 }, r3: { x: 23.825, y: 13.375 }, d1: { x: 34.975, y: 13.375 } });
  const drawn: Design = {
    ...base,
    fab: {
      tracks: [
        { id: 't1', net: 'thr', layer: 0, width: 0.25, route: 'r1', pts: [{ x: 14.805, y: 2.065 }, { x: 16.5, y: 2.065 }], ends: [{ part: 'u1', pad: '2' }, null] },
        { id: 't2', net: 'thr', layer: 1, width: 0.25, route: 'r1', pts: [{ x: 16.5, y: 2.065 }, { x: 18, y: 3.335 }], ends: [null, null] },
        { id: 't3', net: 'thr', layer: 0, width: 0.25, route: 'r1', pts: [{ x: 18, y: 3.335 }, { x: 19.755, y: 3.335 }], ends: [null, { part: 'u1', pad: '6' }] },
      ],
      vias: [{ id: 'v1', net: 'thr', x: 16.5, y: 2.065, d: 0.8, drill: 0.4, route: 'r1' }, { id: 'v2', net: 'thr', x: 18, y: 3.335, d: 0.8, drill: 0.4, route: 'r1' }],
    },
  } as Design;
  const before = fab(drawn);
  assert.equal(before.routing.followed, undefined);
  assert.equal(before.check.ok, true, JSON.stringify(before.check.violations.map((v) => v.text)));
  const flipped = at(drawn, { u1: { x: 17.28, y: 2.7, side: 'bottom' } });
  const f = fab(flipped);
  assert.deepEqual(f.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  assert.equal(f.check.ok, true, JSON.stringify(f.check.violations.map((v) => v.text)));
  const kept = storedCopper(settleCopper(flipped, f.board).design);
  assert.deepEqual(kept.tracks.map((t) => [t.id, t.layer]), [['t1', 1], ['t2', 0], ['t3', 1]]);
  const mirror = (p: { x: number; y: number }) => ({ x: 2 * 17.28 - p.x, y: p.y });
  const was = storedCopper(drawn);
  kept.tracks.forEach((t, i) => t.pts.forEach((p, k) => { near(p.x, mirror(was.tracks[i].pts[k]).x, 1e-6); near(p.y, was.tracks[i].pts[k].y, 1e-6); }));
  kept.vias.forEach((v, i) => { near(v.x, mirror(was.vias[i]).x, 1e-6); near(v.y, was.vias[i].y, 1e-6); });
  assert.deepEqual(kept.tracks[0].ends, [{ part: 'u1', pad: '2', side: 'bottom' }, null]);
  assert.deepEqual(padLayers(padOf(f.board, 'u1', '2')), [1]);
});

test('copper between a part that is turned over and another part is laid again, never carried', () => {
  // byHandBelow: R1 is on the bottom with both its nets drawn by hand. Turned back to the top, both connections are laid again.
  const start = byHandBelow();
  const before = fab(start);
  assert.equal(before.routing.followed, undefined);
  assert.equal(before.check.ok, true);
  const up = at(start, { r1: { x: 17.595, y: 1.52 } });
  const f = fab(up);
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 2, stretched: 0 });
  assert.equal(f.check.ok, true, JSON.stringify(f.check.violations.map((v) => v.text)));
  assert.deepEqual(f.routing.unrouted, []);
  for (const num of ['1', '2']) {
    const pad = padOf(f.board, 'r1', num);
    assert.deepEqual(padLayers(pad), [0]);
    assert.ok(f.routing.tracks.some((t) => t.manual && t.layer === 0 && [t.pts[0], t.pts[t.pts.length - 1]].some((p) => endsOn(f.board, p, t.net) === pad)), `pad ${num} is reached on the top layer`);
  }
  // An attachment's side survives being read and written; anything else is not a side.
  assert.deepEqual(storedCopper(start).tracks[0].ends, [{ part: 'r1', pad: '1', side: 'bottom' }, { part: 'u1', pad: '3' }]);
  const odd = { ...start, fab: { tracks: [{ ...(start as unknown as { fab: { tracks: object[] } }).fab.tracks[0], ends: [{ part: 'r1', pad: '1', side: 'top' }, { part: 'u1', pad: '3', side: 7 }] }] } } as Design;
  assert.deepEqual(storedCopper(odd).tracks[0].ends, [{ part: 'r1', pad: '1' }, { part: 'u1', pad: '3' }]);
});

// ── the exports ──────────────────────────────────────────────────────────────

/** Flashes of a Gerber layer as [x, y, aperture] in the export frame, mm. */
function flashes(text: string): Array<[number, number, string]> {
  const apertures = new Map<string, string>();
  const out: Array<[number, number, string]> = [];
  let current = '';
  for (const line of text.split('\n')) {
    const def = /^%ADD(\d+)([^*]+)\*%$/.exec(line);
    if (def) { apertures.set(def[1], def[2]); continue; }
    const sel = /^D(\d+)\*$/.exec(line);
    if (sel) { current = apertures.get(sel[1])!; continue; }
    const hit = /^X(-?\d+)Y(-?\d+)D03\*$/.exec(line);
    if (hit) out.push([Number(hit[1]) / 1e6, Number(hit[2]) / 1e6, current]);
  }
  return out;
}
const aperture = (p: BoardPad, grow = 0) => {
  const dim = (v: number) => (v + grow).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
  return p.shape === 'circle' ? `C,${dim(p.w)}` : `R,${dim(p.w)}X${dim(p.h)}`;
};
const sorted = (list: Array<[number, number, string]>) => list.map(([x, y, a]) => `${x.toFixed(6)} ${y.toFixed(6)} ${a}`).sort();

for (const [name, make] of Object.entries({ smdBelow, thtBelow, twoSidedPour, byHandBelow })) {
  test(`${name}, Gerbers: each pad is on the copper and mask layers its side gives it, and the bottom has its own silkscreen`, () => {
    const f = fab(make());
    const { board: b, routing } = f;
    const want = (layer: number, grow = 0) => b.pads.filter((p) => padLayers(p).includes(layer)).map((p): [number, number, string] => [exportX(b, p.x), exportY(b, p.y), aperture(p, grow)]);
    const vias = routing.vias.map((v): [number, number, string] => [exportX(b, v.x), exportY(b, v.y), `C,${String(v.d)}`]);
    for (const layer of [0, 1] as const) {
      assert.deepEqual(sorted(flashes(copperGerber(b, routing, layer))), sorted([...want(layer), ...vias]), `copper layer ${layer}`);
      assert.deepEqual(sorted(flashes(maskGerber(b, layer))), sorted(want(layer, 2 * MASK_EXPANSION)), `mask layer ${layer}`);
    }
    // The surface-mount pads of bottom parts are on the bottom files and not on the top ones, and the other way round.
    const below = b.pads.filter((p) => p.side === 'bottom' && !p.drill);
    const above = b.pads.filter((p) => p.side === 'top' && !p.drill);
    assert.ok(below.length > 0 && above.length > 0);
    assert.equal(want(1).length, b.pads.length - above.length);
    assert.equal(want(0).length, b.pads.length - below.length);

    const files = gerberFiles(b, routing, f.check, name, 'board');
    assert.deepEqual(files.map((x) => x.name), [
      'board-F_Cu.gtl', 'board-B_Cu.gbl', 'board-F_Mask.gts', 'board-B_Mask.gbs', 'board-F_Silkscreen.gto', 'board-B_Silkscreen.gbo',
      'board-Edge_Cuts.gm1', 'board-PTH.drl', 'board-NPTH.drl', 'README.txt',
    ]);
    assert.equal(GERBER_NAMES.bottomSilk, 'B_Silkscreen.gbo');
    const silk = files[5].text;
    assert.deepEqual(silk.split('\n').slice(0, 5), [
      'G04 Bottom silkscreen, seen from the top*', '%TF.GenerationSoftware,ZapLabs,Studio,P18*%', '%TF.SameCoordinates,Original*%', '%TF.FileFunction,Legend,Bot*%', '%TF.FilePolarity,Positive*%',
    ]);
    assert.equal(silk, silkGerber(b, 'bottom'));
    const bottom = silkOf(b, 'bottom');
    assert.equal(count(silk, /D01\*/g), bottom.lines.length);
    assert.equal(count(silk, /D03\*/g), bottom.dots.length);
    assert.equal(count(files[4].text, /D01\*/g), silkOf(b).lines.length);
    assert.equal(count(files[4].text, /D01\*/g) + count(silk, /D01\*/g), b.parts.reduce((n, p) => n + partSilk(b, p).lines.length, 0));
    // The first stroke of the first bottom part's designator, in the file: mirrored against what a top part would print.
    const first = b.parts.find((p) => p.side === 'bottom')!;
    const [x1, y1] = textStrokes(first.ref, first.x, first.box.minY - 0.45, 1, true)[0];
    assert.ok(silk.includes(`X${Math.round(exportX(b, x1) * 1e6)}Y${Math.round(exportY(b, y1) * 1e6)}D02*`));

    const readme = files[9].text;
    const refs = b.parts.filter((p) => p.side === 'bottom').map((p) => p.ref).sort((p, q) => p.localeCompare(q, 'en', { numeric: true }));
    assert.ok(readme.includes(`\n${refs.length} of the parts ${refs.length === 1 ? 'is' : 'are'} on the bottom side: ${refs.join(', ')}.\n`), readme);
    assert.ok(readme.includes('\n  B_Silkscreen.gbo bottom silkscreen: the same for the parts on the bottom\n'));
    assert.ok(readme.includes('The lettering of the bottom silkscreen is therefore mirrored in its file; it reads the right way round on the board turned over.'));
    assert.ok(readme.includes('\nNot in this package: solder paste for either side, a fabrication drawing.\n'));
    assert.ok(!/bottom silkscreen, a fabrication drawing/.test(readme));
  });
}

test('pick and place: the side of each part, and the rotation a KiCad position file would give it', () => {
  assert.deepEqual([0, 90, 180, 270].map((rot) => pnpRotation({ rot, side: 'top' })), [0, 90, 180, 270]);
  assert.deepEqual([0, 90, 180, 270].map((rot) => pnpRotation({ rot, side: 'bottom' })), [180, 270, 0, 90]);
  for (const make of [smdBelow, thtBelow, twoSidedPour]) {
    const { board: b } = fab(make());
    const rows = pnpCsv(b).trim().split('\n').slice(1).map((l) => l.split(','));
    assert.equal(rows.length, b.parts.length);
    for (const row of rows) {
      const p = b.parts.find((q) => q.ref === row[0])!;
      assert.equal(row[6], p.side);
      assert.equal(Number(row[5]), p.side === 'bottom' ? (p.rot + 180) % 360 : p.rot);
      // The frame is the top view for both sides: X is not negated for a bottom part.
      assert.equal(row[3], exportX(b, p.x).toFixed(3));
      assert.equal(row[4], exportY(b, p.y).toFixed(3));
    }
    assert.ok(rows.some((r) => r[6] === 'bottom' && r[7] === 'SMD') && rows.some((r) => r[6] === 'top'));
  }
  // That rotation, read the way KiCad places a flipped footprint (flipped top to bottom, then turned
  // counter-clockwise seen from the top), puts every pad where the board has it.
  const { board: b } = fab(thtBelow());
  for (const p of b.parts.filter((q) => q.side === 'bottom')) {
    const r = pnpRotation(p) * Math.PI / 180;
    const [cos, sin] = [Math.round(Math.cos(r)), Math.round(Math.sin(r))];
    p.fp.pads.forEach((pd, k) => {
      // Footprint axes are y down; flipping top to bottom negates y; the export frame is y up.
      const [fx, fy] = [pd.x, pd.y];
      const x = exportX(b, p.x) + fx * cos - fy * sin;
      const y = exportY(b, p.y) + fx * sin + fy * cos;
      near(x, exportX(b, b.pads[p.pads[k]].x), 1e-9);
      near(y, exportY(b, b.pads[p.pads[k]].y), 1e-9);
    });
  }
});

// A reader for exactly the XML the builder writes.
interface El { tag: string; at: Record<string, string>; kids: El[] }
function parse(text: string): El {
  const body = text.replace(/^<\?xml[^>]*\?>\n/, '');
  const root: El = { tag: '#', at: {}, kids: [] };
  const stack = [root];
  const tag = /<(\/)?([A-Za-z0-9_-]+)((?:\s+[A-Za-z0-9_:-]+="[^"<]*")*)\s*(\/)?>/g;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(body))) {
    if (m[1]) { stack.pop(); continue; }
    const el: El = { tag: m[2], at: {}, kids: [] };
    for (const a of m[3].matchAll(/([A-Za-z0-9_:-]+)="([^"]*)"/g)) el.at[a[1]] = a[2];
    stack[stack.length - 1].kids.push(el);
    if (!m[4]) stack.push(el);
  }
  return root.kids[0];
}
const kids = (el: El, tag: string) => el.kids.filter((k) => k.tag === tag);
const kid = (el: El, tag: string) => kids(el, tag)[0];
const all = (el: El, tag: string): El[] => el.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...all(k, tag)]);
const stepOf = (root: El) => kid(kid(kid(root, 'Ecad'), 'CadData'), 'Step');
const doc = (f: Fab, name = 'Test board') => ipc2581Of(f, { name, revision: 3, timestamp: STAMP });

for (const [name, make] of Object.entries({ smdBelow, thtBelow, twoSidedPour, byHandBelow })) {
  test(`${name}, IPC-2581: bottom parts are mirrored components on B_Cu whose package pins land on their pads`, () => {
    const f = fab(make());
    const { board: b } = f;
    const root = parse(doc(f, name));
    const step = stepOf(root);
    const layer = (ref: string) => kids(step, 'LayerFeature').find((l) => l.at.layerRef === ref)!;
    const packages = new Map(kids(step, 'Package').map((p) => [p.at.name, p]));
    const components = kids(step, 'Component');
    assert.deepEqual(components.map((c) => c.at.refDes), b.parts.map((p) => p.ref));
    const where = (ref: string) => new Map(all(layer(ref), 'Pad').filter((p) => kids(p, 'PinRef').length)
      .map((p) => [`${kid(p, 'PinRef').at.componentRef}.${kid(p, 'PinRef').at.pin}`, [Number(kid(p, 'Location').at.x), Number(kid(p, 'Location').at.y), p.at.padstackDefRef] as [number, number, string]]));
    const onTop = where('F_Cu');
    const onBottom = where('B_Cu');
    b.parts.forEach((part, i) => {
      const c = components[i];
      const bottom = part.side === 'bottom';
      assert.equal(c.at.layerRef, bottom ? 'B_Cu' : 'F_Cu');
      const xf = kid(c, 'Xform');
      assert.equal(xf?.at.mirror, bottom ? 'true' : undefined);
      const rot = Number(xf?.at.rotation || 0);
      assert.equal(rot, ipcRotation(part));
      assert.equal(rot, bottom ? (360 - part.rot) % 360 : part.rot);
      assert.equal(!!xf, bottom || part.rot !== 0);
      const cx = Number(kid(c, 'Location').at.x);
      const cy = Number(kid(c, 'Location').at.y);
      near(cx, exportX(b, part.x), 1e-6);
      near(cy, exportY(b, part.y), 1e-6);
      // A reader turns the package's pin counter-clockwise by the rotation, then, for a mirrored part, negates x.
      const cos = Math.round(Math.cos(rot * Math.PI / 180));
      const sin = Math.round(Math.sin(rot * Math.PI / 180));
      kids(packages.get(c.at.packageRef)!, 'Pin').forEach((pin, k) => {
        const px = Number(kid(pin, 'Location').at.x);
        const py = Number(kid(pin, 'Location').at.y);
        const tx = px * cos - py * sin;
        const ty = px * sin + py * cos;
        const pad = b.pads[part.pads[k]];
        near(cx + (bottom ? -tx : tx), exportX(b, pad.x), 1e-6);
        near(cy + ty, exportY(b, pad.y), 1e-6);
        // The pad itself is on the layers its side gives it, under a padstack that says so.
        const key = `${part.ref}.${pin.at.number}`;
        assert.equal(onTop.has(key), padLayers(pad).includes(0), `${key} on F_Cu`);
        assert.equal(onBottom.has(key), padLayers(pad).includes(1), `${key} on B_Cu`);
        const stack = (onTop.get(key) || onBottom.get(key))![2];
        assert.equal(/^SMD_BOTTOM_/.test(stack), bottom && !pad.drill, `${key}: ${stack}`);
      });
    });
    // Padstacks: a bottom surface-mount pad has a land on B_Cu and an opening on B_Mask, and nothing on the top.
    for (const s of kids(step, 'PadStackDef')) {
      const lands = kids(s, 'PadstackPadDef').map((l) => l.at.layerRef);
      if (/^SMD_BOTTOM_/.test(s.at.name)) assert.deepEqual(lands, ['B_Cu', 'B_Mask']);
      else if (/^SMD_/.test(s.at.name)) assert.deepEqual(lands, ['F_Cu', 'F_Mask']);
      else if (/^THT_/.test(s.at.name)) assert.deepEqual(lands, ['F_Cu', 'B_Cu', 'F_Mask', 'B_Mask']);
      else assert.deepEqual(lands, ['F_Cu', 'B_Cu']);
    }
    assert.ok(kids(step, 'PadStackDef').some((s) => /^SMD_BOTTOM_/.test(s.at.name)));
    // Mask openings follow the pads.
    for (const [ref, l] of [['F_Mask', 0], ['B_Mask', 1]] as Array<[string, number]>) {
      assert.equal(all(layer(ref), 'Pad').length, b.pads.filter((p) => padLayers(p).includes(l)).length, ref);
    }
    // The bottom silkscreen is a layer of its own, declared, referred to and holding the bottom parts' print.
    const names = kids(kid(root, 'Content'), 'LayerRef').map((l) => l.at.name);
    assert.deepEqual(names, ['F_Cu', 'Core', 'B_Cu', 'F_Mask', 'B_Mask', 'F_Silkscreen', 'B_Silkscreen', 'Drill']);
    const declared = kids(kid(kid(root, 'Ecad'), 'CadData'), 'Layer').find((l) => l.at.name === 'B_Silkscreen')!;
    assert.deepEqual([declared.at.layerFunction, declared.at.side, declared.at.polarity], ['SILKSCREEN', 'BOTTOM', 'POSITIVE']);
    const below = b.parts.filter((p) => p.side === 'bottom');
    assert.deepEqual(kids(layer('B_Silkscreen'), 'Set').map((s) => s.at.componentRef), below.map((p) => p.ref));
    assert.deepEqual(kids(layer('F_Silkscreen'), 'Set').map((s) => s.at.componentRef), b.parts.filter((p) => p.side !== 'bottom').map((p) => p.ref));
    assert.equal(all(layer('B_Silkscreen'), 'Line').length, silkOf(b, 'bottom').lines.length);
    // The BOM says which side each designator is on.
    const refDes = all(kid(root, 'Bom'), 'RefDes');
    assert.equal(refDes.length, b.parts.length);
    for (const r of refDes) assert.equal(r.at.layerRef, b.parts.find((p) => p.ref === r.at.name)!.side === 'bottom' ? 'B_Cu' : 'F_Cu');
  });
}

const XSD = process.env.IPC2581_XSD || '/tmp/ipc2581/IPC-2581C.xsd';
const XMLLINT = ['/usr/bin/xmllint', 'xmllint'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
const schemaSkip = !XMLLINT ? 'xmllint is not installed' : !fs.existsSync(XSD) ? `the IPC-2581 revision C schema is not at ${XSD}` : false;

test('schema: every board with a bottom part validates against IPC-2581C.xsd', { skip: schemaSkip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-sides-test-'));
  try {
    for (const [name, make] of Object.entries(P25_FIXTURES)) {
      const file = path.join(dir, `${name}.xml`);
      fs.writeFileSync(file, doc(fab(make()), name));
      const run = spawnSync(XMLLINT!, ['--noout', '--schema', XSD, file], { encoding: 'utf8' });
      assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('solids: a bottom part hangs below the board, the same body the other way up', () => {
  const f = fab(thtBelow());
  const { board: b } = f;
  const solids = solidsOf(b);
  const twin = solidsOf(board(dipTimer()));
  assert.equal(solids.length, twin.length);
  let below = 0;
  for (const s of solids.slice(1)) {
    const part = b.parts.find((p) => p.ref === s.name)!;
    if (part.side === 'bottom') {
      below += 1;
      assert.deepEqual([s.z0, s.z1], [-part.body.height, 0]);
    } else assert.deepEqual([s.z0, s.z1], [b.thickness, b.thickness + part.body.height]);
    // A closed, outward-facing mesh of the body's own volume, whichever way it points.
    near(meshVolume(meshOf(s)), volumeOf(s, FACETS), 1e-6);
    assert.ok(volumeOf(s) > 0);
    near(volumeOf(s), volumeOf(twin.find((t) => t.name === s.name)!), 1e-9);
  }
  assert.equal(below, 4);
  assert.deepEqual([solids[0].z0, solids[0].z1], [0, b.thickness]);
  const zs = solids.flatMap((s) => [s.z0, s.z1]);
  assert.equal(Math.min(...zs), -19);                                  // the TO-220 hangs 19 mm below
  assert.ok(boardStl(b).length > 84 && boardStep(b, 'tht').includes("MANIFOLD_SOLID_BREP('Q2'"));
});

test('the checklist says which parts are below, and names the side of parts that overlap on a two-sided board', () => {
  const f = fab(thtBelow());
  const row = fabChecklist(f).find((c) => c.key === 'sides')!;
  assert.equal(row.level, 'ok');
  assert.equal(row.text, '4 parts are on the bottom side: Q1, Q2, R1, U1. They are mirrored in every file, printed on the bottom silkscreen and marked bottom in the pick & place file; 3 of them are through-hole and soldered from the top');
  assert.equal(fabChecklist(fab(smdBelow())).find((c) => c.key === 'sides')!.text, '3 parts are on the bottom side: C2, D1, U1. They are mirrored in every file, printed on the bottom silkscreen and marked bottom in the pick & place file');
  assert.equal(fabChecklist(fab(dipTimer())).find((c) => c.key === 'sides'), undefined);
  const clash = fab(at(thtBelow(), { r3: { x: 42.51, y: 5.33 } }));        // a chip resistor on the top, on a lead of R1 below
  assert.deepEqual(clash.board.overlaps, [['R1', 'R3']]);
  assert.equal(fabChecklist(clash).find((c) => c.key === 'overlaps')!.text,
    'R1 (bottom) and R3 (top) overlap on the PCB: move them apart on the PCB tab. Parts on opposite sides may share board, but not where a through-hole pad of one lies under the other');
  const one = fab(at(blink(), { r1: { side: 'bottom' } }));
  assert.match(fabChecklist(one).find((c) => c.key === 'sides')!.text, /^1 part is on the bottom side: R1\. It is mirrored in every file/);
});

// ── boards with no bottom part are what they were ────────────────────────────

// SHA-256 (first 20 hex digits) over the Gerber zip, the pick and place file,
// the STL, the STEP file, the IPC-2581 file and the checklist rows of each
// shared test board, taken from the code as it stood before parts had sides.
// dipTimer and dipTimerPour carry transistors, which are numbered Q and no
// longer U: they are pinned with those designators, and with the U numbers
// they give the digests of before, so nothing else in their files moved.
const BEFORE_SIDES: Record<string, string> = JSON.parse(fs.readFileSync(new URL('./fab-digests.json', import.meta.url), 'utf8'));

function digest(d: Design, name: string): string {
  const f = fab(d);
  const h = createHash('sha256');
  h.update(gerberZip(f, name));
  h.update(pnpCsv(f.board));
  h.update(boardStl(f.board));
  h.update(boardStep(f.board, name));
  h.update(boardIpc2581(f, name, 3, STAMP));
  h.update(JSON.stringify(fabChecklist(f)));
  return h.digest('hex').slice(0, 20);
}

test('a board with every part on the top exports the bytes it exported before parts had sides', () => {
  const boards = { ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES, ...P23_FIXTURES, ...P24_FIXTURES };
  assert.deepEqual(Object.keys(boards).sort(), Object.keys(BEFORE_SIDES).sort());
  assert.equal(Object.keys(boards).length, 29);
  for (const [name, make] of Object.entries(boards)) assert.equal(digest(make(), name), BEFORE_SIDES[name], name);
  // Stating the top side, or anything that is not "bottom", changes no byte either.
  const stated = at(mixed(), Object.fromEntries(listComps(mixed()).map((c, i) => [c.id, { side: i % 2 ? 'top' : 'front' }])));
  assert.equal(digest(stated, 'mixed'), BEFORE_SIDES.mixed);
  // A bottom part does change them.
  assert.notEqual(digest(at(mixed(), { r1: { side: 'bottom' } }), 'mixed'), BEFORE_SIDES.mixed);
  // Nine entries in the package, and no word of sides, as before.
  const f = fab(mixed());
  const files = gerberFiles(f.board, f.routing, f.check, 'mixed', 'mixed');
  assert.equal(files.length, 9);
  assert.ok(!files.some((x) => /B_Silkscreen/.test(x.name)));
  assert.ok(files[8].text.includes('\nNot in this package: solder paste, bottom silkscreen, a fabrication drawing.\n'));
  assert.ok(!doc(f).includes('B_Silkscreen') && !doc(f).includes('mirror'));
  assert.ok(pnpCsv(f.board).trim().split('\n').slice(1).every((l) => l.split(',')[6] === 'top'));
});
