// Outlines and mounting holes the user set (P26), in the files. Each exporter
// is read back by a small reader written here and compared with the board's
// shape: the Gerber outline's strokes and arcs, the drill files, the README,
// the IPC-2581 profile, the STL mesh and the STEP shell. And every board that
// stores no outline exports, byte for byte, what it exported before one could
// be stored.
// Run: node --test studio/app/tests/faboutline.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf, exportX, exportY } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { insetAt } from '../src/canvas/outline.ts';
import { drillFile, fabReadme, gerberFiles, holesNote, outlineGerber, shapeNote } from '../src/canvas/gerber.ts';
import { FACETS, holesAdrift, loopArea, loopPolygon, meshOf, meshVolume, solidsOf, volumeOf } from '../src/canvas/solid.ts';
import type { Solid } from '../src/canvas/solid.ts';
import { stepOf } from '../src/canvas/step.ts';
import { boardIpc2581, boardStep, boardStl, exportChecklist, fabBlocked, fabChecklist, gerberZip, pnpCsv } from '../src/panels/exporters.ts';
import {
  FIXTURES, P19_FIXTURES, P20_FIXTURES, P22_FIXTURES, P23_FIXTURES, P24_FIXTURES, P25_FIXTURES, P26_FIXTURES, twoSidedPour,
} from './fab-fixtures.mts';

const STAMP = '2026-11-27T12:00:00Z';
const fab = (d: Design) => fabOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const withFab = (d: Design, more: Record<string, unknown>): Design => ({ ...d, fab: { ...((d as { fab?: object }).fab || {}), ...more } } as Design);
const SHAPED = ['shapedRect', 'shapedRound', 'shapedCircle', 'shapedEll', 'shapedEllRound'];
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

// ── nothing changes for a board that stores no outline ───────────────────────────

// SHA-256 (first 20 hex digits) over the Gerber zip, the pick and place file,
// the STL, the STEP file, the IPC-2581 file and the checklist rows. The
// all-top boards were pinned before parts had sides (fab-digests.json); the
// boards with parts on the bottom are pinned here from the code as it stood
// before an outline could be stored. The three boards with transistors
// (dipTimer, dipTimerPour, thtBelow) are pinned with their transistors
// numbered Q; with the U numbers they give the digests of before.
const ALL_TOP: Record<string, string> = JSON.parse(fs.readFileSync(new URL('./fab-digests.json', import.meta.url), 'utf8'));
const TWO_SIDED: Record<string, string> = JSON.parse(fs.readFileSync(new URL('./fab-digests-two-sided.json', import.meta.url), 'utf8'));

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

test('every board that stores no outline, all 36 of them, exports the bytes it exported before an outline could be stored', () => {
  const boards = { ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES, ...P23_FIXTURES, ...P24_FIXTURES, ...P25_FIXTURES };
  const pinned = { ...ALL_TOP, ...TWO_SIDED };
  assert.deepEqual(Object.keys(boards).sort(), Object.keys(pinned).sort());
  assert.equal(Object.keys(boards).length, 36);
  assert.deepEqual(Object.keys(TWO_SIDED).sort(), Object.keys(P25_FIXTURES).sort());
  for (const [name, make] of Object.entries(boards)) {
    assert.equal((make() as { fab?: { outline?: unknown; holes?: unknown } }).fab?.outline, undefined, name);
    assert.equal((make() as { fab?: { outline?: unknown; holes?: unknown } }).fab?.holes, undefined, name);
    assert.equal(digest(make(), name), pinned[name], name);
  }
  // A stored outline does change them, and so does a list of holes.
  const o = fab(twoSidedPour()).board.outline;
  assert.notEqual(digest(withFab(twoSidedPour(), { outline: { kind: 'rect', x: o.minX, y: o.minY, w: o.maxX - o.minX, h: o.maxY - o.minY, r: 2 } }), 'twoSidedPour'), pinned.twoSidedPour);
  assert.notEqual(digest(withFab(twoSidedPour(), { holes: [] }), 'twoSidedPour'), pinned.twoSidedPour);
});

test('a set rectangle the size of the automatic one gives the same Gerber and drill files; only the README and the checklist say it was set', () => {
  const auto = fab(twoSidedPour());
  const o = auto.board.outline;
  const set = fab(withFab(twoSidedPour(), { outline: { kind: 'rect', x: o.minX, y: o.minY, w: o.maxX - o.minX, h: o.maxY - o.minY } }));
  const a = gerberFiles(auto.board, auto.routing, auto.check, 'b', 'b');
  const s = gerberFiles(set.board, set.routing, set.check, 'b', 'b');
  assert.deepEqual(s.map((f) => f.name), a.map((f) => f.name));
  for (let i = 0; i < a.length - 1; i++) assert.equal(s[i].text, a[i].text, a[i].name);
  const lines = (t: string) => t.split('\n');
  const changed = lines(s[s.length - 1].text).filter((l, i) => l !== lines(a[a.length - 1].text)[i]);
  assert.deepEqual(changed, ['Board: 82.72 x 42.54 mm (a rectangle of a set size), 2 copper layers, 14 parts, 38 pads.']);
  assert.deepEqual(boardStl(set.board), boardStl(auto.board));
  assert.equal(boardStep(set.board, 'b'), boardStep(auto.board, 'b'));
  assert.equal(boardIpc2581(set, 'b', 1, STAMP), boardIpc2581(auto, 'b', 1, STAMP));
  assert.equal(pnpCsv(set.board), pnpCsv(auto.board));
  assert.deepEqual(fabChecklist(set).filter((c) => c.key !== 'outline'), fabChecklist(auto));
});

// ── Gerber ────────────────────────────────────────────────────────────────────

interface Stroke { arc: boolean; cw: boolean; x0: number; y0: number; x1: number; y1: number; cx: number; cy: number }

/** What an outline file draws: its strokes and arcs in order, read the way RS-274X says (G01/G02/G03 are modal, I and J run from the arc's start). */
function readOutline(text: string): { strokes: Stroke[]; g75: boolean; pen: string } {
  const strokes: Stroke[] = [];
  let mode = 'G01';
  let x = 0;
  let y = 0;
  let g75 = false;
  for (const line of text.split('\n')) {
    if (/^G0[123]\*$/.test(line)) { mode = line.slice(0, 3); continue; }
    if (line === 'G75*') { g75 = true; continue; }
    const m = /^X(-?\d+)Y(-?\d+)(?:I(-?\d+)J(-?\d+))?D0([12])\*$/.exec(line);
    if (!m) continue;
    const nx = Number(m[1]) / 1e6;
    const ny = Number(m[2]) / 1e6;
    if (m[5] === '1') {
      assert.equal(mode !== 'G01', m[3] !== undefined, 'an arc has a centre, a straight stroke has none');
      strokes.push({ arc: mode !== 'G01', cw: mode === 'G02', x0: x, y0: y, x1: nx, y1: ny, cx: x + Number(m[3] || 0) / 1e6, cy: y + Number(m[4] || 0) / 1e6 });
    }
    x = nx;
    y = ny;
  }
  return { strokes, g75, pen: (/%ADD10(C,[\d.]+)\*%/.exec(text) || [])[1] };
}

/** Area inside a closed run of strokes and arcs in a frame whose y runs up: positive when it runs counter-clockwise. */
function areaOf(strokes: Stroke[]): number {
  let twice = 0;
  for (const s of strokes) {
    twice += s.x0 * s.y1 - s.x1 * s.y0;
    if (!s.arc) continue;
    const r = Math.hypot(s.x0 - s.cx, s.y0 - s.cy);
    const a = Math.atan2(s.y1 - s.cy, s.x1 - s.cx) - Math.atan2(s.y0 - s.cy, s.x0 - s.cx);
    const turn = ((((s.cw ? -a : a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) || 2 * Math.PI;
    twice += (s.cw ? -1 : 1) * r * r * (turn - Math.sin(turn));
  }
  return twice / 2;
}

test('Edge_Cuts: the outline is one closed run of strokes and true arcs, clockwise, each arc with its centre and direction; its area is the shape\'s', () => {
  const kinds: Record<string, string> = { shapedRect: 'LLLL', shapedRound: 'ALALALAL', shapedCircle: 'AA', shapedEll: 'LLLLLL', shapedEllRound: 'ALALALALALAL' };
  for (const name of SHAPED) {
    const b = boardOf(P26_FIXTURES[name](), refdesMap(listComps(P26_FIXTURES[name]())));
    const text = outlineGerber(b);
    assert.match(text, /%TF\.FileFunction,Profile,NP\*%/);
    const { strokes, g75, pen } = readOutline(text);
    assert.equal(pen, 'C,0.1');
    assert.equal(strokes.map((s) => (s.arc ? 'A' : 'L')).join(''), kinds[name], name);
    assert.equal(g75, strokes.some((s) => s.arc), `${name}: G75 is there exactly when an arc is`);
    strokes.forEach((s, i) => {
      const next = strokes[(i + 1) % strokes.length];
      assert.deepEqual([s.x1, s.y1], [next.x0, next.y0], `${name}: stroke ${i} ends where the next begins`);
      if (s.arc) near(Math.hypot(s.x0 - s.cx, s.y0 - s.cy), Math.hypot(s.x1 - s.cx, s.y1 - s.cy), 2e-6);
    });
    // Clockwise in the file's frame, as on the PCB tab: the area comes out negative.
    near(-areaOf(strokes), b.shape.area, 1e-4);
    // Every stroke of the file is an edge of the model, in the export frame.
    b.shape.edges.forEach((e, i) => {
      const s = strokes[i];
      near(s.x0, exportX(b, e.x0), 1e-6);
      near(s.y0, exportY(b, e.y0), 1e-6);
      if (e.t === 'arc') {
        near(s.cx, exportX(b, e.cx), 1e-6);
        near(s.cy, exportY(b, e.cy), 1e-6);
        assert.equal(s.cw, e.cw, `${name}: edge ${i}`);
      }
    });
    const xs = strokes.flatMap((s) => (s.arc ? [s.x0, s.cx - Math.hypot(s.x0 - s.cx, s.y0 - s.cy), s.cx + Math.hypot(s.x0 - s.cx, s.y0 - s.cy)] : [s.x0]));
    assert.ok(Math.min(...xs) > -1e-6, `${name}: nothing left of the origin`);
    assert.ok(text.endsWith('M02*\n'));
  }
  // The inside corner of the rounded L is the one arc that turns the other way.
  const ell = readOutline(outlineGerber(boardOf(P26_FIXTURES.shapedEllRound(), refdesMap(listComps(P26_FIXTURES.shapedEllRound())))));
  assert.deepEqual(ell.strokes.filter((s) => s.arc).map((s) => s.cw), [true, true, false, true, true, true]);
  // A set rectangle with square corners is drawn exactly as the automatic one is: five points, no G75.
  const rect = outlineGerber(boardOf(P26_FIXTURES.shapedRect(), refdesMap(listComps(P26_FIXTURES.shapedRect()))));
  assert.ok(rect.includes('D10*\nX0Y38000000D02*\nX76500000Y38000000D01*\nX76500000Y0D01*\nX0Y0D01*\nX0Y38000000D01*\nM02*\n'));
  assert.doesNotMatch(rect, /G75|G02|G03/);
  // No copper layer of any shaped board holds an arc.
  for (const name of SHAPED) {
    const f = fab(P26_FIXTURES[name]());
    for (const file of gerberFiles(f.board, f.routing, f.check, name, name).slice(0, 7)) {
      if (!/Edge_Cuts/.test(file.name)) assert.doesNotMatch(file.text, /G0[23]\*|G75/, `${name} ${file.name}`);
    }
  }
});

test('the drill files and the README: the holes the user listed, by size; none is an empty file and the word none; the size line names the shape', () => {
  const of = (name: string) => fab(P26_FIXTURES[name]());
  const hits = (text: string) => text.split('\n').filter((l) => /^X/.test(l));
  const rect = of('shapedRect');
  const npth = drillFile(rect.board, rect.routing, false);
  assert.deepEqual(npth.split('\n').filter((l) => /^T\d+C/.test(l)), ['T1C2.200', 'T2C3.200', 'T3C4.300']);
  assert.deepEqual(hits(npth), ['X65.0000Y14.0000', 'X12.0000Y14.5000', 'X46.0000Y3.0000']);
  assert.match(npth, /;TYPE=NON_PLATED/);
  const ell = of('shapedEll');
  const none = drillFile(ell.board, ell.routing, false);
  assert.deepEqual(hits(none), []);
  assert.equal(count(none, /^T\d/gm), 0);
  assert.ok(none.endsWith('G05\nM30\n'));
  assert.equal(gerberFiles(ell.board, ell.routing, ell.check, 'e', 'e').length, 10, 'the non-plated drill file is in the package even when it is empty');

  const readme = (name: string) => { const f = of(name); return fabReadme(f.board, f.routing, f.check, name); };
  const line = (text: string, re: RegExp) => text.split('\n').find((l) => re.test(l));
  assert.equal(line(readme('shapedRect'), /^Board:/), 'Board: 76.5 x 38 mm (a rectangle of a set size), 2 copper layers, 14 parts, 38 pads.');
  assert.equal(line(readme('shapedRound'), /^Board:/), 'Board: 50 x 26 mm (a rectangle with 5 mm corners), 2 copper layers, 8 parts, 22 pads.');
  assert.equal(line(readme('shapedCircle'), /^Board:/), 'Board: 48 x 48 mm (the box round a circle 48 mm across), 2 copper layers, 8 parts, 22 pads.');
  assert.equal(line(readme('shapedEll'), /^Board:/), 'Board: 77 x 38 mm (the box round a polygon of 6 corners), 2 copper layers, 14 parts, 38 pads.');
  assert.equal(line(readme('shapedEllRound'), /^Board:/), 'Board: 77 x 38 mm (the box round a polygon of 6 corners with 3 mm corners), 2 copper layers, 14 parts, 38 pads.');
  assert.equal(line(readme('shapedRect'), /NPTH/), '  NPTH.drl         non-plated holes (Excellon): 3 mounting holes of 2.2, 3.2 and 4.3 mm');
  assert.equal(line(readme('shapedRound'), /NPTH/), '  NPTH.drl         non-plated holes (Excellon): 4 mounting holes of 3.2 mm');
  assert.equal(line(readme('shapedEll'), /NPTH/), '  NPTH.drl         non-plated holes (Excellon): none: the board has no mounting hole');
  assert.equal(line(readme('shapedRect'), /Edge_Cuts/), '  Edge_Cuts.gm1    board outline, a 0.1 mm line centred on the edge');
  assert.equal(line(readme('shapedCircle'), /Edge_Cuts/), '  Edge_Cuts.gm1    board outline, a 0.1 mm line centred on the edge; its curves are true arcs (G02/G03)');
  assert.match(readme('shapedCircle'), /Origin: the lower-left corner of the outline seen from the top/);
  assert.equal(shapeNote(fab(twoSidedPour()).board), '');
  assert.equal(holesNote({ ...rect.board, holes: [{ x: 0, y: 0, d: 3 }] }), '1 mounting hole of 3 mm');
});

test('pick and place: the origin is the lower-left corner of the box round the outline', () => {
  const f = fab(P26_FIXTURES.shapedCircle());
  const rows = pnpCsv(f.board).trim().split('\n').slice(1).map((r) => r.split(','));
  for (const p of f.board.parts) {
    const row = rows.find((r) => r[0] === p.ref)!;
    // The circle is 48 mm across about (21, 7.7): its box starts at x = -3 and ends at y = 31.7.
    near(Number(row[3]), p.x + 3, 1e-9);
    near(Number(row[4]), 31.7 - p.y, 1e-9);
  }
});

// ── IPC-2581 ──────────────────────────────────────────────────────────────────

const XSD = process.env.IPC2581_XSD || '/tmp/ipc2581/IPC-2581C.xsd';
const XMLLINT = ['/usr/bin/xmllint', 'xmllint'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
const schemaSkip = !XMLLINT ? 'xmllint is not installed' : !fs.existsSync(XSD) ? `the IPC-2581 revision C schema is not at ${XSD}` : false;

/** The profile of an IPC-2581 file as strokes and arcs, in the file's frame. */
function readProfile(xml: string): Stroke[] {
  const body = /<Profile>([\s\S]*?)<\/Profile>/.exec(xml)![1];
  assert.equal(count(body, /<Polygon>/g), 1);
  const attr = (tag: string, k: string) => { const m = new RegExp(` ${k}="([^"]*)"`).exec(tag); return m ? m[1] : undefined; };
  const strokes: Stroke[] = [];
  let x = 0;
  let y = 0;
  for (const tag of body.match(/<Poly(Begin|StepSegment|StepCurve) [^>]*\/>/g) || []) {
    const nx = Number(attr(tag, 'x'));
    const ny = Number(attr(tag, 'y'));
    if (tag.startsWith('<PolyStepSegment')) strokes.push({ arc: false, cw: false, x0: x, y0: y, x1: nx, y1: ny, cx: 0, cy: 0 });
    if (tag.startsWith('<PolyStepCurve')) strokes.push({ arc: true, cw: attr(tag, 'clockwise') === 'true', x0: x, y0: y, x1: nx, y1: ny, cx: Number(attr(tag, 'centerX')), cy: Number(attr(tag, 'centerY')) });
    x = nx;
    y = ny;
  }
  return strokes;
}

test('IPC-2581: the profile is the true edge, counter-clockwise, an arc as the standard\'s curve step with its centre; the holes are the listed ones', () => {
  for (const name of SHAPED) {
    const f = fab(P26_FIXTURES[name]());
    const xml = boardIpc2581(f, name, 1, STAMP);
    const strokes = readProfile(xml);
    const arcs = f.board.shape.edges.filter((e) => e.t === 'arc').length;
    assert.equal(strokes.length, f.board.shape.edges.length, name);
    assert.equal(strokes.filter((s) => s.arc).length, arcs, name);
    strokes.forEach((s, i) => {
      const next = strokes[(i + 1) % strokes.length];
      near(s.x1, next.x0, 1e-9);
      near(s.y1, next.y0, 1e-9);
      if (s.arc) near(Math.hypot(s.x0 - s.cx, s.y0 - s.cy), Math.hypot(s.x1 - s.cx, s.y1 - s.cy), 2e-6);
    });
    near(areaOf(strokes), f.board.shape.area, 1e-4);
    // The same edge as the Gerber's, run the other way.
    const gerber = readOutline(outlineGerber(f.board)).strokes;
    const key = (s: Stroke) => [s.arc ? 'A' : 'L', ...[Math.min(s.x0, s.x1), Math.max(s.x0, s.x1), Math.min(s.y0, s.y1), Math.max(s.y0, s.y1)].map((v) => v.toFixed(5)), s.arc ? `${s.cx.toFixed(5)},${s.cy.toFixed(5)}` : ''].join(' ');
    assert.deepEqual(strokes.map(key).sort(), gerber.map(key).sort(), name);
    strokes.forEach((s) => { if (s.arc) assert.equal(s.cw, !gerber.find((g) => key(g) === key(s))!.cw); });
    const holes = [...xml.matchAll(/<Hole [^>]*platingStatus="NONPLATED"[^>]*\/>/g)].map((m) => m[0]);
    assert.equal(holes.length, f.board.holes.length, name);
    for (const h of f.board.holes) {
      assert.ok(holes.some((t) => new RegExp(` diameter="${h.d}"`).test(t) && new RegExp(` x="${Math.round(exportX(f.board, h.x) * 1e6) / 1e6}" y="${Math.round(exportY(f.board, h.y) * 1e6) / 1e6}"`).test(t)), `${name}: hole at ${h.x}, ${h.y}`);
    }
    assert.equal(xml, boardIpc2581(fab(P26_FIXTURES[name]()), name, 1, STAMP), 'the same bytes twice');
  }
  // Convex corners are counter-clockwise in a counter-clockwise loop; the inside corner of the L is the one clockwise curve.
  assert.deepEqual(readProfile(boardIpc2581(fab(P26_FIXTURES.shapedEllRound()), 'e', 1, STAMP)).filter((s) => s.arc).map((s) => s.cw).sort(), [false, false, false, false, false, true]);
  // A set rectangle with square corners: the four segments from the origin the automatic one has.
  assert.match(boardIpc2581(fab(P26_FIXTURES.shapedRect()), 'r', 1, STAMP),
    /<Profile>\s*<Polygon>\s*<PolyBegin x="0" y="0"\/>\s*<PolyStepSegment x="76.5" y="0"\/>\s*<PolyStepSegment x="76.5" y="38"\/>\s*<PolyStepSegment x="0" y="38"\/>\s*<PolyStepSegment x="0" y="0"\/>\s*<\/Polygon>\s*<\/Profile>/);
});

test('IPC-2581: every shaped board is valid against the revision C schema', { skip: schemaSkip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-outline-'));
  try {
    for (const name of SHAPED) {
      const file = path.join(dir, `${name}.xml`);
      fs.writeFileSync(file, boardIpc2581(fab(P26_FIXTURES[name]()), name, 1, STAMP));
      const run = spawnSync(XMLLINT!, ['--noout', '--schema', XSD, file], { encoding: 'utf8' });
      assert.equal(run.status, 0, `${name}: ${run.stderr.split('\n').slice(0, 3).join(' ')}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── STL and STEP ──────────────────────────────────────────────────────────────

/** Every edge of a closed mesh is used once each way. Returns how many are not. */
function openEdges(tris: ReturnType<typeof meshOf>): number {
  const edges = new Map<string, number>();
  const k = (a: number[], b: number[]) => `${a.map((v) => Math.fround(v)).join(',')}|${b.map((v) => Math.fround(v)).join(',')}`;
  for (const t of tris) {
    const p = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
    for (let i = 0; i < 3; i++) edges.set(k(p[i], p[(i + 1) % 3]), (edges.get(k(p[i], p[(i + 1) % 3])) || 0) + 1);
  }
  let bad = 0;
  for (const [key, n] of edges) { const [a, b] = key.split('|'); if (n !== 1 || edges.get(`${b}|${a}`) !== 1) bad += 1; }
  return bad;
}

test('the board solid: a slab with the true edge, whose exact volume is the area less the holes times the thickness, and whose mesh is closed, faces outward and stays within 0.01 mm of the arcs', () => {
  const kinds: Record<string, string> = { shapedRect: 'plate', shapedRound: 'slab', shapedCircle: 'slab', shapedEll: 'slab', shapedEllRound: 'slab' };
  for (const name of SHAPED) {
    const b = boardOf(P26_FIXTURES[name](), refdesMap(listComps(P26_FIXTURES[name]())));
    const s = solidsOf(b)[0];
    assert.equal(s.name, 'board');
    assert.equal(s.kind, kinds[name], name);
    const holes = b.holes.reduce((sum, h) => sum + Math.PI * (h.d / 2) ** 2, 0);
    near(volumeOf(s), (b.shape.area - holes) * 1.6, 1e-6);
    if (s.kind === 'slab') {
      near(loopArea(s.loop), b.shape.area, 1e-9);
      // Counter-clockwise in the export frame, where y runs up.
      const poly = loopPolygon(s.loop);
      const twice = poly.reduce((sum, p, i) => sum + p[0] * poly[(i + 1) % poly.length][1] - poly[(i + 1) % poly.length][0] * p[1], 0);
      assert.ok(twice > 0, name);
      for (const p of poly) assert.ok(Math.abs(insetAt(b.shape, p[0] + b.outline.minX, b.outline.maxY - p[1])) < 1e-5, `${name}: a corner of the mesh is on the edge`);
      poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length];
        const d = insetAt(b.shape, (p[0] + q[0]) / 2 + b.outline.minX, b.outline.maxY - (p[1] + q[1]) / 2);
        assert.ok(Math.abs(d) < 0.01 + 1e-5, `${name}: a flat side lies ${d} mm from the arc`);
      });
    }
    const tris = meshOf(s);
    assert.equal(openEdges(tris), 0, `${name}: every edge is shared by two triangles, once each way`);
    const volume = meshVolume(tris);
    assert.ok(Math.abs(volume - volumeOf(s, FACETS)) < 1e-6 * volume, `${name}: mesh ${volume}, faceted ${volumeOf(s, FACETS)}`);
    assert.ok(Math.abs(volume - volumeOf(s)) < 2e-3 * volume, `${name}: mesh ${volume}, exact ${volumeOf(s)}`);
    const xs = tris.flatMap((t) => [t[0], t[3], t[6]]);
    const ys = tris.flatMap((t) => [t[1], t[4], t[7]]);
    const zs = tris.flatMap((t) => [t[2], t[5], t[8]]);
    near(Math.min(...xs), 0, 1e-5);
    near(Math.max(...xs), b.outline.maxX - b.outline.minX, 1e-5);
    near(Math.min(...ys), 0, 1e-5);
    near(Math.max(...ys), b.outline.maxY - b.outline.minY, 1e-5);
    assert.deepEqual([Math.min(...zs), Math.max(...zs)], [0, 1.6]);
    // The whole file: the board and a body for each part that has one.
    const stl = boardStl(b);
    assert.equal(new DataView(stl.buffer).getUint32(80, true), solidsOf(b).reduce((n, q) => n + meshOf(q).length, 0));
  }
});

test('a hand-made slab: a quarter disc with a hole is meshed closed at its exact faceted volume, and a hole against the edge of a set rectangle makes the board a slab', () => {
  const slab: Solid = {
    kind: 'slab', name: 'q', z0: 0, z1: 2, holes: [{ x: 3, y: 3, r: 1 }],
    loop: [{ t: 'line', x0: 0, y0: 0, x1: 10, y1: 0 }, { t: 'arc', x0: 10, y0: 0, x1: 0, y1: 10, cx: 0, cy: 0, r: 10, ccw: true }, { t: 'line', x0: 0, y0: 10, x1: 0, y1: 0 }],
  };
  near(volumeOf(slab), (Math.PI * 25 - Math.PI) * 2, 1e-9);
  const tris = meshOf(slab);
  assert.equal(openEdges(tris), 0);
  assert.ok(Math.abs(meshVolume(tris) - volumeOf(slab, FACETS)) < 1e-5);
  // A concave arc: a square with a bite of radius 3 out of one side.
  const bitten: Solid = {
    kind: 'slab', name: 'b', z0: 0, z1: 1, holes: [],
    loop: [{ t: 'line', x0: 0, y0: 0, x1: 10, y1: 0 }, { t: 'line', x0: 10, y0: 0, x1: 10, y1: 10 }, { t: 'line', x0: 10, y0: 10, x1: 8, y1: 10 },
      { t: 'arc', x0: 8, y0: 10, x1: 2, y1: 10, cx: 5, cy: 10, r: 3, ccw: false }, { t: 'line', x0: 2, y0: 10, x1: 0, y1: 10 }, { t: 'line', x0: 0, y0: 10, x1: 0, y1: 0 }],
  };
  near(volumeOf(bitten), 100 - Math.PI * 4.5, 1e-9);
  assert.equal(openEdges(meshOf(bitten)), 0);
  assert.ok(Math.abs(meshVolume(meshOf(bitten)) - volumeOf(bitten, FACETS)) < 1e-5);
  assert.ok(volumeOf(bitten, FACETS) > volumeOf(bitten), 'flat sides inside a bite leave a little more board');

  // On a set rectangle a hole 0.3 mm from the edge has no room for the square the plate stitches it into: the board is a slab, still closed.
  const base = P26_FIXTURES.shapedRect();
  const near03 = boardOf(withFab(base, { holes: [{ x: -3 + 0.3 + 1.6, y: 10, d: 3.2 }, { x: 20, y: 30, d: 3.2 }, { x: 23.5, y: 30, d: 3.2 }] }), refdesMap(listComps(base)));
  assert.deepEqual(holesAdrift(near03), []);
  const s = solidsOf(near03)[0];
  assert.equal(s.kind, 'slab');
  assert.equal(openEdges(meshOf(s)), 0);
  near(volumeOf(s), (76.5 * 38 - 3 * Math.PI * 1.6 * 1.6) * 1.6, 1e-6);
  assert.ok(Math.abs(meshVolume(meshOf(s)) - volumeOf(s, FACETS)) < 1e-4);
  // Nearer than 0.25 mm, across the edge, or into another hole: no solid is built, and the checklist says so.
  for (const holes of [[{ x: -3 + 0.2 + 1.6, y: 10, d: 3.2 }], [{ x: -3, y: 10, d: 3.2 }], [{ x: 20, y: 30, d: 3.2 }, { x: 23.4, y: 30, d: 3.2 }]]) {
    const d = withFab(base, { holes });
    const b = boardOf(d, refdesMap(listComps(d)));
    assert.ok(holesAdrift(b).length > 0);
    assert.throws(() => solidsOf(b), /too close to its edge or to another hole/);
    const rows = exportChecklist(d, refdesMap(listComps(d)), fab(d));
    assert.match(fabBlocked(rows, 'stl') || '', /too near the board edge or another hole to be drilled as drawn/);
    assert.equal(fabBlocked(rows, 'step'), fabBlocked(rows, 'stl'));
    assert.equal(fabBlocked(rows, 'pnp'), null);
  }
});

test('STEP: the slab is one closed shell; every edge is used once each way; each arc of the outline is a cylindrical face between two arcs of circle', () => {
  for (const name of SHAPED) {
    const b = boardOf(P26_FIXTURES[name](), refdesMap(listComps(P26_FIXTURES[name]())));
    const board = solidsOf(b)[0];
    const text = stepOf([board], name);
    assert.equal(count(text, /MANIFOLD_SOLID_BREP\('board'/g), 1);
    const arcs = b.shape.edges.filter((e) => e.t === 'arc').length;
    const lines = b.shape.edges.length - arcs;
    assert.equal(count(text, /=CYLINDRICAL_SURFACE\(/g), arcs + b.holes.length, name);
    assert.equal(count(text, /=CIRCLE\(/g), 2 * arcs + 2 * b.holes.length, name);
    assert.equal(count(text, /=PLANE\(/g), 2 + lines, name);
    assert.equal(count(text, /=ADVANCED_FACE\(/g), 2 + lines + arcs + b.holes.length, name);
    // Each EDGE_CURVE appears in exactly two ORIENTED_EDGEs, once forward and once reversed.
    const curves = [...text.matchAll(/^#(\d+)=EDGE_CURVE\(/gm)].map((m) => m[1]);
    const uses = new Map<string, string[]>(curves.map((id) => [id, []]));
    for (const m of text.matchAll(/=ORIENTED_EDGE\('',\*,\*,#(\d+),\.([TF])\.\)/g)) uses.get(m[1])!.push(m[2]);
    for (const [id, dirs] of uses) assert.deepEqual([...dirs].sort(), ['F', 'T'], `${name}: edge #${id}`);
    // Vertices, edges and faces of a solid with one hole through it per mounting hole: V - E + F = 2 - 2 x holes.
    const v = count(text, /=VERTEX_POINT\(/g);
    const f = count(text, /=ADVANCED_FACE\(/g);
    const loops = count(text, /=FACE_BOUND\(/g);
    assert.equal(v - curves.length + f - loops, 2 - 2 * b.holes.length, `${name}: Euler`);
    // Every arc's circle has the arc's radius, and its two ends lie on it.
    for (const e of b.shape.edges) if (e.t === 'arc') assert.ok(text.includes(`,${e.r}.);`) || text.includes(`,${e.r});`), `${name}: a circle of ${e.r} mm`);
    assert.equal(boardStep(b, name), boardStep(boardOf(P26_FIXTURES[name](), refdesMap(listComps(P26_FIXTURES[name]()))), name));
  }
});

// ── the checklist ──────────────────────────────────────────────────────────────

test('the checklist says a set outline, names a part over its edge and refuses every file for an outline that cannot be used', () => {
  const row = (d: Design, key: string) => exportChecklist(d, refdesMap(listComps(d)), fab(d)).find((c) => c.key === key);
  assert.equal(row(twoSidedPour(), 'outline'), undefined);
  assert.deepEqual(row(P26_FIXTURES.shapedRound(), 'outline'), { key: 'outline', level: 'ok', text: 'The outline is set by hand: a rectangle 50 x 26 mm with 5 mm corners, 1278.54 mm². Mounting holes: 4 mounting holes of 3.2 mm. It does not grow with the parts' });
  assert.equal(row(P26_FIXTURES.shapedEll(), 'outline')!.text, 'The outline is set by hand: a polygon of 6 corners, 2719 mm². Mounting holes: none: the board has no mounting hole. It does not grow with the parts');
  for (const name of SHAPED) {
    const d = P26_FIXTURES[name]();
    const rows = exportChecklist(d, refdesMap(listComps(d)), fab(d));
    for (const k of ['gerber', 'pnp', 'stl', 'step', 'ipc2581'] as const) assert.equal(fabBlocked(rows, k), null, `${name} ${k}`);
    assert.equal(rows.find((c) => c.key === 'overedge'), undefined);
  }
  // A part across the edge: named, and the copper files refused by the rows that fail.
  const over = P26_FIXTURES.overEdge();
  assert.deepEqual(row(over, 'overedge'), { key: 'overedge', level: 'warn', text: 'D2 lies across the board edge: move it onto the board on the PCB tab, or make the outline larger. Copper outside the edge fails the clearance check' });
  const rows = exportChecklist(over, refdesMap(listComps(over)), fab(over));
  assert.match(fabBlocked(rows, 'gerber') || '', /24 of 25 connections routed; 1 is not: U2 pad 1 to D2 pad 2 \(VCC\)/);
  assert.equal(fabBlocked(rows, 'ipc2581'), fabBlocked(rows, 'gerber'));
  assert.match(rows.find((c) => c.key === 'clearance')!.text, /Clearance check failed \(1 problem\): D2 pad 2 lies outside the board edge; copper must stay 0\.5 mm inside/);
  // Parts with no place and no room: put beside the board and named as such.
  const crowded = withFab({ ...twoSidedPour(), pcb: {} } as Design, { outline: { kind: 'rect', x: 0, y: 0, w: 30, h: 20 }, holes: [] });
  const said = row(crowded, 'overedge')!.text;
  assert.match(said, /found no room on the board and were put beside it: make room, or make the outline larger\. Copper outside the edge fails the clearance check$/);
  assert.doesNotMatch(said, /lies across|is outside/);
  // An outline that cannot be a board: every fabrication file is refused, with the reason.
  const bad = withFab(twoSidedPour(), { outline: { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 30 }, { x: 40, y: 30 }] } });
  const refused = exportChecklist(bad, refdesMap(listComps(bad)), fab(bad));
  for (const k of ['gerber', 'pnp', 'stl', 'step', 'ipc2581'] as const) {
    assert.match(fabBlocked(refused, k) || '', /^The outline stored for this board cannot be used: the outline crosses itself: the side from corner 2 to corner 3 meets the side from corner 4 to corner 1\. The board is shown and would be made as the automatic rectangle instead/, k);
  }
});
