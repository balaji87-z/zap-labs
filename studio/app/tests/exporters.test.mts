// P9a §9.6 export unit tests: the pure builders the Export dialog assembles
// downloads from — the native design-JSON envelope (format marker, revision
// stamp, filename slugs), the derived pre-export checklist (fail gates an
// empty board; nets/MPN gaps warn without falsifying), and (P18) the
// fabrication rows: what the checklist says about footprints, routing and
// clearance, which downloads a failed row refuses, the pick-and-place file,
// and what each format says it holds. IPC-2581 (P22) is gated like the
// Gerbers; its contents are tested in ipc2581.test.mts.
// Run: node --test studio/app/tests/exporters.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { boardSize } from '../src/canvas/pcb.ts';
import {
  boardStl, designExport, designFilename, exportBlocked, exportChecklist, fabBlocked, FAB_FORMATS,
  boardIpc2581, boardStep, gerberZip, gerberZipFilename, ipc2581Filename, PNP_HEADER, pnpCsv, pnpFilename, stepFilename, stlFilename,
} from '../src/panels/exporters.ts';
import { blink, caged, mixed, overlapped } from './fab-fixtures.mts';

const R1 = { id: 'r1', type: 'resistor', name: 'R1', x: 10, y: 10, value: '10k', partNumber: 'RC0603FR-0710KL' };
const C1 = { id: 'c1', type: 'capacitor', name: 'C1', x: 40, y: 10, value: '100n' };  // no partNumber → MPN warn
const refs = new Map<string, string>([['r1', 'R1'], ['c1', 'C1']]);
const full: Design = {
  components: [R1, C1],
  nets: [{ id: 'vcc', name: 'VCC', connections: [{ componentId: 'r1', pinId: '1' }, { componentId: 'c1', pinId: '1' }] }],
  wires: [],
};

test('designExport stamps format, version, provenance and the design verbatim', () => {
  const out = designExport('Divider board', 7, full, '2026-10-07T00:00:00.000Z');
  assert.equal(out.format, 'zaplabs-design');
  assert.equal(out.version, 1);
  assert.equal(out.name, 'Divider board');
  assert.equal(out.revision, 7);
  assert.equal(out.exportedAt, '2026-10-07T00:00:00.000Z');
  assert.equal(out.design, full);                       // reference — never a re-shaped clone
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(out)));
});

test('designFilename slugs the project name and falls back to board', () => {
  assert.equal(designFilename('Temperature Logger'), 'temperature-logger.zaplabs.json');
  assert.equal(designFilename('  Weird — Name!! '), 'weird-name.zaplabs.json');
  assert.equal(designFilename(''), 'board.zaplabs.json');
});

test('checklist: an empty board fails its only gate — nothing real to export', () => {
  const checks = exportChecklist({}, refs);
  assert.deepEqual(checks.map((c) => c.level), ['fail']);
  assert.match(checks[0].text, /empty/i);
  assert.equal(exportBlocked(checks), true);
});

test('checklist: parts without nets warn instead of falsifying connectivity', () => {
  const bare: Design = { components: [R1] };
  const checks = exportChecklist(bare, refs);
  assert.deepEqual(checks.map((c) => c.level), ['ok', 'warn', 'ok']);
  assert.match(checks[1].text, /no nets/i);
  assert.match(checks[2].text, /every bom row has an mpn/i);   // R1 carries one
  assert.equal(exportBlocked(checks), false);
});

test('checklist: a part without an MPN surfaces as a sourcing warning', () => {
  const checks = exportChecklist(full, refs);
  assert.deepEqual(checks.map((c) => c.level), ['ok', 'ok', 'warn']);
  assert.match(checks[2].text, /1 part group lacks? an MPN|MPN/i);
  assert.equal(exportBlocked(checks), false);
});

// ── Fabrication (P18) ───────────────────────────────────────────────────────

const fabFor = (d: Design) => { const r = refdesMap(listComps(d)); return { refs: r, fab: fabOf(d, r) }; };
const row = (checks: ReturnType<typeof exportChecklist>, key: string) => checks.find((c) => c.key === key)!;

test('fabrication formats: every one is offered and says what it holds', () => {
  const byKey = new Map(FAB_FORMATS.map((f) => [f.key, f]));
  assert.deepEqual([...byKey.keys()].sort(), ['gerber', 'ipc2581', 'pnp', 'step', 'stl']);
  for (const k of ['gerber', 'pnp', 'stl', 'step', 'ipc2581']) assert.equal(byKey.get(k)!.ready, true, `${k} is offered`);
  // IPC-2581 says what it carries and what it does not state.
  assert.match(byKey.get('ipc2581')!.note, /IPC-2581 revision C/);
  assert.match(byKey.get('ipc2581')!.note, /Millimetres; origin at the lower-left corner/);
  assert.match(byKey.get('ipc2581')!.note, /a BOM with the part numbers and manufacturers the design has/);
  assert.match(byKey.get('ipc2581')!.note, /It specifies a 1\.6 mm board with 1 oz copper on both layers\. It states no material, finish or tolerance/);
  assert.doesNotMatch(byKey.get('ipc2581')!.note, /Not offered/);
  for (const f of FAB_FORMATS) {
    assert.ok(f.note.length > 40, `${f.key} says what it holds or why it is off`);
    assert.doesNotMatch(f.note, /coming soon|planned|ships later/i);
  }
  // What each ready format states about its frame.
  assert.match(byKey.get('pnp')!.note, /lower-left corner.*Y up.*counter-clockwise/);
  assert.match(byKey.get('pnp')!.note, /Through-hole parts are listed with Mount = THT/);
  assert.match(byKey.get('gerber')!.note, /Millimetres; origin at the lower-left corner/);
});

test('checklist without a fab result is unchanged; with one it adds the fabrication rows', () => {
  const d = blink();
  const { refs: r, fab } = fabFor(d);
  assert.deepEqual(exportChecklist(d, r).map((c) => c.key), ['parts', 'nets', 'mpn']);
  const checks = exportChecklist(d, r, fab);
  assert.deepEqual(checks.map((c) => c.key), ['parts', 'nets', 'mpn', 'footprints', 'labels', 'routing', 'clearance']);
  assert.equal(row(checks, 'footprints').level, 'warn');
  assert.equal(row(checks, 'footprints').text, '1 part has a generic pin header instead of a real footprint: U1 (Arduino Uno) 1×3. The part will not drop into those holes');
  assert.equal(row(checks, 'labels').text, 'GND is a net label: no footprint, the nets are still routed');
  assert.match(row(checks, 'routing').text, /^3 of 3 connections routed on 2 layers \(\d+ tracks?, \d+ vias?\)$/);
  assert.equal(row(checks, 'routing').level, 'ok');
  assert.match(row(checks, 'clearance').text, /^Clearance check passed: \d+ copper shapes measured, smallest gap between nets [\d.]+ mm \(rule 0\.2 mm\)$/);
  assert.equal(exportBlocked(checks), false);
  for (const k of ['gerber', 'pnp', 'stl', 'step', 'ipc2581'] as const) assert.equal(fabBlocked(checks, k), null);
  // The numbers in the rows are the board's own.
  const gap = /smallest gap between nets ([\d.]+) mm/.exec(row(checks, 'clearance').text)![1];
  assert.equal(Number(gap), Math.round(fab.check.minGap! * 1000) / 1000);
});

test('unrouted connections block the files that carry copper, by name and count, and nothing else', () => {
  const d = caged();
  const { refs: r, fab } = fabFor(d);
  const checks = exportChecklist(d, r, fab);
  const routing = row(checks, 'routing');
  assert.equal(routing.level, 'fail');
  assert.match(routing.text, /^0 of 2 connections routed; 2 are not: R1 pad \d to R2 pad \d \((SIG|RET)\), R1 pad \d to R2 pad \d \((SIG|RET)\)\. Move the parts apart on the PCB tab$/);
  assert.equal(fabBlocked(checks, 'gerber'), routing.text);
  assert.equal(fabBlocked(checks, 'ipc2581'), routing.text);   // the same copper, the same refusal
  assert.deepEqual(routing.blocks, ['gerber', 'ipc2581']);
  assert.equal(fabBlocked(checks, 'pnp'), null);          // placements do not depend on copper
  assert.equal(fabBlocked(checks, 'stl'), null);
  assert.equal(exportBlocked(checks), false);             // the native formats still download
  assert.equal(row(checks, 'clearance').level, 'ok');
  assert.match(row(checks, 'overlaps').text, /overlap on the PCB: move them apart/);
});

test('a failed clearance check blocks the Gerbers and IPC-2581 with the first problem', () => {
  const d = overlapped();
  const { refs: r, fab } = fabFor(d);
  const checks = exportChecklist(d, r, fab);
  assert.equal(row(checks, 'clearance').level, 'fail');
  assert.match(row(checks, 'clearance').text, /^Clearance check failed \(\d+ problems?\): R1 pad 2 is 0\.1 mm from R2 pad 1/);
  assert.match(fabBlocked(checks, 'gerber')!, /Clearance check failed/);
  assert.equal(fabBlocked(checks, 'ipc2581'), fabBlocked(checks, 'gerber'));
  assert.equal(fabBlocked(checks, 'step'), null);
  assert.equal(row(checks, 'footprints').text, 'All 2 parts have a real land pattern');
});

test('a board of labels only has nothing to fabricate', () => {
  const d: Design = { components: [{ id: 'g', type: 'generic', name: 'GND', x: 0, y: 0 }] };
  const { refs: r, fab } = fabFor(d);
  const checks = exportChecklist(d, r, fab);
  assert.equal(row(checks, 'footprints').level, 'fail');
  for (const k of ['gerber', 'pnp', 'stl', 'step', 'ipc2581'] as const) assert.match(fabBlocked(checks, k)!, /nothing to fabricate/);
  assert.equal(exportBlocked(checks), false);
  assert.equal(checks.some((c) => c.key === 'routing' || c.key === 'clearance'), false);
});

test('pick and place: one row per part, centre in the export frame, mount and generic stated', () => {
  const d = mixed();
  (d as { pcb?: unknown }).pcb = { r1: { x: 12, y: 8, rot: 90 } };
  const { fab } = fabFor(d);
  const lines = pnpCsv(fab.board).trimEnd().split('\n');
  assert.equal(lines[0], PNP_HEADER);
  assert.equal(PNP_HEADER, 'Ref,Value,Package,X(mm),Y(mm),Rotation(deg),Side,Mount,Note');
  assert.equal(lines.length, 1 + fab.board.parts.length);
  const rows = lines.slice(1).map((l) => l.split(','));
  assert.deepEqual(rows.map((c) => c[0]), [...rows.map((c) => c[0])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  const r1 = fab.board.parts.find((p) => p.id === 'r1')!;
  const mine = rows.find((c) => c[0] === r1.ref)!;
  const size = boardSize(fab.board);
  assert.deepEqual(mine.slice(1, 8), ['10k', 'R_0402_1005Metric', (12 - fab.board.outline.minX).toFixed(3), (fab.board.outline.maxY - 8).toFixed(3), '90', 'top', 'SMD']);
  for (const c of rows) {
    assert.ok(Number(c[3]) > 0 && Number(c[3]) < size.w && Number(c[4]) > 0 && Number(c[4]) < size.h);
    const part = fab.board.parts.find((p) => p.ref === c[0])!;
    assert.equal(c[7], part.fp.mount === 'smd' ? 'SMD' : 'THT');
    assert.equal(c[8] || '', part.fp.generic ? 'generic pin header' : '');
  }
  assert.ok(rows.some((c) => c[7] === 'THT') && rows.some((c) => c[7] === 'SMD'));
  assert.equal(pnpCsv(fabFor({}).fab.board), `${PNP_HEADER}\n`);
});

test('fabrication downloads: names from the project, bytes from the board', () => {
  assert.equal(gerberZipFilename('Temperature Logger'), 'temperature-logger-gerbers.zip');
  assert.equal(pnpFilename(''), 'board-pick-and-place.csv');
  assert.equal(stlFilename('My Board!'), 'my-board-board.stl');
  const { fab } = fabFor(blink());
  const zip = gerberZip(fab, 'Blink');
  assert.deepEqual([zip[0], zip[1], zip[2], zip[3]], [0x50, 0x4B, 0x03, 0x04]);
  assert.ok(new TextDecoder().decode(zip).includes('blink-F_Cu.gtl'));
  assert.deepEqual(gerberZip(fab, 'Blink'), zip);
  const stl = boardStl(fab.board);
  assert.equal(new DataView(stl.buffer).getUint32(80, true) * 50 + 84, stl.length);
  assert.equal(stepFilename('Blink'), 'blink-board.step');
  const step = boardStep(fab.board, 'Blink', '2026-11-27T10:00:00');
  assert.ok(step.startsWith('ISO-10303-21;') && step.includes("FILE_NAME('blink.step','2026-11-27T10:00:00'"));
  assert.equal((step.match(/MANIFOLD_SOLID_BREP/g) || []).length, 1 + fab.board.parts.length);
  assert.equal(ipc2581Filename('Temperature Logger'), 'temperature-logger-ipc2581.xml');
  assert.equal(ipc2581Filename(''), 'board-ipc2581.xml');
  const xml = boardIpc2581(fab, 'Blink', 4, '2026-11-27T10:00:00Z');
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<IPC-2581 revision="C"'));
  assert.ok(xml.includes('<BomHeader assembly="Blink" revision="4">') && xml.includes('origination="2026-11-27T10:00:00Z"'));
  assert.equal(boardIpc2581(fab, 'Blink', 4, '2026-11-27T10:00:00Z'), xml);
});
