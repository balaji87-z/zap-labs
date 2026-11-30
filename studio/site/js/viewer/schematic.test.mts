// P5c schematic-core unit tests: symbol mapping, deterministic pin placement,
// rotation-aware pin world points, routing geometry and rounded fillets.
// Run: node --test studio/site/js/viewer/schematic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYMBOLS, symbolFor, refPrefix, pinLayout, pinWorld, routePair, roundedPath, routeNet, wirePath, wireSplinePath, PART_W, PART_H,
  NET_COLOURS, netColour, miniScale,
} from './schematic.mjs';

test('symbolFor maps design types and symbol names to the library', () => {
  assert.equal(symbolFor({ type: 'led' }), 'led');
  assert.equal(symbolFor({ type: 'dht22' }), 'thermo');
  assert.equal(symbolFor({ type: 'bmp280' }), 'gauge');
  assert.equal(symbolFor({ type: 'oled-096' }), 'display');
  assert.equal(symbolFor({ type: 'esp32' }), 'cpu');
  assert.equal(symbolFor({ type: 'arduino-uno' }), 'cpu');
  assert.equal(symbolFor({ type: 'resistor' }), 'resistor');
  assert.equal(symbolFor({ type: 'capacitor' }), 'capacitor');
  assert.equal(symbolFor({ type: 'buzzer' }), 'speaker');
  assert.equal(symbolFor({ type: 'button' }), 'button');
  assert.equal(symbolFor({ type: 'gnarly-blob' }), 'generic');
  assert.equal(symbolFor({ type: 'anything', symbol: 'led' }), 'led');
  assert.equal(symbolFor(null), 'generic');
});

test('symbolFor falls back to the name when the type says nothing', () => {
  // Catalog parts land typed 'generic' with their identity in the name.
  assert.equal(symbolFor({ type: 'generic', name: 'Potentiometer' }), 'dial');
  assert.equal(symbolFor({ type: 'generic', name: '5V' }), 'power');
  assert.equal(symbolFor({ type: 'generic', name: 'GND' }), 'ground');
  assert.equal(symbolFor({ name: 'DHT11' }), 'thermo');
  assert.equal(symbolFor({ type: 'module', name: 'Arduino Uno' }), 'cpu');
  // A type that maps wins over the name; a name that maps nothing stays generic.
  assert.equal(symbolFor({ type: 'resistor', name: 'LED bias' }), 'resistor');
  assert.equal(symbolFor({ type: 'generic', name: 'Mystery part' }), 'generic');
  assert.equal(symbolFor({ type: 'generic', name: 'generic' }), 'generic');
});

test('symbolFor: a diode and an inductor draw as themselves, by type or by name (P28 A-01)', () => {
  const diodes = [
    { type: 'diode' },
    { type: 'Diode', name: 'D1' },
    { type: 'zener' },
    { type: 'schottky' },
    { type: 'zener-diode' },
    { type: '1n4148' },
    { symbol: 'diode', type: 'generic' },
    { type: 'generic', name: 'Diode' },
    { type: 'generic', name: 'Zener 5.1 V' },
    { type: 'generic', name: 'Schottky' },
    { type: 'generic', name: '1N4148' },
    { type: 'generic', name: '1N4007' },
    { type: 'generic', name: '1N5819 Schottky' },
    { type: 'generic', name: '1N4733A' },
    { name: 'Rectifier diode' },
    // "switching" must not make it a button
    { type: 'generic', name: '1N4148 switching diode' },
  ];
  for (const c of diodes) assert.equal(symbolFor(c), 'diode', JSON.stringify(c));

  const inductors = [
    { type: 'inductor' },
    { type: 'Inductor', name: 'L1' },
    { type: 'coil' },
    { type: 'inductance' },
    { type: 'power-inductor' },
    { symbol: 'inductor', type: 'generic' },
    { type: 'generic', name: 'Inductor' },
    { type: 'generic', name: 'Coil' },
    // "radial" must not make it a dial
    { type: 'generic', name: 'Radial inductor 100µH' },
  ];
  for (const c of inductors) assert.equal(symbolFor(c), 'inductor', JSON.stringify(c));

  // A number that only looks like a 1N part, and a coil that is part of something else.
  assert.equal(symbolFor({ type: 'generic', name: 'IN4148' }), 'generic');
  assert.equal(symbolFor({ type: 'generic', name: '1N41' }), 'generic');
  assert.equal(symbolFor({ type: 'generic', name: 'Relay coil driver' }), 'generic');
  // The type decides before the name does.
  assert.equal(symbolFor({ type: 'resistor', name: 'Diode bias' }), 'resistor');
  assert.equal(symbolFor({ type: 'diode', name: 'Coil clamp' }), 'diode');
});

test('symbolFor: an LED is never drawn as a plain diode', () => {
  const leds = [
    { type: 'led' },
    { type: 'LED', name: 'D1' },
    { type: 'led-red' },
    { type: 'led', name: 'Diode' },
    { type: 'led', name: 'Light-emitting diode' },
    { type: 'rgb-led' },
    { symbol: 'led', type: 'diode' },
    { type: 'generic', name: 'LED' },
    { type: 'generic', name: 'LED 5 mm red' },
    { type: 'generic', name: 'LED diode' },
    { type: 'generic', name: 'RGB LED' },
    { name: 'led' },
  ];
  for (const c of leds) assert.equal(symbolFor(c), 'led', JSON.stringify(c));
  // Names the 'led' rule does not take stay the box they were: they do not
  // fall through to the diode.
  for (const name of ['Red LED', 'IR LED diode', 'Light-emitting diode', 'Light emitting diode', 'Diode (LED)', 'Two LEDs, diode-ORed']) {
    assert.equal(symbolFor({ type: 'generic', name }), 'generic', name);
  }
  // The LED's own symbol and pins are as they were.
  assert.deepEqual(SYMBOLS.led.pins, {
    Anode: { x: -26, y: 0, side: 'left', id: 'A', pos: 'top' },
    Cathode: { x: 26, y: 0, side: 'right', id: 'K', pos: 'top' },
  });
  assert.equal(SYMBOLS.led.paths.length, 4, 'triangle, bar, leads and the two rays');
});

test('diode and inductor symbols: resistor-sized, every pin placed at a lead end', () => {
  for (const id of ['diode', 'inductor']) {
    const def = SYMBOLS[id];
    assert.equal(def.w, SYMBOLS.resistor.w, `${id} width`);
    assert.equal(def.h, SYMBOLS.resistor.h, `${id} height`);
    assert.ok(def.w <= PART_W && def.h <= PART_H, `${id} fits the part box`);
    assert.ok(def.paths.length > 0 && def.paths.every((p) => typeof p.d === 'string' && p.d.startsWith('M')), `${id} paths`);
  }
  assert.deepEqual(Object.keys(SYMBOLS.diode.pins), ['A', 'K']);
  assert.deepEqual(Object.keys(SYMBOLS.inductor.pins), ['1', '2']);

  const placed = (id: string) => {
    const def = SYMBOLS[id];
    const names = Object.keys(def.pins);
    const map = pinLayout(id, names);
    assert.deepEqual(Object.keys(map).sort(), [...names].sort(), `${id}: the symbol's pins and no others`);
    for (const n of names) {
      const p = map[n];
      assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y), `${id}.${n} has a position`);
      assert.equal(Math.abs(p.x), def.w / 2, `${id}.${n} is at the end of its lead`);
      assert.equal(p.y, 0, `${id}.${n} is on the axis`);
      assert.equal(p.side, p.x < 0 ? 'left' : 'right', `${id}.${n} leaves outwards`);
      const w = pinWorld({ type: id, x: 200, y: 100, rotation: 0 }, n, names);
      assert.deepEqual(w, { x: 200 + p.x, y: 100, side: p.side }, `${id}.${n} on the sheet`);
    }
    return map;
  };

  // Diode: anode left, cathode right, labelled like the LED; the bar is at the cathode.
  const d = placed('diode');
  assert.deepEqual(d.A, { x: -38, y: 0, side: 'left', id: 'A', pos: 'top' });
  assert.deepEqual(d.K, { x: 38, y: 0, side: 'right', id: 'K', pos: 'top' });
  assert.deepEqual(SYMBOLS.diode.paths.map((p) => !!p.fill), [false, true, false], 'leads, filled triangle, bar');
  assert.equal(SYMBOLS.diode.paths[0].d, 'M-38,0 H-8 M8,0 H38', 'the leads reach both pins');
  assert.equal(SYMBOLS.diode.paths[1].d, 'M-8,-9 L8,0 L-8,9 Z', 'the triangle points at the cathode');
  assert.equal(SYMBOLS.diode.paths[2].d, 'M8,-9 V9', 'the bar is on the cathode side');
  assert.equal(SYMBOLS.diode.paths.length, SYMBOLS.led.paths.length - 1, 'an LED without its rays');

  // Inductor: one stroke from pin to pin with four humps, legs unlabelled like a resistor's.
  const l = placed('inductor');
  assert.deepEqual(l['1'], { x: -38, y: 0, side: 'left', pos: 'bottom' });
  assert.deepEqual(l['2'], { x: 38, y: 0, side: 'right', pos: 'bottom' });
  assert.equal(SYMBOLS.inductor.paths.length, 1);
  const coil = SYMBOLS.inductor.paths[0].d;
  assert.match(coil, /^M-38,0 H-28 a.* H38$/, 'the winding lands on both pins');
  const humps = [...coil.matchAll(/a([\d.]+),([\d.]+) 0 0 1 ([\d.]+),0/g)];
  assert.equal(humps.length, 4, 'four humps');
  for (const h of humps) {
    assert.equal(Number(h[3]), 2 * Number(h[1]), 'each hump is a half circle');
    assert.ok(Number(h[2]) <= SYMBOLS.inductor.h / 2, 'a hump stays inside the symbol');
  }
  assert.equal(-28 + humps.reduce((s, h) => s + Number(h[3]), 0), 28, 'the humps end where the second lead starts');

  // A turned part: the anode of a diode turned a quarter is at the top.
  const up = pinWorld({ type: 'diode', x: 0, y: 0, rotation: 90 }, 'A');
  assert.ok(Math.abs(up.x) < 1e-6 && Math.abs(up.y + 38) < 1e-6 && up.side === 'top', JSON.stringify(up));
});

test('a diode or inductor wired under its older pin names keeps its ends', () => {
  const d = SYMBOLS.diode.pins;
  // Anode/Cathode as an LED has them, Pin1/Pin2 and 1/2 as a two-pin part has them, any case.
  for (const [anode, cathode] of [['Anode', 'Cathode'], ['anode', 'cathode'], ['Pin1', 'Pin2'], ['1', '2'], ['a', 'k'], ['A', 'K']]) {
    const map = pinLayout('diode', [anode, cathode]);
    assert.deepEqual(map[anode], d.A, `${anode} is the anode`);
    assert.deepEqual(map[cathode], d.K, `${cathode} is the cathode`);
    assert.deepEqual(Object.keys(map).sort(), [anode, cathode].sort(), `${anode}/${cathode}: two pins, each drawn once`);
  }
  // One end wired: the other is still drawn, under the symbol's own name.
  assert.deepEqual(pinLayout('diode', ['Anode']), { K: d.K, Anode: d.A });
  // Both names of one pin on nets: both answer, at the same place.
  const both = pinLayout('diode', ['A', 'Anode', 'K']);
  assert.deepEqual([both.A, both.Anode, both.K], [d.A, d.A, d.K]);
  // A pin asked for by the symbol's name on a part wired by the older ones.
  assert.deepEqual(pinWorld({ type: 'diode', x: 0, y: 0 }, 'K', ['Anode', 'Cathode']), { x: 38, y: 0, side: 'right' });
  // The same board the fabrication fixtures use: a diode between VCC and FILT.
  const diode = { type: 'diode', name: 'Diode', value: '1N4007', x: 520, y: 220 };
  assert.deepEqual(pinWorld(diode, 'Anode', ['Anode', 'Cathode']), { x: 482, y: 220, side: 'left' });
  assert.deepEqual(pinWorld(diode, 'Cathode', ['Anode', 'Cathode']), { x: 558, y: 220, side: 'right' });

  const l = SYMBOLS.inductor.pins;
  for (const [one, two] of [['Pin1', 'Pin2'], ['pin1', 'pin2'], ['1', '2']]) {
    const map = pinLayout('inductor', [one, two]);
    assert.deepEqual(map[one], l['1'], `${one} is pin 1`);
    assert.deepEqual(map[two], l['2'], `${two} is pin 2`);
    assert.deepEqual(Object.keys(map).sort(), [one, two].sort(), `${one}/${two}: two pins, each drawn once`);
  }
  const coil = { type: 'inductor', name: 'Inductor', value: '10µH', x: 300, y: 380 };
  assert.deepEqual(pinWorld(coil, 'Pin1', ['Pin1', 'Pin2']), { x: 262, y: 380, side: 'left' });
  assert.deepEqual(pinWorld(coil, 'Pin2', ['Pin1', 'Pin2']), { x: 338, y: 380, side: 'right' });

  // A name that is no pin of the part is still placed, away from the leads.
  const odd = pinLayout('diode', ['A', 'K', 'Shield']);
  assert.ok(odd.Shield && odd.Shield.y !== 0, JSON.stringify(odd.Shield));
  // Other symbols read names as they did: a resistor by number, an LED by its own names only.
  assert.deepEqual(pinLayout('resistor', ['1']).Pin1, SYMBOLS.resistor.pins.Pin1);
  assert.deepEqual(pinLayout('resistor', ['1'])['1'], SYMBOLS.resistor.pins.Pin1);
  assert.notDeepEqual(pinLayout('led', ['A']).A, SYMBOLS.led.pins.Anode);
});

test('symbolFor: NPN and PNP transistors by type, by part number and by name (P28 A-02)', () => {
  const npn = [
    { type: 'npn' },
    { type: 'NPN', name: 'Q1' },
    { type: 'npn-transistor' },
    { type: 'transistor-npn' },
    { symbol: 'npn', type: 'generic' },
    // the bare family name is an NPN when nothing says otherwise
    { type: 'transistor' },
    { type: 'Transistor', name: 'Q1' },
    { type: 'transistor', name: 'Transistor' },
    { type: 'transistor', name: 'Q3', value: '' },
    { type: 'bjt' },
    { type: 'BJT', name: 'Q2' },
    { symbol: 'transistor', type: 'generic' },
    // each NPN part number, as a type, a name and a value
    ...['2N2222', '2N3904', 'BC547', 'BC337'].flatMap((pn) => [
      { type: pn.toLowerCase() },
      { type: 'generic', name: pn },
      { name: pn },
      { type: 'transistor', name: pn },
      { type: 'transistor', name: 'Q1', value: pn },
      { type: 'bjt', value: pn },
      { type: 'generic', name: 'Transistor', value: pn },
    ]),
    // suffixes and descriptions round a part number
    { type: 'generic', name: '2N2222A' },
    { type: 'generic', name: 'BC547B' },
    { type: 'generic', name: 'BC337-40' },
    { type: 'generic', name: 'P2N2222A' },
    { type: 'generic', name: '2N3904 NPN transistor' },
    { type: 'generic', name: 'NPN transistor' },
    { type: 'generic', name: 'Transistor (NPN)' },
    { type: 'generic', name: 'Transistor' },
    { type: 'generic', name: 'BJT' },
    { type: 'transistor', name: 'NPN' },
    // "switching" must not make it a button
    { type: 'generic', name: 'NPN switching transistor' },
    { type: 'generic', name: 'Switching transistor' },
    { type: 'transistor', name: 'Relay switch' },
  ];
  for (const c of npn) assert.equal(symbolFor(c), 'npn', JSON.stringify(c));

  const pnp = [
    { type: 'pnp' },
    { type: 'PNP', name: 'Q1' },
    { type: 'pnp-transistor' },
    { type: 'transistor-pnp' },
    { symbol: 'pnp', type: 'generic' },
    ...['2N3906', 'BC557', 'BC327'].flatMap((pn) => [
      { type: pn.toLowerCase() },
      { type: 'generic', name: pn },
      { name: pn },
      { type: 'transistor', name: pn },
      { type: 'transistor', name: 'Q1', value: pn },
      { type: 'bjt', value: pn },
      { type: 'generic', name: 'Transistor', value: pn },
    ]),
    { type: 'generic', name: 'BC557C' },
    { type: 'generic', name: 'BC327-25' },
    { type: 'generic', name: '2N3906 PNP transistor' },
    { type: 'generic', name: 'PNP transistor' },
    { type: 'generic', name: 'Transistor (PNP)' },
    { type: 'transistor', name: 'PNP' },
    { type: 'bjt', name: 'PNP high-side switch' },
    { type: 'generic', name: 'PNP switching transistor' },
  ];
  for (const c of pnp) assert.equal(symbolFor(c), 'pnp', JSON.stringify(c));

  // The type decides before the name; the name before the value.
  assert.equal(symbolFor({ type: 'npn', name: 'PNP', value: '2N3906' }), 'npn');
  assert.equal(symbolFor({ type: 'pnp', name: 'NPN', value: '2N2222' }), 'pnp');
  assert.equal(symbolFor({ type: 'transistor', name: 'BC547', value: '2N3906' }), 'npn');
  assert.equal(symbolFor({ type: 'transistor', name: 'BC557', value: '2N2222' }), 'pnp');
  assert.equal(symbolFor({ type: 'resistor', name: 'NPN base', value: '2N2222' }), 'resistor');
  // A value names the transistor only for a part that is one.
  assert.equal(symbolFor({ type: 'generic', name: 'Mystery part', value: '2N2222' }), 'generic');
  assert.equal(symbolFor({ type: 'led', name: 'D1', value: 'BC557' }), 'led');

  // Transistors that are not bipolar ones do not get the NPN symbol.
  for (const c of [
    { type: 'transistor', name: 'N-MOSFET' },
    { type: 'transistor', name: 'Q1', value: 'IRF540 MOSFET' },
    { type: 'mosfet', name: 'Transistor' },
    { type: 'generic', name: 'MOSFET transistor' },
  ]) assert.ok(!['npn', 'pnp'].includes(symbolFor(c)), JSON.stringify(c));
  for (const c of [
    { type: 'generic', name: 'JFET transistor' },
    { type: 'generic', name: 'IGBT transistor' },
    { type: 'generic', name: 'Phototransistor' },
    { type: 'generic', name: 'Photo transistor' },
    { type: 'transistor', name: 'FET' },
  ]) assert.equal(symbolFor(c), 'generic', JSON.stringify(c));
  // A number that only looks like one of the parts.
  assert.equal(symbolFor({ type: 'generic', name: '2N222' }), 'generic');
  assert.equal(symbolFor({ type: 'generic', name: 'BC54' }), 'generic');
});

// The points of a path made of M, L, H, V and Z only.
const pathPoints = (d: string) => {
  const out: Array<{ x: number; y: number }> = [];
  let x = 0; let y = 0;
  for (const m of d.matchAll(/([MLHV])\s*(-?[\d.]+)(?:,(-?[\d.]+))?/g)) {
    if (m[1] === 'H') x = Number(m[2]);
    else if (m[1] === 'V') y = Number(m[2]);
    else { x = Number(m[2]); y = Number(m[3]); }
    out.push({ x, y });
  }
  return out;
};

test('npn and pnp symbols: circle, base bar, pins B, C and E, and the emitter arrow the right way round', () => {
  for (const id of ['npn', 'pnp']) {
    const def = SYMBOLS[id];
    assert.ok(def, id);
    assert.ok(def.w <= PART_W && def.h <= PART_H, `${id} fits the part box`);
    assert.deepEqual(Object.keys(def.pins), ['B', 'C', 'E'], `${id} pins`);
    assert.equal(def.names, undefined, `${id}: B, C and E are the only names of its pins`);

    // Every pin has a position, inside the symbol's size, and the sheet agrees.
    const map = pinLayout(id, ['B', 'C', 'E']);
    assert.deepEqual(Object.keys(map).sort(), ['B', 'C', 'E'], `${id}: three pins and no others`);
    for (const n of ['B', 'C', 'E']) {
      const p = map[n];
      assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y), `${id}.${n} has a position`);
      assert.ok(Math.abs(p.x) <= def.w / 2 && Math.abs(p.y) <= def.h / 2, `${id}.${n} is inside the symbol`);
      assert.equal(p.id, n, `${id}.${n} is labelled`);
      assert.deepEqual(pinWorld({ type: id, x: 300, y: 200, rotation: 0 }, n, ['B', 'C', 'E']), { x: 300 + p.x, y: 200 + p.y, side: p.side }, `${id}.${n} on the sheet`);
    }
    assert.deepEqual(map.B, { x: -26, y: 0, side: 'left', id: 'B', pos: 'top' });
    assert.deepEqual(map.C, { x: 14, y: -20, side: 'top', id: 'C', pos: 'right' });
    assert.deepEqual(map.E, { x: 14, y: 20, side: 'bottom', id: 'E', pos: 'right' });
    // No two pins share a place, and a wire leaves each pin away from the body.
    assert.equal(new Set(Object.values(map).map((p) => `${p.x},${p.y}`)).size, 3);
    assert.equal(Math.abs(map.B.x), def.w / 2, 'the base is at the left edge');
    assert.equal(map.C.y, -def.h / 2, 'the collector is at the top edge');
    assert.equal(map.E.y, def.h / 2, 'the emitter is at the bottom edge');

    assert.deepEqual(def.paths.map((p) => !!p.fill), [false, false, false, true], `${id}: circle, base, legs, filled arrow`);
    const [circle, base, legs, arrow] = def.paths.map((p) => p.d);

    // The circle: two half arcs of one radius that close on themselves.
    const arcs = [...circle.matchAll(/a([\d.]+),([\d.]+) 0 1 0 (-?[\d.]+),0/g)];
    const start = /^M(-?[\d.]+),(-?[\d.]+) a/.exec(circle);
    assert.ok(start && arcs.length === 2, circle);
    const r = Number(arcs[0][1]);
    assert.ok(arcs.every((a) => Number(a[1]) === r && Number(a[2]) === r), 'round');
    assert.deepEqual(arcs.map((a) => Number(a[3])), [2 * r, -2 * r], 'a full circle');
    const cx = Number(start![1]) + r; const cy = Number(start![2]);
    assert.equal(cy, 0);
    assert.ok(Math.abs(cx) + r <= def.w / 2 && r <= def.h / 2, 'the circle is inside the symbol');
    const inside = (p: { x: number; y: number }) => Math.hypot(p.x - cx, p.y - cy) < r;

    // The base: a lead from pin B to a vertical bar inside the circle.
    const b = pathPoints(base);
    assert.deepEqual(b[0], { x: map.B.x, y: map.B.y }, 'the base lead starts on pin B');
    const barX = b[1].x;
    assert.equal(b[1].y, 0);
    assert.deepEqual(b.slice(2).map((p) => p.x), [barX, barX], 'the bar is vertical');
    assert.equal(b[2].y, -b[3].y, 'the bar is centred on the base lead');
    assert.ok(b.slice(1).every(inside), 'the bar is inside the circle');
    assert.ok(!inside(b[0]), 'pin B is outside the circle');

    // The legs: bar to the collector pin above, bar to the emitter pin below.
    const l = pathPoints(legs);
    assert.equal(l.length, 6, legs);
    const [c0, c1, c2, e0, e1, e2] = l;
    assert.deepEqual(c2, { x: map.C.x, y: map.C.y }, 'the collector leg ends on pin C');
    assert.deepEqual(e2, { x: map.E.x, y: map.E.y }, 'the emitter leg ends on pin E');
    assert.ok(c0.x === barX && e0.x === barX && Math.abs(c0.y) < b[3].y && Math.abs(e0.y) < b[3].y, 'both legs start on the bar');
    assert.ok(c0.y < 0 && e0.y > 0, 'collector above, emitter below');
    assert.deepEqual([c0.y, c1.x, c1.y], [-e0.y, e1.x, -e1.y], 'the two legs mirror each other');
    assert.ok(inside(c1) && inside(e1) && !inside(c2) && !inside(e2), 'the legs bend inside the circle and leave it');

    // The arrow: a triangle on the slanted part of the emitter leg, nowhere near the collector.
    assert.match(arrow, /Z$/);
    const [tip, w1, w2] = pathPoints(arrow);
    const back = { x: (w1.x + w2.x) / 2, y: (w1.y + w2.y) / 2 };
    const along = { x: e1.x - e0.x, y: e1.y - e0.y };
    const len = Math.hypot(along.x, along.y);
    const off = (p: { x: number; y: number }) => Math.abs((p.x - e0.x) * along.y - (p.y - e0.y) * along.x) / len;
    const at = (p: { x: number; y: number }) => ((p.x - e0.x) * along.x + (p.y - e0.y) * along.y) / (len * len);
    assert.ok(off(tip) < 0.15 && off(back) < 0.15, `${id}: the arrow lies on the emitter leg (${off(tip).toFixed(2)}, ${off(back).toFixed(2)})`);
    assert.ok(at(tip) > -1e-9 && at(tip) < 1 + 1e-9 && at(back) > 0 && at(back) < 1, `${id}: between the bar and the bend`);
    assert.ok(Math.abs(off(w1) - off(w2)) < 0.15 && off(w1) > 2, `${id}: the arrow head is symmetric about the leg`);
    assert.ok([tip, w1, w2].every((p) => p.y > 0 && inside(p)), `${id}: on the emitter's half, inside the circle`);
    // Conventional current: out of an NPN's emitter, into a PNP's.
    const outwards = (tip.x - back.x) * along.x + (tip.y - back.y) * along.y;
    if (id === 'npn') assert.ok(outwards > 0 && at(tip) > at(back), 'NPN: the arrow points out, towards pin E');
    else assert.ok(outwards < 0 && at(tip) < at(back), 'PNP: the arrow points in, towards the base');
  }

  // The two differ in the arrow and nothing else, so one can replace the other on a wired board.
  assert.deepEqual(SYMBOLS.pnp.pins, SYMBOLS.npn.pins);
  assert.deepEqual(SYMBOLS.pnp.paths.slice(0, 3), SYMBOLS.npn.paths.slice(0, 3));
  assert.notEqual(SYMBOLS.pnp.paths[3].d, SYMBOLS.npn.paths[3].d);
  assert.deepEqual([SYMBOLS.pnp.w, SYMBOLS.pnp.h], [SYMBOLS.npn.w, SYMBOLS.npn.h]);

  // Turned a quarter, the base comes in from the top and the collector leaves to the right.
  const q = { type: 'npn', x: 0, y: 0, rotation: 90 };
  const tb = pinWorld(q, 'B'); const tc = pinWorld(q, 'C'); const te = pinWorld(q, 'E');
  assert.ok(Math.abs(tb.x) < 1e-6 && Math.abs(tb.y + 26) < 1e-6 && tb.side === 'top', JSON.stringify(tb));
  assert.ok(Math.abs(tc.x - 20) < 1e-6 && Math.abs(tc.y - 14) < 1e-6 && tc.side === 'right', JSON.stringify(tc));
  assert.ok(Math.abs(te.x + 20) < 1e-6 && Math.abs(te.y - 14) < 1e-6 && te.side === 'left', JSON.stringify(te));

  // A name that is no pin of a transistor is still placed, apart from B, C and E.
  const odd = pinLayout('npn', ['B', 'C', 'E', 'Base']);
  assert.equal(Object.keys(odd).length, 4);
  assert.ok(!['B', 'C', 'E'].some((n) => odd[n].x === odd.Base.x && odd[n].y === odd.Base.y), JSON.stringify(odd.Base));
});

test('symbolFor: N-channel and P-channel MOSFETs by type, by part number and by name (P28 A-03)', () => {
  const nmos = [
    { type: 'nmos' },
    { type: 'NMOS', name: 'Q1' },
    { type: 'n-mosfet' },
    { type: 'nmosfet' },
    { type: 'mosfet-nmos' },
    { symbol: 'nmos', type: 'generic' },
    // the bare family name is an N-channel one when nothing says otherwise
    { type: 'mosfet' },
    { type: 'MOSFET', name: 'Q1' },
    { type: 'mosfet', name: 'MOSFET' },
    { type: 'mosfet', name: 'Q3', value: '' },
    { type: 'power-mosfet' },
    { symbol: 'mosfet', type: 'generic' },
    // each N-channel part number, as a type, a name and a value
    ...['2N7000', '2N7002', 'BS170', 'IRLZ44N', 'IRF540'].flatMap((pn) => [
      { type: pn.toLowerCase() },
      { type: 'generic', name: pn },
      { name: pn },
      { type: 'mosfet', name: pn },
      { type: 'mosfet', name: 'Q1', value: pn },
      { type: 'transistor', name: 'Q1', value: pn },
      { type: 'generic', name: 'MOSFET', value: pn },
    ]),
    // suffixes and descriptions round a part number
    { type: 'generic', name: '2N7000G' },
    { type: 'generic', name: '2N7002K' },
    { type: 'generic', name: 'BS170-D26Z' },
    { type: 'generic', name: 'IRLZ44NPBF' },
    { type: 'generic', name: 'IRF540N' },
    { type: 'generic', name: 'IRF540 N-channel MOSFET' },
    { type: 'generic', name: 'N-channel MOSFET' },
    { type: 'generic', name: 'MOSFET (N-channel)' },
    { type: 'generic', name: 'MOSFET N-ch' },
    { type: 'generic', name: 'N-MOSFET' },
    { type: 'generic', name: 'NMOS' },
    { type: 'generic', name: 'MOSFET' },
    { type: 'mosfet', name: 'N-channel' },
    // "switch" must not make it a button
    { type: 'generic', name: 'Logic-level MOSFET switch' },
    { type: 'mosfet', name: 'Load switch' },
    // the library panel types a MOSFET as a transistor
    { type: 'transistor', name: 'MOSFET' },
    { type: 'transistor', name: 'N-MOSFET' },
    { type: 'transistor', name: 'N-channel MOSFET' },
    { type: 'transistor', name: 'Q1', value: 'IRF540 MOSFET' },
    { type: 'generic', name: 'MOSFET transistor' },
    { type: 'mosfet', name: 'Transistor' },
  ];
  for (const c of nmos) assert.equal(symbolFor(c), 'nmos', JSON.stringify(c));

  const pmos = [
    { type: 'pmos' },
    { type: 'PMOS', name: 'Q1' },
    { type: 'p-mosfet' },
    { type: 'pmosfet' },
    { type: 'mosfet-pmos' },
    { symbol: 'pmos', type: 'generic' },
    ...['BS250', 'IRF9540', 'AO3401'].flatMap((pn) => [
      { type: pn.toLowerCase() },
      { type: 'generic', name: pn },
      { name: pn },
      { type: 'mosfet', name: pn },
      { type: 'mosfet', name: 'Q1', value: pn },
      { type: 'transistor', name: 'Q1', value: pn },
      { type: 'generic', name: 'MOSFET', value: pn },
    ]),
    { type: 'generic', name: 'BS250P' },
    { type: 'generic', name: 'IRF9540N' },
    { type: 'generic', name: 'AO3401A' },
    { type: 'generic', name: 'IRF9540 P-channel MOSFET' },
    { type: 'generic', name: 'P-channel MOSFET' },
    { type: 'generic', name: 'MOSFET (P-channel)' },
    { type: 'generic', name: 'MOSFET P-ch' },
    { type: 'generic', name: 'P-MOSFET' },
    { type: 'generic', name: 'PMOS' },
    { type: 'mosfet', name: 'P-channel' },
    { type: 'mosfet', name: 'P-channel high-side switch' },
    { type: 'transistor', name: 'P-MOSFET' },
    { type: 'transistor', name: 'P-channel MOSFET' },
    { type: 'transistor', name: 'MOSFET', value: 'P-channel' },
  ];
  for (const c of pmos) assert.equal(symbolFor(c), 'pmos', JSON.stringify(c));

  // The type decides before the name; the name before the value.
  assert.equal(symbolFor({ type: 'nmos', name: 'P-channel', value: 'BS250' }), 'nmos');
  assert.equal(symbolFor({ type: 'pmos', name: 'N-channel', value: '2N7000' }), 'pmos');
  assert.equal(symbolFor({ type: 'mosfet', name: 'BS170', value: 'BS250' }), 'nmos');
  assert.equal(symbolFor({ type: 'mosfet', name: 'IRF9540', value: 'IRF540' }), 'pmos');
  assert.equal(symbolFor({ type: 'resistor', name: 'MOSFET gate', value: '2N7000' }), 'resistor');
  assert.equal(symbolFor({ type: 'npn', name: 'MOSFET driver' }), 'npn');
  // A value names the MOSFET only for a part that is one.
  assert.equal(symbolFor({ type: 'generic', name: 'Mystery part', value: '2N7000' }), 'generic');
  assert.equal(symbolFor({ type: 'led', name: 'D1', value: 'BS250' }), 'led');
  // The bipolar transistors are read as they were.
  assert.equal(symbolFor({ type: 'transistor' }), 'npn');
  assert.equal(symbolFor({ type: 'transistor', name: 'Q1', value: '2N2222' }), 'npn');
  assert.equal(symbolFor({ type: 'transistor', name: 'Q1', value: 'BC557' }), 'pnp');

  // A channel alone does not say MOSFET, and a JFET is not one.
  for (const c of [
    { type: 'generic', name: 'N-channel' },
    { type: 'generic', name: 'N-channel JFET' },
    { type: 'transistor', name: 'N-channel JFET' },
    { type: 'transistor', name: 'P-channel' },
    { type: 'generic', name: 'P-channel transistor' },
    { type: 'generic', name: 'CMOS logic' },
    // a number that only looks like one of the parts
    { type: 'generic', name: '2N700' },
    { type: 'generic', name: 'IRF54' },
    { type: 'generic', name: 'BS17' },
    { type: 'generic', name: 'AO340' },
  ]) assert.equal(symbolFor(c), 'generic', JSON.stringify(c));
});

test('nmos and pmos symbols: gate plate, channel, pins G, D and S, and the source arrow the right way round', () => {
  for (const id of ['nmos', 'pmos']) {
    const def = SYMBOLS[id];
    assert.ok(def, id);
    assert.ok(def.w <= PART_W && def.h <= PART_H, `${id} fits the part box`);
    assert.deepEqual(Object.keys(def.pins), ['G', 'D', 'S'], `${id} pins`);
    assert.equal(def.names, undefined, `${id}: G, D and S are the only names of its pins`);

    // Every pin has a position, inside the symbol's size, and the sheet agrees.
    const map = pinLayout(id, ['G', 'D', 'S']);
    assert.deepEqual(Object.keys(map).sort(), ['D', 'G', 'S'], `${id}: three pins and no others`);
    for (const n of ['G', 'D', 'S']) {
      const p = map[n];
      assert.ok(p && Number.isFinite(p.x) && Number.isFinite(p.y), `${id}.${n} has a position`);
      assert.ok(Math.abs(p.x) <= def.w / 2 && Math.abs(p.y) <= def.h / 2, `${id}.${n} is inside the symbol`);
      assert.equal(p.id, n, `${id}.${n} is labelled`);
      assert.deepEqual(pinWorld({ type: id, x: 300, y: 200, rotation: 0 }, n, ['G', 'D', 'S']), { x: 300 + p.x, y: 200 + p.y, side: p.side }, `${id}.${n} on the sheet`);
    }
    assert.deepEqual(map.G, { x: -26, y: 0, side: 'left', id: 'G', pos: 'top' });
    assert.deepEqual(map.D, { x: 14, y: -20, side: 'top', id: 'D', pos: 'right' });
    assert.deepEqual(map.S, { x: 14, y: 20, side: 'bottom', id: 'S', pos: 'right' });
    assert.equal(new Set(Object.values(map).map((p) => `${p.x},${p.y}`)).size, 3, 'no two pins share a place');
    assert.equal(Math.abs(map.G.x), def.w / 2, 'the gate is at the left edge');
    assert.equal(map.D.y, -def.h / 2, 'the drain is at the top edge');
    assert.equal(map.S.y, def.h / 2, 'the source is at the bottom edge');

    assert.deepEqual(def.paths.map((p) => !!p.fill), [false, false, false, true], `${id}: gate, channel, legs, filled arrow`);
    assert.ok(def.paths.every((p) => !/[aAcCqQ]/.test(p.d)), `${id}: straight strokes only, no circle round it`);
    const [gate, channel, legs, arrow] = def.paths.map((p) => p.d);

    // The gate: a lead from pin G to a vertical plate.
    const g = pathPoints(gate);
    assert.equal(g.length, 4, gate);
    assert.deepEqual(g[0], { x: map.G.x, y: map.G.y }, 'the gate lead starts on pin G');
    const plateX = g[1].x;
    assert.equal(g[1].y, 0);
    assert.deepEqual(g.slice(2).map((p) => p.x), [plateX, plateX], 'the plate is vertical');
    assert.ok(g[2].y < 0 && g[2].y === -g[3].y, 'the plate is centred on the gate lead');

    // The channel: a vertical line beside the plate that the plate does not touch.
    const ch = pathPoints(channel);
    assert.equal(ch.length, 2, channel);
    const chanX = ch[0].x;
    assert.equal(ch[1].x, chanX, 'the channel is vertical');
    assert.ok(ch[0].y < 0 && ch[0].y === -ch[1].y, 'the channel is centred');
    assert.ok(chanX - plateX >= 4, `the gate is insulated from the channel (gap ${chanX - plateX})`);
    assert.ok(ch[1].y >= g[3].y, 'the channel runs the length of the plate');
    assert.ok(ch[1].y <= def.h / 2, 'the channel is inside the symbol');

    // The legs: channel to the drain pin above, channel to the source pin below.
    const l = pathPoints(legs);
    assert.equal(l.length, 6, legs);
    const [d0, d1, d2, s0, s1, s2] = l;
    assert.deepEqual(d2, { x: map.D.x, y: map.D.y }, 'the drain leg ends on pin D');
    assert.deepEqual(s2, { x: map.S.x, y: map.S.y }, 'the source leg ends on pin S');
    assert.ok(d0.x === chanX && s0.x === chanX && Math.abs(d0.y) < ch[1].y && Math.abs(s0.y) < ch[1].y, 'both legs start on the channel');
    assert.ok(d0.y < 0 && s0.y > 0, 'drain above, source below');
    assert.deepEqual([d0.y, d1.x, d1.y], [-s0.y, s1.x, -s1.y], 'the two legs mirror each other');
    assert.ok(d1.y === d0.y && s1.y === s0.y && d1.x === d2.x && s1.x === s2.x, 'each leg leaves the channel level and turns to its pin');
    assert.ok(g.every((p) => p.x < chanX) && l.every((p) => p.x >= chanX), 'gate on one side of the channel, drain and source on the other');

    // The arrow: a triangle on the level part of the source leg, nowhere near the drain.
    assert.match(arrow, /Z$/);
    const [tip, w1, w2] = pathPoints(arrow);
    const back = { x: (w1.x + w2.x) / 2, y: (w1.y + w2.y) / 2 };
    assert.ok(tip.y === s0.y && back.y === s0.y, `${id}: the arrow lies on the source leg`);
    assert.ok([tip, back].every((p) => p.x > chanX && p.x < s1.x), `${id}: between the channel and the bend`);
    assert.ok(w1.x === w2.x && Math.abs(w1.y - s0.y) === Math.abs(w2.y - s0.y) && Math.abs(w1.y - s0.y) >= 2, `${id}: the arrow head is symmetric about the leg`);
    assert.ok([tip, w1, w2].every((p) => p.y > 0), `${id}: on the source's half`);
    assert.ok(Math.abs(tip.x - back.x) >= 4, `${id}: an arrow, not a bar`);
    // Conventional current: out of an N-channel's source, into a P-channel's.
    if (id === 'nmos') assert.ok(tip.x > back.x, 'N-channel: the arrow points out, away from the channel');
    else assert.ok(tip.x < back.x, 'P-channel: the arrow points in, at the channel');
  }

  // The two differ in the arrow and nothing else, so one can replace the other on a wired board.
  assert.deepEqual(SYMBOLS.pmos.pins, SYMBOLS.nmos.pins);
  assert.deepEqual(SYMBOLS.pmos.paths.slice(0, 3), SYMBOLS.nmos.paths.slice(0, 3));
  assert.notEqual(SYMBOLS.pmos.paths[3].d, SYMBOLS.nmos.paths[3].d);
  assert.deepEqual([SYMBOLS.pmos.w, SYMBOLS.pmos.h], [SYMBOLS.nmos.w, SYMBOLS.nmos.h]);
  // Gate, drain and source sit where a bipolar transistor's base, collector and emitter do.
  const place = (p: { x: number; y: number; side: string }) => [p.x, p.y, p.side];
  assert.deepEqual(['G', 'D', 'S'].map((n) => place(SYMBOLS.nmos.pins[n])), ['B', 'C', 'E'].map((n) => place(SYMBOLS.npn.pins[n])));
  assert.deepEqual([SYMBOLS.nmos.w, SYMBOLS.nmos.h], [SYMBOLS.npn.w, SYMBOLS.npn.h]);

  // Turned half round (a P-channel on the high side), the gate is on the right and the source on top.
  const q = { type: 'pmos', x: 0, y: 0, rotation: 180 };
  const tg = pinWorld(q, 'G'); const td = pinWorld(q, 'D'); const ts = pinWorld(q, 'S');
  assert.ok(Math.abs(tg.x - 26) < 1e-6 && Math.abs(tg.y) < 1e-6 && tg.side === 'right', JSON.stringify(tg));
  assert.ok(Math.abs(ts.x + 14) < 1e-6 && Math.abs(ts.y + 20) < 1e-6 && ts.side === 'top', JSON.stringify(ts));
  assert.ok(Math.abs(td.x + 14) < 1e-6 && Math.abs(td.y - 20) < 1e-6 && td.side === 'bottom', JSON.stringify(td));

  // A name that is no pin of a MOSFET is still placed, apart from G, D and S.
  const odd = pinLayout('nmos', ['G', 'D', 'S', 'Gate']);
  assert.equal(Object.keys(odd).length, 4);
  assert.ok(!['G', 'D', 'S'].some((n) => odd[n].x === odd.Gate.x && odd[n].y === odd.Gate.y), JSON.stringify(odd.Gate));
});

test('symbolFor: an op-amp by type, by part number and by name (P28 A-04.3)', () => {
  const opamp: Array<Record<string, string>> = [];
  // The three types, however they are written, with or without a name beside them.
  for (const type of ['opamp', 'op-amp', 'comparator', 'OpAmp', 'OP-AMP', 'Op-Amp', 'Comparator', 'COMPARATOR', ' op-amp ', 'op amp', 'op_amp', 'opamps', 'dual-opamp', 'dual op-amp', 'operational amplifier', 'operational-amplifier', 'voltage-comparator']) {
    opamp.push({ type }, { type, name: 'U1' }, { type, name: 'U1', value: '' }, { symbol: type, type: 'generic' }, { type: 'generic', name: type }, { name: type });
  }
  // The six part numbers as a name, whatever the type says or does not say.
  for (const pn of ['LM358', 'LM324', 'TL072', 'TL081', 'MCP6002', 'LM393']) {
    for (const name of [pn, pn.toLowerCase(), ` ${pn} `, `${pn}N`, `${pn}P`, `${pn}-I/P`, `${pn} op-amp`, `Dual ${pn}`, `${pn} (DIP-8)`]) {
      opamp.push({ type: 'generic', name }, { name }, { type: 'ic', name }, { type: 'module', name }, { type: 'sensor', name }, { type: '', name });
    }
    // As the type or the symbol itself, and beside one of the three types.
    opamp.push({ type: pn }, { type: pn.toLowerCase(), name: 'U2' }, { symbol: pn, type: 'generic' });
    for (const type of ['opamp', 'op-amp', 'comparator']) opamp.push({ type, name: pn }, { type, name: 'U1', value: pn });
  }
  opamp.push(
    { type: 'generic', name: 'TL072CP' },
    { type: 'generic', name: 'LM324N quad op-amp' },
    { type: 'generic', name: 'LM393 dual comparator' },
    { type: 'generic', name: 'Rail-to-rail op-amp' },
    { type: 'generic', name: 'Op-amp' },
    { type: 'generic', name: 'Op amp buffer' },
    { type: 'generic', name: 'Window comparator' },
    { type: 'ic', name: 'Comparator' },
    // An LM358 is not the LM35 its number starts with, and an op-amp near a sensor is still an op-amp.
    { type: 'generic', name: 'LM358 thermostat amp' },
    { type: 'opamp', name: 'LM35' },
    { type: 'comparator', name: 'Temperature alarm' },
    { type: 'op-amp', name: 'LED driver' },
  );
  for (const c of opamp) assert.equal(symbolFor(c), 'opamp', JSON.stringify(c));

  // Every one of them gets the five pins of the triangle, whichever name brought it there.
  for (const c of [{ type: 'op-amp' }, { type: 'comparator' }, { type: 'generic', name: 'LM358' }, { name: 'MCP6002' }]) {
    const names = ['IN+', 'IN-', 'OUT', 'V+', 'V-'];
    assert.deepEqual(names.map((n) => pinWorld({ ...c, x: 0, y: 0 }, n, names)), names.map((n) => pinWorld({ type: 'opamp', x: 0, y: 0 }, n, names)), JSON.stringify(c));
    assert.deepEqual(pinWorld({ ...c, x: 100, y: 50 }, 'OUT'), { x: 138, y: 50, side: 'right' }, JSON.stringify(c));
  }

  // Not an op-amp: a number that only looks like one of the six, an amplifier
  // of another kind, the logic chip that compares two numbers, a word that
  // only contains the letters.
  for (const c of [
    { type: 'generic', name: 'LM32' }, { type: 'generic', name: 'LM39' }, { type: 'generic', name: 'TL07' },
    { type: 'generic', name: 'TL08' }, { type: 'generic', name: 'MCP600' },
    { type: 'generic', name: 'LM3240' }, { type: 'generic', name: 'TL0721' }, { type: 'generic', name: 'MCP60021' },
    { type: 'generic', name: 'LM3930' }, { type: 'generic', name: 'LM317' }, { type: 'generic', name: 'MCP3008' },
    { type: 'generic', name: 'NE555' }, { type: 'generic', name: 'U1' },
    { type: 'generic', name: 'U1', value: 'LM358' },      // a value alone says nothing, as for every other symbol
    { type: 'amplifier' }, { type: 'generic', name: 'Audio amplifier' }, { type: 'generic', name: 'PAM8403 amp' },
    { type: 'generic', name: 'Preamp' }, { type: 'generic', name: 'Loop amplifier' }, { type: 'generic', name: 'Stop amp' },
    { type: 'generic', name: 'Magnitude comparator' }, { type: 'generic', name: '74HC85 4-bit magnitude comparator' },
    { type: 'digital-comparator' }, { type: 'generic', name: 'Digital comparator' },
    { type: 'generic', name: 'Compare' }, { type: 'generic', name: 'Operational' },
  ]) assert.equal(symbolFor(c), 'generic', JSON.stringify(c));

  assert.notEqual(symbolFor({ type: 'generic', name: 'LM3580' }), 'opamp', 'a longer number is another part');

  // A type that names another symbol wins over an op-amp's number in the name.
  assert.equal(symbolFor({ type: 'resistor', name: 'LM358' }), 'resistor');
  assert.equal(symbolFor({ type: 'led', name: 'Comparator output' }), 'led');
  assert.equal(symbolFor({ type: 'npn', name: 'Op-amp booster' }), 'npn');
  assert.equal(symbolFor({ type: 'esp32', name: 'LM393' }), 'cpu');
  // The LM35 is still the temperature sensor.
  for (const c of [{ type: 'generic', name: 'LM35' }, { type: 'lm35' }, { type: 'generic', name: 'LM35DZ' }, { type: 'generic', name: 'LM35 temperature sensor' }]) {
    assert.equal(symbolFor(c), 'thermo', JSON.stringify(c));
  }
});

test('the op-amp names take nothing from the symbols that were there before (P28 A-04.3)', () => {
  const still: Array<[Record<string, string>, string]> = [
    [{ type: 'ground' }, 'ground'], [{ type: 'generic', name: 'GND' }, 'ground'], [{ type: 'vss' }, 'ground'],
    [{ type: 'power' }, 'power'], [{ type: 'generic', name: '5V' }, 'power'], [{ type: 'generic', name: '3V3' }, 'power'], [{ type: 'battery' }, 'power'],
    [{ type: 'esp32' }, 'cpu'], [{ type: 'module', name: 'Arduino Uno' }, 'cpu'], [{ type: 'generic', name: 'STM32 dev-board' }, 'cpu'], [{ type: 'microcontroller' }, 'cpu'],
    [{ type: 'dht22' }, 'thermo'], [{ type: 'generic', name: 'DS18B20' }, 'thermo'], [{ type: 'generic', name: 'Temperature sensor' }, 'thermo'], [{ type: 'generic', name: 'SHT31' }, 'thermo'],
    [{ type: 'bmp280' }, 'gauge'], [{ type: 'generic', name: 'Pressure sensor' }, 'gauge'],
    [{ type: 'oled' }, 'display'], [{ type: 'generic', name: 'LCD 16x2' }, 'display'],
    [{ type: 'led' }, 'led'], [{ type: 'generic', name: 'LED' }, 'led'], [{ type: 'rgb-led' }, 'led'],
    [{ type: 'resistor' }, 'resistor'], [{ type: 'generic', name: 'Resistor' }, 'resistor'],
    [{ type: 'capacitor' }, 'capacitor'], [{ type: 'generic', name: 'Capacitor' }, 'capacitor'],
    [{ type: 'diode' }, 'diode'], [{ type: 'generic', name: '1N4148' }, 'diode'], [{ type: 'generic', name: 'Zener' }, 'diode'],
    [{ type: 'inductor' }, 'inductor'], [{ type: 'coil' }, 'inductor'],
    [{ type: 'npn' }, 'npn'], [{ type: 'generic', name: '2N2222' }, 'npn'], [{ type: 'transistor' }, 'npn'],
    [{ type: 'pnp' }, 'pnp'], [{ type: 'generic', name: 'BC557' }, 'pnp'],
    [{ type: 'nmos' }, 'nmos'], [{ type: 'generic', name: '2N7000' }, 'nmos'], [{ type: 'mosfet' }, 'nmos'],
    [{ type: 'pmos' }, 'pmos'], [{ type: 'generic', name: 'BS250' }, 'pmos'],
    [{ type: 'button' }, 'button'], [{ type: 'generic', name: 'Tact switch' }, 'button'],
    [{ type: 'buzzer' }, 'speaker'], [{ type: 'generic', name: 'Piezo' }, 'speaker'],
    [{ type: 'potentiometer' }, 'dial'], [{ type: 'generic', name: 'Trimmer' }, 'dial'],
    [{ type: 'generic' }, 'generic'], [{ type: 'generic', name: 'Mystery part' }, 'generic'], [{}, 'generic'], [{ type: 'ic', name: 'U7' }, 'generic'],
  ];
  for (const [c, id] of still) assert.equal(symbolFor(c), id, JSON.stringify(c));
  // Every symbol in the library is covered above, and each still answers to its own id.
  assert.deepEqual([...new Set(still.map(([, id]) => id))].sort(), Object.keys(SYMBOLS).filter((id) => id !== 'opamp').sort());
  for (const id of Object.keys(SYMBOLS)) {
    assert.equal(symbolFor({ type: id }), id, id);
    if (id !== 'generic') assert.equal(symbolFor({ symbol: id, type: 'generic' }), id, id);
  }
});

test('opamp symbol: a triangle pointing at the output, five pins, the inverting input on top, every pin at the outer end of a lead that reaches the triangle (P28 A-04.1, A-04.2)', () => {
  const def = SYMBOLS.opamp;
  assert.ok(def);
  assert.equal(symbolFor({ type: 'opamp' }), 'opamp');
  assert.equal(symbolFor({ symbol: 'opamp', type: 'generic' }), 'opamp');
  assert.ok(def.w <= PART_W && def.h <= PART_H, 'fits the part box');
  const names = ['IN-', 'IN+', 'OUT', 'V+', 'V-'];
  assert.deepEqual(Object.keys(def.pins), names, 'two inputs, the output and the two supplies');
  assert.equal(def.names, undefined, 'the five names are the only names of its pins');

  // All five pins are drawn whether or not a net names them, and a wired board adds none.
  assert.deepEqual(pinLayout('opamp', []), def.pins);
  const map = pinLayout('opamp', names);
  assert.deepEqual(map, def.pins);
  for (const n of names) {
    const p = map[n];
    assert.ok(Math.abs(p.x) <= def.w / 2 && Math.abs(p.y) <= def.h / 2, `${n} is inside the symbol`);
    assert.deepEqual(pinWorld({ type: 'opamp', x: 300, y: 200, rotation: 0 }, n, names), { x: 300 + p.x, y: 200 + p.y, side: p.side }, `${n} on the sheet`);
  }
  assert.deepEqual(map['IN-'], { x: -38, y: -10, side: 'left' });
  assert.deepEqual(map['IN+'], { x: -38, y: 10, side: 'left' });
  assert.deepEqual(map.OUT, { x: 38, y: 0, side: 'right' });
  assert.deepEqual(map['V+'], { x: 0, y: -22, side: 'top', id: 'V+', pos: 'right' });
  assert.deepEqual(map['V-'], { x: 0, y: 22, side: 'bottom', id: 'V−', pos: 'right' });
  assert.ok(map['IN-'].y < map['IN+'].y, 'the inverting input is above the non-inverting one');
  assert.deepEqual([map['IN-'].x, map['IN-'].y], [map['IN+'].x, -map['IN+'].y], 'the two inputs mirror each other about the centre line');
  assert.equal(map['IN-'].x, -def.w / 2, 'the inputs are at the left edge');
  assert.equal(map.OUT.x, def.w / 2, 'the output is at the right edge');
  assert.equal(map['V+'].y, -def.h / 2, 'V+ is at the top edge');
  assert.equal(map['V-'].y, def.h / 2, 'V- is at the bottom edge');
  assert.deepEqual([map['V+'].x, map['V+'].y], [map['V-'].x, -map['V-'].y], 'the two supplies mirror each other about the centre line');
  // Far enough apart that two pin dots, or a wire and the next pin, never touch.
  for (const a of names) for (const b of names) {
    if (a < b) assert.ok(Math.hypot(map[a].x - map[b].x, map[a].y - map[b].y) >= 20, `${a} and ${b} are apart`);
  }
  // The inputs are told apart by the marks inside the triangle; the supplies carry their names.
  assert.deepEqual(['IN-', 'IN+', 'OUT'].map((n) => map[n].id), [undefined, undefined, undefined]);

  assert.deepEqual(def.paths.map((p) => !!p.fill), [false, false, false, false], 'outline, leads, marks, supply leads: nothing filled');
  assert.ok(def.paths.every((p) => !/[aAcCqQ]/.test(p.d)), 'straight strokes only');
  const [triangle, leads, marks, supplies] = def.paths.map((p) => p.d);

  // The triangle: a vertical base on the left, the apex on the centre line to the right.
  assert.match(triangle, /Z$/);
  const [top, bottom, apex] = pathPoints(triangle);
  assert.equal(pathPoints(triangle).length, 3, triangle);
  assert.ok(top.x === bottom.x && top.y === -bottom.y && top.y < 0, 'the base is vertical and centred');
  assert.ok(apex.y === 0 && apex.x > top.x, 'the apex points right, on the centre line');
  assert.ok(bottom.y <= def.h / 2 && apex.x < def.w / 2, 'the triangle is inside the symbol');
  // Half the triangle's height at x: where its sloping sides are.
  const slope = (x: number) => bottom.y * (apex.x - x) / (apex.x - top.x);

  // The leads: each input pin level to the base, the apex level to the output pin.
  const l = pathPoints(leads);
  assert.equal(l.length, 6, leads);
  assert.deepEqual(l[0], { x: map['IN-'].x, y: map['IN-'].y }, 'a lead starts on IN-');
  assert.deepEqual(l[1], { x: top.x, y: map['IN-'].y }, 'and ends on the base');
  assert.deepEqual(l[2], { x: map['IN+'].x, y: map['IN+'].y }, 'a lead starts on IN+');
  assert.deepEqual(l[3], { x: top.x, y: map['IN+'].y }, 'and ends on the base');
  assert.deepEqual(l[4], apex, 'the output lead starts on the apex');
  assert.deepEqual(l[5], { x: map.OUT.x, y: map.OUT.y }, 'and ends on OUT');
  assert.ok(Math.abs(map['IN-'].y) < bottom.y, 'the input leads meet the base between its corners');
  assert.ok(l[1].x - l[0].x >= 12 && l[5].x - l[4].x >= 12, 'every lead is long enough to see');

  // The supply leads: each supply pin straight down or up to the sloping side, and no further.
  const s = pathPoints(supplies);
  assert.equal(s.length, 4, supplies);
  assert.deepEqual(s[0], { x: map['V+'].x, y: map['V+'].y }, 'a lead starts on V+');
  assert.deepEqual(s[1], { x: map['V+'].x, y: -slope(map['V+'].x) }, 'and ends on the upper side');
  assert.deepEqual(s[2], { x: map['V-'].x, y: map['V-'].y }, 'a lead starts on V-');
  assert.deepEqual(s[3], { x: map['V-'].x, y: slope(map['V-'].x) }, 'and ends on the lower side');
  assert.ok(map['V+'].x > top.x && map['V+'].x < apex.x, 'the supplies are over the triangle, not beside it');
  assert.ok(s[1].y - s[0].y >= 8 && s[2].y - s[3].y >= 8, 'the supply leads are long enough to see');

  // The marks: a minus beside the upper input and a plus beside the lower, both inside the triangle.
  const inside = (p: { x: number; y: number }) => p.x - top.x >= 2 && slope(p.x) - Math.abs(p.y) >= 2;
  const m = pathPoints(marks);
  assert.equal(m.length, 6, marks);
  assert.ok(m.every(inside), 'the marks are clear of the outline');
  assert.ok(m.every((p) => map['V+'].x - p.x >= 6), 'and of the supply leads');
  const [minusA, minusB, plusA, plusB, plusC, plusD] = m;
  assert.ok(minusA.y === map['IN-'].y && minusB.y === map['IN-'].y && minusB.x > minusA.x, 'a level stroke at the height of IN-: the minus');
  assert.ok(plusA.y === map['IN+'].y && plusB.y === map['IN+'].y, 'a level stroke at the height of IN+');
  assert.ok(plusC.x === plusD.x && plusC.x === (plusA.x + plusB.x) / 2 && (plusC.y + plusD.y) / 2 === plusA.y, 'crossed at its middle by an upright one: the plus');
  assert.equal(plusB.x - plusA.x, plusD.y - plusC.y, 'the plus has equal arms');
  assert.equal(m.filter((p) => p.y < 0).length, 2, 'nothing but the minus in the upper half');

  // Where a wire connects: at the pin itself, the outer end of its lead, and it
  // leaves away from the triangle, whichever way the part is turned.
  const turn = { left: 'top', top: 'right', right: 'bottom', bottom: 'left' } as Record<string, string>;
  const vec = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] } as Record<string, number[]>;
  for (const rotation of [0, 90, 180, 270]) {
    const u = { type: 'opamp', x: 300, y: 200, rotation };
    const seen = new Set<string>();
    for (const n of names) {
      let { x, y, side } = map[n] as { x: number; y: number; side: string };
      for (let i = 0; i < rotation / 90; i++) { [x, y] = [-y, x]; side = turn[side]; }
      const w = pinWorld(u, n, names);
      assert.ok(Math.abs(w.x - (300 + x)) < 1e-6 && Math.abs(w.y - (200 + y)) < 1e-6 && w.side === side, `${n} turned ${rotation}: ${JSON.stringify(w)}`);
      seen.add(`${Math.round(w.x)},${Math.round(w.y)}`);
      // A wire to somewhere far off starts on the pin and first runs straight out of the symbol.
      const far = { x: 300 + 400 * vec[side][0] + 90, y: 200 + 400 * vec[side][1] + 90, side: 'left' as const };
      const route = routePair(w, far);
      assert.ok(Math.abs(route[0].x - w.x) < 1e-6 && Math.abs(route[0].y - w.y) < 1e-6, `${n} turned ${rotation}: the wire starts on the pin`);
      assert.ok(Math.abs(route[1].x - (w.x + 16 * vec[side][0])) < 1e-6 && Math.abs(route[1].y - (w.y + 16 * vec[side][1])) < 1e-6, `${n} turned ${rotation}: it leaves straight out`);
      assert.ok(Math.hypot(route[1].x - 300, route[1].y - 200) > Math.hypot(w.x - 300, w.y - 200) + 10, `${n} turned ${rotation}: away from the triangle`);
    }
    assert.equal(seen.size, 5, `turned ${rotation}: five separate connection points`);
  }
  // Turned half round, the inputs are on the right with the inverting one below, and V+ is underneath.
  const u = { type: 'opamp', x: 0, y: 0, rotation: 180 };
  const tn = pinWorld(u, 'IN-'); const tp = pinWorld(u, 'IN+'); const to = pinWorld(u, 'OUT'); const tv = pinWorld(u, 'V+');
  assert.ok(Math.abs(tn.x - 38) < 1e-6 && Math.abs(tn.y - 10) < 1e-6 && tn.side === 'right', JSON.stringify(tn));
  assert.ok(Math.abs(tp.x - 38) < 1e-6 && Math.abs(tp.y + 10) < 1e-6 && tp.side === 'right', JSON.stringify(tp));
  assert.ok(Math.abs(to.x + 38) < 1e-6 && Math.abs(to.y) < 1e-6 && to.side === 'left', JSON.stringify(to));
  assert.ok(Math.abs(tv.x) < 1e-6 && Math.abs(tv.y - 22) < 1e-6 && tv.side === 'bottom', JSON.stringify(tv));

  // A net through a pin ends on that pin: the output fed back to IN-.
  const amp = { type: 'opamp', x: 300, y: 200, rotation: 0 };
  const fb = routeNet([pinWorld(amp, 'OUT', names), pinWorld(amp, 'IN-', names)]);
  assert.deepEqual(fb.pts[0], { x: 262, y: 190 });
  assert.deepEqual(fb.pts[fb.pts.length - 1], { x: 338, y: 200 });

  // A name that is no pin of an op-amp is still placed, apart from the five.
  const odd = pinLayout('opamp', [...names, 'NC']);
  assert.equal(Object.keys(odd).length, 6);
  assert.ok(names.every((n) => Math.hypot(odd[n].x - odd.NC.x, odd[n].y - odd.NC.y) >= 8), JSON.stringify(odd.NC));
});

// The three types and the six part numbers that mean an op-amp (P28 A-04).
const OPAMP_TYPES = ['opamp', 'op-amp', 'comparator'];
const OPAMP_NAMES = ['LM358', 'LM324', 'TL072', 'TL081', 'MCP6002', 'LM393'];
const OPAMP_PINS = ['IN+', 'IN-', 'OUT', 'V+', 'V-'];

test('op-amp on the sheet: every alias and part number draws the one symbol with its five exact pins (P28 A-04.4)', () => {
  const parts: Array<Record<string, string>> = [
    ...OPAMP_TYPES.map((type) => ({ type })),
    ...OPAMP_TYPES.map((type) => ({ type: type.toUpperCase(), name: 'U1' })),
    ...OPAMP_TYPES.map((type) => ({ symbol: type, type: 'generic' })),
    ...OPAMP_NAMES.map((name) => ({ type: 'generic', name })),
    ...OPAMP_NAMES.map((name) => ({ name: name.toLowerCase() })),
    ...OPAMP_NAMES.map((name) => ({ type: 'opamp', name: 'U1', value: name })),
  ];
  assert.equal(parts.length, 3 * OPAMP_TYPES.length + 3 * OPAMP_NAMES.length);
  const def = SYMBOLS.opamp;
  for (const c of parts) {
    const at = JSON.stringify(c);
    const id = symbolFor(c);
    assert.equal(id, 'opamp', at);
    assert.equal(SYMBOLS[id], def, `${at}: one symbol, not a copy`);
    // The five pins, by exactly these names, whether or not a net names them.
    for (const wired of [[], OPAMP_PINS, ['OUT'], ['V+', 'V-'], ['IN-', 'IN+']]) {
      const map = pinLayout(id, wired);
      assert.deepEqual(Object.keys(map).sort(), [...OPAMP_PINS].sort(), `${at} wired ${wired.join(' ') || 'nowhere'}: five pins`);
      for (const n of OPAMP_PINS) assert.deepEqual(map[n], def.pins[n], `${at}.${n}`);
    }
    // On the sheet, at the place the fabrication fixtures put a part.
    const u = { ...c, x: 520, y: 220 };
    assert.deepEqual(pinWorld(u, 'IN-', OPAMP_PINS), { x: 482, y: 210, side: 'left' }, `${at}.IN-`);
    assert.deepEqual(pinWorld(u, 'IN+', OPAMP_PINS), { x: 482, y: 230, side: 'left' }, `${at}.IN+`);
    assert.deepEqual(pinWorld(u, 'OUT', OPAMP_PINS), { x: 558, y: 220, side: 'right' }, `${at}.OUT`);
    assert.deepEqual(pinWorld(u, 'V+', OPAMP_PINS), { x: 520, y: 198, side: 'top' }, `${at}.V+`);
    assert.deepEqual(pinWorld(u, 'V-', OPAMP_PINS), { x: 520, y: 242, side: 'bottom' }, `${at}.V-`);
    // A pin asked for on a part with no nets, or with only some of its pins wired, is at the same place.
    assert.deepEqual(pinWorld(u, 'V+'), { x: 520, y: 198, side: 'top' }, at);
    assert.deepEqual(pinWorld(u, 'IN+', ['OUT']), { x: 482, y: 230, side: 'left' }, at);
  }

  // The symbol itself: a size inside the part box, drawable strokes, a thumbnail that fits.
  assert.deepEqual(Object.keys(def.pins).sort(), [...OPAMP_PINS].sort());
  assert.deepEqual([def.w, def.h], [76, 44]);
  assert.ok(def.w <= PART_W && def.h <= PART_H, 'fits the part box');
  assert.equal(def.w, SYMBOLS.resistor.w, 'as wide as a resistor, so their pins line up');
  assert.ok(def.paths.length > 0 && def.paths.every((p) => typeof p.d === 'string' && p.d.startsWith('M')), 'paths');
  assert.equal(def.paths[0].d, 'M-20,-20 V20 L20,0 Z', 'the triangle points at the output');
  assert.equal(def.pinLayout, undefined, 'its pins are placed by name, not spread like a chip\'s');
  assert.ok(miniScale('opamp') > 0 && miniScale('opamp') * def.w <= 26 && miniScale('opamp') * def.h <= 26, 'the thumbnail fits its box');
});

test('op-amp pin names are exact: a near name is another pin, never one of the five (P28 A-04.4)', () => {
  const def = SYMBOLS.opamp;
  assert.equal(def.names, undefined, 'no other names for its pins');
  // Each of these is close to a pin's name and is not it: wrong case, a space, the
  // typographic minus, a supply's usual name, a bare sign, a number.
  const near = ['in+', 'in-', 'In+', 'IN +', 'IN -', 'IN−', 'INP', 'INN', '+IN', '-IN', '+', '-', 'out', 'Out', 'OUTPUT', 'v+', 'v-', 'V +', 'V−', 'VCC', 'VEE', 'VDD', 'VSS', 'GND', '1', '3', '8', 'Pin1'];
  for (const name of near) {
    assert.ok(!OPAMP_PINS.includes(name), name);
    const map = pinLayout('opamp', [...OPAMP_PINS, name]);
    assert.deepEqual(Object.keys(map).sort(), [...OPAMP_PINS, name].sort(), `${name}: a sixth pin`);
    for (const n of OPAMP_PINS) {
      assert.deepEqual(map[n], def.pins[n], `${name}: ${n} stays where it is`);
      assert.ok(Math.hypot(map[n].x - map[name].x, map[n].y - map[name].y) >= 8, `${name} is apart from ${n}: ${JSON.stringify(map[name])}`);
    }
    assert.equal(map[name].id, undefined, `${name} borrows no label`);
    // Wired alone, it replaces none of the five.
    assert.deepEqual(Object.keys(pinLayout('opamp', [name])).sort(), [...OPAMP_PINS, name].sort(), `${name} alone`);
  }
  // The exact names, each alone and in any order, are the symbol's own pins.
  for (const n of OPAMP_PINS) assert.deepEqual(pinLayout('opamp', [n]), def.pins, n);
  assert.deepEqual(pinLayout('opamp', [...OPAMP_PINS].reverse()), pinLayout('opamp', OPAMP_PINS));
});

test('op-amp inputs: IN- above IN+ on the left, level with the marks, the output opposite and half way between (P28 A-04.4)', () => {
  const p = pinLayout('opamp', OPAMP_PINS);
  assert.deepEqual([p['IN-'].x, p['IN-'].y, p['IN-'].side], [-38, -10, 'left']);
  assert.deepEqual([p['IN+'].x, p['IN+'].y, p['IN+'].side], [-38, 10, 'left']);
  assert.ok(p['IN-'].y < 0 && p['IN+'].y > 0, 'the inverting input is in the upper half, the non-inverting in the lower');
  assert.equal(p['IN-'].x, p['IN+'].x, 'one above the other');
  assert.equal(p['IN-'].y, -p['IN+'].y, 'the same distance from the centre line');
  assert.equal(p['IN+'].y - p['IN-'].y, 20, 'two grid steps apart, room for a wire to each');
  assert.equal(p.OUT.y, (p['IN-'].y + p['IN+'].y) / 2, 'the output is level with the middle of the inputs');
  assert.equal(p.OUT.x, -p['IN-'].x, 'and as far right as they are left');
  assert.ok(p['V+'].y < p['IN-'].y && p['V-'].y > p['IN+'].y, 'the supplies are above and below both inputs');
  assert.ok(p['V+'].x > p['IN-'].x && p['V+'].x < p.OUT.x, 'and between the inputs and the output');
  // The marks say which input is which where no name is drawn: the minus is
  // the one stroke in the upper half, level with IN-.
  const marks = pathPoints(SYMBOLS.opamp.paths[2].d);
  assert.deepEqual(marks.filter((m) => m.y < 0).map((m) => m.y), [p['IN-'].y, p['IN-'].y], 'the minus is level with IN-');
  assert.ok(marks.filter((m) => m.y > 0).length === 4 && marks.filter((m) => m.y === p['IN+'].y).length === 2, 'the plus is centred on the height of IN+');
  // On a sheet the same holds, wherever the part is.
  for (const [x, y] of [[0, 0], [300, 200], [-120, 45], [1000.5, 7.25]]) {
    const u = { type: 'opamp', x, y };
    const n = pinWorld(u, 'IN-', OPAMP_PINS); const q = pinWorld(u, 'IN+', OPAMP_PINS); const o = pinWorld(u, 'OUT', OPAMP_PINS);
    assert.deepEqual([n, q, o], [{ x: x - 38, y: y - 10, side: 'left' }, { x: x - 38, y: y + 10, side: 'left' }, { x: x + 38, y, side: 'right' }]);
    assert.ok(n.y < q.y, 'IN- is drawn above IN+');
  }
});

test('op-amp turned: every pin at its place and facing out, at each quarter turn and between (P28 A-04.4)', () => {
  // [x, y, side] of IN-, IN+, OUT, V+, V- about the part's centre.
  const turned: Record<number, Array<[number, number, string]>> = {
    0: [[-38, -10, 'left'], [-38, 10, 'left'], [38, 0, 'right'], [0, -22, 'top'], [0, 22, 'bottom']],
    90: [[10, -38, 'top'], [-10, -38, 'top'], [0, 38, 'bottom'], [22, 0, 'right'], [-22, 0, 'left']],
    180: [[38, 10, 'right'], [38, -10, 'right'], [-38, 0, 'left'], [0, 22, 'bottom'], [0, -22, 'top']],
    270: [[-10, 38, 'bottom'], [10, 38, 'bottom'], [0, -38, 'top'], [-22, 0, 'left'], [22, 0, 'right']],
  };
  const names = ['IN-', 'IN+', 'OUT', 'V+', 'V-'];
  const close = (w: { x: number; y: number; side: string } | null, x: number, y: number, side: string, at: string) => {
    assert.ok(w && Math.abs(w.x - x) < 1e-6 && Math.abs(w.y - y) < 1e-6 && w.side === side, `${at}: ${JSON.stringify(w)}, expected ${x},${y} ${side}`);
  };
  for (const [rotation, places] of Object.entries(turned)) {
    for (const c of [{ type: 'opamp' }, { type: 'op-amp' }, { type: 'comparator' }, { type: 'generic', name: 'LM358' }, { type: 'generic', name: 'TL072' }]) {
      const u = { ...c, x: 300, y: 200, rotation: Number(rotation) };
      names.forEach((n, i) => close(pinWorld(u, n, OPAMP_PINS), 300 + places[i][0], 200 + places[i][1], places[i][2], `${JSON.stringify(c)} ${n} turned ${rotation}`));
    }
  }
  // The same turn written another way lands on the same places.
  for (const [rotation, same] of [[-90, 270], [360, 0], [450, 90], [-180, 180], ['90', 90], [undefined, 0], [null, 0], ['', 0]] as Array<[unknown, number]>) {
    names.forEach((n, i) => close(pinWorld({ type: 'opamp', x: 0, y: 0, rotation } as never, n, OPAMP_PINS), turned[same][i][0], turned[same][i][1], turned[same][i][2], `${n} turned ${String(rotation)}`));
  }
  // What the turns mean for the inputs: IN- above IN+ upright, to its right
  // after a quarter turn, below it turned half round, to its left after three.
  const at = (rotation: number, n: string) => pinWorld({ type: 'opamp', x: 0, y: 0, rotation }, n, OPAMP_PINS);
  assert.ok(at(0, 'IN-').y < at(0, 'IN+').y);
  assert.ok(at(90, 'IN-').x > at(90, 'IN+').x);
  assert.ok(at(180, 'IN-').y > at(180, 'IN+').y);
  assert.ok(at(270, 'IN-').x < at(270, 'IN+').x);
  // Turning moves no pin nearer the centre or nearer another pin, at any angle.
  const flat = SYMBOLS.opamp.pins;
  for (const rotation of [0, 15, 30, 45, 60, 90, 135, 180, 225, 270, 315, 359]) {
    const w = names.map((n) => at(rotation, n));
    names.forEach((n, i) => {
      assert.ok(Math.abs(Math.hypot(w[i].x, w[i].y) - Math.hypot(flat[n].x, flat[n].y)) < 1e-6, `${n} turned ${rotation}: its distance from the centre`);
      const a = rotation * Math.PI / 180;
      close(w[i], flat[n].x * Math.cos(a) - flat[n].y * Math.sin(a), flat[n].x * Math.sin(a) + flat[n].y * Math.cos(a), w[i].side, `${n} turned ${rotation}`);
      for (let j = i + 1; j < names.length; j++) {
        assert.ok(Math.abs(Math.hypot(w[i].x - w[j].x, w[i].y - w[j].y) - Math.hypot(flat[n].x - flat[names[j]].x, flat[n].y - flat[names[j]].y)) < 1e-6, `${n} to ${names[j]} turned ${rotation}`);
      }
    });
    assert.equal(new Set(w.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`)).size, 5, `turned ${rotation}: five places`);
  }
  // Between quarter turns a pin faces whichever of the four ways is nearest.
  assert.deepEqual(names.map((n) => at(30, n).side), ['left', 'left', 'right', 'top', 'bottom']);
  assert.deepEqual(names.map((n) => at(60, n).side), ['top', 'top', 'bottom', 'right', 'left']);
  // A pin that is not the symbol's turns with the part too.
  const extra = pinLayout('opamp', [...OPAMP_PINS, 'NC']).NC;
  close(pinWorld({ type: 'opamp', x: 0, y: 0, rotation: 180 }, 'NC', [...OPAMP_PINS, 'NC']), -extra.x, -extra.y, extra.side === 'right' ? 'left' : 'right', 'NC turned 180');
});

test('the diode, inductor, transistor and MOSFET symbols are as they were before the op-amp (P28 A-04.4)', () => {
  // Each symbol as it was drawn at A-03, stroke for stroke and pin for pin.
  const before: Record<string, { w: number; h: number; paths: Array<{ d: string; fill?: boolean }>; pins: Record<string, object>; names?: Record<string, string> }> = {
    diode: {
      w: 76, h: 20,
      paths: [{ d: 'M-38,0 H-8 M8,0 H38' }, { d: 'M-8,-9 L8,0 L-8,9 Z', fill: true }, { d: 'M8,-9 V9' }],
      pins: { A: { x: -38, y: 0, side: 'left', id: 'A', pos: 'top' }, K: { x: 38, y: 0, side: 'right', id: 'K', pos: 'top' } },
      names: { a: 'A', anode: 'A', pin1: 'A', k: 'K', cathode: 'K', pin2: 'K' },
    },
    inductor: {
      w: 76, h: 20,
      paths: [{ d: 'M-38,0 H-28 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 a7,7 0 0 1 14,0 H38' }],
      pins: { 1: { x: -38, y: 0, side: 'left', pos: 'bottom' }, 2: { x: 38, y: 0, side: 'right', pos: 'bottom' } },
      names: { pin1: '1', pin2: '2' },
    },
    npn: {
      w: 52, h: 40,
      paths: [{ d: 'M-7,0 a15,15 0 1 0 30,0 a15,15 0 1 0 -30,0' }, { d: 'M-26,0 H0 M0,-9 V9' }, { d: 'M0,-4 L14,-12 V-20 M0,4 L14,12 V20' }, { d: 'M14,12 L6.4,11.1 L9.4,5.9 Z', fill: true }],
      pins: { B: { x: -26, y: 0, side: 'left', id: 'B', pos: 'top' }, C: { x: 14, y: -20, side: 'top', id: 'C', pos: 'right' }, E: { x: 14, y: 20, side: 'bottom', id: 'E', pos: 'right' } },
    },
    pnp: {
      w: 52, h: 40,
      paths: [{ d: 'M-7,0 a15,15 0 1 0 30,0 a15,15 0 1 0 -30,0' }, { d: 'M-26,0 H0 M0,-9 V9' }, { d: 'M0,-4 L14,-12 V-20 M0,4 L14,12 V20' }, { d: 'M1.7,5 L6.3,11.1 L9.3,5.9 Z', fill: true }],
      pins: { B: { x: -26, y: 0, side: 'left', id: 'B', pos: 'top' }, C: { x: 14, y: -20, side: 'top', id: 'C', pos: 'right' }, E: { x: 14, y: 20, side: 'bottom', id: 'E', pos: 'right' } },
    },
    nmos: {
      w: 52, h: 40,
      paths: [{ d: 'M-26,0 H-6 M-6,-9 V9' }, { d: 'M0,-12 V12' }, { d: 'M0,-8 H14 V-20 M0,8 H14 V20' }, { d: 'M12,8 L5,5 L5,11 Z', fill: true }],
      pins: { G: { x: -26, y: 0, side: 'left', id: 'G', pos: 'top' }, D: { x: 14, y: -20, side: 'top', id: 'D', pos: 'right' }, S: { x: 14, y: 20, side: 'bottom', id: 'S', pos: 'right' } },
    },
    pmos: {
      w: 52, h: 40,
      paths: [{ d: 'M-26,0 H-6 M-6,-9 V9' }, { d: 'M0,-12 V12' }, { d: 'M0,-8 H14 V-20 M0,8 H14 V20' }, { d: 'M2,8 L9,5 L9,11 Z', fill: true }],
      pins: { G: { x: -26, y: 0, side: 'left', id: 'G', pos: 'top' }, D: { x: 14, y: -20, side: 'top', id: 'D', pos: 'right' }, S: { x: 14, y: 20, side: 'bottom', id: 'S', pos: 'right' } },
    },
  };
  for (const [id, was] of Object.entries(before)) {
    assert.deepEqual(SYMBOLS[id], was, id);
    assert.deepEqual(Object.keys(SYMBOLS[id].pins), Object.keys(was.pins), `${id}: pins in the same order`);
    assert.deepEqual(pinLayout(id, Object.keys(was.pins)), was.pins, `${id}: laid out as defined`);
    // None of them has a pin by an op-amp's name, and an op-amp's pin on one of them is an added pin.
    for (const n of OPAMP_PINS) {
      assert.equal(SYMBOLS[id].pins[n], undefined, `${id}.${n}`);
      assert.equal(Object.keys(pinLayout(id, [...Object.keys(was.pins), n])).length, Object.keys(was.pins).length + 1, `${id} with ${n}`);
    }
  }
  // The library: the op-amp is the one symbol added, between the MOSFETs and the supply.
  assert.deepEqual(Object.keys(SYMBOLS), ['resistor', 'capacitor', 'led', 'diode', 'inductor', 'npn', 'pnp', 'nmos', 'pmos', 'opamp', 'power', 'ground', 'thermo', 'gauge', 'display', 'cpu', 'button', 'speaker', 'dial', 'generic']);

  // The parts that drew as each of them still do, with an op-amp's words nowhere near them.
  const still: Array<[Record<string, string>, string]> = [
    [{ type: 'diode' }, 'diode'], [{ type: 'zener' }, 'diode'], [{ type: 'schottky' }, 'diode'], [{ type: 'generic', name: '1N4148' }, 'diode'],
    [{ type: 'generic', name: '1N4007' }, 'diode'], [{ type: 'generic', name: '1N5819 Schottky' }, 'diode'], [{ type: 'generic', name: '1N4148 switching diode' }, 'diode'],
    [{ type: 'inductor' }, 'inductor'], [{ type: 'coil' }, 'inductor'], [{ type: 'generic', name: 'Inductor' }, 'inductor'], [{ type: 'generic', name: 'Radial inductor' }, 'inductor'],
    [{ type: 'npn' }, 'npn'], [{ type: 'transistor' }, 'npn'], [{ type: 'bjt' }, 'npn'], [{ type: 'generic', name: '2N2222' }, 'npn'], [{ type: 'generic', name: '2N3904' }, 'npn'],
    [{ type: 'generic', name: 'BC547' }, 'npn'], [{ type: 'generic', name: 'BC337' }, 'npn'], [{ type: 'transistor', name: 'Q1', value: 'BC547' }, 'npn'],
    [{ type: 'pnp' }, 'pnp'], [{ type: 'generic', name: '2N3906' }, 'pnp'], [{ type: 'generic', name: 'BC557' }, 'pnp'], [{ type: 'generic', name: 'BC327' }, 'pnp'], [{ type: 'transistor', name: 'Q1', value: '2N3906' }, 'pnp'],
    [{ type: 'nmos' }, 'nmos'], [{ type: 'mosfet' }, 'nmos'], [{ type: 'generic', name: '2N7000' }, 'nmos'], [{ type: 'generic', name: '2N7002' }, 'nmos'], [{ type: 'generic', name: 'BS170' }, 'nmos'],
    [{ type: 'generic', name: 'IRLZ44N' }, 'nmos'], [{ type: 'generic', name: 'IRF540' }, 'nmos'], [{ type: 'transistor', name: 'N-channel MOSFET' }, 'nmos'],
    [{ type: 'pmos' }, 'pmos'], [{ type: 'generic', name: 'BS250' }, 'pmos'], [{ type: 'generic', name: 'IRF9540' }, 'pmos'], [{ type: 'generic', name: 'AO3401' }, 'pmos'], [{ type: 'mosfet', name: 'P-channel' }, 'pmos'],
    // The kinds that kept the box keep it.
    [{ type: 'transistor', name: 'JFET' }, 'generic'], [{ type: 'generic', name: 'Phototransistor' }, 'generic'], [{ type: 'generic', name: 'N-channel' }, 'generic'],
  ];
  for (const [c, id] of still) assert.equal(symbolFor(c), id, JSON.stringify(c));
  // Named beside an op-amp, each is still itself when its type says so, and an op-amp when only the name speaks.
  for (const id of Object.keys(before)) {
    assert.equal(symbolFor({ type: id, name: 'LM358' }), id);
    assert.equal(symbolFor({ type: id, name: 'Comparator input' }), id);
    assert.equal(symbolFor({ symbol: id, type: 'opamp' }), id, 'a symbol field wins over the type');
  }
  assert.equal(symbolFor({ type: 'generic', name: 'Op-amp input protection diode' }), 'opamp', 'the first rule that fits takes the name, as it always has');

  // Their pins on the sheet, upright and turned a quarter, where they were.
  const on = (c: Record<string, unknown>, pin: string) => { const w = pinWorld({ x: 100, y: 100, ...c }, pin); return [Math.round(w.x * 1e6) / 1e6, Math.round(w.y * 1e6) / 1e6, w.side]; };
  assert.deepEqual([on({ type: 'diode' }, 'A'), on({ type: 'diode' }, 'K')], [[62, 100, 'left'], [138, 100, 'right']]);
  assert.deepEqual([on({ type: 'diode', rotation: 90 }, 'A'), on({ type: 'diode', rotation: 90 }, 'K')], [[100, 62, 'top'], [100, 138, 'bottom']]);
  assert.deepEqual([on({ type: 'inductor' }, '1'), on({ type: 'inductor' }, '2')], [[62, 100, 'left'], [138, 100, 'right']]);
  assert.deepEqual([on({ type: 'inductor', rotation: 90 }, '1'), on({ type: 'inductor', rotation: 90 }, '2')], [[100, 62, 'top'], [100, 138, 'bottom']]);
  for (const [type, pins] of [['npn', ['B', 'C', 'E']], ['pnp', ['B', 'C', 'E']], ['nmos', ['G', 'D', 'S']], ['pmos', ['G', 'D', 'S']]] as Array<[string, string[]]>) {
    assert.deepEqual(pins.map((n) => on({ type }, n)), [[74, 100, 'left'], [114, 80, 'top'], [114, 120, 'bottom']], type);
    assert.deepEqual(pins.map((n) => on({ type, rotation: 90 }, n)), [[100, 74, 'top'], [120, 114, 'right'], [80, 114, 'left']], `${type} turned 90`);
  }
});

test('known pins come from the symbol def; unknown pins auto-place deterministically', () => {
  const led = pinLayout('led', ['Anode', 'Cathode']);
  assert.deepEqual(led.Anode, { x: -26, y: 0, side: 'left', id: 'A', pos: 'top' });
  assert.deepEqual(led.Cathode, { x: 26, y: 0, side: 'right', id: 'K', pos: 'top' });
  const a = pinLayout('generic', ['A', 'B', 'C', 'D']);
  const b = pinLayout('generic', ['D', 'C', 'B', 'A']);   // order-independent
  assert.deepEqual(a, b);
  assert.equal(Object.keys(a).length, 4);
  // cpu layout: power-ish left, IO right
  const cpu = pinLayout('cpu', ['3V3', 'GND', 'GPIO4', 'GPIO2', 'VCC']);
  assert.equal(cpu['3V3'].side, 'left');
  assert.equal(cpu.GND.side, 'left');
  assert.equal(cpu.GPIO4.side, 'right');
  assert.equal(cpu.VCC.side, 'left');
  assert.deepEqual(pinLayout('cpu', ['3V3', 'GND', 'GPIO4', 'GPIO2', 'VCC']), cpu, 'cached + stable');
});

test('pin metadata: labels, label side and polarity marks (§7 schematic realism)', () => {
  const sides = ['left', 'right', 'top', 'bottom'];
  for (const [sym, def] of Object.entries(SYMBOLS)) {
    for (const [name, pin] of Object.entries(def.pins)) {
      assert.ok(sides.includes(pin.side), `${sym}.${name} side`);
      if (pin.pos !== undefined) assert.ok(sides.includes(pin.pos), `${sym}.${name} pos`);
      if (pin.id !== undefined) assert.ok(pin.id.length > 0 && pin.id.length <= 4, `${sym}.${name} label "${pin.id}" stays short`);
    }
  }
  // Polarised parts mark both terminals; an LED names anode/cathode instead.
  assert.equal(SYMBOLS.capacitor.pins.Positive.pol, true);
  assert.equal(SYMBOLS.capacitor.pins.Negative.pol, true);
  assert.equal(SYMBOLS.capacitor.pins.Positive.id, '+');
  assert.equal(SYMBOLS.speaker.pins.Negative.id, '−');
  assert.equal(SYMBOLS.led.pins.Anode.pol, undefined);
  // A resistor's legs carry no label — a name there is only noise.
  assert.equal(SYMBOLS.resistor.pins.Pin1.id, undefined);
  assert.equal(SYMBOLS.resistor.paths.length, 1, 'one zigzag stroke');
  assert.match(SYMBOLS.resistor.paths[0].d, /^M-38,0 H-30 L.* H38$/, 'the zigzag still lands on both pins');
  // Auto-placed pins label on the side they sit on; def pins keep their own.
  const cpu = pinLayout('cpu', ['GPIO2', 'VIN']);
  assert.equal(cpu.GPIO2.pos, 'right');
  assert.equal(cpu.VIN.pos, 'left');
  assert.equal(cpu.VCC.id, 'VCC');
  const gen = pinLayout('generic', ['X']);
  assert.equal(gen.X.pos, gen.X.side);
});

test('netColour: rails read by colour, a net\'s own colour wins, signals stay default', () => {
  assert.equal(netColour({ name: 'GND' }), NET_COLOURS.gnd);
  assert.equal(netColour({ name: 'gnd_digital' }), NET_COLOURS.gnd);
  assert.equal(netColour({ name: 'VCC' }), NET_COLOURS.vcc);
  assert.equal(netColour({ name: '5V' }), NET_COLOURS.vcc);
  assert.equal(netColour({ name: '+5V' }), NET_COLOURS.vcc);
  assert.equal(netColour({ name: '3V3' }), NET_COLOURS['3v3']);
  assert.equal(netColour({ name: '3.3V' }), NET_COLOURS['3v3']);
  assert.equal(netColour({ name: 'VIN' }), NET_COLOURS.vin);
  assert.equal(netColour({ name: 'AREF' }), NET_COLOURS.aref);
  assert.notEqual(NET_COLOURS.gnd, NET_COLOURS.vcc);
  assert.equal(netColour({ name: 'GND', color: '#123456' }), '#123456');
  assert.equal(netColour({ id: 'vcc' }), NET_COLOURS.vcc, 'falls back to the id');
  assert.equal(netColour({ name: 'DATA' }), null);
  assert.equal(netColour({ name: 'U1-to-R1' }), null);
  assert.equal(netColour({}), null);
  assert.equal(netColour(null), null);
});

test('pinWorld applies component position and rotation', () => {
  const comp = { type: 'resistor', x: 100, y: 50, rotation: 0 };
  assert.deepEqual(pinWorld(comp, 'Pin1'), { x: 62, y: 50, side: 'left' });
  assert.deepEqual(pinWorld(comp, 'Pin2'), { x: 138, y: 50, side: 'right' });
  const rot = { type: 'resistor', x: 100, y: 50, rotation: 90 };
  const p1 = pinWorld(rot, 'Pin1');
  assert.ok(Math.abs(p1.x - 100) < 1e-6 && Math.abs(p1.y - (50 - 38)) < 1e-6, JSON.stringify(p1));
  assert.equal(p1.side, 'top');
  // thermo bottom pins rotate to the left when the part turns 90°.
  const t = pinWorld({ type: 'dht22', x: 0, y: 0, rotation: 90 }, 'DATA', ['VCC', 'DATA', 'NC', 'GND']);
  assert.ok(t.x < 0, JSON.stringify(t));
});

test('refPrefix gives a part its designator letter', () => {
  assert.equal(refPrefix({ type: 'resistor', name: 'R' }), 'R');
  assert.equal(refPrefix({ type: 'capacitor', name: 'C' }), 'C');
  assert.equal(refPrefix({ type: 'inductor', name: 'L' }), 'L');
  assert.equal(refPrefix({ type: 'led', name: 'LED' }), 'D');
  assert.equal(refPrefix({ type: 'diode', name: '1N4148' }), 'D');
  assert.equal(refPrefix({ type: 'supply', name: '5V' }), 'V');
  assert.equal(refPrefix({ type: 'generic', name: 'GND' }), 'GND');
  assert.equal(refPrefix({ type: 'module', name: 'Arduino Uno' }), 'U');
  assert.equal(refPrefix({ type: 'opamp', name: 'LM358' }), 'U');
  assert.equal(refPrefix({ type: 'generic', name: 'Buzzer' }), 'U');
  assert.equal(refPrefix(null), 'U');
});

test('a transistor and a MOSFET are a Q, by type, by name or by part number', () => {
  for (const type of ['npn', 'pnp', 'nmos', 'pmos', 'transistor', 'mosfet']) {
    assert.equal(refPrefix({ type, name: 'Part' }), 'Q', type);
  }
  assert.equal(refPrefix({ type: 'generic', name: '2N2222' }), 'Q');
  assert.equal(refPrefix({ type: 'generic', name: 'MOSFET', value: 'AO3401' }), 'Q');
  assert.equal(refPrefix({ type: 'generic', name: '2N7000 switch' }), 'Q');
  // What the type says holds, whatever the name goes on to say.
  assert.equal(refPrefix({ type: 'npn', name: 'LED driver' }), 'Q');
  assert.equal(refPrefix({ type: 'nmos', name: 'Battery switch' }), 'Q');
  assert.equal(refPrefix({ type: 'resistor', name: 'Transistor base resistor' }), 'R');
  assert.equal(refPrefix({ type: 'resistor', name: 'MOSFET gate resistor' }), 'R');
  // A transistor with no symbol here keeps its box and is still a Q.
  assert.equal(symbolFor({ type: 'generic', name: 'JFET transistor' }), 'generic');
  assert.equal(refPrefix({ type: 'generic', name: 'JFET transistor' }), 'Q');
  assert.equal(refPrefix({ type: 'generic', name: 'IGBT' }), 'Q');
});

test('routePair exits along pin sides and stays axis-aligned between stubs', () => {
  const a = { x: 0, y: 0, side: 'right' };
  const b = { x: 120, y: 40, side: 'left' };
  const pts = routePair(a, b);
  assert.deepEqual(pts[0], { x: 0, y: 0 });
  assert.deepEqual(pts[1], { x: 16, y: 0 }, 'exit stub along the pin side');
  assert.deepEqual(pts[pts.length - 1], { x: 120, y: 40 });
  assert.deepEqual(pts[pts.length - 2], { x: 104, y: 40 }, 'entry stub');
  // mid elbow: all segments horizontal or vertical
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x; const dy = pts[i].y - pts[i - 1].y;
    assert.ok(Math.abs(dx) < 0.01 || Math.abs(dy) < 0.01, `segment ${i} diagonal: ${dx},${dy}`);
  }
});

test('roundedPath fillets corners with quadratic curves and dedupes points', () => {
  const d = roundedPath([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }], 8);
  assert.match(d, /^M0,0 L32,0 Q40,0 40,8 L40,40$/);
  assert.equal(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }]), 'M0,0 L10,0');
  assert.equal(roundedPath([]), '');
});

test('wireSplinePath curves between bends and hugs the pins at the ends', () => {
  const { d, pts } = wireSplinePath([0, 0, 100, 10, 50, 80]);
  assert.ok(d.startsWith('M0,0'), 'starts at the first point');
  assert.ok(d.endsWith('L50,80'), 'ends at the last point');
  assert.ok(d.includes(' L'), 'densified polyline, not just corners');
  const mid = pts[Math.floor(pts.length / 2)];
  assert.ok(mid.y > 0, `curve sags between endpoints (mid y=${round2ish(mid.y)})`);
  assert.ok(pts[0].x === 0 && pts[0].y === 0, 'polyline starts on the pin');
  const straight = wireSplinePath([0, 0, 50, 0]);
  assert.ok(straight.d.includes('L50,0'), 'two-point wires fall back to the straight span');
});

const round2ish = (n: number) => Math.round(n * 100) / 100;

test('routeNet chains multi-pin nets with junction dots', () => {
  const pins = [
    { x: 0, y: 0, side: 'right' }, { x: 100, y: 0, side: 'left' }, { x: 100, y: 80, side: 'top' },
  ];
  const net = routeNet(pins);
  assert.ok(net.d.startsWith('M'), net.d.slice(0, 20));
  assert.equal(net.junctions.length, 1);
  assert.equal(SYMBOLS.cpu.w <= PART_W && SYMBOLS.cpu.h <= PART_H, true, 'symbols fit the part bbox');
});

test('wirePath converts flat stored points (wire tool) to a rounded path', () => {
  assert.equal(wirePath([170, 340, -20, 340, -20, 430, 180, 430]),
    'M170,340 L-13,340 Q-20,340 -20,347 L-20,423 Q-20,430 -13,430 L180,430');
});
