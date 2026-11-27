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
