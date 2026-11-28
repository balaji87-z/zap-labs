// P13 — the part library: what identifies a part, how measurements from
// several boards accumulate, which parts of a board a library value applies
// to, and what survives storage and import.
// Run: node --test studio/app/tests/partlib.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  partKey, addMeasurements, entryValue, libraryMatches, removeEntry, parseLibrary, mergeLibraries, libraryJson,
  withLibraryValue, emptyLibrary, LIBRARY_FORMAT,
} from '../src/canvas/partlib.ts';
import type { PartLibrary } from '../src/canvas/partlib.ts';
import type { Finding } from '../src/canvas/characterise.ts';
import { measuredValue, solveDc } from '../src/canvas/solver.ts';
import type { CComp, Design } from '../src/canvas/model.ts';

const part = (id: string, type: string, name: string, value?: string, more: Partial<CComp> = {}): CComp =>
  ({ id, type, name, value, x: 0, y: 0, ...more });
const refsOf = (d: Design) => new Map((d.components || []).map((c) => [c.id, c.name]));

const junction = (partId: string, vf: number, plusMinus = 0.01): Finding => ({
  key: `junction:${partId}`, kind: 'junction', title: 'x', partIds: [partId, 'r1'], state: 'measured', line: '', notes: [],
  apply: null, inUse: false, control: null,
  measured: { kind: 'junction', part: 'led', points: [{ volts: vf - 0.04, amps: 0.01 }], vf, atAmps: 0.02, plusMinus, modelVf: 2, ideality: null },
});
const rc = (partId: string, farads: number): Finding => ({
  key: `rc:${partId}`, kind: 'rc', title: 'x', partIds: [partId, 'r1'], state: 'measured', line: '', notes: [],
  apply: null, inUse: false, control: null,
  measured: { kind: 'rc', tau: farads * 1e4, ohms: 1e4, farads, designFarads: 1e-5, deviation: farads / 1e-5 - 1, uncertainty: 0.08, tolerance: 0.2, within: true, edges: 4 },
});
const ratio: Finding = {
  key: 'divider:mid', kind: 'divider', title: 'x', partIds: ['r1', 'r2'], state: 'measured', line: '', notes: [], apply: null, inUse: false, control: null,
  measured: { kind: 'divider', ratio: 1.03, designRatio: 1, deviation: 0.03, uncertainty: 0.01, tolerance: 0.1, within: true, points: 1 },
};

const boardA: Design = {
  components: [
    part('d1', 'led', 'LED1', 'red', { footprint: 'THT' }),
    part('d2', 'led', 'LED2', 'red', { footprint: 'THT' }),
    part('d3', 'led', 'LED3', 'blue'),
    part('c1', 'capacitor', 'C1', '10µF', { footprint: '0805' }),
    part('r1', 'resistor', 'R1', '220'),
  ],
};

test('a part is recognised by its part number, else by what the design says it is', () => {
  assert.deepEqual(partKey(part('a', 'led', 'LED', 'red', { partNumber: ' LTL-307EE ' })), { key: 'mpn:ltl-307ee', label: 'LTL-307EE', quantity: 'forward-voltage' });
  assert.deepEqual(partKey(part('a', 'led', 'LED', 'Red', { footprint: 'THT' })), { key: 'led:red:tht', label: 'LED Red THT', quantity: 'forward-voltage' });
  assert.equal(partKey(part('a', 'led', 'LED', 'red 1.9V'))!.key, 'led:red:', 'a voltage in the value is not part of what the part is');
  assert.equal(partKey(part('a', 'led', 'LED', '2V')), null, 'an LED known only by a voltage cannot be recognised again');
  assert.equal(partKey(part('a', 'led', 'LED')), null);
  assert.deepEqual(partKey(part('a', 'diode', 'D', '1N4148')), { key: 'diode:1n4148:', label: 'Diode 1N4148', quantity: 'forward-voltage' });
  assert.deepEqual(partKey(part('a', 'capacitor', 'C', '10uF', { footprint: '0805' })), { key: 'capacitor:10µF:0805', label: 'Capacitor 10µF 0805', quantity: 'capacitance' });
  assert.equal(partKey(part('a', 'capacitor', 'C', '10000nF', { footprint: '0805' }))!.key, 'capacitor:10µF:0805', 'the same value written another way is the same part');
  assert.equal(partKey(part('a', 'capacitor', 'C', 'big')), null);
  assert.equal(partKey(part('a', 'resistor', 'R', '10k')), null, 'only parts a recording can model are kept');
});

test('measurements accumulate by part across boards; a part measured again replaces its sample', () => {
  const refs = refsOf(boardA);
  const first = addMeasurements(emptyLibrary(), [junction('d1', 1.90), junction('d2', 1.94), rc('c1', 8.2e-6), ratio], boardA, refs,
    { boardId: 'p1', board: 'Blinker', at: '2026-11-27T10:00:00.000Z' });
  assert.equal(first.added, 3, 'the ratio is not a property of one part and is left out');
  assert.deepEqual(first.lib.entries.map((e) => e.label), ['Capacitor 10µF 0805', 'LED red THT']);
  const led = first.lib.entries[1];
  assert.equal(led.samples.length, 2, 'two LEDs of one kind on one board are two samples');
  assert.deepEqual(led.samples[0], { boardId: 'p1', board: 'Blinker', ref: 'LED1', partId: 'd1', at: '2026-11-27T10:00:00.000Z', value: 1.9, plusMinus: 0.01 });
  let v = entryValue(led);
  assert.ok(Math.abs(v.value - 1.92) < 1e-9 && Math.abs(v.spread - 0.02) < 1e-9 && v.n === 2 && v.boards === 1);
  assert.equal(v.text, '1.92 V');
  assert.equal(v.model, 'measured 1.92V');

  // the same LED measured again on the same board: replaced, not counted twice
  const again = addMeasurements(first.lib, [junction('d1', 1.86)], boardA, refs, { boardId: 'p1', board: 'Blinker', at: '2026-11-28T10:00:00.000Z' });
  assert.deepEqual(again.lib.entries[1].samples.map((s) => s.value), [1.94, 1.86]);

  // another board with the same kind of LED adds to it
  const boardB: Design = { components: [part('x9', 'led', 'LED1', 'red', { footprint: 'THT' })] };
  const more = addMeasurements(again.lib, [junction('x9', 1.90)], boardB, refsOf(boardB), { boardId: 'p2', board: 'Lamp', at: '2026-11-29T10:00:00.000Z' });
  v = entryValue(more.lib.entries[1]);
  assert.ok(v.n === 3 && v.boards === 2 && Math.abs(v.value - 1.9) < 1e-9 && Math.abs(v.spread - 0.04) < 1e-9);
  assert.equal(first.lib.entries[1].samples.length, 2, 'the library passed in is not modified');

  const cap = entryValue(more.lib.entries[0]);
  assert.equal(cap.text, '8.2 µF');
  assert.equal(cap.model, 'measured 8.2µF');
  assert.ok(Math.abs(cap.spread - 8.2e-6 * 0.08) < 1e-12, 'one sample: its own ±');

  // a part the design says nothing about is skipped, and named
  const anon: Design = { components: [part('d1', 'led', 'LED1', '2V')] };
  const skipped = addMeasurements(emptyLibrary(), [junction('d1', 1.9)], anon, refsOf(anon), { boardId: 'p3', board: 'X', at: 'x' });
  assert.equal(skipped.added, 0);
  assert.deepEqual(skipped.skipped, ['LED1']);

  // only the newest twelve samples of a part are kept
  let lib: PartLibrary = emptyLibrary();
  for (let i = 0; i < 15; i++) lib = addMeasurements(lib, [junction('d1', 1.8 + i / 100)], boardA, refs, { boardId: `b${i}`, board: 'B', at: `2026-11-${10 + i}` }).lib;
  assert.equal(lib.entries[0].samples.length, 12);
  assert.equal(lib.entries[0].samples[0].boardId, 'b3');
});

test('a library value is offered to the parts of a board that have no model yet, and solves as measured', () => {
  const refs = refsOf(boardA);
  const { lib } = addMeasurements(emptyLibrary(), [junction('d1', 1.90)], boardA, refs, { boardId: 'p1', board: 'Blinker', at: 'x' });
  let [m] = libraryMatches(lib, boardA, refs);
  assert.deepEqual(m.open, [{ id: 'd1', ref: 'LED1' }, { id: 'd2', ref: 'LED2' }], 'both red THT LEDs; not the blue one');
  assert.deepEqual(m.using, []);

  const used = withLibraryValue(boardA, ['d2'], m.value.model);
  assert.equal(measuredValue(used.components!.find((c) => c.id === 'd2')!), '1.90V');
  assert.equal(used.components!.find((c) => c.id === 'd2')!.value, 'red');
  assert.equal(used.components!.find((c) => c.id === 'd1')!.simModel, undefined);
  [m] = libraryMatches(lib, used, refs);
  assert.deepEqual(m.open, [{ id: 'd1', ref: 'LED1' }]);
  assert.deepEqual(m.using, ['LED2']);

  // a part with a model of its own keeps it: its own measurement, or a linked model
  const own = withLibraryValue(withLibraryValue(boardA, ['d1'], 'measured 1.71V'), ['d2'], 'vendor/red.lib');
  [m] = libraryMatches(lib, own, refs);
  assert.deepEqual(m.open, []);
  assert.deepEqual(m.using, []);

  // on a board with no such part the entry is still listed, with nothing to apply to
  const other: Design = { components: [part('q', 'led', 'LED1', 'green')] };
  [m] = libraryMatches(lib, other, refsOf(other));
  assert.deepEqual([m.open, m.using], [[], []]);

  // the library value is what the solver then uses
  const circuit = (d1: CComp): Design => ({
    components: [part('v', 'generic', '5V'), part('g', 'ground', 'GND'), part('r1', 'resistor', 'R1', '220'), d1],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }] },
    ],
  });
  const mid = (d: Design) => { const r = solveDc(d, refsOf(d), {}); assert.ok(r.ok); return r.ok ? r.nodes.find((n) => n.net === 'MID')!.volts : NaN; };
  const fromLibrary = withLibraryValue(circuit(part('d1', 'led', 'LED1', 'red', { footprint: 'THT' })), ['d1'], m.value.model);
  assert.ok(Math.abs(mid(fromLibrary) - mid(circuit(part('d1', 'led', 'LED1', '1.9V')))) < 1e-9);
});

test('the library survives storage and import, and refuses what is not one', () => {
  const refs = refsOf(boardA);
  const { lib } = addMeasurements(emptyLibrary(), [junction('d1', 1.90), rc('c1', 8.2e-6)], boardA, refs, { boardId: 'p1', board: 'Blinker', at: '2026-11-27' });
  const text = libraryJson(lib);
  assert.ok(text.endsWith('}\n'));
  assert.deepEqual(parseLibrary(text), lib);
  assert.deepEqual(parseLibrary(JSON.parse(text)), lib);
  assert.equal(JSON.parse(text).format, LIBRARY_FORMAT);

  for (const bad of ['', 'not json', '[]', '{}', '{"format":"other/1","entries":[]}', null, 42]) {
    assert.deepEqual(parseLibrary(bad), emptyLibrary(), `refused: ${JSON.stringify(bad)}`);
  }
  // damaged entries are dropped, good ones kept
  const doc = JSON.parse(text);
  doc.entries.push({ key: 'led:x:', label: 'X', quantity: 'forward-voltage', samples: [{ value: 40, plusMinus: 0 }, { value: 'NaN', plusMinus: 0 }] });
  doc.entries.push({ key: 'r:1', label: 'R', quantity: 'resistance', samples: [{ value: 1, plusMinus: 0 }] });
  doc.entries.push({ label: 'no key', quantity: 'capacitance', samples: [{ value: 1e-6, plusMinus: 0 }] });
  doc.entries[0].samples.push({ value: -1, plusMinus: 0 });
  assert.deepEqual(parseLibrary(doc), lib);

  assert.deepEqual(removeEntry(lib, 'led:red:tht').entries.map((e) => e.key), ['capacitor:10µF:0805']);
  assert.equal(lib.entries.length, 2, 'removal does not modify the library passed in');

  // importing a colleague's library: new parts are added, shared parts gain their samples once
  const boardB: Design = { components: [part('x', 'led', 'LED1', 'red', { footprint: 'THT' }), part('y', 'diode', 'D1', '1N4148')] };
  const theirs = addMeasurements(emptyLibrary(), [junction('x', 1.96), junction('y', 0.66)], boardB, refsOf(boardB), { boardId: 'p9', board: 'Theirs', at: '2026-11-28' }).lib;
  const merged = mergeLibraries(lib, theirs);
  assert.deepEqual(merged.entries.map((e) => e.label), ['Capacitor 10µF 0805', 'Diode 1N4148', 'LED red THT']);
  assert.deepEqual(merged.entries[2].samples.map((s) => s.value), [1.9, 1.96]);
  assert.deepEqual(mergeLibraries(merged, theirs), merged, 'importing the same file twice changes nothing');
});
