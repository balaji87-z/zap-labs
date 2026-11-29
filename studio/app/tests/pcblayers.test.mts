// P27: four copper layers. What a layer number means, what the router does
// with two more layers, what the check measures on them, pours and planes on
// any layer and what a plane connects, stored copper on an inner layer, and
// each exporter's bytes for a four-layer board, read back by small readers
// written here. And every two-layer board exports what it exported before.
//
//   node --test studio/app/tests/pcblayers.test.mts
// The measured runs take more boards on request and print what they measured:
//   ROUTE_BOARDS=3000 ROUTE_LARGE=150 ROUTE_ESCAPES=all node --test studio/app/tests/pcblayers.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import {
  BOARD_THICKNESS, boardOf, copperLayer, copperLayers, COPPER_THICKNESS, FOUR_LAYER_CORE_PUBLISHED, INNER_COPPER_THICKNESS, layerCountOf, layerName, layerOfSide,
  mirroredLayer, padLayers, PREPREG_THICKNESS, specText, stackupOf,
} from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import type { Fab } from '../src/canvas/fab.ts';
import { routeRulesOf } from '../src/canvas/pcbroute.ts';
import type { Routing } from '../src/canvas/pcbroute.ts';
import { checkBoard, gapBetween, padPieces } from '../src/canvas/pcbcheck.ts';
import { defaultPourLayer, fabSettingsOf, groundNetOf, poursAsked } from '../src/canvas/pcbpour.ts';
import { addRoute, deleteStored, manualCopperOf, settleCopper, storedCopper } from '../src/canvas/pcbmanual.ts';
import { copperGerber, drillFile, fabReadme, gerberFiles } from '../src/canvas/gerber.ts';
import { ipc2581Of } from '../src/canvas/ipc2581.ts';
import { FINE_PACKAGES } from '../src/canvas/footprints.ts';
import {
  boardIpc2581, boardStep, boardStl, exportChecklist, fabBlocked, fabChecklist, fabFormats, FAB_FORMATS, gerberZip, pnpCsv,
} from '../src/panels/exporters.ts';
import {
  blink, byHandInner, crossed, crossedTight, looped, megaQfp, mixed, poured, qfnBelow, replaced, smdBelow, soicTimer, stm32Lqfp, thtBelow,
  FIXTURES, P19_FIXTURES, P20_FIXTURES, P22_FIXTURES, P23_FIXTURES, P24_FIXTURES, P25_FIXTURES, P26_FIXTURES, P27_FIXTURES,
} from './fab-fixtures.mts';
import { packed, randomBoard } from './random-boards.mts';

const STAMP = '2026-11-27T12:00:00Z';
const refs = (d: Design) => refdesMap(listComps(d));
const fab = (d: Design, opts?: Parameters<typeof fabOf>[2]) => fabOf(d, refs(d), opts);
const board = (d: Design) => boardOf(d, refs(d));
const withFab = (d: Design, more: Record<string, unknown>): Design => ({ ...d, fab: { ...((d as { fab?: object }).fab || {}), ...more } } as Design);
const four = (d: Design): Design => withFab(d, { layers: 4 });
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const count = (text: string, re: RegExp) => (text.match(re) || []).length;
const copy = (r: Routing): Routing => JSON.parse(JSON.stringify(r));
const netNamed = (f: Fab, name: string) => f.board.nets.findIndex((n) => n.name === name);
const padOf = (f: Fab, ref: string, num: string) => f.board.pads.find((p) => f.board.parts[p.part].ref === ref && p.num === num)!;
const routerFaults = (f: Fab) => f.check.violations.filter((v) => /track|via/.test(v.text) || v.kind === 'open' || v.kind === 'width');
const TOP = 0;
const BOTTOM = 1;
const INNER_1 = 2;
const INNER_2 = 3;

// ── the model ────────────────────────────────────────────────────────────────

test('layers: a number names one layer whatever the count; 0 is the top, 1 the bottom, 2 and 3 the inner ones from the top down', () => {
  assert.deepEqual(copperLayers(2), [0, 1]);
  assert.deepEqual(copperLayers(4), [0, 2, 3, 1]);
  // Anything that is not exactly 4 is a two-layer board.
  for (const odd of [undefined, null, 0, 1, 3, 6, '4', 4.5, true]) assert.deepEqual(copperLayers(odd), [0, 1], String(odd));
  assert.equal(layerCountOf(undefined), 2);
  assert.equal(layerCountOf(blink()), 2);
  assert.equal(layerCountOf(four(blink())), 4);
  assert.equal(layerCountOf(withFab(blink(), { layers: '4' })), 2);
  assert.equal(layerCountOf(withFab(blink(), { layers: 6 })), 2);

  // The one function: position, names on screen and in each export.
  const rows = (n: number) => copperLayers(n).map((l) => { const c = copperLayer(l, n)!; return [c.layer, c.position, c.name, c.inner, c.side, c.gerber, c.gerberFunction, c.ipc, c.ipcSide, c.thickness, c.weightOz]; });
  assert.deepEqual(rows(2), [
    [0, 1, 'top', false, 'top', 'F_Cu.gtl', 'Copper,L1,Top', 'F_Cu', 'TOP', 0.035, 1],
    [1, 2, 'bottom', false, 'bottom', 'B_Cu.gbl', 'Copper,L2,Bot', 'B_Cu', 'BOTTOM', 0.035, 1],
  ]);
  assert.deepEqual(rows(4), [
    [0, 1, 'top', false, 'top', 'F_Cu.gtl', 'Copper,L1,Top', 'F_Cu', 'TOP', 0.035, 1],
    [2, 2, 'inner 1', true, null, 'In1_Cu.g2', 'Copper,L2,Inr', 'In1_Cu', 'INTERNAL', 0.0152, 0.5],
    [3, 3, 'inner 2', true, null, 'In2_Cu.g3', 'Copper,L3,Inr', 'In2_Cu', 'INTERNAL', 0.0152, 0.5],
    [1, 4, 'bottom', false, 'bottom', 'B_Cu.gbl', 'Copper,L4,Bot', 'B_Cu', 'BOTTOM', 0.035, 1],
  ]);
  // The bottom is layer 1 on both; only its number in the files changes, with the count.
  assert.equal(copperLayer(1, 2)!.name, copperLayer(1, 4)!.name);
  assert.equal(layerOfSide('bottom'), 1);
  assert.equal(layerOfSide('top'), 0);
  // A layer the board does not have has no place and no name of its own.
  assert.equal(copperLayer(2, 2), null);
  assert.equal(copperLayer(4, 4), null);
  assert.equal(layerName(2, 2), 'missing (number 2)');
  assert.equal(layerName(3, copperLayers(4)), 'inner 2');

  // Which layers a pad is on: all of them through a hole, its own side's outer layer otherwise.
  assert.deepEqual(padLayers({ drill: 0.8, side: 'top' }, copperLayers(4)), [0, 2, 3, 1]);
  assert.deepEqual(padLayers({ drill: 0.8, side: 'bottom' }, copperLayers(4)), [0, 2, 3, 1]);
  assert.deepEqual(padLayers({ drill: 0, side: 'top' }, copperLayers(4)), [0]);
  assert.deepEqual(padLayers({ drill: 0, side: 'bottom' }, copperLayers(4)), [1]);
  assert.deepEqual(padLayers({ drill: 0 }, copperLayers(4)), [0]);
  // Turned over, copper is as far from the bottom as it was from the top.
  assert.deepEqual([0, 2, 3, 1].map((l) => mirroredLayer(l, copperLayers(4))), [1, 3, 2, 0]);
  assert.deepEqual([0, 1].map((l) => mirroredLayer(l, copperLayers(2))), [1, 0]);
  assert.equal(mirroredLayer(2, copperLayers(2)), 2);
});

test('stack-up: two layers are copper on a core; four are the published build, and both add up to 1.6 mm', () => {
  const two = stackupOf(2);
  assert.deepEqual(two.map((s) => [s.kind, s.name, s.layer]), [['copper', 'F_Cu', 0], ['core', 'Core', undefined], ['copper', 'B_Cu', 1]]);
  near(two[1].thickness, 1.53);
  const sheets = stackupOf(4);
  assert.deepEqual(sheets.map((s) => [s.kind, s.name, s.layer]), [
    ['copper', 'F_Cu', 0], ['prepreg', 'Prepreg_1', undefined], ['copper', 'In1_Cu', 2], ['core', 'Core', undefined],
    ['copper', 'In2_Cu', 3], ['prepreg', 'Prepreg_2', undefined], ['copper', 'B_Cu', 1],
  ]);
  // JLCPCB JLC04161H-7628 as published: 0.035, 0.2104, 0.0152, 1.065, 0.0152, 0.2104, 0.035.
  assert.deepEqual([COPPER_THICKNESS, PREPREG_THICKNESS, INNER_COPPER_THICKNESS, FOUR_LAYER_CORE_PUBLISHED], [0.035, 0.2104, 0.0152, 1.065]);
  near(2 * COPPER_THICKNESS + 2 * PREPREG_THICKNESS + 2 * INNER_COPPER_THICKNESS + FOUR_LAYER_CORE_PUBLISHED, 1.5862);
  // Every sheet is the published figure but the core, which takes up what is left of 1.6 mm.
  assert.deepEqual(sheets.filter((s) => s.kind !== 'core').map((s) => s.thickness), [0.035, 0.2104, 0.0152, 0.0152, 0.2104, 0.035]);
  near(sheets[3].thickness, 1.0788);
  for (const list of [two, sheets]) near(list.reduce((n, s) => n + s.thickness, 0), BOARD_THICKNESS);
  assert.equal(specText(2), '1.6 mm, 2 layers, 1 oz copper');
  assert.equal(specText(copperLayers(4)), '1.6 mm, 4 layers, 1 oz copper on the outer layers and 0.5 oz on the inner ones');
});

test('board: four layers change the copper layers and nothing else of the board', () => {
  for (const make of [blink, mixed, smdBelow, P26_FIXTURES.shapedEllRound]) {
    const two = board(make());
    const more = board(four(make()));
    assert.deepEqual(two.layers, [0, 1]);
    assert.deepEqual(more.layers, [0, 2, 3, 1]);
    const rest = ({ layers: _, ...b }: ReturnType<typeof board>) => b;
    assert.deepEqual(rest(more), rest(two));
    assert.equal(more.thickness, 1.6);
  }
});

// ── the router ───────────────────────────────────────────────────────────────

test('router: a board two layers finish gets the same copper on four, track for track, and its inner layers stay empty', () => {
  const boards: Record<string, () => Design> = { ...FIXTURES, ...P19_FIXTURES, megaQfp, stm32Lqfp, smdBelow, thtBelow, byHand: P20_FIXTURES.byHand, boxed: P20_FIXTURES.boxed, crossed20: () => crossed(20) };
  for (const [name, make] of Object.entries(boards)) {
    const two = fab(make());
    const more = fab(four(make()));
    assert.deepEqual(more.routing.tracks, two.routing.tracks, name);
    assert.deepEqual(more.routing.vias, two.routing.vias, name);
    assert.deepEqual(more.routing.unrouted.length <= two.routing.unrouted.length, true, name);
    if (!two.routing.unrouted.length) {
      assert.equal(more.routing.outerLeft, 0, name);
      assert.equal(more.routing.expansions, two.routing.expansions, name);
    }
    assert.equal(more.check.ok, two.check.ok, name);
    assert.equal(two.routing.outerLeft, undefined, name);
  }
});

test('router: a board two layers cannot finish is finished on four, with tracks on the inner layers only for what was left', () => {
  const two = fab(crossedTight(2)());
  assert.deepEqual([two.routing.routed, two.routing.connections], [14, 16]);
  assert.equal(two.check.ok, true);
  const f = fab(crossedTight(4)());
  assert.deepEqual([f.routing.routed, f.routing.connections, f.routing.outerLeft], [16, 16, 2]);
  assert.deepEqual(f.check.violations, []);
  const inner = f.routing.tracks.filter((t) => t.layer === INNER_1 || t.layer === INNER_2);
  assert.ok(inner.length >= 1 && inner.length <= 4, `${inner.length} tracks on the inner layers`);
  // The same design routes the same way.
  assert.deepEqual(fab(crossedTight(4)()).routing, f.routing);
  // An inner track ends where copper goes through the board: in a via or a through-hole pad of its net.
  for (const t of inner) {
    for (const end of [t.pts[0], t.pts[t.pts.length - 1]]) {
      const via = f.routing.vias.some((v) => v.net === t.net && Math.hypot(v.x - end.x, v.y - end.y) < 1e-6);
      const pad = f.board.pads.some((p) => p.net === t.net && p.drill > 0 && Math.hypot(p.x - end.x, p.y - end.y) < 1e-6);
      assert.ok(via || pad, `a ${f.board.nets[t.net].name} track on layer ${t.layer} ends at ${end.x}, ${end.y} on no via and no drilled pad`);
    }
  }
  // Every track is on a layer the board has, and no via is in or against a pad.
  assert.ok(f.routing.tracks.every((t) => f.board.layers.includes(t.layer)));
  for (const v of f.routing.vias) for (const p of f.board.pads) assert.ok(Math.hypot(v.x - p.x, v.y - p.y) > Math.max(p.w, p.h) / 2);
  // Rip-up off: still never worse than the two-layer board routed the same way.
  assert.ok(fab(crossedTight(4)(), { ripup: 0 }).routing.unrouted.length <= fab(crossedTight(2)(), { ripup: 0 }).routing.unrouted.length);
});

test('router: a surface-mount pad is reached on its own outer layer only, and a through-hole pad on any', () => {
  const f = fab(four(megaQfp()));
  for (const t of f.routing.tracks) {
    for (const end of [t.pts[0], t.pts[t.pts.length - 1]]) {
      const pad = f.board.pads.find((p) => p.net === t.net && Math.abs(p.x - end.x) < 1e-6 && Math.abs(p.y - end.y) < 1e-6);
      if (pad) assert.ok(padLayers(pad, f.board.layers).includes(t.layer), `${f.board.parts[pad.part].ref} pad ${pad.num} is met on layer ${t.layer}`);
    }
  }
});

// The package above a pin header, every pad led to the header pin that keeps
// the nets from crossing: the escape of pcb-p23.test.mts, on a chosen layer count.
const escape = (footprint: string, rot: number, layers: 2 | 4) => {
  const d = {
    components: [{ id: 'u', type: 'generic', name: 'IC', footprint, x: 0, y: 0 }, { id: 'j', type: 'generic', name: 'Connector', x: 0, y: 200 }],
    nets: [],
    pcb: { u: { x: 80, y: 12, rot }, j: { x: 80, y: 30 } },
    ...(layers === 4 ? { fab: { layers: 4 } } : {}),
  } as Design;
  const bare = board(d);
  const u = bare.parts[0];
  const turn = (i: number) => { const p = bare.pads[i]; const a = Math.atan2(-(p.x - u.x), -(p.y - u.y)); return a < -1e-9 ? a + 2 * Math.PI : a; };
  const order = [...u.pads].filter((i) => bare.pads[i].num !== u.fp.exposed).sort((i, j) => turn(i) - turn(j));
  d.nets = order.map((i, k) => ({ id: `n${k}`, name: `N${k + 1}`, connections: [{ componentId: 'u', pinId: bare.pads[i].num }, { componentId: 'j', pinId: `P${k + 1}` }] }));
  return fab(d);
};

test('escape: a hundred pins round one header get 99 out on four layers where two get 97; at 0.4 mm pitch four layers change nothing', () => {
  const two = escape('LQFP-100', 0, 2);
  const more = escape('LQFP-100', 0, 4);
  assert.equal(two.routing.routed, 97);
  assert.equal(more.routing.routed, 99);
  assert.deepEqual(more.check.violations, []);
  // A 0.25 mm track fits between no two pads at 0.4 mm pitch: that is the pads' doing, not the layers'.
  const stuck = escape('QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm', 0, 4);
  assert.equal(stuck.routing.routed, 0);
  assert.equal(stuck.routing.tracks.length, 0);
  assert.ok(stuck.routing.unrouted.every((u) => u.reason === 'blocked'));
  assert.match(fabChecklist(stuck).find((c) => c.key === 'routing')!.text, /a 0\.25 mm track cannot leave it and stay 0\.2 mm clear of them/);
});

// ROUTE_ESCAPES=all runs every fine-pitch file at the four quarter turns on both layer counts and prints the table by pitch.
test('escape, measured: every fine-pitch file on two layers and on four', { skip: process.env.ROUTE_ESCAPES ? false : 'set ROUTE_ESCAPES=all to measure all 111 files' }, (t) => {
  const rows = new Map<string, { files: number; boards: number; pads: number; out2: number; out4: number; full2: number; full4: number }>();
  for (const pkg of FINE_PACKAGES) {
    const key = pkg.pitch >= 0.8 ? '0.8' : pkg.pitch >= 0.6 ? '0.65 and 0.635' : pkg.pitch >= 0.5 ? '0.5' : '0.4';
    const row = rows.get(key) || { files: 0, boards: 0, pads: 0, out2: 0, out4: 0, full2: 0, full4: 0 };
    rows.set(key, row);
    row.files += 1;
    for (const rot of [0, 90, 180, 270]) {
      const two = escape(pkg.name, rot, 2);
      const more = escape(pkg.name, rot, 4);
      assert.ok(more.routing.routed >= two.routing.routed, `${pkg.name} at ${rot}: ${more.routing.routed} on four layers, ${two.routing.routed} on two`);
      assert.deepEqual(more.check.violations, [], `${pkg.name} at ${rot}`);
      row.boards += 1;
      row.pads += two.routing.connections;
      row.out2 += two.routing.routed;
      row.out4 += more.routing.routed;
      row.full2 += two.routing.unrouted.length ? 0 : 1;
      row.full4 += more.routing.unrouted.length ? 0 : 1;
    }
  }
  for (const [pitch, r] of rows) t.diagnostic(`${pitch} mm: ${r.files} files, ${r.boards} boards; two layers ${r.full2} boards complete, ${r.out2} of ${r.pads} pads out; four layers ${r.full4} boards complete, ${r.out4} of ${r.pads} pads out`);
});

test('random boards on four layers: never more left unrouted than on two, and the check finds no fault in what the router draws', (t) => {
  const boards = Number(process.env.ROUTE_BOARDS) || 40;
  const tally = { connections: 0, two: 0, four: 0, ms2: 0, ms4: 0, slow2: 0, slow4: 0, opened: 0, inner: 0 };
  const reasons: Record<string, number> = {};
  for (let seed = 1; seed <= boards; seed++) {
    const d = randomBoard(seed);
    let t0 = performance.now();
    const two = fab(d);
    let took = performance.now() - t0;
    tally.ms2 += took;
    tally.slow2 = Math.max(tally.slow2, took);
    t0 = performance.now();
    const f = fab(four(d));
    took = performance.now() - t0;
    tally.ms4 += took;
    tally.slow4 = Math.max(tally.slow4, took);
    tally.connections += f.routing.connections;
    tally.two += two.routing.unrouted.length;
    tally.four += f.routing.unrouted.length;
    if (f.routing.outerLeft) tally.opened += 1;
    tally.inner += f.routing.tracks.filter((q) => q.layer > 1).length;
    for (const u of f.routing.unrouted) reasons[u.reason] = (reasons[u.reason] || 0) + 1;
    assert.equal(f.routing.connections, two.routing.connections, `board ${seed}`);
    assert.ok(f.routing.unrouted.length <= two.routing.unrouted.length, `board ${seed}: ${f.routing.unrouted.length} open on four layers, ${two.routing.unrouted.length} on two`);
    assert.equal(f.routing.outerLeft, two.routing.unrouted.length, `board ${seed}: the outer layers alone leave what two layers leave`);
    assert.deepEqual(routerFaults(f), [], `board ${seed}`);
    if (seed % 2) assert.equal(f.check.ok, true, `board ${seed}: an auto-placed board has no fault at all`);
  }
  t.diagnostic(`${boards} boards, ${tally.connections} connections: ${tally.two} unrouted on two layers (${(100 * tally.two / tally.connections).toFixed(3)} %), ${tally.four} on four (${(100 * tally.four / tally.connections).toFixed(3)} %), left as ${JSON.stringify(reasons)}; `
    + `the inner layers were opened on ${tally.opened} boards and carry ${tally.inner} tracks; ${(tally.ms2 / boards).toFixed(1)} ms a board on two layers (slowest ${tally.slow2.toFixed(0)}), ${(tally.ms4 / boards).toFixed(1)} on four (slowest ${tally.slow4.toFixed(0)})`);
});

// Large boards packed 0.51 mm apart, where two layers run out: odd seeds (placed automatically), 43 or more parts.
//   ROUTE_LARGE=150 node --test studio/app/tests/pcblayers.test.mts
test('large packed boards: four layers finish connections two layers cannot, and never fewer', (t) => {
  const boards = Number(process.env.ROUTE_LARGE) || 2;
  const tally = { connections: 0, two: 0, four: 0, ms2: 0, ms4: 0, slow2: 0, slow4: 0, parts: [Infinity, 0] };
  for (let k = 0; k < boards; k++) {
    const seed = 2 * k + 1;
    const d = packed(randomBoard(seed, { least: 43, spread: 10 }), 0.51);
    let t0 = performance.now();
    const two = fab(d);
    let took = performance.now() - t0;
    tally.ms2 += took;
    tally.slow2 = Math.max(tally.slow2, took);
    t0 = performance.now();
    const f = fab(four(d));
    took = performance.now() - t0;
    tally.ms4 += took;
    tally.slow4 = Math.max(tally.slow4, took);
    tally.connections += f.routing.connections;
    tally.two += two.routing.unrouted.length;
    tally.four += f.routing.unrouted.length;
    tally.parts = [Math.min(tally.parts[0], f.board.parts.length), Math.max(tally.parts[1], f.board.parts.length)];
    assert.ok(f.routing.unrouted.length <= two.routing.unrouted.length, `board ${seed}`);
    assert.equal(f.check.ok, true, `board ${seed}: ${f.check.violations[0]?.text}`);
    assert.equal(two.check.ok, true, `board ${seed}`);
  }
  t.diagnostic(`${boards} boards of ${tally.parts[0]} to ${tally.parts[1]} parts, ${tally.connections} connections: ${tally.two} unrouted on two layers (${(100 * tally.two / tally.connections).toFixed(2)} %), ${tally.four} on four (${(100 * tally.four / tally.connections).toFixed(2)} %); `
    + `${(tally.ms2 / boards).toFixed(0)} ms a board on two layers (slowest ${tally.slow2.toFixed(0)}), ${(tally.ms4 / boards).toFixed(0)} on four (slowest ${tally.slow4.toFixed(0)})`);
});

// ── the check ────────────────────────────────────────────────────────────────

test('check: it measures the inner layers; copper put on the wrong one, too near a pad or on a missing layer is reported by layer', () => {
  const f = fab(crossedTight(4)());
  assert.equal(f.check.ok, true);
  const at = f.routing.tracks.findIndex((t) => t.layer === INNER_1 || t.layer === INNER_2);
  const layer = f.routing.tracks[at].layer;
  const name = layerName(layer, f.board.layers);

  // The inner track taken away: its net is in two pieces, and the check says which net.
  const gone = copy(f.routing);
  const taken = gone.tracks.splice(at, 1)[0];
  const open = checkBoard(f.board, gone);
  assert.equal(open.ok, false);
  assert.ok(open.violations.some((v) => v.kind === 'open' && v.text.startsWith(`${f.board.nets[taken.net].name} is in 2 separate pieces of copper where one piece is expected`)), open.violations.map((v) => v.text).join(' | '));
  // Moved to the other inner layer it still joins its ends, which are a via or a drilled pad and so on every layer: the net is not open.
  const moved = copy(f.routing);
  moved.tracks[at].layer = layer === INNER_1 ? INNER_2 : INNER_1;
  assert.ok(!checkBoard(f.board, moved).violations.some((v) => v.kind === 'open'));

  // A track of one net laid across a through-hole pad of another, on an inner layer only.
  const pad = f.board.pads.find((p) => p.net >= 0 && p.net !== f.routing.tracks[at].net && p.drill > 0)!;
  const across = copy(f.routing);
  across.tracks.push({ net: f.routing.tracks[at].net, layer, width: 0.25, pts: [{ x: pad.x - 0.6, y: pad.y }, { x: pad.x + 0.6, y: pad.y }] });
  const hit = checkBoard(f.board, across);
  const padName = `${f.board.parts[pad.part].ref} pad ${pad.num}`;
  assert.ok(hit.violations.some((v) => v.kind === 'clearance' && (v.text.includes(`touches ${padName} on the ${name} layer`) || v.text.startsWith(`${padName} touches `) && v.text.includes(` track on the ${name} layer`))), hit.violations.map((v) => v.text).join(' | '));

  // 0.1 mm from a via of another net, on an inner layer where nothing else is near: named by that layer.
  const via = f.routing.vias.find((v) => v.net !== f.routing.tracks[at].net)!;
  const beside = copy(f.routing);
  const y = via.y + via.d / 2 + 0.1 + 0.125;
  beside.tracks.push({ net: f.routing.tracks[at].net, layer: INNER_2, width: 0.25, pts: [{ x: via.x - 0.3, y }, { x: via.x + 0.3, y }] });
  const close = checkBoard(f.board, beside).violations.filter((v) => v.kind === 'clearance' && / via/.test(v.text));
  assert.ok(close.some((v) => /is 0\.1 mm from .* on the inner 2 layer; the rule is 0\.2 mm/.test(v.text)), close.map((v) => v.text).join(' | '));

  // A pour on a layer the board does not have, and a track on one.
  const two = fab(poured(mixed)());
  const lost = copy(two.routing);
  lost.pours![0].layer = INNER_1;
  assert.ok(checkBoard(two.board, lost).violations.some((v) => v.kind === 'pour' && v.text === 'a pour names a net or a layer the board does not have'));
  const stray = copy(two.routing);
  stray.tracks[0].layer = INNER_2;
  assert.ok(checkBoard(two.board, stray).violations.some((v) => v.kind === 'manual' && v.text === '1 track is on a copper layer this board does not have'));
});

test('check: a surface-mount pad meets copper on its own layer only; an inner track may pass under it', () => {
  const f = fab(four(soicTimer()));
  assert.equal(f.check.ok, true);
  const pad = f.board.pads.find((p) => p.drill === 0 && p.net >= 0)!;
  const other = f.board.nets.findIndex((n, i) => i !== pad.net && n.pads.length > 1);
  for (const [layer, clash] of [[INNER_1, false], [INNER_2, false], [BOTTOM, false], [TOP, true]] as Array<[number, boolean]>) {
    const r = copy(f.routing);
    r.tracks.push({ net: other, layer, width: 0.2, pts: [{ x: pad.x - 0.05, y: pad.y }, { x: pad.x + 0.05, y: pad.y }] });
    const said = checkBoard(f.board, r).violations.filter((v) => v.kind === 'clearance' && v.text.includes(`${f.board.parts[pad.part].ref} pad ${pad.num} `));
    assert.equal(said.length > 0, clash, `layer ${layer}: ${said.map((v) => v.text).join(' | ')}`);
  }
});

// ── pours and planes ─────────────────────────────────────────────────────────

test('pour settings: true is the default layer, a list names layers below the top, a plane names a net', () => {
  assert.deepEqual(fabSettingsOf(undefined), { pour: false, pourLayers: null, plane: null });
  assert.deepEqual(fabSettingsOf(withFab(blink(), { pour: true })), { pour: true, pourLayers: null, plane: null });
  assert.deepEqual(fabSettingsOf(withFab(blink(), { pour: { layers: [2, 1, 2] } })), { pour: true, pourLayers: [2, 1], plane: null });
  // The top takes no pour; nor does a layer that is not one, and a list with nothing left is no pour.
  assert.deepEqual(fabSettingsOf(withFab(blink(), { pour: { layers: [0, 3, 7, '2'] } })), { pour: true, pourLayers: [3], plane: null });
  assert.deepEqual(fabSettingsOf(withFab(blink(), { pour: { layers: [0] } })), { pour: false, pourLayers: null, plane: null });
  for (const junk of [false, 'yes', 1, {}, { layers: 'all' }]) assert.equal(fabSettingsOf(withFab(blink(), { pour: junk })).pour, false, JSON.stringify(junk));
  assert.deepEqual(fabSettingsOf(withFab(blink(), { plane: { net: 'vcc' } })).plane, { net: 'vcc', layer: null });
  assert.deepEqual(fabSettingsOf(withFab(blink(), { plane: { net: 'vcc', layer: 3 } })).plane, { net: 'vcc', layer: 3 });
  assert.deepEqual(fabSettingsOf(withFab(blink(), { plane: { net: 'vcc', layer: 1 } })).plane, { net: 'vcc', layer: null });
  assert.equal(fabSettingsOf(withFab(blink(), { plane: { net: 7 } })).plane, null);
  assert.equal(defaultPourLayer(copperLayers(2)), 1);
  assert.equal(defaultPourLayer(copperLayers(4)), 2);
});

test('pours asked: the bottom on two layers, the inner layer under the top on four, a plane on the inner layer left free; what cannot be made is said', () => {
  const vcc = mixed().nets!.find((n) => n.name === 'VCC')!.id;
  const ask = (d: Design) => { const b = board(d); const r = poursAsked(d, b); return [r.asks.map((a) => `${b.nets[a.net].name}@${a.layer}`), r.notes]; };
  assert.deepEqual(ask(withFab(mixed(), { pour: true })), [['GND@1'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: true })), [['GND@2'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: { layers: [1, 3] } })), [['GND@3', 'GND@1'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: true, plane: { net: vcc } })), [['GND@2', 'VCC@3'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: { layers: [3] }, plane: { net: vcc } })), [['VCC@2', 'GND@3'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, plane: { net: vcc } })), [['VCC@3'], []]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, plane: { net: vcc, layer: 2 } })), [['VCC@2'], []]);
  // What cannot be made.
  assert.deepEqual(ask(withFab(mixed(), { pour: { layers: [2] } })), [[], ['the ground pour is asked for on an inner layer and the board has two layers: nothing was poured']]);
  assert.deepEqual(ask(withFab(mixed(), { pour: { layers: [2, 1] } })), [['GND@1'], ['the ground pour is asked for on an inner layer and the board has two layers: that part of it was not made']]);
  assert.deepEqual(ask(withFab(mixed(), { pour: true, plane: { net: vcc } })), [['GND@1'], ['a supply plane is asked for and the board has two layers: no plane was made']]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: true, plane: { net: 'gone' } })), [['GND@2'], ['the net the supply plane names is not on the board: no plane was made']]);
  const gnd = board(mixed()).nets.find((n) => n.name === 'GND')!.ids[0];
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: true, plane: { net: gnd } })), [['GND@2'], ["the supply plane names GND, which is the ground pour's net: no second plane was made"]]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: { layers: [2, 3] }, plane: { net: vcc } })), [['GND@2', 'GND@3'], ['the ground pour is on both inner layers: no VCC plane was made there']]);
  assert.deepEqual(ask(withFab(mixed(), { layers: 4, pour: true, plane: { net: vcc, layer: 2 } })), [['GND@2'], ['the ground pour is on the inner 1 layer: no VCC plane was made there']]);
  assert.deepEqual(ask(withFab(crossed(), { layers: 4, pour: true })), [[], ['the board has no ground net: nothing was poured']]);
});

/** Every pour rectangle against everything else on its layer, with the check's own distances. */
function pourGaps(f: Fab): { least: number; rule: number; under: number } {
  let least = Infinity;
  let rule = 0;
  let under = 0;
  for (const pour of f.routing.pours || []) {
    const own = f.routing.rules.nets[pour.net].clearance;
    const others: Array<{ shape: Parameters<typeof gapBetween>[0]; need: number }> = [];
    for (const p of f.board.pads) {
      if (p.net === pour.net) continue;
      const shape = p.shape === 'circle' ? { t: 'c' as const, x: p.x, y: p.y, r: p.w / 2 } : { t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, ...(p.r ? { k: p.r } : {}) };
      if (padLayers(p, f.board.layers).includes(pour.layer)) others.push({ shape, need: Math.max(own, p.net >= 0 ? f.routing.rules.nets[p.net].clearance : f.routing.rules.clearance) });
      // A surface-mount pad is not on an inner layer: the plane may run under it.
      else if (pour.rects.some((r) => gapBetween({ t: 'r', ...r }, shape) <= 0)) under += 1;
    }
    for (const t of f.routing.tracks) if (t.layer === pour.layer && t.net !== pour.net) for (let k = 1; k < t.pts.length; k++) others.push({ shape: { t: 's', ax: t.pts[k - 1].x, ay: t.pts[k - 1].y, bx: t.pts[k].x, by: t.pts[k].y, r: t.width / 2 }, need: Math.max(own, f.routing.rules.nets[t.net].clearance) });
    for (const v of f.routing.vias) if (v.net !== pour.net) others.push({ shape: { t: 'c', x: v.x, y: v.y, r: v.d / 2 }, need: Math.max(own, f.routing.rules.nets[v.net].clearance) });
    for (const r of pour.rects) for (const o of others) {
      const gap = gapBetween({ t: 'r', ...r }, o.shape);
      if (gap - o.need < least - rule) { least = gap; rule = o.need; }
    }
  }
  return { least, rule, under };
}

test('planes: on an inner layer the pour keeps the clearance from every other net\'s hole and via, relieves its own through-hole pads, and runs under surface-mount parts', () => {
  const f = fab(P27_FIXTURES.fourPlanes());
  assert.deepEqual(f.check.violations, []);
  assert.deepEqual(f.routing.pours!.map((p) => [f.board.nets[p.net].name, p.layer]), [['GND', INNER_1], ['VCC', INNER_2]]);
  const gaps = pourGaps(f);
  assert.ok(gaps.least >= gaps.rule - 1e-9 && gaps.least < gaps.rule + 0.3, `nearest other copper ${gaps.least} mm, rule ${gaps.rule}`);
  assert.ok(gaps.under > 0, 'a plane runs under surface-mount pads of other nets, which are not on its layer');
  for (const pour of f.routing.pours!) {
    const tht = f.board.nets[pour.net].pads.filter((i) => f.board.pads[i].drill > 0).length;
    assert.equal(pour.relieved, tht, `${f.board.nets[pour.net].name}: every through-hole pad of the net is on spokes`);
    assert.equal(pour.relievedSmd, 0);
    // In the ring a quarter of a millimetre outside a relieved pad the plane is only spokes: well under half of it.
    for (const i of f.board.nets[pour.net].pads) {
      const p = f.board.pads[i];
      if (!(p.drill > 0)) continue;
      const ring = p.w / 2 + pour.thermalGap / 2;
      let covered = 0;
      for (let k = 0; k < 360; k++) {
        const x = p.x + ring * Math.cos((k * Math.PI) / 180) * (p.shape === 'circle' ? 1 : Math.SQRT2);
        const y = p.y + ring * Math.sin((k * Math.PI) / 180) * (p.shape === 'circle' ? 1 : Math.SQRT2);
        if (pour.rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)) covered += 1;
      }
      assert.ok(covered > 0 && covered < 200, `${f.board.parts[p.part].ref} pad ${p.num}: ${covered} of 360 points of the ring are plane`);
    }
  }
  // The pour on two layers of one board: the inner one under the top and the bottom, each measured.
  const both = fab(P27_FIXTURES.fourFine());
  assert.deepEqual(both.routing.pours!.map((p) => p.layer), [INNER_1, BOTTOM]);
  assert.deepEqual(both.check.violations, []);
  const g2 = pourGaps(both);
  assert.ok(g2.least >= g2.rule - 1e-9);
  // On the bottom the surface-mount ground pads are on spokes as before; on the inner layer there is none to relieve.
  assert.deepEqual(both.routing.pours!.map((p) => [p.relieved, p.relievedSmd]), [[1, 0], [3, 2]]);
  // A two-layer board is poured as it always was.
  const two = fab(poured(mixed)());
  assert.deepEqual(two.routing.pours!.map((p) => p.layer), [BOTTOM]);
  assert.equal(two.routing.byPlane, undefined);
});

/**
 * The pads of a net that are one piece of copper, from a bitmap of the copper
 * that knows nothing of the router, the pour generator or the check: every
 * layer is drawn at 0.025 mm, a pixel is copper only when its centre is at
 * least half a pixel's diagonal inside a shape of the net, pixels join their
 * four neighbours, and layers join where a via or a drilled pad stands.
 */
function bitmapPieces(f: Fab, net: number): number[][] {
  const px = 0.025;
  const margin = (px * Math.SQRT2) / 2;
  const o = f.board.outline;
  const nx = Math.ceil((o.maxX - o.minX) / px);
  const ny = Math.ceil((o.maxY - o.minY) / px);
  const L = f.board.layers.length;
  const bits = new Uint8Array(nx * ny * L);
  const slot = (layer: number) => f.board.layers.indexOf(layer);
  const paint = (layer: number, x0: number, y0: number, x1: number, y1: number, inside: (x: number, y: number) => boolean) => {
    const off = slot(layer) * nx * ny;
    for (let j = Math.max(0, Math.floor((y0 - o.minY) / px)); j <= Math.min(ny - 1, Math.ceil((y1 - o.minY) / px)); j++) {
      for (let i = Math.max(0, Math.floor((x0 - o.minX) / px)); i <= Math.min(nx - 1, Math.ceil((x1 - o.minX) / px)); i++) {
        if (inside(o.minX + (i + 0.5) * px, o.minY + (j + 0.5) * px)) bits[off + j * nx + i] = 1;
      }
    }
  };
  const disc = (layer: number, cx: number, cy: number, r: number) => paint(layer, cx - r, cy - r, cx + r, cy + r, (x, y) => Math.hypot(x - cx, y - cy) <= r - margin);
  const through: Array<{ x: number; y: number }> = [];
  for (const p of f.board.pads) {
    if (p.net !== net) continue;
    for (const layer of padLayers(p, f.board.layers)) {
      if (p.shape === 'circle') disc(layer, p.x, p.y, p.w / 2);
      else paint(layer, p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2, (x, y) => Math.abs(x - p.x) <= p.w / 2 - margin - (p.r || 0) * 0.3 && Math.abs(y - p.y) <= p.h / 2 - margin - (p.r || 0) * 0.3);
    }
    if (p.drill > 0) through.push(p);
  }
  for (const v of f.routing.vias) if (v.net === net) { for (const layer of f.board.layers) disc(layer, v.x, v.y, v.d / 2); through.push(v); }
  for (const t of f.routing.tracks) {
    if (t.net !== net) continue;
    const r = t.width / 2;
    for (let k = 1; k < t.pts.length; k++) {
      const a = t.pts[k - 1];
      const b = t.pts[k];
      const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      paint(t.layer, Math.min(a.x, b.x) - r, Math.min(a.y, b.y) - r, Math.max(a.x, b.x) + r, Math.max(a.y, b.y) + r, (x, y) => {
        const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / len2)) : 0;
        return Math.hypot(x - (a.x + u * (b.x - a.x)), y - (a.y + u * (b.y - a.y))) <= r - margin;
      });
    }
  }
  // A pour is drawn rectangle by rectangle, each shrunk by the margin: two rectangles that only touch are joined by nothing here unless the pixels on both sides of the seam are copper.
  for (const pour of f.routing.pours || []) if (pour.net === net) for (const q of pour.rects) paint(pour.layer, q.x0, q.y0, q.x1, q.y1, (x, y) => x >= q.x0 && x <= q.x1 && y >= q.y0 && y <= q.y1);

  const label = new Int32Array(nx * ny * L).fill(-1);
  const link: number[] = [];
  const find = (i: number): number => (link[i] === i ? i : (link[i] = find(link[i])));
  const stack: number[] = [];
  for (let s = 0; s < bits.length; s++) {
    if (!bits[s] || label[s] >= 0) continue;
    const id = link.length;
    link.push(id);
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const c = stack.pop()!;
      const i = c % nx;
      const j = Math.floor(c / nx) % ny;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (i + di < 0 || i + di >= nx || j + dj < 0 || j + dj >= ny) continue;
        const n = c + di + dj * nx;
        if (bits[n] && label[n] < 0) { label[n] = id; stack.push(n); }
      }
    }
  }
  const at = (layer: number, x: number, y: number): number => label[slot(layer) * nx * ny + Math.floor((y - o.minY) / px) * nx + Math.floor((x - o.minX) / px)];
  // A drilled pad's own land is ring-shaped only in the file; here it is solid, and a point just inside its edge stands for it on each layer.
  for (const h of through) {
    const ids = f.board.layers.map((layer) => at(layer, h.x, h.y)).filter((id) => id >= 0);
    for (const id of ids.slice(1)) link[find(id)] = find(ids[0]);
  }
  const by = new Map<number, number[]>();
  for (const i of f.board.nets[net].pads) {
    const p = f.board.pads[i];
    const id = find(at(padLayers(p, f.board.layers)[0], p.x, p.y));
    if (!by.has(id)) by.set(id, []);
    by.get(id)!.push(i);
  }
  return [...by.values()].map((list) => list.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
}

/** The pads of a net by the piece of copper the check puts them in. */
function checkPieces(f: Fab, net: number, routing = f.routing): number[][] {
  const piece = padPieces(f.board, routing);
  const by = new Map<number, number[]>();
  for (const i of f.board.nets[net].pads) { if (!by.has(piece[i])) by.set(piece[i], []); by.get(piece[i])!.push(i); }
  return [...by.values()].map((list) => list.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
}

test('planes make connections: what the Studio calls connected by a plane is one piece of copper in a bitmap of the layers, and comes apart when the plane is taken away', () => {
  for (const [name, byPlane] of [['fourPlanes', 11], ['fourEll', 11]] as Array<[string, number]>) {
    const f = fab(P27_FIXTURES[name]());
    assert.deepEqual([f.routing.routed, f.routing.connections, f.routing.unrouted.length], [25, 25, 0], name);
    assert.deepEqual(f.check.violations, [], name);
    assert.equal(f.routing.byPlane, byPlane, name);
    for (const pour of f.routing.pours!) {
      const net = pour.net;
      // One piece, by the check and by the bitmap.
      assert.equal(checkPieces(f, net).length, 1, name);
      assert.deepEqual(bitmapPieces(f, net), checkPieces(f, net), `${name} ${f.board.nets[net].name}`);
      // Without the plane the net is in pieces, by both, and the check says so: no track stands in for it.
      const bare: Fab = { ...f, routing: { ...f.routing, pours: f.routing.pours!.filter((q) => q !== pour) } };
      assert.ok(checkPieces(bare, net, bare.routing).length > 1, name);
      assert.deepEqual(bitmapPieces(bare, net), checkPieces(bare, net, bare.routing), `${name} ${f.board.nets[net].name} without its plane`);
      const said = checkBoard(f.board, bare.routing);
      assert.ok(said.violations.some((v) => v.kind === 'open' && v.text.startsWith(`${f.board.nets[net].name} is in `)), said.violations.map((v) => v.text).join(' | '));
      // The plane on the wrong inner layer joins nothing it should: its spokes meet the pads on another layer, but then it lies across the other plane.
      const swapped = copy(f.routing);
      swapped.pours!.find((q) => q.net === net)!.layer = BOTTOM;
      assert.equal(checkBoard(f.board, swapped).ok, false, name);
    }
    // A net with no pour is joined by tracks alone: taking the pours away leaves it whole.
    const other = f.board.nets.findIndex((n, i) => n.pads.length > 1 && !f.routing.pours!.some((q) => q.net === i));
    assert.equal(checkPieces(f, other, { ...f.routing, pours: [] }).length, 1, name);
  }
});

test('planes make connections: with the plane on, fewer tracks; never more connections open than with every net routed by tracks', () => {
  const plain = fab(four(mixed()));
  const planes = fab(P27_FIXTURES.fourPlanes());
  assert.ok(planes.routing.tracks.length < plain.routing.tracks.length, `${planes.routing.tracks.length} tracks with planes, ${plain.routing.tracks.length} without`);
  assert.equal(plain.routing.byPlane, undefined);
  // The poured nets have fewer tracks, the other nets the same ones.
  for (const name of ['GND', 'VCC']) {
    const tracks = (f: Fab) => f.routing.tracks.filter((t) => t.net === netNamed(f, name)).length;
    assert.ok(tracks(planes) < tracks(plain), `${name}: ${tracks(planes)} tracks with its plane, ${tracks(plain)} without`);
  }
  // No track joins two through-hole pads of a poured net: the plane does that.
  const gnd = netNamed(planes, 'GND');
  const drilled = (q: { x: number; y: number }) => planes.board.pads.some((p) => p.net === gnd && p.drill > 0 && Math.hypot(q.x - p.x, q.y - p.y) < 1e-6);
  assert.ok(!planes.routing.tracks.some((t) => t.net === gnd && drilled(t.pts[0]) && drilled(t.pts[t.pts.length - 1])));
  // The fine-pitch board: routing ground last, round everything else, would leave two ground pins of the QFN open; the Studio keeps the routing that leaves none.
  const fine = fab(P27_FIXTURES.fourFine());
  assert.deepEqual([fine.routing.routed, fine.routing.connections], [20, 20]);
  assert.deepEqual(fine.check.violations, []);
  // Twelve random boards with a ground net, on four layers, with the plane and without.
  let made = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const d = randomBoard(seed);
    const big = [...d.nets!].sort((p, q) => q.connections.length - p.connections.length)[0];
    big.name = 'GND';
    const bare = fab(four(d));
    const f = fab(withFab(d, { layers: 4, pour: true }));
    assert.ok(f.routing.unrouted.length <= bare.routing.unrouted.length, `board ${seed}: ${f.routing.unrouted.length} open with the plane, ${bare.routing.unrouted.length} without`);
    assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections, `board ${seed}`);
    assert.deepEqual(routerFaults(f), [], `board ${seed}`);
    assert.deepEqual(f.check.violations.filter((v) => v.kind === 'pour'), [], `board ${seed}`);
    made += f.routing.byPlane || 0;
    const net = groundNetOf(f.board);
    if (net < 0) continue;
    // The claim is the copper's: the open ground connections are exactly the pieces beyond the first.
    assert.equal(f.routing.unrouted.filter((u) => u.net === net).length, checkPieces(f, net).length - 1, `board ${seed}`);
    if (seed % 2 && seed <= 7) assert.deepEqual(bitmapPieces(f, net), checkPieces(f, net), `board ${seed}: the bitmap and the check agree on which ground pads are joined`);
  }
  assert.ok(made >= 10, `${made} connections made by a plane on the twelve boards`);
});

test('planes: a two-layer board keeps the old rule, and a pour there makes no connection', () => {
  for (const make of [blink, mixed, soicTimer]) {
    const plain = fab(make());
    const f = fab(poured(make)());
    assert.deepEqual(f.routing.tracks, plain.routing.tracks);
    assert.deepEqual(f.routing.vias, plain.routing.vias);
    assert.equal(f.routing.byPlane, undefined);
  }
});

// ── stored copper ────────────────────────────────────────────────────────────

test('stored copper: a track on an inner layer is kept in the design whatever the layer count, and is copper only on four layers', () => {
  const d = byHandInner();
  assert.deepEqual(storedCopper(d).tracks.map((t) => [t.id, t.layer, t.pts.length]), [['t1', 0, 2], ['t2', 2, 3]]);
  // Layer 3 is a layer; 4, -1 and 1.5 are not.
  const junk = withFab(blink(), { tracks: [3, 4, -1, 1.5].map((layer, i) => ({ id: `t${i}`, net: 'sig', layer, width: 0.25, pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })) });
  assert.deepEqual(storedCopper(junk).tracks.map((t) => t.layer), [3]);

  const f = fab(d);
  assert.deepEqual(f.check.violations, []);
  assert.deepEqual([f.routing.routed, f.routing.connections], [3, 3]);
  const drawn = f.routing.tracks.filter((t) => t.manual);
  assert.deepEqual(drawn.map((t) => [f.board.nets[t.net].name, t.layer]), [['D13', 0], ['D13', 2]]);
  // The autorouter adds nothing to the net: the inner track joins the via to the header's pin on its inner land.
  assert.equal(f.routing.tracks.filter((t) => !t.manual && f.board.nets[t.net].name === 'D13').length, 0);
  // Settling writes the attachments down and changes nothing else.
  const s = settleCopper(d, f.board);
  assert.deepEqual(storedCopper(s.design).tracks.map((t) => [t.layer, t.pts, t.ends]), [
    [0, storedCopper(d).tracks[0].pts, [{ part: 'r1', pad: '1' }, null]],
    [2, storedCopper(d).tracks[1].pts, [null, { part: 'u1', pad: '3' }]],
  ]);

  // Drawing: points on the top, a layer change to inner 2, points there.
  const drawnNow = addRoute(four(blink()), 'sig', 0.25, [
    { x: 16.77, y: 1.52, layer: 0 }, { x: 16.75, y: 4, layer: 0 }, { x: 16.75, y: 4, layer: 3 }, { x: 9, y: 4, layer: 3 }, { x: 6.6, y: 1.52, layer: 3 },
  ], { d: 0.8, drill: 0.4 });
  assert.deepEqual(storedCopper(drawnNow).tracks.map((t) => [t.layer, t.pts.length, t.route]), [[0, 2, 'r1'], [3, 3, 'r1']]);
  assert.deepEqual(storedCopper(drawnNow).vias.map((v) => [v.x, v.y, v.route]), [[16.75, 4, 'r1']]);
  assert.deepEqual(fab(drawnNow).check.violations, []);
});

test('stored copper: back on two layers the inner track is in no file, is not altered, is reported and refuses the copper files until it is dealt with', () => {
  const d = P27_FIXTURES.fourBack();
  const f = fab(d);
  assert.deepEqual(f.board.layers, [0, 1]);
  assert.deepEqual(f.routing.offLayer, ['t2']);
  assert.equal(f.routing.orphans, undefined);
  // It is not copper: no track of the board is on an inner layer, and the router has made the connection again.
  assert.ok(f.routing.tracks.every((t) => t.layer === 0 || t.layer === 1));
  assert.deepEqual([f.routing.routed, f.routing.connections], [3, 3]);
  assert.equal(f.check.ok, false);
  assert.deepEqual(f.check.violations.map((v) => [v.kind, v.text]), [['manual', '1 hand-drawn piece of copper is on an inner layer, and the board has two layers: it is in no file. Set the board to four layers again, or delete it on the PCB tab']]);
  const rows = exportChecklist(d, refs(d), f);
  assert.match(fabBlocked(rows, 'gerber')!, /on an inner layer, and the board has two layers/);
  assert.equal(fabBlocked(rows, 'ipc2581'), fabBlocked(rows, 'gerber'));
  assert.equal(fabBlocked(rows, 'stl'), null);
  assert.equal(fabBlocked(rows, 'pnp'), null);
  // Deriving and settling leave it exactly as stored.
  assert.deepEqual(manualCopperOf(d, f.board).offLayer, ['t2']);
  assert.deepEqual(storedCopper(settleCopper(d, f.board).design).tracks.find((t) => t.id === 't2'), storedCopper(d).tracks.find((t) => t.id === 't2'));
  // Four layers again: copper again, exactly the board it was.
  const again = fab(four(d));
  assert.deepEqual(again.check.violations, []);
  assert.equal(again.routing.offLayer, undefined);
  assert.deepEqual(again.routing.tracks, fab(byHandInner()).routing.tracks);
  // Or deleted: the two-layer board passes.
  const cleared = fab(deleteStored(d, f.routing.offLayer!));
  assert.deepEqual(cleared.check.violations, []);
  assert.equal(fabBlocked(exportChecklist(deleteStored(d, ['t2']), refs(d), cleared), 'gerber'), null);
});

test('stored copper: a connection on an inner layer follows its part, and goes to the other inner layer when its part is turned over', () => {
  // The header moved 2 mm: the connection is laid again and still uses the inner layer it was drawn on.
  const moved = replaced(byHandInner, { u1: { x: 4.06, y: 3.52 }, r1: { x: 17.595, y: 1.52 }, d1: { x: 28.745, y: 1.52 } })();
  const f = fab(moved);
  assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 });
  assert.deepEqual(f.check.violations, []);
  const pin = padOf(f, 'U1', '3');
  const drawn = f.routing.tracks.filter((t) => t.manual);
  assert.ok(drawn.some((t) => t.layer === INNER_1), `layers ${drawn.map((t) => t.layer)}`);
  assert.ok(drawn.some((t) => [t.pts[0], t.pts[t.pts.length - 1]].some((q) => Math.hypot(q.x - pin.x, q.y - pin.y) < 1e-6)));

  // A loop between two pins of one header, on inner 1; the header turned over carries it to inner 2, mirrored.
  const loop = (): Design => { const d = looped() as Design & { fab: { tracks: Array<Record<string, unknown>> } }; return { ...d, fab: { layers: 4, tracks: [{ ...d.fab.tracks[0], layer: 2 }] } } as Design; };
  const before = fab(loop());
  assert.deepEqual(before.check.violations, []);
  assert.deepEqual(before.routing.tracks.filter((t) => t.manual).map((t) => t.layer), [INNER_1]);
  const over = fab(replaced(loop, { j1: { x: 10, y: 10, side: 'bottom' }, r1: { x: 10, y: 16 } })());
  assert.deepEqual(over.routing.followed, { moved: 1, rerouted: 0, stretched: 0 });
  assert.deepEqual(over.routing.tracks.filter((t) => t.manual).map((t) => t.layer), [INNER_2]);
  assert.deepEqual(over.check.violations, []);
  const was = before.routing.tracks.find((t) => t.manual)!.pts;
  const now = over.routing.tracks.find((t) => t.manual)!.pts;
  // Mirrored left to right about the header's centre line (x = 10).
  assert.deepEqual(now.map((q) => [Math.round((20 - q.x) * 1000) / 1000, q.y]).sort(), was.map((q) => [Math.round(q.x * 1000) / 1000, q.y]).sort());
});

// ── the files ────────────────────────────────────────────────────────────────

/** A Gerber's flashes (x, y in mm) and its drawn strokes, read with nothing but the format. */
function readGerber(text: string): { function: string; flashes: Array<[number, number]>; strokes: number; regions: number } {
  const fn = (/%TF\.FileFunction,([^*]*)\*%/.exec(text) || [])[1];
  let regions = 0;
  let inRegion = false;
  let strokes = 0;
  const flashes: Array<[number, number]> = [];
  for (const line of text.split('\n')) {
    if (line === 'G36*') { inRegion = true; regions += 1; continue; }
    if (line === 'G37*') { inRegion = false; continue; }
    const m = /^X(-?\d+)Y(-?\d+)D0([123])\*$/.exec(line);
    if (!m || inRegion) continue;
    if (m[3] === '3') flashes.push([Number(m[1]) / 1e6, Number(m[2]) / 1e6]);
    else if (m[3] === '1') strokes += 1;
  }
  return { function: fn, flashes, strokes, regions };
}

test('Gerbers: a four-layer package has two inner copper files between the top and the bottom, numbered L2 and L3, and the bottom is L4', () => {
  const f = fab(P27_FIXTURES.fourCrossed());
  const files = gerberFiles(f.board, f.routing, f.check, 'Four', 'four');
  assert.deepEqual(files.map((x) => x.name), [
    'four-F_Cu.gtl', 'four-In1_Cu.g2', 'four-In2_Cu.g3', 'four-B_Cu.gbl', 'four-F_Mask.gts', 'four-B_Mask.gbs', 'four-F_Silkscreen.gto',
    'four-Edge_Cuts.gm1', 'four-PTH.drl', 'four-NPTH.drl', 'README.txt',
  ]);
  const text = (suffix: string) => files.find((x) => x.name.endsWith(suffix))!.text;
  const read = { top: readGerber(text('F_Cu.gtl')), in1: readGerber(text('In1_Cu.g2')), in2: readGerber(text('In2_Cu.g3')), bottom: readGerber(text('B_Cu.gbl')) };
  assert.deepEqual([read.top.function, read.in1.function, read.in2.function, read.bottom.function], ['Copper,L1,Top', 'Copper,L2,Inr', 'Copper,L3,Inr', 'Copper,L4,Bot']);
  assert.match(text('In1_Cu.g2'), /^G04 Inner 1 copper, layer 2 of 4 from the top, seen from the top\*\n/);
  // Every layer holds the board's 32 through-hole pads and its vias; the strokes are each layer's own tracks.
  for (const [key, layer] of [['top', 0], ['in1', 2], ['in2', 3], ['bottom', 1]] as Array<[keyof typeof read, number]>) {
    assert.equal(read[key].flashes.length, 32 + f.routing.vias.length, key);
    assert.equal(read[key].strokes, f.routing.tracks.filter((t) => t.layer === layer).reduce((n, t) => n + t.pts.length - 1, 0), key);
    assert.equal(read[key].regions, 0, key);
    assert.equal(text(copperLayer(layer, 4)!.gerber), copperGerber(f.board, f.routing, layer));
  }
  assert.ok(read.in1.strokes + read.in2.strokes > 0);
  // Drill files: the same form, spanning layers 1 to 4.
  assert.match(drillFile(f.board, f.routing, true), /^; #@! TF\.FileFunction,Plated,1,4,PTH$/m);
  assert.match(drillFile(f.board, f.routing, false), /^; #@! TF\.FileFunction,NonPlated,1,4,NPTH$/m);
  assert.equal(count(drillFile(f.board, f.routing, true), /^X/gm), 32 + f.routing.vias.length);
  assert.throws(() => copperGerber(fab(blink()).board, fab(blink()).routing, 2), /no copper layer 2/);

  // Surface-mount pads are on no inner layer; a plane is regions on its own layer and nowhere else.
  const p = fab(P27_FIXTURES.fourPlanes());
  const pf = gerberFiles(p.board, p.routing, p.check, 'Planes', 'planes');
  const layer = (suffix: string) => readGerber(pf.find((x) => x.name.endsWith(suffix))!.text);
  const drilled = p.board.pads.filter((q) => q.drill > 0).length;
  assert.equal(layer('In1_Cu.g2').flashes.length, drilled + p.routing.vias.length);
  assert.equal(layer('In2_Cu.g3').flashes.length, drilled + p.routing.vias.length);
  assert.ok(layer('F_Cu.gtl').flashes.length > drilled + p.routing.vias.length);
  assert.deepEqual([layer('F_Cu.gtl').regions, layer('In1_Cu.g2').regions, layer('In2_Cu.g3').regions, layer('B_Cu.gbl').regions], [0, p.routing.pours![0].rects.length, p.routing.pours![1].rects.length, 0]);
  assert.match(pf.find((x) => x.name.endsWith('In2_Cu.g3'))!.text, /%TO\.N,VCC\*%/);
  assert.match(pf.find((x) => x.name.endsWith('In1_Cu.g2'))!.text, /%TO\.N,GND\*%/);
});

test('README: it states the layer count, lists the layers from the top with the stack-up and its source, and says who confirms it', () => {
  const f = fab(P27_FIXTURES.fourPlanes());
  const text = fabReadme(f.board, f.routing, f.check, 'Planes');
  assert.match(text, /\nBoard: 82\.72 x 41\.54 mm, 4 copper layers, 14 parts, 38 pads\.\n/);
  assert.ok(text.includes([
    'Layers and stack-up, from the top down',
    '  L1 top copper  F_Cu.gtl  0.035 mm (1 oz)',
    '     prepreg 7628  0.2104 mm',
    '  L2 inner 1 copper  In1_Cu.g2  0.0152 mm (0.5 oz)',
    '     core  1.0788 mm',
    '  L3 inner 2 copper  In2_Cu.g3  0.0152 mm (0.5 oz)',
    '     prepreg 7628  0.2104 mm',
    '  L4 bottom copper  B_Cu.gbl  0.035 mm (1 oz)',
    "  Together 1.6 mm. These are the nominal figures of one fabricator's standard build (JLCPCB JLC04161H-7628,",
    '  as published), except the core: it is published as 1.065 mm, which adds up to 1.5862 mm, and is written here',
    "  as what brings the total to 1.6 mm. A stack-up is the fabricator's to confirm: ask for theirs.",
    '  Vias and through-hole pads go through all four layers. There are no blind or buried vias.',
  ].join('\n')));
  assert.match(text, /\n {2}In1_Cu\.g2 {8}inner 1 copper \(layer 2 from the top\), seen from the top\n {2}In2_Cu\.g3 {8}inner 2 copper \(layer 3 from the top\), seen from the top\n/);
  assert.match(text, /\n {2}Ground pour: inner 1 layer, joined to GND, .* 7 through-hole pads on thermal spokes/);
  assert.match(text, /\n {2}VCC plane: inner 2 layer, joined to VCC, .* 6 through-hole pads on thermal spokes/);
  assert.match(text, /\n {2}11 of the connections are made by a plane alone: the pad's own plated hole, or a via, stands in the plane, and no track is drawn for it\.\n/);
  assert.match(text, /\nThe board is specified as 1\.6 mm, 4 layers, 1 oz copper on the outer layers and 0\.5 oz on the inner ones; choose the same when ordering\.\n/);
  // A two-layer README says none of it.
  const two = fab(poured(mixed)());
  const old = fabReadme(two.board, two.routing, two.check, 'Two');
  assert.doesNotMatch(old, /stack-up|inner|made by a plane|In1_Cu/);
  assert.match(old, /, 2 copper layers, /);
  assert.match(old, /\nThe board is specified as 1\.6 mm, 2 layers, 1 oz copper; choose the same when ordering\.\n/);
});

/** The attributes of every element with this tag, read from the text. */
function elements(xml: string, tag: string): Array<Record<string, string>> {
  return [...xml.matchAll(new RegExp(`<${tag}( [^>]*?)?/?>`, 'g'))].map((m) => Object.fromEntries([...(m[1] || '').matchAll(/ ([A-Za-z]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
}

test('IPC-2581: four conductor layers in order, the prepreg and core between them, a stack-up that adds up, and lands on every layer a hole goes through', () => {
  const f = fab(P27_FIXTURES.fourPlanes());
  const xml = ipc2581Of(f, { name: 'Planes', revision: 3, timestamp: STAMP });
  const layers = elements(xml, 'Layer');
  assert.deepEqual(layers.slice(0, 7).map((l) => [l.name, l.layerFunction, l.side]), [
    ['F_Cu', 'CONDUCTOR', 'TOP'], ['Prepreg_1', 'DIELPREG', 'INTERNAL'], ['In1_Cu', 'CONDUCTOR', 'INTERNAL'], ['Core', 'DIELCORE', 'INTERNAL'],
    ['In2_Cu', 'CONDUCTOR', 'INTERNAL'], ['Prepreg_2', 'DIELPREG', 'INTERNAL'], ['B_Cu', 'CONDUCTOR', 'BOTTOM'],
  ]);
  assert.deepEqual(elements(xml, 'LayerRef').map((l) => l.name), ['F_Cu', 'Prepreg_1', 'In1_Cu', 'Core', 'In2_Cu', 'Prepreg_2', 'B_Cu', 'F_Mask', 'B_Mask', 'F_Silkscreen', 'Drill']);
  const stack = elements(xml, 'StackupLayer');
  assert.deepEqual(stack.map((s) => [s.layerOrGroupRef, s.thickness, s.sequence]), [
    ['F_Cu', '0.035', '1'], ['Prepreg_1', '0.2104', '2'], ['In1_Cu', '0.0152', '3'], ['Core', '1.0788', '4'], ['In2_Cu', '0.0152', '5'], ['Prepreg_2', '0.2104', '6'], ['B_Cu', '0.035', '7'],
  ]);
  near(stack.reduce((n, s) => n + Number(s.thickness), 0), 1.6);
  assert.equal(elements(xml, 'Stackup')[0].overallThickness, '1.6');
  assert.deepEqual(elements(xml, 'Span').map((s) => [s.fromLayer, s.toLayer]), [['F_Cu', 'B_Cu']]);

  // Padstacks: a hole's land on all four copper layers, a surface-mount pad's on one.
  const stacks = [...xml.matchAll(/<PadStackDef name="([^"]*)">([\s\S]*?)<\/PadStackDef>/g)].map((m) => ({ name: m[1], lands: elements(m[2], 'PadstackPadDef').map((l) => l.layerRef) }));
  for (const s of stacks) {
    if (/^(THT|VIA)_/.test(s.name)) assert.deepEqual(s.lands.filter((l) => /_Cu$/.test(l)), ['F_Cu', 'In1_Cu', 'In2_Cu', 'B_Cu'], s.name);
    else assert.deepEqual(s.lands.filter((l) => /_Cu$/.test(l)), ['F_Cu'], s.name);
  }
  assert.ok(stacks.some((s) => /^VIA_/.test(s.name)) && stacks.some((s) => /^THT_/.test(s.name)) && stacks.some((s) => /^SMD_/.test(s.name)));

  // Layer features: every copper layer has its pads and vias, each plane its own layer's contours.
  const feature = (ref: string) => (new RegExp(`<LayerFeature layerRef="${ref}">([\\s\\S]*?)</LayerFeature>`).exec(xml) || ['', ''])[1];
  const drilled = f.board.pads.filter((p) => p.drill > 0).length;
  for (const [ref, layer] of [['F_Cu', 0], ['In1_Cu', 2], ['In2_Cu', 3], ['B_Cu', 1]] as Array<[string, number]>) {
    const body = feature(ref);
    assert.equal(count(body, /padUsage="VIA"/g), f.routing.vias.length, ref);
    assert.equal(count(body, /<Pad padstackDefRef="(THT|SMD)/g), f.board.pads.filter((p) => padLayers(p, f.board.layers).includes(layer)).length, ref);
    assert.equal(count(body, /<Polyline>/g), f.routing.tracks.filter((t) => t.layer === layer).length, ref);
    assert.equal(count(body, /<Contour>/g), (f.routing.pours || []).filter((p) => p.layer === layer).reduce((n, p) => n + p.rects.length, 0), ref);
  }
  assert.equal(count(feature('In1_Cu'), /<Pad padstackDefRef="THT/g), drilled);
  assert.match(feature('In1_Cu'), /^\s*<Set net="GND">\s*<Features>\s*<Contour>/);
  assert.match(feature('In2_Cu'), /^\s*<Set net="VCC">\s*<Features>\s*<Contour>/);
  // Parts are on the outer layers, as before.
  assert.ok(elements(xml, 'Component').every((c) => c.layerRef === 'F_Cu'));

  // The inner tracks of the board two layers cannot finish are polylines on their layers.
  const c = fab(P27_FIXTURES.fourCrossed());
  const cx = ipc2581Of(c, { name: 'Crossed', revision: 1, timestamp: STAMP });
  for (const [ref, layer] of [['In1_Cu', 2], ['In2_Cu', 3]] as Array<[string, number]>) {
    const body = (new RegExp(`<LayerFeature layerRef="${ref}">([\\s\\S]*?)</LayerFeature>`).exec(cx) || ['', ''])[1];
    assert.equal(count(body, /<Polyline>/g), c.routing.tracks.filter((t) => t.layer === layer).length, ref);
  }
  // A two-layer file has none of it.
  const two = ipc2581Of(fab(mixed()), { name: 'Two', revision: 1, timestamp: STAMP });
  assert.doesNotMatch(two, /In1_Cu|Prepreg|DIELPREG/);
  assert.equal(elements(two, 'StackupLayer').length, 3);
});

const XSD = process.env.IPC2581_XSD || '/tmp/ipc2581/IPC-2581C.xsd';
const xmllint = ['/usr/bin/xmllint', 'xmllint'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
test('IPC-2581: every four-layer board that exports is valid against the revision C schema', { skip: xmllint && fs.existsSync(XSD) ? false : `needs xmllint and the schema at ${XSD} (scripts/studio-p22-ipc2581-verify.mjs fetches it)` }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-p27-xsd-'));
  try {
    let n = 0;
    for (const [name, make] of Object.entries(P27_FIXTURES)) {
      const f = fab(make());
      if (fabBlocked(fabChecklist(f), 'ipc2581')) continue;
      const file = path.join(dir, `${name}.xml`);
      fs.writeFileSync(file, ipc2581Of(f, { name, revision: 1, timestamp: STAMP }));
      const run = spawnSync(xmllint!, ['--noout', '--schema', XSD, file], { encoding: 'utf8' });
      assert.equal(run.status, 0, `${name}: ${run.stderr.split('\n').slice(0, 3).join(' | ')}`);
      n += 1;
    }
    assert.equal(n, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pick and place, STL and STEP do not depend on the layer count; the checklist and the format notes state it', () => {
  for (const make of [blink, mixed, qfnBelow]) {
    const two = fab(make());
    const f = fab(four(make()));
    assert.equal(pnpCsv(f.board), pnpCsv(two.board));
    assert.deepEqual(boardStl(f.board), boardStl(two.board));
    assert.equal(boardStep(f.board, 'b', STAMP.slice(0, 19)), boardStep(two.board, 'b', STAMP.slice(0, 19)));
  }
  const f = fab(P27_FIXTURES.fourCrossed());
  const rows = fabChecklist(f);
  const row = (key: string) => rows.find((c) => c.key === key);
  assert.deepEqual(row('layers'), {
    key: 'layers', level: 'ok',
    text: "Four copper layers, from the top down: top, inner 1, inner 2, bottom. Vias and through-hole pads go through all four. The files specify 1.6 mm with 1 oz copper outside and 0.5 oz inside, the nominal figures of one fabricator's standard build (JLCPCB JLC04161H-7628): the stack-up is the fabricator's to confirm",
  });
  const inner = f.routing.tracks.filter((t) => t.layer > 1).length;
  assert.equal(row('routing')!.text, `16 of 16 connections routed on 4 layers (${f.routing.tracks.length} tracks, ${inner} of them on the inner layers, ${f.routing.vias.length} vias)`);
  // The same board on two layers is refused, and has no row about layers.
  const two = fab(crossedTight(2)());
  assert.equal(fabChecklist(two).find((c) => c.key === 'layers'), undefined);
  assert.match(fabBlocked(fabChecklist(two), 'gerber')!, /^14 of 16 connections routed; 2 are not: /);
  assert.equal(fabBlocked(rows, 'gerber'), null);
  const planes = fabChecklist(fab(P27_FIXTURES.fourPlanes()));
  assert.match(planes.find((c) => c.key === 'routing')!.text, /^25 of 25 connections routed on 4 layers \(\d+ tracks, 0 of them on the inner layers, \d+ vias\); 11 of the connections are made by a plane, through a pad's own hole or a via, with no track$/);
  assert.match(planes.find((c) => c.key === 'pour')!.text, /^Ground pour on the inner 1 layer, joined to GND: [\d.]+ mm², 7 through-hole pads on thermal spokes$/);
  assert.match(planes.find((c) => c.key === 'pour-2')!.text, /^VCC plane on the inner 2 layer, joined to VCC: [\d.]+ mm², 6 through-hole pads on thermal spokes$/);
  // A two-layer board's rows are worded as they were.
  assert.match(fabChecklist(fab(poured(mixed)())).find((c) => c.key === 'pour')!.text, /^Ground pour on the bottom layer, joined to GND: /);
  assert.match(fabChecklist(fab(mixed())).find((c) => c.key === 'routing')!.text, /^25 of 25 connections routed on 2 layers \(\d+ tracks, \d+ vias\)$/);
  // A plane asked for on a two-layer board, with no pour: said as what it is.
  const lone = fab(withFab(mixed(), { plane: { net: mixed().nets!.find((n) => n.name === 'VCC')!.id } }));
  assert.deepEqual(fabChecklist(lone).find((c) => c.key === 'pour'), { key: 'pour', level: 'warn', text: 'Supply plane asked for, not made: a supply plane is asked for and the board has two layers: no plane was made' });
  assert.deepEqual(lone.routing.tracks, fab(mixed()).routing.tracks);
  // What was asked for on an inner layer of a two-layer board is said, as a warning.
  const asked = fabChecklist(fab(withFab(mixed(), { pour: { layers: [2, 1] } })));
  assert.deepEqual(asked.find((c) => c.key === 'pour-note'), { key: 'pour-note', level: 'warn', text: 'Asked for and not made: the ground pour is asked for on an inner layer and the board has two layers: that part of it was not made' });

  assert.deepEqual(fabFormats(2), FAB_FORMATS);
  assert.deepEqual(fabFormats(), FAB_FORMATS);
  const notes = Object.fromEntries(fabFormats(4).map((x) => [x.key, x.note]));
  assert.match(notes.gerber, /top and bottom copper and the two inner copper layers between them, .* a README that lists the four layers in order with the stack-up\./);
  assert.match(notes.ipc2581, /It specifies a 1\.6 mm board with four copper layers, 1 oz on the outer two and 0\.5 oz on the inner two, with the prepreg and core between them \(the nominal figures of JLCPCB's JLC04161H-7628 build; a stack-up is the fabricator's to confirm\)\./);
  assert.equal(notes.pnp, FAB_FORMATS[1].note);
  assert.equal(notes.stl, FAB_FORMATS[2].note);
  assert.equal(notes.step, FAB_FORMATS[3].note);
  assert.match(FAB_FORMATS[4].note, /It specifies a 1\.6 mm board with 1 oz copper on both layers\./);
});

// ── nothing changes for a two-layer board ────────────────────────────────────

// SHA-256 (first 20 hex digits) over the Gerber zip, the pick and place file,
// the STL, the STEP file, the IPC-2581 file and the checklist rows: the
// digest of pcbsides.test.mts and faboutline.test.mts. The 36 boards with no
// stored outline are pinned in the two files those tests read; the six with
// a set outline are pinned here from the code as it stood before a board
// could have four layers; the four-layer boards as this step exports them.
const pinned = (file: string): Record<string, string> => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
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

test('every two-layer board, all 42 of them, exports the bytes it exported before a board could have four layers', () => {
  const boards = { ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES, ...P23_FIXTURES, ...P24_FIXTURES, ...P25_FIXTURES, ...P26_FIXTURES };
  const was = { ...pinned('./fab-digests.json'), ...pinned('./fab-digests-two-sided.json'), ...pinned('./fab-digests-outlines.json') };
  assert.deepEqual(Object.keys(boards).sort(), Object.keys(was).sort());
  assert.equal(Object.keys(boards).length, 42);
  assert.deepEqual(Object.keys(pinned('./fab-digests-outlines.json')).sort(), Object.keys(P26_FIXTURES).sort());
  for (const [name, make] of Object.entries(boards)) {
    assert.equal(layerCountOf(make()), 2, name);
    assert.equal(digest(make(), name), was[name], name);
  }
  // Stating two layers outright, or a count that is not 4, is the same board.
  assert.equal(digest(withFab(mixed(), { layers: 2 }), 'mixed'), was.mixed);
  assert.equal(digest(withFab(mixed(), { layers: 3 }), 'mixed'), was.mixed);
  // Four layers do change the files, even where the copper is the same.
  assert.notEqual(digest(four(mixed()), 'mixed'), was.mixed);
});

test('the four-layer boards export what they exported when this was written', () => {
  const was = pinned('./fab-digests-four-layers.json');
  assert.deepEqual(Object.keys(was).sort(), Object.keys(P27_FIXTURES).sort());
  for (const [name, make] of Object.entries(P27_FIXTURES)) assert.equal(digest(make(), name), was[name], name);
  // The same bytes twice.
  const f = fab(P27_FIXTURES.fourPlanes());
  assert.deepEqual(gerberZip(f, 'x'), gerberZip(fab(P27_FIXTURES.fourPlanes()), 'x'));
  assert.ok(routeRulesOf(P27_FIXTURES.fourPlanes(), f.board).nets.length > 0);
});
