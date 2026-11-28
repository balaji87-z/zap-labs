// P18 board model unit tests: the land patterns carry the published numbers,
// each part gets the footprint its package calls for (or a header that says
// it is generic), pins land on the right pads, labels are not parts, stored
// placements are centres, and the outline and holes follow the placement.
// Run: node --test studio/app/tests/pcb.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CComp, Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { chipFootprint, footprintFor, pinHeader } from '../src/canvas/footprints.ts';
import { autoPlace, boardOf, boardSize, connectionCount, courtyardOf, exportX, exportY, rotate } from '../src/canvas/pcb.ts';
import { blink, caged, mixed, overlapped } from './fab-fixtures.mts';

const comp = (over: Partial<CComp>): CComp => ({ id: 'x', type: 'resistor', name: 'Resistor', x: 0, y: 0, ...over });
const board = (d: Design) => boardOf(d, refdesMap(listComps(d)));
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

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
