// P9b solver unit tests: modified-nodal DC operating point over the design's
// nets — canonical circuits (voltage divider, series/parallel mixes, current
// through a bridge leg), SI value parsing, and the honest failure modes
// (unsupported parts named, no ground, singular/floating, conflicting rails).
// Run: node --test studio/app/tests/solver.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  parseValue, parseVolts, roleOf, solveDc, fmtV, fmtA, dioParams, dioCurrent,
} from '../src/canvas/solver.ts';

const refs = new Map<string, string>([
  ['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['r2', 'R2'], ['r3', 'R3'],
  ['led1', 'D1'], ['i1', 'I1'],
]);

const SUPPLY5 = { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 };
const GND = { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 };
const R = (id: string, value: string) => ({ id, type: 'resistor', name: id.toUpperCase(), value, x: 0, y: 0 });

/** 5V ── R1 ── MID ── R2 ── GND  (equal divider) */
const divider = (r1 = '10k', r2 = '10k'): Design => ({
  components: [SUPPLY5, GND, R('r1', r1), R('r2', r2)],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
  ],
});

const voltsOf = (r: any, net: string): number => r.nodes.find((n: any) => n.net === net)?.volts as number;
const ampsOf = (r: any, ref: string): number => r.sources.find((s: any) => s.ref === ref)?.amps as number;

test('parseValue reads SI engineering strings', () => {
  assert.equal(parseValue('10k'), 10_000);
  assert.equal(parseValue('4.7k'), 4_700);
  assert.ok(Math.abs(parseValue('100nF') - 1e-7) < 1e-20, `100nF=${parseValue('100nF')}`);
  assert.ok(Math.abs(parseValue('10µF') - 1e-5) < 1e-18, `10µF=${parseValue('10µF')}`);
  assert.ok(Math.abs(parseValue('10µH') - 1e-5) < 1e-18);
  assert.equal(parseValue('1M'), 1_000_000);
  assert.equal(parseValue('1meg'), 1_000_000);
  assert.ok(Math.abs(parseValue('2.2m') - 2.2e-3) < 1e-18, 'milli ≠ mega stays case-sensitive');
  assert.equal(parseValue('220'), 220);
  assert.equal(parseValue('0'), 0);
  assert.ok(Number.isNaN(parseValue('red')));        // LED colours aren't ohms
  assert.ok(Number.isNaN(parseValue('')));           // empty isn't ohms
  assert.ok(Number.isNaN(parseValue(undefined)));
});

test('parseVolts reads supply labels and values', () => {
  assert.equal(parseVolts('5V'), 5);
  assert.equal(parseVolts('3.3V Supply'), 3.3);
  assert.equal(parseVolts('5V Supply'), 5);
  assert.equal(parseVolts('GND'), null);
});

test('roleOf classifies catalog-style parts (supplies land as generic+name)', () => {
  assert.equal(roleOf({ type: 'generic', name: '5V Supply' }), 'supply');
  assert.equal(roleOf({ type: 'generic', name: '3.3V Supply' }), 'supply');
  assert.equal(roleOf({ type: 'generic', name: 'GND' }), 'ground');
  assert.equal(roleOf({ type: 'resistor', name: 'R1' }), 'resistor');
  assert.equal(roleOf({ type: 'led', name: 'LED' }), 'led');
  assert.equal(roleOf({ type: 'diode', name: 'D2' }), 'diode');
  assert.equal(roleOf({ type: 'generic', name: '1N4148' }), 'diode');   // guessType-style naming
  assert.equal(roleOf({ type: 'generic', name: 'Push Button' }), 'switch');
  assert.equal(roleOf({ type: 'button', name: 'SW1' }), 'switch');
});

test('voltage divider: V(MID) = V(in) · R2/(R1+R2), supply current = V/(R1+R2)', () => {
  const r = solveDc(divider(), refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(voltsOf(r, 'VCC') - 5) / 5 < 1e-6, `VCC=${voltsOf(r, 'VCC')}`);
  assert.ok(Math.abs(voltsOf(r, 'MID') - 2.5) / 2.5 < 1e-6, `MID=${voltsOf(r, 'MID')}`);
  assert.ok(Math.abs(voltsOf(r, 'GND') - 0) < 1e-12, 'ground reads 0 V by construction');
  assert.ok(Math.abs(ampsOf(r, 'V1') - 2.5e-4) / 2.5e-4 < 1e-6, `I(V1)=${ampsOf(r, 'V1')}`);
});

test('3.3V divides into 1k/2k: V(MID) = 2.2 V', () => {
  const d = divider('1k', '2k');
  d.components[0] = { ...SUPPLY5, name: '3.3V Supply', value: '3.3V' };
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(voltsOf(r, 'MID') - 2.2) / 2.2 < 1e-6, `MID=${voltsOf(r, 'MID')}`);
  assert.ok(Math.abs(ampsOf(r, 'V1') - 3.3 / 3000) / (3.3 / 3000) < 1e-6);
});

test('parallel legs: effective resistance drops — V(MID) = 5·10k/(5k+10k) = 3.333 V, source current sums', () => {
  const d = divider('10k', '10k');
  d.components.push(R('r3', '10k'));
  (d.nets![0].connections as any[]).push({ componentId: 'r3', pinId: 'Pin1' });
  (d.nets![1].connections as any[]).push({ componentId: 'r3', pinId: 'Pin2' });   // R3 ∥ R1 → top leg 5 kΩ
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(voltsOf(r, 'MID') - 5 * (10e3 / 15e3)) / (5 * (10e3 / 15e3)) < 1e-6, `MID=${voltsOf(r, 'MID')}`);
  assert.ok(Math.abs(ampsOf(r, 'V1') - 5 / 15e3) / (5 / 15e3) < 1e-6, `I(V1)=${ampsOf(r, 'V1')}`);
});

test('current source into 10k: V = 1mA × 10k = 10 V', () => {
  const d: Design = {
    components: [GND, R('r1', '10k'), { id: 'i1', type: 'current', name: '1mA Source', value: '1mA', x: 0, y: 0 }],
    nets: [
      { id: 'n', name: 'N', connections: [{ componentId: 'i1', pinId: 'P' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(voltsOf(r, 'N') - 10) / 10 < 1e-6, `V(N)=${voltsOf(r, 'N')}`);
});

test('no ground → honest no-ground error, never invented numbers', () => {
  const d = divider();
  d.components = d.components.filter((c) => c.id !== 'g1');
  (d.nets![2].connections as any[]) = d.nets![2].connections.filter((c: any) => c.componentId !== 'g1');
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'no-ground');
  assert.match(r.reason, /ground|0 V reference/i);
});

test('unsupported parts are open at DC — named in warnings, they never veto the parts that solve', () => {
  const d = divider();
  d.components.push({ id: 'q1', type: 'transistor', name: 'Q1', value: '2N2222', x: 0, y: 0 });
  const r = solveDc(d, refs);
  // A part with no DC model stamps nothing and carries no current — the divider
  // still solves, and the warning names exactly what was skipped. Blocking the
  // whole board would black out every part that DOES have numbers (and the
  // MCU's live pin LEDs with it).
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.match(r.warnings.join(' '), /Q1/);
});

test('a floating island (no path to ground) makes the system singular, explained honestly', () => {
  const d = divider();
  d.components.push(R('r3', '1k'));
  d.nets!.push(
    { id: 'fa', name: 'FLOAT_A', connections: [{ componentId: 'r3', pinId: 'Pin1' }] },
    { id: 'fb', name: 'FLOAT_B', connections: [{ componentId: 'r3', pinId: 'Pin2' }] },
  );
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'singular');
  assert.match(r.reason, /float|fight|path to ground/i);
});

test('two supplies fighting over one net is a conflict, not a number', () => {
  const d = divider('10k', '10k');
  d.components.push({ id: 'v2', type: 'generic', name: '3.3V Supply', value: '3.3V', x: 0, y: 0 });
  (d.nets![0].connections as any[]).push({ componentId: 'v2', pinId: 'VCC' });  // 5V and 3.3V on VCC
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'singular');
});

test('a resistor with no value is named, not guessed', () => {
  const d = divider();
  (d.components[2] as any).value = undefined;              // R1 valueless
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /R1/);
  assert.match(r.reason, /readable resistance/i);
});

test('0Ω resistor models as a jumper WITH a warning, never silently', () => {
  const d = divider('0', '10k');
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(r.warnings.some((w) => /R1.*jumper/.test(w)), r.warnings.join());
  assert.ok(Math.abs(voltsOf(r, 'MID') - 5) < 1e-6, 'MID ≈ railed through the jumper');
});

test('empty board and driverless board are honest ' , () => {
  const empty = solveDc({ components: [] }, refs);
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.kind, 'empty');
  const driverless = solveDc({
    components: [GND, R('r1', '1k')],
    nets: [{ id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin1' }] }],
  }, refs);
  assert.equal(driverless.ok, false);
  if (driverless.ok) return;
  assert.equal(driverless.kind, 'empty');    // a resistor to ground drives nothing
});

test('the solve is deterministic — identical inputs, identical bits', () => {
  const a = solveDc(divider(), refs);
  const b = solveDc(divider(), refs);
  assert.deepEqual(a, b);
});

test('fmtV/fmtA format engineering units consistently', () => {
  assert.equal(fmtV(5), '5.0000 V');
  assert.equal(fmtV(0.25), '250.000 mV');
  assert.equal(fmtA(2.5e-4), '250.000 µA');
  assert.equal(fmtA(0), '0 A');
});
