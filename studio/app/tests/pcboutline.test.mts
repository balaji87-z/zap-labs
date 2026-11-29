// Outlines and mounting holes the user set (P26): the board model, the
// router, the pour and the copper check on a rectangle of a set size, a
// rounded rectangle, a circle and an L-shaped polygon. The check measures
// copper against the true lines and arcs with its own code; here its answers
// are compared with outline.ts, which the router and the pour use, and with
// distances worked out by hand.
// Run: node --test studio/app/tests/pcboutline.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf, cornerInset, defaultHoles, partAreas, placeInside, COURTYARD, MOUNT_HOLE_D, MOUNT_HOLE_INSET } from '../src/canvas/pcb.ts';
import type { Board } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { checkBoard, edgeFault, edgeGauge, edgeInset } from '../src/canvas/pcbcheck.ts';
import { EDGE_KEEPOUT } from '../src/canvas/pcbroute.ts';
import { drawnFault } from '../src/canvas/pcbmanual.ts';
import { boxInset, insetAt, segInset, shapeOf } from '../src/canvas/outline.ts';
import type { StoredOutline } from '../src/canvas/outline.ts';
import { P26_FIXTURES, blink, mixed, twoSidedPour } from './fab-fixtures.mts';

const board = (d: Design) => boardOf(d, refdesMap(listComps(d)));
const fab = (d: Design) => fabOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const withFab = (d: Design, more: Record<string, unknown>): Design => ({ ...d, fab: { ...((d as { fab?: object }).fab || {}), ...more } } as Design);
const SHAPED = ['shapedRect', 'shapedRound', 'shapedCircle', 'shapedEll', 'shapedEllRound'];

// ── the model ─────────────────────────────────────────────────────────────────

test('no stored outline: the automatic rectangle, as a shape of four straight edges round the same box, with its four corner holes', () => {
  for (const make of [blink, mixed, twoSidedPour]) {
    const b = board(make());
    assert.equal(b.shape.kind, 'auto');
    assert.equal(b.shape.plain, true);
    assert.equal(b.shape.box, b.outline);
    assert.deepEqual(b.shape.edges.map((e) => [e.t, e.x0, e.y0, e.x1, e.y1]), [
      ['line', b.outline.minX, b.outline.minY, b.outline.maxX, b.outline.minY],
      ['line', b.outline.maxX, b.outline.minY, b.outline.maxX, b.outline.maxY],
      ['line', b.outline.maxX, b.outline.maxY, b.outline.minX, b.outline.maxY],
      ['line', b.outline.minX, b.outline.maxY, b.outline.minX, b.outline.minY],
    ]);
    assert.equal(b.outlineRefused, '');
    assert.deepEqual(b.overEdge, []);
    assert.deepEqual(b.noRoom, []);
    assert.equal(b.holes.length, 4);
    assert.ok(b.holes.every((h) => h.d === MOUNT_HOLE_D));
    near(b.holes[0].x - b.outline.minX, MOUNT_HOLE_INSET);
  }
});

test('a set rectangle the size of the automatic one, with the parts kept where they are, is the same board: the same holes, the same copper, track for track', () => {
  for (const make of [blink, mixed, twoSidedPour]) {
    const auto = fab(make());
    const o = auto.board.outline;
    // A set outline places parts that have no stored place itself, so the places are stored first, as the PCB tab does.
    const pcb = Object.fromEntries(auto.board.parts.map((p) => [p.id, { x: p.x, y: p.y, rot: p.rot, ...(p.side === 'bottom' ? { side: 'bottom' } : {}) }]));
    const set = fab(withFab({ ...make(), pcb } as Design, { outline: { kind: 'rect', x: o.minX, y: o.minY, w: o.maxX - o.minX, h: o.maxY - o.minY } }));
    assert.equal(set.board.shape.kind, 'rect');
    assert.equal(set.board.shape.plain, true);
    for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) near(set.board.outline[k], o[k], 1e-9);
    set.board.holes.forEach((h, i) => { near(h.x, auto.board.holes[i].x, 1e-9); near(h.y, auto.board.holes[i].y, 1e-9); });
    assert.equal(set.routing.tracks.length, auto.routing.tracks.length);
    assert.equal(set.routing.routed, auto.routing.routed);
    assert.equal(set.check.ok, auto.check.ok);
    set.routing.tracks.forEach((t, i) => t.pts.forEach((q, k) => { near(q.x, auto.routing.tracks[i].pts[k].x, 1e-9); near(q.y, auto.routing.tracks[i].pts[k].y, 1e-9); }));
    assert.equal(set.routing.vias.length, auto.routing.vias.length);
    assert.deepEqual(set.routing.pours?.map((q) => q.rects.length), auto.routing.pours?.map((q) => q.rects.length));
  }
});

test('each kind of outline becomes the board\'s shape, and its bounding box the frame of the exports', () => {
  const rect = board(P26_FIXTURES.shapedRect());
  assert.deepEqual(rect.outline, { minX: -3, minY: -4, maxX: 73.5, maxY: 34 });
  assert.equal(rect.shape.kind, 'rect');
  assert.equal(rect.shape.plain, true);
  assert.equal(rect.shape.area, 76.5 * 38);
  assert.deepEqual(rect.holes, [{ x: 9, y: 19.5, d: 3.2 }, { x: 62, y: 20, d: 2.2 }, { x: 43, y: 31, d: 4.3 }]);

  const round = board(P26_FIXTURES.shapedRound());
  assert.deepEqual(round.outline, { minX: -4, minY: -4, maxX: 46, maxY: 22 });
  assert.equal(round.shape.plain, false);
  near(round.shape.area, 50 * 26 - (4 - Math.PI) * 25);
  assert.equal(round.shape.edges.filter((e) => e.t === 'arc').length, 4);

  const circle = board(P26_FIXTURES.shapedCircle());
  for (const [k, v] of Object.entries({ minX: -3, minY: -16.3, maxX: 45, maxY: 31.7 })) near(circle.outline[k as 'minX'], v);
  near(circle.shape.area, Math.PI * 24 * 24);

  const ell = board(P26_FIXTURES.shapedEll());
  assert.deepEqual(ell.outline, { minX: -3, minY: -4, maxX: 74, maxY: 34 });
  assert.equal(ell.shape.area, 77 * 38 - 18 * 11.5);
  assert.deepEqual(ell.holes, []);
  const ellRound = board(P26_FIXTURES.shapedEllRound());
  near(ellRound.shape.area, 77 * 38 - 18 * 11.5 - 4 * (1 - Math.PI / 4) * 9);
  assert.equal(ellRound.holes.length, 2);
  for (const name of SHAPED) {
    const b = board(P26_FIXTURES[name]());
    assert.equal(b.outlineRefused, '', name);
    assert.deepEqual(b.overEdge, [], name);
    assert.deepEqual(b.noRoom, [], name);
    // Every part is where the design stores it: a set outline moves nothing.
    const stored = (P26_FIXTURES[name]() as unknown as { pcb: Record<string, { x: number; y: number }> }).pcb;
    for (const p of b.parts) assert.deepEqual([p.x, p.y], [stored[p.id].x, stored[p.id].y], `${name} ${p.ref}`);
  }
});

test('holes: a rectangle with no list gets four at its corners, pulled in past a corner radius; any other shape gets none; a list is used as it stands; an empty list is no holes', () => {
  assert.equal(cornerInset(0), 3.5);
  assert.equal(cornerInset(3.5), 3.5);
  near(cornerInset(5), 5 * (1 - Math.SQRT1_2) + 3.5 * Math.SQRT1_2);
  const round = board(P26_FIXTURES.shapedRound());
  assert.equal(round.holes.length, 4);
  for (const h of round.holes) {
    assert.equal(h.d, MOUNT_HOLE_D);
    // As far from the corner's arc as a hole of the automatic board is from a straight edge.
    near(insetAt(round.shape, h.x, h.y), MOUNT_HOLE_INSET, 1e-9);
  }
  assert.deepEqual(defaultHoles({ kind: 'circle', cx: 0, cy: 0, d: 50 }), []);
  assert.deepEqual(defaultHoles({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] }), []);
  // Too small for four holes a millimetre apart: none.
  assert.deepEqual(defaultHoles({ kind: 'rect', x: 0, y: 0, w: 11, h: 40 }), []);
  assert.equal(defaultHoles({ kind: 'rect', x: 0, y: 0, w: 11.2, h: 40 }).length, 4);
  assert.deepEqual(board(withFab(P26_FIXTURES.shapedRound(), { holes: [] })).holes, []);
  // A list on the automatic rectangle is used too.
  const listed = board(withFab(blink(), { holes: [{ x: 1, y: 2, d: 2.5 }] }));
  assert.equal(listed.shape.kind, 'auto');
  assert.deepEqual(listed.holes, [{ x: 1, y: 2, d: 2.5 }]);
});

test('an outline that cannot be a board is not used: the board is the automatic one, and says why', () => {
  const bowTie = { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 30 }, { x: 40, y: 30 }] };
  for (const [stored, why] of [[bowTie, /crosses itself/], [{ kind: 'rect', x: 0, y: 0, w: 40, h: 1 }, /the height is 1 mm/], [{ kind: 'star' }, /not a rectangle, a circle or a polygon/]] as Array<[unknown, RegExp]>) {
    const b = board(withFab(twoSidedPour(), { outline: stored }));
    const auto = board(twoSidedPour());
    assert.match(b.outlineRefused, why);
    assert.equal(b.shape.kind, 'auto');
    assert.deepEqual(b.outline, auto.outline);
    assert.deepEqual(b.holes, auto.holes);
    assert.deepEqual(b.overEdge, []);
  }
});

test('a part that reaches the edge of a set outline, or lies beyond it, is named and left where it is; the copper check then fails on its pads', () => {
  const over = fab(P26_FIXTURES.overEdge());
  assert.deepEqual(over.board.overEdge, [{ ref: 'D2', how: 'across' }]);
  const d2 = over.board.parts.find((p) => p.ref === 'D2')!;
  assert.deepEqual([d2.x, d2.y], [64.29, 12.79]);
  assert.equal(over.check.ok, false);
  assert.ok(over.check.violations.some((v) => v.kind === 'edge' && /^D2 pad 2 lies outside the board edge; copper must stay 0\.5 mm inside/.test(v.text)), over.check.violations.map((v) => v.text).join('\n'));
  // Its other pad is on the board, so the part is across the edge, not outside it.
  assert.ok(!over.check.violations.some((v) => /^D2 pad 1 /.test(v.text)));

  // Narrower still: D2 is wholly outside, and U2 across.
  const out = board(withFab(twoSidedPour(), { outline: { kind: 'rect', x: -3, y: -4, w: 58, h: 38 }, holes: [] }));
  assert.deepEqual(out.overEdge, [{ ref: 'U2', how: 'across' }, { ref: 'D2', how: 'outside' }].sort((a, b) => out.parts.findIndex((p) => p.ref === a.ref) - out.parts.findIndex((p) => p.ref === b.ref)));

  // Measured on pads and body: a courtyard may hang over the edge by its margin.
  const v1 = over.board.parts.find((p) => p.ref === 'V1')!;
  const tight = (gap: number) => board(withFab(twoSidedPour(), { outline: { kind: 'rect', x: v1.box.minX + COURTYARD - gap, y: -4, w: 80, h: 40 }, holes: [] })).overEdge.map((e) => e.ref);
  assert.deepEqual(tight(0.01), []);
  assert.deepEqual(tight(-0.01), ['V1', 'C3']);          // both start at that x
  // A circle: a part in the corner of the box round it is off the board.
  const circle = board(withFab(twoSidedPour(), { outline: { kind: 'circle', cx: 35, cy: 15, d: 70 }, holes: [] }));
  assert.deepEqual(circle.overEdge.map((e) => `${e.ref} ${e.how}`), ['V1 across', 'D2 across', 'C3 across']);
});

test('parts with no stored place are put on a set outline where there is room, clear of the edge, the holes and each other; those with none are put beside it and named', () => {
  const shapes: Array<[string, StoredOutline, number]> = [
    ['rect', { kind: 'rect', x: 0, y: 0, w: 90, h: 60 }, 0],
    ['rounded', { kind: 'rect', x: -20, y: 10, w: 80, h: 70, r: 12 }, 0],
    ['circle', { kind: 'circle', cx: 10, cy: 10, d: 110 }, 0],
    ['L', { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 110, y: 40 }, { x: 110, y: 80 }, { x: 0, y: 80 }] }, 0],
    ['small', { kind: 'rect', x: 0, y: 0, w: 40, h: 30 }, 1],
  ];
  for (const [name, outline, left] of shapes) {
    const f = fab(withFab(mixed(), { outline }));
    const b = f.board;
    assert.equal(b.noRoom.length, left, `${name}: ${b.noRoom}`);
    const on = b.parts.filter((p) => !b.noRoom.includes(p.ref));
    assert.equal(on.length, 14 - left);
    for (const p of on) {
      assert.equal(p.auto, true);
      assert.ok(boxInset(b.shape, p.box) >= 1 - 1e-9, `${name} ${p.ref}: ${boxInset(b.shape, p.box)} mm inside`);
      near(p.x * 2, Math.round(p.x * 2), 1e-9);
      for (const h of b.holes) assert.ok(Math.hypot(Math.max(p.box.minX - h.x, 0, h.x - p.box.maxX), Math.max(p.box.minY - h.y, 0, h.y - p.box.maxY)) >= h.d / 2 + 1 - 1e-9, `${name} ${p.ref} against a hole`);
      for (const q of on) if (q !== p) assert.ok(Math.max(p.box.minX - q.box.maxX, q.box.minX - p.box.maxX, p.box.minY - q.box.maxY, q.box.minY - p.box.maxY) >= 1 - 1e-9, `${name}: ${p.ref} and ${q.ref}`);
    }
    assert.deepEqual(b.overEdge.map((e) => e.ref), b.noRoom, name);
    assert.deepEqual(b.overlaps, [], name);
    if (!left) {
      assert.equal(f.check.ok, true, `${name}: ${f.check.violations.map((v) => v.text).join('; ')}`);
      assert.ok(f.routing.routed >= f.routing.connections - 1, `${name}: ${f.routing.routed} of ${f.routing.connections}`);
    } else {
      // The parts beside the board fail the check by name, which refuses the copper files.
      assert.equal(f.check.ok, false);
      assert.ok(f.check.violations.some((v) => v.kind === 'edge' && /lies outside the board edge/.test(v.text)));
      for (const p of b.parts.filter((q) => b.noRoom.includes(q.ref))) assert.ok(p.box.minY > b.outline.maxY, `${p.ref} is below the board`);
    }
    // The same design gives the same places.
    assert.deepEqual(board(withFab(mixed(), { outline })).parts.map((p) => [p.x, p.y]), b.parts.map((p) => [p.x, p.y]));
  }
  // A stored place is kept, and the others are put round it.
  const some = board(withFab({ ...mixed(), pcb: { u1: { x: 45, y: 30 } } } as Design, { outline: shapes[0][1] }));
  const u1 = some.parts.find((p) => p.id === 'u1')!;
  assert.deepEqual([u1.x, u1.y, u1.auto], [45, 30, false]);
  assert.deepEqual(some.overlaps, []);
  assert.deepEqual(some.noRoom, []);
  // placeInside by itself: a part larger than the board finds no place.
  const shape = shapeOf({ kind: 'circle', cx: 0, cy: 0, d: 20 });
  const placed = placeInside(shape, [], [{ id: 'a', w: 6, h: 4 }, { id: 'b', w: 30, h: 4 }, { id: 'c', w: 6, h: 4 }], []);
  assert.deepEqual([...placed.at.keys()], ['a', 'c']);
  assert.deepEqual(placed.left.map((s) => s.id), ['b']);
});

// ── the copper check against the true edge ────────────────────────────────────

test('the check measures a circle, a stroke and a rectangle of copper against lines and arcs, each to a distance worked out by hand', () => {
  const gauge = (o: StoredOutline) => edgeGauge({ shape: shapeOf(o) });
  const circle = gauge({ kind: 'circle', cx: 0, cy: 0, d: 40 });
  near(edgeInset(circle, { t: 'c', x: 0, y: 0, r: 1 }), 19);
  near(edgeInset(circle, { t: 'c', x: 12, y: 9, r: 2 }), 3);                      // 15 from the centre
  near(edgeInset(circle, { t: 'c', x: -12, y: -16, r: 0.5 }), 0);                 // its centre is on the edge
  near(edgeInset(circle, { t: 'c', x: 0, y: 19.8, r: 0.5 }), 0);                  // across the edge
  near(edgeInset(circle, { t: 'c', x: 0, y: -23, r: 0.5 }), -2.5);                // outside
  // A stroke along a chord: its ends are nearest the edge, its middle furthest.
  near(edgeInset(circle, { t: 's', ax: -12, ay: 9, bx: 12, by: 9, r: 0.125 }), 5 - 0.125);
  // A rectangle: its corner is nearest.
  near(edgeInset(circle, { t: 'r', x0: 2, y0: 3, x1: 9, y1: 12 }), 5);
  near(edgeInset(circle, { t: 'r', x0: 2, y0: 3, x1: 9, y1: 12, k: 1 }), 20 - Math.hypot(8, 11) - 1);
  near(edgeInset(circle, { t: 'r', x0: -30, y0: -1, x1: 30, y1: 1 }), 0);         // cut by the edge twice, both centre and corners clear of it
  near(edgeInset(circle, { t: 'r', x0: -30, y0: -30, x1: 30, y1: 30 }), 0);       // the board lies inside it

  // The inside corner of an L, at (30, 15): a point for copper beside it.
  const ell = gauge({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 15 }, { x: 50, y: 15 }, { x: 50, y: 40 }, { x: 0, y: 40 }] });
  near(edgeInset(ell, { t: 'c', x: 27, y: 19, r: 1 }), 4);
  near(edgeInset(ell, { t: 's', ax: 26, ay: 15, bx: 30, by: 19, r: 0.25 }), 2 * Math.SQRT2 - 0.25);   // passes the corner in its middle
  near(edgeInset(ell, { t: 's', ax: 20, ay: 5, bx: 40, by: 25, r: 0.25 }), 0);                          // cuts the corner off
  near(edgeInset(ell, { t: 'c', x: 40, y: 7, r: 1 }), -7);                                              // in the cut-away corner
  near(edgeInset(ell, { t: 'r', x0: 31, y0: 16, x1: 35, y1: 20 }), 1);

  // The same corner rounded to 3 mm: an arc about (33, 12) that bulges into the board.
  const round = gauge({ kind: 'polygon', r: 3, pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 15 }, { x: 50, y: 15 }, { x: 50, y: 40 }, { x: 0, y: 40 }] });
  near(edgeInset(round, { t: 'c', x: 29, y: 16, r: 0.5 }), 4 * Math.SQRT2 - 3 - 0.5);
  near(edgeInset(round, { t: 's', ax: 26, ay: 15, bx: 30, by: 19, r: 0.25 }), 5 * Math.SQRT1_2 * 2 - 3 - 0.25 - 0);
  near(edgeInset(round, { t: 'c', x: 32, y: 13, r: 0.25 }), -(3 - Math.SQRT2) + 0.25);                // inside the arc's circle: off the board
  // And an outside corner rounded: copper in what the arc cut off is off the board.
  near(edgeInset(round, { t: 'c', x: 0.5, y: 0.5, r: 0.2 }), -(2.5 * Math.SQRT2 - 3) + 0.2);
  near(edgeInset(round, { t: 'c', x: 3, y: 3, r: 1 }), 2);

  assert.equal(edgeFault(0.3, 0.5), 'is 0.3 mm from the board edge; copper must stay 0.5 mm inside');
  assert.equal(edgeFault(0, 0.5), 'crosses the board edge; copper must stay 0.5 mm inside');
  assert.equal(edgeFault(-2, 0.5), 'lies outside the board edge; copper must stay 0.5 mm inside');
});

test('the check and outline.ts, which share no measuring code, agree on 2,000 random pieces of copper a shape', () => {
  let s = 12345;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (const name of SHAPED) {
    const b = board(P26_FIXTURES[name]());
    const gauge = edgeGauge(b);
    const o = b.outline;
    let inside = 0;
    let across = 0;
    for (let k = 0; k < 2000; k++) {
      const x = o.minX - 2 + rand() * (o.maxX - o.minX + 4);
      const y = o.minY - 2 + rand() * (o.maxY - o.minY + 4);
      const r = 0.1 + rand();
      const got = edgeInset(gauge, { t: 'c', x, y, r });
      const d = insetAt(b.shape, x, y);
      const want = Math.abs(d) <= r ? 0 : d > 0 ? d - r : d + r;
      near(got, want, 1e-9);
      const bx = x + (rand() - 0.5) * 8;
      const by = y + (rand() - 0.5) * 8;
      const stroke = edgeInset(gauge, { t: 's', ax: x, ay: y, bx, by, r });
      const seg = segInset(b.shape, x, y, bx, by);
      near(stroke, Math.abs(seg) <= r ? 0 : seg > 0 ? seg - r : seg + r, 1e-9);
      const box = { minX: Math.min(x, bx), minY: Math.min(y, by), maxX: Math.max(x, bx) + 0.1, maxY: Math.max(y, by) + 0.1 };
      near(edgeInset(gauge, { t: 'r', x0: box.minX, y0: box.minY, x1: box.maxX, y1: box.maxY }), boxInset(b.shape, box), 1e-9);
      if (got > 0) inside += 1;
      if (stroke === 0) across += 1;
    }
    assert.ok(inside > 600 && across > 30, `${name}: ${inside} inside, ${across} across`);
  }
});

test('copper nudged across the keep-out of each kind of edge is reported with its distance; on the edge and beyond it, in words', () => {
  // A track laid 0.625 mm inside the edge is exactly at the rule; 0.05 mm nearer it is reported.
  const cases: Array<[string, (b: Board) => Array<[{ x: number; y: number }, { x: number; y: number }, string | null]>]> = [
    ['shapedRect', (b) => [
      [{ x: 10, y: b.outline.maxY - 0.625 }, { x: 20, y: b.outline.maxY - 0.625 }, null],
      [{ x: 10, y: b.outline.maxY - 0.575 }, { x: 20, y: b.outline.maxY - 0.575 }, 'is 0.45 mm from the board edge'],
      [{ x: 10, y: b.outline.maxY - 0.1 }, { x: 20, y: b.outline.maxY - 0.1 }, 'crosses the board edge'],
      [{ x: 10, y: b.outline.maxY + 1 }, { x: 20, y: b.outline.maxY + 1 }, 'lies outside the board edge'],
    ]],
    // The corner arc of the rounded rectangle is 5 mm round (41, 1).
    ['shapedRound', () => {
      // A track that runs out along the radius: its end is the nearest point, rad from the centre.
      const radial = (rad: number): [{ x: number; y: number }, { x: number; y: number }] =>
        [{ x: 41 + rad * Math.SQRT1_2, y: 1 - rad * Math.SQRT1_2 }, { x: 41 + (rad - 2) * Math.SQRT1_2, y: 1 - (rad - 2) * Math.SQRT1_2 }];
      return [[...radial(4.375), null], [...radial(4.425), 'is 0.45 mm from the board edge'], [...radial(5), 'crosses the board edge']];
    }],
    ['shapedCircle', () => [
      [{ x: 21, y: 7.7 + 23.375 }, { x: 21, y: 7.7 + 20 }, null],
      [{ x: 21, y: 7.7 + 23.425 }, { x: 21, y: 7.7 + 20 }, 'is 0.45 mm from the board edge'],
      [{ x: 21 + 26, y: 7.7 }, { x: 21 + 27, y: 7.7 }, 'lies outside the board edge'],
    ]],
    // The inside corner of the L is at (56, 7.5).
    ['shapedEll', () => [
      [{ x: 55.375, y: 5 }, { x: 55.375, y: 7 }, null],
      [{ x: 55.425, y: 5 }, { x: 55.425, y: 7 }, 'is 0.45 mm from the board edge'],
      [{ x: 56 - 0.625 * Math.SQRT1_2 - 1, y: 7.5 + 0.625 * Math.SQRT1_2 - 1 }, { x: 56 - 0.625 * Math.SQRT1_2 + 1, y: 7.5 + 0.625 * Math.SQRT1_2 + 1 }, null],
      [{ x: 56 - 0.575 * Math.SQRT1_2 - 1, y: 7.5 + 0.575 * Math.SQRT1_2 - 1 }, { x: 56 - 0.575 * Math.SQRT1_2 + 1, y: 7.5 + 0.575 * Math.SQRT1_2 + 1 }, 'is 0.45 mm from the board edge'],
      [{ x: 60, y: 5 }, { x: 62, y: 5 }, 'lies outside the board edge'],
    ]],
    // Rounded, that corner is an arc of 3 mm about (59, 4.5).
    ['shapedEllRound', () => {
      const tangent = (rad: number): [{ x: number; y: number }, { x: number; y: number }] => {
        const m = { x: 59 - rad * Math.SQRT1_2, y: 4.5 + rad * Math.SQRT1_2 };
        return [{ x: m.x - 1, y: m.y - 1 }, { x: m.x + 1, y: m.y + 1 }];
      };
      return [[...tangent(3.625), null], [...tangent(3.575), 'is 0.45 mm from the board edge'], [...tangent(2.9), 'crosses the board edge']];
    }],
  ];
  for (const [name, make] of cases) {
    const f = fab(P26_FIXTURES[name]());
    assert.equal(f.check.ok, true, name);
    const net = f.board.nets.findIndex((n) => n.name === 'GND');
    for (const [a, b, want] of make(f.board)) {
      const routing = { ...f.routing, pours: undefined, tracks: [...f.routing.tracks, { net, layer: 0 as const, width: 0.25, pts: [a, b] }] };
      const edge = checkBoard(f.board, routing).violations.filter((v) => v.kind === 'edge').map((v) => v.text);
      if (want === null) assert.deepEqual(edge, [], `${name}: a track at the rule`);
      else {
        assert.equal(edge.length, 1, `${name}: ${want}: ${edge}`);
        assert.ok(edge[0].startsWith(`GND track ${want}; copper must stay 0.5 mm inside (near x `), `${name}: ${edge[0]}`);
      }
      // A piece being drawn on the PCB tab is told the same, in the same words.
      const said = drawnFault(f.board, f.routing.rules, { tracks: [], vias: [] }, { net, layers: [0], a, b, width: 0.25 });
      if (want !== null && !/pad|track|via|hole/.test(said)) assert.equal(said, `${want}; copper must stay 0.5 mm inside`, name);
      if (want === null) assert.doesNotMatch(said, /board edge/, name);
    }
  }
});

test('a mounting hole needs board all round it: one near the edge, across it or off the board fails the check', () => {
  const f = fab(P26_FIXTURES.shapedCircle());
  const holes = (list: Array<{ x: number; y: number; d: number }>) => checkBoard({ ...f.board, holes: list }, { ...f.routing, pours: undefined }).violations.filter((v) => v.kind === 'drill').map((v) => v.text);
  // The circle is 24 mm round (21, 7.7); a 3.2 mm hole with its centre 22.15 mm out has 0.25 mm of board left.
  assert.deepEqual(holes([{ x: 21, y: 7.7 - 22.15, d: 3.2 }]), []);
  assert.deepEqual(holes([{ x: 21, y: 7.7 - 22.2, d: 3.2 }]), ['the mounting hole at x 24, y 46.2 mm is 0.2 mm from the board edge; a hole needs 0.25 mm of board round it']);
  assert.match(holes([{ x: 21, y: 7.7 - 23.5, d: 3.2 }])[0], /crosses the board edge; a hole needs 0\.25 mm of board round it/);
  assert.match(holes([{ x: 21, y: 7.7 - 30, d: 3.2 }])[0], /lies outside the board edge/);
  for (const name of SHAPED) assert.deepEqual(checkBoard(fab(P26_FIXTURES[name]()).board, fab(P26_FIXTURES[name]()).routing).violations, [], name);
});

// ── the router and the pour ────────────────────────────────────────────────────

test('on every shape the board is routed whole, and every track, via and piece of pour is inside the true edge by the keep-out', () => {
  for (const name of SHAPED) {
    const f = fab(P26_FIXTURES[name]());
    const s = f.board.shape;
    assert.deepEqual(f.routing.unrouted, [], name);
    assert.equal(f.check.ok, true, `${name}: ${f.check.violations.map((v) => v.text).join('; ')}`);
    let nearest = Infinity;
    for (const t of f.routing.tracks) {
      for (let k = 1; k < t.pts.length; k++) nearest = Math.min(nearest, segInset(s, t.pts[k - 1].x, t.pts[k - 1].y, t.pts[k].x, t.pts[k].y) - t.width / 2);
    }
    for (const v of f.routing.vias) nearest = Math.min(nearest, insetAt(s, v.x, v.y) - v.d / 2);
    assert.ok(nearest >= EDGE_KEEPOUT - 1e-9, `${name}: copper ${nearest} mm from the edge`);
    const pour = f.routing.pours![0];
    assert.ok(pour.rects.length > 100, name);
    let pourNearest = Infinity;
    for (const r of pour.rects) pourNearest = Math.min(pourNearest, boxInset(s, { minX: r.x0, minY: r.y0, maxX: r.x1, maxY: r.y1 }));
    assert.ok(pourNearest >= EDGE_KEEPOUT - 1e-9 && pourNearest < EDGE_KEEPOUT + 0.3, `${name}: pour ${pourNearest} mm from the edge`);
    // The pour fills the shape: most of the board less the keep-out, the holes and the copper of other nets.
    assert.ok(pour.area > 0.7 * s.area && pour.area < s.area, `${name}: ${pour.area} of ${s.area} mm²`);
    for (const h of f.board.holes) {
      for (const r of pour.rects) assert.ok(Math.hypot(Math.max(r.x0 - h.x, 0, h.x - r.x1), Math.max(r.y0 - h.y, 0, h.y - r.y1)) >= h.d / 2 + 0.3 - 1e-9, `${name}: pour against a hole`);
    }
  }
});

test('the hand-drawn track beside the inside corner of the L is kept as drawn, 0.505 mm from the edge, and passes', () => {
  for (const name of ['shapedEll', 'shapedEllRound']) {
    const f = fab(P26_FIXTURES[name]());
    const drawn = f.routing.tracks.filter((t) => t.manual);
    assert.equal(drawn.length, 1, name);
    assert.deepEqual(drawn[0].pts.map((p) => [p.x, p.y]), [[15.4125, 12.79], [15.4125, 9.13], [16.4125, 8.13], [60, 8.13], [60, 11.5], [59.21, 12.79]]);
    assert.equal(f.routing.followed, undefined, `${name}: nothing had to be laid again`);
    const inset = Math.min(...drawn[0].pts.slice(1).map((p, k) => segInset(f.board.shape, drawn[0].pts[k].x, drawn[0].pts[k].y, p.x, p.y))) - 0.125;
    near(inset, 0.505, 1e-9);
    near(edgeInset(edgeGauge(f.board), { t: 's', ax: 16.4125, ay: 8.13, bx: 60, by: 8.13, r: 0.125 }), 0.505, 1e-9);
    // Drawn 0.01 mm nearer the edge it fails, by name.
    const d = structuredClone(P26_FIXTURES[name]()) as unknown as { fab: { tracks: Array<{ pts: Array<{ x: number; y: number }> }> } };
    d.fab.tracks[0].pts[2].y = 8.12;
    d.fab.tracks[0].pts[3].y = 8.12;
    const bad = fab(d as unknown as Design);
    assert.equal(bad.check.ok, false);
    assert.match(bad.check.violations[0].text, /^FILT hand-drawn track is 0\.495 mm from the board edge; copper must stay 0\.5 mm inside/);
  }
});

test('a rectangle given as a polygon is measured edge by edge instead of by its four limits, and is routed as completely', () => {
  for (const make of [mixed, twoSidedPour, blink]) {
    const auto = fab(make());
    const o = auto.board.outline;
    const pts = [{ x: o.minX, y: o.minY }, { x: o.maxX, y: o.minY }, { x: o.maxX, y: o.maxY }, { x: o.minX, y: o.maxY }];
    const pcb = Object.fromEntries(auto.board.parts.map((p) => [p.id, { x: p.x, y: p.y, rot: p.rot, ...(p.side === 'bottom' ? { side: 'bottom' } : {}) }]));
    const poly = fab(withFab({ ...make(), pcb } as Design, { outline: { kind: 'polygon', pts }, holes: auto.board.holes }));
    assert.equal(poly.board.shape.plain, false);
    assert.deepEqual(poly.board.outline, o);
    assert.equal(poly.routing.routed, auto.routing.routed);
    assert.equal(poly.check.ok, true);
    if (auto.routing.pours) assert.ok(Math.abs(poly.routing.pours![0].area - auto.routing.pours[0].area) < 0.01 * auto.routing.pours[0].area);
  }
});

test('a pad outside a set outline is not routed to, and the connection is reported as left open', () => {
  const f = fab(P26_FIXTURES.overEdge());
  // D2 pad 2 (VCC) is beyond the edge: no track may reach it.
  const d2 = f.board.parts.find((p) => p.ref === 'D2')!;
  const out = f.board.pads[d2.pads[1]];
  assert.ok(insetAt(f.board.shape, out.x, out.y) < 0);
  assert.equal(f.routing.unrouted.length, 1);
  assert.ok([f.routing.unrouted[0].a, f.routing.unrouted[0].b].includes(out.index));
  for (const t of f.routing.tracks) for (const p of t.pts) assert.ok(insetAt(f.board.shape, p.x, p.y) >= EDGE_KEEPOUT + t.width / 2 - 1e-9 || f.board.pads.some((q) => q.x === p.x && q.y === p.y));
  assert.ok(partAreas(d2).length === 1);
});
