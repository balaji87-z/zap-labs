// P22 IPC-2581 export: the document the builder writes, read back with a small
// XML reader written here and compared with the board model and with the
// Gerber builders (the two must describe the same copper). Tools that are not
// this code read the same files in scripts/studio-p22-ipc2581-verify.mjs; the
// one test here that uses such a tool (xmllint against the revision C schema)
// runs only where both are present and is skipped otherwise.
// Run: node --test studio/app/tests/ipc2581.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { fabOf } from '../src/canvas/fab.ts';
import type { Fab } from '../src/canvas/fab.ts';
import { BOARD_THICKNESS, boardSize, COPPER_THICKNESS, exportX, exportY } from '../src/canvas/pcb.ts';
import { copperGerber, gerberFiles, holesOf, maskGerber, MASK_EXPANSION } from '../src/canvas/gerber.ts';
import { silkOf } from '../src/canvas/silk.ts';
import { ipc2581Of, ipcName, ipcNum, IPC2581_LAYERS, xmlEscape } from '../src/canvas/ipc2581.ts';
import { exportChecklist, fabBlocked, pnpCsv } from '../src/panels/exporters.ts';
import { FIXTURES, P19_FIXTURES, P20_FIXTURES, P22_FIXTURES, blink, byHand, mixed, poured, sourced, turned } from './fab-fixtures.mts';

const STAMP = '2026-11-27T12:00:00Z';
const fab = (d: Design, refs = refdesMap(listComps(d))) => fabOf(d, refs);
const doc = (f: Fab, name = 'Test board', revision = 3) => ipc2581Of(f, { name, revision, timestamp: STAMP });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

// ── a reader for exactly the XML the builder writes: elements and attributes ──
interface El { tag: string; at: Record<string, string>; kids: El[] }
const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function parse(text: string): El {
  const body = text.replace(/^<\?xml[^>]*\?>\n/, '');
  const root: El = { tag: '#', at: {}, kids: [] };
  const stack = [root];
  const tag = /<(\/)?([A-Za-z0-9_-]+)((?:\s+[A-Za-z0-9_:-]+="[^"<]*")*)\s*(\/)?>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(body))) {
    assert.equal(body.slice(last, m.index).trim(), '', 'nothing but white space between tags');
    last = tag.lastIndex;
    if (m[1]) { assert.equal(stack.pop()!.tag, m[2], 'tags close in order'); continue; }
    const el: El = { tag: m[2], at: {}, kids: [] };
    for (const a of m[3].matchAll(/([A-Za-z0-9_:-]+)="([^"]*)"/g)) el.at[a[1]] = unescape(a[2]);
    stack[stack.length - 1].kids.push(el);
    if (!m[4]) stack.push(el);
  }
  assert.equal(body.slice(last).trim(), '');
  assert.equal(stack.length, 1, 'every tag is closed');
  assert.equal(root.kids.length, 1);
  return root.kids[0];
}
const kids = (el: El, tag: string) => el.kids.filter((k) => k.tag === tag);
const kid = (el: El, tag: string) => { const k = kids(el, tag); assert.equal(k.length, 1, `one <${tag}> in <${el.tag}>`); return k[0]; };
const all = (el: El, tag: string): El[] => el.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...all(k, tag)]);
const xy = (el: El, x = 'x', y = 'y'): [number, number] => [Number(el.at[x]), Number(el.at[y])];
const stepOf = (root: El) => kid(kid(kid(root, 'Ecad'), 'CadData'), 'Step');
const layerOf = (root: El, name: string) => kids(stepOf(root), 'LayerFeature').find((l) => l.at.layerRef === name);

test('the document: revision C, the five sections in order, every reference resolves', () => {
  const f = fab(mixed());
  const text = doc(f, 'Mixed board', 7);
  assert.ok(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<IPC-2581 revision="C" xmlns="http://webstds.ipc.org/2581">\n'));
  assert.ok(text.endsWith('</IPC-2581>\n'));
  const root = parse(text);
  assert.deepEqual(root.kids.map((k) => k.tag), ['Content', 'LogisticHeader', 'HistoryRecord', 'Bom', 'Ecad']);

  const content = kid(root, 'Content');
  assert.equal(kid(content, 'FunctionMode').at.mode, 'ASSEMBLY');
  const layers = kids(kid(kid(root, 'Ecad'), 'CadData'), 'Layer').map((l) => l.at.name);
  assert.deepEqual(kids(content, 'LayerRef').map((l) => l.at.name), layers);
  assert.equal(kid(content, 'StepRef').at.name, stepOf(root).at.name);
  assert.equal(kid(content, 'BomRef').at.name, kid(root, 'Bom').at.name);
  assert.equal(kid(kid(root, 'LogisticHeader'), 'Role').at.id, content.at.roleRef);

  // Dictionary shapes: each one is used, each one used is there, millimetres.
  const dictionary = kid(content, 'DictionaryStandard');
  assert.equal(dictionary.at.units, 'MILLIMETER');
  const entries = kids(dictionary, 'EntryStandard').map((e) => e.at.id);
  assert.equal(new Set(entries).size, entries.length);
  assert.deepEqual([...new Set(all(root, 'StandardPrimitiveRef').map((r) => r.at.id))].sort(), [...entries].sort());
  for (const e of kids(dictionary, 'EntryStandard')) {
    const shape = e.kids[0];
    if (shape.tag === 'Circle') assert.equal(e.at.id, `CIRCLE_${shape.at.diameter}`);
    else { assert.equal(shape.tag, 'RectCenter'); assert.equal(e.at.id, `RECT_${shape.at.width}x${shape.at.height}`); }
    assert.equal(kid(shape, 'FillDesc').at.fillProperty, 'FILL');
  }

  const history = kid(root, 'HistoryRecord');
  assert.equal(history.at.origination, STAMP);
  assert.equal(history.at.lastChange, STAMP);
  assert.equal(kid(history, 'FileRevision').at.fileRevisionId, '7');
  assert.equal(kid(kid(kid(history, 'FileRevision'), 'SoftwarePackage'), 'Certification').at.certificationStatus, 'SELFTEST');

  // Padstacks, packages, layers and designators that are referred to exist.
  const step = stepOf(root);
  const stacks = new Set(kids(step, 'PadStackDef').map((p) => p.at.name));
  for (const pad of all(step, 'Pad')) assert.ok(stacks.has(pad.at.padstackDefRef), pad.at.padstackDefRef);
  assert.equal(stacks.size, new Set(all(step, 'Pad').map((p) => p.at.padstackDefRef)).size, 'no padstack is unused');
  const packages = new Set(kids(step, 'Package').map((p) => p.at.name));
  for (const c of kids(step, 'Component')) assert.ok(packages.has(c.at.packageRef));
  for (const l of [...kids(step, 'LayerFeature').map((x) => x.at.layerRef), ...all(step, 'PadstackPadDef').map((x) => x.at.layerRef)]) assert.ok(layers.includes(l), l);
  const refs = new Set(all(kid(root, 'Bom'), 'RefDes').map((r) => r.at.name));
  assert.equal(refs.size, f.board.parts.length);
  for (const r of all(step, 'PinRef')) assert.ok(refs.has(r.at.componentRef), r.at.componentRef);
  const nets = new Set(kids(step, 'LogicalNet').map((n) => n.at.name));
  for (const s of all(step, 'Set')) if (s.at.net !== undefined) assert.ok(nets.has(s.at.net), s.at.net);
});

test('layers, the two-layer stackup and the outline', () => {
  const f = fab(blink());
  const root = parse(doc(f));
  const data = kid(kid(root, 'Ecad'), 'CadData');
  assert.equal(kid(kid(root, 'Ecad'), 'CadHeader').at.units, 'MILLIMETER');
  assert.deepEqual(kids(data, 'Layer').map((l) => [l.at.name, l.at.layerFunction, l.at.side, l.at.polarity]), [
    ['F_Cu', 'CONDUCTOR', 'TOP', 'POSITIVE'],
    ['Core', 'DIELCORE', 'INTERNAL', 'POSITIVE'],
    ['B_Cu', 'CONDUCTOR', 'BOTTOM', 'POSITIVE'],
    ['F_Mask', 'SOLDERMASK', 'TOP', 'POSITIVE'],
    ['B_Mask', 'SOLDERMASK', 'BOTTOM', 'POSITIVE'],
    ['F_Silkscreen', 'SILKSCREEN', 'TOP', 'POSITIVE'],
    ['Drill', 'DRILL', 'ALL', 'POSITIVE'],
  ]);
  const span = kid(kids(data, 'Layer').find((l) => l.at.name === 'Drill')!, 'Span');
  assert.deepEqual([span.at.fromLayer, span.at.toLayer], ['F_Cu', 'B_Cu']);

  const stackup = kid(data, 'Stackup');
  assert.equal(stackup.at.overallThickness, '1.6');
  assert.equal(stepOf(root).at.stackupRef, stackup.at.name);
  // 1 oz copper on both sides, and the dielectric is what is left of the 1.6 mm.
  assert.deepEqual([BOARD_THICKNESS, COPPER_THICKNESS], [1.6, 0.035]);
  assert.equal(kid(stackup, 'StackupGroup').at.thickness, '1.6');
  assert.deepEqual(all(stackup, 'StackupLayer').map((l) => [l.at.layerOrGroupRef, l.at.thickness, l.at.sequence]), [['F_Cu', '0.035', '1'], ['Core', '1.53', '2'], ['B_Cu', '0.035', '3']]);
  near(all(stackup, 'StackupLayer').reduce((sum, l) => sum + Number(l.at.thickness), 0), f.board.thickness);

  const size = boardSize(f.board);
  const profile = kid(kid(stepOf(root), 'Profile'), 'Polygon');
  assert.deepEqual([kid(profile, 'PolyBegin'), ...kids(profile, 'PolyStepSegment')].map((p) => xy(p)), [[0, 0], [size.w, 0], [size.w, size.h], [0, size.h], [0, 0]]);
  assert.deepEqual(xy(kid(stepOf(root), 'Datum')), [0, 0]);
});

test('nothing the Studio does not know is stated: neutral values only', () => {
  const text = doc(fab(poured(mixed)()));
  const root = parse(text);
  for (const el of [...all(root, 'Stackup'), ...all(root, 'StackupGroup'), ...all(root, 'StackupLayer')]) assert.deepEqual([el.at.tolPlus, el.at.tolMinus], ['0', '0']);
  for (const el of [...all(root, 'Hole'), ...all(root, 'PadstackHoleDef')]) assert.deepEqual([el.at.plusTol, el.at.minusTol], ['0', '0']);
  const stackup = all(root, 'Stackup')[0];
  assert.deepEqual([stackup.at.whereMeasured, stackup.at.stackupStatus], ['OTHER', 'PROPOSED']);
  for (const p of all(root, 'Package')) assert.deepEqual([p.at.type, p.at.pinOneOrientation, p.at.height], ['OTHER', 'OTHER', undefined]);
  const header = kid(root, 'LogisticHeader');
  assert.deepEqual([kid(header, 'Enterprise').at.id, kid(header, 'Enterprise').at.code, kid(header, 'Person').at.name], ['UNKNOWN', 'NONE', 'UNKNOWN']);
  // No material, finish, colour or specification; and this board has no part numbers, so no approved-vendor list.
  assert.doesNotMatch(text, /matDes=|<Spec\b|<SpecRef\b|<Avl\b|<AvlRef\b|DictionaryColor|internalPartNumber=|<Dfx\b/);
  for (const item of all(root, 'BomItem')) {
    const pkg = kids(item, 'RefDes')[0].at.packageRef;
    assert.ok(item.at.OEMDesignNumberRef.endsWith(` ${pkg}`), 'a BOM item is keyed by the value and package the Studio has');
  }
});

test('parts: a component per part where the model has it, a package per footprint, pins that land on the pads', () => {
  const f = fab(turned());
  const { board } = f;
  const step = stepOf(parse(doc(f)));
  const components = kids(step, 'Component');
  assert.deepEqual(components.map((c) => c.at.refDes), board.parts.map((p) => p.ref));
  assert.deepEqual([...new Set(board.parts.map((p) => p.rot))].sort((a, b) => a - b), [0, 90, 180, 270], 'the board has every quarter turn');
  const packages = new Map(kids(step, 'Package').map((p) => [p.at.name, p]));
  assert.equal(packages.size, new Set(board.parts.map((p) => p.fp.id)).size);
  // Top copper pads by designator and pad number.
  const placed = new Map(all(layerOf(parse(doc(f)), 'F_Cu')!, 'Pad').filter((p) => kids(p, 'PinRef').length)
    .map((p) => [`${kid(p, 'PinRef').at.componentRef}.${kid(p, 'PinRef').at.pin}`, xy(kid(p, 'Location'))]));
  board.parts.forEach((part, i) => {
    const c = components[i];
    assert.equal(c.at.packageRef, part.fp.id);
    assert.equal(c.at.layerRef, 'F_Cu');
    assert.equal(c.at.mountType, part.fp.mount === 'smd' ? 'SMT' : 'THMT');
    const [cx, cy] = xy(kid(c, 'Location'));
    near(cx, exportX(board, part.x));
    near(cy, exportY(board, part.y));
    const rot = kids(c, 'Xform').length ? Number(kid(c, 'Xform').at.rotation) : 0;
    assert.equal(rot, part.rot);
    // A package pin, turned counter-clockwise in the file's y-up frame and moved to the part, is the pad.
    const pkg = packages.get(part.fp.id)!;
    assert.equal(pkg.at.pinOne, part.fp.pads[0].num);
    const pins = kids(pkg, 'Pin');
    assert.deepEqual(pins.map((p) => p.at.number), part.fp.pads.map((p) => p.num));
    const cos = Math.round(Math.cos(rot * Math.PI / 180));
    const sin = Math.round(Math.sin(rot * Math.PI / 180));
    pins.forEach((pin, k) => {
      const [px, py] = xy(kid(pin, 'Location'));
      const [x, y] = placed.get(`${part.ref}.${pin.at.number}`)!;
      near(cx + px * cos - py * sin, x);
      near(cy + px * sin + py * cos, y);
      assert.equal(pin.at.type, part.fp.pads[k].drill > 0 ? 'THRU' : 'SURFACE');
    });
    const outline = kid(kid(pkg, 'Outline'), 'Polygon');
    assert.ok(kids(outline, 'PolyStepSegment').length === 4 || kids(outline, 'PolyStepCurve').length === 2);
  });
});

test('the BOM: one item per value and package, every part in exactly one', () => {
  const d = mixed();
  d.components!.push({ id: 'r9', type: 'resistor', name: 'Resistor', value: '10k', footprint: '0402', x: 900, y: 60 });
  d.nets![2].connections!.push({ componentId: 'r9', pinId: 'Pin1' });
  d.nets![1].connections!.push({ componentId: 'r9', pinId: 'Pin2' });
  const f = fab(d);
  const root = parse(doc(f, 'Mixed board', 2));
  const bom = kid(root, 'Bom');
  assert.deepEqual([kid(bom, 'BomHeader').at.assembly, kid(bom, 'BomHeader').at.revision], ['Mixed board', '2']);
  const items = kids(bom, 'BomItem');
  assert.equal(new Set(items.map((i) => i.at.OEMDesignNumberRef)).size, items.length);
  const listed = items.flatMap((i) => kids(i, 'RefDes').map((r) => r.at.name));
  assert.deepEqual([...listed].sort(), f.board.parts.map((p) => p.ref).sort());
  const tenK = items.find((i) => i.at.OEMDesignNumberRef === '10k R_0402_1005Metric')!;
  assert.deepEqual([tenK.at.quantity, tenK.at.pinCount, tenK.at.category, tenK.at.description, kids(tenK, 'RefDes').length], ['2', '2', 'ELECTRICAL', 'Resistor', 2]);
  const textual = (i: El) => Object.fromEntries(all(i, 'Textual').map((t) => [t.at.textualCharacteristicName, t.at.textualCharacteristicValue]));
  assert.deepEqual(textual(tenK), { Value: '10k', Package: 'R_0402_1005Metric' });
  const uno = items.find((i) => i.at.description === 'Arduino Uno')!;
  assert.equal(textual(uno).Note, 'generic pin header');
  for (const r of all(bom, 'RefDes')) assert.deepEqual([r.at.populate, r.at.layerRef], ['true', 'F_Cu']);
  // A component names the item it belongs to.
  for (const c of kids(stepOf(root), 'Component')) assert.ok(kids(items.find((i) => i.at.OEMDesignNumberRef === c.at.part)!, 'RefDes').some((r) => r.at.name === c.at.refDes));
});

test('part numbers: the approved-vendor list gives a BOM item its part number and manufacturer, and only where the design has them', () => {
  const f = fab(sourced());
  const part = (ref: string) => f.board.parts.find((p) => p.ref === ref)!;
  assert.deepEqual(['U1', 'R1', 'R2', 'R3', 'D1', 'D2', 'D3'].map((r) => [part(r).partNumber, part(r).manufacturer]), [
    ['A000066', 'Arduino'], ['RC0603FR-07220RL', 'Yageo'], ['CRCW0603220RFKEA', 'Vishay'], ['RC0603FR-07220RL', 'Yageo'], ['LTST-C170KRKT', ''], ['', 'Kingbright'], ['', ''],
  ]);
  const text = doc(f, 'Sourced', 3);
  const root = parse(text);
  assert.deepEqual(root.kids.map((k) => k.tag), ['Content', 'LogisticHeader', 'HistoryRecord', 'Bom', 'Ecad', 'Avl']);
  const avl = kid(root, 'Avl');
  assert.equal(kid(kid(root, 'Content'), 'AvlRef').at.name, avl.at.name);
  assert.deepEqual(kid(avl, 'AvlHeader').at, { title: 'Sourced', source: 'ZapLabs Studio', author: 'UNKNOWN', datetime: STAMP, version: '3' });

  // One Enterprise per manufacturer that a part number names, after the sender's.
  const enterprises = kids(kid(root, 'LogisticHeader'), 'Enterprise');
  assert.deepEqual(enterprises.map((e) => [e.at.id, e.at.name, e.at.code]), [
    ['UNKNOWN', undefined, 'NONE'], ['MANUFACTURER_1', 'Yageo', 'NONE'], ['MANUFACTURER_2', 'Vishay', 'NONE'], ['MANUFACTURER_3', 'Arduino', 'NONE'],
  ]);
  const makerOf = new Map(enterprises.map((e) => [e.at.id, e.at.name || '']));

  // Read the way a reader does: designator → BOM item → the Avl entry of that key → part number and vendor.
  const items = kids(kid(root, 'Bom'), 'BomItem');
  const entries = new Map(kids(avl, 'AvlItem').map((i) => [i.at.OEMDesignNumber, i]));
  assert.equal(entries.size, kids(avl, 'AvlItem').length, 'one entry per key');
  for (const key of entries.keys()) assert.ok(items.some((i) => i.at.OEMDesignNumberRef === key), key);
  const read = (ref: string) => {
    const item = items.find((i) => kids(i, 'RefDes').some((r) => r.at.name === ref))!;
    const entry = entries.get(item.at.OEMDesignNumberRef);
    if (!entry) return ['', ''];
    const one = kid(entry, 'AvlVmpn');
    // Nothing is said about rank, choice or qualification: the design does not hold them.
    assert.deepEqual([Object.keys(one.at), Object.keys(kid(one, 'AvlMpn').at)], [[], ['name']]);
    return [kid(one, 'AvlMpn').at.name, makerOf.get(kid(one, 'AvlVendor').at.enterpriseRef)];
  };
  for (const p of f.board.parts) assert.deepEqual(read(p.ref), [p.partNumber, p.partNumber ? p.manufacturer : ''], p.ref);
  assert.equal(kids(avl, 'AvlItem').length, 4);

  // R1 and R3 are one item; R2, the same value and package under another number, is its own.
  const itemOf = (ref: string) => items.find((i) => kids(i, 'RefDes').some((r) => r.at.name === ref))!;
  assert.equal(itemOf('R1'), itemOf('R3'));
  assert.equal(itemOf('R1').at.quantity, '2');
  assert.notEqual(itemOf('R2'), itemOf('R1'));
  assert.equal(new Set(['D1', 'D2', 'D3'].map(itemOf)).size, 3);
  // A manufacturer with no part number cannot be in the list; it stays on the item as text.
  const textual = (i: El) => Object.fromEntries(all(i, 'Textual').map((t) => [t.at.textualCharacteristicName, t.at.textualCharacteristicValue]));
  assert.deepEqual(textual(itemOf('D2')), { Value: 'red', Package: 'LED_0805_2012Metric', Manufacturer: 'Kingbright' });
  assert.deepEqual(textual(itemOf('D3')), { Value: 'red', Package: 'LED_0805_2012Metric' });
  assert.deepEqual(textual(itemOf('R1')), { Value: '220', Package: 'R_0603_1608Metric' });

  // The stamp is on the list's header too; a project with no revision yet still needs a positive version.
  const later = ipc2581Of(f, { name: 'Sourced', revision: 3, timestamp: '2027-01-02T03:04:05Z' });
  assert.deepEqual(text.split('\n').filter((line, i) => line !== later.split('\n')[i]).map((l) => l.trim().split(' ')[0]), ['<HistoryRecord', '<AvlHeader']);
  assert.equal(kid(kid(parse(doc(f, 'Sourced', 0)), 'Avl'), 'AvlHeader').at.version, '1');
});

test('part numbers as typed: spaces round them are dropped, XML characters survive, and one that is not a name is kept as text', () => {
  const d = sourced();
  const set = (id: string, partNumber: string, manufacturer?: string) => Object.assign(d.components!.find((c) => c.id === id)!, { partNumber, manufacturer });
  set('r1', '  RC0603FR-07220RL ', ' Yageo ');
  set('r2', 'X<1>&"2"', 'Tom & Co');
  set('d1', 'A:B:C', 'Maker');
  set('d2', 'KIT:LED');
  const f = fab(d);
  const part = (ref: string) => f.board.parts.find((p) => p.ref === ref)!;
  assert.deepEqual([part('R1').partNumber, part('R1').manufacturer], ['RC0603FR-07220RL', 'Yageo']);
  const root = parse(doc(f));
  const items = kids(kid(root, 'Bom'), 'BomItem');
  const itemOf = (ref: string) => items.find((i) => kids(i, 'RefDes').some((r) => r.at.name === ref))!;
  const makers = new Map(kids(kid(root, 'LogisticHeader'), 'Enterprise').map((e) => [e.at.id, e.at.name]));
  const entry = (ref: string) => kids(kid(root, 'Avl'), 'AvlItem').find((i) => i.at.OEMDesignNumber === itemOf(ref).at.OEMDesignNumberRef);
  const numberOf = (ref: string) => { const e = entry(ref); return e && [kid(kid(e, 'AvlVmpn'), 'AvlMpn').at.name, makers.get(kid(kid(e, 'AvlVmpn'), 'AvlVendor').at.enterpriseRef)]; };
  // Trimmed, R1 is again the part R3 is.
  assert.equal(itemOf('R1'), itemOf('R3'));
  assert.deepEqual(numberOf('R1'), ['RC0603FR-07220RL', 'Yageo']);
  assert.deepEqual(numberOf('R2'), ['X<1>&"2"', 'Tom & Co']);
  assert.deepEqual(numberOf('D2'), ['KIT:LED', undefined]);
  // Two colons do not fit the schema's name: the number is not altered to fit, it is written beside the item as it is.
  assert.equal(entry('D1'), undefined);
  const textual = Object.fromEntries(all(itemOf('D1'), 'Textual').map((t) => [t.at.textualCharacteristicName, t.at.textualCharacteristicValue]));
  assert.deepEqual([textual['Part number'], textual.Manufacturer], ['A:B:C', 'Maker']);
  assert.ok(![...makers.values()].includes('Maker'));
});

test('part numbers change nothing else: the Gerber package and the pick-and-place list do not read them', () => {
  const a = fab(sourced());
  // The same board with the two fields emptied. (Taking them off the design instead would change the board: a part number can name a footprint.)
  const b = { ...a, board: { ...a.board, parts: a.board.parts.map((p) => ({ ...p, partNumber: '', manufacturer: '' })) } };
  assert.deepEqual(gerberFiles(a.board, a.routing, a.check, 'Sourced', 'sourced').map((x) => x.text), gerberFiles(b.board, b.routing, b.check, 'Sourced', 'sourced').map((x) => x.text));
  assert.equal(pnpCsv(a.board), pnpCsv(b.board));
  assert.doesNotMatch(pnpCsv(a.board), /RC0603FR|Yageo/);
  // The IPC-2581 files differ only in the BOM and the list: the board they describe is the same.
  const board = (text: string) => text.slice(text.indexOf('<Ecad '), text.indexOf('</Ecad>')).replace(/ part="[^"]*"/g, '');
  assert.equal(board(doc(a)), board(doc(b)));
  assert.doesNotMatch(doc(b), /<Avl\b|<AvlRef\b|MANUFACTURER_/);
});

test('nets: a logical net per board net with its pins, and every pad on the model\'s net', () => {
  const f = fab(P19_FIXTURES.catalogKit());
  const { board } = f;
  const root = parse(doc(f));
  const step = stepOf(root);
  const nets = kids(step, 'LogicalNet');
  const wired = board.nets.filter((n) => n.pads.length);
  assert.deepEqual(nets.map((n) => n.at.name), wired.map((n) => n.name));
  nets.forEach((n, i) => {
    assert.deepEqual(kids(n, 'PinRef').map((r) => `${r.at.componentRef}.${r.at.pin}`), wired[i].pads.map((k) => `${board.parts[board.pads[k].part].ref}.${board.pads[k].num}`));
  });
  assert.ok(board.pads.some((p) => p.net < 0), 'the board has pads on no net');
  for (const layer of ['F_Cu', 'B_Cu']) {
    const seen = new Map<string, string | undefined>();
    for (const set of kids(layerOf(root, layer)!, 'Set')) for (const pad of kids(set, 'Pad')) if (kids(pad, 'PinRef').length) seen.set(`${kid(pad, 'PinRef').at.componentRef}.${kid(pad, 'PinRef').at.pin}`, set.at.net);
    const want = board.pads.filter((p) => layer === 'F_Cu' || p.drill > 0);
    assert.equal(seen.size, want.length);
    for (const p of want) assert.equal(seen.get(`${board.parts[p.part].ref}.${p.num}`), p.net >= 0 ? board.nets[p.net].name : undefined);
  }
  // The schematic's pin name rides along where the pad has one.
  const named = board.pads.find((p) => p.pin)!;
  const ref = all(step, 'PinRef').find((r) => r.at.componentRef === board.parts[named.part].ref && r.at.pin === named.num)!;
  assert.equal(ref.at.title, named.pin);
});

test('copper: the pads, tracks, vias and pour the Gerbers draw, in the same place', () => {
  for (const make of [mixed, poured(mixed), byHand]) {
    const f = fab(make());
    const { board, routing } = f;
    const root = parse(doc(f));
    for (const layer of [0, 1] as const) {
      const lf = layerOf(root, layer === 0 ? 'F_Cu' : 'B_Cu')!;
      const gerber = copperGerber(board, routing, layer);
      const pads = board.pads.filter((p) => layer === 0 || p.drill > 0);
      const sets = kids(lf, 'Set');
      const padEls = sets.filter((s) => s.at.padUsage === 'TERMINATION').flatMap((s) => kids(s, 'Pad'));
      const viaEls = sets.filter((s) => s.at.padUsage === 'VIA').flatMap((s) => kids(s, 'Pad'));
      assert.equal(padEls.length + viaEls.length, count(gerber, /D03\*/g), 'as many pads and vias as the Gerber flashes');
      // Every pad: place, shape and size.
      const key = (x: number, y: number, id: string) => `${x.toFixed(6)},${y.toFixed(6)},${id}`;
      assert.deepEqual(
        padEls.map((p) => key(...xy(kid(p, 'Location')), kid(p, 'StandardPrimitiveRef').at.id)).sort(),
        pads.map((p) => key(exportX(board, p.x), exportY(board, p.y), p.shape === 'circle' ? `CIRCLE_${ipcNum(p.w)}` : `RECT_${ipcNum(p.w)}x${ipcNum(p.h)}`)).sort(),
      );
      assert.deepEqual(
        viaEls.map((p) => key(...xy(kid(p, 'Location')), kid(p, 'StandardPrimitiveRef').at.id)).sort(),
        routing.vias.map((v) => key(exportX(board, v.x), exportY(board, v.y), `CIRCLE_${ipcNum(v.d)}`)).sort(),
      );
      viaEls.forEach((v) => assert.equal(kids(v, 'PinRef').length, 0));
      // Every track: its net, width and each of its points, hand-drawn ones included.
      const tracks = routing.tracks.filter((t) => t.layer === layer);
      const lines = sets.filter((s) => all(s, 'Polyline').length);
      assert.equal(lines.length, tracks.length);
      assert.equal(lines.reduce((n, s) => n + all(s, 'PolyStepSegment').length, 0), count(gerber, /D01\*/g) - 4 * count(gerber, /G36\*/g), 'as many strokes as the Gerber draws');
      lines.forEach((s, i) => {
        const line = all(s, 'Polyline')[0];
        const t = tracks[i];
        assert.equal(s.at.net, board.nets[t.net].name);
        assert.deepEqual([kid(line, 'LineDesc').at.lineEnd, Number(kid(line, 'LineDesc').at.lineWidth)], ['ROUND', t.width]);
        const pts = [kid(line, 'PolyBegin'), ...kids(line, 'PolyStepSegment')].map((p) => xy(p));
        assert.equal(pts.length, t.pts.length);
        pts.forEach(([x, y], k) => { near(x, exportX(board, t.pts[k].x)); near(y, exportY(board, t.pts[k].y)); });
      });
      // The pour: one filled rectangle per rectangle of the model, on the pour's net.
      const pour = (routing.pours || []).find((p) => p.layer === layer);
      const contours = all(lf, 'Contour');
      assert.equal(contours.length, pour ? pour.rects.length : 0);
      assert.equal(contours.length, count(gerber, /G36\*/g));
      if (pour) {
        const set = sets.find((s) => all(s, 'Contour').length)!;
        assert.equal(set.at.net, board.nets[pour.net].name);
        let area = 0;
        contours.forEach((c, i) => {
          const poly = kid(c, 'Polygon');
          const pts = [kid(poly, 'PolyBegin'), ...kids(poly, 'PolyStepSegment')].map((p) => xy(p));
          assert.equal(pts.length, 5);
          assert.deepEqual(pts[4], pts[0], 'closed');
          assert.equal(kid(poly, 'FillDesc').at.fillProperty, 'FILL');
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const r = pour.rects[i];
          near(Math.min(...xs), exportX(board, r.x0)); near(Math.max(...xs), exportX(board, r.x1));
          near(Math.min(...ys), exportY(board, r.y1)); near(Math.max(...ys), exportY(board, r.y0));
          area += (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
        });
        near(area, pour.area, 1e-6);
      }
    }
  }
  const hand = fab(byHand());
  assert.equal(hand.routing.tracks.filter((t) => t.manual).length, 2, 'the hand-drawn board has two drawn tracks');
  assert.equal(count(doc(hand), /manual|locked|hand/gi), 0, 'and the file does not tell them apart: they are copper');
});

test('holes, soldermask openings and silkscreen', () => {
  const f = fab(mixed());
  const { board, routing } = f;
  const root = parse(doc(f));
  const holes = all(layerOf(root, 'Drill')!, 'Hole');
  const found = (status: string) => holes.filter((h) => h.at.platingStatus === status).map((h) => `${h.at.x},${h.at.y},${h.at.diameter}`).sort();
  const want = (list: Array<{ x: number; y: number; d: number }>) => list.map((h) => `${ipcNum(exportX(board, h.x))},${ipcNum(exportY(board, h.y))},${ipcNum(h.d)}`).sort();
  const plated = holesOf(board, routing, true);
  assert.deepEqual(found('PLATED'), want(plated.filter((h) => h.use === 'ComponentDrill')));
  assert.deepEqual(found('VIA'), want(plated.filter((h) => h.use === 'ViaDrill')));
  assert.deepEqual(found('NONPLATED'), want(holesOf(board, routing, false)));
  assert.equal(holes.length, plated.length + 4);
  assert.equal(new Set(holes.map((h) => h.at.name)).size, holes.length);
  // A hole's Set names the padstack whose land it sits in, and the net.
  const stacks = new Map(kids(stepOf(root), 'PadStackDef').map((p) => [p.at.name, p]));
  for (const set of kids(layerOf(root, 'Drill')!, 'Set')) {
    const h = kid(set, 'Hole');
    if (h.at.platingStatus === 'NONPLATED') { assert.equal(set.at.net, undefined); continue; }
    const def = kid(stacks.get(set.at.geometry)!, 'PadstackHoleDef');
    assert.deepEqual([def.at.diameter, def.at.platingStatus], [h.at.diameter, h.at.platingStatus]);
  }

  for (const layer of [0, 1] as const) {
    const lf = layerOf(root, layer === 0 ? 'F_Mask' : 'B_Mask')!;
    const pads = board.pads.filter((p) => layer === 0 || p.drill > 0);
    const open = all(lf, 'Pad');
    assert.equal(open.length, pads.length);
    assert.equal(open.length, count(maskGerber(board, layer), /D03\*/g), 'the openings the mask Gerber flashes; vias stay covered');
    const e = 2 * MASK_EXPANSION;
    assert.deepEqual(open.map((p) => kid(p, 'StandardPrimitiveRef').at.id).sort(),
      pads.map((p) => (p.shape === 'circle' ? `CIRCLE_${ipcNum(p.w + e)}` : `RECT_${ipcNum(p.w + e)}x${ipcNum(p.h + e)}`)).sort());
    for (const set of kids(lf, 'Set')) assert.deepEqual([set.at.net, set.at.padUsage], [undefined, 'MASK']);
  }
  for (const stack of stacks.values()) {
    const on = kids(stack, 'PadstackPadDef').map((p) => p.at.layerRef);
    assert.deepEqual(on, stack.at.name.startsWith('VIA') ? ['F_Cu', 'B_Cu'] : stack.at.name.startsWith('THT') ? ['F_Cu', 'B_Cu', 'F_Mask', 'B_Mask'] : ['F_Cu', 'F_Mask']);
  }

  const silk = silkOf(board);
  const lf = layerOf(root, 'F_Silkscreen')!;
  const lines = all(lf, 'Line');
  assert.equal(lines.length, silk.lines.length);
  lines.forEach((l, i) => {
    const [x1, y1, x2, y2] = silk.lines[i];
    near(Number(l.at.startX), exportX(board, x1)); near(Number(l.at.startY), exportY(board, y1));
    near(Number(l.at.endX), exportX(board, x2)); near(Number(l.at.endY), exportY(board, y2));
    assert.deepEqual([kid(l, 'LineDesc').at.lineEnd, Number(kid(l, 'LineDesc').at.lineWidth)], ['ROUND', silk.width]);
  });
  const dots = kids(lf, 'Set').flatMap((s) => kids(s, 'Features')).filter((x) => kids(x, 'StandardPrimitiveRef').length);
  assert.equal(dots.length, silk.dots.length);
  dots.forEach((d, i) => { near(xy(kid(d, 'Location'))[0], exportX(board, silk.dots[i].x)); assert.equal(kid(d, 'StandardPrimitiveRef').at.id, `CIRCLE_${ipcNum(silk.dots[i].d)}`); });
  assert.deepEqual(kids(lf, 'Set').map((s) => s.at.componentRef), board.parts.map((p) => p.ref));
});

test('deterministic: the same board and stamp give the same bytes; only the stamp carries time', () => {
  const d = poured(mixed)();
  const a = doc(fab(d));
  assert.equal(doc(fab(poured(mixed)())), a);
  const later = ipc2581Of(fab(d), { name: 'Test board', revision: 3, timestamp: '2027-01-02T03:04:05Z' });
  const changed = a.split('\n').filter((line, i) => line !== later.split('\n')[i]);
  assert.equal(changed.length, 1);
  assert.match(changed[0], /^ {2}<HistoryRecord number="1" origination="2026-11-27T12:00:00Z" software="ZapLabs Studio" lastChange="2026-11-27T12:00:00Z">$/);
  assert.doesNotMatch(a, /-0["\s]|NaN|Infinity|undefined|e-\d/);
  assert.throws(() => ipc2581Of(fab(d), { name: 'x', revision: 1, timestamp: 'yesterday' }), /ISO 8601 date and time/);
  assert.throws(() => ipc2581Of(fab(d), { name: 'x', revision: 1, timestamp: '' }), /ISO 8601/);
  for (const stamp of ['2026-11-27T12:00:00', '2026-11-27T12:00:00.123Z', '2026-11-27T12:00:00+05:30']) assert.doesNotThrow(() => ipc2581Of(fab(d), { name: 'x', revision: 1, timestamp: stamp }));
});

// Names a user can type: XML's own characters, colons (an IPC-2581 name allows
// one), two nets of one name, two parts with one designator.
const awkward = (): { design: Design; refs: Map<string, string> } => {
  const pins = (id: string) => [{ componentId: id, pinId: 'Pin1' }, { componentId: id, pinId: 'Pin2' }];
  const r = (id: string, name: string, value: string, x: number) => ({ id, type: 'resistor', name, value, footprint: '0603', x, y: 0 });
  return {
    design: {
      components: [r('a', 'R "pull" <up> & co', "4k7 'x'", 0), r('b', 'Resistor', '1k', 200), r('c', 'Resistor', '1k', 400), r('d', 'Resistor', '2k', 600)],
      nets: [
        { id: 'n1', name: 'BUS:A:0', connections: [pins('a')[0], pins('b')[0]] },
        { id: 'n2', name: 'S<1>&"x"', connections: [pins('a')[1], pins('c')[0]] },
        { id: 'n3', name: 'DUP', connections: [pins('b')[1], pins('d')[0]] },
        { id: 'n4', name: 'DUP', connections: [pins('c')[1], pins('d')[1]] },
      ],
      wires: [], texts: [],
    } as Design,
    refs: new Map([['a', 'R:1:a'], ['b', 'R<2>'], ['c', 'R<2>'], ['d', 'R\t4']]),
  };
};

test('names: XML characters are escaped, colons and duplicates made legal, and the file still agrees with itself', () => {
  assert.equal(xmlEscape('a<b>&"c\'\n\u0001'), 'a&lt;b&gt;&amp;&quot;c&apos;&#10;');
  assert.equal(ipcName('A:B:C', 'x'), 'A:B_C');
  assert.equal(ipcName('  ', 'NET1'), 'NET1');
  assert.equal(ipcName(':x', 'f'), 'x');
  assert.equal(ipcName('plain', 'f'), 'plain');
  assert.equal(ipcNum(-0.0000001), '0');
  assert.equal(ipcNum(1.50), '1.5');
  assert.equal(ipcNum(12), '12');
  assert.equal(ipcNum(0.1 + 0.2), '0.3');

  const { design, refs } = awkward();
  const f = fab(design, refs);
  assert.equal(f.routing.unrouted.length, 0);
  const text = ipc2581Of(f, { name: 'Tom & "Jerry" <v2>', revision: 1, timestamp: STAMP });
  const root = parse(text);           // the reader refuses a stray < or " inside a value
  assert.equal(kid(kid(root, 'Bom'), 'BomHeader').at.assembly, 'Tom & "Jerry" <v2>');
  assert.ok(text.includes('assembly="Tom &amp; &quot;Jerry&quot; &lt;v2&gt;"'));
  const step = stepOf(root);
  const nets = kids(step, 'LogicalNet').map((n) => n.at.name);
  assert.deepEqual(nets, ['BUS:A_0', 'S<1>&"x"', 'DUP', 'DUP_2']);
  const designators = kids(step, 'Component').map((c) => c.at.refDes);
  assert.deepEqual(designators, ['R:1_a', 'R<2>', 'R<2>_2', 'R 4']);
  for (const name of [...nets, ...designators]) assert.match(name, /^[^:]+(:[^:]+)?$/);
  // The two nets called DUP stay two nets: their pads are in different Sets.
  const topSets = kids(layerOf(root, 'F_Cu')!, 'Set').filter((s) => s.at.padUsage === 'TERMINATION');
  const padsOn = (net: string) => topSets.filter((s) => s.at.net === net).flatMap((s) => kids(s, 'Pad')).length;
  assert.deepEqual([padsOn('DUP'), padsOn('DUP_2')], [2, 2]);
  assert.deepEqual(all(kid(root, 'Bom'), 'RefDes').map((r) => r.at.name).sort(), [...designators].sort());
  const first = all(kid(root, 'Bom'), 'BomItem').find((i) => i.at.description === 'R "pull" <up> & co')!;
  assert.equal(all(first, 'Textual')[0].at.textualCharacteristicValue, "4k7 'x'");
});

test('gating: IPC-2581 is refused exactly when the Gerbers are, with the same reason', () => {
  let refused = 0;
  for (const [name, make] of Object.entries({ ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES })) {
    const d = make();
    const refs = refdesMap(listComps(d));
    const f = fabOf(d, refs);
    const checks = exportChecklist(d, refs, f);
    assert.equal(fabBlocked(checks, 'ipc2581'), fabBlocked(checks, 'gerber'), name);
    const open = f.routing.unrouted.length > 0 || !f.check.ok;
    assert.equal(fabBlocked(checks, 'ipc2581') !== null, open, name);
    if (open) refused += 1;
  }
  assert.equal(refused, 2, 'caged (unrouted) and overlapped (clearance)');
  const caged = FIXTURES.caged();
  const refs = refdesMap(listComps(caged));
  assert.match(fabBlocked(exportChecklist(caged, refs, fabOf(caged, refs)), 'ipc2581')!, /^0 of 2 connections routed; 2 are not/);
  const close = FIXTURES.overlapped();
  const refs2 = refdesMap(listComps(close));
  assert.match(fabBlocked(exportChecklist(close, refs2, fabOf(close, refs2)), 'ipc2581')!, /^Clearance check failed/);
});

// The revision C schema is not in this repository (see the verify script for
// where it comes from). Where it and xmllint are on the machine, every board
// the Studio would export is validated, keys and key references included.
const XSD = process.env.IPC2581_XSD || '/tmp/ipc2581/IPC-2581C.xsd';
const XMLLINT = ['/usr/bin/xmllint', 'xmllint'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
const schemaSkip = !XMLLINT ? 'xmllint is not installed' : !fs.existsSync(XSD) ? `the IPC-2581 revision C schema is not at ${XSD}` : false;

test('schema: every exportable board validates against IPC-2581C.xsd', { skip: schemaSkip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-ipc2581-test-'));
  try {
    const validate = (name: string, text: string) => {
      const file = path.join(dir, `${name}.xml`);
      fs.writeFileSync(file, text);
      return spawnSync(XMLLINT!, ['--noout', '--schema', XSD, file], { encoding: 'utf8' });
    };
    let n = 0;
    for (const [name, make] of Object.entries({ ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES })) {
      const f = fab(make());
      if (f.routing.unrouted.length || !f.check.ok) continue;
      const run = validate(name, doc(f, name));
      assert.equal(run.status, 0, `${name}: ${run.stderr}`);
      n += 1;
    }
    assert.equal(n, 18);
    // Part numbers a user can type: XML's characters, one colon, two.
    const typed = sourced();
    Object.assign(typed.components![1], { partNumber: 'X<1>&"2"', manufacturer: 'Tom & Co' });
    Object.assign(typed.components![2], { partNumber: 'A:B:C' });
    Object.assign(typed.components![3], { partNumber: 'KIT:LED' });
    const numbers = validate('typed', doc(fab(typed), 'typed'));
    assert.equal(numbers.status, 0, numbers.stderr);
    const { design, refs } = awkward();
    const odd = validate('awkward', ipc2581Of(fab(design, refs), { name: 'Tom & "Jerry" <v2>', revision: 1, timestamp: STAMP }));
    assert.equal(odd.status, 0, odd.stderr);
    // The schema's key references are enforced: a pin on a part the BOM does not list is refused.
    const broken = validate('broken', doc(fab(blink())).replace(/(<LogicalNet [^>]*>\s*<PinRef componentRef=")[^"]*"/, '$1NOT_A_PART"'));
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /key-sequence|keyref/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
