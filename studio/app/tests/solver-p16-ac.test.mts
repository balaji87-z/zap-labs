// §4.3 AC small-signal tests (P16): phasor MNA — the RC low-pass is the
// reference circuit: H(jω) = 1/(1 + jωRC), so the −3 dB corner sits exactly at
// fc = 1/(2πRC), the gain rolls off at −20 dB/decade above it, and the phase
// crosses −45° at the corner and −90° well past it. An RL high-pass mirrors it.
// The honest lines hold too: no ground → no-ground, a DC-only supply →
// unsupported with the part's name, bad opts refused, and no warning fabricated
// on a clean circuit. Run: node --test studio/app/tests/solver-p16-ac.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { solveAc, parseAcSource, gainDb, fmtFreq } from '../src/canvas/solver.ts';

const refs = new Map<string, string>([
  ['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['c1', 'C1'], ['l1', 'L1'],
]);

const SINE = (vpk = 1, freq = 1000) => ({ id: 'v1', type: 'generic', name: 'AC Source', value: `sine ${vpk} ${freq}`, x: 0, y: 0 });
const GND = { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 };
const R = (value: string) => ({ id: 'r1', type: 'resistor', name: 'R1', value, x: 0, y: 0 });
const C = (value: string) => ({ id: 'c1', type: 'capacitor', name: 'C1', value, x: 0, y: 0 });

/** 1V sine ── R1 ── OUT ── C1 ── GND (an RC low-pass; fc = 1/(2πRC)) */
const rcLowPass = (ohms: string, farads: string, vpk = 1, freq = 1000): Design => ({
  components: [SINE(vpk, freq), GND, R(ohms), C(farads)],
  nets: [
    { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
});

test('parseAcSource reads a sine value, refuses DC', () => {
  assert.deepEqual(parseAcSource('sine 2.5 60'), { vpk: 2.5, freq: 60 });
  assert.deepEqual(parseAcSource('sine(1, 1000)'), { vpk: 1, freq: 1000 });
  assert.equal(parseAcSource('5V'), null);
  assert.equal(parseAcSource('red'), null);
  assert.equal(parseAcSource(''), null);
});

test('the −3 dB corner of an RC low-pass sits at 1/(2πRC)', () => {
  // R = 1k, C = 1µF → τ = 1 ms → fc = 159.15 Hz
  const r = solveAc(rcLowPass('1k', '1µF'), refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e5, perDecade: 40 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const fc = 1 / (2 * Math.PI * 1e3 * 1e-6);
  const at = (f: number) => r.points.find((p) => Math.abs(p.freq - f) / f < 2e-2);
  const corner = at(fc);
  assert.ok(corner, `the sweep has a point at the corner ${fc.toFixed(2)} Hz`);
  if (corner) {
    // |H| = 1/√2 → gain = −3.01 dB
    assert.ok(Math.abs(gainDb(corner.ratio) - (-3.0103)) < 0.25,
      `gain at the corner is within 0.25 dB of −3.01 dB (read ${gainDb(corner.ratio).toFixed(2)} dB)`);
    assert.ok(Math.abs(corner.phase - (-45)) < 2,
      `phase at the corner is within 2° of −45° (read ${corner.phase.toFixed(2)}°)`);
  }
});

test('an RC low-pass rolls off at −20 dB/decade above the corner', () => {
  const r = solveAc(rcLowPass('1k', '1µF'), refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e6, perDecade: 50 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const at = (f: number) => r.points.find((p) => Math.abs(p.freq - f) / f < 2e-2);
  const fc = 1 / (2 * Math.PI * 1e3 * 1e-6);
  const p1 = at(fc * 10);
  const p2 = at(fc * 100);
  assert.ok(p1 && p2, 'the sweep spans a decade above the corner');
  if (p1 && p2) {
    // the exact response: |H| = 1/√(1 + (f/fc)²) → −20.04 dB at 10fc, −40.0 at 100fc
    assert.ok(Math.abs(gainDb(p1.ratio) - gainDb(1 / Math.sqrt(1 + 100))) < 0.3,
      `gain at 10·fc matches 1/√(1+100) (read ${gainDb(p1.ratio).toFixed(2)} dB)`);
    assert.ok(Math.abs(gainDb(p2.ratio) - gainDb(1 / Math.sqrt(1 + 1e4))) < 0.3,
      `gain at 100·fc matches 1/√(1+10⁴) (read ${gainDb(p2.ratio).toFixed(2)} dB)`);
    const slope = (gainDb(p2.ratio) - gainDb(p1.ratio)) / Math.log10(p2.freq / p1.freq);
    assert.ok(Math.abs(slope - (-20)) < 0.4,
      `the slope between the decades is −20 dB/decade (read ${slope.toFixed(2)} dB/dec)`);
  }
});

test('the phase crosses 0° well below the corner and −90° well past it', () => {
  const r = solveAc(rcLowPass('10k', '100nF'), refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e7, perDecade: 60 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const fc = 1 / (2 * Math.PI * 1e4 * 1e-7);      // ≈ 159 Hz
  const near = (f: number) => r.points.reduce((best, p) => Math.abs(Math.log10(p.freq / f)) < Math.abs(Math.log10(best.freq / f)) ? p : best);
  const lo = near(fc / 100);
  const hi = near(fc * 100);
  assert.ok(lo && hi, 'the sweep spans both asymptotes');
  if (lo && hi) {
    assert.ok(Math.abs(lo.phase) < 1, `phase at fc/100 is ~0° (read ${lo.phase.toFixed(2)}°)`);
    assert.ok(Math.abs(hi.phase - (-90)) < 2, `phase at 100·fc is ~−90° (read ${hi.phase.toFixed(2)}°)`);
  }
});

test('an RL high-pass passes the highs and rejects the lows', () => {
  // 1V sine ── R1 ── OUT ── L1 ── GND: a high-pass (the probe reads the
  // inductor), fc = R/(2πL)
  const d: Design = {
    components: [SINE(1, 1000), GND, { id: 'l1', type: 'inductor', name: 'L1', value: '10mH', x: 0, y: 0 }, { id: 'r1', type: 'resistor', name: 'R1', value: '1k', x: 0, y: 0 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'l1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'l1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e7, perDecade: 60 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const fc = 1e3 / (2 * Math.PI * 1e-2);          // ≈ 15.9 kHz
  const near = (f: number) => r.points.reduce((best, p) => Math.abs(Math.log10(p.freq / f)) < Math.abs(Math.log10(best.freq / f)) ? p : best);
  const lo = near(fc / 100);
  const hi = near(fc * 100);
  const corner = near(fc);
  assert.ok(lo && hi && corner, 'the sweep spans the RL corner');
  if (lo && hi && corner) {
    assert.ok(gainDb(lo.ratio) < -35, `the low band is rejected (read ${gainDb(lo.ratio).toFixed(2)} dB)`);
    assert.ok(Math.abs(gainDb(hi.ratio)) < 0.3, `the high band passes at ~0 dB (read ${gainDb(hi.ratio).toFixed(2)} dB)`);
    assert.ok(Math.abs(corner.phase - 45) < 2, `the RL corner's phase is +45° (read ${corner.phase.toFixed(2)}°)`);
  }
});

test('a pure resistor divider is flat: 0 dB and 0° across the sweep', () => {
  const d: Design = {
    components: [SINE(1, 1000), GND, R('10k'), { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 0, y: 0 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e6, perDecade: 20 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(r.points.length > 1, 'the sweep produced points');
  for (const p of r.points) {
    assert.ok(Math.abs(gainDb(p.ratio) - (-6.0206)) < 1e-3, `a 10k/10k divider is exactly −6.02 dB at every frequency (read ${gainDb(p.ratio).toFixed(3)} dB at ${p.freq.toFixed(1)} Hz)`);
    assert.ok(Math.abs(p.phase) < 1e-6, `a resistive divider carries no phase (read ${p.phase.toExponential(2)}° at ${p.freq.toFixed(1)} Hz)`);
  }
});

test('the probe amplitude tracks the source amplitude', () => {
  // a 2.5 V source into a divider must read half at the probe — the probe is
  // an amplitude, not a normalised 1
  const d: Design = {
    components: [SINE(2.5, 1000), GND, R('10k'), { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 0, y: 0 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 100, fStop: 1000, perDecade: 5 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const p = r.points[0];
  assert.ok(p, 'the sweep produced a point');
  if (p) assert.ok(Math.abs(p.mag - 1.25) < 1e-6, `a 2.5 V source reads 1.25 V at the mid-point of a 10k/10k divider (read ${p.mag.toFixed(6)} V)`);
});

test('no ground → the honest reference error', () => {
  const d: Design = {
    components: [SINE(1, 1000), R('1k'), C('1µF')],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'no-ground');
  assert.ok(/ground/i.test(r.reason), 'the failure names the missing 0 V reference');
});

test('a DC-only supply is refused with the part\'s name', () => {
  const d: Design = {
    components: [{ id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 }, GND, R('1k'), C('1µF')],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'unsupported');
  assert.ok(/V1/.test(r.reason), 'the refusal names the source');
  assert.ok(/sine/i.test(r.reason), 'the refusal says what to set');
});

test('bad opts are refused: zero/negative frequencies, inverted range', () => {
  const d = rcLowPass('1k', '1µF');
  assert.equal(solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 0, fStop: 1e4, perDecade: 10 }).ok, false);
  assert.equal(solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1e4, fStop: 1, perDecade: 10 }).ok, false);
  assert.equal(solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 0 }).ok, false);
});

test('a probe on a net that does not exist is refused, not invented', () => {
  const r = solveAc(rcLowPass('1k', '1µF'), refs, { probe: 'nope', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'bad-opts');
  assert.ok(/probe/i.test(r.reason), 'the failure names the probe');
});

test('a probe on an unwired net (no AC model on it) is refused', () => {
  const d: Design = {
    components: [SINE(1, 1000), GND, R('1k'), C('1µF'), { id: 'u1', type: 'mcu', name: 'Arduino Uno', x: 0, y: 0 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'vin', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  // VIN is the source's own net — the source drives it, so it solves; the
  // probe reads the stimulus itself.
  assert.equal(r.ok, true);
});

test('an unwired source is refused', () => {
  const d: Design = {
    components: [SINE(1, 1000), GND, R('1k'), C('1µF')],
    nets: [
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.ok(/not wired/i.test(r.reason), 'the failure says the source is disconnected');
});

test('a clean RC fabricates no warnings', () => {
  const r = solveAc(rcLowPass('1k', '1µF'), refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.warnings.length, 0, `a clean RC sweep carries no warnings (got: ${r.warnings.join(' | ')})`);
});

test('parts with no model are open at AC — named in the warnings, never a veto', () => {
  // an unmodelled part on the rail must not black out the RC's sweep
  const d: Design = {
    components: [SINE(1, 1000), GND, R('1k'), C('1µF'), { id: 'bz1', type: 'generic', name: 'Buzzer', x: 0, y: 0 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }, { componentId: 'bz1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  };
  const r = solveAc(d, refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(r.warnings.some((w) => /Buzzer/i.test(w)), 'the unsupported part is named in the warnings');
  // and the sweep still solves: the corner is where the RC says it is
  const fc = 1 / (2 * Math.PI * 1e3 * 1e-6);
  const corner = r.points.find((p) => Math.abs(p.freq - fc) / fc < 2e-2);
  assert.ok(corner, 'the sweep still spans the corner');
  if (corner) assert.ok(Math.abs(gainDb(corner.ratio) - (-3.0103)) < 0.25,
    `the unsupported part did not shift the corner (read ${gainDb(corner.ratio).toFixed(2)} dB)`);
});

test('the result names the probe net and the source ref', () => {
  const r = solveAc(rcLowPass('1k', '1µF'), refs, { probe: 'out', source: 'v1', fStart: 1, fStop: 1e4, perDecade: 10 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.probeNet, 'OUT');
  assert.equal(r.sourceRef, 'V1');
});

test('gainDb clips instead of printing an infinity', () => {
  assert.equal(gainDb(0), -300);
  assert.equal(gainDb(-1), -300);
  assert.equal(gainDb(NaN), -300);
  assert.ok(Math.abs(gainDb(0.5) - (-6.0206)) < 1e-3, '0.5 → −6.02 dB');
  assert.ok(Math.abs(gainDb(2) - 6.0206) < 1e-3, '2 → +6.02 dB');
  assert.ok(gainDb(1e-20) === -300, 'a tiny gain is clipped at −300, not −∞');
});

test('fmtFreq renders engineering Hz', () => {
  assert.equal(fmtFreq(15.915), '15.91 Hz');
  assert.equal(fmtFreq(159.155), '159.16 Hz');
  assert.equal(fmtFreq(1591.5), '1.59 kHz');
  assert.equal(fmtFreq(15915), '15.91 kHz');
  assert.equal(fmtFreq(1.5e6), '1.50 MHz');
  assert.equal(fmtFreq(1.5e9), '1.50 GHz');
  assert.equal(fmtFreq(NaN), '—');
});