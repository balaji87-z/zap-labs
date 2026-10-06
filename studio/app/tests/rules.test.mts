// P7d design-rules unit tests: selector parsing/matching, the cascade
// chain (global → later rows → object → !important) with beaten flags,
// effective-before values for the strikethrough display, local check-row
// synthesis and the Checks merge.
// Run: node --test studio/app/tests/rules.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  parseSelector, selMatches, matchCount, widthChain, effectiveBefore,
  ruleChecks, mergeChecks, rulesOf, minTraceMm, DEFAULT_MIN_TRACE,
} from '../src/canvas/rules.ts';

const board = (): Design => ({
  components: [{ id: 'c1', type: 'mcu', name: 'MCU', x: 0, y: 0, rotation: 0 }],
  nets: [
    { id: 'n1', name: 'VCC', connections: [], netClass: 'power' },
    { id: 'n2', name: 'SIG', connections: [], netClass: 'HV' },
  ],
  wires: [
    { id: 'w1', points: [0, 0, 10, 0], net: 'VCC' },
    { id: 'w2', points: [0, 0, 10, 0] },
    { id: 'w3', points: [0, 0, 10, 0], net: 'SIG', width: '0.05' },
  ],
});

test('parseSelector accepts quoted ==/!= triples and rejects everything else', () => {
  assert.deepEqual(parseSelector('net == "VCC"'), { field: 'net', op: '==', value: 'VCC' });
  assert.deepEqual(parseSelector('  netClass != "HV" '), { field: 'netClass', op: '!=', value: 'HV' });
  assert.deepEqual(parseSelector('type == "led"'), { field: 'type', op: '==', value: 'led' });
  assert.equal(parseSelector('net = VCC'), null);
  assert.equal(parseSelector('net == VCC'), null);       // no quotes
  assert.equal(parseSelector('layer == "top"'), null);   // unknown field
  assert.equal(parseSelector('net == ""'), null);        // empty value
  assert.equal(parseSelector(''), null);
});

test('selectors only match objects whose field applies and is non-empty', () => {
  assert.equal(selMatches(parseSelector('netClass != "HV"')!, { netClass: 'power' }), true);
  assert.equal(selMatches(parseSelector('netClass != "HV"')!, { netClass: 'HV' }), false);
  assert.equal(selMatches(parseSelector('netClass != "HV"')!, { netClass: undefined }), false); // nothing to compare
  assert.equal(selMatches(parseSelector('type == "led"')!, {}), false);                        // wires have no type
});

test('matchCount counts nets, wires and components per field', () => {
  const d = board();
  assert.equal(matchCount(d, parseSelector('net == "VCC"')!), 2);   // net + wire
  assert.equal(matchCount(d, parseSelector('net == "SIG"')!), 2);
  assert.equal(matchCount(d, parseSelector('netClass == "HV"')!), 1);
  assert.equal(matchCount(d, parseSelector('type == "mcu"')!), 1);
  assert.equal(matchCount(d, parseSelector('net != "VCC"')!), 2);   // n2 + w3 — unclassed w2 stays out
  assert.equal(matchCount(d, parseSelector('net == "GND"')!), 0);
});

test('defaults apply with no meta.rules at all', () => {
  assert.deepEqual(rulesOf(undefined), {});
  assert.equal(minTraceMm(rulesOf(board())), DEFAULT_MIN_TRACE);
});

test('widthChain: global → matching later row → object value, superseded steps beaten', () => {
  const d = board();
  d.meta = { rules: { fab: 'JLCPCB standard', minTraceMm: 0.127, rules: [
    { id: 'r1', sel: 'net == "VCC"', prop: 'width', mm: 0.5 },
  ] } };
  const chain = widthChain(d, { netName: 'VCC', ownWidth: '0.03', ownWidthLabel: 'trace' });
  assert.deepEqual(chain.map((s) => [s.src, s.mm, s.beaten]), [
    ['global', 0.127, true],
    ['rule', 0.5, true],
    ['object', 0.03, false],
  ]);
  // a wire the selector doesn't match never sees the rule step
  const off = widthChain(d, { netName: 'SIG', ownWidth: '0.03' });
  assert.deepEqual(off.map((s) => s.src), ['global', 'object']);
});

test('widthChain: !important outranks the object value', () => {
  const d = board();
  d.meta = { rules: { minTraceMm: 0.127, rules: [
    { id: 'r1', sel: 'net == "VCC"', prop: 'width', mm: 0.4, important: true },
  ] } };
  const chain = widthChain(d, { netName: 'VCC', ownWidth: '0.03' });
  assert.deepEqual(chain.map((s) => [s.src, s.mm, s.beaten]), [
    ['global', 0.127, true],
    ['object', 0.03, true],
    ['rule', 0.4, false],
  ]);
  assert.match(chain[2].label, /!important/);
});

test('effectiveBefore walks only the non-important same-prop rows', () => {
  const d = board();
  d.meta = { rules: { minTraceMm: 0.127, rules: [
    { id: 'r1', sel: 'net == "VCC"', prop: 'width', mm: 0.5 },
    { id: 'r2', sel: 'net == "VCC"', prop: 'width', mm: 0.7, important: true },
    { id: 'r3', sel: 'net == "SIG"', prop: 'width', mm: 0.6 },
    { id: 'r4', sel: 'net == "SIG"', prop: 'clearance', mm: 0.3 },
  ] } };
  const rows = d.meta!.rules!.rules!;
  const meta = rulesOf(d);
  assert.equal(effectiveBefore(meta, rows, 0, 'width'), 0.127);  // global floor
  assert.equal(effectiveBefore(meta, rows, 1, 'width'), 0.5);    // r1 (important rows skip the walk)
  assert.equal(effectiveBefore(meta, rows, 3, 'width'), 0.6);    // r3 supersedes r1
  assert.equal(effectiveBefore(meta, rows, 3, 'clearance'), 0.2);   // other prop keeps its own floor (no minClearanceMm set)
});

test('ruleChecks: under-min traces, undercut rows, empty selectors — deduped, deterministic', () => {
  const d = board();
  (d.wires as any[]).push({ id: 'w4', points: [0, 0, 5, 0], net: 'SIG', width: '0.05' }); // same net+width → deduped
  d.meta = { rules: { fab: 'JLCPCB standard', minTraceMm: 0.127, minClearanceMm: 0.127, rules: [
    { id: 'r1', sel: 'net == "SIG"', prop: 'width', mm: 0.5 },       // fine
    { id: 'r2', sel: 'net == "NOPE"', prop: 'width', mm: 0.4 },       // matches nothing
    { id: 'r3', sel: 'net == "SIG"', prop: 'clearance', mm: 0.1 },    // under the floor
  ] } };
  const rows = ruleChecks(d);
  assert.equal(rows.length, 3, JSON.stringify(rows, null, 2));
  assert.deepEqual(rows.map((r) => r.severity), ['warning', 'info', 'warning']);
  assert.equal(rows[0].category, 'rules');
  assert.equal(rows[0].message, 'Trace on SIG is 0.05 mm — under the 0.127 mm minimum (JLCPCB standard)');
  assert.match(rows[1].message, /matches nothing/);
  assert.match(rows[2].message, /clearance 0.1 mm is under the 0.127 mm minimum/);
  // waiver keys stay stable across re-runs
  assert.deepEqual(ruleChecks(d).map((r) => `${r.category}|${r.message}`), rows.map((r) => `${r.category}|${r.message}`));
});

test('ruleChecks: no meta → only stated-but-thin traces surface', () => {
  const d = board();   // w3 = 0.05 under the 0.2 default
  const rows = ruleChecks(d);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, 'warning');
  assert.match(rows[0].message, /under the 0.2 mm minimum/);
});

test('ruleChecks: an !important rule lifts the effective width above the floor', () => {
  const d = board();
  d.meta = { rules: { minTraceMm: 0.127, rules: [
    { id: 'r1', sel: 'net == "SIG"', prop: 'width', mm: 0.5, important: true },
  ] } };
  // w3 states 0.05, but the cascade's winner is the important rule at 0.5 —
  // the trace clears the floor and the rule itself is above it too.
  assert.deepEqual(ruleChecks(d), []);
});

test('mergeChecks passes loading through and appends local rows otherwise', () => {
  const d = board();
  assert.equal(mergeChecks(d, null), null);
  const merged = mergeChecks(d, []);
  assert.equal(merged!.length, 1);   // the one thin trace
  const withServer = mergeChecks(d, [{ id: 's1', severity: 'error', category: 'net', message: 'Pin unconnected' }]);
  assert.deepEqual(withServer!.map((r) => r.category), ['net', 'rules']);
});
