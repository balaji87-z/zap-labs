// P13 — from a probe recording to component models: the recording's steady
// stretches, an LED's forward voltage through its series resistor, a resistor
// pair's ratio, a capacitor from its RC edges, the measured model the solver
// then uses, and the dataset document.
//
// The "board" in these tests is the Studio's own solver run on an as-built
// design whose parts differ from the as-designed one; the recording is what a
// probe on that board would send. Measuring it must recover the as-built parts.
// Run: node --test studio/app/tests/characterise.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  characterise, operatingPoints, edgeFits, withMeasuredModel, datasetJson, fmtEng, engValue,
} from '../src/canvas/characterise.ts';
import type { Finding, Recording } from '../src/canvas/characterise.ts';
import { solveDc, solveTransient, measuredValue, measuredModel, parseValue } from '../src/canvas/solver.ts';
import { bomGroups } from '../src/canvas/bom.ts';
import type { ProbeFrame, ProbeHello, ProbeMap } from '../src/canvas/probe.ts';
import type { CComp, Design } from '../src/canvas/model.ts';

// The probe's own supply is a little above the board's 5 V rail, so the rail is inside its range.
const VREF = 5.12;
const HELLO: ProbeHello = { proto: 1, firmware: 'zap-probe/1.0', vrefMv: VREF * 1000, hz: 100, adcBits: 10 };
const counts = (volts: number, vref = VREF) => Math.max(0, Math.min(1023, Math.round((volts / vref) * 1023)));

// a repeatable ±1 count of ADC noise
function noise(seed = 7) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s % 3) - 1; };
}

/** `n` frames holding these channel voltages, appended to `into`. */
function hold(into: ProbeFrame[], volts: number[], n: number, jitter = noise(), vref = VREF) {
  for (let i = 0; i < n; i++) {
    const seq = into.length;
    into.push({ seq, ms: seq * 10, analog: [0, 1, 2, 3, 4, 5].map((ch) => Math.max(0, Math.min(1023, counts(volts[ch] || 0, vref) + jitter()))), dmask: 0 });
  }
  return into;
}

const part = (id: string, type: string, name: string, value?: string, more: Partial<CComp> = {}): CComp =>
  ({ id, type, name, value, x: 0, y: 0, ...more });
const refsOf = (d: Design) => new Map((d.components || []).map((c) => [c.id, c.name]));

function solved(design: Design): Record<string, number> {
  const r = solveDc(design, refsOf(design), {});
  assert.ok(r.ok, r.ok ? '' : r.reason);
  const volts: Record<string, number> = {};
  if (r.ok) for (const n of r.nodes) volts[n.net] = n.volts;
  return volts;
}

const only = (fs: Finding[], kind: string) => {
  const hit = fs.filter((f) => f.kind === kind);
  assert.equal(hit.length, 1, `one ${kind} finding (got ${fs.map((f) => f.key).join(', ') || 'none'})`);
  return hit[0];
};

// ── the LED board: supply ── R1 ── MID ── LED1 ── GND, an Uno's A0 on MID ──────────

const ledBoard = (led: string, supply = '5V', r1 = '220'): Design => ({
  components: [
    part('v', 'supply', 'DC source', supply),
    part('g', 'ground', 'GND'),
    part('r1', 'resistor', 'R1', r1),
    part('d1', 'led', 'LED1', led),
    part('u', 'module', 'Arduino Uno'),
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'Positive' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }, { componentId: 'u', pinId: 'A0' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'v', pinId: 'Negative' }, { componentId: 'g', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }] },
  ],
});

/** What a probe with A0 on MID and A1 on VCC records from this board, held for a second. */
function recordLed(built: Design[], into: ProbeFrame[] = []): Recording {
  for (const b of built) { const v = solved(b); hold(into, [v.MID, v.VCC], 100); }
  return { frames: into, hello: HELLO };
}

test('steady stretches become operating points; moving ones and floating leads are left out', () => {
  const frames: ProbeFrame[] = [];
  hold(frames, [2.5, 5], 50);
  hold(frames, [1.0, 5], 30);
  hold(frames, [2.5, 5], 20);              // the first level again: the same point
  // a tenth of a second of PWM on A0
  for (let i = 0; i < 10; i++) frames.push({ seq: frames.length, ms: frames.length * 10, analog: [i % 2 ? 1023 : 0, 1023, 0, 0, 0, 0], dmask: 0 });
  // A2 is on no net and wanders: it must not make the recording look restless
  frames.forEach((f, i) => { f.analog[2] = (i * 97) % 1023; });

  const ops = operatingPoints(frames, HELLO, [0, 1]);
  assert.equal(ops.points.length, 2);
  assert.equal(ops.steady, 10);
  assert.equal(ops.moving, 1);
  const [a, b] = ops.points;
  assert.ok(Math.abs(a.volts[0] - 2.5) < 0.01 && a.frames === 70, `2.5 V for 70 frames (${a.volts[0].toFixed(3)} V, ${a.frames})`);
  assert.ok(Math.abs(b.volts[0] - 1.0) < 0.01 && b.frames === 30);
  assert.equal(operatingPoints(frames, HELLO, []).points.length, 0, 'no lead on a net: nothing to read');
  assert.equal(operatingPoints(frames, HELLO, [2]).points.length, 0, 'the wandering lead alone never holds still');
});

test('an LED\u2019s forward voltage is read through its series resistor', () => {
  const designed = ledBoard('red');                    // the solver models red as 2.00 V
  const rec = recordLed([ledBoard('1.8V')]);           // the LED on the board is a 1.80 V part
  const ch = characterise(designed, refsOf(designed), { A0: 'mid', A1: 'vcc' }, rec);
  const f = only(ch.findings, 'junction');
  assert.equal(f.state, 'measured');
  assert.equal(f.title, 'LED1 forward voltage');
  assert.deepEqual(f.partIds, ['d1', 'r1']);
  const m = f.measured!;
  assert.ok(m.kind === 'junction');
  if (m.kind !== 'junction') return;
  assert.ok(Math.abs(m.vf - 1.8) <= 0.02, `1.80 V recovered (${m.vf.toFixed(3)} V)`);
  assert.ok(m.plusMinus > 0.005 && m.plusMinus < 0.05, `a believable ± (${m.plusMinus.toFixed(3)} V)`);
  assert.ok(Math.abs(m.vf - 1.8) <= m.plusMinus, 'and the truth is inside it');
  assert.equal(m.modelVf, 2);
  assert.equal(m.atAmps, 0.02);
  assert.equal(m.points.length, 1);
  assert.ok(Math.abs(m.points[0].amps - (5 - m.points[0].volts) / 220) < 1e-4, 'the current is the resistor\u2019s drop over its value');
  assert.match(f.line, /^1\.8\d V at 20 mA, ±0\.0\d V\. The simulation uses 2\.00 V\.$/);
  assert.match(f.notes[0], /^Read 1\.\d\d V at 1\d(\.\d)? mA through R1\.$/);
  assert.ok(f.notes.some((n) => /Takes Arduino Uno\.A0 on MID to be an input/.test(n)), 'the controller pin on the node is named as an assumption');
  assert.ok(!f.notes.some((n) => /design 5\.00 V/.test(n)), 'VCC was read by a lead, so nothing is assumed about it');
  assert.ok(f.apply && f.apply.partId === 'd1' && /^measured 1\.8\dV$/.test(f.apply.model) && /^Use 1\.8\d V$/.test(f.apply.label));
  assert.equal(ch.frames, 100);
  assert.equal(ch.seconds, 1);
  assert.equal(ch.points, 1);
});

test('the measured model makes the simulation agree with the board, and leaves the BOM alone', () => {
  const designed = ledBoard('red');
  const built = ledBoard('1.8V');
  const map: ProbeMap = { A0: 'mid', A1: 'vcc' };
  const f = only(characterise(designed, refsOf(designed), map, recordLed([built])).findings, 'junction');
  const before = solved(designed).MID;
  const board = solved(built).MID;
  assert.ok(Math.abs(before - board) > 0.15, `as designed the simulation is ${Math.abs(before - board).toFixed(2)} V off the board`);

  const adopted = withMeasuredModel(designed, f.apply!.partId, f.apply!.model);
  assert.ok(Math.abs(solved(adopted).MID - board) < 0.02, 'with the measured model it is within 20 mV');
  const led = adopted.components!.find((c) => c.id === 'd1')!;
  assert.equal(led.value, 'red', 'the value is untouched');
  assert.deepEqual(bomGroups(adopted, refsOf(adopted)).map((g) => g.value), bomGroups(designed, refsOf(designed)).map((g) => g.value), 'so the BOM is unchanged');
  const r = solveDc(adopted, refsOf(adopted), {});
  assert.ok(r.ok && r.warnings.some((w) => /^LED1 is modelled as measured on the board \(1\.8\dV\), not from its design value "red"$/.test(w)), 'the solver says which parts it models as measured');

  // the same recording against the adopted design: nothing left to adopt
  const again = only(characterise(adopted, refsOf(adopted), map, recordLed([built])).findings, 'junction');
  assert.equal(again.apply, null);
  assert.equal(again.inUse, true);
  assert.match(again.line, /The simulation uses 1\.8\d V, as measured\.$/);

  const reverted = withMeasuredModel(adopted, 'd1', null);
  assert.deepEqual(reverted, designed, 'removing the measured model restores the design exactly');
  const other = withMeasuredModel(designed, 'd1', 'vendor/led-red.lib');
  assert.deepEqual(withMeasuredModel(other, 'd1', null), other, 'a model that is not a measurement is not removed');
});

test('a swept supply gives a curve: several points and the ideality they fit', () => {
  const designed = ledBoard('red');
  const rec = recordLed(['2.5V', '3V', '4V', '5V'].map((s) => ledBoard('1.8V', s)));
  const f = only(characterise(designed, refsOf(designed), { A0: 'mid', A1: 'vcc' }, rec).findings, 'junction');
  const m = f.measured!;
  assert.ok(m.kind === 'junction');
  if (m.kind !== 'junction') return;
  assert.equal(m.points.length, 4);
  assert.ok(m.points.every((p, i) => i === 0 || p.amps > m.points[i - 1].amps), 'points are ordered by current');
  assert.ok(m.points[0].amps < 0.005 && m.points[3].amps > 0.013, 'from about 4 mA to about 15 mA');
  assert.ok(Math.abs(m.vf - 1.8) <= 0.02, `still 1.80 V (${m.vf.toFixed(3)} V)`);
  assert.ok(m.ideality !== null && m.ideality > 1.4 && m.ideality < 2.8, `the board\u2019s LED follows n = 2; the points fit ${m.ideality}`);
  assert.match(f.notes[0], /^4 points from \d(\.\d+)? mA to 1\d(\.\d+)? mA through R1\.$/);
});

test('a rail nobody reads is taken at its design voltage, and the finding says so', () => {
  const designed = ledBoard('red');
  const f = only(characterise(designed, refsOf(designed), { A0: 'mid' }, recordLed([ledBoard('1.8V')])).findings, 'junction');
  assert.equal(f.state, 'measured');
  assert.ok(f.notes.some((n) => n === 'Takes VCC at its design 5.00 V: put an analog lead on it for a tighter result.'));
  const m = f.measured!;
  if (m.kind !== 'junction') return assert.fail();
  assert.ok(Math.abs(m.vf - 1.8) <= m.plusMinus, 'still right, within a wider ±');
});

test('what cannot be measured says which net needs a lead, before and after recording', () => {
  const designed = ledBoard('red');
  const refs = refsOf(designed);
  const rec = recordLed([ledBoard('1.8V')]);
  for (const r of [null, rec]) {
    const f = only(characterise(designed, refs, {}, r).findings, 'junction');
    assert.equal(f.state, 'needs-leads');
    assert.equal(f.line, 'Put an analog lead on MID.');
    assert.equal(f.measured, null);
  }
  // a digital lead gives a level, not a voltage
  assert.equal(only(characterise(designed, refs, { D7: 'mid' }, rec).findings, 'junction').state, 'needs-leads');
  const ready = only(characterise(designed, refs, { A3: 'mid' }, null).findings, 'junction');
  assert.equal(ready.state, 'ready');
  assert.equal(ready.line, 'Ready. Record while LED1 is lit.');
});

test('a recording that does not show the part says why', () => {
  const designed = ledBoard('red');
  const refs = refsOf(designed);
  const map: ProbeMap = { A0: 'mid', A1: 'vcc' };
  const dark = { frames: hold([], [0, 0], 100), hello: HELLO };
  const off = only(characterise(designed, refs, map, dark).findings, 'junction');
  assert.equal(off.state, 'no-data');
  assert.equal(off.line, 'LED1 carried no current the leads could resolve during the recording.');

  const pwm: ProbeFrame[] = [];
  for (let i = 0; i < 200; i++) pwm.push({ seq: i, ms: i * 10, analog: [i % 2 ? 400 : 0, 1023, 0, 0, 0, 0], dmask: 0 });
  const moving = characterise(designed, refs, map, { frames: pwm, hello: HELLO });
  assert.equal(only(moving.findings, 'junction').state, 'no-data');
  assert.match(only(moving.findings, 'junction').line, /^Nothing in the recording held still/);
  assert.equal(moving.moving, 1);

  assert.equal(only(characterise(designed, refs, map, { frames: [], hello: HELLO }).findings, 'junction').state, 'ready', 'an empty recording is no recording');
});

test('parts with nothing to measure them by are not listed', () => {
  // an LED straight across the supply: no resistor to read its current from
  const bare: Design = {
    components: [part('v', 'supply', 'DC source', '2V'), part('g', 'ground', 'GND'), part('d1', 'led', 'LED1', 'red')],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'Positive' }, { componentId: 'd1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'v', pinId: 'Negative' }, { componentId: 'g', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }] },
    ],
  };
  assert.deepEqual(characterise(bare, refsOf(bare), { A0: 'vcc' }, null).findings, []);
  // a node shared with a third conducting part is not a series pair
  const loaded = ledBoard('red');
  loaded.components!.push(part('r9', 'resistor', 'R9', '1k'));
  loaded.nets![1].connections.push({ componentId: 'r9', pinId: 'Pin1' });
  loaded.nets![2].connections.push({ componentId: 'r9', pinId: 'Pin2' });
  assert.deepEqual(characterise(loaded, refsOf(loaded), { A0: 'mid' }, null).findings, []);
  assert.deepEqual(characterise({}, new Map(), {}, null).findings, []);
});

// ── the divider: VCC ── R1 ── MID ── R2 ── GND ──────────────────────────────────────────

const dividerBoard = (r1: string, r2: string, tol?: string): Design => ({
  components: [
    part('v', 'generic', '5V'),
    part('g', 'ground', 'GND'),
    part('r1', 'resistor', 'R1', r1, tol ? { tolerance: tol } : {}),
    part('r2', 'resistor', 'R2', r2, tol ? { tolerance: tol } : {}),
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
  ],
});

function recordDivider(built: Design): Recording {
  const v = solved(built);
  return { frames: hold([], [v.MID, v.VCC], 100), hello: HELLO };
}

test('a resistor pair\u2019s ratio is read from its midpoint and judged against the parts\u2019 tolerance', () => {
  const designed = dividerBoard('10k', '10k');
  const refs = refsOf(designed);
  const map: ProbeMap = { A0: 'mid', A1: 'vcc' };

  const close = only(characterise(designed, refs, map, recordDivider(dividerBoard('10.3k', '10k'))).findings, 'divider');
  assert.equal(close.title, 'R1 / R2 ratio');
  const m = close.measured!;
  if (m.kind !== 'divider') return assert.fail();
  assert.ok(Math.abs(m.ratio - 1.03) < 0.01, `ratio 1.03 (${m.ratio.toFixed(4)})`);
  assert.equal(m.designRatio, 1);
  assert.equal(m.tolerance, 0.1, 'two 5 % parts');
  assert.equal(m.within, true);
  assert.ok(m.uncertainty > 0.002 && m.uncertainty < 0.02, `read to about a percent (${m.uncertainty.toFixed(4)})`);
  assert.match(close.line, /^1\.03\d measured, 1\.000 designed: [23]\.\d % high, inside the pair\u2019s ±10 %\.$/);
  assert.match(close.notes[0], /^Good to ±\d\.\d % over 1 reading\. If R2 is exactly 10 kΩ, R1 is 10\.[2-4] kΩ\.$/);
  assert.equal(close.apply, null, 'a ratio is not a model: nothing to adopt');

  const wrong = only(characterise(designed, refs, map, recordDivider(dividerBoard('12k', '10k'))).findings, 'divider');
  const w = wrong.measured!;
  if (w.kind !== 'divider') return assert.fail();
  assert.equal(w.within, false);
  assert.match(wrong.line, /(19|20|21) % high, outside the pair\u2019s ±10 %\.$/);

  // 1 % parts: the same 3 % is now out of tolerance
  const tight = dividerBoard('10k', '10k', '1%');
  const t = only(characterise(tight, refsOf(tight), map, recordDivider(dividerBoard('10.3k', '10k'))).findings, 'divider').measured!;
  assert.ok(t.kind === 'divider' && t.tolerance === 0.02 && t.within === false);
});

test('a ratio against an unread rail is looser, and says so; the midpoint must be read', () => {
  const designed = dividerBoard('10k', '10k');
  const refs = refsOf(designed);
  const rec = recordDivider(dividerBoard('10.3k', '10k'));
  const read = only(characterise(designed, refs, { A0: 'mid', A1: 'vcc' }, rec).findings, 'divider').measured!;
  const f = only(characterise(designed, refs, { A0: 'mid' }, rec).findings, 'divider');
  const m = f.measured!;
  if (m.kind !== 'divider' || read.kind !== 'divider') return assert.fail();
  assert.ok(m.uncertainty > 5 * read.uncertainty, `±${(m.uncertainty * 100).toFixed(1)} % against ±${(read.uncertainty * 100).toFixed(1)} % with the rail read`);
  assert.ok(f.notes.some((n) => /^Takes VCC at its design 5\.00 V/.test(n)));

  const blind = only(characterise(designed, refs, { A1: 'vcc' }, rec).findings, 'divider');
  assert.equal(blind.state, 'needs-leads');
  assert.equal(blind.line, 'Put an analog lead on MID.');

  const dead = only(characterise(designed, refs, { A0: 'mid', A1: 'vcc' }, { frames: hold([], [0, 0], 100), hello: HELLO }).findings, 'divider');
  assert.equal(dead.state, 'no-data');
  assert.equal(dead.line, 'No current the leads could resolve flowed through R1 and R2 during the recording.');
});

// ── the RC: DRV ── R1 ── VC ── C1 ── GND ──────────────────────────────────────────────

const rcBoard = (ohms: string, farads: string, more: Partial<CComp> = {}): Design => ({
  components: [
    part('u', 'module', 'Arduino Uno'),
    part('g', 'ground', 'GND'),
    part('r1', 'resistor', 'R1', ohms),
    part('c1', 'capacitor', 'C1', farads, more),
  ],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'u', pinId: 'D8' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'vc', name: 'VC', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }, { componentId: 'u', pinId: 'A2' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
});

/** A2 on a node driven by a square wave through R·C = tau: `edges` edges, half a second apart. */
function recordRc(tau: number, edges: number, swing = 5): Recording {
  const frames: ProbeFrame[] = [];
  const jitter = noise(11);
  let v = 0;
  let target = 0;
  const step = Math.exp(-0.01 / tau);
  for (let i = 0; i < 50 * (edges + 1); i++) {
    // the pin toggles between two samples, not on one
    if (i > 0 && i % 50 === 0) { target = target ? 0 : swing; v = target + (v - target) * Math.exp(-0.004 / tau); } else v = target + (v - target) * step;
    frames.push({ seq: i, ms: i * 10, analog: [0, 0, Math.max(0, counts(v) + jitter()), 0, 0, 0], dmask: target ? 1 << 6 : 0 });
  }
  return { frames, hello: HELLO };
}

test('a capacitor is read from the time constant of its edges', () => {
  const designed = rcBoard('10k', '10µF');
  const refs = refsOf(designed);
  // the capacitor on the board is 8.2 µF: tau = 82 ms
  const ch = characterise(designed, refs, { A2: 'vc' }, recordRc(0.082, 6));
  const f = only(ch.findings, 'rc');
  assert.equal(f.state, 'measured');
  assert.equal(f.title, 'C1 capacitance');
  const m = f.measured!;
  if (m.kind !== 'rc') return assert.fail();
  assert.equal(m.edges, 6, 'rising and falling edges both count');
  assert.ok(Math.abs(m.tau / 0.082 - 1) < 0.04, `tau 82 ms (${(m.tau * 1000).toFixed(1)} ms)`);
  assert.ok(Math.abs(m.farads / 8.2e-6 - 1) < 0.04, `8.2 µF (${(m.farads * 1e6).toFixed(2)} µF)`);
  assert.equal(m.ohms, 10000);
  assert.ok(Math.abs(m.designFarads / 1e-5 - 1) < 1e-9);
  assert.equal(m.tolerance, 0.2);
  assert.equal(m.within, true, '18 % low is inside ±20 % once the resistor\u2019s own tolerance is allowed for');
  assert.match(f.line, /^8\.\d\d? µF measured, 10 µF designed: 1[5-9] % low, inside its ±20 %\.$/);
  assert.match(f.notes[0], /^Time constant 8\d(\.\d)? ms through R1 \(10 kΩ\) over 6 edges, good to ±\d(\.\d)? % with R1\u2019s own tolerance\.$/);
  assert.ok(f.apply && /^measured 8\.\d\d?µF$/.test(f.apply.model) && f.apply.partId === 'c1');

  // a 5 % capacitor that reads 18 % low is out of tolerance
  const tight = rcBoard('10k', '10µF', { tolerance: '5%' });
  const t = only(characterise(tight, refsOf(tight), { A2: 'vc' }, recordRc(0.082, 6)).findings, 'rc').measured!;
  assert.ok(t.kind === 'rc' && t.within === false);
});

test('the measured capacitor is what the transient solver then uses', () => {
  const designed = rcBoard('10k', '10µF');
  const f = only(characterise(designed, refsOf(designed), { A2: 'vc' }, recordRc(0.082, 6)).findings, 'rc');
  const adopted = withMeasuredModel(designed, 'c1', f.apply!.model);
  const cap = adopted.components!.find((c) => c.id === 'c1')!;
  assert.equal(cap.value, '10µF');
  assert.ok(Math.abs(parseValue(measuredValue(cap)) / 8.2e-6 - 1) < 0.04);

  // charge it from 5 V in the solver: after one measured time constant it is at 63 %
  const powered = (d: Design): Design => ({
    ...d,
    components: [...d.components!.filter((c) => c.id !== 'u'), part('v', 'generic', '5V')],
    nets: d.nets!.map((n) => (n.id === 'drv' ? { ...n, connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] } : { ...n, connections: n.connections.filter((c) => c.componentId !== 'u') })),
  });
  const at = (d: Design) => {
    const r = solveTransient(powered(d), refsOf(powered(d)), { stop: 0.082, dt: 0.0001 });
    assert.ok(r.ok, r.ok ? '' : r.reason);
    return r.ok ? { volts: r.samples[r.samples.length - 1].v.VC, warnings: r.warnings } : { volts: NaN, warnings: [] };
  };
  const a = at(adopted);
  assert.ok(Math.abs(a.volts / 5 - (1 - Math.exp(-1))) < 0.02, `63 % after 82 ms with the measured model (${((a.volts / 5) * 100).toFixed(1)} %)`);
  assert.ok(Math.abs(at(designed).volts / 5 - (1 - Math.exp(-0.82))) < 0.01, 'and 56 % with the design value');
  assert.ok(a.warnings.some((w) => /^C1 is modelled as measured on the board \(8\.\d\d?µF\)/.test(w)));

  const again = only(characterise(adopted, refsOf(adopted), { A2: 'vc' }, recordRc(0.082, 6)).findings, 'rc');
  assert.equal(again.apply, null);
  assert.equal(again.inUse, true);
  assert.match(again.line, /The simulation uses 8\.\d\d? µF, as measured\.$/);
});

test('the edge fit recovers the solver\u2019s own RC charge curve', () => {
  // 5V ── 10k ── VC ── 4.7µF ── GND, uncharged at t = 0: sampled every 10 ms as the probe would
  const d: Design = {
    components: [part('v', 'generic', '5V'), part('g', 'ground', 'GND'), part('r1', 'resistor', 'R1', '10k'), part('c1', 'capacitor', 'C1', '4.7µF')],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'vc', name: 'VC', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveTransient(d, refsOf(d), { stop: 0.6, dt: 0.0005 });
  assert.ok(r.ok, r.ok ? '' : r.reason);
  if (!r.ok) return;
  assert.ok(Math.abs(r.samples[1].t - r.samples[0].t - 0.01) < 1e-9, 'the solver\u2019s samples are 10 ms apart');
  const quiet = Array.from({ length: 20 }, () => 0);                    // the board before power
  const volts = [...quiet, ...r.samples.map((s) => s.v.VC)];
  const seconds = volts.map((_, i) => i * 0.01);
  const fits = edgeFits(seconds, volts.map((v) => (counts(v) / 1023) * VREF), VREF / 1023, 100);
  assert.equal(fits.edges, 1);
  assert.equal(fits.taus.length, 1);
  assert.ok(Math.abs(fits.taus[0] / 0.047 - 1) < 0.04, `tau 47 ms (${(fits.taus[0] * 1000).toFixed(1)} ms)`);
});

test('edges the probe cannot time, or that are not there, are said plainly', () => {
  const designed = rcBoard('1k', '1µF');           // tau = 1 ms: over within one frame
  const refs = refsOf(designed);
  const fast = only(characterise(designed, refs, { A2: 'vc' }, recordRc(0.001, 4)).findings, 'rc');
  assert.equal(fast.state, 'no-data');
  assert.equal(fast.line, 'VC settles too quickly to time at 100 frames/s. The design\u2019s time constant is 1 ms; the probe needs about 20 ms or more.');

  const still = only(characterise(designed, refs, { A2: 'vc' }, { frames: hold([], [0, 0, 3.3], 200), hello: HELLO }).findings, 'rc');
  assert.equal(still.state, 'no-data');
  assert.equal(still.line, 'VC never stepped by 0.5 V or more and settled again. Switch what drives R1 while recording.');

  // an edge still in progress when the recording ends is not fitted
  const cut = recordRc(0.2, 1);
  cut.frames.length = 60;
  assert.equal(only(characterise(designed, refs, { A2: 'vc' }, cut).findings, 'rc').state, 'no-data');

  const unread = only(characterise(designed, refs, { A0: 'drv' }, null).findings, 'rc');
  assert.equal(unread.state, 'needs-leads');
  assert.equal(unread.line, 'Put an analog lead on VC.');
  assert.equal(only(characterise(designed, refs, { A2: 'vc' }, null).findings, 'rc').line, 'Ready. Record while what drives R1 switches, so C1 charges or discharges.');

  // a small step is not an edge
  assert.equal(edgeFits([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => i / 100), [0, 0, 0, 0, 0, 0.3, 0.3, 0.3, 0.3, 0.3], 0.005, 100).edges, 0);
});

test('a lead at the top of the probe\u2019s range is a lower bound, not a reading', () => {
  // this probe runs from 5.00 V, so a lead on the 5 V rail reads full scale
  const five: ProbeHello = { ...HELLO, vrefMv: 5000 };
  const designed = ledBoard('red');
  const refs = refsOf(designed);
  const v = solved(ledBoard('1.8V'));
  const rec: Recording = { frames: hold([], [v.MID, v.VCC], 100, noise(), 5), hello: five };
  const f = only(characterise(designed, refs, { A0: 'mid', A1: 'vcc' }, rec).findings, 'junction');
  assert.equal(f.state, 'measured');
  assert.ok(f.notes.includes('The lead on VCC reads the top of the probe\u2019s range, so VCC is taken at its design 5.00 V.'), f.notes.join(' | '));
  const m = f.measured!;
  assert.ok(m.kind === 'junction' && Math.abs(m.vf - 1.8) <= m.plusMinus);

  // a 9 V supply behind the same lead: the rail is taken from the design, not from the clipped 5 V
  const nine = ledBoard('red', '9V', '470');
  const built = solved(ledBoard('1.8V', '9V', '470'));
  const hot: Recording = { frames: hold([], [built.MID, built.VCC], 100, noise(), 5), hello: five };
  const g = only(characterise(nine, refsOf(nine), { A0: 'mid', A1: 'vcc' }, hot).findings, 'junction').measured!;
  assert.ok(g.kind === 'junction' && Math.abs(g.points[0].amps - (9 - built.MID) / 470) < 2e-4, 'the current is worked out from 9 V');

  // a node with no design voltage to fall back on cannot be read at all
  const div = dividerBoard('10k', '10k');
  div.components![0] = part('v', 'generic', 'Bench supply');      // nothing says what this net should be
  const blind = only(characterise(div, refsOf(div), { A0: 'mid', A1: 'vcc' }, { frames: hold([], [2.5, 5], 100, noise(), 5), hello: five }).findings, 'divider');
  assert.equal(blind.state, 'no-data');
  assert.equal(blind.line, 'The lead on VCC reads the top of the probe\u2019s range (5.00 V): the net may be above what the probe can read.');
});

test('an edge that ends at the top of the range is not fitted; the falling edges still are', () => {
  // the pin drives the node to 5 V, and this probe runs from 4.80 V: the top of every rising edge is cut off
  const low: ProbeHello = { ...HELLO, vrefMv: 4800 };
  const designed = rcBoard('10k', '10µF');
  const rec = recordRc(0.082, 6);
  const clipped: Recording = { hello: low, frames: rec.frames.map((f) => ({ ...f, analog: f.analog.map((c) => Math.min(1023, Math.round(c * (VREF / 4.8)))) })) };
  const f = only(characterise(designed, refsOf(designed), { A2: 'vc' }, clipped).findings, 'rc');
  const m = f.measured!;
  if (m.kind !== 'rc') return assert.fail(f.line);
  assert.equal(m.edges, 3, 'the three falling edges');
  assert.ok(Math.abs(m.farads / 8.2e-6 - 1) < 0.04, `8.2 µF (${(m.farads * 1e6).toFixed(2)} µF)`);

  const rising: Recording = { hello: low, frames: clipped.frames.slice(0, 95) };
  const up = only(characterise(designed, refsOf(designed), { A2: 'vc' }, rising).findings, 'rc');
  assert.equal(up.state, 'no-data');
  assert.equal(up.line, 'VC only ever rises to the top of the probe\u2019s range (4.80 V), which cuts the end off each edge. Record a falling edge as well.');
});

// ── the inductor's winding: VCC ── R1 ── N ── L1 ── GND ──────────────────────

const coilBoard = (coil: CComp): Design => ({
  components: [part('v', 'generic', '5V'), part('g', 'ground', 'GND'), part('r1', 'resistor', 'R1', '100'), coil],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'n', name: 'N', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: coil.id, pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: coil.id, pinId: 'Pin2' }] },
  ],
});

test('an inductor at rest is read as its winding resistance; its inductance is not claimed', () => {
  const designed = coilBoard(part('l1', 'inductor', 'L1', '10mH'));
  const refs = refsOf(designed);
  const map: ProbeMap = { A0: 'n', A1: 'vcc' };
  assert.equal(only(characterise(designed, refs, map, null).findings, 'dcr').line, 'Ready. Record while a steady current flows through L1.');
  assert.equal(only(characterise(designed, refs, { A1: 'vcc' }, null).findings, 'dcr').line, 'Put an analog lead on N.');

  // on the board the coil's winding is 12 ohm: at rest it is exactly a 12 ohm resistor
  const v = solved(coilBoard(part('l1', 'resistor', 'L1', '12')));
  const f = only(characterise(designed, refs, map, { frames: hold([], [v.N, v.VCC], 100), hello: HELLO }).findings, 'dcr');
  assert.equal(f.state, 'measured');
  assert.equal(f.title, 'L1 winding resistance');
  const m = f.measured!;
  if (m.kind !== 'dcr') return assert.fail();
  assert.ok(Math.abs(m.ohms - 12) <= 12 * m.uncertainty, `12 Ω within its ± (${m.ohms.toFixed(2)} Ω ±${(m.uncertainty * 100).toFixed(0)} %)`);
  assert.ok(m.uncertainty > 0.05 && m.uncertainty < 0.12, 'the ± is the resistor\u2019s 5 % plus what the leads resolve');
  assert.ok(Math.abs(m.amps - 5 / 112) < 0.002);
  assert.match(f.line, /^1[12](\.\d+)? Ω, ±\d(\.\d)? %\. The simulation treats L1 as a plain wire at rest\.$/);
  assert.ok(f.notes.includes('The inductance itself settles far faster than 100 frames/s can follow, so a recording does not measure it. That takes a fast capture.'));
  assert.equal(f.apply, null);

  // a winding too small for the leads is given as an upper bound, not as a number
  const tiny = solved(coilBoard(part('l1', 'resistor', 'L1', '0.1')));
  const g = only(characterise(designed, refs, map, { frames: hold([], [tiny.N, tiny.VCC], 100), hello: HELLO }).findings, 'dcr');
  assert.equal(g.state, 'no-data');
  const bound = g.line.match(/^L1\u2019s winding drops too little to read at 50 mA: it is under (\d+(?:\.\d+)?) (m?)Ω\.$/);
  assert.ok(bound, g.line);
  const boundOhms = Number(bound![1]) * (bound![2] ? 1e-3 : 1);
  assert.ok(boundOhms > 0.1 && boundOhms < 2, `a true bound (${boundOhms} Ω against the real 0.1 Ω)`);
});

// ── the potentiometer: CW on VCC, CCW on GND, the wiper on the Uno's A0 ──────

const potBoard = (): Design => ({
  components: [part('v', 'generic', '5V'), part('g', 'ground', 'GND'), part('p1', 'potentiometer', 'RV1', '10k'), part('u', 'module', 'Arduino Uno')],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'p1', pinId: 'CW' }] },
    { id: 'w', name: 'WIPER', connections: [{ componentId: 'p1', pinId: 'Wiper' }, { componentId: 'u', pinId: 'A0' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'p1', pinId: 'CCW' }] },
  ],
});

test('a potentiometer\u2019s wiper is placed from the last steady reading, as the simulation\u2019s control counts it', () => {
  const designed = potBoard();
  const refs = refsOf(designed);
  const map: ProbeMap = { A0: 'w', A1: 'vcc' };
  // the solver, with its wiper control at a given position, is the board
  const wiperAt = (pos: number) => {
    const r = solveDc(designed, refs, { controls: [{ comp: 'p1', control: 'wiper', value: pos }] });
    assert.ok(r.ok);
    return r.ok ? r.nodes.find((n) => n.net === 'WIPER')!.volts : NaN;
  };
  assert.equal(only(characterise(designed, refs, map, null).findings, 'pot').line, 'Ready. Record with RV1\u2019s knob where you want it read.');

  // the knob is turned during the recording and comes to rest at 30 %
  const frames = hold([], [wiperAt(0.8), 5], 60);
  hold(frames, [wiperAt(0.3), 5], 60);
  const f = only(characterise(designed, refs, map, { frames, hello: HELLO }).findings, 'pot');
  assert.equal(f.state, 'measured');
  const m = f.measured!;
  if (m.kind !== 'pot') return assert.fail();
  assert.ok(Math.abs(m.position - 0.3) < 0.01, `30 % (${(m.position * 100).toFixed(1)} %)`);
  assert.equal(f.line, 'The wiper sits at 30 %, ±1 %, when the recording ends.');
  assert.deepEqual(f.control, { partId: 'p1', control: 'wiper', value: m.position, label: 'Set the simulation\u2019s wiper to 30 %' });
  assert.equal(f.apply, null, 'a position is not a model of the part');
  // setting the simulation's control to it reproduces the board
  assert.ok(Math.abs(wiperAt(m.position) - wiperAt(0.3)) < 0.03);

  // a recording that ends mid-turn has no last reading to go by
  const turning = hold([], [wiperAt(0.8), 5], 60);
  for (let i = 0; i < 10; i++) turning.push({ seq: turning.length, ms: turning.length * 10, analog: [i % 2 ? 900 : 100, counts(5), 0, 0, 0, 0], dmask: 0 });
  const t = only(characterise(designed, refs, map, { frames: turning, hello: HELLO }).findings, 'pot');
  assert.equal(t.state, 'no-data');
  assert.equal(t.line, 'The recording ended while the leads were still moving. Let RV1 rest for a moment before stopping.');

  // the simulated probe hands back the control's own setting: nothing to set
  assert.equal(only(characterise(designed, refs, map, { frames, hello: HELLO, simulated: true }).findings, 'pot').control, null);

  // a wiper that feeds a load is not the track's own ratio any more
  const loaded = potBoard();
  loaded.components!.push(part('r9', 'resistor', 'R9', '1k'));
  loaded.nets![1].connections.push({ componentId: 'r9', pinId: 'Pin1' });
  loaded.nets![2].connections.push({ componentId: 'r9', pinId: 'Pin2' });
  assert.equal(characterise(loaded, refsOf(loaded), map, null).findings.filter((x) => x.kind === 'pot').length, 0);
});

// ── the simulated probe, the measured-model field, the dataset ──────────────────────

test('a recording from the simulated probe is never offered as a model', () => {
  const designed = ledBoard('red');
  const rec = { ...recordLed([ledBoard('1.8V')]), simulated: true };
  const ch = characterise(designed, refsOf(designed), { A0: 'mid', A1: 'vcc' }, rec);
  assert.equal(ch.simulated, true);
  const f = only(ch.findings, 'junction');
  assert.equal(f.state, 'measured');
  assert.equal(f.apply, null);

  const rc = rcBoard('10k', '10µF');
  const step = only(characterise(rc, refsOf(rc), { A2: 'vc' }, { ...recordRc(0.0005, 4), simulated: true }).findings, 'rc');
  assert.equal(step.line, 'The simulated probe replays the solver\u2019s settled voltages, so it shows no charging curve. A capacitor can only be measured on a real board.');
});

test('only a simModel that is a usable measurement changes the solve', () => {
  const led = (simModel?: string) => part('d', 'led', 'LED1', 'red', simModel ? { simModel } : {});
  assert.equal(measuredValue(led('measured 1.81V')), '1.81V');
  assert.equal(measuredValue(led('Measured: 1.81 V')), '1.81 V');
  assert.equal(measuredValue(led(measuredModel('1.81V'))), '1.81V');
  assert.equal(measuredValue(led()), null);
  assert.equal(measuredValue(led('vendor/led-red.lib')), null, 'a model link is not a measurement');
  assert.equal(measuredValue(led('measured banana')), null);
  assert.equal(measuredValue(led('measured 40V')), null, 'not a forward voltage');
  assert.equal(measuredValue(part('c', 'capacitor', 'C1', '10µF', { simModel: 'measured 8.2µF' })), '8.2µF');
  assert.equal(measuredValue(part('c', 'capacitor', 'C1', '10µF', { simModel: 'measured -1µF' })), null);
  assert.equal(measuredValue(part('r', 'resistor', 'R1', '10k', { simModel: 'measured 9.87k' })), '9.87k');
  assert.equal(measuredValue(part('u', 'module', 'Arduino Uno', '', { simModel: 'measured 5V' })), null, 'a controller has nothing to measure this way');

  const plain = ledBoard('red');
  const linked = withMeasuredModel(plain, 'd1', 'vendor/led-red.lib');
  assert.equal(solved(linked).MID, solved(plain).MID);
  const r = solveDc(linked, refsOf(linked), {});
  assert.ok(r.ok && !r.warnings.some((w) => /measured/.test(w)));
  assert.ok(Math.abs(solved(withMeasuredModel(plain, 'd1', 'measured 1.8V')).MID - solved(ledBoard('1.8V')).MID) < 1e-9, 'a measured 1.8 V solves exactly as a 1.8 V part');
});

test('the dataset is a self-describing document of what was measured', () => {
  const designed = ledBoard('red');
  designed.components!.find((c) => c.id === 'd1')!.partNumber = 'LTL-307EE';
  const refs = refsOf(designed);
  const ch = characterise(designed, refs, { A0: 'mid', A1: 'vcc' }, recordLed(['3V', '4V', '5V'].map((s) => ledBoard('1.8V', s))));
  const text = datasetJson(ch, designed, refs, { board: 'Blinker', recordedAt: '2026-11-27T10:00:00.000Z', source: 'serial', hello: HELLO });
  assert.ok(text.endsWith('}\n'));
  const doc = JSON.parse(text);
  assert.equal(doc.format, 'zaplabs-characterisation/1');
  assert.equal(doc.board, 'Blinker');
  assert.equal(doc.recordedAt, '2026-11-27T10:00:00.000Z');
  assert.deepEqual(doc.probe, { firmware: 'zap-probe/1.0', source: 'serial', referenceVolts: 5.12, framesPerSecond: 100, adcBits: 10 });
  assert.deepEqual(doc.recording, { frames: 300, seconds: 3, operatingPoints: 3, movingShare: 0 });
  assert.equal(doc.warning, undefined);
  assert.equal(doc.measurements.length, 1);
  const m = doc.measurements[0];
  assert.equal(m.what, 'LED1 forward voltage');
  assert.deepEqual(m.parts[0], { ref: 'LED1', name: 'LED1', type: 'led', value: 'red', partNumber: 'LTL-307EE' });
  assert.equal(m.parts[1].ref, 'R1');
  assert.equal(m.kind, 'junction');
  assert.equal(m.points.length, 3);
  assert.ok(m.points.every((p: { volts: number; amps: number }) => String(p.volts).length <= 8 && p.amps > 0), 'numbers are rounded to six significant figures');
  assert.ok(Math.abs(m.vf - 1.8) < 0.02 && m.atAmps === 0.02 && m.modelVf === 2);
  assert.ok(Array.isArray(m.assumptions) && m.assumptions.length >= 2);
  assert.equal(typeof m.result, 'string');

  const sim = JSON.parse(datasetJson({ ...ch, simulated: true }, designed, refs, { board: 'Blinker', recordedAt: 'x', source: 'sim', hello: HELLO }));
  assert.match(sim.warning, /simulated probe/);

  const none = JSON.parse(datasetJson(characterise(designed, refs, {}, null), designed, refs, { board: 'B', recordedAt: 'x', source: 'serial', hello: HELLO }));
  assert.deepEqual(none.measurements, []);
});

test('values are written the way the solver reads them', () => {
  assert.equal(fmtEng(8.2e-6, 'F'), '8.2 µF');
  assert.equal(fmtEng(1e-5, 'F'), '10 µF');
  assert.equal(fmtEng(0.0000001, 'F'), '100 nF');
  assert.equal(fmtEng(0.02, 'A'), '20 mA');
  assert.equal(fmtEng(10000, 'Ω'), '10 kΩ');
  assert.equal(fmtEng(0.99996e-6, 'F'), '1 µF');
  assert.equal(fmtEng(4.7e-11, 'F'), '47 pF');
  for (const x of [8.2e-6, 1e-7, 4.7e-11, 0.00123, 2.2]) {
    assert.ok(Math.abs(parseValue(engValue(x, 'F')) / x - 1) < 1e-3, `${engValue(x, 'F')} parses back`);
  }
});
