// P10a solver tests: the nonlinear half — LEDs/diodes solve by Newton–Raphson
// on the Shockley equation (plan §4.2), switches conduct only when closed.
// Assertions are physical: KVL/KCL residuals and the junction equation at the
// solved point, plus the honest fault notes (overcurrent, reverse bias).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { solveDc, fmtV, fmtA, dioParams, dioCurrent } from '../src/canvas/solver.ts';

const refs = new Map<string, string>([['led1', 'D1'], ['d1', 'D1'], ['sw1', 'SW1'], ['v1', 'V1'], ['g1', 'GND']]);
const SUPPLY5 = { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 };
const GND = { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 };
const R = (id: string, value: string) => ({ id, type: 'resistor', name: id.toUpperCase(), value, x: 0, y: 0 });
const LED = (value: string) => ({ id: 'led1', type: 'led', name: 'LED', value, x: 0, y: 0 });

const voltsOf = (r: any, net: string): number => r.nodes.find((n: any) => n.net === net)?.volts;
const ampsOf = (r: any, ref: string): number => r.sources.find((s: any) => s.ref === ref)?.amps;
const devOf = (r: any, ref: string) => (r.devices || []).find((d: any) => d.ref === ref);

/** 5V ── R ── A ── LED(value) ── GND, anode/cathode pins labelled. */
const ledSeries = (ohms: string, ledValue = 'red'): Design => ({
  components: [SUPPLY5, GND, R('r1', ohms), LED(ledValue)],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
});

test('red LED + 330Ω + 5V: KVL, KCL and the junction equation all hold', () => {
  const r = solveDc(ledSeries('330'), refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const d = devOf(r, 'D1');
  assert.ok(d, 'D1 reported with a device current');
  assert.ok(Math.abs(voltsOf(r, 'VCC') - 5) < 1e-9, 'rail still clamps exactly');
  // KVL: 5 = I·R + Vd (independent reads: sources + node table + device table)
  assert.ok(Math.abs(5 - (d.amps * 330 + d.volts)) / 5 < 1e-9, `KVL residual ${5 - (d.amps * 330 + d.volts)}`);
  // KCL at the anode node: (5 − Va)/R = I
  const va = voltsOf(r, 'A');
  assert.ok(Math.abs((5 - va) / 330 - d.amps) / d.amps < 1e-9, 'KCL at the anode node');
  // Shockley: I = Is(e^{Vd/(nVt)} − 1) for the parameters the value implies
  const { p } = dioParams('led', 'red', '');
  assert.ok(Math.abs(dioCurrent(p, d.volts) - d.amps) / d.amps < 1e-6, 'junction equation holds at the solved point');
  // Nominal sanity: within 5 % of (Vs − Vf)/R (Vd sits just under 2.0 V at ~9 mA)
  assert.ok(Math.abs(d.amps - 3 / 330) / (3 / 330) < 0.05, `I = ${fmtA(d.amps)} ≈ 9.09 mA`);
  assert.ok(d.amps < 0.03 && !r.warnings.some((w) => /absolute max/.test(w)), 'no overcurrent warning in a proper design');
});

test('LED straight across the rail warns it would burn — with the honest number', () => {
  const d: Design = {
    components: [SUPPLY5, GND, LED('red')],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'led1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
    ],
  };
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const dev = devOf(r, 'D1');
  assert.ok(dev.amps > 1, `junction current astronomic (${fmtA(dev.amps)})`);
  assert.ok(r.warnings.some((w) => /D1 conducts .*absolute max/.test(w)), r.warnings.join(' | '));
});

test('blue LED reads its colour table: Vf ≈ 3.2 V, I ≈ (5−3.2)/165', () => {
  const r = solveDc(ledSeries('165', 'blue'), refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const d = devOf(r, 'D1');
  assert.ok(Math.abs(d.volts - 3.2) < 0.15, `Vf=${d.volts.toFixed(3)} V`);
  assert.ok(Math.abs(d.amps - 1.8 / 165) / (1.8 / 165) < 0.2, `I=${fmtA(d.amps)} ≈ 10.9 mA`);
});

test('reversed LED (anode to ground) is flagged, not solved as conducting', () => {
  const d = ledSeries('330');
  d.nets = d.nets!.map((n) => n.id === 'a'
    ? { ...n, connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Cathode' }] }
    : n.id === 'gnd'
      ? { ...n, connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Anode' }] }
      : n);
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const dev = devOf(r, 'D1');
  assert.ok(dev.volts <= -4.9, `reverse-biased (${dev.volts} V)`);
  assert.ok(Math.abs(dev.amps) < 1e-9, `leakage only (${fmtA(dev.amps)})`);
  assert.ok(r.warnings.some((w) => /reverse-biased/.test(w)), r.warnings.join(' | '));
});

test('plain diode defaults to silicon: Vd ≈ 0.7 V around 10 mA', () => {
  const d: Design = {
    components: [SUPPLY5, GND, R('r1', '430'), { id: 'd1', type: 'diode', name: '1N4148', x: 0, y: 0 }],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'd1', pinId: 'Cathode' }] },
    ],
  };
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const dev = devOf(r, 'D1');
  assert.ok(dev.volts > 0.6 && dev.volts < 0.8, `Vd=${dev.volts.toFixed(3)} V`);
  assert.ok(Math.abs(dev.amps - (5 - 0.7) / 430) / ((5 - 0.7) / 430) < 0.08, `I=${fmtA(dev.amps)}`);
  assert.ok(r.warnings.length === 0, `no fabricated warnings: ${r.warnings.join()}`);
});

test('junction parameters are honest: colour table, explicit volts, fallbacks', () => {
  assert.equal(dioParams('led', 'red', '').p.vf, 2.0);
  assert.equal(dioParams('led', 'blue', '').p.vf, 3.2);
  assert.equal(dioParams('led', '2.5V', '').p.vf, 2.5);
  assert.ok(dioParams('led', 'magenta', '').note, 'unknown colour says so');
  assert.ok(dioParams('led', 'rgb', '').note, 'RGB says it models the red die');
  assert.ok(dioParams('diode', undefined, 'BZX55C5V1 zener').note, 'zener says breakdown is unmodelled');
  const { p } = dioParams('led', 'red', '');
  assert.equal(p.n, 2, 'LED emission factor n = 2 (plan §4.2)');
  assert.ok(Math.abs(p.is - 0.02 / (Math.exp(2.0 / (2 * 0.02585)) - 1)) < 1e-30, 'Is derived from Vf@20 mA');
});

// ── Switches (P10a) ─────────────────────────────────────────────────────

/** 5V ── R ── SW ── GND — a switch in the only path. */
const switched = (value: string): Design => ({
  components: [SUPPLY5, GND, R('r1', '1k'), { id: 'sw1', type: 'button', name: 'Start Button', value, x: 0, y: 0 }],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'sw1', pinId: 'Pin2' }] },
  ],
});

test('a button open at rest is named in the floating-node failure, never guessed shut', () => {
  const r = solveDc(switched(''), refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'singular');
  assert.match(r.reason, /Start Button/);
  assert.match(r.reason, /open at rest/);
});

test('a button with value "closed" conducts like a jumper', () => {
  const r = solveDc(switched('closed'), refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(ampsOf(r, 'V1') - 5e-3) / 5e-3 < 0.01, `I = ${fmtA(ampsOf(r, 'V1'))} ≈ 5 mA`);
  // KVL: 5 mA through R1 (1 kΩ) drops the rail, so V(MID) = 5 − I·R1 ≈ 0 V —
  // the switch bridges MID to ground; "railed" here would break 5 = I·R1 + V(MID).
  assert.ok(Math.abs(voltsOf(r, 'MID')) < 1e-3, `V(MID)=${voltsOf(r, 'MID')} V ≈ 0 — R1 carries the full drop`);
});

test('an open switch parallel to a real path warns but does not block', () => {
  const d = switched('');
  d.components.push(R('r2', '1k'));
  (d.nets![1].connections as any[]).push({ componentId: 'r2', pinId: 'Pin1' });
  (d.nets![2].connections as any[]).push({ componentId: 'r2', pinId: 'Pin2' });
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(r.warnings.some((w) => /Start Button is open at rest/.test(w)), r.warnings.join(' | '));
  assert.ok(Math.abs(voltsOf(r, 'MID') - 2.5) / 2.5 < 1e-6, 'divider still exact through R2 (gmin-aware)');
});

test('determinism survives the Newton loop — identical inputs, identical bits', () => {
  const a = solveDc(ledSeries('330'), refs);
  const b = solveDc(ledSeries('330'), refs);
  assert.deepEqual(a, b);
});
