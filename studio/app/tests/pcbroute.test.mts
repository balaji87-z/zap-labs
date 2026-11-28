// Router and copper check unit tests (P18; rip-up and retry P20). The router's
// claim is small: every connection is either real copper that keeps the rules,
// or it is reported as not routed. These tests hold it to that on several
// boards with the check that does not use the router's grid, and then hold
// the check to its own claim by breaking good copper and watching it notice.
// Run: node --test studio/app/tests/pcbroute.test.mts
// The random run takes more boards on request and prints what it measured:
//   ROUTE_BOARDS=3000 node --test studio/app/tests/pcbroute.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { routeBoard, routeRulesOf, spanningTree } from '../src/canvas/pcbroute.ts';
import type { Routing } from '../src/canvas/pcbroute.ts';
import { checkBoard, gapBetween } from '../src/canvas/pcbcheck.ts';
import { blink, boxed, caged, crossed, mixed, overlapped } from './fab-fixtures.mts';

const fab = (d: Design, opts?: Parameters<typeof fabOf>[2]) => fabOf(d, refdesMap(listComps(d)), opts);
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const copy = (r: Routing): Routing => JSON.parse(JSON.stringify(r));

test('rules: defaults, a width rule, a clearance rule, and nothing under the fab minimum', () => {
  const d = blink();
  const b = boardOf(d, refdesMap(listComps(d)));
  const plain = routeRulesOf(d, b);
  assert.deepEqual(plain.nets[0], { width: 0.25, clearance: 0.2 });
  assert.deepEqual([plain.viaDrill, plain.viaDia, plain.edge, plain.hole], [0.4, 0.8, 0.5, 0.3]);

  d.meta = { rules: { minTraceMm: 0.3, minClearanceMm: 0.25, minDrillMm: 0.5, rules: [
    { id: '1', sel: 'net == "D13"', prop: 'width', mm: 0.6 },
    { id: '2', sel: 'net == "LEDA"', prop: 'width', mm: 0.1 },          // under the minimum
    { id: '3', sel: 'net == "GND"', prop: 'clearance', mm: 0.4 },
  ] } };
  const r = routeRulesOf(d, b);
  const byName = (name: string) => r.nets[b.nets.findIndex((n) => n.name === name)];
  assert.deepEqual(byName('D13'), { width: 0.6, clearance: 0.25 });
  assert.deepEqual(byName('LEDA'), { width: 0.3, clearance: 0.25 });
  assert.deepEqual(byName('GND'), { width: 0.3, clearance: 0.4 });
  assert.deepEqual([r.minTrace, r.minClearance, r.viaDrill, r.viaDia], [0.3, 0.25, 0.5, 0.9]);

  // A net's own width field counts too.
  const own = blink();
  own.nets![0].width = '0.5';
  assert.equal(routeRulesOf(own, b).nets[0].width, 0.5);
});

test('spanningTree joins n pads with n − 1 shortest links', () => {
  const pads = [[0, 0], [10, 0], [10, 1], [0, 1]].map(([x, y], index) => ({ index, x, y })) as never;
  const tree = spanningTree(pads, [0, 1, 2, 3]);
  assert.equal(tree.length, 3);
  near(tree.reduce((s, e) => s + e.len, 0), 12);
  assert.deepEqual(spanningTree(pads, [2]), []);
});

for (const [name, make] of Object.entries({ blink, mixed, crossed })) {
  test(`${name}: every connection is routed and the independent check passes`, () => {
    const f = fab(make());
    assert.equal(f.routing.unrouted.length, 0);
    assert.equal(f.routing.routed, f.routing.connections);
    assert.ok(f.routing.connections > 0);
    assert.deepEqual(f.check.violations, []);
    assert.equal(f.check.ok, true);
    assert.ok(f.check.pairs > 0);
    assert.ok(f.check.minGap! >= f.check.minGapRule - 1e-6, `smallest gap ${f.check.minGap}`);
    // Tracks are real polylines on one of two layers, at the rule's width.
    for (const t of f.routing.tracks) {
      assert.ok(t.pts.length >= 2 && (t.layer === 0 || t.layer === 1));
      assert.equal(t.width, f.routing.rules.nets[t.net].width);
    }
  });
}

test('routing is deterministic', () => {
  assert.deepEqual(fab(mixed()).routing, fab(mixed()).routing);
  assert.deepEqual(fab(crossed()).routing, fab(crossed()).routing);
});

test('crossed nets need the second layer: vias appear and both layers carry copper', () => {
  const f = fab(crossed());
  assert.ok(f.routing.tracks.some((t) => t.layer === 0));
  assert.ok(f.routing.tracks.some((t) => t.layer === 1));
  // Every pad here is through-hole, so the layers can also change at the pads.
  for (const v of f.routing.vias) assert.deepEqual([v.d, v.drill], [0.8, 0.4]);
  // A surface-mount board that must cross has no such way out: it needs vias.
  const smd = fab(mixed());
  assert.ok(smd.routing.vias.length > 0);
  assert.ok(smd.routing.tracks.some((t) => t.layer === 1));
});

test('a caged pad is reported as not routed; nothing is drawn for it and nothing is too close', () => {
  const f = fab(caged());
  assert.equal(f.routing.connections, 2);
  assert.equal(f.routing.routed, 0);
  assert.deepEqual(f.routing.unrouted.map((u) => [f.board.nets[u.net].name, u.reason]).sort(), [['RET', 'no-path'], ['SIG', 'no-path']]);
  assert.equal(f.routing.tracks.length, 0);
  assert.equal(f.check.ok, true);
  // Without the wide-clearance rule the same board routes.
  const d = caged();
  d.meta = {};
  const free = fab(d);
  assert.equal(free.routing.unrouted.length + free.routing.routed, 2);
  assert.equal(free.check.ok, true);
});

test('pads dragged too close fail the check by name and distance', () => {
  const f = fab(overlapped());
  assert.equal(f.check.ok, false);
  const hit = f.check.violations.find((v) => v.kind === 'clearance');
  assert.match(hit!.text, /^R1 pad 2 is 0\.1 mm from R2 pad 1 on the top layer; the rule is 0\.2 mm/);
  // A pad laid on a pad of another net: the router will not start a track
  // from copper that is already in breach.
  const d = overlapped();
  (d as { pcb?: unknown }).pcb = { r1: { x: 10, y: 10 }, r2: { x: 11.825, y: 10 } };   // R2's pad 1 exactly on R1's pad 2
  const stacked = fab(d);
  assert.deepEqual(stacked.routing.unrouted.map((u) => u.reason), ['blocked']);
  assert.ok(stacked.check.violations.some((v) => /touches/.test(v.text)));
});

test('the search budget ends the routing and says so', () => {
  const f = fab(crossed(), { budget: 200 });
  assert.ok(f.routing.unrouted.length > 0);
  assert.ok(f.routing.unrouted.every((u) => u.reason === 'budget'));
  assert.ok(f.routing.expansions <= 200 + 12);
  assert.equal(f.check.ok, true);          // what was routed is still clean
  const one = fab(crossed(), { perConnection: 5 });
  assert.ok(one.routing.unrouted.some((u) => u.reason === 'budget'));
});

test('the grid coarsens for a very large board; what it routes is still clean', () => {
  const far = (pcb: unknown): Design => ({
    components: [
      { id: 'a', type: 'generic', name: 'Connector A', x: 0, y: 0 },
      { id: 'b', type: 'generic', name: 'Connector B', x: 0, y: 200 },
    ],
    nets: ['P1', 'P2', 'P3'].map((p, i) => ({ id: `n${i}`, name: `N${i}`, connections: [{ componentId: 'a', pinId: p }, { componentId: 'b', pinId: p }] })),
    pcb,
  } as Design);
  const big = fab(far({ a: { x: 0, y: 0 }, b: { x: 500, y: 250 } }));
  assert.equal(big.routing.grid, 0.5);
  assert.equal(big.routing.unrouted.length, 0);
  assert.equal(big.check.ok, true);
  assert.equal(fab(far({ a: { x: 0, y: 0 }, b: { x: 50, y: 25 } })).routing.grid, 0.25);
  // On the coarse grid a small chip pad may be out of reach. That is reported.
  const d = blink();
  (d as { pcb?: unknown }).pcb = { u1: { x: 0, y: 0 }, r1: { x: 300, y: 150 }, d1: { x: 600, y: 300 } };
  const chips = fab(d);
  assert.equal(chips.routing.grid, 0.5);
  assert.equal(chips.routing.routed + chips.routing.unrouted.length, chips.routing.connections);
  assert.equal(chips.check.ok, true);
});

test('a wide power net and a wide clearance are both honoured', () => {
  const d = mixed();
  d.meta = { rules: { rules: [
    { id: '1', sel: 'net == "VCC"', prop: 'width', mm: 0.8 },
    { id: '2', sel: 'net == "GND"', prop: 'width', mm: 0.8 },
    { id: '3', sel: 'net == "DATA"', prop: 'clearance', mm: 0.45 },
  ] } };
  const f = fab(d);
  const vcc = f.board.nets.findIndex((n) => n.name === 'VCC');
  assert.ok(f.routing.tracks.filter((t) => t.net === vcc).every((t) => t.width === 0.8));
  assert.deepEqual(f.check.violations, []);
  // Whatever could not be routed at these widths is reported, not squeezed in.
  assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections);
});

test('a net with a wide clearance does not make its neighbours keep it from each other', () => {
  // A 0.6 mm track into an 0402 pad whose twin, 0.4 mm away, is on an ordinary
  // net: legal at 0.2 mm, whatever a third net elsewhere on the board asks for.
  const d = {
    components: [
      { id: 'j', type: 'generic', name: 'Connector', x: 0, y: 0 },
      { id: 'c', type: 'capacitor', name: 'Capacitor', footprint: '0402', x: 0, y: 200 },
    ],
    nets: [
      { id: 'a', name: 'WIDE', connections: [{ componentId: 'j', pinId: 'P1' }, { componentId: 'c', pinId: 'Pin1' }] },
      { id: 'b', name: 'PLAIN', connections: [{ componentId: 'j', pinId: 'P2' }, { componentId: 'c', pinId: 'Pin2' }] },
      { id: 'k', name: 'SHY', connections: [{ componentId: 'j', pinId: 'P3' }, { componentId: 'j', pinId: 'P4' }] },
    ],
    meta: { rules: { rules: [{ id: '1', sel: 'net == "WIDE"', prop: 'width', mm: 0.6 }, { id: '2', sel: 'net == "SHY"', prop: 'clearance', mm: 0.4 }] } },
    pcb: { j: { x: 20, y: 10 }, c: { x: 20.3, y: 20.1 } },
  } as Design;
  const f = fab(d, { ripup: 0 });
  assert.deepEqual(f.routing.unrouted, []);
  assert.deepEqual(f.check.violations, []);
  assert.ok(f.routing.tracks.some((t) => t.width === 0.6));
  // The same pad beside a net that does ask for 0.4 mm: the track would stand
  // 0.38 mm from it, so the connection is refused, not squeezed in.
  d.meta = { rules: { rules: [{ id: '1', sel: 'net == "WIDE"', prop: 'width', mm: 0.6 }, { id: '2', sel: 'net == "PLAIN"', prop: 'clearance', mm: 0.4 }] } };
  const shy = fab(d);
  assert.deepEqual(shy.routing.unrouted.map((u) => [shy.board.nets[u.net].name, u.reason]), [['WIDE', 'blocked']]);
  assert.equal(shy.check.ok, true);
});

// ── rip-up and retry ────────────────────────────────────────────────────────

test('boxed: one pass leaves a connection with no path; rip-up routes it, and the check passes', () => {
  const once = fab(boxed(), { ripup: 0 });
  assert.deepEqual(once.routing.unrouted.map((u) => [once.board.nets[u.net].name, u.reason]), [['N3', 'no-path']]);
  assert.equal(once.routing.ripup, undefined);
  assert.equal(once.check.ok, true);

  const f = fab(boxed());
  assert.deepEqual(f.routing.unrouted, []);
  assert.equal(f.routing.routed, f.routing.connections);
  assert.deepEqual(f.routing.ripup, { tried: 1, kept: 1 });
  assert.deepEqual(f.check.violations, []);
  assert.ok(f.check.minGap! >= f.check.minGapRule - 1e-6);
  // The nets that were not in the way kept the copper the first pass gave them.
  const sameNet = (r: Routing, net: number) => JSON.stringify(r.tracks.filter((t) => t.net === net));
  const moved = f.board.nets.map((_, i) => i).filter((i) => sameNet(f.routing, i) !== sameNet(once.routing, i));
  assert.ok(moved.length >= 2 && moved.length < f.board.nets.length, `nets with different copper: ${moved.join(', ')}`);
  assert.deepEqual(fab(boxed()).routing, f.routing);          // and the same every time
});

test('a retry that does not help is taken back: the copper is what one pass gave', () => {
  // Fenced in by pads: there is no way even across other nets' tracks, so nothing is taken up.
  const fenced = fab(caged());
  assert.deepEqual(fenced.routing.ripup, { tried: 2, kept: 0 });
  assert.deepEqual({ ...fenced.routing, ripup: undefined, expansions: 0 }, { ...fab(caged(), { ripup: 0 }).routing, ripup: undefined, expansions: 0 });
  // Here tracks are taken up, the retry leaves as many unrouted as before, and
  // every track and via goes back where it was.
  const d = randomBoard(1401);
  const once = fab(d, { ripup: 0 });
  const f = fab(d);
  assert.ok(f.routing.ripup!.tried > 0 && f.routing.ripup!.kept === 0, JSON.stringify(f.routing.ripup));
  assert.ok(f.routing.expansions > once.routing.expansions);
  assert.deepEqual(f.routing.tracks, once.routing.tracks);
  assert.deepEqual(f.routing.vias, once.routing.vias);
  assert.deepEqual(f.routing.unrouted, once.routing.unrouted);
  assert.equal(f.check.ok, true);
});

test('rip-up is bounded: no attempts when asked for none, none past the budget, and never double the search', () => {
  assert.equal(fab(boxed(), { ripup: 0 }).routing.ripup, undefined);
  // A connection the budget cut short is not retried: there is nothing left to retry it with.
  const cut = fab(crossed(), { budget: 200 });
  assert.equal(cut.routing.ripup, undefined);
  for (const seed of [1401, 1642, 2788]) {
    const d = randomBoard(seed);
    const once = fab(d, { ripup: 0 }).routing.expansions;
    const f = fab(d);
    assert.ok(f.routing.ripup!.tried <= 40);
    assert.ok(f.routing.expansions <= once + Math.max(150_000, once) + 40, `board ${seed}: ${f.routing.expansions} after ${once}`);
  }
});

test('exact gaps between the shapes copper is made of', () => {
  const c = (x: number, y: number, r: number) => ({ t: 'c' as const, x, y, r });
  const r = (x0: number, y0: number, x1: number, y1: number) => ({ t: 'r' as const, x0, y0, x1, y1 });
  const s = (ax: number, ay: number, bx: number, by: number, rad: number) => ({ t: 's' as const, ax, ay, bx, by, r: rad });
  near(gapBetween(c(0, 0, 1), c(5, 0, 1)), 3);
  near(gapBetween(c(0, 0, 1), r(2, -1, 4, 1)), 1);
  near(gapBetween(r(2, -1, 4, 1), c(0, 0, 1)), 1);                 // either order
  near(gapBetween(c(5, 4, 0.5), r(0, 0, 2, 0)), Math.hypot(3, 4) - 0.5);   // off a corner
  near(gapBetween(c(0, 3, 1), s(-5, 0, 5, 0, 0.5)), 1.5);
  near(gapBetween(r(0, 0, 1, 1), r(4, 5, 6, 6)), 5);               // corner to corner
  near(gapBetween(r(0, 0, 2, 2), r(1, 1, 3, 3)), 0);               // overlapping
  near(gapBetween(s(0, 0, 10, 0, 0.1), s(0, 1, 10, 1, 0.1)), 0.8); // parallel tracks
  near(gapBetween(s(0, 0, 10, 10, 0.1), s(0, 10, 10, 0, 0.1)), -0.2);   // crossing
  near(gapBetween(s(0, 0, 4, 0, 0.1), s(4, 0, 4, 5, 0.1)), -0.2);  // meeting end to end
  near(gapBetween(r(0, 0, 2, 2), s(-3, 1, 5, 1, 0.1)), -0.1);      // straight through a pad
  near(gapBetween(r(0, 0, 2, 2), s(3, -1, 3, 3, 0.25)), 0.75);
  near(gapBetween(s(0, 0, 0, 0, 0.5), c(3, 4, 1)), 3.5);           // a zero-length stroke is a dot
});

// ── the check notices broken copper ───────────────────────────────────────────

test('check: a deleted track is an open connection', () => {
  const f = fab(blink());
  const r = copy(f.routing);
  const cut = r.tracks.shift()!;
  const report = checkBoard(f.board, r);
  assert.equal(report.ok, false);
  assert.ok(report.violations.some((v) => v.kind === 'open' && v.text.includes(f.board.nets[cut.net].name)), report.violations.map((v) => v.text).join(' | '));
});

test('check: a track that stops short of its pad is an open connection', () => {
  const f = fab(blink());
  const r = copy(f.routing);
  const t = r.tracks[0];
  const a = t.pts[t.pts.length - 2];
  const b = t.pts[t.pts.length - 1];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  // Pull the last point back far enough to clear the pad it ended in.
  t.pts[t.pts.length - 1] = { x: a.x + (b.x - a.x) * Math.max(0, (len - 3) / len), y: a.y + (b.y - a.y) * Math.max(0, (len - 3) / len) };
  t.pts.splice(0, t.pts.length - 2);
  assert.ok(checkBoard(f.board, r).violations.some((v) => v.kind === 'open'));
});

test('check: a track laid across another net is a clearance violation', () => {
  const f = fab(mixed());
  const r = copy(f.routing);
  // A stroke from one net's pad to a pad of a different net, on the top layer.
  const a = f.board.pads.find((p) => p.net === 0)!;
  const b = f.board.pads.find((p) => p.net > 0)!;
  r.tracks.push({ net: 0, layer: 0, width: 0.25, pts: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }] });
  const report = checkBoard(f.board, r);
  assert.equal(report.ok, false);
  assert.ok(report.violations.some((v) => v.kind === 'clearance' && /touches/.test(v.text)));
  assert.ok(report.minGap! <= 0);
});

test('check: a track nudged 0.1 mm towards its neighbour is caught, with the distance', () => {
  const d: Design = {
    components: [
      { id: 'a', type: 'generic', name: 'Connector A', x: 0, y: 0 },
      { id: 'b', type: 'generic', name: 'Connector B', x: 0, y: 200 },
    ],
    nets: ['P1', 'P2'].map((p, i) => ({ id: `n${i}`, name: `N${i}`, connections: [{ componentId: 'a', pinId: p }, { componentId: 'b', pinId: p }] })),
    pcb: { a: { x: 10, y: 10 }, b: { x: 10, y: 30 } },
  } as Design;
  const f = fab(d);
  assert.equal(f.check.ok, true);
  const r = copy(f.routing);
  // Slide net 0's copper sideways until it is 0.15 mm from net 1's pad.
  const other = f.board.pads.find((p) => p.net === 1)!;
  const t = r.tracks.find((x) => x.net === 0)!;
  const shift = (other.x - other.w / 2 - 0.15 - t.width / 2) - t.pts[0].x;
  for (const p of t.pts) p.x += shift;
  const report = checkBoard(f.board, r);
  const hit = report.violations.find((v) => v.kind === 'clearance');
  assert.ok(hit, report.violations.map((v) => v.text).join(' | '));
  assert.match(hit!.text, /is 0\.15 mm from .* the rule is 0\.2 mm/);
});

test('check: copper off the board, on a mounting hole, or too thin is caught', () => {
  const f = fab(blink());
  const o = f.board.outline;
  const edge = copy(f.routing);
  edge.tracks.push({ net: 0, layer: 1, width: 0.25, pts: [{ x: o.minX + 0.3, y: o.minY + 10 }, { x: o.minX + 0.3, y: o.minY + 11 }] });
  assert.ok(checkBoard(f.board, edge).violations.some((v) => v.kind === 'edge' && /0\.175 mm from the board edge/.test(v.text)));

  const hole = copy(f.routing);
  hole.vias.push({ net: 0, x: f.board.holes[0].x + 2.1, y: f.board.holes[0].y, d: 0.8, drill: 0.4 });
  const hv = checkBoard(f.board, hole).violations;
  assert.ok(hv.some((v) => v.kind === 'hole' && /0\.1 mm from a mounting hole/.test(v.text)), hv.map((v) => v.text).join(' | '));
  const close = copy(f.routing);
  close.vias.push({ net: 0, x: f.board.holes[0].x + 1.9, y: f.board.holes[0].y, d: 0.8, drill: 0.4 });
  assert.ok(checkBoard(f.board, close).violations.some((v) => v.kind === 'drill' && /0\.1 mm apart/.test(v.text)));

  const thin = copy(f.routing);
  thin.tracks[0].width = 0.1;
  assert.ok(checkBoard(f.board, thin).violations.some((v) => v.kind === 'width' && /0\.1 mm wide; the minimum is 0\.2 mm/.test(v.text)));
});

test('routeBoard alone never leaves the board or the rules, on a board with no nets at all', () => {
  const d: Design = { components: [{ id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0603', x: 0, y: 0 }] };
  const f = fab(d);
  assert.deepEqual([f.routing.connections, f.routing.routed, f.routing.tracks.length], [0, 0, 0]);
  assert.equal(f.check.ok, true);
  near(f.check.minGap!, 0.85);             // the lone resistor's own two pads
  const b = boardOf({}, new Map());
  const empty = checkBoard(b, routeBoard(b, routeRulesOf({}, b)));
  assert.deepEqual([empty.ok, empty.features, empty.minGap], [true, 0, null]);
});

// ── many boards ─────────────────────────────────────────────────────────────

// A fixed sequence per seed, so a failure names a board that can be built again.
// Even seeds are placed by hand, anywhere, at any quarter turn: parts may collide.
function randomBoard(seed: number): Design {
  const rng = (from: number) => { let s = from >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  const kinds = [
    { type: 'resistor', name: 'Resistor', fps: ['0402', '0603', '0805', '1206', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'capacitor', name: 'Capacitor', fps: ['0402', '0603', '0805', '1206', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'led', name: 'LED', fps: ['0603', '0805', 'THT'], pins: ['Anode', 'Cathode'] },
    { type: 'button', name: 'Button', fps: [''], pins: ['Pin1', 'Pin2', 'Pin3', 'Pin4'] },
    { type: 'potentiometer', name: 'Potentiometer', fps: ['THT', 'Panel'], pins: ['Pin1', 'Wiper', 'Pin3'] },
    { type: 'module', name: 'Arduino Uno', fps: [''], pins: ['D2', 'D3', 'D4', 'D5', 'A0', 'A1', 'GND', '5V'] },
    { type: 'generic', name: 'Sensor', fps: [''], pins: ['VCC', 'GND', 'SDA', 'SCL'] },
  ];
  const r = rng(seed);
  const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
  const components: Design['components'] = [];
  const pins: Array<[string, string]> = [];
  const pcb: Record<string, { x: number; y: number; rot: number }> = {};
  const byHand = seed % 2 === 0;
  for (let i = 0; i < 3 + Math.floor(r() * 14); i++) {
    const k = pick(kinds);
    components.push({ id: `c${i}`, type: k.type, name: k.name, footprint: pick(k.fps) || undefined, x: i * 100, y: 0 });
    for (const p of k.pins) if (r() < 0.8) pins.push([`c${i}`, p]);
    if (byHand) pcb[`c${i}`] = { x: Math.round(r() * 120) / 2, y: Math.round(r() * 90) / 2, rot: pick([0, 90, 180, 270]) };
  }
  for (let i = pins.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pins[i], pins[j]] = [pins[j], pins[i]]; }
  const nets: NonNullable<Design['nets']> = [];
  for (let i = 0; i < pins.length;) {
    const len = 1 + Math.floor(r() * 5);
    nets.push({ id: `n${nets.length}`, name: `N${nets.length}`, connections: pins.slice(i, i + len).map(([componentId, pinId]) => ({ componentId, pinId })) });
    i += len;
  }
  const d = { components, nets, ...(byHand ? { pcb } : {}) } as Design;
  if (seed % 3 === 0) d.meta = { rules: { rules: [{ id: 'a', sel: 'net == "N0"', prop: 'width', mm: 0.6 }, { id: 'b', sel: 'net == "N1"', prop: 'clearance', mm: 0.4 }] } };
  return d;
}

/** The same parts packed in rows with `gap` mm between their courtyards. */
function packed(d: Design, gap: number): Design {
  const b = boardOf(d, refdesMap(listComps(d)));
  const perRow = Math.max(3, Math.ceil(Math.sqrt(b.parts.length)));
  const pcb: Record<string, { x: number; y: number }> = {};
  let x = 0;
  let y = 0;
  let rowH = 0;
  b.parts.forEach((p, n) => {
    const w = p.box.maxX - p.box.minX;
    const h = p.box.maxY - p.box.minY;
    pcb[p.id] = { x: Math.round((x + w / 2) * 2) / 2, y: Math.round((y + h / 2) * 2) / 2 };
    x += w + gap;
    rowH = Math.max(rowH, h);
    if ((n + 1) % perRow === 0) { x = 0; y += rowH + gap; rowH = 0; }
  });
  return { ...d, pcb } as Design;
}

// Pads thrown onto each other are the placement's fault and are reported;
// anything involving a track or a via, or a connection that is claimed and
// not made, would be the router's.
const routerFaults = (f: ReturnType<typeof fab>) => f.check.violations.filter((v) => /track|via/.test(v.text) || v.kind === 'open' || v.kind === 'width');

test('random boards: whatever the router draws, the check finds no fault in it', (t) => {
  const boards = Number(process.env.ROUTE_BOARDS) || 40;
  let connections = 0;
  let routed = 0;
  let before = 0;
  let ms = 0;
  let slowest = 0;
  const reasons: Record<string, number> = {};
  for (let seed = 1; seed <= boards; seed++) {
    const d = randomBoard(seed);
    const t0 = performance.now();
    const f = fab(d);
    const took = performance.now() - t0;
    ms += took;
    slowest = Math.max(slowest, took);
    connections += f.routing.connections;
    routed += f.routing.routed;
    for (const u of f.routing.unrouted) reasons[u.reason] = (reasons[u.reason] || 0) + 1;
    assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections, `board ${seed}`);
    assert.deepEqual(routerFaults(f), [], `board ${seed}`);
    if (seed % 2) assert.equal(f.check.ok, true, `board ${seed}: an auto-placed board has no fault at all`);
    // Rip-up never leaves more unrouted than routing each connection once.
    if (f.routing.ripup) {
      const once = fab(d, { ripup: 0 });
      before += once.routing.routed;
      assert.ok(f.routing.routed >= once.routing.routed, `board ${seed}: ${f.routing.routed} with rip-up, ${once.routing.routed} without`);
    } else before += f.routing.routed;
  }
  t.diagnostic(`${boards} boards, ${connections} connections: ${connections - routed} unrouted (${(100 * (connections - routed) / connections).toFixed(3)} %), ${connections - before} without rip-up; left as ${JSON.stringify(reasons)}; ${(ms / boards).toFixed(1)} ms a board, slowest ${slowest.toFixed(0)} ms`);
  assert.ok(connections > 300 && routed / connections > 0.9, `${routed} of ${connections} routed`);
});

test('packed boards that one pass cannot finish: rip-up finishes them, and the check finds no fault in it', () => {
  // Seeds whose boards, packed 0.51 mm apart, leave a connection with no path after one pass.
  for (const seed of [53, 921, 2981, 3449, 4291, 4629, 5107, 5515]) {
    const d = packed(randomBoard(seed), 0.51);
    const off = fab(d, { ripup: 0 });
    const on = fab(d);
    assert.ok(off.routing.unrouted.length > 0 && off.routing.unrouted.every((u) => u.reason === 'no-path'), `board ${seed}`);
    assert.deepEqual(on.routing.unrouted, [], `board ${seed}`);
    assert.equal(on.check.ok, true, `board ${seed}`);
    assert.equal(off.check.ok, true, `board ${seed}`);
    assert.ok(on.routing.ripup!.kept >= 1);
  }
});
