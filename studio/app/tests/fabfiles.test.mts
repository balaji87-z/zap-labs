// P18 fabrication file builders: Gerber and Excellon text, the silkscreen
// strokes, the store-only zip and the solids behind the STL. Each test reads
// the bytes back with a small reader written here; tools that are not this
// code read the same files in scripts/studio-p18-fab-verify.mjs.
// Run: node --test studio/app/tests/fabfiles.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { boardSize, exportX, exportY } from '../src/canvas/pcb.ts';
import { copperGerber, drillFile, fabReadme, gerberFiles, holesOf, maskGerber, outlineGerber, silkGerber } from '../src/canvas/gerber.ts';
import { silkOf, textStrokes, undrawable } from '../src/canvas/silk.ts';
import { crc32, zipStore, zipText } from '../src/canvas/zip.ts';
import { FACETS, meshOf, meshVolume, solidsOf, stlOf, volumeOf } from '../src/canvas/solid.ts';
import type { Solid, Tri } from '../src/canvas/solid.ts';
import { stepOf } from '../src/canvas/step.ts';
import { blink, byHand, mixed, poured } from './fab-fixtures.mts';

const fab = (d: Design) => fabOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

// ── Gerber ─────────────────────────────────────────────────────────────────────

test('copper Gerber: header, apertures before use, one flash per pad and via, one stroke per segment', () => {
  const f = fab(mixed());
  const top = copperGerber(f.board, f.routing, 0);
  const lines = top.split('\n');
  assert.deepEqual(lines.slice(0, 9), [
    'G04 Top copper*',
    '%TF.GenerationSoftware,ZapLabs,Studio,P18*%',
    '%TF.SameCoordinates,Original*%',
    '%TF.FileFunction,Copper,L1,Top*%',
    '%TF.FilePolarity,Positive*%',
    '%FSLAX46Y46*%',
    '%MOMM*%',
    '%LPD*%',
    'G01*',
  ]);
  assert.equal(lines[lines.length - 2], 'M02*');
  assert.ok(top.includes('%ADD10C,0.25*%'));                // the track pen comes first
  assert.ok(/%ADD\d+R,0\.54X0\.64\*%/.test(top));          // the 0402 pad
  // Every aperture is defined before the first D-code selects it.
  const firstUse = lines.findIndex((l) => /^D\d+\*$/.test(l));
  assert.ok(lines.every((l, i) => !l.startsWith('%ADD') || i < firstUse));
  const defined = new Set(lines.filter((l) => l.startsWith('%ADD')).map((l) => /%ADD(\d+)/.exec(l)![1]));
  for (const l of lines) { const m = /^D(\d+)\*$/.exec(l); if (m) assert.ok(defined.has(m[1]), `D${m[1]} is defined`); }

  const segments = (layer: number) => f.routing.tracks.filter((t) => t.layer === layer).reduce((n, t) => n + t.pts.length - 1, 0);
  assert.equal(count(top, /D03\*/g), f.board.pads.length + f.routing.vias.length);
  assert.equal(count(top, /D01\*/g), segments(0));
  const bottom = copperGerber(f.board, f.routing, 1);
  assert.ok(bottom.includes('%TF.FileFunction,Copper,L2,Bot*%'));
  assert.equal(count(bottom, /D03\*/g), f.board.pads.filter((p) => p.drill > 0).length + f.routing.vias.length);
  assert.equal(count(bottom, /D01\*/g), segments(1));
  assert.ok(!/R,0\.54X0\.64/.test(bottom));                // no surface-mount pad on the bottom
});

test('copper Gerber: a ground pour is regions with their X2 attributes, drawn before the tracks', () => {
  const f = fab(poured(blink)());
  const pour = f.routing.pours![0];
  const bottom = copperGerber(f.board, f.routing, 1);
  const lines = bottom.split('\n');
  const first = lines.indexOf('G36*');
  // What they are and whose, stated once before the first region and withdrawn after the last.
  assert.deepEqual(lines.slice(first - 2, first), ['%TA.AperFunction,Conductor*%', '%TO.N,GND*%']);
  assert.equal(count(bottom, /^G36\*$/gm), pour.rects.length);
  assert.equal(count(bottom, /^G37\*$/gm), pour.rects.length);
  const last = lines.lastIndexOf('G37*');
  assert.equal(lines[last + 1], '%TD*%');
  assert.ok(lines.findIndex((l) => /^D\d+\*$/.test(l)) > last, 'no aperture is selected until the regions are done');
  // One region: a move, four strokes back to the start, in micrometres from the lower-left corner, y up.
  const r = pour.rects[0];
  const at = (x: number, y: number) => `X${Math.round((x - f.board.outline.minX) * 1e6)}Y${Math.round((f.board.outline.maxY - y) * 1e6)}`;
  assert.deepEqual(lines.slice(first, first + 7), [
    'G36*', `${at(r.x0, r.y0)}D02*`, `${at(r.x1, r.y0)}D01*`, `${at(r.x1, r.y1)}D01*`, `${at(r.x0, r.y1)}D01*`, `${at(r.x0, r.y0)}D01*`, 'G37*',
  ]);
  // Strokes outside the regions are still exactly the track segments; flashes the pads and vias.
  const outside = lines.slice(last + 1).join('\n');
  assert.equal(count(outside, /D01\*/g), f.routing.tracks.filter((t) => t.layer === 1).reduce((n, t) => n + t.pts.length - 1, 0));
  assert.equal(count(bottom, /D03\*/g), f.board.pads.filter((p) => p.drill > 0).length + f.routing.vias.length);
  // The pour is on the bottom layer only, and a board without one has no region at all.
  assert.ok(!copperGerber(f.board, f.routing, 0).includes('G36*'));
  const plain = fab(blink());
  assert.ok(!copperGerber(plain.board, plain.routing, 1).includes('G36*'));
  assert.ok(!/%T[AOD]/.test(copperGerber(plain.board, plain.routing, 1)));
});

test('the README says what was poured, or why nothing was', () => {
  const f = fab(poured(mixed)());
  const p = f.routing.pours![0];
  const readme = fabReadme(f.board, f.routing, f.check, 'Mixed board');
  assert.ok(readme.includes(`  Ground pour: bottom layer, joined to GND, ${Math.round(p.area * 1000) / 1000} mm2 in ${p.rects.length} rectangles, no strip under 0.25 mm. `
    + `${p.relieved} through-hole pads on thermal spokes (0.5 mm gap, 0.5 mm spokes); vias and tracks joined solid. ${p.islands} areas that reached no GND copper were left out.`), readme);
  assert.ok(!fabReadme(fab(mixed()).board, fab(mixed()).routing, fab(mixed()).check, 'Mixed board').includes('Ground pour'));
  const none = fab({ ...mixed(), nets: mixed().nets!.filter((n) => n.name !== 'GND'), components: mixed().components!.filter((c) => c.name !== 'GND'), fab: { pour: true } } as Design);
  assert.match(fabReadme(none.board, none.routing, none.check, 'x'), / {2}Ground pour: asked for, not made: the board has no ground net: nothing was poured\./);
  // A part on a generic header: the README gives the reason the board model has for it.
  const uno = f.board.parts.find((x) => x.name === 'Arduino Uno')!;
  assert.ok(uno.reason.length > 10 && readme.includes(`    why: ${uno.reason}`));
});

test('hand-drawn copper is in the Gerbers and the drill file like any other, and the README counts it', () => {
  const f = fab(byHand());
  const segments = (layer: number) => f.routing.tracks.filter((t) => t.layer === layer).reduce((n, t) => n + t.pts.length - 1, 0);
  const top = copperGerber(f.board, f.routing, 0);
  const bottom = copperGerber(f.board, f.routing, 1);
  assert.equal(count(top, /D01\*/g), segments(0));
  assert.equal(count(bottom, /D01\*/g), segments(1));
  assert.equal(segments(1), 2);                                   // the two bottom strokes are the hand-drawn ones
  // The drawn via: a flash on both layers and a plated hole.
  const via = `X${Math.round((16.75 - f.board.outline.minX) * 1e6)}Y${Math.round((f.board.outline.maxY - 4) * 1e6)}D03*`;
  assert.ok(top.includes(via) && bottom.includes(via));
  assert.ok(holesOf(f.board, f.routing, true).some((h) => h.use === 'ViaDrill' && h.x === 16.75 && h.y === 4 && h.d === 0.4));
  const readme = fabReadme(f.board, f.routing, f.check, 'By hand');
  assert.ok(readme.includes('3 of 3 connections routed, 4 tracks (2 drawn by hand or locked), 1 vias.'));
  assert.ok(readme.includes('The copper was placed by an autorouter, apart from the tracks drawn by hand or locked.'));
  assert.ok(fabReadme(fab(blink()).board, fab(blink()).routing, fab(blink()).check, 'x').includes('The copper was placed by an autorouter. Look'));
});

test('Gerber coordinates: micrometre integers from the lower-left corner, y up', () => {
  const f = fab(blink());
  const pad = f.board.pads[0];
  const x = Math.round(exportX(f.board, pad.x) * 1e6);
  const y = Math.round(exportY(f.board, pad.y) * 1e6);
  assert.ok(copperGerber(f.board, f.routing, 0).includes(`X${x}Y${y}D03*`));
  // A pad nearer the top of the screen has the larger y.
  const size = boardSize(f.board);
  near(exportY(f.board, f.board.outline.minY), size.h);
  const outline = outlineGerber(f.board);
  assert.ok(outline.includes('%TF.FileFunction,Profile,NP*%'));
  assert.ok(outline.includes('%ADD10C,0.1*%'));
  const w = Math.round(size.w * 1e6);
  const h = Math.round(size.h * 1e6);
  assert.deepEqual(outline.split('\n').filter((l) => /^X/.test(l)), [
    `X0Y${h}D02*`, `X${w}Y${h}D01*`, `X${w}Y0D01*`, 'X0Y0D01*', `X0Y${h}D01*`,
  ]);
});

test('soldermask opens every pad by the expansion and leaves vias covered', () => {
  const f = fab(mixed());
  const top = maskGerber(f.board, 0);
  assert.ok(top.includes('%TF.FileFunction,Soldermask,Top*%') && top.includes('%TF.FilePolarity,Negative*%'));
  assert.equal(count(top, /D03\*/g), f.board.pads.length);
  assert.ok(/R,0\.64X0\.74\*%/.test(top));                 // 0.54 × 0.64 grown 0.05 mm a side
  assert.ok(!/C,0\.9\*%/.test(top));                        // a via would be 0.8 + 0.1
  assert.equal(count(maskGerber(f.board, 1), /D03\*/g), f.board.pads.filter((p) => p.drill > 0).length);
});

test('silkscreen: an outline, a pin-1 dot and a designator per part, clear of its own pads', () => {
  const f = fab(mixed());
  const silk = silkOf(f.board);
  assert.equal(silk.dots.length, f.board.parts.length);
  for (const part of f.board.parts) {
    const pad1 = f.board.pads[part.pads[0]];
    const dot = silk.dots[f.board.parts.indexOf(part)];
    near(dot.y, pad1.y);
    assert.ok(dot.x < part.box.minX, 'the dot sits outside the outline, on the pad-1 side');
  }
  // No stroke of the outline or text crosses a pad opening of its own part.
  for (const [x1, y1, x2, y2] of silk.lines) {
    for (const p of f.board.pads) {
      const inside = (x: number, y: number) => Math.abs(x - p.x) < p.w / 2 + 0.05 && Math.abs(y - p.y) < p.h / 2 + 0.05;
      assert.ok(!inside(x1, y1) && !inside(x2, y2) && !inside((x1 + x2) / 2, (y1 + y2) / 2));
    }
  }
  const text = silkGerber(f.board);
  assert.ok(text.includes('%TF.FileFunction,Legend,Top*%'));
  assert.equal(count(text, /D01\*/g), silk.lines.length);
  assert.equal(count(text, /D03\*/g), silk.dots.length);
});

test('the stroke font draws every designator character inside its cell', () => {
  for (const ch of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+_') {
    const strokes = textStrokes(ch, 0, 0, 1);
    assert.ok(strokes.length > 0, `glyph ${ch}`);
    for (const s of strokes) {
      assert.ok(Math.min(s[0], s[2]) >= -1 / 3 - 1e-9 && Math.max(s[0], s[2]) <= 1 / 3 + 1e-9, `${ch} width`);
      assert.ok(Math.max(s[1], s[3]) <= 1e-9 && Math.min(s[1], s[3]) >= -1 - 1e-9, `${ch} height`);   // y is down: text sits above its baseline
    }
  }
  const r1 = textStrokes('R1', 10, 5);
  const xs = r1.flatMap((s) => [s[0], s[2]]);
  near((Math.min(...xs) + Math.max(...xs)) / 2, 10, 0.2);   // centred
  assert.deepEqual(textStrokes('r1', 10, 5), r1);            // lower case draws as capitals
  assert.deepEqual(undrawable('R1'), []);
  assert.deepEqual(undrawable('Ré1?'), ['É', '?']);
});

test('drill files: plated pads and vias by tool, mounting holes non-plated, decimal millimetres', () => {
  const f = fab(mixed());
  const pth = drillFile(f.board, f.routing, true).split('\n');
  assert.equal(pth[0], 'M48');
  assert.ok(pth.includes('; #@! TF.FileFunction,Plated,1,2,PTH') && pth.includes(';TYPE=PLATED') && pth.includes('FMAT,2') && pth.includes('METRIC'));
  assert.equal(pth[pth.length - 2], 'M30');
  const holes = holesOf(f.board, f.routing, true);
  assert.equal(holes.length, f.board.pads.filter((p) => p.drill > 0).length + f.routing.vias.length);
  assert.equal(pth.filter((l) => /^X-?\d+\.\d{4}Y-?\d+\.\d{4}$/.test(l)).length, holes.length);
  // Tools are declared in the header, smallest first, each with its function.
  const header = pth.slice(0, pth.indexOf('%'));
  const tools = header.filter((l) => /^T\d+C/.test(l)).map((l) => Number(l.split('C')[1]));
  assert.deepEqual(tools, [...tools].sort((a, b) => a - b));
  assert.equal(tools[0], 0.4);                               // the vias
  assert.equal(header[header.indexOf('T1C0.400') - 1], '; #@! TA.AperFunction,Plated,PTH,ViaDrill');
  // Each hit follows the tool of its own diameter.
  let tool = 0;
  const hits: number[] = [];
  for (const l of pth.slice(pth.indexOf('%'))) {
    const t = /^T(\d+)$/.exec(l);
    if (t) tool = Number(t[1]);
    else if (l.startsWith('X')) hits.push(tools[tool - 1]);
  }
  assert.deepEqual([...hits].sort(), holes.map((h) => h.d).sort());

  const npth = drillFile(f.board, f.routing, false);
  assert.ok(npth.includes('; #@! TF.FileFunction,NonPlated,1,2,NPTH') && npth.includes(';TYPE=NON_PLATED') && npth.includes('T1C3.200'));
  assert.equal(count(npth, /^X/gm), 4);
  assert.ok(npth.includes('X3.5000Y3.5000'));               // the lower-left mounting hole
});

test('the package: nine files in a fixed order, and a README that only repeats the board', () => {
  const f = fab(mixed());
  const files = gerberFiles(f.board, f.routing, f.check, 'Mixed board', 'mixed-board');
  assert.deepEqual(files.map((x) => x.name), [
    'mixed-board-F_Cu.gtl', 'mixed-board-B_Cu.gbl', 'mixed-board-F_Mask.gts', 'mixed-board-B_Mask.gbs',
    'mixed-board-F_Silkscreen.gto', 'mixed-board-Edge_Cuts.gm1', 'mixed-board-PTH.drl', 'mixed-board-NPTH.drl', 'README.txt',
  ]);
  const readme = fabReadme(f.board, f.routing, f.check, 'Mixed board');
  const size = boardSize(f.board);
  assert.ok(readme.includes(`Board: ${Math.round(size.w * 1000) / 1000} x ${Math.round(size.h * 1000) / 1000} mm, 2 copper layers, 14 parts`));
  assert.ok(readme.includes(`${f.routing.routed} of ${f.routing.connections} connections routed`));
  assert.ok(readme.includes('Clearance check passed'));
  assert.ok(readme.includes('\nThe board is specified as 1.6 mm, 2 layers, 1 oz copper; choose the same when ordering.\nMaterial, finish and colours are chosen when ordering.\n'), readme);
  assert.match(readme, /U\d+ \(Arduino Uno\) 1×7 pin header.*pins 1=VCC, 2=GND, 3=5V, 4=A0, 5=D2, 6=D4, 7=D9/);
  assert.match(readme, /The part itself will not fit these holes/);
  assert.match(readme, /Not on the board: GND \(net label, no footprint\)/);
  assert.deepEqual(gerberFiles(f.board, f.routing, f.check, 'Mixed board', 'mixed-board'), files);   // same bytes every time
});

// ── ZIP ────────────────────────────────────────────────────────────────────────

/** Walk the central directory and return each entry's name and stored bytes. */
function unzip(zip: Uint8Array): Array<{ name: string; data: Uint8Array; crc: number }> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054B50);
  const n = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  assert.equal(at + v.getUint32(end + 12, true), end);       // the directory runs up to the end record
  const out = [];
  for (let i = 0; i < n; i++) {
    assert.equal(v.getUint32(at, true), 0x02014B50);
    assert.equal(v.getUint16(at + 10, true), 0);             // stored
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    assert.equal(v.getUint32(local, true), 0x04034B50);
    assert.equal(v.getUint32(local + 14, true), crc);
    assert.equal(v.getUint32(local + 18, true), size);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    out.push({ name, data: zip.subarray(start, start + size), crc });
    at += 46 + nameLen;
  }
  return out;
}

test('crc32 is the standard one', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
  assert.equal(crc32(new TextEncoder().encode('The quick brown fox jumps over the lazy dog')), 0x414FA339);
});

test('zipStore: every entry reads back byte for byte, with its checksum', () => {
  const files = [
    { name: 'a.txt', text: 'hello\n' },
    { name: 'dir/b é.gbr', text: 'G04 x*\nM02*\n' },
    { name: 'empty', text: '' },
  ];
  const zip = zipText(files);
  const back = unzip(zip);
  assert.deepEqual(back.map((e) => [e.name, new TextDecoder().decode(e.data)]), files.map((f) => [f.name, f.text]));
  for (const e of back) assert.equal(crc32(e.data), e.crc);
  assert.deepEqual(zipText(files), zip);                     // no clock in the bytes
  assert.notDeepEqual(zipText(files, new Date('2026-11-27T10:20:30Z')), zip);
  assert.throws(() => zipStore([{ name: 'x', data: new Uint8Array(1) }, { name: 'x', data: new Uint8Array(1) }]), /duplicate/);
  assert.equal(unzip(zipStore([])).length, 0);
});

// ── Solids and STL ─────────────────────────────────────────────────────────────

/** Closed and consistently wound: every directed edge is matched by exactly one opposite edge. */
function closed(tris: Tri[]): boolean {
  const edges = new Map<string, number>();
  const key = (a: number[], b: number[]) => `${a.join(',')}>${b.join(',')}`;
  for (const t of tris) {
    const p = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
    for (let i = 0; i < 3; i++) {
      const k = key(p[i], p[(i + 1) % 3]);
      edges.set(k, (edges.get(k) || 0) + 1);
    }
  }
  for (const [k, n] of edges) {
    const [a, b] = k.split('>');
    if (n !== 1 || edges.get(`${b}>${a}`) !== 1) return false;
  }
  return true;
}

test('each solid meshes closed, faces outward, and holds its analytic volume', () => {
  const plate: Solid = { kind: 'plate', name: 'board', x0: 0, y0: 0, x1: 40, y1: 30, z0: 0, z1: 1.6, holes: [{ x: 3.5, y: 3.5, r: 1.6 }, { x: 36.5, y: 26.5, r: 1.6 }, { x: 20, y: 15, r: 0.5 }] };
  const box: Solid = { kind: 'plate', name: 'R1', x0: 1, y0: 2, x1: 3, y1: 3.25, z0: 1.6, z1: 2.1, holes: [] };
  const can: Solid = { kind: 'cylinder', name: 'C1', x: 10, y: 10, r: 2.5, z0: 1.6, z1: 8.6 };
  for (const s of [plate, box, can]) {
    const mesh = meshOf(s);
    assert.ok(closed(mesh), `${s.name} is closed`);
    near(meshVolume(mesh), volumeOf(s, FACETS), 1e-9);
    assert.ok(meshVolume(mesh) > 0, 'outward-facing');
  }
  assert.equal(meshOf(box).length, 12);
  near(volumeOf(box), 2 * 1.25 * 0.5);
  near(volumeOf(can), Math.PI * 2.5 * 2.5 * 7);
  near(volumeOf(plate), (40 * 30 - Math.PI * (1.6 * 1.6 * 2 + 0.25)) * 1.6);
  // 48 facets take 0.3 % off a circle's area.
  near(volumeOf(can, FACETS) / volumeOf(can), 0.99715, 1e-4);
  assert.throws(() => meshOf({ ...plate, holes: [{ x: 1, y: 1, r: 1.6 }] }), /too close to its edge/);
});

test('the board STL: one plate with four holes and a body per part, in millimetres', () => {
  const f = fab(mixed());
  const solids = solidsOf(f.board);
  const size = boardSize(f.board);
  assert.equal(solids.length, 1 + f.board.parts.length);
  const plate = solids[0];
  assert.ok(plate.kind === 'plate' && plate.holes.length === 4);
  near(volumeOf(plate), (size.w * size.h - 4 * Math.PI * 1.6 * 1.6) * 1.6);
  // Bodies stand on the top face; a round body is a cylinder.
  for (const s of solids.slice(1)) assert.equal(s.z0, 1.6);
  assert.equal(solids.filter((s) => s.kind === 'cylinder').length, f.board.parts.filter((p) => p.body.round).length);

  const stl = stlOf(solids);
  const v = new DataView(stl.buffer);
  const n = v.getUint32(80, true);
  assert.equal(stl.length, 84 + 50 * n);
  assert.equal(n, solids.reduce((sum, s) => sum + meshOf(s).length, 0));
  assert.ok(!new TextDecoder().decode(stl.subarray(0, 5)).startsWith('solid'));   // or readers take it for ASCII
  // Read the triangles back: unit normals that agree with the winding, and the summed volume.
  const tris: Tri[] = [];
  for (let i = 0; i < n; i++) {
    const at = 84 + 50 * i;
    const t = Array.from({ length: 9 }, (_, k) => v.getFloat32(at + 12 + 4 * k, true)) as Tri;
    const normal = [v.getFloat32(at, true), v.getFloat32(at + 4, true), v.getFloat32(at + 8, true)];
    near(Math.hypot(...normal), 1, 1e-5);
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], wx = t[6] - t[0], wy = t[7] - t[1], wz = t[8] - t[2];
    assert.ok(normal[0] * (uy * wz - uz * wy) + normal[1] * (uz * wx - ux * wz) + normal[2] * (ux * wy - uy * wx) > 0);
    tris.push(t);
  }
  const expected = solids.reduce((sum, s) => sum + volumeOf(s, FACETS), 0);
  assert.ok(Math.abs(meshVolume(tris) - expected) / expected < 1e-5);
  assert.deepEqual(stlOf(solidsOf(fab(mixed()).board)), stl);
});

// ── STEP ────────────────────────────────────────────────────────────────────

test('STEP: one exact B-rep per solid, every edge used once in each direction', () => {
  const f = fab(mixed());
  const solids = solidsOf(f.board);
  const text = stepOf(solids, 'mixed');
  const lines = text.split('\n');
  assert.equal(lines[0], 'ISO-10303-21;');
  assert.ok(text.includes("FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));"));
  assert.ok(text.includes('SI_UNIT(.MILLI.,.METRE.)'));
  assert.equal(lines[lines.length - 2], 'END-ISO-10303-21;');
  // Entities are numbered 1..n without gaps, and every reference resolves.
  const ids = lines.filter((l) => /^#\d+=/.test(l)).map((l) => Number(/^#(\d+)=/.exec(l)![1]));
  assert.deepEqual(ids, ids.map((_, i) => i + 1));
  for (const m of text.matchAll(/#(\d+)(?!\d|=)/g)) assert.ok(Number(m[1]) >= 1 && Number(m[1]) <= ids.length);

  const round = solids.filter((s) => s.kind === 'cylinder').length;
  assert.equal(count(text, /MANIFOLD_SOLID_BREP\(/g), solids.length);
  assert.equal(count(text, /CLOSED_SHELL\(/g), solids.length);
  assert.equal(count(text, /CYLINDRICAL_SURFACE\(/g), 4 + round);            // four mounting holes
  assert.equal(count(text, /CIRCLE\(/g), 2 * (4 + round));
  // Faces: a box has 6, the plate 6 + 4 hole walls, a cylinder 3.
  assert.equal(count(text, /ADVANCED_FACE\(/g), 10 + 6 * (solids.length - 1 - round) + 3 * round);
  assert.ok(text.includes("MANIFOLD_SOLID_BREP('board',"));
  // A closed, oriented shell: each edge appears in exactly two oriented edges, forward once and reversed once.
  const uses = new Map<string, string[]>();
  for (const m of text.matchAll(/ORIENTED_EDGE\('',\*,\*,(#\d+),(\.[TF]\.)\)/g)) uses.set(m[1], [...(uses.get(m[1]) || []), m[2]]);
  assert.equal(uses.size, count(text, /EDGE_CURVE\(/g));
  for (const [edge, dirs] of uses) assert.deepEqual([...dirs].sort(), ['.F.', '.T.'], `edge ${edge}`);
  // Reals always carry a decimal point; no exponent slips through unmarked.
  assert.ok(!/[(,]-?\d+[,)]/.test(text.replace(/#\d+/g, '#').replace(/\(3\)|,2000,/g, '')), 'a bare integer where a real belongs');
  assert.deepEqual(stepOf(solids, 'mixed'), text);
});
