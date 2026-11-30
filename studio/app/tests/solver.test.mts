// P9b solver unit tests: modified-nodal DC operating point over the design's
// nets — canonical circuits (voltage divider, series/parallel mixes, current
// through a bridge leg), SI value parsing, and the honest failure modes
// (unsupported parts named, no ground, singular/floating, conflicting rails).
// Run: node --test studio/app/tests/solver.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  parseValue, parseVolts, roleOf, solveDc, solveTransient, solveAc, fmtV, fmtA, dioParams, dioCurrent,
} from '../src/canvas/solver.ts';
import { symbolFor } from '../../site/js/viewer/schematic.mjs';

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

// ── P28 A-07: roles for the transistor, the MOSFET and the op-amp ───────────

// Every part number the plan names (A-02 to A-04), with its role.
const DEVICES: Record<'bjt' | 'mosfet' | 'opamp', string[]> = {
  bjt: ['2N2222', '2N3904', 'BC547', 'BC337', '2N3906', 'BC557', 'BC327'],
  mosfet: ['2N7000', '2N7002', 'BS170', 'IRLZ44N', 'IRF540', 'BS250', 'IRF9540', 'AO3401'],
  opamp: ['LM358', 'LM324', 'TL072', 'TL081', 'MCP6002', 'LM393'],
};
const DEVICE_TYPES: Record<'bjt' | 'mosfet' | 'opamp', string[]> = {
  bjt: ['npn', 'pnp', 'bjt', 'transistor'],
  mosfet: ['nmos', 'pmos', 'mosfet'],
  opamp: ['opamp', 'op-amp', 'comparator'],
};
const DEVICE_SYMBOLS: Record<string, string> = { npn: 'bjt', pnp: 'bjt', nmos: 'mosfet', pmos: 'mosfet', opamp: 'opamp' };

test('roleOf knows a transistor, a MOSFET and an op-amp by type', () => {
  for (const [role, types] of Object.entries(DEVICE_TYPES)) {
    for (const type of types) {
      assert.equal(roleOf({ type, name: 'X1' }), role, type);
      assert.equal(roleOf({ type: type.toUpperCase(), name: '' }), role, `${type} in capitals`);
    }
  }
});

test('roleOf knows each planned part by its number, in the name or in the value', () => {
  for (const [role, parts] of Object.entries(DEVICES)) {
    for (const part of parts) {
      assert.equal(roleOf({ type: 'generic', name: part }), role, `${part} as a name`);
      assert.equal(roleOf({ type: 'generic', name: `${part.toLowerCase()} stage` }), role, `${part} in a longer name`);
      assert.equal(roleOf({ type: '', name: part }), role, `${part} with no type`);
      // As the quick-add places it: the family as the type, the number as the value.
      const family = role === 'bjt' ? 'transistor' : role;
      assert.equal(roleOf({ type: family, name: 'Part', value: part }), role, `${part} as a value`);
    }
  }
});

test('a transistor that is a MOSFET by its number is one, as the schematic draws it', () => {
  assert.equal(roleOf({ type: 'transistor', name: 'Q1', value: '2N7000' }), 'mosfet');
  assert.equal(roleOf({ type: 'transistor', name: 'BS250' }), 'mosfet');
  assert.equal(roleOf({ type: 'transistor', name: 'Q1' }), 'bjt', 'no hint: a bipolar transistor');
  assert.equal(roleOf({ type: 'mosfet', name: 'M1' }), 'mosfet');
});

test('the role of a part is the symbol it is drawn as', () => {
  const parts = [
    ...Object.values(DEVICE_TYPES).flat().map((type) => ({ type, name: 'X1' })),
    ...Object.values(DEVICES).flat().flatMap((part) => [{ type: 'generic', name: part }, { type: 'transistor', name: 'X1', value: part }]),
    { type: 'generic', name: 'JFET J310' }, { type: 'transistor', name: 'IGBT' }, { type: 'generic', name: 'Digital comparator' },
    { type: 'generic', name: 'LM35' }, { type: 'generic', name: 'LM3580' }, { type: 'generic', name: 'Buzzer' },
  ];
  for (const part of parts) {
    const role = roleOf(part);
    const drawn = DEVICE_SYMBOLS[symbolFor(part)];
    assert.equal(role === 'bjt' || role === 'mosfet' || role === 'opamp' ? role : undefined, drawn, JSON.stringify(part));
  }
});

test('a type that says transistor, MOSFET or op-amp beats a word in the name', () => {
  assert.equal(roleOf({ type: 'npn', name: 'Q1 low-side switch' }), 'bjt');
  assert.equal(roleOf({ type: 'nmos', name: 'Load switch' }), 'mosfet');
  assert.equal(roleOf({ type: 'pmos', name: 'Battery switch' }), 'mosfet');
  assert.equal(roleOf({ type: 'opamp', name: 'Rail-to-rail op-amp' }), 'opamp');
  assert.equal(roleOf({ type: 'opamp', name: 'Single supply buffer' }), 'opamp');
  assert.equal(roleOf({ type: 'comparator', name: 'Pot threshold' }), 'opamp');
  assert.equal(roleOf({ type: 'transistor', name: 'Diode-connected', value: 'BC547' }), 'bjt');
  // By its number alone, the part is one ahead of the word "switch" only.
  assert.equal(roleOf({ type: 'generic', name: '2N7000 switch' }), 'mosfet');
  assert.equal(roleOf({ type: 'generic', name: 'BC547 button driver' }), 'bjt');
});

test('the parts that had a role keep it', () => {
  assert.equal(roleOf({ type: 'button', name: 'BC547 test button' }), 'switch', 'a part typed as a button is one');
  assert.equal(roleOf({ type: 'switch', name: 'Comparator select' }), 'switch');
  assert.equal(roleOf({ type: 'generic', name: 'Push Button' }), 'switch');
  assert.equal(roleOf({ type: 'generic', name: 'Slide switch' }), 'switch');
  assert.equal(roleOf({ type: 'resistor', name: 'LM358 feedback', value: '10k' }), 'resistor');
  assert.equal(roleOf({ type: 'resistor', name: 'R1', value: '2N2222' }), 'resistor');
  assert.equal(roleOf({ type: 'led', name: 'BC547 indicator' }), 'led');
  assert.equal(roleOf({ type: 'capacitor', name: 'TL072 bypass' }), 'capacitor');
  assert.equal(roleOf({ type: 'diode', name: 'D1', value: '1N4148' }), 'diode');
  assert.equal(roleOf({ type: 'generic', name: '1N4148' }), 'diode');
  assert.equal(roleOf({ type: 'module', name: 'Arduino Uno' }), 'mcu');
  assert.equal(roleOf({ type: 'generic', name: 'ESP32 Dev Board' }), 'mcu');
  assert.equal(roleOf({ type: 'generic', name: '5V Supply' }), 'supply');
  assert.equal(roleOf({ type: 'generic', name: 'GND' }), 'ground');
  assert.equal(roleOf({ type: 'generic', name: 'VCC' }), 'rail');
});

test('a part that only looks like one of them has no role', () => {
  for (const part of [
    { type: 'generic', name: 'Buzzer' }, { type: 'generic', name: 'LM35' }, { type: 'generic', name: 'LM3580' },
    { type: 'generic', name: '2N222' }, { type: 'generic', name: 'NE555' }, { type: 'generic', name: 'JFET J310' },
    { type: 'transistor', name: 'IGBT' }, { type: 'generic', name: 'Digital comparator' }, { type: 'generic', name: 'Part', value: '2N2222' },
  ]) assert.equal(roleOf(part), 'unsupported', JSON.stringify(part));
});

// A divider with one more part across its three nets, typed as itself or as a
// part the solver has never heard of.
const withPart = (part: { type: string; name: string; value?: string }, pins: string[], source = SUPPLY5): Design => {
  const nets = ['vcc', 'mid', 'gnd', 'vcc', 'gnd'];
  const d: Design = {
    components: [source, GND, R('r1', '10k'), R('r2', '10k'), { id: 'c1', type: 'capacitor', name: 'C1', value: '100nF', x: 0, y: 0 }, { id: 'x1', x: 0, y: 0, ...part }],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  pins.forEach((pinId, i) => d.nets.find((n) => n.id === nets[i])!.connections.push({ componentId: 'x1', pinId }));
  return d;
};
const WIRED: Array<{ role: string; part: { type: string; name: string; value?: string }; pins: string[] }> = [
  { role: 'bjt', part: { type: 'npn', name: 'Transistor', value: '2N2222' }, pins: ['C', 'B', 'E'] },
  { role: 'bjt', part: { type: 'generic', name: 'BC557' }, pins: ['E', 'B', 'C'] },
  { role: 'mosfet', part: { type: 'nmos', name: 'MOSFET', value: '2N7000' }, pins: ['D', 'G', 'S'] },
  { role: 'mosfet', part: { type: 'generic', name: 'BS250' }, pins: ['S', 'G', 'D'] },
  { role: 'opamp', part: { type: 'opamp', name: 'Op-amp', value: 'LM358' }, pins: ['IN+', 'OUT', 'IN-', 'V+', 'V-'] },
  { role: 'opamp', part: { type: 'generic', name: 'LM393' }, pins: ['IN+', 'OUT', 'IN-', 'V+', 'V-'] },
];
const UNKNOWN = { type: 'widget', name: 'Widget' };
const xRefs = new Map([...refs, ['c1', 'C1'], ['x1', 'X1']]);
// The one place the two results may differ: how the warning describes the part.
const sameBut = (result: unknown, part: { type: string; name: string }) => JSON.parse(
  JSON.stringify(result).replaceAll(`X1 · ${part.name} (${part.type})`, 'X1 · Widget (widget)'),
);

test('an op-amp is open at DC and named, exactly as a part with no model is', () => {
  // A transistor and a MOSFET have a DC model (A-08 and A-09,
  // solver-p28-bjt.test.mts and solver-p28-mosfet.test.mts).
  for (const { role, part } of WIRED) assert.equal(roleOf(part), role);
  for (const { part, pins } of WIRED.filter((w) => w.role === 'opamp')) {
    const r = solveDc(withPart(part, pins), xRefs);
    assert.equal(r.ok, true, part.name);
    if (!r.ok) return;
    assert.ok(Math.abs(voltsOf(r, 'MID') - 2.5) < 1e-6, `${part.name}: the divider is not loaded`);
    assert.ok(r.warnings.some((w) => /no DC behaviour yet/.test(w) && w.includes(`X1 · ${part.name} (${part.type})`)), `${part.name} is named`);
    assert.deepEqual(sameBut(r, part), JSON.parse(JSON.stringify(solveDc(withPart(UNKNOWN, pins), xRefs))), part.name);
  }
});

test('they are open in a transient too, exactly as a part with no model is', () => {
  const opts = { stop: 0.002, dt: 0.0001 };
  for (const { part, pins } of WIRED) {
    const r = solveTransient(withPart(part, pins), xRefs, opts);
    assert.equal(r.ok, true, part.name);
    if (!r.ok) return;
    assert.ok(r.warnings.some((w) => /no model yet/.test(w) && w.includes(`X1 · ${part.name} (${part.type})`)), `${part.name} is named`);
    assert.deepEqual(sameBut(r, part), JSON.parse(JSON.stringify(solveTransient(withPart(UNKNOWN, pins), xRefs, opts))), part.name);
  }
});

test('they are open in an AC sweep too, exactly as a part with no model is', () => {
  const sine = { id: 'v1', type: 'supply', name: 'AC source', value: 'sine 1 1000', x: 0, y: 0 };
  const opts = { probe: 'mid', source: 'v1', fStart: 10, fStop: 1e4, perDecade: 5 };
  for (const { part, pins } of WIRED) {
    const r = solveAc(withPart(part, pins, sine), xRefs, opts);
    assert.equal(r.ok, true, part.name);
    if (!r.ok) return;
    assert.ok(r.warnings.some((w) => /no model yet/.test(w) && w.includes(`X1 · ${part.name} (${part.type})`)), `${part.name} is named`);
    assert.deepEqual(sameBut(r, part), JSON.parse(JSON.stringify(solveAc(withPart(UNKNOWN, pins, sine), xRefs, opts))), part.name);
  }
});
