// P28 A-06.1: model parameters of a bipolar transistor.
// Run: node --test studio/app/tests/devices.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { bjtParams, GENERIC_BJT_NOTE } from '../src/canvas/devices.ts';
import { symbolFor } from '../../site/js/viewer/schematic.mjs';

// The seven transistors the roadmap names (A-06), with the polarity of each.
const NPN = ['2N2222', '2N3904', 'BC547', 'BC337'];
const PNP = ['2N3906', 'BC557', 'BC327'];
const PARTS: Array<[string, 1 | -1]> = [
  ...NPN.map((part): [string, 1 | -1] => [part, 1]),
  ...PNP.map((part): [string, 1 | -1] => [part, -1]),
];

// The figures the roadmap sets for a transistor it does not know.
const GENERIC = { is: 1e-14, bf: 100, icMax: 0.2 };
const figures = (p: { is: number; bf: number; icMax: number }) => ({ is: p.is, bf: p.bf, icMax: p.icMax });

test('every NPN part is polarity 1 and every PNP part is polarity −1', () => {
  for (const part of NPN) assert.equal(bjtParams(part, '').p.polarity, 1, part);
  for (const part of PNP) assert.equal(bjtParams(part, '').p.polarity, -1, part);
});

test('a part is found in any case, with a suffix, and by its name when the value is empty', () => {
  for (const [part, polarity] of PARTS) {
    for (const value of [part.toLowerCase(), `${part}A`, `${part}-25`, ` ${part} TO-92 `]) {
      assert.equal(bjtParams(value, 'Q1').p.polarity, polarity, value);
    }
    for (const value of ['', undefined, null]) {
      assert.equal(bjtParams(value, `${part} driver`).p.polarity, polarity, `${part} by name`);
    }
  }
});

test('a part number in the value beats one in the name', () => {
  assert.equal(bjtParams('2N3904', 'was a 2N3906').p.polarity, 1);
  assert.equal(bjtParams('BC557', 'BC547 pair').p.polarity, -1);
  assert.equal(bjtParams('BC327', 'NPN switch').p.polarity, -1, 'a part number beats a word');
});

test('a part is modelled with the polarity the schematic draws it with', () => {
  for (const [part, polarity] of PARTS) {
    const symbol = polarity === 1 ? 'npn' : 'pnp';
    assert.equal(symbolFor({ type: 'transistor', name: 'Q1', value: part }), symbol, `${part} as a value`);
    assert.equal(symbolFor({ type: 'generic', name: part }), symbol, `${part} as a name`);
  }
});

// No datasheet figure is in the table, so no named part may pass for one
// modelled from its datasheet: each takes the generic figures and says so.
// A part that gets its own row of cited figures returns them with no note.
test('a named part with no datasheet figures takes the generic ones and its note names it', () => {
  for (const [part] of PARTS) {
    const { p, note } = bjtParams(part, 'Q1');
    assert.deepEqual(figures(p), GENERIC, part);
    assert.ok(p.br > 0 && Number.isFinite(p.br), `${part}: a reverse gain the model can divide by`);
    assert.equal(note, `the ${part}'s datasheet figures are not in the model — ${GENERIC_BJT_NOTE}`);
  }
});

test('an unknown value is the generic transistor, with the roadmap\'s note', () => {
  assert.equal(GENERIC_BJT_NOTE, 'modelled as a generic small-signal transistor (β 100)');
  for (const value of ['', undefined, null, 'NPN', 'TIP31', '2N5551', '10k', 'transistor']) {
    const { p, note } = bjtParams(value, 'Q1');
    assert.deepEqual(figures(p), GENERIC, String(value));
    assert.equal(p.polarity, 1, `${value}: an NPN unless it says otherwise`);
    assert.ok(p.br > 0 && Number.isFinite(p.br), String(value));
    assert.equal(note, GENERIC_BJT_NOTE, String(value));
  }
});

test('an unknown transistor is a PNP when its value or its name says so', () => {
  for (const [value, name] of [['PNP', 'Q1'], ['', 'PNP transistor'], ['2N5401 pnp', 'Q1'], [undefined, 'High-side pnp']] as const) {
    const { p, note } = bjtParams(value, name);
    assert.equal(p.polarity, -1, `${value} / ${name}`);
    assert.deepEqual(figures(p), GENERIC);
    assert.equal(note, GENERIC_BJT_NOTE);
  }
});

test('each call returns parameters of its own', () => {
  const first = bjtParams('BC547', '').p;
  first.bf = 1;
  assert.equal(bjtParams('BC547', '').p.bf, 100);
});
