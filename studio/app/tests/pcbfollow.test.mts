// P24: stored copper follows the pads it ends on (pcbmanual.ts). A hand-drawn
// or locked connection is attached to its pads; when a pad is no longer where
// the copper ends, the connection moves whole, is laid again by the router's
// search, or is stretched and left for the check to judge. The check used here
// is pcbcheck.ts, which knows nothing of how the copper was re-shaped.
//
//   node --test studio/app/tests/pcbfollow.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf, rotate } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { routeBoard, routeRulesOf } from '../src/canvas/pcbroute.ts';
import { gapBetween } from '../src/canvas/pcbcheck.ts';
import { addRoute, deleteTrack, drawnFault, followText, lockNet, manualCopperOf, settleCopper, storedCopper } from '../src/canvas/pcbmanual.ts';
import { fabBlocked, fabChecklist } from '../src/panels/exporters.ts';
import { blink, byHand, byHandPlaced, fenced, looped, mixed, replaced, turned, P24_FIXTURES } from './fab-fixtures.mts';

type Placed = Record<string, { x: number; y: number; rot?: number }>;
const refs = (d: Design) => refdesMap(listComps(d));
const fab = (d: Design) => fabOf(d, refs(d));
const board = (d: Design) => boardOf(d, refs(d));
const settle = (d: Design) => settleCopper(d, board(d));
const place = (d: Design, pcb: Placed): Design => replaced(() => d, pcb)();
const padOf = (f: ReturnType<typeof fab>, ref: string, num: string) => f.board.pads.find((p) => f.board.parts[p.part].ref === ref && p.num === num)!;
const padById = (f: ReturnType<typeof fab>, id: string, num: string) => f.board.pads.find((p) => f.board.parts[p.part].id === id && p.num === num)!;
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const at = (p: { x: number; y: number }, q: { x: number; y: number }) => { near(p.x, q.x); near(p.y, q.y); };
const manual = (f: ReturnType<typeof fab>) => f.routing.tracks.filter((t) => t.manual);
const copper = (f: ReturnType<typeof fab>) => JSON.stringify([f.routing.tracks, f.routing.vias, f.routing.unrouted]);
const NONE = { moved: 0, rerouted: 0, stretched: 0 };

test('attachment: an end on the centre of a pad of its net, on a layer the pad has, is read as attached', () => {
  // byHand stores no attachments: they are read off the board, and settling writes them down.
  const d = place(byHand(), (byHandPlaced() as unknown as { pcb: Placed }).pcb);
  assert.equal(storedCopper(d).tracks.every((t) => t.ends === undefined), true);
  const s = settle(d);
  assert.deepEqual(s.followed, NONE);
  assert.deepEqual(storedCopper(s.design).tracks.map((t) => [t.id, t.ends]), [
    ['t1', [{ part: 'r1', pad: '1' }, null]],        // the far end is in the via, on no pad
    ['t2', [null, { part: 'u1', pad: '3' }]],
  ]);
  assert.deepEqual(storedCopper(s.design), storedCopper(byHandPlaced()));
  // Nothing but the attachments changed, and settling again changes nothing.
  assert.deepEqual(storedCopper(s.design).tracks.map((t) => t.pts), storedCopper(d).tracks.map((t) => t.pts));
  assert.equal(settle(s.design).design, s.design);
  assert.equal(copper(fab(s.design)), copper(fab(d)));

  // Not attached: an end beside the centre, on a pad of another net, or under a surface-mount pad on the bottom layer.
  const f = fab(blink());
  const a = padOf(f, 'R1', '1');
  const other = padOf(f, 'R1', '2');
  const cases: Array<[string, { x: number; y: number }, 0 | 1]> = [['off-centre', { x: a.x + 0.1, y: a.y }, 0], ['other net', other, 0], ['wrong layer', a, 1]];
  for (const [label, p, layer] of cases) {
    const one = addRoute(blink(), 'sig', 0.25, [{ x: p.x, y: p.y, layer }, { x: p.x, y: p.y + 2, layer }], { d: 0.8, drill: 0.4 });
    assert.deepEqual(storedCopper(settle(one).design).tracks[0].ends, [null, null], label);
  }
  // Stored attachments are kept as they are, malformed ones read as none.
  const odd = { ...blink(), fab: { tracks: [{ id: 't1', net: 'sig', layer: 0, width: 0.25, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], ends: [{ part: 'r1', pad: '1', nth: 2 }, { part: 7 }] }] } } as unknown as Design;
  assert.deepEqual(storedCopper(odd).tracks[0].ends, [{ part: 'r1', pad: '1', nth: 2 }, null]);
});

test('attachment: pads that share a number on one footprint are told apart', () => {
  const d = looped();
  const b = board(d);
  // Give the header's pin 3 the number of its pin 1, as a footprint with a split pad would.
  b.pads[b.parts.find((p) => p.id === 'j1')!.pads[2]].num = '1';
  const bare = { ...d, fab: { tracks: [{ ...storedCopper(d).tracks[0], ends: undefined }] } } as unknown as Design;
  const s = settleCopper(bare, b);
  assert.deepEqual(storedCopper(s.design).tracks[0].ends, [{ part: 'j1', pad: '1' }, { part: 'j1', pad: '1', nth: 1 }]);
  assert.deepEqual(manualCopperOf(s.design, b).followed, NONE);
});

test('a moved part: the connection drawn to it is laid again between its pads, on the layers it used, and is still one connection', () => {
  const before = fab(byHandPlaced());
  const d = place(byHandPlaced(), { r1: { x: 20.5, y: 6.5 } });
  const snapshot = JSON.stringify(d);
  const f = fab(d);
  assert.equal(JSON.stringify(d), snapshot);                       // deriving writes nothing
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  const sig = f.board.nets.findIndex((n) => n.name === 'D13');
  const mine = manual(f);
  // Same pieces by id: a top track off R1, the via, a bottom track onto the header.
  assert.deepEqual(mine.map((t) => [t.id, t.net, t.layer, t.width]), [['t1', sig, 0, 0.25], ['t2', sig, 1, 0.25]]);
  assert.deepEqual(f.routing.vias.filter((v) => v.manual).map((v) => [v.id, v.net, v.d, v.drill]), [['v1', sig, 0.8, 0.4]]);
  at(mine[0].pts[0], padOf(f, 'R1', '1'));
  at(mine[1].pts[mine[1].pts.length - 1], padOf(f, 'U1', '3'));
  const via = f.routing.vias[0];
  at(mine[0].pts[mine[0].pts.length - 1], via);
  at(mine[1].pts[0], via);
  // It is not where it was, the connection is made by it alone, and the board passes the check.
  assert.notDeepEqual(mine.map((t) => t.pts), manual(before).map((t) => t.pts));
  assert.equal(f.routing.tracks.filter((t) => t.net === sig && !t.manual).length, 0);
  assert.deepEqual([f.routing.routed, f.routing.connections, f.routing.unrouted.length], [3, 3, 0]);
  assert.deepEqual(f.check.violations, []);
  assert.equal(fabBlocked(fabChecklist(f), 'gerber'), null);

  // The header moved instead: the other end follows.
  const g = fab(place(byHandPlaced(), { u1: { x: 4.06, y: 9.5 } }));
  assert.deepEqual(g.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  at(manual(g)[1].pts[manual(g)[1].pts.length - 1], padOf(g, 'U1', '3'));
  at(manual(g)[0].pts[0], padOf(g, 'R1', '1'));
  assert.deepEqual(g.check.violations, []);
});

test('a turned part: its pads change places and the copper goes to where its own pad now is', () => {
  for (const rot of [90, 180, 270]) {
    const f = fab(place(byHandPlaced(), { r1: { x: 17.595, y: 1.52, rot } }));
    assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 }, `rot ${rot}`);
    const pad = padOf(f, 'R1', '1');
    assert.equal(f.board.nets[pad.net].name, 'D13');
    at(manual(f)[0].pts[0], pad);
    assert.equal(manual(f)[0].layer, 0);                            // a surface-mount pad: the track leaves it on top
    assert.deepEqual(f.check.violations, [], `rot ${rot}`);
    assert.equal(f.routing.unrouted.length, 0);
  }
  // The fixture the independent readers get: moved and turned at once.
  const f = fab(P24_FIXTURES.followed());
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.deepEqual([f.routing.routed, f.check.ok], [3, true]);
});

test('both ends on one part: the connection moves with it as it is, through every quarter turn', () => {
  const was = storedCopper(looped()).tracks[0].pts;
  for (const rot of [0, 90, 180, 270]) {
    const f = fab(place(looped(), { j1: { x: 15, y: 9, rot } }));
    assert.deepEqual(f.routing.followed, { moved: 1, rerouted: 0, stretched: 0 }, `rot ${rot}`);
    const t = manual(f)[0];
    assert.equal(t.pts.length, was.length);
    was.forEach((p, i) => {
      const o = rotate(p.x - 10, p.y - 10, rot);                   // the header's own turn about its own centre
      at(t.pts[i], { x: 15 + o.x, y: 9 + o.y });
    });
    at(t.pts[0], padById(f, 'j1', '1'));
    at(t.pts[3], padById(f, 'j1', '3'));
    assert.deepEqual(f.check.violations, [], `rot ${rot}`);
    assert.equal(f.routing.unrouted.length, 0);
  }
  // Through a via: the via goes too, and its two tracks still meet in it.
  const plain = fab({ ...looped(), fab: undefined } as Design);
  const a = padById(plain, 'j1', '1');
  const b = padById(plain, 'j1', '3');
  const drawn = settle(addRoute({ ...looped(), fab: undefined } as Design, 'a', 0.25, [
    { x: a.x, y: a.y, layer: 0 }, { x: a.x, y: 7.5, layer: 0 }, { x: a.x, y: 7.5, layer: 1 }, { x: b.x, y: 7.5, layer: 1 }, { x: b.x, y: b.y, layer: 1 },
  ], { d: 0.8, drill: 0.4 })).design;
  assert.deepEqual(fab(drawn).check.violations, []);
  const f = fab(place(drawn, { j1: { x: 15, y: 9, rot: 90 } }));
  assert.deepEqual(f.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  const [t1, t2] = manual(f);
  const via = f.routing.vias.find((v) => v.manual)!;
  at(via, { x: 15 - 2.5, y: 9 + 3.81 });
  at(t1.pts[t1.pts.length - 1], via);
  at(t2.pts[0], via);
  at(t2.pts[t2.pts.length - 1], padById(f, 'j1', '3'));
  assert.deepEqual(f.check.violations, []);

  // One of the two pads moved alone (another footprint): nothing rigid fits, so the connection is laid again.
  const wider = fab({ ...looped(), components: looped().components!.map((c) => (c.id === 'j1' ? { ...c, name: 'Connector 5' } : c)),
    nets: [...looped().nets!, { id: 'e', name: 'E', connections: [{ componentId: 'j1', pinId: 'P5' }] }] } as Design);
  assert.deepEqual(wider.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });   // a fifth pin shifts every pad alike
});

test('copper that is not attached to the moved part stays where it is, and the check says what now clashes', () => {
  const before = fab(byHandPlaced());
  // The LED dropped onto the top-layer track between R1 and the via.
  const f = fab(place(byHandPlaced(), { d1: { x: 16.75, y: 3 } }));
  assert.equal(f.routing.followed, undefined);
  assert.deepEqual(manual(f).map((t) => t.pts), manual(before).map((t) => t.pts));
  assert.deepEqual(f.routing.vias.filter((v) => v.manual), before.routing.vias.filter((v) => v.manual));
  assert.equal(f.check.ok, false);
  assert.match(f.check.violations.map((v) => v.text).join(' | '), /D13 hand-drawn (track|via) (touches|is [\d.]+ mm from) D\d pad \d|D\d pad \d (touches|is [\d.]+ mm from) D13 hand-drawn (track|via)/);
  // The loop on the header does not move when the resistor does.
  const g = fab(place(looped(), { r1: { x: 12, y: 18 } }));
  assert.equal(g.routing.followed, undefined);
  assert.deepEqual(manual(g)[0].pts, storedCopper(looped()).tracks[0].pts);
});

test('no legal path: the end is stretched to the pad, the check reports it, and the copper is kept as it was drawn', () => {
  assert.deepEqual(fab(fenced()).check.violations, []);
  const d = P24_FIXTURES.stretched();
  const f = fab(d);
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 0, stretched: 1 });
  const t = manual(f)[0];
  // The drawn track with its R1 end pulled to R1: its other point is where it was.
  assert.equal(t.pts.length, 2);
  at(t.pts[0], padOf(f, 'R1', '1'));
  at(t.pts[1], { x: 49.175, y: 30 });
  assert.equal(f.check.ok, false);
  const texts = f.check.violations.map((v) => v.text).join(' | ');
  assert.match(texts, /SIG hand-drawn track touches U\d pad \d on the top layer/);
  const row = fabChecklist(f).find((r) => r.key === 'clearance')!;
  assert.deepEqual([row.level, row.blocks], ['fail', ['gerber', 'ipc2581']]);
  assert.match(row.text, /hand-drawn track/);
  assert.ok(fabBlocked(fabChecklist(f), 'gerber'));
  assert.match(followText(f.routing.followed!), /^hand-drawn or locked copper followed its pads: 1 connection stretched \(no clear path: see the check\)$/);
  // Settling stores nothing stretched: the design is unchanged, so it is tried again each time…
  const s = settle(d);
  assert.equal(s.design, d);
  assert.deepEqual(s.followed, { moved: 0, rerouted: 0, stretched: 1 });
  assert.deepEqual(storedCopper(d).tracks[0].pts, storedCopper(fenced()).tracks[0].pts);
  // …finds a way as soon as there is one…
  const out = fab(place(d, { r1: { x: 44, y: 36 } }));
  assert.deepEqual(out.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.deepEqual(out.check.violations, []);
  // …and is the drawn track again when the part goes back.
  const back = fab(place(d, { r1: { x: 50, y: 34 } }));
  assert.equal(back.routing.followed, undefined);
  assert.equal(copper(back), copper(fab(fenced())));
});

test('copper whose net is gone is still reported, wherever its part went', () => {
  const d = P24_FIXTURES.followed();
  const gone = { ...d, nets: d.nets!.filter((n) => n.id !== 'sig') } as Design;
  const g = fab(gone);
  assert.deepEqual(g.routing.orphans, ['t1', 't2', 'v1']);
  assert.equal(g.routing.followed, undefined);
  assert.equal(g.routing.tracks.some((t) => t.manual), false);
  assert.deepEqual(g.check.violations.map((v) => v.text), ['3 hand-drawn pieces of copper belong to a net the board no longer has: delete them on the PCB tab']);
  // Settling leaves such copper exactly as stored, so it is still there to be deleted or to come back with its net.
  assert.equal(settle(gone).design, gone);
  assert.deepEqual(manualCopperOf(gone, board(gone)).orphans, ['t1', 't2', 'v1']);
  // A pad that is on another net now holds nothing: the end stays where it is and the check finds it adrift or touching.
  const rewired = { ...byHandPlaced(), nets: byHandPlaced().nets!.map((n) => (n.id === 'sig' ? { ...n, connections: [{ componentId: 'u1', pinId: 'D13' }] } : n.id === 'led' ? { ...n, connections: [...n.connections!, { componentId: 'r1', pinId: 'Pin1' }] } : n)) } as Design;
  const r = fab(place(rewired, { r1: { x: 20.5, y: 6.5 } }));
  assert.equal(r.routing.followed, undefined);
  assert.deepEqual(manual(r).map((t) => t.pts), manual(fab(byHandPlaced())).map((t) => t.pts));
});

test('determinism: the same design derives the same copper, as an object and as the copy a worker receives', () => {
  for (const [name, make] of Object.entries(P24_FIXTURES)) {
    const a = fab(make());
    const b = fab(make());
    const c = fab(JSON.parse(JSON.stringify(make())) as Design);
    assert.deepEqual(b.routing, a.routing, name);
    assert.deepEqual(c.routing, a.routing, name);
    assert.deepEqual(c.check, a.check, name);
  }
});

test('settling: the design that carries the move carries the re-shaped copper, and derives exactly what was shown', () => {
  for (const [name, make] of Object.entries(P24_FIXTURES)) {
    const d = make();
    const shown = fab(d);
    const s = settle(d);
    const stored = fab(s.design);
    assert.deepEqual(s.followed, shown.routing.followed, name);
    assert.equal(copper(stored), copper(shown), name);
    assert.deepEqual(stored.check, shown.check, name);
    // Settled, nothing is left to re-shape but what could not be.
    assert.deepEqual(stored.routing.followed, shown.routing.followed!.stretched ? { moved: 0, rerouted: 0, stretched: 1 } : undefined, name);
    assert.equal(settle(s.design).design, s.design, name);
    assert.deepEqual((s.design as unknown as { pcb: unknown }).pcb, (d as unknown as { pcb: unknown }).pcb, name);
  }
  // The stored form of the laid-again connection: its ids and route kept, both ends still named.
  const s = storedCopper(settle(P24_FIXTURES.followed()).design);
  assert.deepEqual(s.tracks.map((t) => [t.id, t.route, t.layer, t.ends]), [['t1', 'r1', 0, [{ part: 'r1', pad: '1' }, null]], ['t2', 'r1', 1, [null, { part: 'u1', pad: '3' }]]]);
  assert.deepEqual(s.vias.map((v) => [v.id, v.route]), [['v1', 'r1']]);
  // Deleting one piece of it still deletes the connection.
  assert.deepEqual(storedCopper(deleteTrack(settle(P24_FIXTURES.followed()).design, 't2')), { tracks: [], vias: [] });
  // Moved twice, settled each time, it follows each time.
  const once = settle(P24_FIXTURES.followed()).design;
  const twice = fab(place(once, { r1: { x: 24, y: 3, rot: 180 } }));
  assert.deepEqual(twice.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.deepEqual(twice.check.violations, []);
});

test('a connection laid again with more pieces than it had gets ids no other piece has', () => {
  // A single top-layer track from the header to R1, with a wall of another net drawn across the top layer.
  const plain = fab(byHandPlaced());
  const a = padOf(plain, 'U1', '3');
  const b = padOf(plain, 'R1', '1');
  const gnd = padOf(plain, 'U1', '2');
  let d = { ...byHandPlaced(), fab: undefined } as Design;
  d = addRoute(d, 'sig', 0.25, [{ x: a.x, y: a.y, layer: 0 }, { x: a.x, y: 4, layer: 0 }, { x: b.x, y: 4, layer: 0 }, { x: b.x, y: b.y, layer: 0 }], { d: 0.8, drill: 0.4 });
  d = settle(d).design;
  assert.deepEqual(storedCopper(d).tracks.map((t) => [t.id, t.route]), [['t1', 'r1']]);
  assert.deepEqual(fab(d).check.violations, []);
  // R1 goes below a GND wall that spans the top layer from edge to edge: only the bottom layer gets past it.
  const o = plain.board.outline;
  const moved = place(d, { r1: { x: 17.595, y: 14 } });
  const far = board(moved).outline;
  const walled = addRoute(moved, 'gnd', 0.25, [{ x: gnd.x, y: gnd.y, layer: 0 }, { x: gnd.x, y: 8, layer: 0 }, { x: far.minX + 0.7, y: 8, layer: 0 }, { x: far.maxX - 0.7, y: 8, layer: 0 }], { d: 0.8, drill: 0.4 });
  assert.ok(o.minX <= far.minX + 1e-9);
  const f = fab(walled);
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  const mine = manual(f).filter((t) => f.board.nets[t.net].name === 'D13');
  // The top layer it used is shut, so the second search may use any: off the through-hole pin on the
  // bottom, under the wall, and up through a via onto the surface-mount pad.
  assert.deepEqual(mine.map((t) => t.layer), [1, 0]);
  const s = storedCopper(settle(walled).design);
  const ids = [...s.tracks.map((t) => t.id), ...s.vias.map((v) => v.id)];
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(s.tracks.map((t) => [t.id, t.net, t.route, t.layer, t.ends]), [
    ['t1', 'sig', 'r1', 1, [{ part: 'u1', pad: '3' }, null]], ['t3', 'sig', 'r1', 0, [null, { part: 'r1', pad: '1' }]],
    ['t2', 'gnd', 'r2', 0, [{ part: 'u1', pad: '2' }, null]],
  ]);
  assert.deepEqual(s.vias.map((v) => [v.id, v.net, v.route]), [['v1', 'sig', 'r1']]);
  assert.deepEqual(f.check.violations, []);
  assert.equal(copper(fab(settle(walled).design)), copper(f));
});

test('old stored copper with no attachments: the same board as before, left behind by a move until it has been settled once', () => {
  // As P20 stored it and with nothing moved, the copper is what it was, piece for piece.
  const f = fab(byHand());
  assert.equal(f.routing.followed, undefined);
  assert.deepEqual(manual(f).map((t) => [t.id, t.pts]), [['t1', byHand().fab.tracks[0].pts], ['t2', byHand().fab.tracks[1].pts]]);
  assert.equal(byHand().fab.tracks[0].ends, undefined);
  // A design saved after its part was moved has ends on no pad: nothing is attached, nothing moves, as before.
  const stale = place(place(byHand(), (byHandPlaced() as unknown as { pcb: Placed }).pcb), { r1: { x: 20.5, y: 6.5 } });
  const g = fab(stale);
  assert.equal(g.routing.followed, undefined);
  assert.deepEqual(manual(g).map((t) => t.pts), manual(f).map((t) => t.pts));
  assert.deepEqual(storedCopper(settle(stale).design).tracks.map((t) => t.ends), [[null, null], [null, { part: 'u1', pad: '3' }]]);
  // The PCB tab settles before it moves a part, and from then on the copper follows.
  const settled = settle(place(byHand(), (byHandPlaced() as unknown as { pcb: Placed }).pcb)).design;
  const h = fab(place(settled, { r1: { x: 20.5, y: 6.5 } }));
  assert.deepEqual(h.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.deepEqual(h.check.violations, []);
});

test('a footprint that changes and an auto-placed board that shifts are followed like a move', () => {
  // R1 becomes a 1206: its pads are further apart, the part has not moved.
  const bigger = { ...byHandPlaced(), components: byHandPlaced().components!.map((c) => (c.id === 'r1' ? { ...c, footprint: '1206' } : c)) } as Design;
  const f = fab(bigger);
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  at(manual(f)[0].pts[0], padOf(f, 'R1', '1'));
  assert.notEqual(padOf(f, 'R1', '1').x, padOf(fab(byHandPlaced()), 'R1', '1').x);
  assert.deepEqual(f.check.violations, []);

  // No stored places: a part added in front shifts the whole row, and the copper shifts with it as drawn.
  const auto = settle(byHand()).design;
  assert.equal((auto as unknown as { pcb?: unknown }).pcb, undefined);
  const more = { ...auto, components: [{ id: 'c9', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0805', x: 0, y: 0 }, ...auto.components!],
    nets: [...auto.nets!, { id: 'x', name: 'X', connections: [{ componentId: 'c9', pinId: 'Pin1' }] }] } as Design;
  const g = fab(more);
  assert.deepEqual(g.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  const dx = padOf(g, 'R1', '1').x - padOf(fab(auto), 'R1', '1').x;
  assert.ok(dx > 1);
  manual(g).forEach((t, i) => t.pts.forEach((p, k) => at(p, { x: byHand().fab.tracks[i].pts[k].x + dx, y: byHand().fab.tracks[i].pts[k].y })));
  at(g.routing.vias.find((v) => v.manual)!, { x: 16.75 + dx, y: 4 });
  assert.deepEqual(g.check.violations, []);
});

test('a locked net follows too: each locked track is laid again from its moved pad, and the board still passes', () => {
  const base = turned();
  const plain = fab(base);
  const gnd = plain.board.nets.findIndex((n) => n.name === 'GND');
  const locked = settle(lockNet(base, plain.board, plain.routing, gnd)).design;
  const before = fab(locked);
  assert.equal(copper(before), copper(fab(lockNet(base, plain.board, plain.routing, gnd))));
  assert.deepEqual(before.check.violations, []);
  // C1 has a ground pad; move it 2 mm.
  const c1 = (base as unknown as { pcb: Placed }).pcb.c1;
  const f = fab(place(locked, { c1: { x: c1.x + 2, y: c1.y + 1 } }));
  assert.ok(f.routing.followed && f.routing.followed.rerouted >= 1 && f.routing.followed.stretched === 0, JSON.stringify(f.routing.followed));
  const pad = f.board.pads.find((p) => f.board.parts[p.part].id === 'c1' && p.net === gnd)!;
  assert.ok(manual(f).some((t) => t.net === gnd && [t.pts[0], t.pts[t.pts.length - 1]].some((p) => Math.hypot(p.x - pad.x, p.y - pad.y) < 1e-6)));
  assert.equal(f.routing.unrouted.length, 0);
  assert.deepEqual(f.check.violations, []);
  assert.equal(copper(fab(settle(place(locked, { c1: { x: c1.x + 2, y: c1.y + 1 } })).design)), copper(f));
});

test('locked nets, every part on them moved three ways: every connection is still made, and what was laid again is clean', (t) => {
  const base = turned();
  const plain = fab(base);
  const pcb = (base as unknown as { pcb: Placed }).pcb;
  let moves = 0;
  let failed = 0;
  let added = 0;
  let relaid = 0;
  for (const name of ['GND', 'VCC']) {
    const n = plain.board.nets.findIndex((x) => x.name === name);
    const locked = settle(lockNet(base, plain.board, plain.routing, n)).design;
    const was = new Map(manual(fab(locked)).map((x) => [x.id, JSON.stringify(x.pts)]));
    for (const part of plain.board.parts.filter((p) => p.pads.some((i) => plain.board.pads[i].net === n))) {
      for (const [dx, dy] of [[2, 1], [-3, 0], [0, 4]]) {
        const f = fab(place(locked, { [part.id]: { ...pcb[part.id], x: pcb[part.id].x + dx, y: pcb[part.id].y + dy } }));
        const label = `${name}, ${part.ref} by ${dx}, ${dy}`;
        moves += 1;
        assert.equal(f.routing.unrouted.length, 0, label);
        assert.equal(f.routing.followed?.stretched || 0, 0, label);
        assert.equal(f.check.violations.filter((v) => v.kind === 'open' || v.kind === 'manual').length, 0, label);
        // Each track that was laid again, measured on its own against the pads and the rest of the stored copper.
        const fixed = { tracks: manual(f), vias: f.routing.vias.filter((v) => v.manual) };
        for (const x of manual(f).filter((y) => was.get(y.id!) !== JSON.stringify(y.pts))) {
          relaid += 1;
          for (let k = 1; k < x.pts.length; k++) assert.equal(drawnFault(f.board, f.routing.rules, fixed, { net: x.net, layers: [x.layer], a: x.pts[k - 1], b: x.pts[k], width: x.width }), '', `${label}: ${x.id}`);
        }
        if (!f.check.ok) failed += 1;
        if (f.routing.tracks.some((x) => x.net === n && !x.manual)) added += 1;
      }
    }
  }
  assert.ok(moves >= 50 && relaid >= moves);
  // A branch that ended on a track, not on a pad, stays where it is: sometimes the moved part lands on it.
  t.diagnostic(`${moves} moves, ${relaid} locked tracks laid again, none stretched; the check failed after ${failed} (a branch left behind under the moved part); the autorouter re-made a connection after ${added}`);
});

test('the single-connection search: it keeps to the layers it is given and says when there is no way', () => {
  const d = { ...byHandPlaced(), fab: undefined } as Design;
  const b = board(d);
  const rules = routeRulesOf(d, b);
  const net = b.nets.findIndex((n) => n.name === 'D13');
  const [p, q] = b.nets[net].pads.map((i) => b.pads[i]);            // the header pin (through-hole) and R1's pad (surface-mount)
  const top = routeBoard(b, rules, { connect: { net, a: { x: p.x, y: p.y, layers: [0] }, b: { x: q.x, y: q.y, layers: [0] }, layers: [0] } });
  assert.deepEqual([top.routed, top.connections, top.tracks.length, top.vias.length, top.tracks[0].layer], [1, 1, 1, 0, 0]);
  at(top.tracks[0].pts[0], p);
  at(top.tracks[0].pts[top.tracks[0].pts.length - 1], q);
  // Asked to leave the header on the bottom, it needs both layers and a via.
  const both = routeBoard(b, rules, { connect: { net, a: { x: p.x, y: p.y, layers: [1] }, b: { x: q.x, y: q.y, layers: [0] } } });
  assert.deepEqual([both.routed, both.tracks.map((t) => t.layer), both.vias.length], [1, [1, 0], 1]);
  // With the top layer alone that is impossible, and nothing is drawn.
  const none = routeBoard(b, rules, { connect: { net, a: { x: p.x, y: p.y, layers: [1] }, b: { x: q.x, y: q.y, layers: [0] }, layers: [1] } });
  assert.deepEqual([none.routed, none.tracks.length, none.vias.length], [0, 0, 0]);
  // It is the same search every time, and the board's own nets are not routed by it.
  assert.deepEqual(routeBoard(b, rules, { connect: { net, a: { x: p.x, y: p.y, layers: [1] }, b: { x: q.x, y: q.y, layers: [0] } } }), both);
});

test('drawing: a piece is measured against pads, stored copper, the edge and the holes before it is stored', () => {
  const f = fab(byHandPlaced());
  const rules = f.routing.rules;
  const fixed = { tracks: manual(f), vias: f.routing.vias.filter((v) => v.manual) };
  const sig = f.board.nets.findIndex((n) => n.name === 'D13');
  const led = f.board.nets.findIndex((n) => n.name === 'LEDA');
  const a = padOf(f, 'R1', '1');
  const other = padOf(f, 'R1', '2');
  const seg = (net: number, layer: number, p: { x: number; y: number }, q: { x: number; y: number }, width = 0.25) => drawnFault(f.board, rules, fixed, { net, layers: [layer], a: p, b: q, width });
  // Clear: straight down from the pad.
  assert.equal(seg(sig, 0, a, { x: a.x, y: a.y + 3 }), '');
  // Across the next pad, which is another net's.
  assert.equal(seg(sig, 0, a, { x: other.x + 2, y: other.y }), 'touches R1 pad 2');
  // Past it 0.1 mm away: the distance and the rule, as the check words them.
  const y = other.y + other.h / 2 + 0.1 + 0.125;
  assert.equal(seg(sig, 0, { x: a.x, y }, { x: other.x + 2, y }), 'is 0.1 mm from R1 pad 2; the rule is 0.2 mm');
  const gap = gapBetween({ t: 's', ax: a.x, ay: y, bx: other.x + 2, by: y, r: 0.125 }, { t: 'r', x0: other.x - other.w / 2, y0: other.y - other.h / 2, x1: other.x + other.w / 2, y1: other.y + other.h / 2 });
  near(gap, 0.1);
  // The same stroke on the bottom layer passes: the pad is surface-mount.
  assert.equal(seg(sig, 1, { x: a.x, y }, { x: other.x + 2, y }), '');
  // Stored copper of another net counts, on its layer and through its via; the net's own does not.
  assert.equal(seg(led, 1, { x: 18, y: 3 }, { x: 18, y: 5 }), 'touches a D13 track');
  assert.equal(seg(led, 0, { x: 15, y: 4 }, { x: 16.2, y: 4 }), 'is 0.025 mm from a D13 via; the rule is 0.2 mm');
  assert.equal(seg(sig, 1, { x: 18, y: 3 }, { x: 18, y: 5 }), '');
  // A via is a round piece on every layer.
  const via = (dy: number) => drawnFault(f.board, rules, fixed, { net: sig, layers: [0, 1], a: { x: other.x, y: other.y + dy }, b: { x: other.x, y: other.y + dy }, width: 0.8 });
  assert.equal(via(1.1), '');
  assert.equal(via(1), 'is 0.125 mm from R1 pad 2; the rule is 0.2 mm');
  // The edge and the mounting holes.
  const o = f.board.outline;
  assert.equal(seg(sig, 0, { x: 10, y: 6 }, { x: 10, y: o.maxY - 0.325 }), 'is 0.2 mm from the board edge; copper must stay 0.5 mm inside');
  const hole = f.board.holes[0];
  assert.equal(seg(sig, 1, { x: hole.x + hole.d / 2 + 0.225, y: hole.y - 1 }, { x: hole.x + hole.d / 2 + 0.225, y: hole.y + 1 }), 'is 0.1 mm from a mounting hole; copper must stay 0.3 mm clear');
  // What it says is what the check says once the piece is stored.
  const stored = fab(addRoute(byHandPlaced(), 'sig', 0.25, [{ x: a.x, y: a.y, layer: 0 }, { x: a.x, y, layer: 0 }, { x: other.x + 2, y, layer: 0 }], { d: 0.8, drill: 0.4 }));
  assert.match(stored.check.violations.map((v) => v.text).join(' | '), /is 0\.1 mm from (R1 pad 2|D13 hand-drawn track) on the top layer; the rule is 0\.2 mm/);
});

test('the status clause names what was done and how many', () => {
  assert.equal(followText(NONE), '');
  assert.equal(followText({ moved: 0, rerouted: 1, stretched: 0 }), 'hand-drawn or locked copper followed its pads: 1 connection re-routed');
  assert.equal(followText({ moved: 1, rerouted: 0, stretched: 0 }), 'hand-drawn or locked copper followed its pads: 1 connection moved whole');
  assert.equal(followText({ moved: 2, rerouted: 3, stretched: 1 }), 'hand-drawn or locked copper followed its pads: 3 connections re-routed, 2 moved whole, 1 stretched (no clear path: see the check)');
  assert.equal(mixed().components!.length, 15);
});
