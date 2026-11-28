// P23: fine-pitch packages (TQFP, LQFP, QFN, TSSOP, SSOP, MSOP) and breakout
// boards named by their maker. The patterns carry the library's numbers, a
// short name is taken only when it fits one library file, the exposed pad is a
// pad like any other, rounded pads are measured and exported as rounded, and
// the router's reach into each pitch is what the documentation says it is.
// Every pad against its published file: scripts/studio-p19-footprints-verify.mjs.
// Run: node --test studio/app/tests/pcb-p23.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CComp, Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import {
  ADAFRUIT_BMP280, ADAFRUIT_SSD1306, DOIT_DEVKIT_V1_30, DOIT_DEVKIT_V1_PINS, ER_OLEDM091, FINE_LEFT_OUT, FINE_PACKAGES,
  fineFootprint, footprintFor, moduleNamed, packageNamed,
} from '../src/canvas/footprints.ts';
import { boardOf } from '../src/canvas/pcb.ts';
import { fabOf } from '../src/canvas/fab.ts';
import { gapBetween } from '../src/canvas/pcbcheck.ts';
import { copperGerber, maskGerber } from '../src/canvas/gerber.ts';
import { ipc2581Of } from '../src/canvas/ipc2581.ts';
import { addRoute, drawnFault, lockNet, settleCopper, storedCopper } from '../src/canvas/pcbmanual.ts';
import { exportChecklist, fabBlocked, fabChecklist, tightPad } from '../src/panels/exporters.ts';
import { P23_FIXTURES, breakouts, megaQfn, megaQfp, rp2040, rp2040Thin, stm32Lqfp } from './fab-fixtures.mts';

const refs = (d: Design) => refdesMap(listComps(d));
const fab = (d: Design) => fabOf(d, refs(d));
const ic = (footprint: string, over: Partial<CComp> = {}): CComp => ({ id: 'x', type: 'ic', name: 'IC', footprint, x: 0, y: 0, ...over });
const pick = (text: string) => packageNamed(text);
const id = (text: string) => pick(text)?.fp?.id;
const why = (text: string) => pick(text)?.why || '';
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const QFN32 = 'QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm';

test('a quad package is four rows numbered counter-clockwise from the top of the left side, with the library\'s numbers', () => {
  const q = fineFootprint('TQFP-32_7x7mm_P0.8mm')!;
  assert.equal(q.pads.length, 32);
  assert.equal(q.mount, 'smd');
  const at = (num: string) => { const p = q.pads.find((k) => k.num === num)!; return [p.x, p.y, p.w, p.h, p.r, p.drill]; };
  assert.deepEqual(at('1'), [-4.1625, -2.8, 1.475, 0.55, 0.1375, 0]);
  assert.deepEqual(at('8'), [-4.1625, 2.8, 1.475, 0.55, 0.1375, 0]);
  assert.deepEqual(at('9'), [-2.8, 4.1625, 0.55, 1.475, 0.1375, 0]);
  assert.deepEqual(at('17'), [4.1625, 2.8, 1.475, 0.55, 0.1375, 0]);
  assert.deepEqual(at('25'), [2.8, -4.1625, 0.55, 1.475, 0.1375, 0]);
  assert.deepEqual(at('32'), [-2.8, -4.1625, 0.55, 1.475, 0.1375, 0]);
  assert.deepEqual(q.body, { w: 7, h: 7, height: 1.2, round: false });
  assert.equal(q.exposed, undefined);

  // A QFN has the same ring and one more pad in the middle, numbered after the last pin.
  const n = fineFootprint(QFN32)!;
  assert.equal(n.pads.length, 33);
  assert.deepEqual(n.pads[0], { num: '1', x: -2.4375, y: -1.75, w: 0.875, h: 0.25, shape: 'rect', drill: 0, r: 0.0625 });
  assert.deepEqual(n.pads[32], { num: '33', x: 0, y: 0, w: 3.1, h: 3.1, shape: 'rect', drill: 0 });
  assert.equal(n.exposed, '33');
  assert.match(n.label, /^QFN-32, 5 × 5 mm body, 0\.5 mm pitch, exposed pad 3\.1 × 3\.1 mm \(pad 33\)$/);

  // Two rows for the small-outline families; the few library files with square pads stay square.
  const t = fineFootprint('TSSOP-16_4.4x5mm_P0.65mm')!;
  assert.deepEqual(t.pads.map((p) => p.num), Array.from({ length: 16 }, (_, i) => String(i + 1)));
  assert.deepEqual([t.pads[0].x, t.pads[0].y, t.pads[8].x, t.pads[8].y, t.pads[15].y], [-2.8625, -2.275, 2.8625, 2.275, -2.275]);
  assert.equal(fineFootprint('SSOP-20_3.9x8.7mm_P0.635mm')!.pads[0].r, undefined);
  assert.equal(fineFootprint('TQFP-32'), null);

  // Every file the Studio has: the right count, pad 1 at the top left, nothing closer than the 0.2 mm rule.
  assert.equal(FINE_PACKAGES.length, 111);
  for (const k of FINE_PACKAGES) {
    const fp = fineFootprint(k.name)!;
    assert.equal(fp.pads.length, k.pins + (k.ep ? 1 : 0), k.name);
    assert.ok(fp.pads[0].x < 0 && fp.pads[0].y < 0, k.name);
    const shape = (p: typeof fp.pads[0]) => ({ t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, k: p.r });
    let gap = Infinity;
    for (let i = 0; i < fp.pads.length; i++) for (let j = i + 1; j < fp.pads.length; j++) gap = Math.min(gap, gapBetween(shape(fp.pads[i]), shape(fp.pads[j])));
    assert.ok(gap >= 0.2 - 1e-9, `${k.name}: ${gap}`);
  }
});

test('a short name is taken only when it fits exactly one library file; otherwise the reason lists what it could mean', () => {
  // The library's own names, in any case.
  assert.equal(id('TQFP-32_7x7mm_P0.8mm'), 'TQFP-32_7x7mm_P0.8mm');
  assert.equal(id(QFN32.toLowerCase()), QFN32);
  // One file of that family and pin count: the short name is enough.
  assert.equal(id('LQFP48'), 'LQFP-48_7x7mm_P0.5mm');
  assert.equal(id('TQFP-44'), 'TQFP-44_10x10mm_P0.8mm');
  assert.equal(id('lqfp-100'), 'LQFP-100_14x14mm_P0.5mm');
  assert.equal(id('MSOP8'), 'MSOP-8_3x3mm_P0.65mm');
  // A size, a pitch or an exposed pad narrows it down.
  assert.equal(id('TQFP-32 7x7'), 'TQFP-32_7x7mm_P0.8mm');
  assert.equal(id('tqfp32_5x5mm'), 'TQFP-32_5x5mm_P0.5mm');
  assert.equal(id('TQFP-32 P0.8'), 'TQFP-32_7x7mm_P0.8mm');
  assert.equal(id('TSSOP-14 0.65mm'), 'TSSOP-14_4.4x5mm_P0.65mm');
  assert.equal(id('LQFP-64 10×10'), 'LQFP-64_10x10mm_P0.5mm');
  assert.equal(id('QFN-32 5x5 EP3.1'), QFN32);
  assert.equal(id('QFN-56-7x7-EP3.2x3.2'), 'QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm');
  assert.equal(id('QFN-40 6x6'), 'QFN-40-1EP_6x6mm_P0.5mm_EP4.6x4.6mm');
  assert.equal(id('QFN-16 4x4 P0.65 EP2.7'), 'QFN-16-1EP_4x4mm_P0.65mm_EP2.7x2.7mm');

  // More than one file fits: no pattern, and the reason names them.
  assert.deepEqual(pick('TQFP-32'), {
    fp: null, name: 'TQFP-32',
    why: '“TQFP-32” fits more than one package and the Studio does not choose between them. Set Footprint to TQFP-32_5x5mm_P0.5mm or TQFP-32_7x7mm_P0.8mm, whichever the part\'s data sheet shows',
  });
  assert.match(why('QFN-32'), /^QFN-32 is made 4 × 4 mm at 0\.4 mm pitch, 5 × 5 mm at 0\.5 mm pitch and 7 × 7 mm at 0\.65 mm pitch, with exposed pads of several sizes\. .*such as QFN-32-1EP_4x4mm_P0\.4mm_EP2\.9x2\.9mm; “QFN-32 4x4” lists/);
  assert.match(why('QFN-32 5x5'), /Set Footprint to QFN-32-1EP_5x5mm_P0\.5mm_EP3\.1x3\.1mm, .*EP3\.6x3\.6mm or QFN-32-1EP_5x5mm_P0\.5mm_EP3\.7x3\.7mm, whichever/);
  // One file the Studio has and one it left out still is two meanings.
  assert.match(why('TSSOP-14'), /Set Footprint to TSSOP-14_4\.4x5mm_P0\.65mm, if that is what the part's data sheet shows\. The library also has TSSOP-14_4\.4x3\.6mm_P0\.4mm, which the Studio does not offer: its pads are 0\.15 mm apart/);
  assert.match(why('LQFP-64'), /LQFP-64_10x10mm_P0\.5mm or LQFP-64_14x14mm_P0\.8mm.*also has LQFP-64_7x7mm_P0\.4mm/);

  // Sizes and families the Studio does not have say so.
  assert.equal(why('QFN-36'), 'the Studio has no QFN-36 pattern: its QFN patterns have 16, 20, 24, 28, 32, 40, 44, 48 and 56 pins');
  assert.equal(why('TQFP-32 6x6'), 'the Studio has no TQFP-32 of that size. It has TQFP-32_5x5mm_P0.5mm and TQFP-32_7x7mm_P0.8mm');
  assert.match(why('MSOP-10'), /^the Studio does not offer MSOP-10_3x3mm_P0\.5mm: its pads are 0\.15 mm apart/);
  assert.match(why('QFN-48-1EP_5x5mm_P0.35mm_EP3.7x3.7mm'), /^the Studio does not offer QFN-48-1EP_5x5mm_P0\.35mm_EP3\.7x3\.7mm: it is not a ring of identical pads/);
  assert.equal(why('TSSOP-14-1EP_4.4x5mm_P0.65mm'), 'the Studio has no TSSOP pattern with an exposed pad');
  assert.equal(FINE_LEFT_OUT.length, 28);
  // Names with something the Studio cannot read are not these packages at all.
  for (const other of ['TQFP-32_7x7mm_P0.8mm_ThermalVias', 'QFN', 'VQFN-32', 'QFP-44', 'TSSOP', 'LQFP-48 rev B']) assert.equal(pick(other), null, other);

  // On a part, an unresolved name is a generic header that carries the reason.
  const part = footprintFor(ic('QFN-32'), ['1', '2']);
  assert.equal(part.fp!.generic, true);
  assert.match(part.reason, /^QFN-32 is made 4 × 4 mm/);
});

test('the exposed pad is the pad after the last pin: wired by that number or as EP, unconnected copper when it is not', () => {
  const byName = footprintFor(ic(QFN32), ['1', '32', 'EP']);
  assert.equal(byName.fp!.id, QFN32);
  assert.deepEqual([...byName.pinPad].map(([pin, i]) => [pin, byName.fp!.pads[i].num]), [['1', '1'], ['32', '32'], ['EP', '33']]);
  for (const name of ['33', 'Pin33', 'epad', 'Exposed pad', 'thermal_pad']) {
    const c = footprintFor(ic(QFN32), [name]);
    assert.equal(c.fp!.pads[c.pinPad.get(name)!].num, '33', name);
  }
  assert.equal(footprintFor(ic(QFN32), ['EP', '33']).reason, `pins “EP” and “33” are the same pad of ${QFN32}`);
  assert.equal(footprintFor(ic(QFN32), ['1', 'GND']).reason,
    `pin “GND” has a name, not a pad number, and the Studio has no pinout for this part: name the pins 1 to 32, and the exposed pad 33 or EP, to use ${QFN32}`);
  // A package without one has no pad of that name.
  assert.match(footprintFor(ic('LQFP48'), ['1', 'EP']).reason, /^pin “EP” has a name, not a pad number.*name the pins 1 to 48 to use LQFP-48_7x7mm_P0\.5mm$/);
  // Not wired: it is still copper on the board, on no net.
  const d = { components: [ic(QFN32, { id: 'u' })], nets: [] } as Design;
  const b = boardOf(d, refs(d));
  assert.equal(b.pads.length, 33);
  assert.equal(b.pads[32].net, -1);
  assert.equal(fab(d).check.ok, true);
});

test('rounded corners are measured as rounded: the corner pads of a QFN-32 are 0.229 mm apart, not 0.177', () => {
  const d = { components: [ic(QFN32, { id: 'u' })], nets: [], pcb: { u: { x: 20, y: 20 } } } as Design;
  const f = fab(d);
  const pad = (num: string) => f.board.pads.find((p) => p.num === num)!;
  const shape = (p: ReturnType<typeof pad>, round: boolean) => ({ t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, ...(round ? { k: p.r } : {}) });
  assert.equal(pad('8').r, 0.0625);
  near(gapBetween(shape(pad('8'), true), shape(pad('9'), true)), Math.hypot(0.25, 0.25) - 0.125, 1e-9);     // 0.2286
  near(gapBetween(shape(pad('8'), false), shape(pad('9'), false)), Math.hypot(0.125, 0.125), 1e-9);         // 0.1768
  // Side by side the flat edges face each other and rounding changes nothing.
  near(gapBetween(shape(pad('1'), true), shape(pad('2'), true)), 0.25, 1e-9);
  // A circle and a stroke against a rounded corner, each exact.
  const p9 = shape(pad('9'), true);
  near(gapBetween({ t: 'c', x: p9.x0 - 1, y: p9.y0 - 1, r: 0.2 }, p9), Math.hypot(1.0625, 1.0625) - 0.0625 - 0.2, 1e-9);
  near(gapBetween(p9, { t: 's', ax: p9.x0 - 1, ay: p9.y0 - 5, bx: p9.x0 - 1, by: p9.y0 + 5, r: 0.1 }), 1 - 0.1, 1e-9);
  // The whole check agrees: an unwired QFN-32 passes at the 0.2 mm rule, which square corners would not.
  assert.equal(f.check.ok, true);
  near(f.check.minGap!, 0.2286, 1e-4);
  assert.equal(f.check.minGapRule, 0.2);
});

test('rounded pads are flashed as two rectangles and four circles, and written as RectRound in IPC-2581', () => {
  const d = { components: [ic(QFN32, { id: 'u' })], nets: [], pcb: { u: { x: 20, y: 20 } } } as Design;
  const f = fab(d);
  const top = copperGerber(f.board, f.routing, 0);
  const apertures = [...top.matchAll(/%ADD\d+([CR]),([\d.X]+)\*%/g)].map((m) => `${m[1]} ${m[2]}`).sort();
  // 32 ring pads lying two ways, each a cross of two rectangles and a 0.125 mm circle at each corner; one square pad.
  assert.deepEqual(apertures, ['C 0.125', 'R 0.125X0.875', 'R 0.25X0.75', 'R 0.75X0.25', 'R 0.875X0.125', 'R 3.1X3.1']);
  assert.equal((top.match(/D03\*/g) || []).length, 32 * 6 + 1);
  assert.doesNotMatch(top, /%AM|G0[23]\*|G7[45]/);            // no macros, no arcs
  // The mask opening is the pad grown 0.05 mm a side: the corner radius grows with it.
  const mask = maskGerber(f.board, 0);
  assert.deepEqual([...mask.matchAll(/%ADD\d+([CR]),([\d.X]+)\*%/g)].map((m) => `${m[1]} ${m[2]}`).sort(),
    ['C 0.225', 'R 0.125X0.975', 'R 0.35X0.75', 'R 0.75X0.35', 'R 0.975X0.125', 'R 3.2X3.2']);
  // Where the first corner circle of pad 1 is: the pad's corner, one radius in.
  const p1 = f.board.pads[0];
  const x = Math.round((p1.x - p1.w / 2 + 0.0625 - f.board.outline.minX) * 1e6);
  const y = Math.round((f.board.outline.maxY - (p1.y - p1.h / 2 + 0.0625)) * 1e6);
  assert.ok(top.includes(`X${x}Y${y}D03*`));

  const xml = ipc2581Of(f, { name: 'qfn', revision: 1, timestamp: '2026-11-28T00:00:00Z' });
  assert.match(xml, /<EntryStandard id="RECT_0\.875x0\.25_R0\.0625">\s*<RectRound width="0\.875" height="0\.25" radius="0\.0625" upperRight="true" upperLeft="true" lowerLeft="true" lowerRight="true">/);
  assert.match(xml, /<EntryStandard id="RECT_0\.975x0\.35_R0\.1125">/);                 // its mask opening
  assert.match(xml, /<EntryStandard id="RECT_3\.1x3\.1">\s*<RectCenter width="3\.1" height="3\.1">/);
  assert.match(xml, /<PadStackDef name="SMD_RECT_0\.875x0\.25_R0\.0625">/);
  // A board with no rounded pad is written exactly as before: no RectRound anywhere.
  const plain = { components: [ic('SOIC-8', { id: 'u' })], nets: [] } as Design;
  assert.doesNotMatch(ipc2581Of(fab(plain), { name: 'p', revision: 1, timestamp: '2026-11-28T00:00:00Z' }), /RectRound|_R0/);
});

// The package above a pin header, every pad led to the header pin that keeps
// the nets from crossing: the test of pcb.test.mts for SOIC and SOT-23.
const escape = (footprint: string, rot: number, meta?: Design['meta']) => {
  const d = {
    components: [ic(footprint, { id: 'u' }), { id: 'j', type: 'generic', name: 'Connector', x: 0, y: 200 }],
    nets: [],
    pcb: { u: { x: 80, y: 12, rot }, j: { x: 80, y: 30 } },
    ...(meta ? { meta } : {}),
  } as Design;
  const bare = boardOf(d, refs(d));
  const u = bare.parts[0];
  const turn = (i: number) => { const p = bare.pads[i]; const a = Math.atan2(-(p.x - u.x), -(p.y - u.y)); return a < -1e-9 ? a + 2 * Math.PI : a; };
  const order = [...u.pads].filter((i) => bare.pads[i].num !== u.fp.exposed).sort((i, j) => turn(i) - turn(j));
  d.nets = order.map((i, k) => ({ id: `n${k}`, name: `N${k + 1}`, connections: [{ componentId: 'u', pinId: bare.pads[i].num }, { componentId: 'j', pinId: `P${k + 1}` }] }));
  return fab(d);
};

test('escape: packages down to 0.5 mm pitch get every pad out at the default 0.25 mm track, at any quarter turn', () => {
  for (const [footprint, pins] of [
    ['TQFP-32_7x7mm_P0.8mm', 32], ['TSSOP-14_4.4x5mm_P0.65mm', 14], ['MSOP-8', 8], ['SSOP-28_5.3x10.2mm_P0.65mm', 28],
    ['TQFP-32_5x5mm_P0.5mm', 32], ['LQFP48', 48], ['LQFP-64_10x10mm_P0.5mm', 64], ['TSSOP-20_4.4x5mm_P0.5mm', 20],
    ['QFN-16-1EP_3x3mm_P0.5mm_EP1.45x1.45mm', 16], ['QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm', 24], [QFN32, 32],
  ] as Array<[string, number]>) {
    for (const rot of [0, 90, 180, 270]) {
      const f = escape(footprint, rot);
      assert.equal(f.routing.connections, pins);
      assert.equal(f.routing.routed, pins, `${footprint} at ${rot}°: ${f.routing.routed} of ${pins}`);
      assert.deepEqual(f.check.violations, [], `${footprint} at ${rot}°`);
      assert.ok(f.routing.tracks.every((t) => t.width === 0.25));
    }
  }
  // A hundred pins round one header is more than two layers carry: most get out, the rest are reported.
  const big = escape('LQFP-100', 0);
  assert.equal(big.routing.routed, 97);
  assert.deepEqual(big.check.violations, []);
});

test('escape: at 0.4 mm pitch a 0.25 mm track fits between no two pads; the Studio says so, and a thinner track does it', () => {
  const RP = 'QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm';
  const stuck = escape(RP, 0);
  assert.equal(stuck.routing.routed, 0);
  assert.equal(stuck.routing.tracks.length, 0);
  assert.ok(stuck.routing.unrouted.every((u) => u.reason === 'blocked'));
  assert.equal(stuck.check.ok, true);                              // nothing drawn, nothing wrong with it
  const tight = tightPad(stuck, stuck.board.pads.findIndex((p) => p.num === '1'))!;
  near(tight.gap, 0.2);
  assert.deepEqual([tight.width, tight.clearance, tight.max], [0.25, 0.2, 0.18]);
  const row = fabChecklist(stuck).find((c) => c.key === 'routing')!;
  assert.equal(row.level, 'fail');
  assert.match(row.text, /^0 of 56 connections routed; 56 are not: .* and 53 more\. U1 pad \d+ has 0\.2 mm to the pads beside it: a 0\.25 mm track cannot leave it and stay 0\.2 mm clear of them\. In Design rules give its net a width of 0\.18 mm or less, and a minimum track that allows it$/);
  // The width the checklist names does leave the pad; how many pads then get to the header is the router's business.
  const thin = (mm: number) => escape(RP, 0, { rules: { minTraceMm: 0.127, minClearanceMm: 0.127, rules: [{ id: '1', sel: 'net != "none"', prop: 'width', mm }] } } as Design['meta']);
  const at18 = thin(0.18);
  assert.ok(at18.routing.routed > 0 && at18.routing.unrouted.every((u) => tightPad(at18, u.a) === null && tightPad(at18, u.b) === null));
  assert.deepEqual(at18.check.violations, []);
  const at127 = thin(0.127);
  assert.equal(at127.routing.routed, 56);
  assert.deepEqual(at127.check.violations, []);
  near(at127.check.minGap!, 0.2, 1e-6);
  // A pad with room is not called tight: the 0.5 mm pitch packages, and anything through-hole.
  const fine = escape('LQFP48', 0);
  assert.ok(fine.board.pads.every((p) => tightPad(fine, p.index) === null));
});

for (const [name, make, patterns] of [
  ['megaQfp', megaQfp, ['TQFP-32_7x7mm_P0.8mm', 'TSSOP-16_4.4x5mm_P0.65mm']],
  ['megaQfn', megaQfn, [QFN32, 'MSOP-8_3x3mm_P0.65mm']],
  ['stm32Lqfp', stm32Lqfp, ['LQFP-48_7x7mm_P0.5mm', 'SSOP-28_5.3x10.2mm_P0.65mm']],
  ['breakouts', breakouts, ['ESP32-DEVKIT-V1-30', 'Adafruit_BMP280', 'ER_OLEDM0.91_1x-I2C', 'Adafruit_SSD1306']],
  ['rp2040Thin', rp2040Thin, ['QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm']],
] as Array<[string, () => Design, string[]]>) {
  test(`${name}: ${patterns.join(', ')} route completely and the independent check passes`, () => {
    const f = fab(make());
    for (const pattern of patterns) assert.ok(f.board.parts.some((p) => p.fp.id === pattern), pattern);
    assert.deepEqual(f.board.parts.filter((p) => p.fp.generic).map((p) => p.ref), []);
    assert.deepEqual(f.routing.unrouted, []);
    assert.ok(f.routing.connections > 0 && f.routing.routed === f.routing.connections);
    assert.deepEqual(f.check.violations, []);
    assert.ok(f.check.minGap === null || f.check.minGap >= 0.2 - 1e-9, `gap ${f.check.minGap}`);
    assert.deepEqual(f.board.overlaps, []);
    assert.equal(fabBlocked(exportChecklist(make(), refs(make()), f), 'gerber'), null);
  });
}

test('megaQfn: the exposed pad is joined to ground through a ground pin of the ring', () => {
  const f = fab(megaQfn());
  const ep = f.board.pads.find((p) => f.board.parts[p.part].ref === 'U1' && p.num === '33')!;
  assert.equal(f.board.nets[ep.net].name, 'GND');
  // A top-layer track ends on the pad's centre: no via stands in or against a pad.
  assert.ok(f.routing.tracks.some((t) => t.net === ep.net && t.layer === 0 && t.pts.some((q) => Math.abs(q.x - ep.x) < 1e-9 && Math.abs(q.y - ep.y) < 1e-9)));
  for (const v of f.routing.vias) {
    for (const p of f.board.pads) assert.ok(Math.abs(v.x - p.x) > p.w / 2 || Math.abs(v.y - p.y) > p.h / 2, 'a via inside a pad');
  }
});

test('rp2040: at the default rules the Gerbers are refused, and the reason is the track width', () => {
  const d = rp2040();
  const f = fab(d);
  assert.equal(f.routing.routed, 6);
  assert.equal(f.routing.connections, 14);
  assert.equal(f.check.ok, true);
  const blocked = fabBlocked(exportChecklist(d, refs(d), f), 'gerber');
  assert.match(blocked || '', /6 of 14 connections routed; 8 are not: .*a 0\.25 mm track cannot leave it.*a width of 0\.18 mm or less/);
  assert.equal(fabBlocked(exportChecklist(d, refs(d), f), 'ipc2581'), blocked);
  // With 0.15 mm tracks its exposed pad is reached through a via between the ring and the pad.
  const thin = fab(rp2040Thin());
  assert.ok(thin.routing.tracks.every((t) => t.width === 0.15));
  assert.equal(Object.keys(P23_FIXTURES).length, 6);
});

test('an exposed pad no ring pin shares a net with has no way out on top; a track drawn by hand with a via in the pad joins it', () => {
  const base = {
    components: [ic(QFN32, { id: 'u' }), { id: 'v', type: 'supply', name: 'DC source', value: '3.3V', x: 0, y: 100 }, { id: 'g', type: 'generic', name: 'GND', x: 0, y: 200 }],
    nets: [{ id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'u', pinId: 'EP' }] }, { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'u', pinId: '4' }] }],
    pcb: { u: { x: 20, y: 20 }, v: { x: 20, y: 30 } },
  } as Design;
  const alone = fab(base);
  const ep = alone.board.pads.find((p) => p.num === '33')!;
  const ret = alone.board.pads.find((p) => alone.board.parts[p.part].ref === 'V1' && p.net === ep.net)!;
  assert.deepEqual(alone.routing.unrouted.map((u) => [alone.board.nets[u.net].name, u.reason]), [['GND', 'no-path']]);
  const drawn = addRoute(base, 'gnd', 0.25, [
    { x: ep.x, y: ep.y, layer: 0 }, { x: ep.x + 0.5, y: ep.y, layer: 0 }, { x: ep.x + 0.5, y: ep.y, layer: 1 }, { x: ep.x + 0.5, y: ret.y, layer: 1 }, { x: ret.x, y: ret.y, layer: 1 },
  ], { d: 0.8, drill: 0.4 });
  const done = fab(drawn);
  assert.deepEqual(done.routing.unrouted, []);
  assert.deepEqual(done.check.violations, []);
});

test('breakout boards are named by their maker, and only by a name that says which board', () => {
  for (const text of ['ESP32-DEVKIT-V1-30', 'DOIT ESP32 DEVKIT V1 30pin', 'esp32_devkit_v1_doit_30']) assert.equal(moduleNamed(text)?.board, 'DOIT ESP32 DEVKIT V1 (30 pins)', text);
  // The name without the pin count is also a 36-pin board; ESP32 alone is nothing.
  for (const text of ['ESP32-DEVKIT-V1', 'DOIT ESP32 DEVKIT V1', 'ESP32_30pin', 'ESP32 30', 'DEVKIT V1 36']) assert.equal(moduleNamed(text), null, text);
  assert.equal(moduleNamed('DIP-38', 'ESP32-DEVKIT-V1'), null);
  assert.equal(moduleNamed('Adafruit_BMP280')?.board, 'Adafruit BMP280 breakout');
  assert.equal(moduleNamed('adafruit bmp280 breakout')?.board, 'Adafruit BMP280 breakout');
  for (const text of ['Adafruit_SSD1306', 'Adafruit_SSD1306_No_Mounting_Holes']) assert.equal(moduleNamed(text)?.board, 'Adafruit 1.3 inch SSD1306 OLED', text);
  assert.equal(moduleNamed('ER_OLEDM0.91_1x-I2C')?.board, 'EastRising ER-OLEDM0.91-1x-I2C module');
  for (const text of ['BMP280', 'SSD1306', 'OLED', 'OLED-28', 'LGA-8', 'Adafruit', 'BME280', 'Adafruit_BME280', 'GY-BMP280']) assert.equal(moduleNamed(text), null, text);
  // A chip's part number names no board.
  assert.equal(moduleNamed('LGA-8', 'BMP280'), null);
  assert.equal(moduleNamed('OLED-28', 'SSD1306'), null);

  // The 30-pin DOIT board: two rows of 15, 25.4 mm apart, EN at the top left, 3V3 at the bottom right.
  const doit = DOIT_DEVKIT_V1_30();
  const pad = (num: number) => doit.pads.find((p) => p.num === String(num))!;
  assert.equal(doit.pads.length, 30);
  near(pad(16).x - pad(1).x, 25.4);
  near(pad(15).y - pad(1).y, 14 * 2.54);
  near(pad(16).y, pad(15).y);
  near(pad(30).y, pad(1).y);
  assert.deepEqual([pad(1).shape, pad(1).w, pad(2).shape, pad(2).w, pad(2).drill], ['rect', 1.7, 'circle', 1.7, 1]);
  assert.equal(doit.rows!.length, 2);
  assert.deepEqual([1, 14, 15, 16, 17, 27, 28, 30].map((n) => DOIT_DEVKIT_V1_PINS[n][0]), ['EN', 'GND', 'VIN', '3V3', 'GND', 'GPIO3', 'GPIO1', 'GPIO23']);
  // One row each for the breakouts, pad 1 at the left.
  for (const [fp, count] of [[ADAFRUIT_BMP280(), 7], [ADAFRUIT_SSD1306(), 8], [ER_OLEDM091(), 4]] as const) {
    assert.equal(fp.pads.length, count);
    assert.ok(fp.pads.every((p, i) => Math.abs(p.y) < 1e-9 && Math.abs(p.x - fp.pads[0].x - i * 2.54) < 1e-9), fp.id);
    assert.equal(fp.rows!.length, 1);
    assert.equal(fp.body.w, 0);
  }
});

test('board pins go to pads by the names the board prints; any other name keeps the generic header and says why', () => {
  const on = (footprint: string, pins: string[], over: Partial<CComp> = {}) => {
    const c = footprintFor({ id: 'x', type: 'generic', name: 'Module', footprint, x: 0, y: 0, ...over }, pins);
    return c.fp!.generic ? c.reason : pins.map((p) => c.fp!.pads[c.pinPad.get(p)!].num).join(' ');
  };
  assert.equal(on('ESP32-DEVKIT-V1-30', ['EN', 'VP', 'VN', 'D34', 'D13', 'GND', 'VIN']), '1 2 3 4 13 14 15');
  assert.equal(on('ESP32-DEVKIT-V1-30', ['3V3', 'GND2', 'D15', 'D2', 'D4', 'RX2', 'TX2', 'D5', 'D18', 'D19', 'D21', 'RX0', 'TX0', 'D22', 'D23']), '16 17 18 19 20 21 22 23 24 25 26 27 28 29 30');
  assert.equal(on('ESP32-DEVKIT-V1-30', ['GPIO16', 'IO17', 'GPIO1', 'GPIO36']), '21 22 28 2');
  assert.equal(on('ESP32-DEVKIT-V1-30', ['D4', 'GPIO4']), 'pins “D4” and “GPIO4” are the same pin of the DOIT ESP32 DEVKIT V1 (30 pins)');
  // Names the board does not print: the I2C pins are chosen in software, 5V is VIN, and it has no D16 (it prints RX2).
  for (const pin of ['SDA', 'SCL', '5V', 'VCC', 'D16', 'D1', 'GPIO6', 'D36']) assert.match(on('ESP32-DEVKIT-V1-30', ['D4', pin]), /is not on the headers of the DOIT ESP32 DEVKIT V1 \(30 pins\): use the names printed on the board/, pin);

  assert.equal(on('Adafruit_BMP280', ['VIN', '3Vo', 'GND', 'SCK', 'SDO', 'SDI', 'CS']), '1 2 3 4 5 6 7');
  assert.equal(on('Adafruit_BMP280', ['VIN', 'GND', 'SCL', 'SDA']), '1 3 4 6');
  assert.equal(on('Adafruit_BMP280', ['VCC', 'GND', 'SCL', 'SDA']), 'pin “VCC” is not on the headers of the Adafruit BMP280 breakout: use VIN, 3Vo, GND, SCK, SDO, SDI and CS (SCL is SCK, SDA is SDI)');
  assert.match(on('Adafruit_BMP280', ['VIN', 'CSB']), /pin “CSB” is not on the headers/);
  assert.equal(on('Adafruit_SSD1306', ['Data', 'Clk', 'DC', 'Rst', 'CS', '3v3', 'Vin', 'Gnd']), '1 2 3 4 5 6 7 8');
  assert.equal(on('Adafruit_SSD1306', ['SDA', 'SCL', 'SA0', 'RESET']), '1 2 3 4');
  assert.equal(on('ER_OLEDM0.91_1x-I2C', ['GND', 'VCC', 'SCL', 'SDA']), '1 2 3 4');
  assert.match(on('ER_OLEDM0.91_1x-I2C', ['GND', 'VIN']), /pin “VIN” is not on the headers of the EastRising ER-OLEDM0\.91-1x-I2C module: use GND, VCC, SCL and SDA/);

  // The catalog's three parts name a chip, not a board: still a generic header, and the reason now names the boards there are.
  const esp = footprintFor({ id: 'x', type: 'module', name: 'ESP32 Dev Board', footprint: 'DIP-38', partNumber: 'ESP32-DEVKIT-V1', x: 0, y: 0 }, ['GPIO4', 'GND']);
  assert.equal(esp.fp!.generic, true);
  assert.match(esp.reason, /with 30 and with 36 pins\. Count the pins: for the 30-pin DOIT board \(2×15 pins, rows 25\.4 mm apart\) set Footprint to ESP32-DEVKIT-V1-30/);
  const bmp = footprintFor({ id: 'x', type: 'generic', name: 'BMP280', footprint: 'LGA-8', partNumber: 'BMP280', x: 0, y: 0 }, ['VCC', 'GND']);
  assert.match(bmp.reason, /The Studio has one: Adafruit_BMP280 \(Adafruit’s breakout, 7 pins: VIN, 3Vo, GND, SCK, SDO, SDI, CS\); set Footprint to it only if that is the board/);
  const oled = footprintFor({ id: 'x', type: 'generic', name: '0.96" I2C OLED', footprint: 'OLED-28', partNumber: 'SSD1306', x: 0, y: 0 }, ['GND', 'VCC']);
  assert.match(oled.reason, /The Studio has two: Adafruit_SSD1306 \(Adafruit’s 1\.3 inch board, 8 pins\) and ER_OLEDM0\.91_1x-I2C/);
  // Named only, with no Footprint: the same advice.
  assert.match(footprintFor({ id: 'x', type: 'module', name: 'ESP32 Dev Board', x: 0, y: 0 }, ['GPIO4']).reason, /ESP32-DEVKIT-V1-30 is the 30-pin DOIT board, ESP32-DevKitC-V4 is Espressif’s 38-pin board$/);
  // The catalog part with its Footprint set by hand to the board in hand.
  assert.equal(footprintFor({ id: 'x', type: 'module', name: 'ESP32 Dev Board', footprint: 'ESP32-DEVKIT-V1-30', partNumber: 'ESP32-DEVKIT-V1', x: 0, y: 0 }, ['GPIO4', 'GND']).fp!.id, 'ESP32-DEVKIT-V1-30');
  assert.equal(footprintFor({ id: 'x', type: 'generic', name: '0.96" I2C OLED', footprint: 'ER_OLEDM0.91_1x-I2C', partNumber: 'SSD1306', x: 0, y: 0 }, ['GND', 'VCC', 'SCL', 'SDA']).fp!.id, 'ER_OLEDM0.91_1x-I2C');
});

test('a locked track on a fine-pitch pad follows its part: off the grid it is laid again along the pad\'s axis, as the autorouter lays it', () => {
  // The LQFP-48 has the most fine-pitch pads, so the grid is lined up with it;
  // the TSSOP-20 starts on that grid and is then moved half a grid step off it.
  const base = {
    components: [
      ic('LQFP48', { id: 'u1' }), ic('TSSOP-20_4.4x5mm_P0.5mm', { id: 'u2' }),
      { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 0, y: 0 },
    ],
    nets: [
      { id: 's', name: 'SIG', connections: [{ componentId: 'u2', pinId: '3' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'a', name: 'A', connections: [{ componentId: 'u2', pinId: '2' }, { componentId: 'u1', pinId: '30' }] },
      { id: 'b', name: 'B', connections: [{ componentId: 'u2', pinId: '4' }, { componentId: 'u1', pinId: '28' }] },
    ],
    wires: [], texts: [],
    pcb: { u1: { x: 28, y: 10 }, u2: { x: 14, y: 10 }, r1: { x: 6, y: 16 } },
  } as unknown as Design & { pcb: Record<string, { x: number; y: number; rot?: number }> };
  const plain = fab(base);
  const sig = plain.board.nets.findIndex((n) => n.name === 'SIG');
  assert.deepEqual(plain.routing.unrouted, []);
  const locked = settleCopper(lockNet(base, plain.board, plain.routing, sig), boardOf(base, refs(base))).design;
  assert.deepEqual(storedCopper(locked).tracks.map((t) => t.ends), [[{ part: 'u2', pad: '3' }, { part: 'r1', pad: '1' }]]);
  // As placed the pad's axis is a grid line: the locked track runs straight out of the pad.
  assert.equal(storedCopper(locked).tracks[0].pts[1].y, storedCopper(locked).tracks[0].pts[0].y);

  const rect = (p: { x: number; y: number; w: number; h: number; r?: number }) => ({ t: 'r' as const, x0: p.x - p.w / 2, y0: p.y - p.h / 2, x1: p.x + p.w / 2, y1: p.y + p.h / 2, ...(p.r ? { k: p.r } : {}) });
  for (const [dx, dy, rot] of [[0, 0.125, 0], [0.5, 0.125, 0], [-1, 0.625, 0], [0.3, 0.125, 180], [0.125, 0.125, 90]]) {
    const label = `moved ${dx}, ${dy}, turned ${rot}`;
    const pcb = { ...base.pcb, u2: { x: 14 + dx, y: 10 + dy, ...(rot ? { rot } : {}) } };
    const moved = { ...locked, pcb } as Design;
    const f = fab(moved);
    assert.deepEqual(f.routing.followed, { moved: 0, rerouted: 1, stretched: 0 }, label);
    assert.deepEqual(f.routing.unrouted, [], label);
    assert.deepEqual(f.check.violations, [], label);
    const laid = f.routing.tracks.filter((t) => t.manual);
    assert.equal(laid.length, 1, label);
    const pad = f.board.pads.find((p) => f.board.parts[p.part].id === 'u2' && p.num === '3')!;
    const [p0, elbow, node] = laid[0].pts;
    assert.deepEqual(p0, { x: pad.x, y: pad.y }, label);
    const g = f.routing.grid;
    const alongX = pad.w > pad.h;
    const [axis, len] = alongX ? ['y' as const, 'x' as const] : ['x' as const, 'y' as const];
    // The pad's axis now lies halfway between two grid lines …
    near(Math.abs(node[axis] - pad[axis]), g / 2);
    // … and a 0.25 mm track from the pad's centre to any of the four nodes round it would pass a neighbour too closely:
    const beside = f.board.pads.filter((p) => p.part === pad.part && p !== pad && Math.hypot(p.x - pad.x, p.y - pad.y) < 0.6);
    assert.equal(beside.length, 2, label);
    const first = node[len] + Math.floor((pad[len] - node[len]) / g) * g;
    for (const along of [first, first + g]) {
      for (const across of [pad[axis] - g / 2, pad[axis] + g / 2]) {
        const q = alongX ? { x: along, y: across } : { x: across, y: along };
        const gap = Math.min(...beside.map((p) => gapBetween({ t: 's', ax: pad.x, ay: pad.y, bx: q.x, by: q.y, r: 0.125 }, rect(p))));
        assert.ok(gap < 0.2 - 0.05, `${label}: ${gap}`);
      }
    }
    // So it runs along the axis to beyond the pad's end, and steps across to the grid there.
    near(elbow[axis], pad[axis]);
    assert.ok(Math.abs(elbow[len] - pad[len]) > (alongX ? pad.w : pad.h) / 2, label);
    near(elbow[len], node[len]);
    // The autorouter, given the same board with nothing stored, leaves the pad by the same points.
    const auto = fab({ ...base, pcb } as Design).routing.tracks.find((t) => t.net === sig)!;
    assert.deepEqual(laid[0].pts.slice(0, 3), auto.pts.slice(0, 3), label);
    // The design that carries the move carries the track as it was laid, still attached to its pads.
    const kept = storedCopper(settleCopper(moved, f.board).design).tracks;
    assert.deepEqual(kept.map((t) => [t.pts, t.ends]), [[laid[0].pts, [{ part: 'u2', pad: '3' }, { part: 'r1', pad: '1' }]]], label);
  }
});

test('drawing beside a rounded pad: the piece is measured to the rounded corner, as the check measures it', () => {
  const f = fab({ components: [ic(QFN32, { id: 'u' }), { id: 'r', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 0, y: 0 }],
    nets: [{ id: 'n', name: 'N', connections: [{ componentId: 'u', pinId: '20' }, { componentId: 'r', pinId: 'Pin1' }] }], pcb: { u: { x: 20, y: 20 }, r: { x: 28, y: 20 } } } as Design);
  const pad = f.board.pads.find((p) => f.board.parts[p.part].id === 'u' && p.num === '1')!;       // top of the left side: nothing up and to the left of it
  assert.equal(pad.r, 0.0625);
  const corner = { x: pad.x - pad.w / 2, y: pad.y - pad.h / 2 };
  const dot = (d: number) => drawnFault(f.board, f.routing.rules, { tracks: [], vias: [] }, { net: 0, layers: [0], a: { x: corner.x - d, y: corner.y - d }, b: { x: corner.x - d, y: corner.y - d }, width: 0.25 });
  // 0.215 mm out on the diagonal: 0.179 mm from a square corner, 0.205 mm from the rounded one.
  near(Math.hypot(0.215, 0.215) - 0.125, 0.179, 1e-3);
  assert.equal(dot(0.215), '');
  assert.equal(dot(0.2), 'is 0.184 mm from U1 pad 1; the rule is 0.2 mm');
  near(Math.hypot(0.2625, 0.2625) - 0.0625 - 0.125, 0.184, 1e-3);
});

test('sixty random boards of fine-pitch packages wired pin to pin: whatever the router draws, the check finds no fault in it', (t) => {
  const rng = (seed: number) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  const pool = FINE_PACKAGES.filter((k) => k.pitch >= 0.5 && k.pins <= 64);
  let connections = 0;
  let routed = 0;
  let complete = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed * 7919);
    const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
    // Two or three packages and four chip capacitors, placed by the Studio.
    const parts = Array.from({ length: 2 + Math.floor(r() * 2) }, (_, i) => ({ id: `u${i}`, k: pick(pool) }));
    const components: Design['components'] = parts.map((p, i) => ic(p.k.name, { id: p.id, x: i * 100 }));
    for (let i = 0; i < 4; i++) components.push({ id: `c${i}`, type: 'capacitor', name: 'Capacitor', footprint: pick(['0402', '0603']), x: i * 50, y: 200 });
    const nets: NonNullable<Design['nets']> = [];
    const used = new Set<string>();
    const free = (id: string, pin: number) => { if (used.has(`${id}.${pin}`)) return false; used.add(`${id}.${pin}`); return true; };
    for (let e = 0; e < 6 + Math.floor(r() * 14); e++) {
      const a = pick(parts);
      const b = pick(parts.filter((p) => p !== a));
      const pa = 1 + Math.floor(r() * a.k.pins);
      const pb = 1 + Math.floor(r() * b.k.pins);
      if (used.has(`${a.id}.${pa}`) || used.has(`${b.id}.${pb}`)) continue;
      free(a.id, pa); free(b.id, pb);
      nets.push({ id: `n${e}`, name: `N${e}`, connections: [{ componentId: a.id, pinId: String(pa) }, { componentId: b.id, pinId: String(pb) }] });
    }
    for (let i = 0; i < 4; i++) {
      const a = pick(parts);
      const pa = 1 + Math.floor(r() * a.k.pins);
      if (free(a.id, pa)) nets.push({ id: `k${i}`, name: `K${i}`, connections: [{ componentId: a.id, pinId: String(pa) }, { componentId: `c${i}`, pinId: 'Pin1' }] });
    }
    const f = fab({ components, nets } as Design);
    assert.deepEqual(f.check.violations, [], `seed ${seed}`);
    assert.equal(f.routing.routed + f.routing.unrouted.length, f.routing.connections);
    connections += f.routing.connections;
    routed += f.routing.routed;
    if (!f.routing.unrouted.length) complete += 1;
  }
  t.diagnostic(`60 boards, ${connections} connections: ${routed} routed (${(100 * routed / connections).toFixed(1)} %), ${complete} boards complete`);
  // Nets thrown across two or three fine-pitch packages do not all fit on two layers; most do.
  assert.ok(routed / connections > 0.9, `${routed} of ${connections}`);
  assert.ok(complete >= 25, `${complete} boards complete`);
});
