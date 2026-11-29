// What the PCB tab's Board control does to the stored outline and holes
// (P26), as the pure functions it calls: the handles of each shape, what
// moving one gives, adding and removing a corner, where a new hole goes.
// Run: node --test studio/app/tests/outlineedit.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { outlineFault } from '../src/canvas/outline.ts';
import type { StoredOutline } from '../src/canvas/outline.ts';
import { addCorner, boxOf, handlesOf, midpointsOf, moveHandle, newHole, outlineSize, removeCorner, startOutline } from '../src/canvas/outlineedit.ts';

const BOX = { minX: -6, minY: -6, maxX: 36.42, maxY: 9.04 };
const RECT: StoredOutline = { kind: 'rect', x: 0, y: 0, w: 40, h: 30, r: 3 };
const CIRCLE: StoredOutline = { kind: 'circle', cx: 10, cy: 10, d: 30 };
const POLY: StoredOutline = { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }] };
const HOLES = [{ x: 5, y: 5, d: 3.2 }, { x: 35, y: 25, d: 2.2 }];

test('a board starts each kind of outline from the box it had: the box, the circle through its corners, its four corners', () => {
  assert.deepEqual(startOutline('rect', BOX), { kind: 'rect', x: -6, y: -6, w: 42.42, h: 15.04 });
  const circle = startOutline('circle', BOX);
  assert.deepEqual(circle, { kind: 'circle', cx: 15.21, cy: 1.52, d: 46 });
  assert.ok(circle.kind === 'circle' && circle.d >= Math.hypot(42.42, 15.04));
  assert.deepEqual(startOutline('polygon', BOX), { kind: 'polygon', pts: [{ x: -6, y: -6 }, { x: 36.42, y: -6 }, { x: 36.42, y: 9.04 }, { x: -6, y: 9.04 }] });
  for (const kind of ['rect', 'circle', 'polygon'] as const) assert.equal(outlineFault(startOutline(kind, BOX)), '');
  assert.deepEqual(boxOf(CIRCLE), { minX: -5, minY: -5, maxX: 25, maxY: 25 });
  assert.deepEqual(boxOf(POLY), { minX: 0, minY: 0, maxX: 40, maxY: 30 });
});

test('handles: the whole outline first, then its corners and edges, its rim or its corners, then each hole, each with words for it', () => {
  assert.deepEqual(handlesOf(RECT, HOLES).map((h) => `${h.id} ${h.kind} ${h.x},${h.y}`), [
    'move move 20,15', 'nw corner 0,0', 'n edge 20,0', 'ne corner 40,0', 'e edge 40,15', 'se corner 40,30', 's edge 20,30', 'sw corner 0,30', 'w edge 0,15',
    'h0 hole 5,5', 'h1 hole 35,25',
  ]);
  assert.deepEqual(handlesOf(CIRCLE, []).map((h) => `${h.id} ${h.x},${h.y} ${h.label}`), ['move 10,10 the whole outline', 'rim 25,10 the rim of the circle']);
  assert.deepEqual(handlesOf(POLY, [HOLES[0]]).map((h) => h.label), ['the whole outline', 'corner 1 of 4', 'corner 2 of 4', 'corner 3 of 4', 'corner 4 of 4', 'hole 1 of 1, 3.2 mm']);
  // The automatic outline has no handle; holes the user listed still have theirs.
  assert.deepEqual(handlesOf(null, HOLES).map((h) => h.id), ['h0', 'h1']);
  assert.deepEqual(midpointsOf(POLY), [{ x: 20, y: 0, after: 0 }, { x: 40, y: 15, after: 1 }, { x: 20, y: 30, after: 2 }, { x: 0, y: 15, after: 3 }]);
  assert.deepEqual(midpointsOf(RECT), []);
});

test('moving a handle: a corner moves two sides, an edge one, the rim the diameter, a corner of a polygon itself, a hole itself; all to the 0.5 mm grid', () => {
  const move = (o: StoredOutline | null, id: string, dx: number, dy: number) => moveHandle(o, HOLES, id, dx, dy);
  assert.deepEqual(move(RECT, 'se', 4.8, -2.1).outline, { kind: 'rect', x: 0, y: 0, w: 45, h: 28, r: 3 });
  assert.deepEqual(move(RECT, 'nw', 4.8, -2.1).outline, { kind: 'rect', x: 5, y: -2, w: 35, h: 32, r: 3 });
  assert.deepEqual(move(RECT, 'e', 4.8, 9).outline, { kind: 'rect', x: 0, y: 0, w: 45, h: 30, r: 3 });
  assert.deepEqual(move(RECT, 'n', 4.8, 9).outline, { kind: 'rect', x: 0, y: 9, w: 40, h: 21, r: 3 });
  // Dragged past the opposite side the rectangle turns inside out, and is still a rectangle.
  assert.deepEqual(move(RECT, 'w', 50, 0).outline, { kind: 'rect', x: 40, y: 0, w: 10, h: 30, r: 3 });
  assert.deepEqual(move(RECT, 'se', 4.8, -2.1).holes, HOLES, 'the holes the user listed stay where they are when the board is resized');
  // The whole outline: one shift for everything, holes included.
  const moved = move(RECT, 'move', 2.3, -1.2);
  assert.deepEqual(moved.outline, { kind: 'rect', x: 2.5, y: -1, w: 40, h: 30, r: 3 });
  assert.deepEqual(moved.holes, [{ x: 7.5, y: 4, d: 3.2 }, { x: 37.5, y: 24, d: 2.2 }]);
  assert.deepEqual(move(POLY, 'move', 10, 10).outline, { kind: 'polygon', pts: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 40 }, { x: 10, y: 40 }] });
  assert.deepEqual(move(CIRCLE, 'move', -3.2, 0.3).outline, { kind: 'circle', cx: 7, cy: 10.5, d: 30 });
  // The rim: wherever it is taken, its distance from the centre is the new radius.
  assert.deepEqual(move(CIRCLE, 'rim', 5, 0).outline, { kind: 'circle', cx: 10, cy: 10, d: 40 });
  assert.deepEqual(move(CIRCLE, 'rim', -15, 20).outline, { kind: 'circle', cx: 10, cy: 10, d: 40 });
  assert.deepEqual(move(CIRCLE, 'rim', -0.5, 0).outline, { kind: 'circle', cx: 10, cy: 10, d: 29 });
  assert.deepEqual(move(POLY, 'v2', -10.2, 5.3).outline, { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 30, y: 35.5 }, { x: 0, y: 30 }] });
  assert.deepEqual(move(POLY, 'h1', 1, 1), { outline: POLY, holes: [HOLES[0], { x: 36, y: 26, d: 2.2 }] });
  assert.deepEqual(move(null, 'h0', -1, 0).holes[0], { x: 4, y: 5, d: 3.2 });
  assert.deepEqual(move(null, 'move', 5, 5), { outline: null, holes: HOLES });
  // Nothing here judges the result: a polygon corner dragged across the far side is handed on as it is, for outline.ts to refuse.
  const crossed = move(POLY, 'v0', 50, 20).outline!;
  assert.match(outlineFault(crossed), /crosses itself/);
});

test('a corner is added in the middle of a side and removed again; a new hole goes to the middle of the board, clear of the holes there are', () => {
  const five = addCorner(POLY, 1);
  assert.deepEqual(five, { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 15 }, { x: 40, y: 30 }, { x: 0, y: 30 }] });
  assert.equal(outlineFault(five), '', 'a corner on a straight side is still the same board');
  assert.deepEqual(addCorner(POLY, 3).kind === 'polygon' && (addCorner(POLY, 3) as { pts: object[] }).pts[4], { x: 0, y: 15 });
  assert.deepEqual(removeCorner(five, 2), POLY);
  assert.match(outlineFault(removeCorner(removeCorner(POLY, 0), 0)), /at least 3 corners/);
  assert.deepEqual(addCorner(RECT, 0), RECT);
  const box = { minX: 0, minY: 0, maxX: 40, maxY: 30 };
  assert.deepEqual(newHole(box, []), { x: 20, y: 15, d: 3.2 });
  assert.deepEqual(newHole(box, [{ x: 20, y: 15, d: 3.2 }]), { x: 25, y: 15, d: 3.2 });
  assert.deepEqual(newHole(box, [{ x: 20, y: 15, d: 3.2 }, { x: 25, y: 15, d: 3.2 }]), { x: 30, y: 15, d: 3.2 });
});

test('the outline in words, as the status line and a screen reader get it', () => {
  assert.equal(outlineSize(null), 'automatic: a rectangle round the parts');
  assert.equal(outlineSize(RECT), 'rectangle 40 by 30 mm, corners rounded to 3 mm');
  assert.equal(outlineSize({ kind: 'rect', x: 0, y: 0, w: 40.5, h: 30 }), 'rectangle 40.5 by 30 mm');
  assert.equal(outlineSize(CIRCLE), 'circle 30 mm across');
  assert.equal(outlineSize({ ...POLY, r: 2 } as StoredOutline), 'polygon of 4 corners, corners rounded to 2 mm');
});
