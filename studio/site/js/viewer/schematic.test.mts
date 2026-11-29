// P5c schematic-core unit tests: symbol mapping, deterministic pin placement,
// rotation-aware pin world points, routing geometry and rounded fillets.
// Run: node --test studio/site/js/viewer/schematic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYMBOLS, symbolFor, pinLayout, pinWorld, routePair, roundedPath, routeNet, wirePath, wireSplinePath, PART_W, PART_H,
  NET_COLOURS, netColour,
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
