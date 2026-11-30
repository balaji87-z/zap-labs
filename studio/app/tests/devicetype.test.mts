// P28 A-05: the type a quick-add semiconductor is placed with.
// Run: node --test studio/app/tests/devicetype.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deviceTypeFor } from '../src/canvas/devicetype.ts';
import { symbolFor, SYMBOLS } from '../../site/js/viewer/schematic.mjs';
import { footprintFor } from '../src/canvas/footprints.ts';

// The quick-add entries of panels/LibraryPanel.tsx for the four device families:
// label, values, footprints, and the type each value is placed with.
const DEVICES: Array<{ label: string; values: Record<string, string>; footprints: string[] }> = [
  { label: 'Diode', values: { '1N4148': 'diode', '1N4007': 'diode', '1N5819': 'diode' }, footprints: ['THT'] },
  { label: 'Transistor', values: { '2N2222': 'npn', BC547: 'npn', '2N3906': 'pnp' }, footprints: ['TO-92'] },
  { label: 'MOSFET', values: { '2N7000': 'nmos', IRLZ44N: 'nmos', BS250: 'pmos' }, footprints: ['TO-92', 'TO-220'] },
  { label: 'Op-amp', values: { LM358: 'opamp', TL072: 'opamp', MCP6002: 'opamp' }, footprints: ['DIP-8'] },
];

test('deviceTypeFor: every quick-add value of a diode, transistor, MOSFET and op-amp gets its type (P28 A-05)', () => {
  for (const { label, values } of DEVICES) {
    for (const [value, type] of Object.entries(values)) {
      assert.equal(deviceTypeFor(label, value), type, `${label} ${value}`);
      // However the label and the value are written.
      assert.equal(deviceTypeFor(label.toUpperCase(), value.toLowerCase()), type, `${label} ${value}, other case`);
      assert.equal(deviceTypeFor(` ${label} `, ` ${value} `), type, `${label} ${value}, padded`);
      // The value alone says as much, under a label that says nothing.
      for (const blank of ['', 'generic', 'Part', 'U1']) assert.equal(deviceTypeFor(blank, value), type, `"${blank}" ${value}`);
      // The part as the Library panel places it draws as the symbol of its type.
      const placed = { type, name: label, value };
      assert.equal(symbolFor(placed), type, JSON.stringify(placed));
      assert.ok(SYMBOLS[type], type);
    }
  }
});

test('deviceTypeFor: a label alone gives the family\'s usual member, and a value of another family wins over a bare label', () => {
  assert.equal(deviceTypeFor('Diode', ''), 'diode');
  assert.equal(deviceTypeFor('Transistor', ''), 'npn');
  assert.equal(deviceTypeFor('MOSFET', ''), 'nmos');
  assert.equal(deviceTypeFor('Op-amp', ''), 'opamp');
  assert.equal(deviceTypeFor('Diode'), 'diode');
  assert.equal(deviceTypeFor('MOSFET', null), 'nmos');
  // Labels a design may carry instead.
  assert.equal(deviceTypeFor('opamp', 'LM324'), 'opamp');
  assert.equal(deviceTypeFor('comparator', 'LM393'), 'opamp');
  assert.equal(deviceTypeFor('npn', ''), 'npn');
  assert.equal(deviceTypeFor('pnp', 'BC557'), 'pnp');
  assert.equal(deviceTypeFor('pmos', ''), 'pmos');
  assert.equal(deviceTypeFor('Zener', '5.1 V'), 'diode');
  // A part typed transistor that is a MOSFET is one.
  assert.equal(deviceTypeFor('Transistor', 'IRLZ44N'), 'nmos');
  assert.equal(deviceTypeFor('Transistor', 'BS250'), 'pmos');
  assert.equal(deviceTypeFor('MOSFET', 'P-channel'), 'pmos');
});

test('deviceTypeFor: null for a part that is none of the six', () => {
  // The other quick-add entries keep the type they are listed with.
  for (const [label, value] of [
    ['Resistor', '10k'], ['Resistor', '0'], ['Capacitor', '100nF'], ['Capacitor', '10µF'], ['Inductor', '10µH'],
    ['LED', 'red'], ['LED', 'white'], ['Potentiometer', '10k'],
  ]) assert.equal(deviceTypeFor(label, value), null, `${label} ${value}`);
  // A label that names another part is not overruled by a device's number in the value.
  assert.equal(deviceTypeFor('Resistor', 'LM358'), null);
  assert.equal(deviceTypeFor('LED', '1N4148'), null);
  assert.equal(deviceTypeFor('Arduino Uno', '2N2222'), null);
  // Nothing said, or a number that only looks like one of them.
  for (const [label, value] of [['', ''], ['generic', ''], ['Part', '10k'], ['', '2N222'], ['', 'LM35'], ['', 'BC54'], ['', 'NE555'], ['JFET', 'J310']]) {
    assert.equal(deviceTypeFor(label, value), null, `"${label}" "${value}"`);
  }
  assert.equal(deviceTypeFor(undefined as unknown as string, undefined), null);
});

test('the Library panel lists the four device families with these values and footprints, and places each by deviceTypeFor', () => {
  const src = readFileSync(new URL('../src/panels/LibraryPanel.tsx', import.meta.url), 'utf8');
  const list = (text: string) => [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);
  for (const { label, values, footprints } of DEVICES) {
    const row = new RegExp(`\\{ label: '${label}', type: '([^']+)', values: \\[([^\\]]*)\\], footprints: \\[([^\\]]*)\\] \\}`).exec(src);
    assert.ok(row, `${label} is in QUICK`);
    assert.deepEqual(list(row[2]), Object.keys(values), `${label} values, in the plan's order`);
    assert.deepEqual(list(row[3]), footprints, `${label} footprints`);
    // The entry's own type is what a value that named nothing would fall back to: still this family.
    assert.ok(Object.values(values).includes(deviceTypeFor(row[1], '') as string), `${label} falls back to ${row[1]}`);
  }
  // The five entries that were there keep their place, type, values and footprints.
  assert.match(src, /\{ label: 'Resistor', type: 'resistor', values: \['10k', '4\.7k', '1k', '100k', '0'\], footprints: \['0603', '0402', '0805', '1206', 'THT'\] \},\n  \{ label: 'Capacitor', type: 'capacitor'/);
  assert.match(src, /\{ label: 'Inductor', type: 'inductor', values: \['10µH', '100µH', '1mH'\], footprints: \['0603', '0805', '1206'\] \}/);
  assert.match(src, /\{ label: 'LED', type: 'led', values: \['red', 'green', 'blue', 'white'\], footprints: \['0603', '0805', 'THT'\] \}/);
  assert.match(src, /\{ label: 'Potentiometer', type: 'potentiometer', values: \['10k', '1k', '100k', '50k'\], footprints: \['THT', 'Panel'\] \}/);
  assert.deepEqual([...src.matchAll(/^  \{ label: '([^']+)', type:/gm)].map((m) => m[1]), ['Resistor', 'Capacitor', 'Inductor', 'LED', 'Potentiometer', 'Diode', 'Transistor', 'MOSFET', 'Op-amp']);
  assert.match(src, /requestPlace\(\{ type: deviceTypeFor\(quick\.label, quickValue\) \?\? quick\.type, name: quick\.label, value: quickValue, footprint: quickFp \}\)/);
  assert.match(src, /^export \{ deviceTypeFor \};$/m, 'the panel exports it too');
});

test('a placed quick-add device gets a pad for every pin its symbol has, with any footprint offered', () => {
  for (const { label, values, footprints } of DEVICES) {
    for (const [value, type] of Object.entries(values)) {
      for (const footprint of footprints) {
        const part = { id: 'q', type, name: label, value, footprint, x: 0, y: 0 };
        const pins = Object.keys(SYMBOLS[type].pins);
        const choice = footprintFor(part as never, pins);
        assert.ok(choice.fp, `${label} ${value} ${footprint}: a land pattern`);
        assert.deepEqual([...choice.pinPad.keys()].sort(), [...pins].sort(), `${label} ${value} ${footprint}: every pin on a pad`);
        assert.equal(new Set(choice.pinPad.values()).size, pins.length, `${label} ${value} ${footprint}: no two pins on one pad`);
      }
    }
  }
});
