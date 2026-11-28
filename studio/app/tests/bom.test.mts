// P7e BOM unit tests: grouping (designators, quantities, missing-MPN chips,
// natural sort), CSV output + escaping, distributor/alternates URLs and the
// agent hand-off prompt; the designators the BOM groups by.
// Run: node --test studio/app/tests/bom.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import {
  bomGroups, missingGroups, csvOf, csvFilename, CSV_HEADER,
  bomQuery, searchUrl, fixMpnPrompt,
} from '../src/canvas/bom.ts';

const board = (): Design => ({
  components: [
    { id: 'a1', type: 'resistor', name: 'R?', x: 0, y: 0, value: '10k', footprint: '0603', partNumber: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
    { id: 'a2', type: 'resistor', name: 'R?', x: 0, y: 40, value: '10k', footprint: '0603', partNumber: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
    { id: 'a3', type: 'resistor', name: 'R?', x: 0, y: 80, value: '10k', footprint: '0603' },          // same spec, no MPN
    { id: 'b1', type: 'led', name: 'D?', x: 80, y: 0, value: 'red', footprint: '0603', partNumber: 'WP7113GD' },
    { id: 'c1', type: 'mcu', name: 'U?', x: 80, y: 80, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
  ],
  nets: [],
  wires: [],
});

const refs = new Map([
  ['a1', 'R1'], ['a2', 'R2'], ['a3', 'R3'], ['b1', 'D1'], ['c1', 'U1'],
]);

test('groups collapse by type+value+footprint+partNumber, keeping quantities and designators', () => {
  const g = bomGroups(board(), refs);
  assert.equal(g.length, 4);                       // keyed pair + keyed R3 + led + mcu
  assert.deepEqual(g.map((x) => [x.refs.join(' '), x.qty]), [
    ['D1', 1], ['R1 R2', 2], ['R3', 1], ['U1', 1],
  ]);
  const keyed = g.find((x) => x.refs[0] === 'R1')!;
  assert.equal(keyed.missingMpn, false);
  assert.equal(keyed.partNumber, 'RC0603FR-0710KL');
  assert.equal(keyed.manufacturer, 'Yageo');
  const bare = g.filter((x) => x.missingMpn);
  assert.deepEqual(bare.map((x) => x.refs[0]), ['R3', 'U1']);   // never merged with the keyed pair
});

test('designators sort naturally (R2 before R10) and unknown ids fall back to the name', () => {
  const d: Design = { components: [
    { id: 'x', type: 'resistor', name: 'leftover', x: 0, y: 0, value: '1k' },
    { id: 'y', type: 'resistor', name: 'R?', x: 0, y: 10, value: '2k' },
    { id: 'z', type: 'resistor', name: 'R?', x: 0, y: 20, value: '2k' },
  ], nets: [], wires: [] };
  const m = new Map([['y', 'R10'], ['z', 'R2']]);
  const g = bomGroups(d, m);
  const twoK = g.find((x) => x.value === '2k')!;
  assert.deepEqual(twoK.refs, ['R2', 'R10']);
  assert.equal(g.find((x) => x.value === '1k')!.refs[0], 'leftover');   // no refdes → component name
});

test('empty designs produce an empty BOM', () => {
  assert.deepEqual(bomGroups(undefined, new Map()), []);
  assert.deepEqual(bomGroups({ components: [], nets: [], wires: [] }, new Map()), []);
});

test('CSV: stable header, one line per group, quotes only when needed', () => {
  const csv = csvOf(bomGroups(board(), refs));
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], CSV_HEADER);
  assert.equal(lines.length, 5);
  assert.equal(lines[2], 'R1 R2,2,resistor,10k,0603,RC0603FR-0710KL,Yageo');
  assert.equal(lines[1], 'D1,1,led,red,0603,WP7113GD,');
  assert.equal(lines[4], 'U1,1,mcu,ESP32-WROOM-32,MODULE,,');
  assert.ok(csv.endsWith('\n'));
  // a value containing a comma and a quote gets RFC-4180 quoting
  const tricky = csvOf([{ key: 'k', refs: ['R1'], qty: 1, type: 'resistor', value: '10k, 1%', partNumber: 'a"b', missingMpn: false }]);
  assert.equal(tricky.split('\n')[1], 'R1,1,resistor,"10k, 1%",,"a""b",');
});

test('csvFilename slugifies the project name', () => {
  assert.equal(csvFilename('Temperature logger!'), 'temperature-logger-bom.csv');
  assert.equal(csvFilename('  '), 'board-bom.csv');
});

test('bomQuery prefers the part number, else type + value + footprint', () => {
  const g = bomGroups(board(), refs);
  assert.equal(bomQuery(g.find((x) => x.refs[0] === 'R1')!), 'RC0603FR-0710KL');
  assert.equal(bomQuery(g.find((x) => x.refs[0] === 'U1')!), 'mcu ESP32-WROOM-32 MODULE');
  assert.equal(bomQuery(g.find((x) => x.refs[0] === 'R3')!), 'resistor 10k 0603');
});

test('searchUrl encodes the query per distributor', () => {
  assert.equal(searchUrl('lcsc', '10k 0603'), 'https://www.lcsc.com/search?q=10k%200603');
  assert.equal(searchUrl('digikey', 'WP7113GD'), 'https://www.digikey.com/en/products/result?keywords=WP7113GD');
  assert.ok(searchUrl('mouser', 'a b').includes('q=a%20b'));
  assert.ok(searchUrl('findchips', '10k 0603').endsWith('/search/10k%200603'));
});

test('fixMpnPrompt lists only the missing groups and forbids edits elsewhere', () => {
  const p = fixMpnPrompt(bomGroups(board(), refs));
  assert.match(p, /missing MPN/);
  assert.match(p, /resistor 10k 0603 \(R3\)/);
  assert.match(p, /mcu ESP32-WROOM-32 MODULE \(U1\)/);
  assert.ok(!p.includes('R1'), 'keyed groups are not offered for filling');
  assert.match(p, /Keep every existing part number/);
  assert.equal(missingGroups(bomGroups(board(), refs)).length, 2);
});

test('designators: an inductor is L, not a U part, and takes no U number from the controller', () => {
  const comps = [
    { id: 'l', type: 'inductor', name: 'Inductor', x: 0, y: 0 },
    { id: 'u', type: 'mcu', name: 'Arduino Uno', x: 100, y: 0 },
    { id: 'r', type: 'resistor', name: 'Resistor', x: 200, y: 0 },
  ];
  const refs = refdesMap(listComps({ components: comps, nets: [] } as never));
  assert.deepEqual([refs.get('l'), refs.get('u'), refs.get('r')], ['L1', 'U1', 'R1']);
});
