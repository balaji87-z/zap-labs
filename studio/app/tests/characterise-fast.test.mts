// P13 — fast capture: a capacitor's ESR (and its capacitance, from the same
// edge) and an inductor's inductance, read from one lead sampled at the
// probe's full converter speed while the probe itself drives the edge.
//
// The "board" here is a circuit with as-built values that differ from the
// design. It is integrated step by step (Runge-Kutta, far finer than the
// sample spacing) rather than with the closed-form curves the analysis fits,
// with a probe pin whose resistance differs high and low, and it is sampled
// where the firmware samples: every 14 µs (71 428 samples a second, the
// ATmega328P's 1 MHz converter clock), each reading 10 bits with a count of
// noise. The analysis must recover the as-built values inside the
// uncertainty it states itself, and must refuse what the capture cannot show.
// No real probe has been connected: these captures are computed.
// Run: node --test studio/app/tests/characterise-fast.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  characterise, datasetJson, withMeasuredModel, FAST_DEFAULT_CAPS, EDGE_LEAD_S, PIN_OHMS,
} from '../src/canvas/characterise.ts';
import type { FastCapture, FastInput, Finding } from '../src/canvas/characterise.ts';
import { solveTransient, measuredValue, parseValue } from '../src/canvas/solver.ts';
import { bomGroups } from '../src/canvas/bom.ts';
import type { Burst, BurstRequest, ProbeHello, ProbeMap } from '../src/canvas/probe.ts';
import type { CComp, Design } from '../src/canvas/model.ts';

const CAPS = FAST_DEFAULT_CAPS;
const HELLO: ProbeHello = { proto: 1, firmware: 'zap-probe/1.1', vrefMv: 5000, hz: 100, adcBits: 10, burst: CAPS };

// ── the bench: a circuit on the probe's pins ──────────────────────────────────────────

type Circuit =
  | { kind: 'rc'; ohms: number; farads: number; esr: number }      // pin ── R ── node ── C with ESR ── ground
  | { kind: 'rl'; ohms: number; henries: number; dcr: number };    // pin ── L with winding ── node ── R ── ground

interface Bench {
  pinHigh?: number;      // the pin's resistance sourcing, ohms
  pinLow?: number;       // and sinking
  edgeLead?: number;     // seconds from the pin moving to the next sample being taken
  offset?: number;       // the converter's offset error, counts
  seed?: number;
  rate?: number;         // the true sample rate
}

// a repeatable ±1 count of converter noise
function noise(seed = 7) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s % 3) - 1; };
}

/** What the probe captures from `c` when it carries out `req`. */
function capture(c: Circuit, req: BurstRequest, b: Bench = {}): Burst {
  const vref = HELLO.vrefMv / 1000;
  const rh = b.pinHigh ?? 28;
  const rl = b.pinLow ?? 22;
  const lead = b.edgeLead ?? 1.8e-6;
  const jitter = noise(b.seed);
  const ts = 1 / (b.rate ?? 1e6 / 14);
  let u: number = req.idle;                          // what the pin drives: 0 or 1
  // the capacitor's volts or the inductor's amps, settled at the idle level
  let x = !req.idle ? 0 : c.kind === 'rc' ? vref : vref / (c.ohms + rh + c.dcr);
  const pin = () => (u ? rh : rl);
  const slope = (v: number) => (c.kind === 'rc'
    ? (u * vref - v) / ((c.ohms + pin() + c.esr) * c.farads)
    : (u * vref - v * (c.ohms + pin() + c.dcr)) / c.henries);
  const node = () => (c.kind === 'rc' ? x + ((u * vref - x) * c.esr) / (c.ohms + pin() + c.esr) : x * c.ohms);
  let t = -req.leadUs * 1e-6 - lead;
  const run = (to: number) => {
    while (t < to - 1e-12) {
      const tau = c.kind === 'rc' ? (c.ohms + pin() + c.esr) * c.farads : c.henries / (c.ohms + pin() + c.dcr);
      const dt = Math.min(to - t, tau / 400);
      const k1 = slope(x); const k2 = slope(x + 0.5 * dt * k1); const k3 = slope(x + 0.5 * dt * k2); const k4 = slope(x + dt * k3);
      x += (dt / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      t += dt;
    }
  };
  if (req.pin) u = req.first;
  const flips = req.pin !== 0 && req.flipAt >= 1 && req.flipAt < req.samples;
  const data: number[] = [];
  for (let k = 0; k < req.samples; k++) {
    if (flips && k === req.flipAt) { run(k * ts - lead); u = req.first ? 0 : 1; }
    run(k * ts);
    data.push(Math.max(0, Math.min(1023, Math.floor((node() / vref) * 1024 + (b.offset ?? 0)) + jitter())));
  }
  return {
    id: req.id, status: 0, channel: req.channel, samples: req.samples, pin: req.pin, idle: req.idle, first: req.first,
    flipAt: req.flipAt, elapsedUs: Math.round(req.samples * ts * 1e6), bits: 10, data,
  };
}

// ── the boards, as designed ───────────────────────────────────────────────────────

const part = (id: string, type: string, name: string, value?: string, more: Partial<CComp> = {}): CComp =>
  ({ id, type, name, value, x: 0, y: 0, ...more });
const refsOf = (d: Design) => new Map((d.components || []).map((c) => [c.id, c.name]));

// DRV ── R1 ── VC ── C1 ── GND, with an Uno whose D8 is on DRV and A2 on VC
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
const RC_MAP: ProbeMap = { A2: 'vc', D8: 'drv' };

// DRV ── L1 ── N ── R1 ── GND
const coilBoard = (ohms: string, henries: string, more: Partial<CComp> = {}): Design => ({
  components: [part('g', 'ground', 'GND'), part('r1', 'resistor', 'R1', ohms), part('l1', 'inductor', 'L1', henries, more)],
  nets: [
    { id: 'drv', name: 'DRV', connections: [{ componentId: 'l1', pinId: 'Pin1' }] },
    { id: 'n', name: 'N', connections: [{ componentId: 'l1', pinId: 'Pin2' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'r1', pinId: 'Pin2' }] },
  ],
});
const COIL_MAP: ProbeMap = { A0: 'n', D7: 'drv' };

const only = (fs: Finding[], kind: string) => {
  const hit = fs.filter((f) => f.kind === kind);
  assert.equal(hit.length, 1, `one ${kind} finding (got ${fs.map((f) => f.key).join(', ') || 'none'})`);
  return hit[0];
};
const fastOf = (captures: FastInput['captures'] = {}): FastInput => ({ caps: CAPS, captures });

/** The finding before any capture, and the request its plan makes. */
function planned(design: Design, map: ProbeMap, kind: 'esr' | 'inductance') {
  const finding = only(characterise(design, refsOf(design), map, null, fastOf()).findings, kind);
  assert.ok(finding.fast, `${kind} can be captured: ${finding.line}`);
  const p = finding.fast!;
  const request: BurstRequest = { id: 1, channel: p.channel, samples: p.samples, pin: p.pin, idle: p.idle, first: p.first, restMs: p.restMs, leadUs: p.leadUs, flipAt: p.flipAt };
  return { finding, request };
}
const held = (burst: Burst, request: BurstRequest, more: Partial<FastCapture> = {}): FastCapture =>
  ({ burst, request, caps: CAPS, vrefMv: HELLO.vrefMv, ...more });

/** Plans a capture on `design`, makes it on `built`, and reads it. */
function run(design: Design, map: ProbeMap, kind: 'esr' | 'inductance', built: Circuit, bench: Bench = {}, more: Partial<FastCapture> = {}) {
  const { finding, request } = planned(design, map, kind);
  const burst = capture(built, request, bench);
  const f = only(characterise(design, refsOf(design), map, null, fastOf({ [finding.key]: held(burst, request, more) })).findings, kind);
  return { f, burst, request, plan: finding.fast! };
}

// ── ESR, and the capacitance beside it ─────────────────────────────────────────────

test('a capacitor that can be fast-captured says so, with the request it would make and what the probe will drive', () => {
  const designed = rcBoard('220', '10µF');
  const f = only(characterise(designed, refsOf(designed), RC_MAP, null, fastOf()).findings, 'esr');
  assert.equal(f.title, 'C1 ESR');
  assert.equal(f.key, 'esr:c1');
  assert.deepEqual(f.partIds, ['c1', 'r1']);
  assert.equal(f.state, 'ready');
  assert.match(f.line, /^Ready for a fast capture through R1: an ESR above about \d{3} mΩ will show\.$/);
  const p = f.fast!;
  assert.deepEqual({ channel: p.channel, lead: p.lead, pin: p.pin, drive: p.drive, driveNet: p.driveNet }, { channel: 2, lead: 'A2', pin: 8, drive: 'D8', driveNet: 'DRV' });
  assert.deepEqual({ idle: p.idle, first: p.first, leadUs: p.leadUs }, { idle: 0, first: 1, leadUs: 0 }, 'low to discharge, high to charge, low again');
  // (220 + 25) Ω × 10 µF = 2.45 ms; switched back after 0.7 of that: about half charged
  assert.ok(Math.abs(p.flipAt * 14e-6 - 0.7 * 2.45e-3) < 20e-6, `the drive is switched back after ${(p.flipAt * 14e-3).toFixed(2)} ms`);
  assert.ok(p.samples <= CAPS.maxSamples && p.samples > p.flipAt + 48);
  assert.ok(p.restMs >= 5 * 2.45, 'the capacitor is given five time constants to discharge first');
  assert.ok(p.seconds > 2 * p.restMs / 1000 && p.seconds < 1);
  assert.equal(p.warning, 'The probe will drive DRV from lead D8: 0 V for 20 ms, the probe\u2019s supply for 1.71 ms, then 0 V again. Nothing else may drive DRV meanwhile: Arduino Uno.D8 must be an input, or the board\u2019s controller unpowered.');
  assert.deepEqual(p.model, { kind: 'rc', ohms: 220, farads: parseValue('10µF') });
  assert.equal(f.measured, null);
  assert.equal(f.apply, null);

  // without capabilities from a probe the plan is for firmware 1.1 on a 16 MHz board
  const unasked = only(characterise(designed, refsOf(designed), RC_MAP, null).findings, 'esr');
  assert.deepEqual(unasked.fast, p);
  // a probe that holds fewer samples at half the rate gets a different plan
  const slow = only(characterise(designed, refsOf(designed), RC_MAP, null, { caps: { maxSamples: 200, rate: 35714, bits: 10 }, captures: {} }).findings, 'esr');
  assert.ok(slow.fast!.samples <= 200 && Math.abs(slow.fast!.flipAt * 28e-6 - 0.7 * 2.45e-3) < 40e-6);
});

test('the ESR and the capacitance are read from one captured edge, each inside its own stated uncertainty', () => {
  const designed = rcBoard('220', '10µF');
  // as built: an 8.2 µF part with 2.2 Ω of ESR behind a resistor that is really 224 Ω
  const { f, burst, plan } = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 224, farads: 8.2e-6, esr: 2.2 });
  assert.equal(f.state, 'measured', f.line);
  const m = f.measured!;
  if (m.kind !== 'esr') return assert.fail();
  assert.ok(m.ohms !== null && Math.abs(m.ohms - 2.2) <= m.plusMinus, `2.2 Ω inside the stated ±: ${m.ohms?.toFixed(2)} ±${m.plusMinus.toFixed(2)} Ω`);
  assert.ok(m.plusMinus > 0.4 && m.plusMinus < 1.2, `a ± that is neither flattering nor useless (${m.plusMinus.toFixed(2)} Ω)`);
  assert.equal(m.under, null);
  // 2.2 Ω of 248 Ω is 0.9 % of the swing: about nine counts
  assert.ok(Math.abs(m.stepCounts - 9) < 2 && Math.abs(m.stepVolts - 0.044) < 0.01, `a ${(m.stepVolts * 1000).toFixed(0)} mV jump, ${m.stepCounts.toFixed(1)} counts`);
  assert.ok(m.stepUncertaintyCounts > 1.5 && m.stepUncertaintyCounts < 4);
  assert.equal(m.seriesOhms, 220 + PIN_OHMS, 'the pin\u2019s own resistance is counted with R1');
  assert.ok(m.farads !== null && Math.abs(m.farads / 8.2e-6 - 1) <= m.faradsUncertainty, `8.2 µF inside its ±: ${((m.farads || 0) * 1e6).toFixed(2)} µF ±${(m.faradsUncertainty * 100).toFixed(0)} %`);
  assert.ok(m.faradsUncertainty > 0.1 && m.faradsUncertainty < 0.2, 'the capacitance carries R1\u2019s 5 % and the pin\u2019s 20 Ω in 245');
  assert.equal(m.designFarads, parseValue('10µF'));
  assert.equal(m.within, true, '18 % low is inside ±20 % once the measurement\u2019s own ± is allowed for');
  assert.ok(Math.abs(m.samplesPerSecond - 1e6 / 14) < 20, 'timed by the capture\u2019s own length');

  assert.match(f.line, /^2\.\d+ Ω, ±\d{3} mΩ\. The same edge gives [78]\.\d+ µF ±1\d %: 1\d %? low against the 10 µF designed, inside its ±20 %\.$/);
  assert.match(f.notes[0], /^VC jumped 4\d(\.\d)? mV \(\d(\.\d)? counts\) when DRV was switched, good to ±\d\.\d counts: 1\.0 count of converter error, \d\.\d for the 2 µs the edge\u2019s timing is known to, \d\.\d from the fit\.$/);
  assert.ok(f.notes.includes('The jump is the ESR\u2019s share of R1 (220 Ω ±5.0 %) plus the probe pin\u2019s own resistance, taken as 25 Ω give or take 20.'));
  assert.ok(f.notes.some((n) => /^Sampled at 71,42\d samples a second by the probe\u2019s own timer, 10 bits\. At that speed the converter\u2019s absolute accuracy is 4\.5 counts \(2 at the stream\u2019s speed\)/.test(n)));
  assert.ok(f.notes.some((n) => /nearer a 10 kHz to 100 kHz figure than a 120 Hz one/.test(n)));
  assert.ok(f.notes.includes('Takes Arduino Uno.A2 on VC to be an input that draws no current.'));
  assert.ok(f.notes.includes('The simulation models C1 as a capacitance with no ESR, so the ESR is kept in the dataset and the part library and is not used by the simulation.'));

  // the capacitance is offered to the simulation; the ESR has nowhere to go
  assert.ok(f.apply && f.apply.partId === 'c1' && /^measured [78]\.\d+µF$/.test(f.apply.model) && /^Use [78]\.\d+ µF$/.test(f.apply.label));
  assert.equal(f.fast?.flipAt, plan.flipAt, 'and the capture can be made again');

  // the plot: every reading, the fitted curve where it was fitted, the two edges
  const tr = f.trace!;
  assert.equal(tr.volts.length, burst.data.length);
  assert.equal(tr.top, 5);
  assert.equal(tr.edges.length, 2);
  assert.ok(Math.abs(tr.edges[1]) < 1e-12 && Math.abs(tr.edges[0] + plan.flipAt * 14e-6) < 1e-6, 'the drive went high at the start and low at t = 0');
  assert.ok(Math.abs(tr.seconds[plan.flipAt] - EDGE_LEAD_S) < 1e-9, 'the sample after the edge is taken 2 µs after it');
  assert.equal(tr.fit[plan.flipAt], null, 'which is not fitted: the node is still arriving');
  const fitted = tr.fit.map((v, i) => (v === null ? null : Math.abs(v - tr.volts[i]))).filter((v): v is number => v !== null);
  assert.ok(fitted.length > 200 && Math.max(...fitted) < 0.03, `the curve lies on the readings (worst ${(Math.max(...fitted) * 1000).toFixed(0)} mV)`);
});

test('the measured capacitance is what the simulation then uses; the value and the BOM stay as designed', () => {
  const designed = rcBoard('220', '10µF');
  const { f, burst, request } = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 224, farads: 8.2e-6, esr: 2.2 });
  const adopted = withMeasuredModel(designed, f.apply!.partId, f.apply!.model);
  const cap = adopted.components!.find((c) => c.id === 'c1')!;
  assert.equal(cap.value, '10µF');
  assert.match(measuredValue(cap) || '', /^[78]\.\d+µF$/);
  assert.deepEqual(bomGroups(adopted, refsOf(adopted)).map((g) => g.value), bomGroups(designed, refsOf(designed)).map((g) => g.value));

  // 5V ── R1 ── VC ── C1: after 1.8 ms the node is where an 8.2 µF part puts it, not a 10 µF one
  const powered = (d: Design): Design => ({
    components: [...d.components!.filter((c) => c.id !== 'u'), part('v', 'generic', '5V')],
    nets: d.nets!.map((n) => (n.id === 'drv' ? { ...n, connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] } : { ...n, connections: n.connections.filter((c) => c.componentId !== 'u') })),
  });
  const at = (d: Design) => {
    const r = solveTransient(powered(d), refsOf(powered(d)), { stop: 0.0018, dt: 0.00001 });
    assert.ok(r.ok, r.ok ? '' : r.reason);
    return r.ok ? { volts: r.samples[r.samples.length - 1].v.VC, warnings: r.warnings } : { volts: NaN, warnings: [] };
  };
  const as = (farads: number) => 5 * (1 - Math.exp(-0.0018 / (220 * farads)));
  const a = at(adopted);
  assert.ok(Math.abs(a.volts - as(8.2e-6)) < 0.12, `with the measured model the simulation is at ${a.volts.toFixed(2)} V, the 8.2 µF board at ${as(8.2e-6).toFixed(2)} V`);
  assert.ok(Math.abs(at(designed).volts - as(1e-5)) < 0.03 && as(8.2e-6) - as(1e-5) > 0.25, 'as designed it was a quarter of a volt off');
  assert.ok(a.warnings.some((w) => /^C1 is modelled as measured on the board \([78]\.\d+µF\)/.test(w)));

  // the same capture against the adopted design: nothing left to adopt
  const again = only(characterise(adopted, refsOf(adopted), RC_MAP, null, fastOf({ 'esr:c1': held(burst, request) })).findings, 'esr');
  assert.equal(again.apply, null);
  assert.equal(again.inUse, true);
  assert.match(again.line, /The simulation uses [78]\.\d+ µF, as measured\.$/);
});

test('1 Ω behind 220 Ω is a jump of four counts: it is reported with the ± that gives, and half that is refused', () => {
  const designed = rcBoard('220', '10µF');
  // 5 V × 1 Ω / 246 Ω = 20 mV: 4.2 counts of 4.9 mV
  const one = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 220, farads: 1e-5, esr: 1 }).f;
  const m = one.measured!;
  if (m.kind !== 'esr') return assert.fail();
  assert.ok(Math.abs(m.stepCounts - 4.2) < 1.2, `${m.stepCounts.toFixed(1)} counts`);
  assert.ok(m.ohms !== null && Math.abs(m.ohms - 1) <= m.plusMinus, `1 Ω inside ${m.ohms?.toFixed(2)} ±${m.plusMinus.toFixed(2)} Ω`);
  assert.ok(m.plusMinus > 0.5 && m.plusMinus < m.ohms!, `±${m.plusMinus.toFixed(2)} Ω: most of the value, and said so`);
  assert.match(one.line, /^(1\.\d+|\d{3} m)\s?Ω, ±\d{3} mΩ\./);

  // 0.4 Ω is 1.7 counts against an uncertainty of about 2.5: not a reading
  const small = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 220, farads: 1e-5, esr: 0.4 }).f;
  assert.equal(small.state, 'measured', 'the capture still gives the capacitance');
  const s = small.measured!;
  if (s.kind !== 'esr') return assert.fail();
  assert.equal(s.ohms, null, 'no number is given for the ESR');
  assert.ok(s.under !== null && s.under > 0.4 && s.under < 1.5, `only a bound, and a true one: under ${s.under?.toFixed(2)} Ω`);
  assert.ok(s.stepUncertaintyCounts > Math.abs(s.stepCounts), 'because the jump does not stand clear of its own uncertainty');
  assert.match(small.line, /^Too small to read through R1: under (1(\.\d)?|\d{3} m)\s?Ω\. The same edge gives (9\.\d+|10(\.\d)?) µF ±1\d %: /);
  assert.match(small.notes[0], /^The jump on VC when DRV was switched was \d+(\.\d+)? mV \(\d\.\d counts?\), and the capture is good to ±\d\.\d counts: .* A jump that does not stand clear of that is not a reading\. A smaller series resistor makes the jump larger: through 175 Ω, the least the probe can drive, an ESR above about \d{3} mΩ would show\.$/);
  assert.ok(s.farads !== null && Math.abs(s.farads / 1e-5 - 1) <= s.faradsUncertainty);

  // through 1 kΩ the same 1 Ω is one count: refused, and the way out is named
  const big = rcBoard('1k', '10µF');
  const through = run(big, RC_MAP, 'esr', { kind: 'rc', ohms: 1000, farads: 1e-5, esr: 1 }).f.measured!;
  assert.ok(through.kind === 'esr' && through.ohms === null && through.under! > 1 && through.under! < 4);

  // at the least resistance the probe can drive there is no smaller resistor to suggest
  const least = rcBoard('180', '10µF');
  const floor = run(least, RC_MAP, 'esr', { kind: 'rc', ohms: 180, farads: 1e-5, esr: 0.2 }).f;
  assert.ok(floor.notes[0].endsWith('R1 is already about the least the probe can drive, so this probe cannot read an ESR that small.'), floor.notes[0]);
});

test('whatever the part, the bench and the converter\u2019s errors: a number is inside its ±, and a refusal is a true bound', () => {
  const benches: Bench[] = [
    {},
    { pinHigh: 40, pinLow: 45, edgeLead: 2.6e-6, offset: 3, seed: 11 },      // the datasheet's worst pin, a late sample, a converter that reads high
    { pinHigh: 15, pinLow: 12, edgeLead: 1.0e-6, offset: -3, seed: 23 },     // a strong pin, an early sample, one that reads low
  ];
  let numbers = 0; let bounds = 0; let capacitances = 0;
  for (const [r, ohms] of [['220', 220], ['470', 470], ['1k', 1000], ['10k', 10000]] as Array<[string, number]>) {
    for (const [cText, farads] of [['1µF', 1e-6], ['10µF', 1e-5], ['100µF', 1e-4]] as Array<[string, number]>) {
      const designed = rcBoard(r, cText);
      const before = only(characterise(designed, refsOf(designed), RC_MAP, null, fastOf()).findings, 'esr');
      if (!before.fast) { assert.equal(before.state, 'unmeasurable'); continue; }
      for (const esr of [0, 0.2, 0.5, 1, 2, 5, 20]) {
        for (const bench of benches) {
          // as built: the resistor 3 % high, the capacitor 15 % low
          const built: Circuit = { kind: 'rc', ohms: ohms * 1.03, farads: farads * 0.85, esr };
          const { f } = run(designed, RC_MAP, 'esr', built, bench);
          const where = `${r} Ω, ${cText}, ESR ${esr} Ω: ${f.line}`;
          assert.equal(f.state, 'measured', where);
          const m = f.measured!;
          if (m.kind !== 'esr') return assert.fail();
          if (m.ohms !== null) {
            numbers++;
            assert.ok(esr > 0, `no ESR is never reported as one (${where})`);
            assert.ok(Math.abs(m.ohms - esr) <= m.plusMinus, `the truth is inside the ± (${where})`);
            assert.ok(m.plusMinus < m.ohms, `and the ± is smaller than the value (${where})`);
          } else {
            bounds++;
            assert.ok(m.under !== null && esr <= m.under, `the bound holds (${where})`);
          }
          if (m.farads !== null) {
            capacitances++;
            assert.ok(Math.abs(m.farads / built.farads - 1) <= m.faradsUncertainty, `the capacitance is inside its ± (${where})`);
          }
        }
      }
    }
  }
  assert.ok(numbers > 60 && bounds > 60 && capacitances > 150, `${numbers} ESR readings, ${bounds} refusals, ${capacitances} capacitances`);
});

test('a capacitor the probe cannot capture is refused before anything is driven, with the limit and the way out', () => {
  const line = (d: Design, map: ProbeMap = RC_MAP) => {
    const f = only(characterise(d, refsOf(d), map, null, fastOf()).findings, 'esr');
    assert.equal(f.state, 'unmeasurable');
    assert.equal(f.fast, null, 'no capture is offered');
    return f.line;
  };
  // too fast: 245 Ω × 100 nF is two samples
  assert.equal(line(rcBoard('220', '100nF')),
    'C1 charges through R1 in about 24.5 µs; at 71,428 samples a second the probe needs 168 µs or more to follow it. R1 would have to be 1.7 kΩ or more, and through that an ESR under 25 Ω would not show.');
  // too slow to be seen moving inside one capture
  assert.equal(line(rcBoard('10k', '100µF')),
    'C1 takes about 1 s to charge through R1: in the 7.17 ms a capture holds, the node would move by under 8 counts either side of the edge. Use a series resistor of 2.2 kΩ or less; the probe can drive down to 175 Ω.');
  assert.equal(line(rcBoard('220', '4700µF')),
    'C1 takes about 1.15 s to charge through R1: in the 7.17 ms a capture holds, the node would move by under 8 counts either side of the edge. Even through 175 Ω, the least the probe can drive, C1 is too large to measure this way.');
  // a resistor the pin cannot drive
  assert.equal(line(rcBoard('100', '10µF')),
    'R1 is 100 Ω: switching it into C1 would ask the probe\u2019s pin for 40 mA, and it may supply 25 mA. Use 175 Ω or more.');

  // a resistor fed from a rail: the probe cannot switch a supply
  const railed = rcBoard('220', '10µF');
  railed.components = [...railed.components!.filter((c) => c.id !== 'u'), part('v', 'generic', '5V')];
  railed.nets = railed.nets!.map((n) => (n.id === 'drv' ? { id: 'drv', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] } : { ...n, connections: n.connections.filter((c) => c.componentId !== 'u') }));
  assert.equal(line(railed), 'R1 is fed from VCC, which the probe cannot switch. A fast capture needs R1 fed from a net the probe can drive on its own.');

  // a drive net that feeds something else as well
  const shared = rcBoard('220', '10µF');
  shared.components!.push(part('r2', 'resistor', 'R2', '1k'), part('d1', 'led', 'LED1', 'red'));
  shared.nets!.find((n) => n.id === 'drv')!.connections.push({ componentId: 'r2', pinId: 'Pin1' });
  shared.nets!.push({ id: 'x', name: 'X', connections: [{ componentId: 'r2', pinId: 'Pin2' }, { componentId: 'd1', pinId: 'Anode' }] });
  shared.nets!.find((n) => n.id === 'gnd')!.connections.push({ componentId: 'd1', pinId: 'Cathode' });
  assert.equal(line(shared), 'DRV also feeds R2: the probe would be driving that too, so the edge would not be R1\u2019s alone.');

  // the capacitor's other plate on a rail
  const high = rcBoard('220', '10µF');
  high.components!.push(part('v', 'generic', '5V'));
  high.nets = high.nets!.map((n) => (n.id === 'gnd' ? { ...n, connections: n.connections.filter((c) => c.componentId !== 'c1') } : n));
  high.nets.push({ id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'c1', pinId: 'Pin2' }] });
  assert.equal(line(high), 'A fast capture needs C1\u2019s other plate on ground; it is on VCC.');

  // a capacitor with nothing to charge it through is not listed at all
  const bare: Design = { components: [part('g', 'ground', 'GND'), part('v', 'generic', '5V'), part('c1', 'capacitor', 'C1', '100nF')], nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v', pinId: 'VCC' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ] };
  assert.equal(characterise(bare, refsOf(bare), {}, null, fastOf()).findings.length, 0);
});

test('a fast capture needs an analog lead on the node and a digital lead on the net the probe drives', () => {
  const designed = rcBoard('220', '10µF');
  const at = (map: ProbeMap) => only(characterise(designed, refsOf(designed), map, null, fastOf()).findings, 'esr');
  const none = at({});
  assert.equal(none.state, 'needs-leads');
  assert.equal(none.fast, null);
  assert.equal(none.line, 'Put an analog lead on VC and a digital lead (D2 to D13) on DRV: the probe drives DRV to make the edge.');
  assert.equal(at({ A2: 'vc' }).line, 'Put a digital lead (D2 to D13) on DRV: the probe drives DRV to make the edge.');
  assert.equal(at({ D8: 'drv' }).line, 'Put an analog lead on VC.');
  assert.equal(at({ A2: 'vc', A3: 'drv' }).state, 'needs-leads', 'an analog lead cannot drive');
  assert.equal(at({ D4: 'vc', D8: 'drv' }).state, 'needs-leads', 'a digital lead cannot read a voltage');
  const other = at({ A5: 'vc', D13: 'drv' });
  assert.equal(other.state, 'ready');
  assert.deepEqual([other.fast!.lead, other.fast!.channel, other.fast!.drive, other.fast!.pin], ['A5', 5, 'D13', 13]);
});

test('a capture that does not show the part says why, and still shows what was captured', () => {
  const designed = rcBoard('220', '10µF');
  const refs = refsOf(designed);
  const { finding, request } = planned(designed, RC_MAP, 'esr');
  const read = (burst: Burst, more: Partial<FastCapture> = {}) => only(characterise(designed, refs, RC_MAP, null, fastOf({ [finding.key]: held(burst, request, more) })).findings, 'esr');
  const good = capture({ kind: 'rc', ohms: 220, farads: 1e-5, esr: 2 }, request);
  assert.equal(read(good).state, 'measured');

  // the analog lead fell off: the node reads nothing
  const off = read({ ...good, data: good.data.map(() => 0) });
  assert.equal(off.state, 'no-data');
  assert.equal(off.line, 'VC stayed at 0 V when D8 drove DRV. Check that D8 is clipped to DRV and A2 to VC.');
  assert.equal(off.measured, null);
  assert.ok(off.trace && off.trace.volts.length === good.data.length && off.trace.fit.every((v) => v === null), 'the flat capture is still drawn');
  assert.ok(off.fast, 'and the capture can be made again');

  // the lead is on a net that sits at 2.5 V whatever the probe drives
  let s = 3;
  const steady = read({ ...good, data: good.data.map(() => 512 + (((s = (s * 1103515245 + 12345) & 0x7fffffff) % 3) - 1)) });
  assert.equal(steady.state, 'no-data');
  assert.equal(steady.line, 'VC was not seen to charge and then discharge as D8 switched DRV, so nothing shows that the probe is what moves it. Check that D8 is clipped to DRV and A2 to VC.');

  // a capacitor a hundred times smaller than designed: two samples to a time constant
  const small = read(capture({ kind: 'rc', ohms: 220, farads: 1e-7, esr: 0 }, request));
  assert.equal(small.state, 'no-data');
  assert.match(small.line, /^C1 charged through R1 in about 2\d(\.\d)? µs; at 71,42\d samples a second the probe needs 168 µs or more to follow it\. C1 is far smaller than its 10 µF, or is not connected\.$/);
  // and one a thousand times smaller: over before the second sample
  const tiny = read(capture({ kind: 'rc', ohms: 220, farads: 1e-8, esr: 0 }, request));
  assert.equal(tiny.state, 'no-data');
  assert.match(tiny.line, /^VC left the middle of the probe\u2019s range too quickly: \d readings? before the drive was switched back and \d after are too few to fit\. C1 is far smaller than its 10 µF, or is not connected\.$/);

  // a node that is not one resistor and one capacitor
  const saw = read({ ...good, data: good.data.map((_, i) => 200 + ((i * 37) % 600)) });
  assert.equal(saw.state, 'no-data');
  assert.equal(saw.line, 'The edge on VC is not the curve one resistor and one capacitor make, so nothing was read from it.');

  // a capture whose own timer disagrees with the rate the firmware states: samples were lost or the clock is not what it says
  const late = read({ ...good, elapsedUs: Math.round(good.elapsedUs * 1.2) });
  assert.equal(late.state, 'no-data');
  assert.match(late.line, /^The capture took [\d,]+ µs for \d+ samples, which is not the 71,428 samples a second this firmware states\. Its timing cannot be trusted, so nothing was read from it\.$/);

  // an answer to some other request
  assert.equal(read({ ...good, flipAt: good.flipAt + 1 }).line, 'The probe answered with a capture that is not the one asked for, so nothing was read from it.');
  assert.equal(read({ ...good, data: good.data.slice(0, 100), samples: 100 }).state, 'no-data');

  // a probe whose clock really is 3 % fast is timed by its own capture, and the capacitance follows
  const fast = read(capture({ kind: 'rc', ohms: 220, farads: 1e-5, esr: 2 }, request, { rate: (1e6 / 14) * 1.03 })).measured!;
  assert.ok(fast.kind === 'esr' && fast.farads !== null && Math.abs(fast.farads / 1e-5 - 1) <= fast.faradsUncertainty && Math.abs(fast.samplesPerSecond / (1e6 / 14) - 1.03) < 0.002);
});

test('a capacitor too slow for one capture is charged first: the jump is still read, and the capacitance only when the capture can time it', () => {
  // (1 kΩ + 25 Ω) × 100 µF = 103 ms: the capture is 7 ms of it
  const designed = rcBoard('1k', '100µF');
  const { f, plan } = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 1000, farads: 9e-5, esr: 12 });
  assert.ok(plan.leadUs > 60000 && plan.leadUs < 80000, `the pin is held high for ${Math.round(plan.leadUs / 1000)} ms before the capture`);
  assert.equal(plan.flipAt, 256, 'and switched back half way through it');
  assert.ok(plan.restMs >= 500);
  assert.match(plan.warning, /0 V for 5\d\d ms, the probe\u2019s supply for 7\d(\.\d)? ms, then 0 V again/);
  const m = f.measured!;
  if (m.kind !== 'esr') return assert.fail();
  assert.ok(m.ohms !== null && Math.abs(m.ohms - 12) <= m.plusMinus, `12 Ω inside ${m.ohms?.toFixed(1)} ±${m.plusMinus.toFixed(1)} Ω`);
  assert.equal(f.trace!.edges.length, 1, 'only the switch back is inside the capture');
  if (m.farads === null) {
    assert.ok(f.notes.includes('The capture is too short against C1\u2019s time constant to give its capacitance. A recording of slower edges does that.'));
    assert.ok(!/same edge/.test(f.line));
  } else {
    assert.ok(Math.abs(m.farads / 9e-5 - 1) <= m.faradsUncertainty, 'a capacitance that is given is inside its ±');
  }
});

// ── inductance ───────────────────────────────────────────────────────────────────

test('an inductance is read from the rise of its current, against the loop resistance the capture itself shows', () => {
  const designed = coilBoard('220', '100mH');
  const before = only(characterise(designed, refsOf(designed), COIL_MAP, null, fastOf()).findings, 'inductance');
  assert.equal(before.title, 'L1 inductance');
  assert.equal(before.state, 'ready');
  assert.equal(before.line, 'Ready for a fast capture through R1.');
  const p = before.fast!;
  assert.deepEqual({ lead: p.lead, drive: p.drive, idle: p.idle, first: p.first, flipAt: p.flipAt, leadUs: p.leadUs }, { lead: 'A0', drive: 'D7', idle: 0, first: 0, flipAt: 16, leadUs: 0 }, 'sixteen readings at rest, then the pin goes high');
  assert.ok(p.samples >= 16 + 8 * (0.1 / 245) / 14e-6 && p.samples <= CAPS.maxSamples, 'eight time constants of the rise are captured');
  assert.match(p.warning, /^The probe will drive DRV from lead D7: 0 V for 20 ms, the probe\u2019s supply for 3\.\d+ ms, then 0 V again\. Nothing else may drive DRV meanwhile\.$/);

  // as built: 82 mH with a 31 Ω winding, above a resistor that is really 215 Ω
  const { f } = run(designed, COIL_MAP, 'inductance', { kind: 'rl', ohms: 215, henries: 0.082, dcr: 31 });
  assert.equal(f.state, 'measured', f.line);
  const m = f.measured!;
  if (m.kind !== 'inductance') return assert.fail();
  assert.ok(Math.abs(m.henries / 0.082 - 1) <= m.uncertainty, `82 mH inside its ±: ${(m.henries * 1000).toFixed(1)} mH ±${(m.uncertainty * 100).toFixed(0)} %`);
  assert.ok(m.uncertainty > 0.05 && m.uncertainty < 0.12, 'R1\u2019s 5 % plus what the fit resolves');
  // the node settles at 215 / (215 + 31 + 28): the loop read from it, with R1 at its design 220 Ω
  assert.ok(Math.abs(m.loopOhms - 220 * (274 / 215)) < 6, `the loop is ${m.loopOhms.toFixed(0)} Ω`);
  assert.ok(Math.abs(m.tau - 0.082 / 274) < 6e-6, `time constant ${(m.tau * 1e6).toFixed(0)} µs`);
  assert.equal(m.within, true);
  assert.match(f.line, /^8\d(\.\d)? mH ±\d(\.\d)? %: 1\d %? low against the 100 mH designed, inside its ±20 %\.$/);
  assert.match(f.notes[0], /^The current rose with a time constant of 3\d\d µs, timed from \d+ readings on the way up, good to ±\d(\.\d)? %\.$/);
  assert.match(f.notes[1], /^N settles at 7\d %? of the drive, which puts the loop at 2\d\d Ω: R1 \(220 Ω ±5\.0 %\) plus \d\d(\.\d)? Ω of winding and probe pin\. The inductance is the time constant times that\.$/);
  assert.ok(f.notes.some((n) => /^Measured at up to 1\d(\.\d)? mA\. An inductor that saturates at a higher current will read lower there\.$/.test(n)), f.notes.join(' | '));
  assert.ok(f.apply && f.apply.partId === 'l1' && /^measured 8\d(\.\d)?mH$/.test(f.apply.model) && /^Use 8\d(\.\d)? mH$/.test(f.apply.label), 'the solvers model an inductance, so it is offered');
  assert.equal(f.trace!.edges.length, 1);
  assert.ok(f.trace!.volts.slice(0, 16).every((v) => v < 0.02), 'the readings before the edge are the node at rest');

  // adopted, the transient solver uses it and says so
  const adopted = withMeasuredModel(designed, 'l1', f.apply!.model);
  assert.equal(adopted.components!.find((c) => c.id === 'l1')!.value, '100mH');
  const powered: Design = {
    components: [...adopted.components!, part('v', 'generic', '5V')],
    nets: adopted.nets!.map((n) => (n.id === 'drv' ? { ...n, connections: [...n.connections, { componentId: 'v', pinId: 'VCC' }] } : n)),
  };
  const r = solveTransient(powered, refsOf(powered), { stop: 0.0004, dt: 0.000002 });
  assert.ok(r.ok, r.ok ? '' : r.reason);
  if (r.ok) {
    assert.ok(r.warnings.some((w) => /^L1 is modelled as measured on the board \(8\d(\.\d)?mH\)/.test(w)));
    // 5 V across L and 220 Ω: after 0.4 ms the resistor's node is where the measured inductance puts it
    const want = 5 * (1 - Math.exp(-0.0004 / (m.henries / 220)));
    assert.ok(Math.abs(r.samples[r.samples.length - 1].v.N - want) < 0.05);
  }
});

test('an inductor read at any winding, pin and converter error is inside its ±', () => {
  const benches: Bench[] = [{}, { pinHigh: 40, pinLow: 45, edgeLead: 2.6e-6, offset: 3, seed: 11 }, { pinHigh: 15, pinLow: 12, edgeLead: 1.0e-6, offset: -3, seed: 23 }];
  let read = 0;
  for (const [r, ohms, lText, henries] of [['220', 220, '22mH', 0.022], ['220', 220, '100mH', 0.1], ['220', 220, '470mH', 0.47], ['470', 470, '100mH', 0.1], ['2.2k', 2200, '2H', 2]] as Array<[string, number, string, number]>) {
    const designed = coilBoard(r, lText);
    for (const [scale, dcr] of [[1, 5], [0.8, 40], [1.25, 150], [0.6, 20], [1.6, 20]]) {
      for (const bench of benches) {
        const built: Circuit = { kind: 'rl', ohms: ohms * 0.97, henries: henries * scale, dcr };
        const { f } = run(designed, COIL_MAP, 'inductance', built, bench);
        const where = `${lText} ×${scale} with ${dcr} Ω of winding over ${r} Ω: ${f.line}`;
        assert.equal(f.state, 'measured', where);
        const m = f.measured!;
        if (m.kind !== 'inductance') return assert.fail();
        assert.ok(Math.abs(m.henries / built.henries - 1) <= m.uncertainty, where);
        assert.ok(m.uncertainty < 0.15, where);
        read++;
      }
    }
  }
  assert.equal(read, 75);
});

test('an inductor the probe cannot capture is refused, with the limit and the way out', () => {
  const line = (d: Design, map: ProbeMap = COIL_MAP) => {
    const f = only(characterise(d, refsOf(d), map, null, fastOf()).findings, 'inductance');
    assert.equal(f.state, 'unmeasurable');
    assert.equal(f.fast, null);
    return f.line;
  };
  // too fast, and no resistor the probe can drive would slow it enough
  assert.equal(line(coilBoard('220', '10mH')),
    'The current through L1 and R1 settles in about 40.8 µs; at 71,428 samples a second the probe needs 56 µs or more to time it. A smaller R1 would slow it, but under 175 Ω the probe\u2019s pin would be overloaded: an inductor under about 12 mH cannot be measured by this probe.');
  // too fast, but a smaller resistor would do
  assert.equal(line(coilBoard('2.2k', '100mH')),
    'The current through L1 and R1 settles in about 44.9 µs; at 71,428 samples a second the probe needs 56 µs or more to time it. A smaller R1 slows it: 1.7 kΩ or less would do, and the probe can drive down to 175 Ω.');
  // too slow for the capture to see it settle
  assert.equal(line(coilBoard('220', '2H')),
    'The current through L1 and R1 takes about 24.5 ms to settle, and a capture holds 6.94 ms. A larger R1 speeds it up: 840 Ω or more would do.');
  // a resistor the pin cannot drive
  assert.equal(line(coilBoard('100', '100mH')),
    'R1 is 100 Ω: the current through L1 would settle near 40 mA, and the probe\u2019s pin may supply 25 mA. Use 175 Ω or more.');

  // the inductor on the ground side: the node would swing below ground at switch-off
  const low: Design = {
    components: [part('g', 'ground', 'GND'), part('r1', 'resistor', 'R1', '220'), part('l1', 'inductor', 'L1', '100mH')],
    nets: [
      { id: 'drv', name: 'DRV', connections: [{ componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'n', name: 'N', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'l1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g', pinId: 'GND' }, { componentId: 'l1', pinId: 'Pin2' }] },
    ],
  };
  assert.equal(line(low), 'With L1 on the ground side of R1, the node between them swings below ground when the current is switched off, which the probe\u2019s input must not see. A fast capture needs R1 between L1 and ground.');

  // an inductor fed from a rail
  const railed = coilBoard('220', '100mH');
  railed.components!.push(part('v', 'generic', '5V'));
  railed.nets!.find((n) => n.id === 'drv')!.connections.push({ componentId: 'v', pinId: 'VCC' });
  assert.equal(line(railed), 'L1 is fed from DRV, which the probe cannot switch. A fast capture needs L1 fed from a net the probe can drive on its own.');

  const unread = only(characterise(coilBoard('220', '100mH'), refsOf(coilBoard('220', '100mH')), { A0: 'n' }, null, fastOf()).findings, 'inductance');
  assert.equal(unread.state, 'needs-leads');
  assert.equal(unread.line, 'Put a digital lead (D2 to D13) on DRV: the probe drives DRV to make the edge.');
});

test('an inductor\u2019s capture that does not show it says why', () => {
  const designed = coilBoard('220', '100mH');
  const refs = refsOf(designed);
  const { finding, request } = planned(designed, COIL_MAP, 'inductance');
  const read = (burst: Burst) => only(characterise(designed, refs, COIL_MAP, null, fastOf({ [finding.key]: held(burst, request) })).findings, 'inductance');
  const good = capture({ kind: 'rl', ohms: 220, henries: 0.1, dcr: 20 }, request);
  assert.equal(read(good).state, 'measured');

  assert.equal(read({ ...good, data: good.data.map(() => 1) }).line, 'N did not move when D7 drove DRV. Check that D7 is clipped to DRV and A0 to N.');
  // current already flowing before the edge: something else drives the inductor
  assert.equal(read({ ...good, data: good.data.map((v, i) => (i < 16 ? 300 : Math.max(v, 300))) }).line,
    'N was at 1.47 V before the edge, not at rest. Something else is driving current through L1.');
  // a part a hundred times smaller: settled before the second reading
  assert.match(read(capture({ kind: 'rl', ohms: 220, henries: 0.001, dcr: 1 }, request)).line,
    /^N had settled by the second reading: L1 with R1 is faster than 71,42\d samples a second can time\. L1 is smaller than its 100 mH, or is bridged\.$/);
  // a part ten times larger: still rising when the capture ends
  const big = read(capture({ kind: 'rl', ohms: 220, henries: 1.5, dcr: 20 }, request));
  assert.equal(big.state, 'no-data');
  assert.match(big.line, /^N was still rising when the capture ended \(3\.\d+ ms against a time constant near \d(\.\d+)? ms\), so where it settles, and with it the inductance, cannot be read\. A larger R1 speeds it up\.$/);
  // a winding far larger than the resistor leaves almost nothing across it
  const lossy = read(capture({ kind: 'rl', ohms: 220, henries: 0.1, dcr: 4000 }, request));
  assert.equal(lossy.state, 'no-data');
  assert.match(lossy.line, /^N (settles at 0\.\d\d V, too low to read the loop\u2019s resistance from\. L1\u2019s winding is far larger than R1\.|had settled by the second reading)/);
});

// ── the simulated probe, the winding, the dataset ─────────────────────────────────────────

test('a capture from the simulated probe is marked as one and never offered as a model', () => {
  const designed = rcBoard('220', '10µF');
  // the as-built part differs, so a real capture would be offered
  const real = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 220, farads: 6.8e-6, esr: 3 }).f;
  assert.ok(real.apply && !real.simulated);
  const sim = run(designed, RC_MAP, 'esr', { kind: 'rc', ohms: 220, farads: 6.8e-6, esr: 3 }, {}, { simulated: true }).f;
  assert.equal(sim.state, 'measured');
  assert.equal(sim.simulated, true);
  assert.equal(sim.apply, null);
  const coil = coilBoard('220', '100mH');
  const simL = run(coil, COIL_MAP, 'inductance', { kind: 'rl', ohms: 220, henries: 0.06, dcr: 10 }, {}, { simulated: true }).f;
  assert.equal(simL.simulated, true);
  assert.equal(simL.apply, null);
});

test('the fast findings sit beside the recording\u2019s: one capacitor has its capacitance from each, one inductor its winding and its inductance', () => {
  const designed = rcBoard('220', '10µF');
  const all = characterise(designed, refsOf(designed), RC_MAP, null, fastOf()).findings;
  assert.deepEqual(all.map((f) => f.title), ['C1 capacitance', 'C1 ESR']);
  assert.equal(all[0].fast, undefined, 'a finding read from a recording has no fast capture');
  assert.equal(all[1].fast !== undefined, true);

  const coil = coilBoard('220', '100mH');
  assert.deepEqual(characterise(coil, refsOf(coil), COIL_MAP, null, fastOf()).findings.map((f) => f.title), ['L1 inductance', 'L1 winding resistance']);
});

test('the dataset carries the fast measurements, how they were made and what the probe\u2019s capture can do', () => {
  const designed = rcBoard('220', '10µF', { partNumber: 'UVR1H100MDD' });
  const refs = refsOf(designed);
  const { finding, request } = planned(designed, RC_MAP, 'esr');
  const burst = capture({ kind: 'rc', ohms: 224, farads: 8.2e-6, esr: 2.2 }, request);
  const ch = characterise(designed, refs, RC_MAP, null, fastOf({ [finding.key]: held(burst, request) }));
  const doc = JSON.parse(datasetJson(ch, designed, refs, { board: 'Filter', recordedAt: '2026-11-27T10:00:00.000Z', source: 'serial', hello: HELLO }));
  assert.deepEqual(doc.probe.fastCapture, { samplesPerSecond: 71428, bits: 10, samples: 512 });
  assert.equal(doc.units.henries, 'H');
  assert.equal(doc.measurements.length, 1);
  const m = doc.measurements[0];
  assert.equal(m.what, 'C1 ESR');
  assert.equal(m.method, 'fast capture');
  assert.equal(m.warning, undefined);
  assert.equal(m.kind, 'esr');
  assert.equal(m.parts[0].partNumber, 'UVR1H100MDD');
  assert.ok(Math.abs(m.ohms - 2.2) <= m.plusMinus && m.under === null);
  assert.ok(Math.abs(m.farads / 8.2e-6 - 1) <= m.faradsUncertainty);
  assert.ok(String(m.tau).length <= 12 && m.seriesOhms === 245, 'numbers are rounded');
  assert.ok(m.assumptions.some((a: string) => /probe pin\u2019s own resistance, taken as 25 Ω give or take 20/.test(a)));

  const sim = characterise(designed, refs, RC_MAP, null, fastOf({ [finding.key]: held(burst, request, { simulated: true }) }));
  const simDoc = JSON.parse(datasetJson(sim, designed, refs, { board: 'Filter', recordedAt: 'x', source: 'sim', hello: HELLO }));
  assert.match(simDoc.measurements[0].warning, /simulated probe/);

  // a refused ESR is in the dataset as a bound, not as a value
  const small = capture({ kind: 'rc', ohms: 220, farads: 1e-5, esr: 0.2 }, request);
  const bound = JSON.parse(datasetJson(characterise(designed, refs, RC_MAP, null, fastOf({ [finding.key]: held(small, request) })), designed, refs, { board: 'Filter', recordedAt: 'x', source: 'serial', hello: HELLO })).measurements[0];
  assert.equal(bound.ohms, null);
  assert.ok(bound.under > 0.2);
});
