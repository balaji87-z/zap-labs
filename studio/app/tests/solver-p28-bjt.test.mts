// P28 A-08: a bipolar transistor in the DC solver (Ebers-Moll transport
// model). Each circuit is checked against a calculation written out here,
// made from the model's own equations and the parameters in devices.ts.
// Run: node --test studio/app/tests/solver-p28-bjt.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { bjtPoint, bjtRegion, solveDc, VT } from '../src/canvas/solver.ts';
import { bjtParams, GENERIC_BJT_NOTE } from '../src/canvas/devices.ts';

type Part = { id: string; type: string; name: string; value?: string };
const part = (p: Part) => ({ x: 0, y: 0, ...p });
const SUPPLY = (id: string, volts: string) => part({ id, type: 'supply', name: id.toUpperCase(), value: volts });
const GND = part({ id: 'g1', type: 'generic', name: 'GND' });
const R = (id: string, value: string) => part({ id, type: 'resistor', name: id.toUpperCase(), value });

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
const solve = (d: Design) => {
  const r = solveDc(d, refs(d));
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) throw new Error(r.reason);
  return r;
};
const volts = (r: ReturnType<typeof solve>, net: string): number => {
  const n = r.nodes.find((x) => x.net === net);
  assert.ok(n, `net ${net} is in the result`);
  return n!.volts;
};
const q1 = (r: ReturnType<typeof solve>) => {
  const d = r.devices.find((x) => x.ref === 'Q1');
  assert.ok(d, 'Q1 is reported');
  assert.equal(d!.kind, 'bjt');
  return d!;
};

const NPN = part({ id: 'q1', type: 'npn', name: 'Transistor', value: '2N2222' });
const PNP = part({ id: 'q1', type: 'pnp', name: 'Transistor', value: '2N3906' });

// A switch: the load resistor in the collector, the base fed through a
// resistor, the emitter on its own rail. `rail` is the emitter's rail and the
// other one feeds the load: ground and 5 V for an NPN, 5 V and ground for a PNP.
const switchBoard = (q: ReturnType<typeof part>, baseTo: 'VCC' | 'GND', npn: boolean): Design => board(
  [SUPPLY('v1', '5V'), GND, R('rc', '1k'), R('rb', '10k'), q],
  {
    VCC: ['v1.VCC', npn ? 'rc.Pin1' : 'q1.E', ...(baseTo === 'VCC' ? ['rb.Pin1'] : [])],
    GND: ['g1.GND', npn ? 'q1.E' : 'rc.Pin1', ...(baseTo === 'GND' ? ['rb.Pin1'] : [])],
    COL: ['rc.Pin2', 'q1.C'],
    BASE: ['rb.Pin2', 'q1.B'],
  },
);

// The collector-emitter voltage of a saturated transistor, from the model
// with both exponentials far above 1. With X = Is·e^(Vbe/Vt) and
// Y = Is·e^(Vbc/Vt):
//   Ic = X − Y·(1 + 1/βR)        Ib = X/βF + Y/βR
// so Y = (Ib − Ic/βF) / ((1 + 1/βR)/βF + 1/βR), X = Ic + Y·(1 + 1/βR), and
// Vce = Vbe − Vbc = Vt·ln(X/Y).
const vceSat = (ic: number, ib: number, bf: number, br: number): number => {
  const y = (ib - ic / bf) / ((1 + 1 / br) / bf + 1 / br);
  return VT * Math.log((ic + y * (1 + 1 / br)) / y);
};

test('(a) an NPN with its base fed from the supply is saturated', () => {
  const r = solve(switchBoard(NPN, 'VCC', true));
  const d = q1(r);
  // By hand: the base is one junction above ground, about 0.7 V, so
  // Ib = (5 − 0.7)/10 k = 0.43 mA. The 2N2222's gain of 75 would pass 32 mA,
  // but 1 kΩ from 5 V can supply only 5 mA: the transistor is saturated, its
  // collector within 0.3 V of ground, and Ic = (5 − 0.2)/1 k = 4.8 mA.
  assert.equal(d.region, 'saturated');
  assert.ok(d.volts < 0.3, `Vce ${d.volts} V`);
  assert.ok(Math.abs(d.amps - 0.0048) < 0.05 * 0.0048, `Ic ${d.amps} A`);
  // The reported figures are the board's: Vce is the collector net, and Ic
  // is what the load resistor carries.
  assert.ok(Math.abs(d.volts - volts(r, 'COL')) < 1e-9);
  assert.ok(Math.abs(d.amps - (5 - volts(r, 'COL')) / 1000) < 1e-8);
  // And Vce is the model's saturation voltage for these two currents.
  const ib = (5 - volts(r, 'BASE')) / 10000;
  const { bf, br } = bjtParams('2N2222', '').p;
  assert.ok(Math.abs(d.volts - vceSat(d.amps, ib, bf, br)) < 1e-4, `Vce ${d.volts} V, by hand ${vceSat(d.amps, ib, bf, br)} V`);
  assert.deepEqual(r.warnings, [], 'a named part with every pin wired says nothing');
});

test('(b) an NPN with its base grounded is off', () => {
  const r = solve(switchBoard(NPN, 'GND', true));
  const d = q1(r);
  assert.equal(d.region, 'off');
  assert.ok(Math.abs(d.amps) < 1e-6, `Ic ${d.amps} A`);
  // No current in the load, so the collector sits at the supply.
  assert.ok(Math.abs(volts(r, 'COL') - 5) < 1e-3, `collector ${volts(r, 'COL')} V`);
  assert.ok(Math.abs(d.volts - 5) < 1e-3);
});

// An emitter follower: the collector on the 5 V rail, the base held by a
// second supply, 1 kΩ from the emitter to the other rail.
const follower = (q: ReturnType<typeof part>, base: string, npn: boolean): Design => board(
  [SUPPLY('v1', '5V'), SUPPLY('v2', base), GND, R('re', '1k'), q],
  {
    VCC: ['v1.VCC', npn ? 'q1.C' : 're.Pin1'],
    GND: ['g1.GND', npn ? 're.Pin1' : 'q1.C'],
    BASE: ['v2.VCC', 'q1.B'],
    OUT: ['re.Pin2', 'q1.E'],
  },
);

// The follower's output by hand: Vout = Vb − Vbe, where Vbe is the voltage
// at which the emitter current (Vout/Re) flows. In the active region
// Ie = Is·e^(Vbe/Vt)·(1 + 1/βF), so Vbe = Vt·ln(Vout / (Re·Is·(1 + 1/βF))).
// The two are repeated until they agree.
const followerOut = (vb: number, re: number, is: number, bf: number): number => {
  let out = vb - 0.7;
  for (let i = 0; i < 50; i++) out = vb - VT * Math.log(out / (re * is * (1 + 1 / bf)));
  return out;
};

test('(c) an NPN emitter follower sits one junction below its base', () => {
  const r = solve(follower(NPN, '3V', true));
  const d = q1(r);
  // By hand, roughly: 3 V − 0.65 V = 2.35 V.
  assert.ok(Math.abs(volts(r, 'OUT') - 2.35) < 0.1, `out ${volts(r, 'OUT')} V`);
  assert.equal(d.region, 'active');
  const { is, bf } = bjtParams('2N2222', '').p;
  assert.ok(Math.abs(volts(r, 'OUT') - followerOut(3, 1000, is, bf)) < 1e-5, `out ${volts(r, 'OUT')} V, by hand ${followerOut(3, 1000, is, bf)} V`);
  // The collector carries the emitter current less the base's share.
  assert.ok(Math.abs(d.amps - (volts(r, 'OUT') / 1000) * (bf / (bf + 1))) < 1e-8, `Ic ${d.amps} A`);
  assert.ok(Math.abs(d.volts - (5 - volts(r, 'OUT'))) < 1e-9);
});

test('(d) a PNP is the same three circuits mirrored about the rails', () => {
  // Saturated: emitter on 5 V, base pulled to ground, load to ground.
  const on = solve(switchBoard(PNP, 'GND', false));
  assert.equal(q1(on).region, 'saturated');
  assert.ok(q1(on).volts > 0 && q1(on).volts < 0.3, `Vec ${q1(on).volts} V`);
  assert.ok(Math.abs(q1(on).amps - 0.0048) < 0.05 * 0.0048, `Ic ${q1(on).amps} A`);
  assert.ok(Math.abs(volts(on, 'COL') - (5 - q1(on).volts)) < 1e-9, 'the collector is just below the supply');
  assert.ok(Math.abs(q1(on).amps - volts(on, 'COL') / 1000) < 1e-8, 'the load carries the collector current');
  const ib = volts(on, 'BASE') / 10000;
  const { bf, br, is } = bjtParams('2N3906', '').p;
  assert.ok(Math.abs(q1(on).volts - vceSat(q1(on).amps, ib, bf, br)) < 1e-4);

  // Off: base on the emitter's rail.
  const off = solve(switchBoard(PNP, 'VCC', false));
  assert.equal(q1(off).region, 'off');
  assert.ok(Math.abs(q1(off).amps) < 1e-6, `Ic ${q1(off).amps} A`);
  assert.ok(Math.abs(volts(off, 'COL')) < 1e-3);

  // Follower: base at 2 V, the emitter one junction above it, 5 − 2.35 = 2.65 V.
  const fol = solve(follower(PNP, '2V', false));
  assert.ok(Math.abs(volts(fol, 'OUT') - 2.65) < 0.1, `out ${volts(fol, 'OUT')} V`);
  assert.equal(q1(fol).region, 'active');
  assert.ok(Math.abs((5 - volts(fol, 'OUT')) - followerOut(3, 1000, is, bf)) < 1e-5);
  assert.ok(q1(fol).amps > 0 && q1(fol).volts > 0, 'a PNP reports its current and voltage positive when it conducts');
});

test('an NPN and a PNP with the same figures are mirror images', () => {
  // The 2N3904 and the 2N3906 have the same gain here (100), so the PNP board
  // is the NPN board with every voltage measured from the other rail.
  const n = solve(switchBoard(part({ id: 'q1', type: 'npn', name: 'T', value: '2N3904' }), 'VCC', true));
  const p = solve(switchBoard(part({ id: 'q1', type: 'pnp', name: 'T', value: '2N3906' }), 'GND', false));
  for (const net of ['COL', 'BASE']) assert.ok(Math.abs(volts(n, net) - (5 - volts(p, net))) < 1e-6, net);
  assert.ok(Math.abs(q1(n).amps - q1(p).amps) < 1e-9);
  assert.ok(Math.abs(q1(n).volts - q1(p).volts) < 1e-6);
});

test('(e) a transistor with its base not connected is left out, and the rest solves', () => {
  // The divider beside it is untouched; the transistor's collector and
  // emitter are on the two rails, so no node hangs on it.
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '10k'), NPN],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'q1.C'],
      MID: ['r1.Pin2', 'r2.Pin1'],
      GND: ['g1.GND', 'r2.Pin2', 'q1.E'],
    },
  );
  const r = solve(d);
  assert.ok(Math.abs(volts(r, 'MID') - 2.5) < 1e-6);
  assert.deepEqual(r.warnings, ['Q1: the base is not connected, so the transistor is left out']);
  assert.equal(r.devices.length, 0, 'a transistor that is left out reports no current');
  assert.ok(Math.abs(r.sources[0].amps - 5 / 20000) < 1e-9, 'and draws none');
});

test('each pin that is not connected is named', () => {
  const wired = (pins: string[]) => board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), NPN],
    { VCC: ['v1.VCC', 'r1.Pin1', ...pins.slice(0, 1)], GND: ['g1.GND', 'r1.Pin2', ...pins.slice(1, 2)] },
  );
  assert.deepEqual(solve(wired(['q1.B', 'q1.E'])).warnings, ['Q1: the collector is not connected, so the transistor is left out']);
  assert.deepEqual(solve(wired(['q1.C'])).warnings, ['Q1: the base and the emitter are not connected, so the transistor is left out']);
  assert.deepEqual(solve(wired([])).warnings, ['Q1: the base, the collector and the emitter are not connected, so the transistor is left out']);
  // A pin by another name is not one of the three the symbol draws.
  assert.deepEqual(solve(wired(['q1.Base', 'q1.E'])).warnings, ['Q1: the base and the collector are not connected, so the transistor is left out']);
});

test('a board cut in two by a transistor left out is refused, and the transistor is named', () => {
  const d = switchBoard(NPN, 'VCC', true);
  d.nets = d.nets!.filter((n) => n.name !== 'BASE');
  d.components = d.components!.filter((c) => c.id !== 'rb');
  const r = solveDc(d, refs(d));
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'singular');
  // The transistor was the only way from the supply to ground.
  assert.equal(r.reason, 'The circuit does not solve: every supply is cut off from ground. Q1 is left out because a pin is not connected, so nodes beyond it float. Check the wiring, then re-run.');

  // With a divider beside it the supply has a path: the board solves, the
  // load carries nothing and the collector sits at the supply.
  d.components!.push(R('r1', '10k'), R('r2', '10k'));
  d.nets!.find((n) => n.name === 'VCC')!.connections.push({ componentId: 'r1', pinId: 'Pin1' });
  d.nets!.find((n) => n.name === 'GND')!.connections.push({ componentId: 'r2', pinId: 'Pin2' });
  d.nets!.push({ id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] });
  const beside = solve(d);
  assert.ok(Math.abs(volts(beside, 'COL') - 5) < 1e-6);
  assert.deepEqual(beside.warnings, ['Q1: the base is not connected, so the transistor is left out']);
});

test('NPN or PNP is what the schematic draws, whatever the value says', () => {
  // Typed PNP with no part number: the parameters alone would call it an NPN.
  assert.equal(bjtParams('', 'Transistor').p.polarity, 1);
  const typed = solve(switchBoard(part({ id: 'q1', type: 'pnp', name: 'Transistor' }), 'GND', false));
  assert.equal(q1(typed).region, 'saturated');
  assert.ok(Math.abs(q1(typed).amps - 0.0048) < 0.05 * 0.0048);
  assert.deepEqual(typed.warnings, [`Q1: ${GENERIC_BJT_NOTE}`], 'the generic note, once');
  // The same part on the NPN's board conducts nothing: it is a PNP there too.
  const wrongWay = solve(switchBoard(part({ id: 'q1', type: 'pnp', name: 'Transistor' }), 'VCC', true));
  assert.ok(Math.abs(q1(wrongWay).amps) < 1e-6, `Ic ${q1(wrongWay).amps} A`);

  // Typed NPN with a PNP's number: solved as the NPN that is drawn, and said.
  const clash = solve(switchBoard(part({ id: 'q1', type: 'npn', name: 'Transistor', value: '2N3906' }), 'VCC', true));
  assert.equal(q1(clash).region, 'saturated');
  assert.deepEqual(clash.warnings, ['Q1: drawn as an NPN transistor, but its part number is a PNP one; it is solved as drawn, with that part\'s gain']);
  const other = solve(switchBoard(part({ id: 'q1', type: 'pnp', name: 'Transistor', value: 'BC547' }), 'GND', false));
  assert.deepEqual(other.warnings, ['Q1: drawn as a PNP transistor, but its part number is an NPN one; it is solved as drawn, with that part\'s gain']);

  // By part number alone, in the name: a BC557 is a PNP.
  const named = solve(switchBoard(part({ id: 'q1', type: 'generic', name: 'BC557' }), 'GND', false));
  assert.equal(q1(named).region, 'saturated');
  assert.deepEqual(named.warnings, []);
});

test('a transistor in its active region passes its gain times the base current', () => {
  // 1 MΩ into the base: Ib = (5 − Vbe)/1 M is about 4.4 µA, and 75 times
  // that through 1 kΩ drops a third of a volt, so the collector stays high.
  const d = switchBoard(NPN, 'VCC', true);
  d.components!.find((c) => c.id === 'rb')!.value = '1M';
  const r = solve(d);
  const ib = (5 - volts(r, 'BASE')) / 1e6;
  assert.equal(q1(r).region, 'active');
  assert.ok(Math.abs(q1(r).amps / ib - 75) < 1e-3, `Ic/Ib ${q1(r).amps / ib}`);
  assert.ok(Math.abs(volts(r, 'BASE') - VT * Math.log(q1(r).amps / 1e-14)) < 1e-6, 'Vbe is the voltage the model gives that current at');
});

test('the supply delivers what the three terminals take', () => {
  // Emitter current = collector current + base current, read off the board:
  // the 5 V supply feeds both resistors and nothing else.
  const r = solve(switchBoard(NPN, 'VCC', true));
  const ic = (5 - volts(r, 'COL')) / 1000, ib = (5 - volts(r, 'BASE')) / 10000;
  assert.ok(Math.abs(r.sources.find((s) => s.ref === 'V1')!.amps - (ic + ib)) < 1e-9);
  const at = bjtPoint(bjtParams('2N2222', '').p, volts(r, 'BASE'), volts(r, 'BASE') - volts(r, 'COL'));
  assert.ok(Math.abs(at.ic - ic) < 1e-8 && Math.abs(at.ib - ib) < 1e-8, 'the model gives the board\'s currents at the board\'s voltages');
  assert.ok(Math.abs(at.ic + at.ib + at.ie) < 1e-15, 'the three currents sum to nothing');
});

test('a transistor wired as a diode is one', () => {
  // Base tied to collector: Vbc = 0, so the current is Is·(e^(V/Vt) − 1)·(1 + 1/βF).
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '1k'), NPN],
    { VCC: ['v1.VCC', 'r1.Pin1'], A: ['r1.Pin2', 'q1.B', 'q1.C'], GND: ['g1.GND', 'q1.E'] },
  );
  const r = solve(d);
  const v = volts(r, 'A');
  const i = (5 - v) / 1000;
  assert.ok(v > 0.6 && v < 0.75, `one junction, ${v} V`);
  assert.ok(Math.abs(i - 1e-14 * (Math.exp(v / VT) - 1) * (1 + 1 / 75)) < 1e-8);
  assert.equal(q1(r).region, 'active');
});

test('a transistor lights an LED that the base current alone could not', () => {
  // A red LED and 220 Ω in the collector of a saturated BC547, the base fed
  // through 10 kΩ: about (5 − 2.0 − 0.1)/220 = 13 mA in the LED, thirty
  // times the 0.43 mA base current.
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '220'), R('rb', '10k'), part({ id: 'd1', type: 'led', name: 'LED', value: 'red' }),
      part({ id: 'q1', type: 'npn', name: 'Transistor', value: 'BC547' })],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'rb.Pin1'],
      LED: ['r1.Pin2', 'd1.A'],
      COL: ['d1.K', 'q1.C'],
      BASE: ['rb.Pin2', 'q1.B'],
      GND: ['g1.GND', 'q1.E'],
    },
  );
  const r = solve(d);
  const led = r.devices.find((x) => x.ref === 'D1')!;
  assert.equal(led.kind, 'led');
  assert.ok(led.amps > 0.011 && led.amps < 0.015, `LED ${led.amps} A`);
  assert.equal(q1(r).region, 'saturated');
  assert.ok(Math.abs(q1(r).amps - led.amps) < 1e-8, 'the collector carries the LED\'s current');
  assert.deepEqual(r.devices.map((x) => x.ref), ['D1', 'Q1']);
});

test('a collector current above the part\'s limit is said', () => {
  // A BC547 (100 mA) switching 47 Ω on 12 V: about 12/47 = 255 mA.
  const d = switchBoard(part({ id: 'q1', type: 'npn', name: 'Transistor', value: 'BC547' }), 'VCC', true);
  d.components!.find((c) => c.id === 'v1')!.value = '12V';
  d.components!.find((c) => c.id === 'rc')!.value = '47';
  d.components!.find((c) => c.id === 'rb')!.value = '1k';
  const r = solve(d);
  assert.ok(q1(r).amps > 0.24 && q1(r).amps < 0.256, `Ic ${q1(r).amps} A`);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^Q1 carries 25\d(\.\d+)? mA in its collector, above its 100(\.0+)? mA limit$/);
  // Within the limit nothing is said (test (a): 4.8 mA in a 600 mA part).
});

test('a transistor wired with its collector and emitter swapped says so', () => {
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('rc', '1k'), R('rb', '10k'), NPN],
    { VCC: ['v1.VCC', 'rc.Pin1', 'rb.Pin1'], COL: ['rc.Pin2', 'q1.E'], BASE: ['rb.Pin2', 'q1.B'], GND: ['g1.GND', 'q1.C'] },
  );
  const r = solve(d);
  // The reverse gain is 1: the load carries what the base takes, not 75
  // times it, and both leave by the collector pin.
  const load = (5 - volts(r, 'COL')) / 1000, ib = (5 - volts(r, 'BASE')) / 10000;
  assert.ok(Math.abs(load / ib - 1) < 1e-6, `load ${load} A, base ${ib} A`);
  assert.ok(Math.abs(q1(r).amps + load + ib) < 1e-9, 'the collector current is reported negative');
  assert.deepEqual(r.warnings, ['Q1 conducts backwards: check that its collector and its emitter are not swapped']);
});

test('a base fed with nothing to limit its current is refused, never given a number', () => {
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('rc', '1k'), NPN],
    { VCC: ['v1.VCC', 'rc.Pin1', 'q1.B'], COL: ['rc.Pin2', 'q1.C'], GND: ['g1.GND', 'q1.E'] },
  );
  const r = solveDc(d, refs(d));
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'no-converge');
  assert.equal(r.reason, 'The nonlinear solve did not settle in 50 steps (Q1) — check for impossible loops (a junction driven past both rails, a transistor\'s base fed from a supply or a pin with no resistor), then re-run.');
});

test('the regions', () => {
  assert.equal(bjtRegion(0, -5), 'off');
  assert.equal(bjtRegion(0.39, 0), 'off');
  assert.equal(bjtRegion(0.65, -2), 'active');
  assert.equal(bjtRegion(0.65, 0.4), 'active', 'the base-collector junction at exactly 0.4 V does not conduct yet');
  assert.equal(bjtRegion(0.7, 0.6), 'saturated');
});
