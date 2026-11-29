// The board's edge as geometry (P26): the loop of lines and arcs a stored
// outline becomes, what is refused and why, and the measurements everything
// else relies on. Each exact answer is compared with a brute-force one taken
// from the loop cut into thousands of points, which shares no code with it.
// Run: node --test studio/app/tests/outline.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  autoShape, boxInset, contains, describeOutline, facetsOf, flatten, insetAt, outlineFault, pathOf, reversed, segInset, shapeOf,
  storedHoles, storedOutline, FACET_TOLERANCE, MAX_CORNERS,
} from '../src/canvas/outline.ts';
import type { ArcEdge, Shape, StoredOutline } from '../src/canvas/outline.ts';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const design = (fab: unknown): Design => ({ components: [], nets: [], wires: [], texts: [], fab } as unknown as Design);

const RECT: StoredOutline = { kind: 'rect', x: 10, y: 20, w: 40, h: 30 };
const ROUND: StoredOutline = { kind: 'rect', x: 10, y: 20, w: 40, h: 30, r: 4 };
const CIRCLE: StoredOutline = { kind: 'circle', cx: 5, cy: -3, d: 36 };
// An L: 50 x 40 with the top right 20 x 15 cut away.
const ELL: StoredOutline = { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 15 }, { x: 50, y: 15 }, { x: 50, y: 40 }, { x: 0, y: 40 }] };
const ELL_ROUND: StoredOutline = { ...ELL, r: 3 };
const SHAPES: Array<[string, StoredOutline]> = [['rect', RECT], ['rounded rect', ROUND], ['circle', CIRCLE], ['L', ELL], ['rounded L', ELL_ROUND]];

/** The loop as points 1/n of an edge apart, from the edge's own definition. */
function sampled(shape: Shape, n = 1000): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (const e of shape.edges) {
    for (let k = 0; k < n; k++) {
      const t = k / n;
      if (e.t === 'line') out.push({ x: e.x0 + t * (e.x1 - e.x0), y: e.y0 + t * (e.y1 - e.y0) });
      else {
        const a = e.a0 + (e.cw ? 1 : -1) * e.sweep * t;
        out.push({ x: e.cx + e.r * Math.cos(a), y: e.cy + e.r * Math.sin(a) });
      }
    }
  }
  return out;
}
/** Inside by the winding of the sampled loop round the point. */
function bruteInside(pts: Array<{ x: number; y: number }>, x: number, y: number): boolean {
  let turn = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    turn += Math.atan2((a.x - x) * (b.y - y) - (a.y - y) * (b.x - x), (a.x - x) * (b.x - x) + (a.y - y) * (b.y - y));
  }
  return Math.abs(turn) > Math.PI;
}
const bruteDist = (pts: Array<{ x: number; y: number }>, x: number, y: number): number => Math.min(...pts.map((p) => Math.hypot(p.x - x, p.y - y)));
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test('a stored outline is read back as it was stored; anything else under the key is refused with a reason, and nothing stored is no outline', () => {
  assert.deepEqual(storedOutline(design(undefined)), { outline: null, refused: '' });
  assert.deepEqual(storedOutline(design({ pour: true })), { outline: null, refused: '' });
  for (const [, o] of SHAPES) assert.deepEqual(storedOutline(design({ outline: o })), { outline: o, refused: '' });
  for (const bad of [{ kind: 'oval', x: 0, y: 0, w: 5, h: 5 }, { kind: 'rect', x: 0, y: 0, w: '40', h: 30 }, { kind: 'circle', cx: 0, cy: NaN, d: 20 }, { kind: 'polygon', pts: [{ x: 0, y: 0 }, null, { x: 1, y: 1 }] }, 'round', 7]) {
    const read = storedOutline(design({ outline: bad }));
    assert.equal(read.outline, null);
    assert.match(read.refused, /not a rectangle, a circle or a polygon/);
  }
  // Extra keys are not carried along.
  assert.deepEqual(storedOutline(design({ outline: { ...RECT, colour: 'green' } })).outline, RECT);
});

test('an outline that cannot be a board is refused, each with its own reason', () => {
  const why = (o: StoredOutline) => { const f = outlineFault(o); assert.equal(storedOutline(design({ outline: o })).refused, f); return f; };
  for (const [, o] of SHAPES) assert.equal(why(o), '');
  assert.match(why({ kind: 'rect', x: 0, y: 0, w: 1, h: 30 }), /the width is 1 mm; the least is 2 mm/);
  assert.match(why({ kind: 'rect', x: 0, y: 0, w: 30, h: 600 }), /the height is 600 mm; the most is 500 mm/);
  assert.match(why({ kind: 'rect', x: 0, y: 0, w: 30, h: -5 }), /the height is -5 mm/);
  assert.match(why({ kind: 'rect', x: 0, y: 0, w: 30, h: 10, r: 6 }), /a 6 mm corner radius does not fit a 30 x 10 mm rectangle; the most is 5 mm/);
  assert.equal(why({ kind: 'rect', x: 0, y: 0, w: 30, h: 10, r: 5 }), '');
  assert.match(why({ kind: 'rect', x: 0, y: 0, w: 30, h: 10, r: -1 }), /corner radius is not a number of millimetres, zero or more/);
  assert.match(why({ kind: 'circle', cx: 0, cy: 0, d: 0 }), /the diameter is 0 mm/);
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }), /at least 3 corners; this one has 2/);
  assert.match(why({ kind: 'polygon', pts: Array.from({ length: MAX_CORNERS + 1 }, (_, i) => ({ x: 50 * Math.cos(i / 11), y: 50 * Math.sin(i / 11) })) }), /may have 64 corners; this one has 65/);
  // A bow tie: the second and the fourth side cross.
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }] }), /crosses itself: the side from corner 2 to corner 3 meets the side from corner 4 to corner 1/);
  // A corner that only touches another side is refused too.
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 10, y: 0 }, { x: 0, y: 20 }] }), /crosses itself/);
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }), /folds back on itself at corner 2/);
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 0.2 }, { x: 0, y: 10 }] }), /the side from corner 2 to corner 3 is 0.2 mm long; the least is 0.5 mm/);
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 0.4 }] }), /height is 0.4 mm/);
  assert.match(why({ kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 3, y: 0.6 }, { x: 0, y: 2 }, { x: 2.9, y: 0.7 }] }), /crosses itself|less than 1 mm/);
  assert.match(why({ ...ELL, r: 9 }), /a 9 mm corner radius does not fit the side from corner 2 to corner 3: it is 15 mm long and the two corners need 18 mm/);
  // The same corners given the other way round are the same board.
  const back: StoredOutline = { kind: 'polygon', pts: [...(ELL as { pts: Array<{ x: number; y: number }> }).pts].reverse(), r: 3 };
  assert.equal(why(back), '');
  near(shapeOf(back).area, shapeOf(ELL_ROUND).area);
  // A slot too narrow for the rounding of the corners beside it: the arc of one corner would reach the other side of the slot.
  const slot: StoredOutline = { kind: 'polygon', r: 3, pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 22, y: 30 }, { x: 22, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 30 }, { x: 0, y: 30 }] };
  assert.match(why(slot), /corner radius does not fit the side from corner 5 to corner 6/);
});

test('stored holes: a list is read with anything malformed dropped, an empty list is no holes, and no list is not a list', () => {
  assert.equal(storedHoles(design({})), null);
  assert.equal(storedHoles(design({ holes: 'four' })), null);
  assert.deepEqual(storedHoles(design({ holes: [] })), []);
  assert.deepEqual(storedHoles(design({ holes: [{ x: 1, y: 2, d: 3.2 }, null, { x: 1, y: 2 }, { x: 1, y: 2, d: 0.1 }, { x: 1, y: 2, d: 25 }, { x: '1', y: 2, d: 3 }, { x: 4, y: 5, d: 2.2, plated: true }] })),
    [{ x: 1, y: 2, d: 3.2 }, { x: 4, y: 5, d: 2.2 }]);
});

test('each shape is one closed loop, clockwise on screen, with the area and the bounding box its numbers give', () => {
  const closed = (s: Shape) => s.edges.forEach((e, i) => {
    const next = s.edges[(i + 1) % s.edges.length];
    near(e.x1, next.x0, 1e-9);
    near(e.y1, next.y0, 1e-9);
    if (e.t === 'arc') { near(Math.hypot(e.x0 - e.cx, e.y0 - e.cy), e.r, 1e-9); near(Math.hypot(e.x1 - e.cx, e.y1 - e.cy), e.r, 1e-9); }
  });
  const rect = shapeOf(RECT);
  closed(rect);
  assert.equal(rect.edges.length, 4);
  assert.equal(rect.plain, true);
  assert.equal(rect.area, 1200);
  assert.deepEqual(rect.box, { minX: 10, minY: 20, maxX: 50, maxY: 50 });
  assert.deepEqual(rect.edges, autoShape(rect.box).edges);
  assert.equal(autoShape(rect.box).plain, true);

  const round = shapeOf(ROUND);
  closed(round);
  assert.equal(round.plain, false);
  assert.deepEqual(round.edges.map((e) => e.t), ['arc', 'line', 'arc', 'line', 'arc', 'line', 'arc', 'line']);
  assert.ok(round.edges.every((e) => e.t !== 'arc' || (e.cw && Math.abs(e.sweep - Math.PI / 2) < 1e-12)));
  near(round.area, 1200 - (4 - Math.PI) * 16);
  assert.deepEqual(round.box, rect.box);
  // A radius of half the height leaves no straight side at the ends.
  const stadium = shapeOf({ kind: 'rect', x: 0, y: 0, w: 30, h: 10, r: 5 });
  closed(stadium);
  assert.deepEqual(stadium.edges.map((e) => e.t), ['arc', 'line', 'arc', 'arc', 'line', 'arc']);
  near(stadium.area, 200 + Math.PI * 25);

  const circle = shapeOf(CIRCLE);
  closed(circle);
  assert.deepEqual(circle.edges.map((e) => e.t), ['arc', 'arc']);
  near(circle.area, Math.PI * 18 * 18);
  for (const [k, v] of Object.entries({ minX: -13, minY: -21, maxX: 23, maxY: 15 })) near(circle.box[k as 'minX'], v);

  const ell = shapeOf(ELL);
  closed(ell);
  assert.equal(ell.area, 50 * 40 - 20 * 15);
  assert.equal(ell.plain, false);
  const ellRound = shapeOf(ELL_ROUND);
  closed(ellRound);
  // Five corners rounded off, and the inside corner filled in: each by (1 - pi/4) r².
  near(ellRound.area, 1700 - 5 * (1 - Math.PI / 4) * 9 + (1 - Math.PI / 4) * 9);
  assert.deepEqual(ellRound.edges.filter((e) => e.t === 'arc').map((e) => (e as ArcEdge).cw), [true, true, false, true, true, true]);
  assert.deepEqual(ellRound.box, ell.box);
  for (const [, o] of SHAPES) {
    const s = shapeOf(o);
    // Clockwise on screen: the sampled loop has positive area with y down.
    const pts = sampled(s, 400);
    const twice = pts.reduce((sum, p, i) => sum + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0);
    assert.ok(Math.abs(twice / 2 - s.area) < 1e-3 * s.area, `${describeOutline(o)}: ${twice / 2} against ${s.area}`);
    const back = reversed(s.edges);
    assert.equal(back.length, s.edges.length);
    back.forEach((e, i) => { const n = back[(i + 1) % back.length]; near(e.x1, n.x0); near(e.y1, n.y0); });
    assert.ok(back.every((e, i) => e.t !== 'arc' || e.cw !== (s.edges[s.edges.length - 1 - i] as ArcEdge).cw));
  }
  assert.equal(describeOutline(RECT), 'a rectangle 40 x 30 mm');
  assert.equal(describeOutline(ROUND), 'a rectangle 40 x 30 mm with 4 mm corners');
  assert.equal(describeOutline(CIRCLE), 'a circle 36 mm across');
  assert.equal(describeOutline(ELL_ROUND), 'a polygon of 6 corners with 3 mm corners');
});

test('inside, outside and the distance to the edge agree with a brute-force reading of the loop at 1,500 random points a shape', () => {
  for (const [name, o] of SHAPES) {
    const s = shapeOf(o);
    const pts = sampled(s);
    const rand = rng(name.length * 7919);
    let inside = 0;
    for (let k = 0; k < 1500; k++) {
      const x = s.box.minX - 5 + rand() * (s.box.maxX - s.box.minX + 10);
      const y = s.box.minY - 5 + rand() * (s.box.maxY - s.box.minY + 10);
      const d = bruteDist(pts, x, y);
      const got = insetAt(s, x, y);
      assert.ok(Math.abs(Math.abs(got) - d) < 0.03, `${name} at ${x}, ${y}: ${got} against ${d}`);
      assert.ok(Math.abs(got) <= d + 1e-9, 'the exact distance is never more than the distance to a sampled point');
      if (d > 0.03) assert.equal(got > 0, bruteInside(pts, x, y), `${name} at ${x}, ${y}`);
      if (got > 0) inside += 1;
      assert.equal(contains(s, x, y), got > 0);
    }
    assert.ok(inside > 250 && inside < 1450, `${name}: ${inside} of 1500 inside`);
  }
});

test('points that sit on the lines a ray test trips over: corners, the level of a corner, the middle of a circle', () => {
  const circle = shapeOf(CIRCLE);
  near(insetAt(circle, 5, -3), 18);
  near(insetAt(circle, 5 + 17, -3), 1);
  near(insetAt(circle, 5 - 17.5, -3), 0.5);
  near(insetAt(circle, 5, -3 - 17.25), 0.75);
  near(insetAt(circle, 5 + 19, -3), -1);
  near(insetAt(circle, 5, -3 + 20), -2);
  const ell = shapeOf(ELL);
  near(insetAt(ell, 10, 15), 10);          // level with the inside corner
  near(insetAt(ell, 40, 15), 0);
  near(insetAt(ell, 31, 14), -1);          // in the cut-away corner
  near(insetAt(ell, 32, 13), -2);
  near(insetAt(ell, 29, 16), Math.SQRT2);  // beside the inside corner, nearest the corner itself
  near(insetAt(ell, 25, 40.5), -0.5);
  near(insetAt(ell, 0.25, 0.25), 0.25);
  near(insetAt(ell, -3, -4), -5);
  const round = shapeOf(ELL_ROUND);
  // The inside corner is rounded with its centre in the cut-away part.
  near(insetAt(round, 30, 15), 3 * Math.SQRT2 - 3);
  near(insetAt(round, 33, 12), -3);
  // The outside corner at the origin: its arc is 3 mm round (3, 3).
  near(insetAt(round, 0, 0), -(3 * Math.SQRT2 - 3));
  near(insetAt(round, 3, 3), 3);
  const rr = shapeOf(ROUND);
  near(insetAt(rr, 14, 24), 4);
  near(insetAt(rr, 10, 35), 0);
  near(insetAt(rr, 30, 35), 15);
});

test('a segment and a rectangle are measured against the edge whole: clear by a distance, across it, or outside', () => {
  for (const [name, o] of SHAPES) {
    const s = shapeOf(o);
    const pts = sampled(s, 400);
    const rand = rng(name.length * 104729);
    for (let k = 0; k < 150; k++) {
      const ax = s.box.minX - 3 + rand() * (s.box.maxX - s.box.minX + 6);
      const ay = s.box.minY - 3 + rand() * (s.box.maxY - s.box.minY + 6);
      const bx = ax + (rand() - 0.5) * 12;
      const by = ay + (rand() - 0.5) * 12;
      const got = segInset(s, ax, ay, bx, by);
      // The segment by its own points, each measured point-wise.
      let least = Infinity;
      let ins = 0;
      const steps = 80;
      for (let i = 0; i <= steps; i++) {
        const x = ax + (i / steps) * (bx - ax);
        const y = ay + (i / steps) * (by - ay);
        least = Math.min(least, bruteDist(pts, x, y));
        if (bruteInside(pts, x, y)) ins += 1;
      }
      if (ins > 0 && ins <= steps) { if (least > 0.2) assert.equal(got, 0, `${name}: a segment that is partly inside crosses the edge`); continue; }
      assert.ok(Math.abs(Math.abs(got) - least) < 0.2, `${name}: ${got} against ${least}`);
      if (least > 0.2) assert.equal(got > 0, ins > 0);
    }
  }
  const ell = shapeOf(ELL);
  near(boxInset(ell, { minX: 5, minY: 5, maxX: 25, maxY: 35 }), 5);
  near(boxInset(ell, { minX: 2, minY: 20, maxX: 48, maxY: 38 }), 2);
  assert.equal(boxInset(ell, { minX: 20, minY: 5, maxX: 40, maxY: 30 }), 0);      // over the inside corner
  near(boxInset(ell, { minX: 33, minY: 2, maxX: 45, maxY: 12 }), -3);              // in the cut-away corner
  assert.equal(boxInset(ell, { minX: -10, minY: -10, maxX: 60, maxY: 50 }), 0);    // the board lies inside it
  near(boxInset(ell, { minX: 60, minY: 0, maxX: 70, maxY: 10 }), -Math.hypot(10, 5));
  const circle = shapeOf(CIRCLE);
  near(boxInset(circle, { minX: 0, minY: -8, maxX: 10, maxY: 2 }), 18 - Math.hypot(5, 5));
  assert.equal(boxInset(circle, { minX: 10, minY: 4, maxX: 20, maxY: 14 }), 0);   // its far corner is 18.4 mm out
  // Past the rounded inside corner of the L, whose arc bulges into the board: nearest in the segment's middle, not at an end.
  near(segInset(shapeOf(ELL_ROUND), 28, 14, 32, 18), 3.5 * Math.SQRT2 - 3);
  // Along a rounded outside corner the ends are nearest.
  near(segInset(shapeOf(ROUND), 12, 24, 14, 22), 2);
});

test('an arc is cut into flat sides no more than the stated tolerance inside it, and never fewer than 48 to a turn', () => {
  for (const [name, o] of SHAPES) {
    const s = shapeOf(o);
    const poly = flatten(s);
    let worst = 0;
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length];
      assert.ok(Math.abs(insetAt(s, p.x, p.y)) < 1e-9, `${name}: every corner of the polygon is on the edge`);
      worst = Math.max(worst, Math.abs(insetAt(s, (p.x + q.x) / 2, (p.y + q.y) / 2)));
    });
    assert.ok(worst <= FACET_TOLERANCE + 1e-9, `${name}: ${worst} mm`);
    const twice = poly.reduce((sum, p, i) => sum + p.x * poly[(i + 1) % poly.length].y - poly[(i + 1) % poly.length].x * p.y, 0);
    assert.ok(twice > 0 && Math.abs(twice / 2 - s.area) < 0.01 * Math.sqrt(s.area) * 4, `${name}: ${twice / 2} against ${s.area}`);
  }
  assert.equal(flatten(shapeOf(RECT)).length, 4);
  // 18 mm radius: the tolerance asks for 95 sides to the circle, more than 48.
  assert.equal(flatten(shapeOf(CIRCLE)).length, 2 * Math.ceil(Math.PI / (2 * Math.acos(1 - 0.01 / 18))));
  // 1 mm radius: 48 to a turn is the finer rule, 12 to a quarter.
  const small = shapeOf({ kind: 'rect', x: 0, y: 0, w: 10, h: 10, r: 1 });
  assert.equal(facetsOf(small.edges[0] as ArcEdge), 12);
  assert.equal(flatten(small).length, 4 * 12 + 4);
});

test('the loop as an SVG path: lines, and arcs with the sweep flag of their direction', () => {
  assert.equal(pathOf(shapeOf(RECT)), 'M10,20L50,20L50,50L10,50L10,20Z');
  assert.equal(pathOf(shapeOf({ kind: 'circle', cx: 10, cy: 10, d: 10 })), 'M5,10A5 5 0 0 1 15,10A5 5 0 0 1 5,10Z');
  const d = pathOf(shapeOf(ELL_ROUND));
  assert.equal((d.match(/A3 3 0 0 1 /g) || []).length, 5);
  assert.equal((d.match(/A3 3 0 0 0 /g) || []).length, 1);
});
