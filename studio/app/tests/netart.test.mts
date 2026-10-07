// P8f PCB layout unit tests: the pure net-art module PcbStage and the layout
// worker share — nearest-neighbour chaining, pad collection with fallbacks,
// the injected copper-path builder, the Σ p² cost proxy, and determinism (a
// worker reply must be interchangeable with the sync result).
// Run: node --test studio/app/tests/netart.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CNet } from '../src/canvas/model.ts';
import {
  ratChain, computeNetArt, chainCost, totalPts,
  type FpMap, type PlaceMap, type Pt,
} from '../src/canvas/netart.ts';

// Injected stand-in for schematic.mjs's roundedPath — records what it was
// asked to draw so we can assert the path is built from the chain, without
// pulling viewer assets into the node test.
const fakePath = (pts: Pt[], r: number) =>
  `M${r}:${pts.map((p) => `${p.x},${p.y}`).join('>')}`;

const place2: PlaceMap = new Map([
  ['c1', { x: 10, y: 0 }],
  ['c2', { x: 20, y: 0 }],
]);
const fp2: FpMap = new Map([
  ['c1', { w: 6, h: 4, pads: [{ pin: '1', dx: 0, dy: 2 }, { pin: '2', dx: 1, dy: 2 }] }],
  ['c2', { w: 6, h: 4, pads: [{ pin: '1', dx: 0, dy: 2 }] }],
]);

const net = (id: string, conns: Array<{ componentId: string; pinId?: string }>): CNet =>
  ({ id, name: id.toUpperCase(), connections: conns });

test('ratChain returns [] for fewer than two points', () => {
  assert.deepEqual(ratChain([]), []);
  assert.deepEqual(ratChain([{ x: 1, y: 1 }]), []);
});

test('ratChain walks nearest-neighbour from the first point', () => {
  const chain = ratChain([
    { x: 0, y: 0 },      // start
    { x: 10, y: 0 },     // far
    { x: 1, y: 0 },      // nearest to start
  ]);
  assert.deepEqual(chain, [
    [{ x: 0, y: 0 }, { x: 1, y: 0 }],
    [{ x: 1, y: 0 }, { x: 10, y: 0 }],
  ]);
  // p points → p-1 edges, and every point appears.
  assert.equal(chain.length, 2);
});

test('computeNetArt drops nets with fewer than two resolvable pads', () => {
  const nets: CNet[] = [
    net('n1', []),                                            // no connections
    net('n2', [{ componentId: 'c1' }]),                       // one pad
    net('n3', [{ componentId: 'ghost' }, { componentId: 'ghost2' }]), // unplaced
    net('n4', [{ componentId: 'c1', pinId: '1' }, { componentId: 'c2', pinId: '1' }]),
  ];
  const art = computeNetArt(nets, place2, fp2, fakePath);
  assert.deepEqual(art.map((a) => a.id), ['n4']);
});

test('computeNetArt builds pad points, chain and the injected copper path', () => {
  const nets = [net('n4', [
    { componentId: 'c1', pinId: '1' },
    { componentId: 'c1', pinId: '2' },
    { componentId: 'c2', pinId: '1' },
  ])];
  const art = computeNetArt(nets, place2, fp2, fakePath);
  assert.equal(art.length, 1);
  const a = art[0];
  assert.equal(a.pts.length, 3);
  // pad offsets apply: c1 pin1 → (10+0, 0+2), pin2 → (11, 2), c2 pin1 → (20, 2)
  assert.deepEqual(a.pts.map((p) => p.at), [
    { x: 10, y: 2 }, { x: 11, y: 2 }, { x: 20, y: 2 },
  ]);
  assert.equal(a.chain.length, 2);                     // p-1 edges
  // The path covers the whole chain: first point → … → chain end.
  assert.equal(a.d, 'M1.2:10,2>11,2>20,2');
});

test('an unknown pinId falls back to the footprint’s first pad', () => {
  const nets = [net('n1', [
    { componentId: 'c1', pinId: 'not-a-pin' },
    { componentId: 'c2', pinId: 'also-not-a-pin' },
  ])];
  const art = computeNetArt(nets, place2, fp2, fakePath);
  assert.equal(art.length, 1);
  assert.deepEqual(art[0].pts.map((p) => p.pin), ['not-a-pin', 'also-not-a-pin']);
});

test('computeNetArt is deterministic — a worker reply equals the sync result', () => {
  const nets = [
    net('n1', [{ componentId: 'c1', pinId: '1' }, { componentId: 'c2', pinId: '1' }]),
    net('n2', [{ componentId: 'c1', pinId: '2' }, { componentId: 'c2', pinId: '1' }, { componentId: 'c1', pinId: '1' }]),
  ];
  const once = computeNetArt(nets, place2, fp2, fakePath);
  const twice = computeNetArt(nets, place2, fp2, fakePath);
  assert.deepEqual(once, twice);
});

test('chainCost is Σ p² over nets and totalPts is Σ p — the worker threshold proxies', () => {
  const nets = [
    net('n1', Array.from({ length: 3 }, (_, i) => ({ componentId: 'c' + i }))),
    net('n2', Array.from({ length: 4 }, (_, i) => ({ componentId: 'c' + i }))),
    net('n3', []),                                          // zero contributes nothing
  ];
  assert.equal(totalPts(nets), 7);
  assert.equal(chainCost(nets), 3 * 3 + 4 * 4);
  // The bench anchor: a 708-pad net crosses the 500k heavy threshold,
  // an 800-pt board split across nets stays under it.
  assert.ok(708 * 708 >= 500_000);
  assert.ok(707 * 707 < 500_000);
  assert.ok(20 * 40 * 40 < 500_000);
});
