// Router, ground pour, hand-drawn copper and copper check unit tests (P18; P20). The router's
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
import { pourOf, groundNetOf, fabSettingsOf, THERMAL_GAP } from '../src/canvas/pcbpour.ts';
import { addRoute, deleteStored, deleteTrack, lockNet, manualCopperOf, storedCopper, unlockNet } from '../src/canvas/pcbmanual.ts';
import { fabBlocked, fabChecklist } from '../src/panels/exporters.ts';
import { blink, boxed, byHand, caged, crossed, mixed, overlapped, poured } from './fab-fixtures.mts';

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

// ── ground pour ─────────────────────────────────────────────────────────────

const padShape = (p: { x: number; y: number; w: number; h: number; shape: string }) => (p.shape === 'circle'
  ? { t: 'c' as const, x: p.x, y: p.y, r: p.w / 2 }
  : { t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2 });
const rectShape = (r: { x0: number; y0: number; x1: number; y1: number }) => ({ t: 'r' as const, ...r });

test('pour: off unless the design asks for it; on, it only adds ground copper to the bottom layer', () => {
  assert.equal(fabSettingsOf(mixed()).pour, false);
  assert.equal(fabSettingsOf({ fab: { pour: 'yes' } } as never).pour, false);     // only true switches it on
  const plain = fab(mixed());
  assert.equal(plain.routing.pours, undefined);
  const f = fab(poured(mixed)());
  assert.equal(f.routing.pours!.length, 1);
  const pour = f.routing.pours![0];
  assert.equal(f.board.nets[pour.net].name, 'GND');
  assert.equal(pour.net, groundNetOf(f.board));
  assert.equal(pour.layer, 1);
  assert.ok(pour.rects.length > 100 && pour.area > 2000, `${pour.rects.length} rectangles, ${pour.area} mm²`);
  near(pour.rects.reduce((n, r) => n + (r.x1 - r.x0) * (r.y1 - r.y0), 0), pour.area, 1e-6);
  // The routing is what it was: the pour is laid over it.
  assert.deepEqual(f.routing.tracks, plain.routing.tracks);
  assert.deepEqual(f.routing.vias, plain.routing.vias);
  assert.deepEqual(f.check.violations, []);
  assert.equal(f.check.features, plain.check.features + pour.rects.length);
  assert.deepEqual(fab(poured(mixed)()).routing.pours, f.routing.pours);          // the same every time
});

test('pour: every rectangle keeps the clearance, the edge and the holes, measured shape by shape', () => {
  const f = fab(poured(mixed)());
  const pour = f.routing.pours![0];
  const o = f.board.outline;
  let closest = Infinity;
  for (const r of pour.rects) {
    assert.ok(r.x0 - o.minX >= 0.5 && r.y0 - o.minY >= 0.5 && o.maxX - r.x1 >= 0.5 && o.maxY - r.y1 >= 0.5);
    assert.ok(r.x1 - r.x0 >= 0.25 - 1e-9 && r.y1 - r.y0 >= 0.25 - 1e-9);
    for (const h of f.board.holes) assert.ok(gapBetween(rectShape(r), { t: 'c', x: h.x, y: h.y, r: h.d / 2 }) >= 0.3);
    for (const p of f.board.pads) if (p.drill > 0 && p.net !== pour.net) closest = Math.min(closest, gapBetween(rectShape(r), padShape(p)));
    for (const v of f.routing.vias) if (v.net !== pour.net) closest = Math.min(closest, gapBetween(rectShape(r), { t: 'c', x: v.x, y: v.y, r: v.d / 2 }));
    for (const t of f.routing.tracks) {
      if (t.layer !== 1 || t.net === pour.net) continue;
      for (let k = 1; k < t.pts.length; k++) closest = Math.min(closest, gapBetween(rectShape(r), { t: 's', ax: t.pts[k - 1].x, ay: t.pts[k - 1].y, bx: t.pts[k].x, by: t.pts[k].y, r: t.width / 2 }));
    }
  }
  assert.ok(closest >= 0.2 && closest < 0.46, `the pour comes within ${closest} mm of another net: no closer than the rule, no further than a cell more`);
  // A wider clearance on the ground net moves the pour back from everything.
  const d = poured(mixed)();
  d.meta = { rules: { rules: [{ id: '1', sel: 'net == "GND"', prop: 'clearance', mm: 0.5 }] } };
  const wide = fab(d);
  assert.equal(wide.check.ok, true);
  assert.ok(wide.routing.pours![0].area < pour.area);
});

test('pour: through-hole ground pads are met by spokes, not by solid copper', () => {
  const f = fab(poured(mixed)());
  const pour = f.routing.pours![0];
  const pads = f.board.pads.filter((p) => p.net === pour.net && p.drill > 0);
  assert.equal(pour.relieved, pads.length);
  assert.deepEqual([pour.thermalGap, pour.spoke], [0.5, 0.5]);
  const covered = (x: number, y: number) => pour.rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  for (const p of pads) {
    // Walk the ring half a gap outside the pad and count how much of it is copper.
    let hits = 0;
    const steps = 360;
    for (let k = 0; k < steps; k++) {
      const a = (2 * Math.PI * k) / steps;
      const reach = (p.shape === 'circle' ? p.w / 2 : Math.min(p.w / 2 / Math.abs(Math.cos(a) || 1e-9), p.h / 2 / Math.abs(Math.sin(a) || 1e-9))) + THERMAL_GAP / 2;
      if (covered(p.x + reach * Math.cos(a), p.y + reach * Math.sin(a))) hits += 1;
    }
    assert.ok(hits > 0 && hits / steps < 0.5, `pad ${p.num}: ${hits} of ${steps} points of its ring are copper`);
    assert.ok(covered(p.x, p.y));                                                   // the spokes run through the pad itself
  }
  // A wider minimum track width widens the spokes with it, and nothing is narrower.
  const d = poured(mixed)();
  d.meta = { rules: { minTraceMm: 0.6 } };
  const fat = fab(d);
  assert.deepEqual([fat.routing.pours![0].minWidth, fat.routing.pours![0].spoke], [0.75, 0.75]);
  assert.equal(fat.check.ok, true);
});

test('pour: areas that reach no ground copper are left out, and a board with no ground says why', () => {
  const f = fab(poured(mixed)());
  assert.ok(f.routing.pours![0].islands > 0);
  assert.ok(!f.check.violations.some((v) => v.kind === 'pour'));
  const none = fab(poured(crossed)());
  assert.deepEqual(none.routing.pours, []);
  assert.equal(none.routing.pourNote, 'the board has no ground net: nothing was poured');
  assert.equal(none.check.ok, true);
  const two = poured(blink)();
  two.nets!.push({ id: 'vss', name: 'VSS', connections: [{ componentId: 'u1', pinId: 'A0' }, { componentId: 'u1', pinId: 'A1' }] });
  assert.equal(fab(two).routing.pourNote, 'more than one net is named as ground: nothing was poured');
  // Ground on surface-mount pads only: nothing on the bottom layer to join.
  const smd = {
    components: [
      { id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0805', x: 0, y: 0 },
      { id: 'r2', type: 'resistor', name: 'Resistor', footprint: '0805', x: 100, y: 0 },
    ],
    nets: [{ id: 'g', name: 'GND', connections: [{ componentId: 'r1', pinId: 'Pin1' }, { componentId: 'r2', pinId: 'Pin1' }] }],
    fab: { pour: true },
  } as unknown as Design;
  const flat = fab(smd);
  assert.deepEqual(flat.routing.pours, []);
  assert.equal(flat.routing.pourNote, 'GND has no pad, via or track on the bottom layer for a pour to join: nothing was poured');
  const b = boardOf(smd, refdesMap(listComps(smd)));
  assert.equal(pourOf(b, flat.routing).pour, null);
});

test('check: pour copper that is too close, off the board, on a hole, or floating is caught', () => {
  const f = fab(poured(blink)());
  assert.equal(f.check.ok, true);
  const gnd = f.routing.pours![0].net;
  const withPour = (rects: Array<[number, number, number, number]>, over: Partial<Routing['pours'] & object>[number] = {}) => {
    const r = copy(f.routing);
    r.pours = [{ ...r.pours![0], rects: rects.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 })), ...over }];
    return checkBoard(f.board, r);
  };
  const texts = (c: ReturnType<typeof checkBoard>) => c.violations.map((v) => `${v.kind}: ${v.text}`).join(' | ');
  const o = f.board.outline;
  const anchor = f.board.pads.find((p) => p.net === gnd && p.drill > 0)!;
  const other = f.board.pads.find((p) => p.net !== gnd && p.drill > 0)!;
  const onPad: [number, number, number, number] = [anchor.x - 0.4, anchor.y - 0.4, anchor.x + 0.4, anchor.y + 0.4];
  assert.equal(withPour([onPad]).ok, true, 'a square of pour on a ground pad is sound');

  // 0.1 mm from another net's through-hole pad.
  const close = withPour([onPad, [other.x - other.w / 2 - 1.1, other.y - 0.3, other.x - other.w / 2 - 0.1, other.y + 0.3]]);
  assert.match(texts(close), /clearance: GND pour is 0\.1 mm from U\d+ pad \d+ on the bottom layer; the rule is 0\.2 mm/);
  // Lying on it.
  assert.match(texts(withPour([onPad, [other.x - 2, other.y - 0.3, other.x, other.y + 0.3]])), /clearance: (GND pour touches U\d+ pad \d+|U\d+ pad \d+ touches GND pour) on the bottom layer/);
  // The same rectangle on the top layer would be measured against the top copper instead.
  assert.ok(!/pad \d+ on the bottom/.test(texts(withPour([[other.x - 2, other.y - 0.3, other.x, other.y + 0.3]], { layer: 0 }))));
  // 0.3 mm from the edge, and on a mounting hole.
  assert.match(texts(withPour([onPad, [o.minX + 0.3, anchor.y - 0.4, anchor.x, anchor.y + 0.4]])), /edge: GND pour is 0\.3 mm from the board edge/);
  const h = f.board.holes[0];
  assert.match(texts(withPour([onPad, [h.x + h.d / 2 + 0.1, h.y - 0.2, h.x + h.d / 2 + 1, h.y + 0.2]])), /hole: GND pour is 0\.1 mm from a mounting hole/);

  // Floating: free copper that touches nothing of its net.
  const free: [number, number, number, number] = [o.minX + 1, o.maxY - 2, o.minX + 2, o.maxY - 1];
  const island = withPour([onPad, free]);
  assert.match(texts(island), /pour: an area of the GND pour is joined to no pad, via or track of its net: it would float/);
  assert.equal(island.count, 1);
  // Joined to anchored copper only along 0.1 mm of an edge, less than the minimum track: still floating.
  const bar: [number, number, number, number] = [anchor.x - 0.4, anchor.y - 0.4, anchor.x + 0.4, anchor.y + 3];
  assert.equal(withPour([bar]).ok, true);
  assert.match(texts(withPour([bar, [bar[2], bar[3] - 0.1, bar[2] + 1, bar[3] + 0.5]])), /would float/);
  assert.equal(withPour([bar, [bar[2], bar[3] - 0.3, bar[2] + 1, bar[3] + 0.5]]).ok, true);
  // Lapping the ground pad by 0.03 mm at a corner is not a connection either.
  const corner = (anchor.shape === 'circle' ? anchor.w / 2 / Math.SQRT2 : anchor.w / 2) - 0.03;
  assert.match(texts(withPour([[anchor.x + corner, anchor.y + corner, anchor.x + corner + 1, anchor.y + corner + 1]])), /^pour: an area of the GND pour .* would float/);
  // A pour that names no net, and a rectangle with no area.
  assert.match(texts(withPour([onPad], { net: 99 })), /pour: a pour names a net or a layer the board does not have/);
  assert.match(texts(withPour([onPad, [1, 1, 1, 2]])), /pour: the GND pour has a piece with no area/);
});

// ── hand-drawn and locked copper ──────────────────────────────────────────────

const padOf = (f: ReturnType<typeof fab>, ref: string, num: string) => f.board.pads.find((p) => f.board.parts[p.part].ref === ref && p.num === num)!;
const VIA = { d: 0.8, drill: 0.4 };

test('by hand: a drawn connection is stored as tracks and vias, and deleting one piece deletes the connection', () => {
  const plain = fab(blink());
  const a = padOf(plain, 'R1', '1');
  const b = padOf(plain, 'U1', '3');
  // Off the pad on top, down through a via, back on the bottom layer.
  const d = addRoute(blink(), 'sig', 0.25, [
    { x: a.x, y: a.y, layer: 0 }, { x: 16.75, y: 4, layer: 0 }, { x: 16.75, y: 4, layer: 1 }, { x: 19.25, y: 4, layer: 1 }, { x: b.x, y: b.y, layer: 1 },
  ], VIA);
  const stored = storedCopper(d);
  assert.deepEqual(stored.tracks.map((t) => [t.id, t.net, t.layer, t.pts.length, t.route]), [['t1', 'sig', 0, 2, 'r1'], ['t2', 'sig', 1, 3, 'r1']]);
  assert.deepEqual(stored.vias, [{ id: 'v1', net: 'sig', x: 16.75, y: 4, d: 0.8, drill: 0.4, route: 'r1' }]);
  assert.deepEqual(blink().fab, undefined);                       // the design it came from is untouched
  // A second connection gets ids of its own.
  const two = addRoute(d, 'led', 0.25, [{ x: 0, y: 0, layer: 0 }, { x: 1, y: 0, layer: 0 }], VIA);
  assert.deepEqual(storedCopper(two).tracks.map((t) => [t.id, t.route]), [['t1', 'r1'], ['t2', 'r1'], ['t3', 'r2']]);
  // Deleting either track of the first takes its other track and its via with it, and leaves the second.
  assert.deepEqual(storedCopper(deleteTrack(two, 't2')).tracks.map((t) => t.id), ['t3']);
  assert.deepEqual(storedCopper(deleteTrack(two, 't2')).vias, []);
  assert.equal(deleteTrack(two, 'nope'), two);
  assert.deepEqual((deleteTrack(d, 't1') as { fab?: unknown }).fab, {});
  // Whatever is malformed in the design is not copper.
  const junk = { fab: { pour: true, tracks: [null, { id: 't', net: 'sig', layer: 4, width: 0.25, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, { id: 't', net: 'sig', layer: 0, width: 0.25, pts: [{ x: 0, y: 0 }] },
    { id: 't', net: 'sig', layer: 0, width: -1, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, { id: 'ok', net: 'sig', layer: 1, width: 0.3, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }], vias: [{ id: 'v', net: 'sig', x: 0, y: 0, d: 0.4, drill: 0.4 }, 'x'] } } as unknown as Design;
  assert.deepEqual(storedCopper(junk), { tracks: [{ id: 'ok', net: 'sig', layer: 1, width: 0.3, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }], vias: [] });
  assert.deepEqual(storedCopper(undefined), { tracks: [], vias: [] });
});

test('by hand: the router keeps the drawn copper, does not route that connection again, and routes the rest around it', () => {
  const plain = fab(blink());
  const f = fab(byHand());
  const sig = f.board.nets.findIndex((n) => n.name === 'D13');
  // The stored copper comes first, as stored, marked as the user's.
  assert.deepEqual(f.routing.tracks.slice(0, 2).map((t) => [t.manual, t.id, t.net, t.layer]), [[true, 't1', sig, 0], [true, 't2', sig, 1]]);
  assert.deepEqual(f.routing.tracks[1].pts, byHand().fab.tracks[1].pts);
  assert.deepEqual(f.routing.vias, [{ net: sig, x: 16.75, y: 4, d: 0.8, drill: 0.4, manual: true, id: 'v1' }]);
  // D13 is made by hand: the autorouter adds nothing to it and still counts it as made.
  assert.equal(f.routing.tracks.filter((t) => t.net === sig && !t.manual).length, 0);
  assert.deepEqual([f.routing.routed, f.routing.connections, f.routing.unrouted.length], [3, 3, 0]);
  assert.equal(plain.routing.tracks.filter((t) => t.net === sig).length, 1);
  assert.deepEqual(f.check.violations, []);
  assert.deepEqual(fab(byHand()).routing, f.routing);
  // The other nets keep their clearance from it like from any copper.
  assert.ok(f.check.minGap! >= 0.2 - 1e-6);
});

test('by hand: a track laid in another net\'s way makes the autorouter go round, and the check still passes', () => {
  const plain = fab(crossed());
  // A wall on the top layer between the two headers, hung off pad 1 of the upper one (net N1).
  const a = padOf(plain, plain.board.parts[0].ref, '1');
  const d = addRoute(crossed(), 'n0', 0.25, [{ x: a.x, y: a.y, layer: 0 }, { x: a.x, y: a.y + 5.5, layer: 0 }, { x: a.x + 20, y: a.y + 5.5, layer: 0 }], VIA);
  const f = fab(d);
  assert.equal(f.routing.tracks[0].manual, true);
  assert.equal(f.routing.unrouted.length, 0);
  assert.deepEqual(f.check.violations, []);
  // The top layer between the headers is shut: what crossed it on top now does not.
  const wallY = a.y + 5.5;
  const crossesOnTop = (r: Routing) => r.tracks.filter((t) => !t.manual && t.layer === 0 && t.pts.some((p) => p.y < wallY - 0.5) && t.pts.some((p) => p.y > wallY + 0.5) && t.pts.every((p) => p.x <= a.x + 20.4)).length;
  assert.ok(crossesOnTop(plain.routing) > 0);
  assert.equal(crossesOnTop(f.routing), 0);
});

test('by hand: a drawn track that breaks a rule is reported by name and refuses the Gerbers, like any other fault', () => {
  const plain = fab(blink());
  const a = padOf(plain, 'R1', '1');
  const other = padOf(plain, 'R1', '2');                         // the next pad over, on another net
  const d = addRoute(blink(), 'sig', 0.25, [{ x: a.x, y: a.y, layer: 0 }, { x: other.x + 2, y: other.y, layer: 0 }], VIA);
  const f = fab(d);
  assert.equal(f.check.ok, false);
  const hit = f.check.violations.find((v) => /hand-drawn/.test(v.text))!;
  assert.match(hit.text, /^(D13 hand-drawn track touches R1 pad 2|R1 pad 2 touches D13 hand-drawn track) on the top layer/);
  assert.ok(hit.at && Number.isFinite(hit.at.x));
  // The checklist row that carries it is the one an autorouted fault would be in, and it stops the files that carry copper only.
  const rows = fabChecklist(f);
  const row = rows.find((r) => r.key === 'clearance')!;
  assert.deepEqual([row.level, row.blocks], ['fail', ['gerber', 'ipc2581']]);
  assert.match(row.text, /^Clearance check failed \(\d+ problems?\): .*hand-drawn track/);
  assert.ok(fabBlocked(rows, 'gerber'));
  assert.equal(fabBlocked(rows, 'stl'), null);
  // Too close without touching: the distance is given.
  const near2 = fab(addRoute(blink(), 'sig', 0.25, [{ x: a.x, y: a.y, layer: 0 }, { x: a.x, y: a.y + 1.2, layer: 0 }, { x: other.x, y: other.y + other.h / 2 + 0.1 + 0.125, layer: 0 }], VIA));
  assert.match(near2.check.violations.map((v) => v.text).join(' | '), /D13 hand-drawn track is 0\.1 mm from R1 pad 2 on the top layer; the rule is 0\.2 mm|R1 pad 2 is 0\.1 mm from D13 hand-drawn track on the top layer; the rule is 0\.2 mm/);
  // Off the board, and thinner than the minimum.
  const o = plain.board.outline;
  const off = fab(addRoute(blink(), 'sig', 0.1, [{ x: a.x, y: a.y, layer: 0 }, { x: a.x, y: o.maxY - 0.2, layer: 0 }], VIA));
  const texts = off.check.violations.map((v) => `${v.kind}: ${v.text}`).join(' | ');
  assert.match(texts, /edge: D13 hand-drawn track is 0\.15 mm from the board edge/);
  assert.match(texts, /width: a D13 track is 0\.1 mm wide; the minimum is 0\.2 mm/);
});

test('by hand: copper that reaches no pad, or whose net is gone, is a fault until it is deleted', () => {
  const adrift = addRoute(blink(), 'sig', 0.25, [{ x: 10, y: 6, layer: 1 }, { x: 14, y: 6, layer: 1 }], VIA);
  const f = fab(adrift);
  assert.deepEqual(f.check.violations.map((v) => [v.kind, v.text.replace(/ \(near.*/, '')]), [['manual', 'a D13 hand-drawn track reaches no pad of its net: it would float']]);
  // It joins nothing, so the connection is still the autorouter's to make.
  assert.equal(f.routing.tracks.filter((t) => !t.manual && f.board.nets[t.net].name === 'D13').length, 1);
  assert.equal(fab(deleteTrack(adrift, 't1')).check.ok, true);

  const gone = { ...byHand(), nets: byHand().nets!.filter((n) => n.id !== 'sig') } as Design;
  const g = fab(gone);
  assert.deepEqual(g.routing.orphans, ['t1', 't2', 'v1']);
  assert.equal(g.routing.tracks.some((t) => t.manual), false);    // not on any net: not in the copper, not in the Gerbers
  assert.deepEqual(g.check.violations.map((v) => v.text), ['3 hand-drawn pieces of copper belong to a net the board no longer has: delete them on the PCB tab']);
  assert.match(fabBlocked(fabChecklist(g), 'gerber')!, /belong to a net the board no longer has/);
  const b = boardOf(gone, refdesMap(listComps(gone)));
  assert.deepEqual(manualCopperOf(gone, b).orphans, ['t1', 't2', 'v1']);
  const cleaned = fab(deleteStored(gone, g.routing.orphans!));
  assert.equal(cleaned.routing.orphans, undefined);
  assert.equal(cleaned.check.ok, true);
});

test('lock: a net keeps the copper the autorouter gave it; a locked track can be deleted and its connection routed again', () => {
  const plain = fab(mixed());
  const gnd = plain.board.nets.findIndex((n) => n.name === 'GND');
  const before = plain.routing.tracks.filter((t) => t.net === gnd);
  const locked = lockNet(mixed(), plain.board, plain.routing, gnd);
  const stored = storedCopper(locked);
  assert.equal(stored.tracks.length, before.length);
  assert.ok(stored.tracks.every((t) => t.net === 'gnd' && t.route === undefined));
  assert.equal(stored.vias.length, plain.routing.vias.filter((v) => v.net === gnd).length);
  const f = fab(locked);
  // The same copper, now the user's; the autorouter adds nothing to the net and the board is as it was.
  assert.deepEqual(f.routing.tracks.filter((t) => t.net === gnd).map((t) => [t.manual, t.layer, t.pts]), before.map((t) => [true, t.layer, t.pts]));
  assert.equal(f.routing.tracks.length, plain.routing.tracks.length);
  assert.deepEqual([f.routing.routed, f.routing.unrouted.length], [plain.routing.routed, 0]);
  assert.deepEqual(f.check.violations, []);
  // Locking twice stores nothing twice.
  assert.equal(storedCopper(lockNet(locked, f.board, f.routing, gnd)).tracks.length, before.length);

  // Delete one locked track: the rest stays where it is and the autorouter makes the missing connection.
  const cut = fab(deleteTrack(locked, stored.tracks[0].id));
  assert.equal(cut.routing.tracks.filter((t) => t.net === gnd && t.manual).length, before.length - 1);
  assert.ok(cut.routing.tracks.filter((t) => t.net === gnd && !t.manual).length >= 1);
  assert.equal(cut.routing.unrouted.length, 0);
  assert.deepEqual(cut.check.violations, []);
  // Unlock: nothing stored for the net, and the board routes as it did.
  const freed = unlockNet(locked, f.board, gnd);
  assert.deepEqual(storedCopper(freed), { tracks: [], vias: [] });
  assert.deepEqual(fab(freed).routing, plain.routing);
});

test('lock: every net of every test board locked is the same board, and rip-up never takes fixed copper up', () => {
  for (const make of [blink, mixed, crossed, boxed]) {
    const plain = fab(make());
    let d = make();
    plain.board.nets.forEach((_, i) => { d = lockNet(d, plain.board, plain.routing, i); });
    const f = fab(d);
    assert.equal(f.routing.tracks.filter((t) => !t.manual).length, 0);
    assert.equal(f.routing.tracks.length, plain.routing.tracks.length);
    assert.equal(f.routing.vias.length, plain.routing.vias.length);
    assert.deepEqual([f.routing.routed, f.routing.unrouted.length], [plain.routing.routed, 0]);
    assert.equal(f.check.ok, true);
  }
  // boxed after one pass leaves N3 open; lock what that pass routed and rip-up has nothing it may move.
  const once = fab(boxed(), { ripup: 0 });
  let d = boxed();
  once.board.nets.forEach((n, i) => { if (n.name !== 'N3') d = lockNet(d, once.board, once.routing, i); });
  const f = fab(d);
  assert.deepEqual(f.routing.unrouted.map((u) => f.board.nets[u.net].name), ['N3']);
  const laid = (list: Routing['tracks']) => list.map((t) => JSON.stringify([t.net, t.layer, t.pts])).sort();
  assert.deepEqual(laid(f.routing.tracks.filter((t) => t.manual)), laid(once.routing.tracks));
  assert.equal(f.routing.tracks.filter((t) => !t.manual).length, 0);
  assert.equal(f.check.ok, true);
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

/** The same board with a share of its parts turned over to the bottom, chosen by the seed. */
function twoSided(d: Design, seed: number, share: number): Design {
  let s = (seed * 2654435761) >>> 0;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pcb: Record<string, object> = { ...((d as { pcb?: Record<string, object> }).pcb || {}) };
  for (const c of d.components || []) if (r() < share) pcb[c.id] = { ...(pcb[c.id] || {}), side: 'bottom' };
  return { ...d, pcb } as Design;
}

// The share of parts on the bottom is ROUTE_FLIP (default 0.35):
//   ROUTE_BOARDS=3000 ROUTE_FLIP=0.5 node --test studio/app/tests/pcbroute.test.mts
test('random boards with parts on both sides: whatever the router draws, the check finds no fault in it', (t) => {
  const boards = Number(process.env.ROUTE_BOARDS) || 40;
  const share = Number(process.env.ROUTE_FLIP) || 0.35;
  let connections = 0;
  let routed = 0;
  let parts = 0;
  let below = 0;
  let smdBelow = 0;
  let ms = 0;
  let slowest = 0;
  const reasons: Record<string, number> = {};
  for (let seed = 1; seed <= boards; seed++) {
    const d = twoSided(randomBoard(seed), seed, share);
    const t0 = performance.now();
    const f = fab(d);
    const took = performance.now() - t0;
    ms += took;
    slowest = Math.max(slowest, took);
    connections += f.routing.connections;
    routed += f.routing.routed;
    parts += f.board.parts.length;
    below += f.board.parts.filter((p) => p.side === 'bottom').length;
    smdBelow += f.board.pads.filter((p) => p.side === 'bottom' && !p.drill).length;
    for (const u of f.routing.unrouted) reasons[u.reason] = (reasons[u.reason] || 0) + 1;
    assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections, `board ${seed}`);
    assert.deepEqual(routerFaults(f), [], `board ${seed}`);
    if (seed % 2) assert.equal(f.check.ok, true, `board ${seed}: an auto-placed board has no fault at all`);
    // A track ends on a surface-mount pad only on the layer of the side its part is on.
    for (const tr of f.routing.tracks) for (const q of [tr.pts[0], tr.pts[tr.pts.length - 1]]) {
      const pad = f.board.pads.find((p) => p.net === tr.net && Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6 && !p.drill && !f.board.pads.some((o) => o !== p && o.net === p.net && Math.abs(o.x - p.x) < 1e-6 && Math.abs(o.y - p.y) < 1e-6));
      if (pad) assert.equal(tr.layer, pad.side === 'bottom' ? 1 : 0, `board ${seed}`);
    }
  }
  t.diagnostic(`${boards} boards, ${below} of ${parts} parts on the bottom (${smdBelow} surface-mount pads there), ${connections} connections: ${connections - routed} unrouted (${(100 * (connections - routed) / connections).toFixed(3)} %); left as ${JSON.stringify(reasons)}; ${(ms / boards).toFixed(1)} ms a board, slowest ${slowest.toFixed(0)} ms`);
  assert.ok(below > 0 && smdBelow > 0 && connections > 300 && routed / connections > 0.9, `${routed} of ${connections} routed`);
});

/** The same board with every part's place stored, so that a set outline moves nothing. */
function settled(d: Design): Design {
  const b = boardOf(d, refdesMap(listComps(d)));
  const stored = (d as { pcb?: Record<string, object> }).pcb || {};
  const pcb = Object.fromEntries(b.parts.map((p) => [p.id, { ...(stored[p.id] || {}), x: p.x, y: p.y, rot: p.rot }]));
  return { ...d, pcb } as Design;
}

/**
 * Outlines set round the parts of a board whose automatic rectangle is `o`:
 * the same rectangle given as a polygon (measured edge by edge, not by its
 * four limits), the rectangle with 6 mm corners, the rectangle with 4 mm cut
 * off each corner, and the smallest circle that holds the parts with 1.5 mm
 * to spare. The first and the third keep the automatic holes. Then three with
 * the edge 2 mm from the parts instead of 6, and no holes: the rectangle, the
 * same as a polygon, and with corners of up to 3 mm.
 */
function outlinesFor(b: ReturnType<typeof boardOf>): Record<string, Record<string, unknown>> {
  const o = b.outline;
  const w = o.maxX - o.minX;
  const h = o.maxY - o.minY;
  const c = 4;
  return {
    polygon: { outline: { kind: 'polygon', pts: [{ x: o.minX, y: o.minY }, { x: o.maxX, y: o.minY }, { x: o.maxX, y: o.maxY }, { x: o.minX, y: o.maxY }] }, holes: b.holes },
    rounded: { outline: { kind: 'rect', x: o.minX, y: o.minY, w, h, r: 6 } },
    octagon: {
      outline: { kind: 'polygon', pts: [
        { x: o.minX + c, y: o.minY }, { x: o.maxX - c, y: o.minY }, { x: o.maxX, y: o.minY + c }, { x: o.maxX, y: o.maxY - c },
        { x: o.maxX - c, y: o.maxY }, { x: o.minX + c, y: o.maxY }, { x: o.minX, y: o.maxY - c }, { x: o.minX, y: o.minY + c },
      ] },
      holes: b.holes,
    },
    circle: { outline: { kind: 'circle', cx: (o.minX + o.maxX) / 2, cy: (o.minY + o.maxY) / 2, d: Math.hypot(w - 12, h - 12) + 3 }, holes: [] },
    tight: { outline: { kind: 'rect', x: o.minX + 4, y: o.minY + 4, w: w - 8, h: h - 8 }, holes: [] },
    tightPolygon: { outline: { kind: 'polygon', pts: [{ x: o.minX + 4, y: o.minY + 4 }, { x: o.maxX - 4, y: o.minY + 4 }, { x: o.maxX - 4, y: o.maxY - 4 }, { x: o.minX + 4, y: o.maxY - 4 }] }, holes: [] },
    // 3 mm corners, or as much as the shorter side of a small board takes.
    tightRounded: { outline: { kind: 'rect', x: o.minX + 4, y: o.minY + 4, w: w - 8, h: h - 8, r: Math.min(3, Math.floor((Math.min(w, h) - 8) * 5) / 10) }, holes: [] },
  };
}

// What a shaped edge costs the router, on the boards of the random run:
//   ROUTE_BOARDS=3000 node --test studio/app/tests/pcbroute.test.mts
test('random boards on set outlines: whatever the router draws inside a rounded, cut or round edge, the check finds no fault in it', (t) => {
  const boards = Number(process.env.ROUTE_BOARDS) || 40;
  const tally: Record<string, { connections: number; unrouted: number; ms: number; slowest: number }> = {};
  const add = (key: string, f: ReturnType<typeof fab>, took: number) => {
    const row = tally[key] || (tally[key] = { connections: 0, unrouted: 0, ms: 0, slowest: 0 });
    row.connections += f.routing.connections;
    row.unrouted += f.routing.unrouted.length;
    row.ms += took;
    row.slowest = Math.max(row.slowest, took);
  };
  for (let seed = 1; seed <= boards; seed++) {
    const d = settled(randomBoard(seed));
    let t0 = performance.now();
    const auto = fab(d);
    add('automatic', auto, performance.now() - t0);
    for (const [key, set] of Object.entries(outlinesFor(auto.board))) {
      const shaped = { ...d, fab: set } as Design;
      t0 = performance.now();
      const f = fab(shaped);
      add(key, f, performance.now() - t0);
      assert.equal(f.board.outlineRefused, '', `board ${seed} ${key}`);
      assert.equal(f.board.shape.plain, key === 'tight');
      assert.deepEqual(f.board.overEdge, [], `board ${seed} ${key}`);
      assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections, `board ${seed} ${key}`);
      assert.deepEqual(routerFaults(f), [], `board ${seed} ${key}`);
      assert.ok(!f.check.violations.some((v) => v.kind === 'edge'), `board ${seed} ${key}: ${f.check.violations.find((v) => v.kind === 'edge')?.text}`);
      if (seed % 2) assert.equal(f.check.ok, true, `board ${seed} ${key}: ${f.check.violations[0]?.text}`);
    }
  }
  // Each shape is held against the rectangle of its own size: the automatic one, or the tight one.
  for (const [key, row] of Object.entries(tally)) {
    const base = /^tight./.test(key) ? tally.tight : tally.automatic;
    const against = /^tight./.test(key) ? 'the tight rectangle' : 'the automatic rectangle';
    t.diagnostic(`${key}: ${boards} boards, ${row.connections} connections, ${row.unrouted} unrouted (${(100 * row.unrouted / row.connections).toFixed(3)} %)`
      + `${key === 'automatic' ? '' : `, ${row.unrouted - base.unrouted >= 0 ? '+' : ''}${row.unrouted - base.unrouted} against ${against}`}; ${(row.ms / boards).toFixed(1)} ms a board, slowest ${row.slowest.toFixed(0)} ms`);
    assert.ok(row.connections === base.connections && row.unrouted <= base.unrouted + Math.max(3, 0.01 * base.connections), `${key}: ${row.unrouted} unrouted against ${base.unrouted}`);
  }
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

test('twenty random boards with a ground net and the pour on: the check finds no fault in the pour', () => {
  let made = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const d = randomBoard(seed);
    const big = [...d.nets!].sort((p, q) => q.connections.length - p.connections.length)[0];
    big.name = 'GND';
    (d as { fab?: unknown }).fab = { pour: true };
    if (seed % 5 === 0) d.meta = { ...(d.meta || {}), rules: { ...((d.meta || {}).rules || {}), minTraceMm: 0.3 } };
    const f = fab(d);
    assert.ok(Array.isArray(f.routing.pours), `board ${seed}`);
    made += f.routing.pours!.length;
    const faults = f.check.violations.filter((v) => v.kind === 'pour' || /pour/.test(v.text));
    assert.deepEqual(faults, [], `board ${seed}`);
    assert.deepEqual(routerFaults(f), [], `board ${seed}`);
  }
  assert.ok(made >= 15, `${made} of 20 boards were poured`);
});
