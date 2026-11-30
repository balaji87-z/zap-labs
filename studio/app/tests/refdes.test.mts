// Reference designators on a board: numbered by letter in board order, a
// transistor and a MOSFET under Q.
// Run: node --test studio/app/tests/refdes.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { refdesMap } from '../src/canvas/model.ts';
import type { CComp } from '../src/canvas/model.ts';

const row = (parts: Array<Pick<CComp, 'id' | 'type' | 'name'> & { value?: string }>): CComp[] => parts.map((p, i) => ({ x: 100 * i, y: 0, ...p }));
const refs = (comps: CComp[]) => Object.fromEntries(refdesMap(comps));

test('transistors and MOSFETs are numbered Q, apart from the U parts beside them', () => {
  assert.deepEqual(refs(row([
    { id: 'a', type: 'module', name: 'Arduino Uno' },
    { id: 'b', type: 'npn', name: 'Transistor', value: '2N2222' },
    { id: 'c', type: 'opamp', name: 'Op-amp', value: 'LM358' },
    { id: 'd', type: 'nmos', name: 'MOSFET', value: '2N7000' },
    { id: 'e', type: 'resistor', name: 'Resistor', value: '220' },
    { id: 'f', type: 'generic', name: 'GND' },
  ])), { a: 'U1', b: 'Q1', c: 'U2', d: 'Q2', e: 'R1', f: 'GND' });
});

test('a part known as a transistor by its name alone is a Q too', () => {
  assert.deepEqual(refs(row([
    { id: 'a', type: 'ic', name: 'Transistor' },
    { id: 'b', type: 'ic', name: 'NE555' },
    { id: 'c', type: 'generic', name: 'BS170' },
  ])), { a: 'Q1', b: 'U1', c: 'Q2' });
});

test('the numbers follow the board, top to bottom and then left to right', () => {
  const comps: CComp[] = [
    { id: 'low', type: 'pnp', name: 'Transistor', x: 0, y: 200 },
    { id: 'right', type: 'npn', name: 'Transistor', x: 300, y: 0 },
    { id: 'left', type: 'pmos', name: 'MOSFET', x: 0, y: 0 },
  ];
  assert.deepEqual(refs(comps), { left: 'Q1', right: 'Q2', low: 'Q3' });
});
