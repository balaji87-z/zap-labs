// P9a §9.6 export unit tests: the pure builders the Export dialog assembles
// downloads from — the native design-JSON envelope (format marker, revision
// stamp, filename slugs), the derived pre-export checklist (fail gates an
// empty board; nets/MPN gaps warn without falsifying), and the fabrication
// list that stays disabled with real reasons.
// Run: node --test studio/app/tests/exporters.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  designExport, designFilename, exportBlocked, exportChecklist, FAB_FORMATS,
} from '../src/panels/exporters.ts';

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

test('fabrication formats stay listed-but-disabled, each with a real reason', () => {
  const keys = FAB_FORMATS.map((f) => f.key);
  for (const k of ['gerber', 'pnp', 'ipc2581', 'step', 'stl']) assert.ok(keys.includes(k), `missing ${k}`);
  assert.equal(keys.length, 5);
  for (const f of FAB_FORMATS) {
    assert.ok(f.reason.length > 20, `${f.key} needs an honest reason`);
    assert.match(f.reason, /planned|planned|today|meanwhile|release/i, `${f.key} reason stays honest about scope`);
  }
});
