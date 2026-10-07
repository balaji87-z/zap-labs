// P7f simulation unit tests: setup defaults/tolerance, model coverage and
// the missing list, deterministic netlist output (exact fixture), the agent
// prompt, and the export filename.
// Run: node --test studio/app/tests/sim.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  simSetup, coverage, missingModels, fillSimPrompt, netlistOf, netlistFilename,
} from '../src/canvas/sim.ts';

const board = (): Design => ({
  components: [
    { id: 'ri', type: 'resistor', name: 'R?', x: 0, y: 0, value: '10k', footprint: '0603', simModel: 'EXT_R' },
    { id: 'ca', type: 'capacitor', name: 'C?', x: 0, y: 40, value: '100n', footprint: '0603', simModel: 'EXT_C' },
    { id: 'uc', type: 'mcu', name: 'U?', x: 80, y: 0, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
  ],
  nets: [
    { id: 'n1', name: 'SIG', netClass: 'HV', connections: [{ componentId: 'ri', pinId: '2' }, { componentId: 'uc', pinId: 'Pin1' }] },
    { id: 'n2', name: 'VCC', netClass: 'power', connections: [{ componentId: 'ri', pinId: '1' }, { componentId: 'ca', pinId: '1' }] },
  ],
  wires: [],
});

const refs = new Map([['ri', 'R1'], ['ca', 'C1'], ['uc', 'U1']]);

test('simSetup defaults to DC/27 and reads persisted values, tolerating junk', () => {
  assert.deepEqual(simSetup(undefined), { analysis: 'DC', temp: '27' });
  assert.deepEqual(simSetup({ components: [], meta: { simulation: { analysis: 'Transient', temp: '50' } } }),
    { analysis: 'Transient', temp: '50' });
  assert.deepEqual(simSetup({ components: [], meta: { simulation: { analysis: 'bogus', temp: '' } } }),
    { analysis: 'DC', temp: '27' });
  assert.deepEqual(simSetup({ components: [], meta: { simulation: { temp: 12 } } }),
    { analysis: 'DC', temp: '12' });   // numbers round-trip as strings
});

test('coverage counts linked models and lists parts in natural refdes order', () => {
  const cov = coverage(board(), refs);
  assert.equal(cov.total, 3);
  assert.equal(cov.withModel, 2);
  assert.deepEqual(cov.parts.map((p) => p.ref), ['C1', 'R1', 'U1']);
  assert.deepEqual(missingModels(cov).map((p) => p.ref), ['U1']);
  assert.deepEqual(coverage(undefined, new Map()), { total: 0, withModel: 0, parts: [] });
});

test('fillSimPrompt names only the unmodelled parts and spares the linked ones', () => {
  const p = fillSimPrompt(coverage(board(), refs));
  assert.match(p, /simModel/);
  assert.match(p, /- U1 mcu ESP32-WROOM-32/);
  assert.ok(!p.includes('R1') && !p.includes('C1'), 'modelled parts are not offered');
  assert.match(p, /Keep every existing model/);
});

test('netlistOf: exact deterministic output — comps natural, nets in design order', () => {
  const out = netlistOf(board(), refs, 'Temperature logger');
  assert.equal(out,
    '* Temperature logger — connectivity netlist (basic)\n'
    + '* 3 parts · 2 nets\n'
    + 'comp C1 capacitor 100n 0603 model=EXT_C\n'
    + 'comp R1 resistor 10k 0603 model=EXT_R\n'
    + 'comp U1 mcu ESP32-WROOM-32 MODULE\n'
    + '\n'
    + 'net SIG (HV): R1.2, U1.Pin1\n'
    + 'net VCC (power): R1.1, C1.1\n');
});

test('netlistOf: empty designs still export a header, unknown refs fall back', () => {
  const empty = netlistOf(undefined, new Map(), 'Blank');
  assert.equal(empty, '* Blank — connectivity netlist (basic)\n* 0 parts · 0 nets\n\n');
  const orphan = netlistOf(
    { components: [{ id: 'zz', type: 'ic', name: 'IC3', x: 0, y: 0 }],
      nets: [{ id: 'n', name: '', connections: [{ componentId: 'zz', pinId: 'A1' }] }], wires: [] },
    new Map(), 'Orphan');
  assert.ok(orphan.includes('comp IC3 ic'));        // no refdes → component name
  assert.ok(orphan.includes('net n: IC3.A1'));      // unnamed net → its id
});

test('netlistFilename slugifies the project name', () => {
  assert.equal(netlistFilename('Temperature logger!'), 'temperature-logger.net');
  assert.equal(netlistFilename('  '), 'board.net');
});
