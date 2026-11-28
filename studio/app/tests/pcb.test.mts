// Board model unit tests (P18, P19): the land patterns carry the published
// numbers, each part gets the footprint its package calls for (or a header
// that says it is generic), pins land on the right pads, labels are not parts,
// stored placements are centres, and the outline and holes follow the
// placement. P19 adds the IC packages and the module header layouts: a pin
// reaches a pad only by its number or by a sourced pinout, and boards that
// use the new patterns route with a passing copper check. Every row of the
// part catalog is accounted for: the pattern it gets, or why it has none.
// Run: node --test studio/app/tests/pcb.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { CComp, Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import {
  AM2302, ARDUINO_NANO, ARDUINO_UNO_R3_SHIELD, BUZZER_12MM, DEVKITC_V4_PINS, DHT11, ESP32_DEVKITC_V4, NANO_PINS, TO220, TO92, UNO_R3_PINS,
  chipFootprint, dipFootprint, footprintFor, moduleNamed, packageNamed, pinHeader, soicFootprint, sot23Footprint,
} from '../src/canvas/footprints.ts';
import { autoPlace, boardOf, boardSize, connectionCount, courtyardOf, exportX, exportY, partAreas, rotate } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { partSilk } from '../src/canvas/silk.ts';
import { solidsOf } from '../src/canvas/solid.ts';
import { TEMPLATES, cloneSeed, templateById } from '../src/templates.ts';
import { blink, caged, carrier, catalogKit, dipTimer, mixed, overlapped, soicTimer, unoShield } from './fab-fixtures.mts';

const comp = (over: Partial<CComp>): CComp => ({ id: 'x', type: 'resistor', name: 'Resistor', x: 0, y: 0, ...over });
const board = (d: Design) => boardOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const fab = (d: Design) => fabOf(d, refdesMap(listComps(d)));
const ic = (footprint: string, over: Partial<CComp> = {}): CComp => comp({ type: 'ic', name: 'IC', footprint, ...over });
const nums = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));

test('chip land patterns are the IPC-7351 nominal ones', () => {
  const r = chipFootprint('resistor', '0603');
  assert.deepEqual(r.pads.map((p) => [p.num, p.x, p.y, p.w, p.h, p.shape, p.drill]), [
    ['1', -0.825, 0, 0.8, 0.95, 'rect', 0], ['2', 0.825, 0, 0.8, 0.95, 'rect', 0],
  ]);
  assert.equal(r.mount, 'smd');
  assert.equal(r.generic, false);
  assert.deepEqual(chipFootprint('resistor', '0402').pads[1], { num: '2', x: 0.51, y: 0, w: 0.54, h: 0.64, shape: 'rect', drill: 0 });
  assert.deepEqual(chipFootprint('capacitor', '0805').pads[0], { num: '1', x: -0.95, y: 0, w: 1.0, h: 1.45, shape: 'rect', drill: 0 });
  assert.deepEqual(chipFootprint('resistor', '1206').pads[0], { num: '1', x: -1.4625, y: 0, w: 1.125, h: 1.75, shape: 'rect', drill: 0 });
  // The pads of a chip never touch each other, whatever the family and size.
  for (const family of ['resistor', 'capacitor', 'inductor', 'led', 'diode'] as const) {
    for (const size of ['0402', '0603', '0805', '1206'] as const) {
      const [a, b] = chipFootprint(family, size).pads;
      assert.ok((b.x - b.w / 2) - (a.x + a.w / 2) > 0.37, `${family} ${size} pad gap`);
    }
  }
});

test('a footprint string picks the package; none means through-hole', () => {
  assert.equal(footprintFor(comp({ footprint: '0603' }), ['Pin1', 'Pin2']).fp!.id, 'R_0603_1608Metric');
  assert.equal(footprintFor(comp({ type: 'capacitor', name: 'Capacitor', footprint: '1206' }), ['Pin1', 'Pin2']).fp!.id, 'C_1206_3216Metric');
  const axial = footprintFor(comp({ footprint: 'THT' }), ['Pin1', 'Pin2']).fp!;
  assert.deepEqual(axial.pads.map((p) => [p.x, p.shape, p.w, p.drill]), [[-5.08, 'rect', 1.6, 0.8], [5.08, 'circle', 1.6, 0.8]]);
  assert.equal(footprintFor(comp({}), ['Pin1', 'Pin2']).fp!.id, axial.id);
  const led = footprintFor(comp({ type: 'led', name: 'LED' }), ['Anode', 'Cathode']).fp!;
  assert.deepEqual(led.pads.map((p) => [p.x, p.drill]), [[-1.27, 0.9], [1.27, 0.9]]);
  assert.equal(footprintFor(comp({ type: 'led', name: 'LED', footprint: '3mm THT' }), ['Anode', 'Cathode']).fp!.id, 'LED_D3.0mm');
  const cap = footprintFor(comp({ type: 'capacitor', name: 'Capacitor', footprint: 'THT' }), ['Pin1', 'Pin2']).fp!;
  near(cap.pads[1].x - cap.pads[0].x, 2.54);
  const button = footprintFor(comp({ type: 'button', name: 'Button' }), ['Pin1', 'Pin2']).fp!;
  assert.deepEqual(button.pads.map((p) => [p.num, p.x, p.y]), [['1', -3.25, -2.25], ['3', 3.25, -2.25], ['2', -3.25, 2.25], ['4', 3.25, 2.25]]);
  const pot = footprintFor(comp({ type: 'potentiometer', name: 'Potentiometer', footprint: 'THT' }), ['Pin1', 'Wiper', 'Pin3']);
  assert.deepEqual(pot.fp!.pads.map((p) => p.x), [-2.54, 0, 2.54]);
  assert.equal(pot.pinPad.get('Wiper'), 1);
  assert.deepEqual(footprintFor(comp({ type: 'potentiometer', name: 'Potentiometer', footprint: 'Panel' }), ['Pin1', 'Wiper', 'Pin3']).fp!.pads.map((p) => p.x), [-5, 0, 5]);
});

test('pins land on the pads the part means', () => {
  // Pad 1 of a diode or LED is the cathode; an unlabelled pair goes anode first.
  const led = footprintFor(comp({ type: 'led', name: 'LED', footprint: '0805' }), ['Anode', 'Cathode']);
  assert.equal(led.pinPad.get('Cathode'), 0);
  assert.equal(led.pinPad.get('Anode'), 1);
  const loose = footprintFor(comp({ type: 'led', name: 'LED', footprint: '0805' }), ['x', 'y']);
  assert.deepEqual([loose.pinPad.get('x'), loose.pinPad.get('y')], [1, 0]);
  const res = footprintFor(comp({ footprint: '0603' }), ['Pin2', 'Pin1']);
  assert.deepEqual([res.pinPad.get('Pin1'), res.pinPad.get('Pin2')], [0, 1]);
  // A switch's pins 1 and 3 are one terminal: they share a row of the footprint.
  const sw = footprintFor(comp({ type: 'button', name: 'Button' }), ['Pin1', 'Pin3', 'Pin2']);
  const y = (pin: string) => sw.fp!.pads[sw.pinPad.get(pin)!].y;
  assert.equal(y('Pin1'), y('Pin3'));
  assert.notEqual(y('Pin1'), y('Pin2'));
});

test('a part with no known package gets a header that says it is generic', () => {
  const uno = footprintFor(comp({ type: 'module', name: 'Arduino Uno' }), ['D13', 'D2', 'A0']);
  assert.equal(uno.fp!.generic, true);
  assert.equal(uno.fp!.id, 'PinHeader_1x05_P2.54mm');
  // The symbol's own pins first, then the wired ones in natural order.
  assert.deepEqual([...uno.pinPad.keys()], ['VCC', 'GND', 'A0', 'D2', 'D13']);
  assert.match(uno.reason, /no land pattern/);
  const odd = footprintFor(comp({ footprint: 'MELF' }), ['Pin1', 'Pin2']);
  assert.equal(odd.fp!.generic, true);
  assert.match(odd.reason, /MELF.*not in the Studio's library/);
  assert.equal(footprintFor(comp({}), ['a', 'b', 'c']).fp!.generic, true);
  const header = pinHeader(4, true);
  assert.deepEqual(header.pads.map((p) => [p.x, p.shape, p.w, p.drill]), [[-3.81, 'rect', 1.7, 1.0], [-1.27, 'circle', 1.7, 1.0], [1.27, 'circle', 1.7, 1.0], [3.81, 'circle', 1.7, 1.0]]);
});

test('net labels and pinless strangers are not parts', () => {
  assert.equal(footprintFor(comp({ type: 'generic', name: 'GND' }), ['GND']).skip, 'label');
  assert.equal(footprintFor(comp({ type: 'generic', name: '5V' }), ['VCC']).skip, 'label');
  const lone = footprintFor(comp({ type: 'generic', name: 'Mystery' }), []);
  assert.equal(lone.fp, null);
  assert.equal(lone.skip, 'no-pins');
  const supply = footprintFor(comp({ type: 'supply', name: 'DC source' }), ['VCC']);
  assert.equal(supply.fp!.pads.length, 2);
  assert.equal(supply.fp!.generic, false);
});

test('rotate turns counter-clockwise as seen on the board', () => {
  assert.deepEqual(rotate(-1, 0, 0), { x: -1, y: 0 });
  assert.deepEqual(rotate(-1, 0, 90), { x: 0, y: 1 });     // left → down the screen
  assert.deepEqual(rotate(-1, 0, 180), { x: 1, y: 0 });
  assert.deepEqual(rotate(-1, 0, 270), { x: 0, y: -1 });
  assert.deepEqual(rotate(2, 3, 450), rotate(2, 3, 90));
});

test('boardOf: canonical designators, real pads, nets by pad', () => {
  const b = board(blink());
  assert.deepEqual(b.parts.map((p) => [p.ref, p.fp.id]), [
    ['U1', 'PinHeader_1x03_P2.54mm'], ['R1', 'R_0603_1608Metric'], ['D1', 'LED_0805_2012Metric'],
  ]);
  assert.deepEqual(b.labels.map((l) => l.name), ['GND']);
  const pad = (ref: string, num: string) => b.pads.find((p) => b.parts[p.part].ref === ref && p.num === num)!;
  const netName = (ref: string, num: string) => b.nets[pad(ref, num).net]?.name;
  assert.equal(netName('R1', '1'), 'D13');
  assert.equal(netName('R1', '2'), 'LEDA');
  assert.equal(netName('D1', '2'), 'LEDA');     // anode
  assert.equal(netName('D1', '1'), 'GND');      // cathode
  assert.equal(pad('U1', '1').net, -1);         // the Uno's VCC pin is not wired
  assert.equal(pad('U1', '1').pin, 'VCC');
  assert.equal(connectionCount(b), 3);
  assert.equal(b.parts.every((p) => p.auto), true);
});

test('boardOf is the same board every time, and stored placements are centres', () => {
  assert.deepEqual(board(mixed()), board(mixed()));
  const d = blink();
  (d as { pcb?: unknown }).pcb = { r1: { x: 40, y: 12.5 }, d1: { x: 55, y: 12.5, rot: 90 } };
  const b = board(d);
  const r1 = b.parts.find((p) => p.ref === 'R1')!;
  assert.deepEqual([r1.x, r1.y, r1.rot, r1.auto], [40, 12.5, 0, false]);
  near(b.pads[r1.pads[0]].x, 40 - 0.825);
  const d1 = b.parts.find((p) => p.ref === 'D1')!;
  // Rotated a quarter turn: pad 1 moves from the left to below, and the pad's extents swap.
  const p1 = b.pads[d1.pads[0]];
  near(p1.x, 55);
  near(p1.y, 12.5 + 0.9375);
  assert.deepEqual([p1.w, p1.h], [1.4, 0.975]);
  // The part with no stored position goes below the stored ones.
  const u1 = b.parts.find((p) => p.ref === 'U1')!;
  assert.equal(u1.auto, true);
  assert.ok(u1.box.minY >= Math.max(r1.box.maxY, d1.box.maxY) + 9.99);
});

test('labels join nets; a supply becomes a two-pin header with its return on ground', () => {
  const d: Design = {
    components: [
      { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 },
      { id: 'g2', type: 'generic', name: 'GND', x: 0, y: 100 },
      { id: 'v1', type: 'supply', name: 'DC source', value: '5V', x: 0, y: 200 },
      { id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0603', x: 100, y: 0 },
      { id: 'r2', type: 'resistor', name: 'Resistor', footprint: '0603', x: 100, y: 100 },
    ],
    nets: [
      { id: 'a', name: 'A', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }] },
      { id: 'b', name: 'B', connections: [{ componentId: 'g2', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
      { id: 'v', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }, { componentId: 'r2' }] },
    ],
  };
  const b = board(d);
  const gnd = b.nets.find((n) => n.name === 'GND')!;
  assert.deepEqual(gnd.ids, ['a', 'b']);
  // R1.2, R2.2 and the supply's second pad.
  assert.deepEqual(gnd.pads.map((i) => `${b.parts[b.pads[i].part].ref}.${b.pads[i].num}`).sort(), ['R1.2', 'R2.2', 'V1.2']);
  assert.match(b.notes[0], /V1 is a two-pin power header: pad 1 on VCC, pad 2 on GND/);
  // The connection that names no pin still puts R2 on VCC, on its free pad.
  const r2 = b.parts.find((p) => p.ref === 'R2')!;
  assert.equal(b.nets[b.pads[r2.pads[0]].net].name, 'VCC');
  assert.equal(b.pads[r2.pads[0]].pin, '');
  assert.equal(b.labels.length, 2);
});

test('a pin wired to two nets is reported, not hidden', () => {
  const d: Design = {
    components: [{ id: 'r1', type: 'resistor', name: 'Resistor', footprint: '0603', x: 0, y: 0 }, { id: 'r2', type: 'resistor', name: 'Resistor', footprint: '0603', x: 100, y: 0 }],
    nets: [
      { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin1' }, { componentId: 'r2', pinId: 'Pin1' }] },
      { id: 'b', name: 'B', connections: [{ componentId: 'r1', pinId: 'Pin1' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
  };
  assert.deepEqual(board(d).conflicts, ['R1 pin Pin1 is on two nets (A and B)']);
});

test('the outline is the courtyards plus the margin, with a mounting hole in each corner', () => {
  const b = board(blink());
  const minX = Math.min(...b.parts.map((p) => p.box.minX));
  const maxY = Math.max(...b.parts.map((p) => p.box.maxY));
  near(b.outline.minX, minX - 6);
  near(b.outline.maxY, maxY + 6);
  assert.equal(b.holes.length, 4);
  for (const h of b.holes) {
    assert.equal(h.d, 3.2);
    near(Math.min(h.x - b.outline.minX, b.outline.maxX - h.x), 3.5);
    near(Math.min(h.y - b.outline.minY, b.outline.maxY - h.y), 3.5);
  }
  // Export frame: origin at the lower-left corner, y up.
  const size = boardSize(b);
  near(exportX(b, b.outline.minX), 0);
  near(exportY(b, b.outline.maxY), 0);
  near(exportY(b, b.outline.minY), size.h);
  // An empty design still has a board to look at.
  const empty = board({});
  assert.deepEqual([empty.parts.length, boardSize(empty)], [0, { w: 72, h: 52 }]);
});

test('hidden parts stay on the board; overlapping parts are named', () => {
  const d = blink();
  d.components![1].hidden = true;
  assert.equal(board(d).parts.length, 3);
  assert.deepEqual(board(overlapped()).overlaps, [['R1', 'R2']]);
  assert.equal(board(caged()).overlaps.length, 4);     // the cage's corners
  assert.deepEqual(board(mixed()).overlaps, []);
});

test('autoPlace lays rows on a shared centre line and never overlaps', () => {
  const sizes = [{ id: 'a', w: 4, h: 2 }, { id: 'b', w: 10, h: 6 }, { id: 'c', w: 3, h: 3 }, { id: 'd', w: 3, h: 3 }, { id: 'e', w: 5, h: 5 }];
  const at = autoPlace(sizes, 20);
  assert.deepEqual(at.get('a'), { x: 2, y: 23 });
  assert.deepEqual(at.get('b'), { x: 17, y: 23 });
  assert.deepEqual(at.get('e'), { x: 2.5, y: 35.5 });   // next row: 20 + 6 + 7
  const c = courtyardOf(chipFootprint('resistor', '0603'));
  near(c.w, 2 * (0.825 + 0.4 + 0.25));
  near(c.h, 0.95 + 0.5);
});

// ── P19: IC packages ──────────────────────────────────────────────────────────

test('IC packages carry the KiCad library numbers, pad 1 at the top left', () => {
  const dip = dipFootprint(8)!;
  assert.deepEqual(dip.pads.map((p) => [p.num, p.x, p.y, p.shape, p.w, p.drill]), [
    ['1', -3.81, -3.81, 'rect', 1.6, 0.8], ['2', -3.81, -1.27, 'circle', 1.6, 0.8], ['3', -3.81, 1.27, 'circle', 1.6, 0.8], ['4', -3.81, 3.81, 'circle', 1.6, 0.8],
    ['5', 3.81, 3.81, 'circle', 1.6, 0.8], ['6', 3.81, 1.27, 'circle', 1.6, 0.8], ['7', 3.81, -1.27, 'circle', 1.6, 0.8], ['8', 3.81, -3.81, 'circle', 1.6, 0.8],
  ]);
  assert.deepEqual([dip.id, dip.mount, dip.generic, dip.body.w, dip.body.h], ['DIP-8_W7.62mm', 'tht', false, 6.35, 10.16]);
  const wide = dipFootprint(28, true)!;
  assert.deepEqual([wide.id, wide.pads.length, wide.pads[0].x, wide.pads[27].x, wide.pads[14].y], ['DIP-28_W15.24mm', 28, -7.62, 7.62, 16.51]);
  assert.equal(dipFootprint(9), null);
  assert.equal(dipFootprint(40), null);            // 40 pins exist at 600 mil only
  assert.equal(dipFootprint(40, true)!.pads.length, 40);

  const soic = soicFootprint(8)!;
  assert.deepEqual(soic.pads.map((p) => [p.num, p.x, p.y, p.w, p.h, p.shape, p.drill]), [
    ['1', -2.475, -1.905, 1.95, 0.6, 'rect', 0], ['2', -2.475, -0.635, 1.95, 0.6, 'rect', 0], ['3', -2.475, 0.635, 1.95, 0.6, 'rect', 0], ['4', -2.475, 1.905, 1.95, 0.6, 'rect', 0],
    ['5', 2.475, 1.905, 1.95, 0.6, 'rect', 0], ['6', 2.475, 0.635, 1.95, 0.6, 'rect', 0], ['7', 2.475, -0.635, 1.95, 0.6, 'rect', 0], ['8', 2.475, -1.905, 1.95, 0.6, 'rect', 0],
  ]);
  assert.deepEqual([soic.id, soic.mount, soic.body.w, soic.body.h], ['SOIC-8_3.9x4.9mm_P1.27mm', 'smd', 3.9, 4.9]);
  assert.deepEqual([soicFootprint(14)!.id, soicFootprint(16)!.id, soicFootprint(10)], ['SOIC-14_3.9x8.7mm_P1.27mm', 'SOIC-16_3.9x9.9mm_P1.27mm', null]);
  // Neighbouring SOIC pads are 0.67 mm apart: the 0.2 mm rule holds with room to spare.
  near(soic.pads[1].y - soic.pads[0].y - soic.pads[0].h, 0.67);

  assert.deepEqual(sot23Footprint(3)!.pads.map((p) => [p.num, p.x, p.y, p.w, p.h]), [['1', -0.9375, -0.95, 1.475, 0.6], ['2', -0.9375, 0.95, 1.475, 0.6], ['3', 0.9375, 0, 1.475, 0.6]]);
  assert.deepEqual(sot23Footprint(5)!.pads.map((p) => [p.num, p.x, p.y, p.w, p.h]), [
    ['1', -1.1375, -0.95, 1.325, 0.6], ['2', -1.1375, 0, 1.325, 0.6], ['3', -1.1375, 0.95, 1.325, 0.6], ['4', 1.1375, 0.95, 1.325, 0.6], ['5', 1.1375, -0.95, 1.325, 0.6],
  ]);
  assert.deepEqual(sot23Footprint(6)!.pads.map((p) => [p.num, p.x, p.y]), [['1', -1.1375, -0.95], ['2', -1.1375, 0], ['3', -1.1375, 0.95], ['4', 1.1375, 0.95], ['5', 1.1375, 0], ['6', 1.1375, -0.95]]);

  // TO-220: KiCad's 1.905 × 2.0 ovals become 1.905 circles; pad 1 keeps its rectangle.
  assert.deepEqual(TO220().pads.map((p) => [p.num, p.x, p.y, p.shape, p.w, p.h, p.drill]), [['1', -2.54, 0.95, 'rect', 1.905, 2.0, 1.1], ['2', 0, 0.95, 'circle', 1.905, 1.905, 1.1], ['3', 2.54, 0.95, 'circle', 1.905, 1.905, 1.1]]);
  assert.deepEqual(TO92().pads.map((p) => [p.num, p.x, p.shape, p.w, p.drill]), [['1', -2.54, 'rect', 1.5, 0.8], ['2', 0, 'circle', 1.5, 0.8], ['3', 2.54, 'circle', 1.5, 0.8]]);
  // Every pad of every package is a rectangle or a circle, and a circle is as wide as it is tall.
  for (const fp of [dip, wide, soic, sot23Footprint(3)!, sot23Footprint(5)!, TO220(), TO92(), ARDUINO_UNO_R3_SHIELD(), ARDUINO_NANO(), ESP32_DEVKITC_V4()]) {
    for (const p of fp.pads) assert.ok(p.shape === 'rect' || (p.shape === 'circle' && p.w === p.h), `${fp.id} pad ${p.num}`);
  }
});

test('the Footprint field names a package only when it says exactly which', () => {
  const id = (text: string) => packageNamed(text)?.fp?.id;
  assert.equal(id('DIP-8'), 'DIP-8_W7.62mm');
  assert.equal(id('dip14'), 'DIP-14_W7.62mm');
  assert.equal(id('PDIP-28'), 'DIP-28_W7.62mm');
  assert.equal(id('DIP-28_W7.62mm'), 'DIP-28_W7.62mm');
  assert.equal(id('DIP-28 wide'), 'DIP-28_W15.24mm');
  assert.equal(id('DIP-28_W15.24mm'), 'DIP-28_W15.24mm');
  assert.equal(id('DIP-24-600mil'), 'DIP-24_W15.24mm');
  assert.equal(id('DIP-40'), 'DIP-40_W15.24mm');
  assert.equal(id('SOIC-8'), 'SOIC-8_3.9x4.9mm_P1.27mm');
  assert.equal(id('SO-14'), 'SOIC-14_3.9x8.7mm_P1.27mm');
  assert.equal(id('SOIC-16_3.9x9.9mm_P1.27mm'), 'SOIC-16_3.9x9.9mm_P1.27mm');
  assert.equal(id('SOT-23'), 'SOT-23');
  assert.equal(id('sot23-5'), 'SOT-23-5');
  assert.equal(id('SOT-23-6'), 'SOT-23-6');
  assert.equal(id('TO-220'), 'TO-220-3_Vertical');
  assert.equal(id('TO-92'), 'TO-92_Inline_Wide');
  // A family the Studio has, in a size it does not: named, with no pattern.
  assert.deepEqual(packageNamed('DIP-38'), { fp: null, name: 'DIP-38 (600 mil)' });
  assert.deepEqual(packageNamed('SOIC-20'), { fp: null, name: 'SOIC-20' });
  // Other packages are not mistaken for these.
  for (const other of ['SOIC-16W', 'SOIC-16_7.5x10.3mm_P1.27mm', 'SOP-8', 'TSSOP-14', 'SOT-223', 'SOT-23-8', 'TO-220-5', 'TO-92L', 'QFN-16', 'LGA-8', 'OLED-28', '0603', '']) {
    assert.equal(packageNamed(other), null, other);
  }
});

test('IC pins reach pads by number only; a named pin keeps the part on the generic header', () => {
  const numbered = footprintFor(ic('SOIC-8'), ['8', '1', 'Pin3', 'pin 5']);
  assert.equal(numbered.fp!.id, 'SOIC-8_3.9x4.9mm_P1.27mm');
  assert.equal(numbered.reason, '');
  assert.deepEqual([...numbered.pinPad].map(([pin, i]) => [pin, numbered.fp!.pads[i].num]), [['8', '8'], ['1', '1'], ['Pin3', '3'], ['pin 5', '5']]);
  // Unwired pins are simply unconnected pads; a package with no net at all still goes on the board.
  assert.equal(footprintFor(ic('DIP-14'), ['7', '14']).fp!.pads.length, 14);
  assert.equal(footprintFor(ic('DIP-14'), []).fp!.id, 'DIP-14_W7.62mm');

  const named = footprintFor(ic('DIP-8', { name: 'NE555' }), ['VCC', 'GND', 'OUT', '4']);
  assert.equal(named.fp!.generic, true);
  assert.equal(named.fp!.id, 'PinHeader_1x04_P2.54mm');
  assert.equal(named.reason, 'pins “VCC”, “GND”, “OUT” have names, not a pad number, and the Studio has no pinout for this part: name the pins 1 to 8 to use DIP-8');
  assert.match(footprintFor(ic('SOT-23'), ['B', '2', '3']).reason, /^pin “B” has a name, not a pad number.*name the pins 1 to 3 to use SOT-23$/);
  // The catalog's DHT22 says TO-92 and has four named pins: it is not forced into three holes.
  const dht = footprintFor(comp({ type: 'dht22', name: 'DHT22', footprint: 'TO-92' }), ['VCC', 'DATA', 'GND']);
  assert.equal(dht.fp!.generic, true);
  assert.deepEqual([...dht.pinPad.keys()], ['VCC', 'DATA', 'NC', 'GND']);

  assert.equal(footprintFor(ic('SOIC-8'), ['1', '9']).reason, 'pin “9” is not one of the 8 pads of SOIC-8');
  assert.equal(footprintFor(ic('SOIC-8'), ['1', '0']).fp!.generic, true);
  assert.equal(footprintFor(ic('SOIC-8'), ['1', 'Pin1']).reason, 'pins “1” and “Pin1” are the same pad of SOIC-8');
  assert.match(footprintFor(ic('SOIC-8'), ['1', '~3']).reason, /names no pin/);
  assert.equal(footprintFor(ic('DIP-38'), ['1', '2']).reason, 'the Studio has no DIP-38 (600 mil) pattern (it has DIP-4/6/8/10/12/14/16/18/20/22/24/28, DIP-24/28/32/40/48 at 600 mil, SOIC-8/14/16, SOT-23, SOT-23-5, SOT-23-6)');
  assert.match(footprintFor(ic('SOIC-16W'), ['1', '2']).reason, /SOIC-16W.*not in the Studio's library/);
  // A two-pin part keeps its own rules: the package names do not reach it.
  assert.equal(footprintFor(comp({ footprint: 'SOT-23' }), ['Pin1', 'Pin2']).fp!.generic, true);
});

// ── P19: module header layouts ────────────────────────────────────────────────

test('Arduino Uno R3: four header rows as a shield sees them, the high digital header 4.064 mm off', () => {
  const fp = ARDUINO_UNO_R3_SHIELD();
  const pad = (name: string) => fp.pads.find((p) => (UNO_R3_PINS[p.num] || [])[0] === name)!;
  assert.deepEqual([fp.id, fp.pads.length, fp.generic, fp.mount, fp.body.w], ['Arduino_UNO_R3_Shield', 32, false, 'tht', 0]);
  assert.deepEqual(fp.pads.map((p) => [p.shape, p.w, p.drill]).slice(0, 2), [['rect', 1.6, 1.0], ['circle', 1.6, 1.0]]);
  // Power and analog along the bottom, digital along the top, 48.26 mm (1.9 in) apart.
  near(pad('NC').y - pad('D0').y, 48.26);
  assert.equal(pad('A5').y, pad('NC').y);
  assert.equal(pad('SCL').y, pad('D0').y);
  // Along each row: 2.54 mm steps, a 5.08 mm step from VIN to A0, 4.064 mm from D7 to D8.
  near(pad('IOREF').x - pad('NC').x, 2.54);
  near(pad('A0').x - pad('VIN').x, 5.08);
  near(pad('D6').x - pad('D7').x, 2.54);
  near(pad('D7').x - pad('D8').x, 4.064);
  near(pad('D8').x - pad('D9').x, 2.54);
  // Seen from above with the USB end on the left: D0 sits over A5 at the right, SCL is leftmost.
  near(pad('D0').x, pad('A5').x);
  near(pad('NC').x - pad('SCL').x, 9.144);
  assert.ok(pad('D13').x < pad('D0').x && pad('NC').x < pad('A5').x);
  assert.equal(Math.min(...fp.pads.map((p) => p.x)), pad('SCL').x);
  // The origin is the centre of the pads.
  near(Math.min(...fp.pads.map((p) => p.x)) + Math.max(...fp.pads.map((p) => p.x)), 0);
  near(pad('NC').y, 24.13);
  assert.deepEqual(fp.rows!.map((r) => [r.w, r.h]), [[20.32, 2.54], [15.24, 2.54], [20.32, 2.54], [25.4, 2.54]]);
});

test('Arduino Nano and ESP32-DevKitC V4: two rows, numbered down the left and up the right', () => {
  const nano = ARDUINO_NANO();
  assert.deepEqual([nano.id, nano.pads.length], ['Arduino_Nano', 30]);
  const n = (num: number) => nano.pads[num - 1];
  assert.deepEqual([n(1).x, n(1).y, n(15).x, n(15).y, n(16).x, n(16).y, n(30).x, n(30).y], [-7.62, -17.78, -7.62, 17.78, 7.62, 17.78, 7.62, -17.78]);
  assert.deepEqual([n(1).shape, n(2).shape, n(2).w, n(2).drill], ['rect', 'circle', 1.6, 1.0]);
  assert.deepEqual([NANO_PINS[1][0], NANO_PINS[16][0], NANO_PINS[19][0], NANO_PINS[30][0]], ['D1', 'D13', 'A0', 'VIN']);

  const esp = ESP32_DEVKITC_V4();
  assert.deepEqual([esp.id, esp.pads.length], ['ESP32-DevKitC-V4', 38]);
  const e = (num: number) => esp.pads[num - 1];
  assert.deepEqual([e(1).x, e(1).y, e(19).x, e(19).y, e(20).x, e(20).y, e(38).x, e(38).y], [-12.7, -22.86, -12.7, 22.86, 12.7, 22.86, 12.7, -22.86]);
  assert.deepEqual([e(2).shape, e(2).w, e(2).drill], ['circle', 1.7, 1.0]);
  assert.deepEqual([DEVKITC_V4_PINS[1][0], DEVKITC_V4_PINS[19][0], DEVKITC_V4_PINS[20][0], DEVKITC_V4_PINS[26][0], DEVKITC_V4_PINS[37][0]], ['3V3', '5V', 'GPIO6', 'GPIO4', 'GPIO23']);
});

test('a board is named by the Footprint field or the vendor part number, never by the part name', () => {
  for (const text of ['Arduino_UNO_R3_Shield', 'Arduino_UNO_R3', 'Uno R3', 'arduino uno shield', 'Arduino Uno Rev3']) assert.equal(moduleNamed(text)?.board, 'Arduino Uno R3', text);
  for (const text of ['Arduino_Nano', 'arduino nano', 'Arduino Nano v3']) assert.equal(moduleNamed(text)?.board, 'Arduino Nano', text);
  for (const text of ['ESP32-DevKitC-V4', 'ESP32-DevKitC', 'DevKitC V4', 'Espressif ESP32-DevKitC V4']) assert.equal(moduleNamed(text)?.board, 'ESP32-DevKitC V4', text);
  for (const text of ['', 'ESP32', 'ESP32 Dev Board', 'ESP32-DEVKIT-V1', 'DOIT ESP32 DevKit V1', 'NodeMCU-32S', 'DIP-38', 'Arduino', 'Arduino Mega', 'Nano Every', 'ESP32-S3-DevKitC', 'ESP32-DevKitC-V2']) {
    assert.equal(moduleNamed(text), null, text);
  }
  // A000066 is Arduino's part number for the Uno R3: the catalog's Uno carries it (and “DIP-28”).
  assert.equal(moduleNamed('DIP-28', 'A000066')?.board, 'Arduino Uno R3');
  assert.equal(footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'DIP-28', partNumber: 'A000066' }), ['D13', 'GND']).fp!.id, 'Arduino_UNO_R3_Shield');

  // The name alone picks nothing: these stay on the header, and the reason says what would name the board.
  const uno = footprintFor(comp({ type: 'module', name: 'Arduino Uno' }), ['D13', 'GND']);
  assert.equal(uno.fp!.generic, true);
  assert.match(uno.reason, /no land pattern.*Arduino_UNO_R3_Shield/);
  const esp = footprintFor(comp({ type: 'esp32', name: 'ESP32 Dev Board' }), ['GPIO4', 'GND']);
  assert.equal(esp.fp!.generic, true);
  assert.match(esp.reason, /ESP32 dev boards differ by vendor.*ESP32-DevKitC-V4/);
  // The catalog's ESP32 is a different board (ESP32-DEVKIT-V1) and says “DIP-38”.
  assert.equal(footprintFor(comp({ type: 'esp32', name: 'ESP32 Dev Board', footprint: 'DIP-38', partNumber: 'ESP32-DEVKIT-V1' }), ['GPIO4', 'GND']).fp!.generic, true);
});

test('module pins land on the pad the vendor gives that name; an unknown name keeps the header', () => {
  const padOf = (choice: ReturnType<typeof footprintFor>, pin: string) => choice.fp!.pads[choice.pinPad.get(pin)!].num;
  const uno = footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'Arduino_UNO_R3_Shield' }), ['D13', 'D0', 'A0', 'a5', '5V', '+3V3', 'GND', 'VIN', 'SDA', 'RST', 'TX', '~D9', 'D15']);
  assert.equal(uno.fp!.id, 'Arduino_UNO_R3_Shield');
  assert.deepEqual(['D13', 'D0', 'a5', '5V', '+3V3', 'GND', 'VIN', 'SDA', 'RST', 'TX', '~D9', 'D15'].map((p) => padOf(uno, p)), ['28', '15', '14', '5', '4', '6', '8', '31', '3', '16', '24', '10']);
  // No pin wired yet (the shield template): the pattern, every pad unconnected.
  assert.equal(footprintFor(comp({ type: 'arduino-uno', name: 'Arduino Uno', footprint: 'Uno R3' }), []).fp!.pads.length, 32);

  const vcc = footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'Arduino_UNO_R3_Shield' }), ['D13', 'VCC']);
  assert.equal(vcc.fp!.generic, true);
  assert.equal(vcc.reason, 'pin “VCC” is not on the headers of the Arduino Uno R3: use D0 to D13, A0 to A5, 5V, 3V3, VIN, GND, AREF, IOREF, RESET, SDA or SCL');
  // The symbol's own pins first, then the wired ones: the header a part had before it named a board.
  assert.deepEqual([...vcc.pinPad.keys()], ['VCC', 'GND', 'D13']);
  assert.match(footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'Uno R3' }), ['13']).reason, /pin “13” is not on the headers/);
  assert.equal(footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'Uno R3' }), ['A0', 'D14']).reason, 'pins “A0” and “D14” are the same pin of the Arduino Uno R3');
  assert.match(footprintFor(comp({ type: 'module', name: 'Arduino Uno', footprint: 'Uno R3' }), ['D2', '~4']).reason, /names no pin/);

  const nano = footprintFor(comp({ type: 'module', name: 'Arduino Nano', footprint: 'Arduino_Nano' }), ['D13', 'A7', 'D1', 'GND', 'GND2', '5V']);
  assert.deepEqual(['D13', 'A7', 'D1', 'GND', 'GND2', '5V'].map((p) => padOf(nano, p)), ['16', '26', '1', '4', '29', '27']);

  const esp = footprintFor(comp({ type: 'esp32', name: 'ESP32 Dev Board', footprint: 'ESP32-DevKitC-V4' }), ['GPIO4', 'IO23', 'gpio36', '3V3', 'EN', 'GND', 'TX', '5V']);
  assert.deepEqual(['GPIO4', 'IO23', 'gpio36', '3V3', 'EN', 'GND', 'TX', '5V'].map((p) => padOf(esp, p)), ['26', '37', '3', '1', '2', '14', '35', '19']);
  // SDA, SCL and VCC are not names on this board, and D2 there is a flash pin: none is guessed.
  const tpl = footprintFor(comp({ type: 'esp32', name: 'ESP32 Dev Board', footprint: 'ESP32-DevKitC-V4' }), ['SDA', 'GPIO4', 'VCC', 'GND']);
  assert.equal(tpl.fp!.generic, true);
  assert.match(tpl.reason, /^pins “SDA”, “VCC” are not on the headers of the ESP32-DevKitC V4: use GPIO numbers/);
  assert.equal(footprintFor(comp({ type: 'esp32', name: 'ESP32', footprint: 'ESP32-DevKitC-V4' }), ['D2']).fp!.generic, true);
});

// ── P19: on the board ─────────────────────────────────────────────────────────

test('boardOf: an IC turns with its pads; its pins are on the nets the schematic says', () => {
  const d = soicTimer();
  (d as { pcb?: unknown }).pcb = { u1: { x: 20, y: 20, rot: 90 } };
  const b = board(d);
  const u1 = b.parts.find((p) => p.fp.id === 'SOIC-8_3.9x4.9mm_P1.27mm')!;
  const pad = (num: string) => b.pads[u1.pads[Number(num) - 1]];
  assert.deepEqual(['1', '2', '3', '4', '5', '6', '7', '8'].map((num) => b.nets[pad(num).net].name), ['GND', 'THR', 'OUT', 'VCC', 'CV', 'THR', 'DIS', 'VCC']);
  assert.deepEqual(['1', '8'].map((num) => pad(num).pin), ['1', '8']);
  // A quarter turn counter-clockwise: pad 1 goes from the top left to the bottom left, and the pads lie on their sides.
  near(pad('1').x, 20 - 1.905);
  near(pad('1').y, 20 + 2.475);
  assert.deepEqual([pad('1').w, pad('1').h], [0.6, 1.95]);
  assert.equal(u1.reason, '');
  assert.deepEqual(b.parts.filter((p) => p.fp.generic), []);
});

test('boardOf: parts between a module\u2019s header rows do not overlap it; a part on a row does', () => {
  const d = unoShield();
  const b = board(d);
  const u1 = b.parts.find((p) => p.fp.id === 'Arduino_UNO_R3_Shield')!;
  assert.equal(b.parts.length, 6);
  assert.deepEqual(b.overlaps, []);
  // Every other part sits inside the box around the Uno's headers.
  for (const p of b.parts) if (p !== u1) assert.ok(p.box.minX > u1.box.minX && p.box.maxX < u1.box.maxX && p.box.minY > u1.box.minY && p.box.maxY < u1.box.maxY, p.ref);
  const areas = partAreas(u1);
  assert.equal(areas.length, 4);
  for (const i of u1.pads) assert.equal(areas.filter((a) => b.pads[i].x > a.minX && b.pads[i].x < a.maxX && b.pads[i].y > a.minY && b.pads[i].y < a.maxY).length, 1);
  assert.deepEqual(partAreas(b.parts[1]), [b.parts[1].box]);
  // Dragged onto the power header, the resistor is named.
  (d as { pcb: Record<string, { x: number; y: number }> }).pcb.r1 = { x: 30, y: 64 };
  assert.deepEqual(board(d).overlaps, [['U1', 'R1']]);
  // Turned a quarter, the rows turn with the pads.
  (d as { pcb: Record<string, { x: number; y: number; rot?: number }> }).pcb = { u1: { x: 40, y: 40, rot: 90 } };
  const turned = board(d);
  const t1 = turned.parts.find((p) => p.fp.id === 'Arduino_UNO_R3_Shield')!;
  for (const i of t1.pads) assert.equal(partAreas(t1).filter((a) => turned.pads[i].x > a.minX && turned.pads[i].x < a.maxX && turned.pads[i].y > a.minY && turned.pads[i].y < a.maxY).length, 1);
  // The nets reach the pads the pin names mean.
  const netOf = (num: string) => b.nets[b.pads[u1.pads[Number(num) - 1]].net]?.name;
  assert.deepEqual([netOf('28'), netOf('17'), netOf('5'), netOf('9'), netOf('6'), netOf('7'), netOf('1')], ['D13', 'BTN', '5V', 'WIPER', 'GND', undefined, undefined]);
});

test('a module prints one outline per header row and has no body to export', () => {
  const b = board(unoShield());
  const u1 = b.parts.find((p) => p.fp.id === 'Arduino_UNO_R3_Shield')!;
  const silk = partSilk(b, u1);
  const text = partSilk(b, { ...u1, fp: { ...u1.fp, rows: undefined } }).lines.length - 4;   // the designator's strokes
  assert.equal(silk.lines.length, 4 * 4 + text);
  // The pin-1 dot is beside the power header, level with pad 1.
  const pad1 = b.pads[u1.pads[0]];
  assert.equal(silk.dots.length, 1);
  near(silk.dots[0].y, pad1.y);
  near(pad1.x - silk.dots[0].x, 1.27 + 0.25 + 0.5);
  // Six parts, five bodies and the board: the Uno pattern is holes only.
  const solids = solidsOf(b);
  assert.deepEqual(solids.map((s) => s.name), ['board', 'R1', 'D1', 'U2', 'R2', 'U3']);
  assert.equal(solidsOf(board(soicTimer())).length, 9);
});

// ── P19: sensors, the buzzer and the part catalog ───────────────────────────

test('DHT11, DHT22 and the 12 mm buzzer carry the library numbers', () => {
  const row = (fp: ReturnType<typeof DHT11>) => fp.pads.map((p) => [p.num, p.x, p.y, p.w, p.shape, p.drill]);
  assert.deepEqual(row(DHT11()), [['1', -3.81, 0, 1.5, 'rect', 0.8], ['2', -1.27, 0, 1.5, 'circle', 0.8], ['3', 1.27, 0, 1.5, 'circle', 0.8], ['4', 3.81, 0, 1.5, 'circle', 0.8]]);
  assert.deepEqual(DHT11().body, { w: 12.0, h: 5.5, height: 15.5, round: false });
  // The DHT22's body is not centred over its pins: the row is 1.4 mm behind the body's centre.
  assert.deepEqual(row(AM2302()), [['1', -3.81, -1.4, 1.5, 'rect', 0.8], ['2', -1.27, -1.4, 1.5, 'circle', 0.8], ['3', 1.27, -1.4, 1.5, 'circle', 0.8], ['4', 3.81, -1.4, 1.5, 'circle', 0.8]]);
  assert.deepEqual(AM2302().body, { w: 15.4, h: 7.8, height: 25.1, round: false });
  assert.deepEqual(row(BUZZER_12MM()), [['1', -3.8, 0, 2.0, 'rect', 1.0], ['2', 3.8, 0, 2.0, 'circle', 1.0]]);
  assert.deepEqual(BUZZER_12MM().body, { w: 12.0, h: 12.0, height: 9.5, round: true });
  for (const fp of [DHT11(), AM2302(), BUZZER_12MM()]) assert.deepEqual([fp.mount, fp.generic, fp.rows], ['tht', false, undefined]);
});

test('a DHT sensor or the buzzer is named by Footprint or the maker part number; its pins land by name', () => {
  for (const text of ['Aosong_DHT11_5.5x12.0_P2.54mm', 'DHT11', 'dht-11']) assert.equal(moduleNamed(text)?.board, 'DHT11', text);
  for (const text of ['ASAIR_AM2302_P2.54mm_Vertical', 'DHT22', 'AM2302', 'DHT22/AM2302']) assert.equal(moduleNamed(text)?.board, 'DHT22', text);
  for (const text of ['Buzzer_12x9.5RM7.6', 'buzzer 12x9.5 RM7.6']) assert.equal(moduleNamed(text)?.board, '12 mm buzzer', text);
  for (const text of ['DHT', 'DHT21', 'DHT11 module', 'KY-015', 'Buzzer', 'BZ-12MM', 'Buzzer_15x7.5RM7.6', 'TO-92']) assert.equal(moduleNamed(text), null, text);
  // The catalog's rows say “TO-92”; the part number is what names the sensor.
  assert.equal(moduleNamed('TO-92', 'DHT11')?.board, 'DHT11');
  assert.equal(moduleNamed('TO-92', 'DHT22/AM2302')?.board, 'DHT22');
  assert.equal(moduleNamed('', 'BZ-12MM'), null);

  const padOf = (choice: ReturnType<typeof footprintFor>, pin: string) => choice.fp!.pads[choice.pinPad.get(pin)!].num;
  const dht = (pins: string[], over: Partial<CComp> = {}) => footprintFor(comp({ type: 'generic', name: 'DHT22', footprint: 'TO-92', partNumber: 'DHT22/AM2302', ...over }), pins);
  const named = dht(['VCC', 'DATA', 'GND']);
  assert.equal(named.fp!.id, 'ASAIR_AM2302_P2.54mm_Vertical');
  assert.deepEqual(['VCC', 'DATA', 'GND'].map((p) => padOf(named, p)), ['1', '2', '4']);
  assert.equal(named.pinPad.size, 3, 'pad 3 is given to no pin');
  const sheet = dht(['VDD', 'SDA', 'NC', 'gnd']);
  assert.deepEqual(['VDD', 'SDA', 'NC', 'gnd'].map((p) => padOf(sheet, p)), ['1', '2', '3', '4']);
  const byNumber = dht(['1', 'Pin2', '4']);
  assert.deepEqual(['1', 'Pin2', '4'].map((p) => padOf(byNumber, p)), ['1', '2', '4']);
  // A name the data sheet does not have, two names for one pin, or no name: the header, with the reason.
  const out = dht(['VCC', 'OUT', 'GND']);
  assert.equal(out.fp!.id, 'PinHeader_1x05_P2.54mm');
  assert.equal(out.reason, 'pin “OUT” is not a pin of the DHT22: use VCC, DATA, NC and GND, or the pin numbers 1 to 4');
  assert.equal(dht(['VCC', 'VDD']).reason, 'pins “VCC” and “VDD” are the same pin of the DHT22');
  assert.match(dht(['VCC', '~3']).reason, /names no pin, so its pad on the DHT22 is unknown/);
  // The name alone picks nothing, as for the boards.
  const bare = footprintFor(comp({ type: 'dht22', name: 'DHT22' }), ['VCC', 'DATA', 'GND']);
  assert.equal(bare.fp!.id, 'PinHeader_1x04_P2.54mm');
  assert.match(bare.reason, /until Footprint names it: DHT22 is the bare four-pin sensor/);

  // The buzzer: + is pad 1. The Studio's own symbol calls the pins Positive and Negative.
  const buzzer = (pins: string[]) => footprintFor(comp({ type: 'generic', name: 'Buzzer', footprint: 'Buzzer_12x9.5RM7.6' }), pins);
  assert.deepEqual(['Positive', 'Negative'].map((p) => padOf(buzzer(['Negative', 'Positive']), p)), ['1', '2']);
  assert.deepEqual(['+', '-'].map((p) => padOf(buzzer(['+', '-']), p)), ['1', '2']);
  assert.deepEqual(['+', '−'].map((p) => padOf(buzzer(['−', '+']), p)), ['1', '2']);
  assert.equal(buzzer(['A', 'B']).fp!.generic, true, 'a polarised part is never placed by wiring order');
  assert.match(buzzer(['A', 'B']).reason, /pins “A”, “B” are not pins of the 12 mm buzzer: use Positive and Negative, or \+ and −/);
});

// The type the Library panel gives a catalog part it drops (guessType in
// panels/LibraryPanel.tsx), for the names the catalog has.
const libraryType = (name: string): string => (/resistor/i.test(name) ? 'resistor' : /capacitor/i.test(name) ? 'capacitor'
  : /\bled/i.test(name) ? 'led' : /esp|arduino/i.test(name) ? 'module' : 'generic');

/** The seeded part catalog: every row's name, part number, pin names and Footprint text. */
function catalogRows(): Array<{ name: string; partNumber: string; pins: string[]; footprint: string }> {
  const sql = fs.readFileSync(new URL('../../../server/hardware-schema.sql', import.meta.url), 'utf8');
  const seed = sql.slice(sql.indexOf('insert into public.hardware_component_catalog'), sql.indexOf('Seed: demo project'));
  const row = /\('[0-9a-f-]{36}', '([^']*)', '[^']*', '([^']*)', '[^']*',\s*'(\[.*?\])'::jsonb,\s*'[^']*', '([^']*)'/g;
  return [...seed.matchAll(row)].map((m) => ({ name: m[1], partNumber: m[2], pins: (JSON.parse(m[3]) as Array<{ name: string }>).map((p) => p.name), footprint: m[4] }));
}

test('every part of the catalog, dropped as the Library drops it: its real pattern, or the reason it has none', () => {
  // Catalog name → the pattern, and for a stand-in header what its reason has to say.
  const expected: Record<string, [string, RegExp?]> = {
    'ESP32 Dev Board': ['PinHeader_1x12_P2.54mm', /no land pattern for the ESP32-DEVKIT-V1: it is not in the KiCad or Espressif footprint libraries.*set Footprint to ESP32-DevKitC-V4/],
    'Arduino Uno': ['Arduino_UNO_R3_Shield'],
    DHT11: ['Aosong_DHT11_5.5x12.0_P2.54mm'],
    DHT22: ['ASAIR_AM2302_P2.54mm_Vertical'],
    BMP280: ['PinHeader_1x06_P2.54mm', /breakout boards differ by maker.*the pins in the Studio's order \(VCC, GND, SCL, SDA, CSB, SDO\), not the module's: check it against the module before soldering/],
    '0.96" I2C OLED': ['PinHeader_1x04_P2.54mm', /sold with GND first and with VCC first.*the pins in the Studio's order \(GND, VCC, SCL, SDA\), not the module's: check it against the module before soldering/],
    LED: ['LED_D5.0mm'],
    Resistor: ['R_Axial_DIN0207_P10.16mm'],
    Capacitor: ['CP_Radial_D10.0mm_P5.00mm'],
    'Push Button': ['SW_PUSH_6mm'],
    Buzzer: ['PinHeader_1x02_P2.54mm', /pins 7\.6 mm or 5\.0 mm apart, and “BZ-12MM” does not say which.*set Footprint to Buzzer_12x9\.5RM7\.6/],
    Potentiometer: ['PinHeader_1x03_P2.54mm', /“POT-6MM” is not in the Studio's library, which has two potentiometers: a 3296W trimmer \(leave Footprint empty\) and a 16 mm panel potentiometer \(set Footprint to Panel\)/],
    '5V Supply': ['PinHeader_1x02_P2.54mm'],
    '3.3V Supply': ['PinHeader_1x02_P2.54mm'],
    GND: [''],
  };
  const rows = catalogRows();
  assert.equal(rows.length, 15);
  assert.deepEqual(rows.map((r) => r.name).sort(), Object.keys(expected).sort());
  for (const r of rows) {
    const choice = footprintFor(comp({ type: libraryType(r.name), name: r.name, footprint: r.footprint, partNumber: r.partNumber }), r.pins);
    const [id, reason] = expected[r.name];
    assert.equal(choice.fp ? choice.fp.id : '', id, r.name);
    if (!choice.fp) { assert.equal(choice.skip, 'label', r.name); continue; }
    assert.equal(choice.fp.generic, !!reason, r.name);
    if (reason) assert.match(choice.reason, reason, r.name);
    else assert.equal(choice.reason, '', r.name);
    // Every pin the catalog gives the part has a pad of its own.
    assert.equal(new Set(r.pins.map((p) => choice.pinPad.get(p))).size, r.pins.length, r.name);
    assert.ok(r.pins.every((p) => choice.pinPad.get(p) !== undefined), r.name);
  }
  // The pins that carry a meaning are on the pad that means it.
  const pad = (name: string, pin: string) => {
    const r = rows.find((x) => x.name === name)!;
    const choice = footprintFor(comp({ type: libraryType(r.name), name: r.name, footprint: r.footprint, partNumber: r.partNumber }), r.pins);
    return choice.fp!.pads[choice.pinPad.get(pin)!].num;
  };
  assert.deepEqual(['VCC', 'DATA', 'NC', 'GND'].map((p) => pad('DHT11', p)), ['1', '2', '3', '4']);
  assert.deepEqual(['VCC', 'DATA', 'NC', 'GND'].map((p) => pad('DHT22', p)), ['1', '2', '3', '4']);
  assert.deepEqual([pad('LED', 'Cathode'), pad('LED', 'Anode')], ['1', '2']);
  assert.deepEqual([pad('Capacitor', 'Positive'), pad('Capacitor', 'Negative')], ['1', '2']);
  assert.deepEqual(['Pin1', 'Pin2', 'Pin3', 'Pin4'].map((p) => pad('Push Button', p)), ['1', '2', '3', '4']);
  assert.deepEqual([pad('Arduino Uno', 'D0'), pad('Arduino Uno', 'D13'), pad('Arduino Uno', 'A0'), pad('Arduino Uno', 'A5')], ['15', '28', '9', '14']);
  // A Footprint set by hand to something the Studio has wins over the catalog's part number.
  assert.equal(footprintFor(comp({ type: 'generic', name: 'Buzzer', footprint: 'Buzzer_12x9.5RM7.6', partNumber: 'BZ-12MM' }), ['Positive', 'Negative']).fp!.id, 'Buzzer_12x9.5RM7.6');
  assert.equal(footprintFor(comp({ type: 'module', name: 'ESP32 Dev Board', footprint: 'ESP32-DevKitC-V4', partNumber: 'ESP32-DEVKIT-V1' }), ['GPIO4', 'GND']).fp!.id, 'ESP32-DevKitC-V4');
  assert.equal(footprintFor(comp({ type: 'generic', name: 'BMP280', footprint: 'SOIC-8', partNumber: 'BMP280' }), ['1', '8']).fp!.id, 'SOIC-8_3.9x4.9mm_P1.27mm');
});

test('the LED and tactile switch are found by the catalog\'s names for them and by the library\'s', () => {
  const led = (footprint: string) => footprintFor(comp({ type: 'led', name: 'LED', footprint }), ['Anode', 'Cathode']).fp!.id;
  for (const text of ['LED-5MM', 'LED_D5.0mm', 'led 5mm', 'THT', '']) assert.equal(led(text), 'LED_D5.0mm', text);
  for (const text of ['LED-3MM', 'LED_D3.0mm', 'THT 3mm']) assert.equal(led(text), 'LED_D3.0mm', text);
  assert.equal(led('LED-10MM'), 'PinHeader_1x02_P2.54mm');
  const button = (footprint: string) => footprintFor(comp({ type: 'button', name: 'Button', footprint }), ['Pin1', 'Pin2']).fp!.id;
  for (const text of ['BTN-6MM', 'SW_PUSH_6mm', 'button 6mm', '6x6', 'THT', '']) assert.equal(button(text), 'SW_PUSH_6mm', text);
  for (const text of ['BTN-12MM', 'SW_PUSH_12mm']) assert.equal(button(text), 'PinHeader_1x04_P2.54mm', text);
});

test('a catalog DHT22 on a board: pad 3 has a hole and no net, and the body is drawn where the library has it', () => {
  const b = board(catalogKit());
  const t1 = b.parts.find((p) => p.fp.id === 'ASAIR_AM2302_P2.54mm_Vertical')!;
  assert.deepEqual(t1.pads.map((i) => b.nets[b.pads[i].net]?.name), ['5V', 'DHT22', undefined, 'GND']);
  assert.ok(t1.pads.every((i) => b.pads[i].drill === 0.8));
  // The pin row is 1.4 mm from the centre of the body's box.
  near((t1.box.minY + t1.box.maxY) / 2 - b.pads[t1.pads[0]].y, 1.4);
  assert.deepEqual(partAreas(t1), [t1.box]);
  assert.equal(b.parts.filter((p) => p.fp.generic).length, 0);
  assert.deepEqual(b.overlaps, []);
});

test('the Arduino shield template: the Uno\'s four shield headers, and a circuit added to it routes with a passing check', () => {
  const t = templateById('tpl-uno-shield')!;
  assert.equal(t.design.components[0].footprint, 'Arduino_UNO_R3_Shield');
  const empty = fab(cloneSeed(t) as Design);
  assert.deepEqual(empty.board.parts.map((p) => [p.fp.id, p.fp.generic, p.pads.length]), [['Arduino_UNO_R3_Shield', false, 32]]);
  assert.equal(empty.board.pads.length, 32);
  assert.deepEqual([empty.routing.connections, empty.routing.unrouted.length, empty.check.ok], [0, 0, true]);
  assert.deepEqual(empty.check.violations, []);

  // What a user adds first: an LED on D13 through a resistor, and a button on D2.
  const d = cloneSeed(t) as Design;
  d.components!.push(
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '220', footprint: 'THT', x: 420, y: 160 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: 'THT', x: 540, y: 160 },
    { id: 's1', type: 'button', name: 'Button', x: 420, y: 280 },
    { id: 'g1', type: 'generic', name: 'GND', x: 540, y: 380 },
  );
  d.nets = [
    { id: 'n1', name: 'D13', connections: [{ componentId: 'comp-uno', pinId: 'D13' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'n2', name: 'LEDA', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }] },
    { id: 'n3', name: 'BTN', connections: [{ componentId: 'comp-uno', pinId: 'D2' }, { componentId: 's1', pinId: 'Pin1' }] },
    { id: 'n4', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'comp-uno', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }, { componentId: 's1', pinId: 'Pin2' }] },
  ];
  const f = fab(d);
  assert.equal(f.board.parts.find((p) => p.name === 'Arduino Uno')!.fp.id, 'Arduino_UNO_R3_Shield');
  assert.deepEqual(f.board.parts.filter((p) => p.fp.generic), []);
  assert.equal(f.routing.connections, 5);
  assert.deepEqual(f.routing.unrouted, []);
  assert.deepEqual(f.check.violations, []);
  assert.equal(f.check.ok, true);

  // Every template's board builds, routes what it has and passes the check.
  for (const tpl of TEMPLATES) {
    const built = fab(cloneSeed(tpl) as Design);
    assert.equal(built.routing.routed, built.routing.connections, tpl.id);
    assert.equal(built.check.ok, true, tpl.id);
  }
});

// ── P19: the router and the copper check on the new patterns ─────────────────

for (const [name, make, patterns] of [
  ['soicTimer', soicTimer, ['SOIC-8_3.9x4.9mm_P1.27mm']],
  ['dipTimer', dipTimer, ['DIP-8_W7.62mm', 'SOT-23', 'TO-220-3_Vertical', 'TO-92_Inline_Wide']],
  ['unoShield', unoShield, ['Arduino_UNO_R3_Shield']],
  ['carrier', carrier, ['Arduino_Nano', 'ESP32-DevKitC-V4']],
  ['catalogKit', catalogKit, ['Arduino_UNO_R3_Shield', 'ASAIR_AM2302_P2.54mm_Vertical', 'Aosong_DHT11_5.5x12.0_P2.54mm', 'LED_D5.0mm', 'SW_PUSH_6mm', 'Buzzer_12x9.5RM7.6']],
] as Array<[string, () => Design, string[]]>) {
  test(`${name}: ${patterns.join(', ')} route completely and the independent check passes`, () => {
    const f = fab(make());
    for (const id of patterns) assert.ok(f.board.parts.some((p) => p.fp.id === id), id);
    assert.deepEqual(f.board.parts.filter((p) => p.fp.generic).map((p) => p.ref), []);
    assert.ok(f.routing.connections > 0);
    assert.deepEqual(f.routing.unrouted, []);
    assert.equal(f.routing.routed, f.routing.connections);
    assert.deepEqual(f.check.violations, []);
    assert.equal(f.check.ok, true);
    assert.ok(f.check.minGap === null || f.check.minGap >= 0.2 - 1e-9, `gap ${f.check.minGap}`);
    assert.deepEqual(f.board.overlaps, []);
  });
}

test('surface-mount packages escape to a header on the 0.25 mm grid, at any quarter turn', () => {
  // The package above a pin header 12 mm away. Each pad goes to the header pin
  // that keeps the nets from crossing (pads taken counter-clockwise from the
  // side facing away from the header, pins left to right), so a connection
  // that fails is one the router could not get out of the pattern.
  const escape = (footprint: string, rot: number) => {
    const d = {
      components: [ic(footprint, { id: 'u' }), { id: 'j', type: 'generic', name: 'Connector', x: 0, y: 200 }],
      nets: [],
      pcb: { u: { x: 30, y: 12, rot }, j: { x: 30, y: 24 } },
    } as Design;
    const bare = board(d);
    const u = bare.parts[0];
    const turn = (i: number) => { const p = bare.pads[i]; const a = Math.atan2(-(p.x - u.x), -(p.y - u.y)); return a < -1e-9 ? a + 2 * Math.PI : a; };
    const order = [...u.pads].sort((i, j) => turn(i) - turn(j));
    d.nets = order.map((i, k) => ({ id: `n${k}`, name: `N${k + 1}`, connections: [{ componentId: 'u', pinId: bare.pads[i].num }, { componentId: 'j', pinId: `P${k + 1}` }] }));
    return fab(d);
  };
  // SOIC (0.67 mm between pads) and the three-lead SOT-23: every pad, every turn.
  for (const [footprint, pins] of [['SOIC-8', 8], ['SOIC-14', 14], ['SOIC-16', 16], ['SOT-23', 3]] as Array<[string, number]>) {
    for (const rot of [0, 90, 180, 270]) {
      const f = escape(footprint, rot);
      assert.equal(f.routing.connections, pins);
      assert.equal(f.routing.routed, pins, `${footprint} at ${rot}°: ${f.routing.routed} of ${pins}`);
      assert.deepEqual(f.check.violations, [], `${footprint} at ${rot}°`);
    }
  }
  // SOT-23-5 and -6 (0.35 mm between pads): the router reaches a pad from the
  // four grid points around its centre, and with no rip-up a neighbour's track
  // laid first can take all four of a middle pad's. That connection is then
  // reported as unrouted; it is never forced, and the copper that is drawn is clean.
  for (const [footprint, pins] of [['SOT-23-5', 5], ['SOT-23-6', 6]] as Array<[string, number]>) {
    for (const rot of [0, 90, 180, 270]) {
      const f = escape(footprint, rot);
      assert.deepEqual(f.check.violations, [], `${footprint} at ${rot}°`);
      assert.equal(f.routing.routed + f.routing.unrouted.length, pins);
      assert.ok(f.routing.routed >= pins - 2, `${footprint} at ${rot}°: ${f.routing.routed} of ${pins}`);
    }
  }
});

test('thirty random boards of ICs and modules: whatever the router draws, the check finds no fault in it', () => {
  const rng = (seed: number) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  const kinds = [
    { type: 'resistor', name: 'Resistor', fps: ['0402', '0603', '0805', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'capacitor', name: 'Capacitor', fps: ['0603', '0805', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'ic', name: 'IC', fps: ['SOIC-8', 'DIP-8'], pins: nums(8) },
    { type: 'ic', name: 'IC', fps: ['SOIC-14', 'SOIC-16', 'DIP-14', 'DIP-16'], pins: nums(14) },
    { type: 'ic', name: 'IC', fps: ['DIP-28', 'DIP-28 wide'], pins: nums(28) },
    { type: 'ic', name: 'IC', fps: ['SOT-23', 'TO-220', 'TO-92'], pins: nums(3) },
    { type: 'ic', name: 'IC', fps: ['SOT-23-5', 'SOT-23-6'], pins: nums(5) },
    { type: 'module', name: 'Arduino Uno', fps: ['Arduino_UNO_R3_Shield'], pins: ['D2', 'D3', 'D9', 'D13', 'A0', 'A1', 'GND', '5V', 'SDA', 'SCL'] },
    { type: 'module', name: 'Arduino Nano', fps: ['Arduino_Nano'], pins: ['D2', 'D3', 'D9', 'D13', 'A0', 'A7', 'GND', '5V'] },
    { type: 'module', name: 'ESP32', fps: ['ESP32-DevKitC-V4'], pins: ['GPIO4', 'GPIO5', 'GPIO16', 'GPIO21', 'GPIO22', 'GND', '3V3', '5V'] },
  ];
  let connections = 0;
  let routed = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed * 7919);
    const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
    const components: Design['components'] = [];
    const pins: Array<[string, string]> = [];
    const pcb: Record<string, { x: number; y: number; rot: number }> = {};
    // Half the boards are placed by hand, anywhere, at any quarter turn: parts may collide.
    const byHand = seed % 2 === 0;
    for (let i = 0; i < 3 + Math.floor(r() * 9); i++) {
      const k = pick(kinds);
      components.push({ id: `c${i}`, type: k.type, name: k.name, footprint: pick(k.fps), x: i * 100, y: 0 });
      for (const p of k.pins) if (r() < (k.pins.length > 8 ? 0.5 : 0.8)) pins.push([`c${i}`, p]);
      if (byHand) pcb[`c${i}`] = { x: Math.round(r() * 160) / 2, y: Math.round(r() * 120) / 2, rot: pick([0, 90, 180, 270]) };
    }
    for (let i = pins.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pins[i], pins[j]] = [pins[j], pins[i]]; }
    const nets: NonNullable<Design['nets']> = [];
    for (let i = 0; i < pins.length;) {
      const len = 1 + Math.floor(r() * 4);
      nets.push({ id: `n${nets.length}`, name: `N${nets.length}`, connections: pins.slice(i, i + len).map(([componentId, pinId]) => ({ componentId, pinId })) });
      i += len;
    }
    const f = fab({ components, nets, ...(byHand ? { pcb } : {}) } as Design);
    assert.deepEqual(f.board.parts.filter((p) => p.fp.generic), [], `board ${seed}: every part has its real pattern`);
    connections += f.routing.connections;
    routed += f.routing.routed;
    assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections, `board ${seed}`);
    // Pads thrown onto each other are the placement's fault and are reported;
    // a fault in a track or a via, or a connection claimed and not made, would be the router's.
    const faults = f.check.violations.filter((v) => /track|via/.test(v.text) || v.kind === 'open' || v.kind === 'width');
    assert.deepEqual(faults, [], `board ${seed}`);
    if (!byHand) assert.equal(f.check.ok, true, `board ${seed}: an auto-placed board has no fault at all`);
  }
  assert.ok(connections > 300 && routed / connections > 0.85, `${routed} of ${connections} routed`);
});
