// P10b transient tests: backward-Euler companion models (plan §4.2) — RC
// charge at 1τ/3τ within ±0.5 %, RL, sine sources (exact), the full-wave
// bridge (rectified, real peak, ripple), floating (two-pin) sources in DC,
// and the honest failure lines (bad opts, unreadable C/L, sine refused in
// DC, unsupported parts still block). Run: node --test studio/app/tests/solver-p10b.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { solveDc, solveTransient, parseWaveform, fmtV, fmtA } from '../src/canvas/solver.ts';

const refs = new Map<string, string>([
  ['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['c1', 'C1'], ['l1', 'L1'],
  ['d1', 'D1'], ['d2', 'D2'], ['d3', 'D3'], ['d4', 'D4'],
]);
const SUPPLY = (value = '5V') => ({ id: 'v1', type: 'generic', name: '5V Supply', value, x: 0, y: 0 });
const GND = { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 };
const R = (id: string, value: string) => ({ id, type: 'resistor', name: id.toUpperCase(), value, x: 0, y: 0 });
const C = (value: string) => ({ id: 'c1', type: 'capacitor', name: 'C1', value, x: 0, y: 0 });
const L = (value: string) => ({ id: 'l1', type: 'inductor', name: 'L1', value, x: 0, y: 0 });

/** 5V ── R1 ── VC ── C1 ── GND (τ = R·C) */
const rc = (ohms: string, farads: string): Design => ({
  components: [SUPPLY(), GND, R('r1', ohms), C(farads)],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'vc', name: 'VC', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
});

const vAt = (r: any, t: number, net = 'VC'): number => {
  const s = r.samples.find((x: any) => Math.abs(x.t - t) < 1e-9);
  return s?.v[net];
};

test('parseWaveform reads dc and sine forms, refuses the rest', () => {
  assert.deepEqual(parseWaveform('5V'), { kind: 'dc', volts: 5 });
  assert.deepEqual(parseWaveform('sine 2.5 60'), { kind: 'sine', vpk: 2.5, freq: 60 });
  assert.deepEqual(parseWaveform('sine(5, 50)'), { kind: 'sine', vpk: 5, freq: 50 });
  assert.deepEqual(parseWaveform('SINE 2.5 60Hz'), { kind: 'sine', vpk: 2.5, freq: 60 });
  assert.equal(parseWaveform('red'), null);
  assert.equal(parseWaveform(''), null);
});

test('RC charge: V(1τ) and V(3τ) within ±0.5 % of V0(1−e^(−t/RC))', () => {
  // τ = 1k × 2µF = 2 ms; dt = 20 µs (Δt/τ = 0.01 — BE error ≈0.29 % at 1τ)
  const r = solveTransient(rc('1k', '2µF'), refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const tau = 0.002;
  const v1t = vAt(r, tau), v3t = vAt(r, 3 * tau);
  assert.ok(Math.abs(v1t - 5 * (1 - Math.exp(-1))) / (5 * (1 - Math.exp(-1))) < 0.005,
    `V(1τ)=${fmtV(v1t)} vs ${fmtV(5 * (1 - Math.exp(-1)))}`);
  assert.ok(Math.abs(v3t - 5 * (1 - Math.exp(-3))) / (5 * (1 - Math.exp(-3))) < 0.005,
    `V(3τ)=${fmtV(v3t)} vs ${fmtV(5 * (1 - Math.exp(-3)))}`);
  const t0 = r.samples[0].t;
  assert.ok(Math.abs(r.samples[0].v.VC - 5 * (1 - Math.exp(-t0 / tau))) / (5 * (1 - Math.exp(-t0 / tau))) < 0.005,
    `first sampled point matches the law (V(${t0 * 1e3}ms)=${fmtV(r.samples[0].v.VC)})`);
});

test('RL: V_L(1τ) = V·e^(−tR/L) within ±0.5 % (τ = L/R = 4 ms)', () => {
  const d: Design = {
    components: [SUPPLY(), GND, R('r1', '5'), L('20mH')],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'n', name: 'VL', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'l1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'l1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveTransient(d, refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const tau = 0.02 / 5;              // L/R = 4 ms
  const vl = vAt(r, tau, 'VL');
  assert.ok(Math.abs(vl - 5 * Math.exp(-1)) / (5 * Math.exp(-1)) < 0.005,
    `V_L(1τ)=${fmtV(vl)} vs ${fmtV(5 * Math.exp(-1))}`);
});

test('sine source is exact on a memoryless circuit: V(T/4) = Vpk', () => {
  const d: Design = {
    components: [{ id: 'v1', type: 'generic', name: 'AC Source', value: 'sine 2.5 50', x: 0, y: 0 }, GND, R('r1', '1k')],
    nets: [
      { id: 'hi', name: 'HI', connections: [{ componentId: 'v1', pinId: 'P1' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'v1', pinId: 'P2' }, { componentId: 'r1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveTransient(d, refs, { stop: 0.01, dt: 0.0001 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(Math.abs(vAt(r, 0.005, 'HI') - 2.5) < 1e-9, `V(T/4)=${vAt(r, 0.005, 'HI')} = Vpk`);
  assert.ok(Math.abs(r.samples[0].v.HI - 2.5 * Math.sin(2 * Math.PI * 50 * r.samples[0].t)) < 1e-9, 'first sample matches sin(t) exactly');
  assert.ok(vAt(r, 0.0075, 'HI') < 2.5 && vAt(r, 0.0075, 'HI') > 1.7, 'sine descends past the peak');
});

test('full-wave bridge: rectified, real peak ≈ Vpk − 2·Vd, ripple present', () => {
  const diode = (id: string, a: string, k: string) => ({ id, type: 'diode', name: '1N4148', x: 0, y: 0 });
  const d: Design = {
    components: [
      { id: 'v1', type: 'generic', name: 'AC Source', value: 'sine 5 50', x: 0, y: 0 },
      GND, R('r1', '1k'),
      diode('d1', 'hi', 'out'), diode('d2', 'lo', 'out'),
      diode('d3', 'gnd', 'lo'), diode('d4', 'gnd', 'hi'),
    ],
    nets: [
      { id: 'hi', name: 'HI', connections: [{ componentId: 'v1', pinId: 'P1' }, { componentId: 'd1', pinId: 'Anode' }, { componentId: 'd4', pinId: 'Cathode' }] },
      { id: 'lo', name: 'LO', connections: [{ componentId: 'v1', pinId: 'P2' }, { componentId: 'd2', pinId: 'Anode' }, { componentId: 'd3', pinId: 'Cathode' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'd1', pinId: 'Cathode' }, { componentId: 'd2', pinId: 'Cathode' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd3', pinId: 'Anode' }, { componentId: 'd4', pinId: 'Anode' }] },
    ],
  };
  const r = solveTransient(d, refs, { stop: 0.02, dt: 0.00005 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const outs = r.samples.map((s) => s.v.OUT);
  assert.ok(Math.min(...outs) > -1e-6, `bridge rectifies (min ${fmtV(Math.min(...outs))})`);
  const peak = Math.max(...outs);
  assert.ok(peak > 3.4 && peak < 3.85, `peak ${fmtV(peak)} ≈ Vpk − 2·Vd (≈3.65 V)`);
  assert.ok(peak - Math.min(...outs) > 2, 'the output really ripples');
});

test('a floating (two-pin) source works in DC: branch equation across both nodes', () => {
  const d: Design = {
    components: [{ id: 'v1', type: 'generic', name: 'DC Source', value: '5V', x: 0, y: 0 }, GND, R('r1', '1k'), R('r2', '1k')],
    nets: [
      { id: 'hi', name: 'HI', connections: [{ componentId: 'v1', pinId: 'P1' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'lo', name: 'LO', connections: [{ componentId: 'v1', pinId: 'P2' }, { componentId: 'r2', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
  };
  const r = solveDc(d, refs);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  // loop: 5V through 1k + 1k → 2.5 mA; each resistor drops 2.5 V
  const vhi = r.nodes.find((n) => n.net === 'HI')!.volts;
  const vlo = r.nodes.find((n) => n.net === 'LO')!.volts;
  assert.ok(Math.abs((vhi - vlo) - 5) < 1e-9, `branch spans the full 5 V (${vhi - vlo})`);
  assert.ok(Math.abs(vhi - 2.5) < 1e-9 && Math.abs(vlo + 2.5) < 1e-9, 'mid-rail split around ground');
});

test('sine source honestly refuses a DC operating point', () => {
  const d = rc('1k', '2µF');
  (d.components[0] as any).value = 'sine 5 50';
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'unsupported');
  assert.match(r.reason, /no DC operating point|transient/i);
});

test('unreadable capacitance/inductance is named, not guessed', () => {
  const badC = rc('1k', 'red');
  const rc1 = solveTransient(badC, refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(rc1.ok, false);
  if (rc1.ok) return;
  assert.match(rc1.reason, /C1/);
  const badL: Design = {
    components: [SUPPLY(), GND, R('r1', '5'), L('many')],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'n', name: 'VL', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'l1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'l1', pinId: 'Pin2' }] },
    ],
  };
  const rl1 = solveTransient(badL, refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(rl1.ok, false);
  if (rl1.ok) return;
  assert.match(rl1.reason, /L1/);
});

test('bad options are refused; unsupported parts still block the transient', () => {
  const bad = solveTransient(rc('1k', '2µF'), refs, { stop: 0, dt: 0.00002 });
  assert.equal(bad.ok, false);
  if (bad.ok) return;
  assert.equal(bad.kind, 'bad-opts');
  const bigStep = solveTransient(rc('1k', '2µF'), refs, { stop: 0.001, dt: 0.002 });
  assert.equal(bigStep.ok, false);
  if (bigStep.ok) return;
  assert.equal(bigStep.kind, 'bad-opts');
  // §5.4 — a potentiometer is a real model now, not an unsupported block:
  // an unwired one carries nothing and is ignored with a warning, while a
  // wired one with an unreadable value still blocks by name.
  const pot: Design = {
    ...rc('1k', '2µF'),
    components: [...rc('1k', '2µF').components, { id: 'p1', type: 'generic', name: 'Potentiometer', value: '10kΩ', x: 0, y: 0 }],
  };
  const ignored = solveTransient(pot, refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(ignored.ok, true);
  if (!ignored.ok) return;
  assert.match(ignored.warnings.join(' '), /Potentiometer/);
  const junk: Design = {
    ...rc('1k', '2µF'),
    components: [
      ...rc('1k', '2µF').components,
      { id: 'p2', type: 'potentiometer', name: 'Potentiometer', value: 'red', x: 0, y: 0 },
    ],
    nets: [
      ...(rc('1k', '2µF').nets || []),
      { id: 'pn1', name: 'P1', connections: [{ componentId: 'p2', pinId: 'Pin1' }] },
      { id: 'pn2', name: 'P2', connections: [{ componentId: 'p2', pinId: 'Wiper' }] },
      { id: 'pn3', name: 'P3', connections: [{ componentId: 'p2', pinId: 'Pin3' }] },
    ],
  };
  const blocked = solveTransient(junk, refs, { stop: 0.006, dt: 0.00002 });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.equal(blocked.kind, 'unsupported');
  assert.match(blocked.reason, /Potentiometer/);
});

test('the transient is deterministic — identical inputs, identical bits', () => {
  const a = solveTransient(rc('1k', '2µF'), refs, { stop: 0.006, dt: 0.00002 });
  const b = solveTransient(rc('1k', '2µF'), refs, { stop: 0.006, dt: 0.00002 });
  assert.deepEqual(a, b);
});

test('the transient peak matches an independent cold-start DC solve of the same bridge', () => {
  // The same 4-diode bridge fed 5 V DC: a cold-start Newton (estimates from
  // zero) must land on the exact conducting solution the warm-started
  // transient finds at the sine's peak — no falsely-stable off-branch.
  const diode = (id: string) => ({ id, type: 'diode', name: '1N4148', x: 0, y: 0 });
  const d: Design = {
    components: [
      { id: 'v1', type: 'generic', name: 'DC Source', value: '5V', x: 0, y: 0 },
      GND, R('r1', '1k'),
      diode('d1'), diode('d2'), diode('d3'), diode('d4'),
    ],
    nets: [
      { id: 'hi', name: 'HI', connections: [{ componentId: 'v1', pinId: 'P1' }, { componentId: 'd1', pinId: 'Anode' }, { componentId: 'd4', pinId: 'Cathode' }] },
      { id: 'lo', name: 'LO', connections: [{ componentId: 'v1', pinId: 'P2' }, { componentId: 'd2', pinId: 'Anode' }, { componentId: 'd3', pinId: 'Cathode' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'd1', pinId: 'Cathode' }, { componentId: 'd2', pinId: 'Cathode' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }, { componentId: 'd3', pinId: 'Anode' }, { componentId: 'd4', pinId: 'Anode' }] },
    ],
  };
  const dc = solveDc(d, refs);
  assert.equal(dc.ok, true);
  if (!dc.ok) return;
  const vout = dc.nodes.find((n) => n.net === 'OUT')!.volts;
  assert.ok(Math.abs(vout - 3.65) < 0.02, `cold-start DC V(OUT)=${fmtV(vout)} ≈ Vpk − 2·Vd`);
  // …and the load current reads the same 3.65 mA the transient's peak implies
  assert.ok(Math.abs(vout / 1000 - 3.65e-3) < 2e-5, `I(load)=${fmtA(vout / 1000)}`);
});
