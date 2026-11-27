// P11 tests: the §2 PartDef schema (resistor bands from the value, part kinds)
// and the §3.15 breadboard art (geometry, deterministic placement, strands).
// Run: node --test studio/app/tests/partdefs.test.mts studio/app/tests/breadart.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { resistorBands, parseOhms, kindOf, ledDomeColor } from '../src/canvas/partdefs.ts';
import { breadGeo, placeParts, strandPath, strandColor } from '../src/canvas/breadart.ts';

test('resistor bands: the physical 4-band code from the value', () => {
  assert.deepEqual(resistorBands('330'), ['#E08A2E', '#E08A2E', '#7A4A21', '#C9A227'], '330 → orange-orange-brown-gold');
  assert.deepEqual(resistorBands('150'), ['#7A4A21', '#5A8A3C', '#7A4A21', '#C9A227'], '150 → brown-green-brown-gold');
  assert.deepEqual(resistorBands('1k'), ['#7A4A21', '#2B2420', '#C2410C', '#C9A227'], '1k → brown-black-red-gold');
  assert.deepEqual(resistorBands('4.7k'), ['#E8C23A', '#7A5AC2', '#C2410C', '#C9A227'], '4.7k → yellow-violet-red-gold');
  assert.deepEqual(resistorBands('10k'), ['#7A4A21', '#2B2420', '#E08A2E', '#C9A227'], '10k → brown-black-orange-gold');
  assert.deepEqual(resistorBands('22'), ['#C2410C', '#C2410C', '#2B2420', '#C9A227'], '22 → red-red-black-gold');
  assert.deepEqual(resistorBands('4.7'), ['#E8C23A', '#7A5AC2', '#C9A227', '#C9A227'], '4.7 → ×0.1 gold multiplier');
  assert.equal(resistorBands(''), null, 'no value → no code');
  assert.equal(resistorBands('abc'), null, 'junk → no invented code');
  assert.equal(resistorBands('0'), null, '0 Ω jumper → no code');
});

test('parseOhms: SI prefixes case-sensitive exactly like the solver', () => {
  assert.equal(parseOhms('330'), 330);
  assert.equal(parseOhms('1k'), 1000);
  assert.equal(parseOhms('4.7K'), 4700);
  assert.equal(parseOhms('10M'), 1e7);
  assert.equal(parseOhms('10m'), 0.01, '`m` milli (the solver’s rule)');
  assert.equal(parseOhms('100R'), 100);
  assert.ok(Number.isNaN(parseOhms('junk')));
});

test('part kinds: the §2 schema maps catalog parts to breadboard art', () => {
  assert.equal(kindOf({ type: 'resistor', name: 'R1', value: '330' }), 'resistor');
  assert.equal(kindOf({ type: 'led', name: 'LED', value: 'red' }), 'led');
  assert.equal(kindOf({ type: 'button', name: 'Start Button', value: '' }), 'button');
  assert.equal(kindOf({ type: 'generic', name: '5V Supply', value: '5V' }), 'supply');
  assert.equal(kindOf({ type: 'generic', name: 'GND' }), 'gnd');
  assert.equal(kindOf({ type: 'capacitor', name: 'C1', value: '10µF' }), 'electrolytic');
  assert.equal(kindOf({ type: 'capacitor', name: 'C2', value: '10uF' }), 'electrolytic');
  assert.equal(kindOf({ type: 'capacitor', name: 'C3', value: '100nF' }), 'ceramic');
  assert.equal(kindOf({ type: 'capacitor', name: 'C4', value: '22pF' }), 'ceramic');
  assert.equal(kindOf({ type: 'sensor', name: 'DHT22' }), 'ic');
  assert.equal(kindOf({ type: 'generic', name: 'Mystery Part' }), 'body');
});

test('led dome colour from the §3.2 table, red default', () => {
  assert.equal(ledDomeColor('red', 'LED'), '#E8483B');
  assert.equal(ledDomeColor('green', 'LED'), '#2EEA4F');
  assert.equal(ledDomeColor(undefined, 'Blue LED'), '#2F7BFF');
  assert.equal(ledDomeColor('magenta', 'LED'), '#E8483B', 'unknown → red');
});

test('breadboard geometry: rails outside the rows, the channel between e and f', () => {
  const g = breadGeo(12);
  assert.equal(g.pitch, 10);
  assert.deepEqual(g.rowsTop, [0, 10, 20, 30, 40]);
  assert.deepEqual(g.rowsBottom, [60, 70, 80, 90, 100]);
  assert.equal(g.railTopY, -25);
  assert.equal(g.railBottomY, 115);
  assert.ok(g.boardW > 11 * 10, 'the board spans all 12 columns');
});

test('breadboard substrate: the board box contains every hole and both rails, evenly', () => {
  for (const cols of [10, 12, 30]) {
    const g = breadGeo(cols);
    const firstX = g.originX;
    const lastX = g.originX + (cols - 1) * g.pitch;
    const left = firstX - g.boardX;
    const right = g.boardX + g.boardW - lastX;
    assert.ok(left > g.pitch && Math.abs(left - right) < 1e-9, `${cols} cols: equal side margins (${left} / ${right})`);
    assert.ok(g.boardY < g.railTopY - g.pitch / 2, 'the + rail sits on the board');
    // BreadStage draws the column numbers in 5.5 px type on a baseline 6 above the + rail.
    assert.ok(g.boardY <= g.railTopY - 6 - 5.5, 'the column numbers sit on the board, not across its top edge');
    assert.ok(g.boardY + g.boardH > g.railBottomY + g.pitch / 2, 'the − rail sits on the board');
    assert.ok(g.boardY < g.rowsTop[0] && g.boardY + g.boardH > g.rowsBottom[4], 'all ten rows sit on the board');
  }
});

test('placement: deterministic — 2-pin parts straddle the channel, rails tag supply/gnd', () => {
  const comps = [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V' },
    { id: 'g1', type: 'generic', name: 'GND' },
    { id: 'r1', type: 'resistor', name: 'R1', value: '150' },
    { id: 'sw1', type: 'button', name: 'Start Button', value: '' },
    { id: 'led1', type: 'led', name: 'LED', value: 'red' },
  ];
  const pins = new Map([
    ['r1', ['Pin1', 'Pin2']],
    ['sw1', ['Pin1', 'Pin2']],
    ['led1', ['Anode', 'Cathode']],
    ['v1', ['VCC']],
    ['g1', ['GND']],
  ]);
  const places = placeParts(comps, kindOf, pins);
  const byId = new Map(places.map((p) => [p.id, p]));
  assert.equal(places.length, 5, 'every part placed');
  const r1 = byId.get('r1')!;
  assert.equal(r1.kind, 'resistor');
  assert.equal(r1.pinHoles.Pin1.y, 40, 'R1 pin 1 in row e');
  assert.equal(r1.pinHoles.Pin2.y, 60, 'R1 pin 2 in row f — straddling the channel');
  assert.equal(r1.pinHoles.Pin1.x, r1.pinHoles.Pin2.x, 'same column');
  const sw1 = byId.get('sw1')!;
  assert.equal(sw1.pinHoles.Pin1.x, r1.pinHoles.Pin1.x + 10, 'the button takes the NEXT column');
  const led1 = byId.get('led1')!;
  assert.equal(led1.pinHoles.Anode.x, sw1.pinHoles.Pin1.x + 10, 'the LED the column after that');
  const v1 = byId.get('v1')!;
  assert.equal(v1.kind, 'supply');
  assert.equal(v1.y, -25, 'the supply tags the + rail');
  const g1 = byId.get('g1')!;
  assert.equal(g1.y, 115, 'ground tags the − rail');
});

test('placement order stability: the same design always places the same way', () => {
  const comps = [
    { id: 'a', type: 'resistor', name: 'R1', value: '330' },
    { id: 'b', type: 'resistor', name: 'R2', value: '150' },
    { id: 'c', type: 'led', name: 'LED', value: 'red' },
  ];
  const pins = new Map([['a', ['Pin1', 'Pin2']], ['b', ['Pin1', 'Pin2']], ['c', ['Anode', 'Cathode']]]);
  const p1 = placeParts(comps, kindOf, pins);
  const p2 = placeParts([...comps], kindOf, new Map(pins));
  assert.deepEqual(p1, p2);
});

test('strands: smooth arcs with rail-aware colours', () => {
  const d = strandPath({ x: 0, y: -25 }, { x: 0, y: 40 });
  assert.match(d, /^M /);
  assert.match(d, / C /, 'a cubic arc, not a straight line');
  assert.equal(strandColor('VCC', 0), '#C0392B');
  assert.equal(strandColor('GND', 1), '#2B2420');
  assert.equal(strandColor('MID', 0), '#C2410C', 'the palette cycles by net order');
  assert.equal(strandColor('MID', 1), '#3C6EA8');
});
