// P28 A-05: the type a quick-add semiconductor is placed with.
// Run: node --test studio/app/tests/devicetype.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deviceTypeFor } from '../src/canvas/devicetype.ts';
import { symbolFor, SYMBOLS } from '../../site/js/viewer/schematic.mjs';
import { footprintFor } from '../src/canvas/footprints.ts';
import { roleOf } from '../src/canvas/solver.ts';
import { PART_TYPES, typeOptions } from '../src/panels/parttypes.ts';

// The quick-add entries of panels/LibraryPanel.tsx for the four device families:
// label, values, footprints, and the type each value is placed with.
const DEVICES: Array<{ label: string; values: Record<string, string>; footprints: string[] }> = [
  { label: 'Diode', values: { '1N4148': 'diode', '1N4007': 'diode', '1N5819': 'diode' }, footprints: ['THT'] },
  { label: 'Transistor', values: { '2N2222': 'npn', BC547: 'npn', '2N3906': 'pnp' }, footprints: ['TO-92'] },
  { label: 'MOSFET', values: { '2N7000': 'nmos', IRLZ44N: 'nmos', BS250: 'pmos' }, footprints: ['TO-92', 'TO-220'] },
  { label: 'Op-amp', values: { LM358: 'opamp', TL072: 'opamp', MCP6002: 'opamp' }, footprints: ['DIP-8'] },
];

// Every part number the plan names for a family (A-01 to A-04), the quick-add
// values among them, with the type each is.
const PLANNED: Record<string, { label: string; values: string[] }> = {
  diode: { label: 'Diode', values: ['1N4148', '1N4007', '1N5819'] },
  npn: { label: 'Transistor', values: ['2N2222', '2N3904', 'BC547', 'BC337'] },
  pnp: { label: 'Transistor', values: ['2N3906', 'BC557', 'BC327'] },
  nmos: { label: 'MOSFET', values: ['2N7000', '2N7002', 'BS170', 'IRLZ44N', 'IRF540'] },
  pmos: { label: 'MOSFET', values: ['BS250', 'IRF9540', 'AO3401'] },
  opamp: { label: 'Op-amp', values: ['LM358', 'LM324', 'TL072', 'TL081', 'MCP6002', 'LM393'] },
};

// The quick-add list as the panel has it, read from its source: the panel is
// a React module, which these tests cannot load.
const PANEL = readFileSync(new URL('../src/panels/LibraryPanel.tsx', import.meta.url), 'utf8');
const quoted = (text: string) => [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);
const QUICK = [...PANEL.matchAll(/^  \{ label: '([^']+)', type: '([^']+)', values: \[([^\]]*)\], footprints: \[([^\]]*)\](?:, packages: \{([^}]*)\})? \},$/gm)]
  .map((m) => ({
    label: m[1], type: m[2], values: quoted(m[3]), footprints: quoted(m[4]),
    // value → the footprint it is picked with, where that is not the first one listed
    packages: Object.fromEntries([...(m[5] || '').matchAll(/'?([\w-]+)'?: '([^']+)'/g)].map((p) => [p[1], p[2]])) as Record<string, string>,
  }));
// What the panel's Place button does with an entry and the chosen value.
const placedType = (q: { label: string; type: string }, value: string) => deviceTypeFor(q.label, value) ?? q.type;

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

test('deviceTypeFor: every planned diode is a diode (P28 A-05.2)', () => {
  assert.deepEqual(PLANNED.diode.values, ['1N4148', '1N4007', '1N5819']);
  for (const value of PLANNED.diode.values) {
    assert.equal(deviceTypeFor('Diode', value), 'diode', value);
    assert.equal(deviceTypeFor('diode', value), 'diode', value);
    assert.equal(deviceTypeFor('', value), 'diode', `${value} alone`);
    assert.equal(deviceTypeFor('generic', value.toLowerCase()), 'diode', `${value} lower case`);
    // With what a parts list adds to the number.
    assert.equal(deviceTypeFor('Diode', `${value} DO-41`), 'diode', value);
    assert.equal(deviceTypeFor('', `${value} diode`), 'diode', value);
  }
  // The Schottky of the three is a diode like the other two, said either way.
  assert.equal(deviceTypeFor('Schottky', '1N5819'), 'diode');
  assert.equal(deviceTypeFor('', '1N5819 Schottky'), 'diode');
  // A diode is never one of the three-legged types.
  for (const value of PLANNED.diode.values) {
    for (const label of ['Transistor', 'MOSFET', 'Op-amp']) assert.notEqual(deviceTypeFor(label, value), 'diode', `${label} ${value}`);
  }
});

test('deviceTypeFor: every planned transistor is an NPN or a PNP, the right one (P28 A-05.2)', () => {
  assert.deepEqual(PLANNED.npn.values, ['2N2222', '2N3904', 'BC547', 'BC337']);
  assert.deepEqual(PLANNED.pnp.values, ['2N3906', 'BC557', 'BC327']);
  for (const type of ['npn', 'pnp']) {
    const other = type === 'npn' ? 'pnp' : 'npn';
    for (const value of PLANNED[type].values) {
      for (const label of ['Transistor', 'transistor', 'TRANSISTOR', 'BJT', 'Switching transistor']) {
        assert.equal(deviceTypeFor(label, value), type, `${label} ${value}`);
        assert.equal(deviceTypeFor(label, value.toLowerCase()), type, `${label} ${value} lower case`);
      }
      assert.equal(deviceTypeFor('', value), type, `${value} alone`);
      assert.equal(deviceTypeFor('generic', value), type, `generic ${value}`);
      assert.equal(deviceTypeFor('Transistor', `${value} TO-92`), type, `${value} with its package`);
      assert.equal(deviceTypeFor(type, value), type, `${type} ${value}`);
      assert.notEqual(deviceTypeFor('Transistor', value), other, `${value} is not a ${other}`);
    }
  }
  // The three the strip offers, by name.
  assert.deepEqual(['2N2222', 'BC547', '2N3906'].map((v) => deviceTypeFor('Transistor', v)), ['npn', 'npn', 'pnp']);
  // A label that states the polarity is believed over the number beside it.
  assert.equal(deviceTypeFor('PNP transistor', '2N2222'), 'pnp');
  assert.equal(deviceTypeFor('NPN transistor', '2N3906'), 'npn');
  // The polarity in words, where the number says nothing.
  assert.equal(deviceTypeFor('Transistor', 'PNP'), 'pnp');
  assert.equal(deviceTypeFor('Transistor', 'NPN'), 'npn');
});

test('deviceTypeFor: every planned MOSFET is N-channel or P-channel, the right one (P28 A-05.2)', () => {
  assert.deepEqual(PLANNED.nmos.values, ['2N7000', '2N7002', 'BS170', 'IRLZ44N', 'IRF540']);
  assert.deepEqual(PLANNED.pmos.values, ['BS250', 'IRF9540', 'AO3401']);
  for (const type of ['nmos', 'pmos']) {
    const other = type === 'nmos' ? 'pmos' : 'nmos';
    for (const value of PLANNED[type].values) {
      for (const label of ['MOSFET', 'mosfet', 'Mosfet', 'Power MOSFET', 'Transistor']) {
        assert.equal(deviceTypeFor(label, value), type, `${label} ${value}`);
        assert.equal(deviceTypeFor(label, value.toLowerCase()), type, `${label} ${value} lower case`);
      }
      assert.equal(deviceTypeFor('', value), type, `${value} alone`);
      assert.equal(deviceTypeFor('generic', value), type, `generic ${value}`);
      assert.equal(deviceTypeFor('MOSFET', `${value} TO-220`), type, `${value} with a package`);
      assert.equal(deviceTypeFor(type, value), type, `${type} ${value}`);
      assert.notEqual(deviceTypeFor('MOSFET', value), other, `${value} is not a ${other}`);
    }
  }
  // The three the strip offers, by name.
  assert.deepEqual(['2N7000', 'IRLZ44N', 'BS250'].map((v) => deviceTypeFor('MOSFET', v)), ['nmos', 'nmos', 'pmos']);
  // IRF9540 holds the letters of IRF540 and is still the P-channel one.
  assert.equal(deviceTypeFor('MOSFET', 'IRF9540'), 'pmos');
  assert.equal(deviceTypeFor('MOSFET', 'IRF540'), 'nmos');
  // The channel in words, where the number says nothing, and a label that states it.
  assert.equal(deviceTypeFor('MOSFET', 'P-channel'), 'pmos');
  assert.equal(deviceTypeFor('MOSFET', 'N-channel'), 'nmos');
  assert.equal(deviceTypeFor('P-channel MOSFET', '2N7000'), 'pmos');
  assert.equal(deviceTypeFor('N-channel MOSFET', 'BS250'), 'nmos');
});

test('deviceTypeFor: every planned op-amp and comparator is an op-amp (P28 A-05.2)', () => {
  assert.deepEqual(PLANNED.opamp.values, ['LM358', 'LM324', 'TL072', 'TL081', 'MCP6002', 'LM393']);
  for (const value of PLANNED.opamp.values) {
    for (const label of ['Op-amp', 'op-amp', 'OP-AMP', 'opamp', 'Opamp', 'comparator', 'Comparator']) {
      assert.equal(deviceTypeFor(label, value), 'opamp', `${label} ${value}`);
      assert.equal(deviceTypeFor(label, value.toLowerCase()), 'opamp', `${label} ${value} lower case`);
    }
    assert.equal(deviceTypeFor('', value), 'opamp', `${value} alone`);
    assert.equal(deviceTypeFor('generic', value), 'opamp', `generic ${value}`);
    assert.equal(deviceTypeFor('IC', `${value}N DIP-8`), 'opamp', `${value} with a suffix and a package`);
  }
  // The three the strip offers.
  assert.deepEqual(['LM358', 'TL072', 'MCP6002'].map((v) => deviceTypeFor('Op-amp', v)), ['opamp', 'opamp', 'opamp']);
  // An LM358 is not the LM35 its number starts with.
  assert.equal(deviceTypeFor('', 'LM358'), 'opamp');
  assert.equal(deviceTypeFor('', 'LM35'), null);
});

test('deviceTypeFor: no planned value is given another family\'s type, and the six types are the only answers', () => {
  const types = Object.keys(PLANNED);
  const seen = new Set<string>();
  for (const [type, { label, values }] of Object.entries(PLANNED)) {
    for (const value of values) {
      assert.equal(deviceTypeFor(label, value), type, `${label} ${value}`);
      // The number alone, under any label that names no part, gives the same type.
      for (const blank of ['', 'generic', 'Part', 'U1', 'Q1', 'X']) {
        const got = deviceTypeFor(blank, value);
        assert.equal(got, type, `"${blank}" ${value}`);
        seen.add(got as string);
      }
      assert.ok(SYMBOLS[type] && symbolFor({ type, name: label, value }) === type, `${type} ${value} draws as ${type}`);
    }
  }
  assert.deepEqual([...seen].sort(), [...types].sort(), 'each of the six types is reached');
  assert.equal(new Set(Object.values(PLANNED).flatMap((p) => p.values)).size, 24, '24 part numbers, none listed twice');
  // Every quick-add value of the four families is one of the planned numbers.
  for (const { values } of DEVICES) {
    for (const [value, type] of Object.entries(values)) assert.ok(PLANNED[type].values.includes(value), `${value} is a planned ${type}`);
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

test('deviceTypeFor: an unknown value keeps the family its label names, and names nothing on its own (P28 A-05.2)', () => {
  const unknown = ['XYZ123', 'ABC-1', '10k', '100nF', 'red', '0', '?', 'custom', 'see datasheet', '9999', 'Q7'];
  // Under a family's label an unknown value is still that family, as its usual member.
  for (const value of unknown) {
    assert.equal(deviceTypeFor('Diode', value), 'diode', `Diode ${value}`);
    assert.equal(deviceTypeFor('Transistor', value), 'npn', `Transistor ${value}`);
    assert.equal(deviceTypeFor('MOSFET', value), 'nmos', `MOSFET ${value}`);
    assert.equal(deviceTypeFor('Op-amp', value), 'opamp', `Op-amp ${value}`);
  }
  // Under a label that says nothing it is no device at all.
  for (const value of [...unknown, '', '   ', 'BAT54', 'NE5532', 'TIP120', 'IRFZ44', 'LM317', 'NE555', 'ATmega328P']) {
    for (const blank of ['', 'generic', 'Part', 'U1']) assert.equal(deviceTypeFor(blank, value), null, `"${blank}" "${value}"`);
  }
  // A number that falls short of a planned one, or runs past an op-amp's, is not it.
  for (const near of ['2N222', '2N390', 'BC54', 'BC55', '2N700', 'BS17', 'BS25', 'IRLZ44', 'AO340', 'LM32', 'LM39', 'TL07', 'TL08', 'MCP600', '1N414', 'LM3580', 'LM3240', 'TL0721', 'TL0810', 'MCP60021', 'LM3930']) {
    assert.equal(deviceTypeFor('', near), null, near);
    assert.equal(deviceTypeFor('generic', near), null, `generic ${near}`);
  }
  // A transistor of a kind the Studio has no symbol for is none of the six.
  assert.equal(deviceTypeFor('Transistor', 'J310 JFET'), null);
  assert.equal(deviceTypeFor('Transistor', 'IGBT'), null);
  assert.equal(deviceTypeFor('JFET', 'J310'), null);
  assert.equal(deviceTypeFor('Phototransistor', ''), null);
  // A value that is not text is no value: the label decides.
  assert.equal(deviceTypeFor('Transistor', 0 as unknown as string), 'npn');
  assert.equal(deviceTypeFor('MOSFET', undefined), 'nmos');
  assert.equal(deviceTypeFor('', null), null);
  assert.equal(deviceTypeFor(null as unknown as string, '2N3906'), 'pnp');
  assert.equal(deviceTypeFor(undefined as unknown as string, undefined), null);
  // The answer never depends on what was asked before.
  assert.equal(deviceTypeFor('MOSFET', 'BS250'), 'pmos');
  assert.equal(deviceTypeFor('MOSFET', 'XYZ123'), 'nmos');
  assert.equal(deviceTypeFor('MOSFET', 'BS250'), 'pmos');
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

test('the quick-add parts that were there before are placed as they were, whatever value is picked (P28 A-05.2)', () => {
  const before: Array<{ label: string; type: string; values: string[]; footprints: string[]; role: string; symbol: string }> = [
    { label: 'Resistor', type: 'resistor', values: ['10k', '4.7k', '1k', '100k', '0'], footprints: ['0603', '0402', '0805', '1206', 'THT'], role: 'resistor', symbol: 'resistor' },
    { label: 'Capacitor', type: 'capacitor', values: ['100nF', '10µF', '1µF', '10nF', '22pF'], footprints: ['0603', '0402', '0805', '1206', 'THT'], role: 'capacitor', symbol: 'capacitor' },
    { label: 'Inductor', type: 'inductor', values: ['10µH', '100µH', '1mH'], footprints: ['0603', '0805', '1206'], role: 'inductor', symbol: 'inductor' },
    { label: 'LED', type: 'led', values: ['red', 'green', 'blue', 'white'], footprints: ['0603', '0805', 'THT'], role: 'led', symbol: 'led' },
    { label: 'Potentiometer', type: 'potentiometer', values: ['10k', '1k', '100k', '50k'], footprints: ['THT', 'Panel'], role: 'potentiometer', symbol: 'dial' },
  ];
  // The panel lists them first, unchanged, in the order they had.
  assert.deepEqual(QUICK.slice(0, before.length), before.map(({ label, type, values, footprints }) => ({ label, type, values, footprints, packages: {} })));
  for (const q of before) {
    for (const value of q.values) {
      assert.equal(deviceTypeFor(q.label, value), null, `${q.label} ${value} is no semiconductor device`);
      assert.equal(placedType(q, value), q.type, `${q.label} ${value} is placed as ${q.type}`);
      // The placed part is what it was to the schematic and to the solver.
      const placed = { id: 'p', type: placedType(q, value), name: q.label, value, x: 0, y: 0 };
      assert.equal(symbolFor(placed), q.symbol, `${q.label} ${value} symbol`);
      assert.equal(roleOf(placed as never), q.role, `${q.label} ${value} role`);
    }
    // A value typed in by hand, even a device's number, does not turn it into a device.
    for (const value of ['', 'XYZ123', '2N2222', 'BS250', 'LM358', '1N4148', 'IRLZ44N']) {
      assert.equal(deviceTypeFor(q.label, value), null, `${q.label} "${value}"`);
      assert.equal(placedType(q, value), q.type, `${q.label} "${value}" is placed as ${q.type}`);
    }
    assert.equal(deviceTypeFor(q.type, q.values[0]), null, `type ${q.type}`);
  }
});

test('the Library panel lists the four device families with these values and footprints, and places each by deviceTypeFor', () => {
  for (const { label, values, footprints } of DEVICES) {
    const row = QUICK.find((q) => q.label === label);
    assert.ok(row, `${label} is in QUICK`);
    assert.deepEqual(row.values, Object.keys(values), `${label} values, in the plan's order`);
    assert.deepEqual(row.footprints, footprints, `${label} footprints`);
    // What Place gives each value, and what a value that named nothing would fall back to: still this family.
    for (const [value, type] of Object.entries(values)) assert.equal(placedType(row, value), type, `${label} ${value}`);
    assert.ok(Object.values(values).includes(deviceTypeFor(row.type, '') as string), `${label} falls back to ${row.type}`);
    assert.ok(Object.values(values).includes(placedType(row, 'XYZ123')), `${label} with an unknown value stays in its family`);
  }
  assert.deepEqual(QUICK.map((q) => q.label), ['Resistor', 'Capacitor', 'Inductor', 'LED', 'Potentiometer', 'Diode', 'Transistor', 'MOSFET', 'Op-amp']);
  assert.equal([...PANEL.matchAll(/\{ label: '/g)].length, QUICK.length, 'every entry of the list was read');
  assert.match(PANEL, /requestPlace\(\{ type: deviceTypeFor\(quick\.label, quickValue\) \?\? quick\.type, name: quick\.label, value: quickValue, footprint: quickFp \}\)/);
  assert.match(PANEL, /^import \{ deviceTypeFor \} from '\.\.\/canvas\/devicetype';$/m, 'the panel uses the tested function');
  assert.match(PANEL, /^export \{ deviceTypeFor \};$/m, 'and exports it too');
});

test('a quick-add value is picked with the package it comes in: an IRLZ44N in TO-220, the small MOSFETs in TO-92', () => {
  // The footprint the card shows once a value is picked (LibraryPanel: openQuick, pickQuickValue).
  const picked = (q: (typeof QUICK)[number], value: string) => q.packages[value] ?? q.footprints[0];
  const mosfet = QUICK.find((q) => q.label === 'MOSFET');
  assert.deepEqual(mosfet.packages, { IRLZ44N: 'TO-220' });
  assert.deepEqual(mosfet.values.map((v) => picked(mosfet, v)), ['TO-92', 'TO-220', 'TO-92']);
  for (const q of QUICK) {
    for (const [value, footprint] of Object.entries(q.packages)) {
      assert.ok(q.values.includes(value), `${q.label}: ${value} is one of its values`);
      assert.ok(q.footprints.includes(footprint), `${q.label}: ${footprint} is one of its footprints`);
      assert.notEqual(footprint, q.footprints[0], `${q.label} ${value}: listed only because it differs from the first`);
    }
    // Every value of every entry is picked with a footprint the entry offers.
    for (const value of q.values) assert.ok(q.footprints.includes(picked(q, value)), `${q.label} ${value}`);
    // No other entry names a package: its footprint stays whatever was chosen.
    if (q.label !== 'MOSFET') assert.deepEqual(q.packages, {}, q.label);
  }
  assert.match(PANEL, /setQuickFp\(q\.packages\?\.\[q\.values\[0\]\] \?\? q\.footprints\[0\]\);/, 'the card opens on the first value\'s package');
  assert.match(PANEL, /if \(quick\?\.packages\) setQuickFp\(quick\.packages\[value\] \?\? quick\.footprints\[0\]\);/, 'picking a value picks its package, only where the entry names packages');
  assert.match(PANEL, /onChange=\{\(e\) => pickQuickValue\(e\.target\.value\)\}/);
});

test('the Inspector offers every type a quick-add part is placed with, and always the type a part has', () => {
  // Every type the strip can place, by any value.
  const placed = new Set(QUICK.flatMap((q) => q.values.map((v) => placedType(q, v))));
  assert.deepEqual([...placed].sort(), ['capacitor', 'diode', 'inductor', 'led', 'nmos', 'npn', 'opamp', 'pmos', 'pnp', 'potentiometer', 'resistor']);
  for (const type of placed) assert.ok(PART_TYPES.includes(type), `${type} is a choice`);
  // The twelve that were there are still there, in the order they had.
  const was = ['generic', 'resistor', 'capacitor', 'inductor', 'led', 'diode', 'transistor', 'ic', 'module', 'connector', 'sensor', 'supply'];
  assert.deepEqual(PART_TYPES.filter((t) => was.includes(t)), was);
  assert.equal(PART_TYPES[0], 'generic');
  assert.equal(new Set(PART_TYPES).size, PART_TYPES.length, 'no type twice');
  assert.deepEqual(PART_TYPES.filter((t) => !was.includes(t)).sort(), ['nmos', 'npn', 'opamp', 'pmos', 'pnp', 'potentiometer']);
  // A listed type adds nothing; a type the list lacks is added once, as stored.
  assert.deepEqual(typeOptions(['npn']), PART_TYPES);
  assert.deepEqual(typeOptions([]), PART_TYPES);
  assert.deepEqual(typeOptions([undefined, null, '']), PART_TYPES);
  assert.deepEqual(typeOptions(['esp32']), [...PART_TYPES, 'esp32']);
  assert.deepEqual(typeOptions(['esp32', 'resistor', 'esp32', 'DHT22']), [...PART_TYPES, 'esp32', 'DHT22']);
  assert.notEqual(typeOptions(['x']), PART_TYPES, 'the list itself is never changed');
  assert.equal(PART_TYPES.includes('x'), false);
  // The Inspector builds its Type field from it.
  const inspector = readFileSync(new URL('../src/panels/Inspector.tsx', import.meta.url), 'utf8');
  assert.match(inspector, /options=\{typeOptions\(comps\.map\(\(c\) => c\.type\)\)\} onCommit=\{commitText\('type'\)\}/);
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
