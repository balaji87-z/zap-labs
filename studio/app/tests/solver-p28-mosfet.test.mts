// P28 A-09: an enhancement MOSFET in the DC solver (level-1 model). Each
// circuit is checked against a calculation written out here, made from the
// model's own equations and the parameters in devices.ts.
// Run: node --test studio/app/tests/solver-p28-mosfet.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { mosPoint, solveDc } from '../src/canvas/solver.ts';
import type { PinSource } from '../src/canvas/solver.ts';
import { mosParams, GENERIC_MOS_NOTE } from '../src/canvas/devices.ts';

type Part = { id: string; type: string; name: string; value?: string };
const part = (p: Part) => ({ x: 0, y: 0, ...p });
const SUPPLY = (id: string, volts: string) => part({ id, type: 'supply', name: id.toUpperCase(), value: volts });
const GND = part({ id: 'g1', type: 'generic', name: 'GND' });
const R = (id: string, value: string) => part({ id, type: 'resistor', name: id.toUpperCase(), value });
const LED = part({ id: 'd1', type: 'led', name: 'LED', value: 'red' });
const UNO = part({ id: 'u1', type: 'module', name: 'Arduino Uno' });

/** A board from its parts and its nets, each net a list of "part.pin". */
const board = (parts: ReturnType<typeof part>[], nets: Record<string, string[]>): Design => ({
  components: parts,
  nets: Object.entries(nets).map(([name, pins]) => ({
    id: name.toLowerCase(),
    name,
    connections: pins.map((at) => { const [componentId, pinId] = at.split('.'); return { componentId, pinId }; }),
  })),
});
const refs = (d: Design) => new Map(d.components!.map((c) => [c.id, c.id.toUpperCase()]));
const solve = (d: Design, pinSources?: PinSource[]) => {
  const r = solveDc(d, refs(d), pinSources ? { pinSources } : undefined);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) throw new Error(r.reason);
  return r;
};
type Solved = ReturnType<typeof solve>;
const volts = (r: Solved, net: string): number => {
  const n = r.nodes.find((x) => x.net === net);
  assert.ok(n, `net ${net} is in the result`);
  return n!.volts;
};
const dev = (r: Solved, ref: string) => {
  const d = r.devices.find((x) => x.ref === ref);
  assert.ok(d, `${ref} is reported`);
  return d!;
};
const q1 = (r: Solved) => { const d = dev(r, 'Q1'); assert.equal(d.kind, 'mosfet'); return d; };
const near = (got: number, want: number, rel: number) => Math.abs(got - want) <= rel * Math.abs(want);

const N7000 = part({ id: 'q1', type: 'nmos', name: 'MOSFET', value: '2N7000' });
const K7000 = mosParams('2N7000', '').p;

// A red LED and 220 Ω from 5 V, switched to ground by an N-channel MOSFET
// (low side) or fed from 5 V by a P-channel one (high side). `gate` is the
// net the gate is on.
const lowSide = (q: ReturnType<typeof part>, gate: 'VCC' | 'GND'): Design => board(
  [SUPPLY('v1', '5V'), GND, R('r1', '220'), LED, q],
  {
    VCC: ['v1.VCC', 'r1.Pin1', ...(gate === 'VCC' ? ['q1.G'] : [])],
    A: ['r1.Pin2', 'd1.A'],
    K: ['d1.K', 'q1.D'],
    GND: ['g1.GND', 'q1.S', ...(gate === 'GND' ? ['q1.G'] : [])],
  },
);
const highSide = (q: ReturnType<typeof part>, gate: 'VCC' | 'GND'): Design => board(
  [SUPPLY('v1', '5V'), GND, R('r1', '220'), LED, q],
  {
    VCC: ['v1.VCC', 'q1.S', ...(gate === 'VCC' ? ['q1.G'] : [])],
    SW: ['q1.D', 'r1.Pin1'],
    A: ['r1.Pin2', 'd1.A'],
    GND: ['g1.GND', 'd1.K', ...(gate === 'GND' ? ['q1.G'] : [])],
  },
);
/** The LED's current with no MOSFET: 220 Ω and the LED straight across 5 V. */
const ledAlone = (): number => dev(solve(board(
  [SUPPLY('v1', '5V'), GND, R('r1', '220'), LED],
  { VCC: ['v1.VCC', 'r1.Pin1'], A: ['r1.Pin2', 'd1.A'], GND: ['g1.GND', 'd1.K'] },
)), 'D1').amps;

test('(a) a 2N7000 with 5 V on its gate switches an LED on', () => {
  const r = solve(lowSide(N7000, 'VCC'));
  const d = q1(r);
  // By hand: Vov = 5 − 2.1 = 2.9 V, far above the few millivolts across the
  // channel, so the MOSFET is a resistance of 1/(Kp·Vov) = 1/(0.238·2.9) =
  // 1.45 Ω. The LED's 13.6 mA drops 20 mV across it.
  assert.equal(d.region, 'triode');
  assert.ok(d.volts > 0 && d.volts < 0.3, `Vds ${d.volts} V`);
  assert.ok(near(d.volts, d.amps / (K7000.kp * 2.9), 0.01), `Vds ${d.volts} V, by hand ${d.amps / (K7000.kp * 2.9)} V`);
  const led = dev(r, 'D1').amps;
  assert.ok(near(led, ledAlone(), 0.1), `LED ${led} A, alone ${ledAlone()} A`);
  assert.ok(led > 0.013 && led < 0.014, `LED ${led} A`);
  assert.ok(Math.abs(d.amps - led) < 1e-9, 'the drain carries the LED\'s current');
  assert.ok(Math.abs(d.volts - volts(r, 'K')) < 1e-12, 'Vds is the drain net');
  assert.deepEqual(r.warnings, [], 'a named part with every pin wired says nothing');
});

test('(b) with its gate at 0 V it is off', () => {
  const r = solve(lowSide(N7000, 'GND'));
  assert.equal(q1(r).region, 'off');
  assert.ok(Math.abs(dev(r, 'D1').amps) < 1e-6, `LED ${dev(r, 'D1').amps} A`);
  // What is left is the model's 1 pS from drain to source.
  assert.ok(near(q1(r).amps, 1e-12 * q1(r).volts, 1e-6), `Id ${q1(r).amps} A at ${q1(r).volts} V`);
  assert.deepEqual(r.warnings, []);
});

// A load resistor from 5 V to the drain, the gate held by a second supply.
const biased = (gate: string, load: string): Design => board(
  [SUPPLY('v1', '5V'), SUPPLY('v2', gate), GND, R('r1', load), N7000],
  { VCC: ['v1.VCC', 'r1.Pin1'], GATE: ['v2.VCC', 'q1.G'], D: ['r1.Pin2', 'q1.D'], GND: ['g1.GND', 'q1.S'] },
);

test('(c) half a volt above its threshold it is in saturation, at (Kp/2)·Vov²', () => {
  // Vov = 0.5 V: Id = (Kp/2)·0.25, about 30 mA for the 2N7000, whatever the
  // drain voltage, as long as the drain stays more than 0.5 V above the
  // source. Through 100 Ω from 5 V that leaves about 2 V on the drain.
  const want = (K7000.kp / 2) * 0.25;
  assert.ok(want > 0.029 && want < 0.031, `${want} A`);
  const r = solve(biased('2.6V', '100'));
  const d = q1(r);
  assert.equal(d.region, 'saturation');
  assert.ok(near(d.amps, want, 0.05), `Id ${d.amps} A, by hand ${want} A`);
  assert.ok(near(d.amps, want, 1e-6), 'and to the last digit: λ is 0');
  assert.ok(Math.abs(d.volts - (5 - 100 * want)) < 1e-6, `Vds ${d.volts} V`);
  assert.ok(d.volts > 0.5);
});

test('the same gate voltage with a 1 kΩ load is not saturation: the load cannot supply 30 mA', () => {
  // 1 kΩ from 5 V passes 5 mA at most, so the drain falls until the channel
  // is a resistance (triode): Kp·(Vov·Vds − Vds²/2) = (5 − Vds)/1000 with
  // Vov = 0.5 V, a quadratic in Vds whose smaller root is the answer.
  const { kp } = K7000;
  const a = kp / 2, b = -(kp * 0.5 + 1 / 1000), c = 5 / 1000;
  const vds = (-b - Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  const r = solve(biased('2.6V', '1k'));
  assert.equal(q1(r).region, 'triode');
  assert.ok(Math.abs(q1(r).volts - vds) < 1e-6, `Vds ${q1(r).volts} V, by hand ${vds} V`);
  assert.ok(Math.abs(q1(r).amps - (5 - vds) / 1000) < 1e-9, `Id ${q1(r).amps} A`);
  assert.ok(q1(r).amps < 0.005);
});

test('(d) a P-channel MOSFET on the high side is the mirror of (a) and (b)', () => {
  // An AO3401 (threshold 0.9 V) with its source on 5 V and its gate at
  // ground: Vov = 4.1 V, a few tens of milliohms.
  const q = part({ id: 'q1', type: 'pmos', name: 'MOSFET', value: 'AO3401' });
  const on = solve(highSide(q, 'GND'));
  assert.equal(q1(on).region, 'triode');
  assert.ok(q1(on).volts > 0 && q1(on).volts < 0.3, `Vsd ${q1(on).volts} V`);
  assert.ok(q1(on).amps > 0, 'a P-channel MOSFET reports its current and voltage positive when it conducts');
  assert.ok(near(dev(on, 'D1').amps, ledAlone(), 0.1));
  assert.ok(Math.abs(q1(on).amps - dev(on, 'D1').amps) < 1e-9);
  assert.ok(Math.abs(q1(on).volts - (5 - volts(on, 'SW'))) < 1e-12, 'Vsd is what the switch drops below the supply');
  const kp = mosParams('AO3401', '').p.kp;
  assert.ok(near(q1(on).volts, q1(on).amps / (kp * 4.1), 0.01));
  assert.deepEqual(on.warnings, []);

  // Gate on the source's rail: off.
  const off = solve(highSide(q, 'VCC'));
  assert.equal(q1(off).region, 'off');
  assert.ok(Math.abs(dev(off, 'D1').amps) < 1e-6);
});

test('a BS250 driven from 5 V is only partly on, as its datasheet row says', () => {
  // The BS250's one on-resistance row is 14 Ω at a 10 V gate drive, and its
  // threshold is 2.25 V here. At 5 V, Vov = 2.75 V: the channel is about
  // 1/(Kp·Vov) = 32 Ω, which drops 0.4 V at the LED's current and costs the
  // LED an eighth of it.
  const { kp, vth } = mosParams('BS250', '').p;
  const r = solve(highSide(part({ id: 'q1', type: 'pmos', name: 'MOSFET', value: 'BS250' }), 'GND'));
  const d = q1(r);
  assert.equal(d.region, 'triode');
  assert.ok(d.volts > 0.3 && d.volts < 0.5, `Vsd ${d.volts} V`);
  assert.ok(Math.abs(d.amps - kp * ((5 - vth) * d.volts - (d.volts * d.volts) / 2)) < 1e-9, 'the triode equation at the solved voltage');
  const led = dev(r, 'D1').amps;
  assert.ok(led > 0.85 * ledAlone() && led < 0.9 * ledAlone(), `LED ${led} A, alone ${ledAlone()} A`);
});

test('(e) a MOSFET whose gate is not connected is left out, and the rest solves', () => {
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '10k'), N7000],
    { VCC: ['v1.VCC', 'r1.Pin1', 'q1.D'], MID: ['r1.Pin2', 'r2.Pin1'], GND: ['g1.GND', 'r2.Pin2', 'q1.S'] },
  );
  const r = solve(d);
  assert.ok(Math.abs(volts(r, 'MID') - 2.5) < 1e-6);
  assert.deepEqual(r.warnings, ['Q1: the gate is floating; a real one would switch at random']);
  assert.equal(r.devices.length, 0, 'a MOSFET that is left out reports no current');
  assert.ok(Math.abs(r.sources[0].amps - 5 / 20000) < 1e-9, 'and draws none');
});

test('a gate on a net that nothing holds is floating too', () => {
  const withGate = (extra: ReturnType<typeof part>[], nets: Record<string, string[]>) => solve(board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '10k'), N7000, ...extra],
    { VCC: ['v1.VCC', 'r1.Pin1', 'q1.D'], MID: ['r1.Pin2', 'r2.Pin1'], GND: ['g1.GND', 'r2.Pin2', 'q1.S'], ...nets },
  ));
  const floating = 'Q1: the gate is floating; a real one would switch at random';
  // Alone on its net; on a capacitor, which is open at DC; on a part with no
  // model; on the gate of a second MOSFET, which is then floating as well.
  assert.deepEqual(withGate([], { GATE: ['q1.G'] }).warnings, [floating]);
  const cap = withGate([part({ id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' })], { GATE: ['q1.G', 'c1.Pin1'], GND: ['g1.GND', 'r2.Pin2', 'q1.S', 'c1.Pin2'] });
  assert.deepEqual(cap.warnings, ['C1 is open at DC — it shapes nothing in this result', floating]);
  const two = withGate([part({ id: 'q2', type: 'nmos', name: 'MOSFET', value: 'BS170' })], { GATE: ['q1.G', 'q2.G'], VCC: ['v1.VCC', 'r1.Pin1', 'q1.D', 'q2.D'], GND: ['g1.GND', 'r2.Pin2', 'q1.S', 'q2.S'] });
  assert.deepEqual(two.warnings, [floating, floating.replace('Q1', 'Q2')]);
  assert.equal(two.devices.length, 0);
  // An Uno pin that the program does not drive holds nothing.
  const pin = withGate([UNO], { GATE: ['q1.G', 'u1.D13'] });
  assert.deepEqual(pin.warnings, [floating]);
});

test('a gate is held through a resistor, and takes no current through it', () => {
  // 1 MΩ from a 5 V supply that feeds nothing else: no current, so the gate
  // is at 5 V and the MOSFET is on exactly as in (a).
  const d = lowSide(N7000, 'GND');
  d.nets!.find((n) => n.name === 'GND')!.connections = d.nets!.find((n) => n.name === 'GND')!.connections.filter((cn) => cn.pinId !== 'G');
  d.components!.push(SUPPLY('v2', '5V'), R('rg', '1M'));
  d.nets!.push(
    { id: 'drive', name: 'DRIVE', connections: [{ componentId: 'v2', pinId: 'VCC' }, { componentId: 'rg', pinId: 'Pin1' }] },
    { id: 'gate', name: 'GATE', connections: [{ componentId: 'rg', pinId: 'Pin2' }, { componentId: 'q1', pinId: 'G' }] },
  );
  const r = solve(d);
  assert.ok(Math.abs(volts(r, 'GATE') - 5) < 1e-4, `gate ${volts(r, 'GATE')} V`);
  assert.ok(Math.abs(r.sources.find((s) => s.ref === 'V2')!.amps) < 1e-9, 'the gate supply delivers nothing');
  assert.ok(Math.abs(q1(r).amps - q1(solve(lowSide(N7000, 'VCC'))).amps) < 1e-7);
  // With a pull-down the gate sits on the divider: 100 kΩ below 1 MΩ leaves
  // 5/11 V, under the threshold.
  d.components!.push(R('rp', '100k'));
  d.nets!.find((n) => n.name === 'GATE')!.connections.push({ componentId: 'rp', pinId: 'Pin1' });
  d.nets!.find((n) => n.name === 'GND')!.connections.push({ componentId: 'rp', pinId: 'Pin2' });
  const low = solve(d);
  assert.ok(Math.abs(volts(low, 'GATE') - 5 / 11) < 1e-4);
  assert.equal(q1(low).region, 'off');
});

test('an Uno pin switches the LED through the MOSFET, straight or through a gate resistor', () => {
  const straight = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '220'), LED, N7000, UNO],
    { VCC: ['v1.VCC', 'r1.Pin1'], A: ['r1.Pin2', 'd1.A'], K: ['d1.K', 'q1.D'], GND: ['g1.GND', 'q1.S', 'u1.GND'], GATE: ['q1.G', 'u1.D13'] },
  );
  const through = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '220'), R('rg', '220'), LED, N7000, UNO],
    { VCC: ['v1.VCC', 'r1.Pin1'], A: ['r1.Pin2', 'd1.A'], K: ['d1.K', 'q1.D'], GND: ['g1.GND', 'q1.S', 'u1.GND'], PIN: ['u1.D13', 'rg.Pin1'], GATE: ['rg.Pin2', 'q1.G'] },
  );
  const pin = (v: number): PinSource[] => [{ comp: 'u1', pin: 'D13', volts: v }];
  for (const d of [straight, through]) {
    const high = solve(d, pin(5));
    assert.equal(q1(high).region, 'triode');
    assert.ok(near(dev(high, 'D1').amps, ledAlone(), 0.1), `HIGH: LED ${dev(high, 'D1').amps} A`);
    assert.ok(Math.abs(volts(high, 'GATE') - 5) < 1e-6);
    const low = solve(d, pin(0));
    assert.equal(q1(low).region, 'off');
    assert.ok(Math.abs(dev(low, 'D1').amps) < 1e-6, `LOW: LED ${dev(low, 'D1').amps} A`);
    // The pin delivers nothing either way: a gate is no load.
    assert.ok(Math.abs(high.sources.find((s) => s.ref === 'U1.D13')!.amps) < 1e-9);
  }
  // Not driven at all, the MOSFET is left out and the LED hangs on it.
  const r = solveDc(straight, refs(straight));
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.reason, 'The circuit does not solve: every supply is cut off from ground. Q1: the gate is floating; a real one would switch at random. Check the wiring, then re-run.');
});

test('a drain or a source that is not connected is named', () => {
  const wired = (pins: Record<string, string[]>) => solve(board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), N7000],
    { VCC: ['v1.VCC', 'r1.Pin1', ...(pins.VCC || [])], GND: ['g1.GND', 'r1.Pin2', ...(pins.GND || [])] },
  ));
  assert.deepEqual(wired({ VCC: ['q1.G'], GND: ['q1.S'] }).warnings, ['Q1: the drain is not connected, so the MOSFET is left out']);
  assert.deepEqual(wired({ VCC: ['q1.G', 'q1.D'] }).warnings, ['Q1: the source is not connected, so the MOSFET is left out']);
  assert.deepEqual(wired({ VCC: ['q1.G'] }).warnings, ['Q1: the drain and the source are not connected, so the MOSFET is left out']);
  // A pin by another name is not one of the three the symbol draws.
  assert.deepEqual(wired({ VCC: ['q1.G', 'q1.Drain'], GND: ['q1.S'] }).warnings, ['Q1: the drain is not connected, so the MOSFET is left out']);
});

test('N or P channel is what the schematic draws, whatever the value says', () => {
  // Typed P-channel with no part number: the parameters alone call it N-channel.
  assert.equal(mosParams('', 'MOSFET').p.polarity, 1);
  const typed = solve(highSide(part({ id: 'q1', type: 'pmos', name: 'MOSFET' }), 'GND'));
  assert.equal(q1(typed).region, 'triode');
  assert.ok(near(dev(typed, 'D1').amps, ledAlone(), 0.1));
  assert.deepEqual(typed.warnings, [`Q1: ${GENERIC_MOS_NOTE}`], 'the generic note, once');
  // On the gate's other rail it is off: it is a P-channel one there too.
  assert.equal(q1(solve(highSide(part({ id: 'q1', type: 'pmos', name: 'MOSFET' }), 'VCC'))).region, 'off');

  // Typed N-channel with a P-channel part's number: solved as drawn, and said.
  const clash = solve(lowSide(part({ id: 'q1', type: 'nmos', name: 'MOSFET', value: 'AO3401' }), 'VCC'));
  assert.equal(q1(clash).region, 'triode');
  assert.deepEqual(clash.warnings, ['Q1: drawn as an N-channel MOSFET, but its part number is a P-channel one; it is solved as drawn, with that part\'s threshold and on-resistance']);
  const other = solve(highSide(part({ id: 'q1', type: 'pmos', name: 'MOSFET', value: '2N7000' }), 'GND'));
  assert.deepEqual(other.warnings, ['Q1: drawn as a P-channel MOSFET, but its part number is an N-channel one; it is solved as drawn, with that part\'s threshold and on-resistance']);

  // By part number alone, in the name.
  const named = solve(highSide(part({ id: 'q1', type: 'generic', name: 'AO3401' }), 'GND'));
  assert.equal(q1(named).region, 'triode');
  assert.deepEqual(named.warnings, []);
  // A part that is a different device from the one in the table says so.
  const n540 = solve(lowSide(part({ id: 'q1', type: 'nmos', name: 'MOSFET', value: 'IRF540N' }), 'VCC'));
  assert.deepEqual(n540.warnings, ['Q1: the IRF540N is a different device from the IRF540 — modelled with the IRF540\'s figures']);
});

test('a source follower sits a threshold and an overdrive below its gate', () => {
  // Drain on 12 V, gate at 5 V, 1 kΩ from the source to ground. In
  // saturation Id = (Kp/2)·(5 − Vth − Vs)² and Vs = 1000·Id: with
  // u = 5 − Vth − Vs, (Kp/2)·1000·u² + u − (5 − Vth) = 0.
  const { kp, vth } = K7000;
  const a = (kp / 2) * 1000;
  const u = (-1 + Math.sqrt(1 + 4 * a * (5 - vth))) / (2 * a);
  const r = solve(board(
    [SUPPLY('v1', '12V'), SUPPLY('v2', '5V'), GND, R('r1', '1k'), N7000],
    { VCC: ['v1.VCC', 'q1.D'], GATE: ['v2.VCC', 'q1.G'], OUT: ['q1.S', 'r1.Pin1'], GND: ['g1.GND', 'r1.Pin2'] },
  ));
  assert.equal(q1(r).region, 'saturation');
  assert.ok(Math.abs(volts(r, 'OUT') - (5 - vth - u)) < 1e-6, `out ${volts(r, 'OUT')} V, by hand ${5 - vth - u} V`);
  assert.ok(Math.abs(q1(r).amps - volts(r, 'OUT') / 1000) < 1e-9);
  assert.ok(Math.abs(q1(r).volts - (12 - volts(r, 'OUT'))) < 1e-9);
});

test('one MOSFET drives the gate of the next', () => {
  // An inverter: Q1's drain, pulled up through 10 kΩ, is Q2's gate. Q1 off
  // leaves 5 V there and Q2 on; Q1 on pulls it to millivolts and Q2 off.
  const chain = (in1: 'VCC' | 'GND') => solve(board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '1k'), N7000, part({ id: 'q2', type: 'nmos', name: 'MOSFET', value: 'BS170' })],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'r2.Pin1', ...(in1 === 'VCC' ? ['q1.G'] : [])],
      GND: ['g1.GND', 'q1.S', 'q2.S', ...(in1 === 'GND' ? ['q1.G'] : [])],
      MID: ['r1.Pin2', 'q1.D', 'q2.G'],
      OUT: ['r2.Pin2', 'q2.D'],
    },
  ));
  const low = chain('GND');
  assert.ok(Math.abs(volts(low, 'MID') - 5) < 1e-4);
  assert.ok(volts(low, 'OUT') < 0.05, `out ${volts(low, 'OUT')} V`);
  assert.deepEqual([dev(low, 'Q1').region, dev(low, 'Q2').region], ['off', 'triode']);
  const high = chain('VCC');
  assert.ok(volts(high, 'MID') < 0.01);
  assert.ok(Math.abs(volts(high, 'OUT') - 5) < 1e-4);
  assert.deepEqual([dev(high, 'Q1').region, dev(high, 'Q2').region], ['triode', 'off']);
});

test('with its drain and source swapped the channel still conducts, and off it says what a real one would do', () => {
  const swapped = (gate: 'VCC' | 'GND') => solve(board(
    [SUPPLY('v1', '5V'), GND, R('r1', '220'), LED, N7000],
    {
      VCC: ['v1.VCC', 'r1.Pin1', ...(gate === 'VCC' ? ['q1.G'] : [])],
      A: ['r1.Pin2', 'd1.A'],
      K: ['d1.K', 'q1.S'],
      GND: ['g1.GND', 'q1.D', ...(gate === 'GND' ? ['q1.G'] : [])],
    },
  ));
  // On: the model's channel is the same either way round, so the LED's
  // current is that of (a) and the drain current is reported negative.
  const on = swapped('VCC');
  const right = solve(lowSide(N7000, 'VCC'));
  assert.ok(Math.abs(q1(on).amps + q1(right).amps) < 1e-9);
  assert.ok(Math.abs(q1(on).volts + q1(right).volts) < 1e-9);
  assert.deepEqual(on.warnings, []);
  // Off: the model passes nothing, a real MOSFET's body diode would.
  const off = swapped('GND');
  assert.ok(Math.abs(dev(off, 'D1').amps) < 1e-6);
  assert.equal(off.warnings.length, 1);
  assert.match(off.warnings[0], /^Q1 has its drain 4\.\d+ V below its source: a real MOSFET conducts through its body diode there, which is not modelled$/);
});

test('a drain current above the part\'s limit is said', () => {
  // A 2N7000 (200 mA) switching 10 Ω on 5 V: 5/(10 + 1.5) is about 0.43 A.
  const r = solve(biased('5V', '10'));
  assert.ok(q1(r).amps > 0.4 && q1(r).amps < 0.45, `Id ${q1(r).amps} A`);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^Q1 carries 4\d\d(\.\d+)? mA in its drain, above its 200(\.0+)? mA limit$/);
});

test('the model: its regions, its symmetry and its slopes', () => {
  const p = K7000;
  assert.equal(mosPoint(p, p.vth, 5).region, 'off', 'at the threshold exactly it is off');
  assert.equal(mosPoint(p, p.vth + 1, 0.999).region, 'triode');
  assert.equal(mosPoint(p, p.vth + 1, 1).region, 'saturation', 'Vds = Vov is saturation');
  // The two expressions meet at Vds = Vov.
  assert.ok(Math.abs(mosPoint(p, p.vth + 1, 1).id - mosPoint(p, p.vth + 1, 1 - 1e-9).id) < 1e-8);
  assert.ok(Math.abs(mosPoint(p, p.vth + 1, 1).id - (p.kp / 2 + 1e-12)) < 1e-15);
  // Drain and source change places: the same current the other way.
  const fwd = mosPoint(p, 4, 0.3), rev = mosPoint(p, 4 - 0.3, -0.3);
  assert.ok(Math.abs(fwd.id + rev.id) < 1e-15);
  // gm and gds are the slopes of the current, in every region and both ways round.
  const h = 1e-6;
  for (const [vgs, vds] of [[1, 3], [3, 0.2], [3, 2], [5, 5], [3, -0.2], [1, -3], [-1, -4], [0, 0.5]]) {
    const at = mosPoint(p, vgs, vds);
    const gm = (mosPoint(p, vgs + h, vds).id - mosPoint(p, vgs - h, vds).id) / (2 * h);
    const gds = (mosPoint(p, vgs, vds + h).id - mosPoint(p, vgs, vds - h).id) / (2 * h);
    assert.ok(Math.abs(at.gm - gm) < 1e-6, `gm at ${vgs}, ${vds}: ${at.gm} against ${gm}`);
    assert.ok(Math.abs(at.gds - gds) < 1e-6, `gds at ${vgs}, ${vds}: ${at.gds} against ${gds}`);
  }
});

test('a transistor and a MOSFET on one board', () => {
  // A BC547 inverts the input for the MOSFET's gate: base driven, the
  // collector is low and the MOSFET off; base grounded, the 10 kΩ pull-up
  // puts 5 V on the gate and the LED lights.
  const mixed = (base: 'VCC' | 'GND') => solve(board(
    [SUPPLY('v1', '5V'), GND, R('r1', '220'), R('rb', '10k'), R('rc', '10k'), LED, N7000, part({ id: 'q2', type: 'npn', name: 'Transistor', value: 'BC547' })],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'rc.Pin1', ...(base === 'VCC' ? ['rb.Pin1'] : [])],
      GND: ['g1.GND', 'q1.S', 'q2.E', ...(base === 'GND' ? ['rb.Pin1'] : [])],
      BASE: ['rb.Pin2', 'q2.B'],
      GATE: ['rc.Pin2', 'q2.C', 'q1.G'],
      A: ['r1.Pin2', 'd1.A'],
      K: ['d1.K', 'q1.D'],
    },
  ));
  const lit = mixed('GND');
  assert.ok(near(dev(lit, 'D1').amps, ledAlone(), 0.1));
  assert.deepEqual(lit.devices.map((d) => `${d.ref} ${d.kind} ${d.region || ''}`.trim()), ['D1 led', 'Q1 mosfet triode', 'Q2 bjt off']);
  const dark = mixed('VCC');
  assert.ok(Math.abs(dev(dark, 'D1').amps) < 1e-6);
  assert.deepEqual([dev(dark, 'Q1').region, dev(dark, 'Q2').region], ['off', 'saturated']);
});
