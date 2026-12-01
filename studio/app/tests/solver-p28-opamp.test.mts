// P28 A-10: an op-amp in the DC solver. So far steps 1 and 2 of the task: the
// op-amp is found by its five pins, one that cannot be solved as it is wired
// says why, and one that can is a voltage source set by its inputs and
// stopped short of its supply pins. Each circuit is checked against a
// calculation written out here, made from the model's own equation and the
// parameters in devices.ts. The result does not yet report the op-amp itself
// (steps 4 and 5).
// Run: node --test studio/app/tests/solver-p28-opamp.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { opampNets, opampOut, solveDc, solveTransient, solveAc } from '../src/canvas/solver.ts';
import type { PinSource } from '../src/canvas/solver.ts';
import { opampParams, GENERIC_OPAMP_NOTE } from '../src/canvas/devices.ts';
import { SYMBOLS } from '../../site/js/viewer/schematic.mjs';

const at = (pairs: Record<string, string>) => Object.entries(pairs).map(([pin, net]) => ({ pin, net }));
const FIVE = { 'IN+': 'in', 'IN-': 'fb', OUT: 'out', 'V+': 'vcc', 'V-': 'gnd' };
const without = (...pins: string[]) => at(Object.fromEntries(Object.entries(FIVE).filter(([pin]) => !pins.includes(pin))));

test('the five pins are the ones the symbol draws', () => {
  assert.deepEqual(Object.keys(SYMBOLS.opamp.pins).sort(), Object.keys(FIVE).sort());
});

test('an op-amp with its five pins on nets gives the net of each', () => {
  assert.deepEqual(opampNets(at(FIVE)), { nets: { inP: 'in', inN: 'fb', out: 'out', vp: 'vcc', vn: 'gnd' } });
  // Whatever order they were wired in, and with other pins beside them.
  assert.deepEqual(opampNets([{ pin: 'NC', net: 'x' }, ...at(FIVE).reverse()]), { nets: { inP: 'in', inN: 'fb', out: 'out', vp: 'vcc', vn: 'gnd' } });
  // A follower has two pins on one net.
  assert.deepEqual(opampNets(at({ ...FIVE, 'IN-': 'out' })), { nets: { inP: 'in', inN: 'out', out: 'out', vp: 'vcc', vn: 'gnd' } });
});

test('an op-amp with no supply is refused, and the pin is named', () => {
  assert.deepEqual(opampNets(without('V+')), { refused: 'the op-amp has no supply on V+, so its output is unknown' });
  assert.deepEqual(opampNets(without('V-')), { refused: 'the op-amp has no supply on V−, so its output is unknown' });
  assert.deepEqual(opampNets(without('V+', 'V-')), { refused: 'the op-amp has no supply on V+ and V−, so its output is unknown' });
  // The supply is said first, whatever else is missing.
  assert.deepEqual(opampNets(without('V-', 'IN+', 'OUT')), { refused: 'the op-amp has no supply on V−, so its output is unknown' });
  assert.deepEqual(opampNets([]), { refused: 'the op-amp has no supply on V+ and V−, so its output is unknown' });
  assert.deepEqual(opampNets(undefined), { refused: 'the op-amp has no supply on V+ and V−, so its output is unknown' });
});

test('an input or the output on nothing is refused too', () => {
  assert.deepEqual(opampNets(without('IN+')), { refused: 'the op-amp\'s IN+ is not connected, so its output is unknown' });
  assert.deepEqual(opampNets(without('IN-')), { refused: 'the op-amp\'s IN− is not connected, so its output is unknown' });
  assert.deepEqual(opampNets(without('IN+', 'IN-')), { refused: 'the op-amp\'s IN+ and IN− are not connected, so its output is unknown' });
  assert.deepEqual(opampNets(without('OUT')), { refused: 'the op-amp\'s output is not connected, so it is left out' });
  assert.deepEqual(opampNets(without('IN+', 'OUT')), { refused: 'the op-amp\'s IN+ is not connected, so its output is unknown' });
});

test('a pin by another name is not one of the five', () => {
  // The symbol draws V+ and V-; VCC, a typographic minus or another case is
  // a sixth pin there, and no supply here.
  for (const [wrong, pin, said] of [['VCC', 'V+', 'V+'], ['V−', 'V-', 'V−'], ['v-', 'V-', 'V−'], ['VEE', 'V-', 'V−']]) {
    const pins = at(Object.fromEntries(Object.entries(FIVE).map(([name, net]) => [name === pin ? wrong : name, net])));
    assert.deepEqual(opampNets(pins), { refused: `the op-amp has no supply on ${said}, so its output is unknown` }, wrong);
  }
  const plus = at(Object.fromEntries(Object.entries(FIVE).map(([name, net]) => [name === 'IN+' ? '+' : name, net])));
  assert.deepEqual(opampNets(plus), { refused: 'the op-amp\'s IN+ is not connected, so its output is unknown' });
});

// A divider, 5 V over two 10 kΩ, with an op-amp beside it: IN+ on the
// middle, the output fed back to IN-, supplied from the two rails.
type Part = { id: string; type: string; name: string; value?: string };
const part = (p: Part) => ({ x: 0, y: 0, ...p });
const OPAMP = part({ id: 'u1', type: 'opamp', name: 'Op-amp', value: 'LM358' });
const follower = (leave: string[] = [], opamp = OPAMP): Design => {
  const nets: Record<string, string[]> = {
    VCC: ['v1.VCC', 'r1.Pin1', 'u1.V+'],
    MID: ['r1.Pin2', 'r2.Pin1', 'u1.IN+'],
    GND: ['g1.GND', 'r2.Pin2', 'u1.V-'],
    OUT: ['u1.OUT', 'u1.IN-'],
  };
  return {
    components: [
      part({ id: 'v1', type: 'supply', name: 'V1', value: '5V' }), part({ id: 'g1', type: 'generic', name: 'GND' }),
      part({ id: 'r1', type: 'resistor', name: 'R1', value: '10k' }), part({ id: 'r2', type: 'resistor', name: 'R2', value: '10k' }), opamp,
    ],
    nets: Object.entries(nets).map(([name, pins]) => ({
      id: name.toLowerCase(),
      name,
      connections: pins.filter((p) => !leave.includes(p)).map((p) => { const [componentId, pinId] = p.split('.'); return { componentId, pinId }; }),
    })),
  };
};
const refs = new Map([['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['r2', 'R2'], ['u1', 'U1']]);
const dc = (d: Design) => {
  const r = solveDc(d, refs);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) throw new Error(r.reason);
  return r;
};

test('an op-amp with no supply says so in the DC result, and the rest solves', () => {
  const mid = (d: Design) => dc(d).nodes.find((n) => n.net === 'MID')!.volts;
  for (const [leave, said] of [
    [['u1.V+'], 'U1: the op-amp has no supply on V+, so its output is unknown'],
    [['u1.V-'], 'U1: the op-amp has no supply on V−, so its output is unknown'],
    [['u1.V+', 'u1.V-'], 'U1: the op-amp has no supply on V+ and V−, so its output is unknown'],
    [['u1.IN+'], 'U1: the op-amp\'s IN+ is not connected, so its output is unknown'],
    [['u1.IN-'], 'U1: the op-amp\'s IN− is not connected, so its output is unknown'],
    [['u1.OUT'], 'U1: the op-amp\'s output is not connected, so it is left out'],
  ] as Array<[string[], string]>) {
    const r = dc(follower(leave));
    // Said once, by the op-amp itself: it is not also in the list of parts with no model.
    assert.deepEqual(r.warnings, [said], leave.join(' '));
    assert.ok(Math.abs(mid(follower(leave)) - 2.5) < 1e-6, 'the divider is not loaded');
    assert.equal(r.devices.length, 0);
  }
});

test('an op-amp with every pin wired is solved, and is not named as a part with no model', () => {
  const r = dc(follower());
  assert.deepEqual(r.warnings, [], 'a named part with every pin wired says nothing');
  // The inputs take no current: the divider is at its unloaded 2.5 V.
  assert.ok(Math.abs(r.nodes.find((n) => n.net === 'MID')!.volts - 2.5) < 1e-6);
  // By hand: Vout = A0·(2.5 − Vout), so Vout = 2.5·A0/(1 + A0) = 2.499975 V.
  const out = r.nodes.find((n) => n.net === 'OUT')!.volts;
  assert.ok(Math.abs(out - 2.5 * 1e5 / (1 + 1e5)) < 1e-6, `OUT ${out} V`);
});

test('by part number alone it is an op-amp, and is refused the same way', () => {
  const named = part({ id: 'u1', type: 'generic', name: 'LM358' });
  assert.deepEqual(dc(follower(['u1.V-'], named)).warnings, ['U1: the op-amp has no supply on V−, so its output is unknown']);
});

test('a board cut in two by an op-amp that is left out is refused, and the op-amp is named', () => {
  // The supply reaches ground only through the op-amp's pins here.
  const d = follower(['u1.V-', 'r2.Pin2']);
  const r = solveDc(d, refs);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.reason, 'The circuit does not solve: every supply is cut off from ground. U1: the op-amp has no supply on V−, so its output is unknown. Check the wiring, then re-run.');
});

test('the transient and the AC sweep are as they were: the op-amp is open and named', () => {
  for (const leave of [[], ['u1.V-']]) {
    const t = solveTransient(follower(leave), refs, { stop: 0.001, dt: 0.0001 });
    assert.equal(t.ok, true);
    if (t.ok) assert.ok(t.warnings.some((w) => /no model yet/.test(w) && w.includes('U1 · Op-amp (opamp)')), 'transient');
    const d = follower(leave);
    d.components![0] = part({ id: 'v1', type: 'supply', name: 'V1', value: 'sine 1 1000' });
    const a = solveAc(d, refs, { probe: 'mid', source: 'v1', fStart: 10, fStop: 1e4, perDecade: 5 });
    assert.equal(a.ok, true);
    if (a.ok) assert.ok(a.warnings.some((w) => /no model yet/.test(w) && w.includes('U1 · Op-amp (opamp)')), 'AC');
  }
});

// ── Step 2: the output as a voltage source ──────────────────────────────────

const SUPPLY = (id: string, volts: string) => part({ id, type: 'supply', name: id.toUpperCase(), value: volts });
const GND = part({ id: 'g1', type: 'generic', name: 'GND' });
const R = (id: string, value: string) => part({ id, type: 'resistor', name: id.toUpperCase(), value });
const TL072 = part({ id: 'u1', type: 'opamp', name: 'Op-amp', value: 'TL072' });
const IDEAL = part({ id: 'u1', type: 'opamp', name: 'Op-amp' });
const K358 = opampParams('LM358', '').p;
const K072 = opampParams('TL072', '').p;

/** A board from its parts and its nets, each net a list of "part.pin". */
const board = (parts: ReturnType<typeof part>[], nets: Record<string, string[]>): Design => ({
  components: parts,
  nets: Object.entries(nets).map(([name, pins]) => ({
    id: name.toLowerCase(),
    name,
    connections: pins.map((pin) => { const [componentId, pinId] = pin.split('.'); return { componentId, pinId }; }),
  })),
});
const solve = (d: Design, pinSources?: PinSource[]) => {
  const r = solveDc(d, new Map(d.components!.map((c) => [c.id, c.id.toUpperCase()])), pinSources ? { pinSources } : undefined);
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
const gives = (r: Solved, ref: string): number => {
  const s = r.sources.find((x) => x.ref === ref);
  assert.ok(s, `${ref} is a source in the result`);
  return s!.amps;
};
const close = (got: number, want: number, by: number) => Math.abs(got - want) <= by;

test('the parameters the calculations below use are the datasheet rows', () => {
  assert.deepEqual([K358.a0, K358.headHigh, K358.headLow], [1e5, 1.5, 0.005]);
  assert.deepEqual([K072.a0, K072.headHigh, K072.headLow], [2e5, 1.5, 1.5]);
});

test('the output is A0 times the difference of the inputs, stopped at V− + headLow and V+ − headHigh', () => {
  // LM358 on 5 V and ground: 20 µV of difference asks for 2 V.
  assert.deepEqual(opampOut(K358, 2.00002, 2, 5, 0), { state: 'linear', volts: 1e5 * (2.00002 - 2) });
  // 10 mV asks for 1000 V: it stops 1.5 V below V+, or 5 mV above V−.
  assert.deepEqual(opampOut(K358, 2.51, 2.5, 5, 0), { state: 'high', volts: 3.5 });
  assert.deepEqual(opampOut(K358, 2.5, 2.51, 5, 0), { state: 'low', volts: 0.005 });
  // The limits follow the supply pins, wherever they are.
  assert.deepEqual(opampOut(K072, 1, 0, 9, -9), { state: 'high', volts: 7.5 });
  assert.deepEqual(opampOut(K072, 0, 1, 9, -9), { state: 'low', volts: -7.5 });
  // Equal inputs ask for 0 V, which is below what an LM358 on one supply reaches.
  assert.deepEqual(opampOut(K358, 1, 1, 5, 0), { state: 'low', volts: 0.005 });
  assert.deepEqual(opampOut(K072, 1, 1, 9, -9), { state: 'linear', volts: 0 });
  // With less across the supply pins than the two headrooms there is no output.
  assert.deepEqual(opampOut(K358, 1, 0, 1.5, 0), { state: 'starved' });
  assert.equal(opampOut(K358, 1, 0, 1.6, 0).state, 'high');
  assert.deepEqual(opampOut(K072, 1, 0, 1, -1), { state: 'starved' });
  assert.deepEqual(opampOut(K358, 1, 0, 0, 5), { state: 'starved' });
});

// The input from a second supply; the output fed back to IN- straight
// (a follower) or through `rf` over `rg` to ground.
const nonInverting = (input: string, opamp = OPAMP, gain?: { rf: string; rg: string }): Design => board(
  [SUPPLY('v1', '5V'), SUPPLY('v2', input), GND, opamp, ...(gain ? [R('rf', gain.rf), R('rg', gain.rg)] : [])],
  {
    VCC: ['v1.VCC', 'u1.V+'],
    IN: ['v2.VCC', 'u1.IN+'],
    OUT: ['u1.OUT', ...(gain ? ['rf.Pin1'] : ['u1.IN-'])],
    ...(gain ? { FB: ['rf.Pin2', 'rg.Pin1', 'u1.IN-'] } : {}),
    GND: ['g1.GND', 'u1.V-', ...(gain ? ['rg.Pin2'] : [])],
  },
);

test('(a) a follower of 2 V on a 5 V single supply gives 2.000 V', () => {
  const r = solve(nonInverting('2V'));
  // By hand: Vout = A0·(2 − Vout), so Vout = 2·A0/(1 + A0) = 1.99998 V.
  assert.ok(close(volts(r, 'OUT'), 2, 1e-3), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'OUT'), 2 * 1e5 / (1 + 1e5), 1e-6), `OUT ${volts(r, 'OUT')} V`);
  assert.deepEqual(r.warnings, []);
  // Nothing loads the output and the inputs take nothing.
  assert.ok(close(gives(r, 'V1'), 0, 1e-8) && close(gives(r, 'V2'), 0, 1e-8));
});

test('(b) a non-inverting stage of gain 11 with 0.2 V in gives 2.2 V', () => {
  const r = solve(nonInverting('0.2V', OPAMP, { rf: '10k', rg: '1k' }));
  // By hand: IN- is Vout/11, so Vout = A0·(0.2 − Vout/11) = 0.2·A0/(1 + A0/11)
  // = 2.199758 V.
  assert.ok(close(volts(r, 'OUT'), 2.2, 5e-3), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'OUT'), 0.2 * 1e5 / (1 + 1e5 / 11), 1e-6), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'FB'), volts(r, 'OUT') / 11, 1e-6), 'the divider is loaded by nothing');
  assert.deepEqual(r.warnings, []);
});

test('(c) the same with 1 V in on an LM358 stops at V+ − headHigh', () => {
  const r = solve(nonInverting('1V', OPAMP, { rf: '10k', rg: '1k' }));
  // It is asked for 11 V and has 5 − 1.5 = 3.5 V to give.
  assert.ok(close(volts(r, 'OUT'), 3.5, 1e-6), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'FB'), 3.5 / 11, 1e-6));
  // An MCP6002 stops 25 mV from the rail, and an ideal one at it.
  assert.ok(close(volts(solve(nonInverting('1V', part({ ...OPAMP, value: 'MCP6002' }), { rf: '10k', rg: '1k' })), 'OUT'), 4.975, 1e-6));
  assert.ok(close(volts(solve(nonInverting('1V', IDEAL, { rf: '10k', rg: '1k' })), 'OUT'), 5, 1e-6));
});

// 0.5 V through 1 kΩ to IN-, 10 kΩ back from the output, IN+ on ground, a
// 1 kΩ load from the output to ground; a TL072 on +9 V and −9 V.
const inverting = (input: string): Design => board(
  [SUPPLY('vp', '9V'), SUPPLY('vn', '-9V'), SUPPLY('v2', input), GND, R('r1', '1k'), R('rf', '10k'), R('rl', '1k'), TL072],
  {
    VCC: ['vp.VCC', 'u1.V+'],
    VEE: ['vn.VCC', 'u1.V-'],
    IN: ['v2.VCC', 'r1.Pin1'],
    FB: ['r1.Pin2', 'rf.Pin1', 'u1.IN-'],
    OUT: ['rf.Pin2', 'u1.OUT', 'rl.Pin1'],
    GND: ['g1.GND', 'u1.IN+', 'rl.Pin2'],
  },
);

test('(d) an inverting stage of gain −10 on ±9 V', () => {
  const r = solve(inverting('0.5V'));
  // By hand: IN- is −Vout/A0, and the current in 1 kΩ is the current in
  // 10 kΩ: (0.5 + Vout/A0)/1k = (−Vout/A0 − Vout)/10k, so
  // Vout = −5/(1 + 11/A0) = −4.999725 V.
  const out = -5 / (1 + 11 / 2e5);
  assert.ok(close(volts(r, 'OUT'), -5, 5e-3), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'OUT'), out, 1e-6), `OUT ${volts(r, 'OUT')} V`);
  assert.ok(close(volts(r, 'FB'), -out / 2e5, 1e-6), 'IN- is a virtual ground, 25 µV from it');
  assert.deepEqual(r.warnings, []);
  // The output takes in the load's current and the feedback's, and all of
  // it goes out at V−: the negative supply carries it, the positive one none.
  const taken = -out / 1000 + (-out / 2e5 - out) / 10000;
  assert.ok(close(gives(r, 'VN'), -taken, 1e-8), `VN ${gives(r, 'VN')} A, by hand ${-taken} A`);
  assert.ok(close(gives(r, 'VP'), 0, 1e-8), `VP ${gives(r, 'VP')} A`);
  assert.ok(close(gives(r, 'V2'), (0.5 + out / 2e5) / 1000, 1e-8));
});

test('(d) the other way round the output gives current, which comes in at V+', () => {
  const r = solve(inverting('-0.5V'));
  const out = 5 / (1 + 11 / 2e5);
  assert.ok(close(volts(r, 'OUT'), out, 1e-6), `OUT ${volts(r, 'OUT')} V`);
  const given = out / 1000 + (out + out / 2e5) / 10000;
  assert.ok(close(gives(r, 'VP'), given, 1e-8), `VP ${gives(r, 'VP')} A, by hand ${given} A`);
  assert.ok(close(gives(r, 'VN'), 0, 1e-8), `VN ${gives(r, 'VN')} A`);
});

test('(d) asked for more than the supply allows, it stops 1.5 V inside each rail', () => {
  assert.ok(close(volts(solve(inverting('2V')), 'OUT'), -7.5, 1e-6));
  assert.ok(close(volts(solve(inverting('-2V')), 'OUT'), 7.5, 1e-6));
  // Stopped, IN- is no longer a virtual ground: 2 V and −7.5 V across 11 kΩ.
  assert.ok(close(volts(solve(inverting('2V')), 'FB'), 2 - 9.5 / 11, 1e-6));
});

// Two supplies on the two inputs, nothing fed back.
const comparator = (plus: string, minus: string, opamp = OPAMP): Design => board(
  [SUPPLY('v1', '5V'), SUPPLY('v2', plus), SUPPLY('v3', minus), GND, opamp],
  { VCC: ['v1.VCC', 'u1.V+'], P: ['v2.VCC', 'u1.IN+'], N: ['v3.VCC', 'u1.IN-'], OUT: ['u1.OUT'], GND: ['g1.GND', 'u1.V-'] },
);

test('(e) a comparator with its inputs 10 mV apart saturates the right way', () => {
  assert.ok(close(volts(solve(comparator('2.51V', '2.5V')), 'OUT'), 3.5, 1e-6), 'IN+ above IN-: high');
  assert.ok(close(volts(solve(comparator('2.5V', '2.51V')), 'OUT'), 0.005, 1e-6), 'IN+ below IN-: low');
  // An ideal one reaches both rails, and says that it is ideal.
  const r = solve(comparator('2.51V', '2.5V', IDEAL));
  assert.ok(close(volts(r, 'OUT'), 5, 1e-6));
  assert.deepEqual(r.warnings, [`U1: ${GENERIC_OPAMP_NOTE}`]);
  assert.ok(close(volts(solve(comparator('2.5V', '2.51V', IDEAL)), 'OUT'), 0, 1e-6));
  // The LM393 says what the model gets wrong about it, once.
  const lm393 = solve(comparator('2.5V', '2.51V', part({ ...OPAMP, value: 'LM393' })));
  assert.ok(close(volts(lm393, 'OUT'), 0.15, 1e-6));
  assert.equal(lm393.warnings.length, 1);
  assert.match(lm393.warnings[0], /^U1: the LM393 is a comparator with an open-collector output/);
});

// The follower of the divider (above) with 1 kΩ from its output to ground
// or to 5 V.
const loaded = (to: 'gnd' | 'vcc'): Design => {
  const d = follower();
  d.components!.push(R('r3', '1k'));
  d.nets!.find((n) => n.id === 'out')!.connections!.push({ componentId: 'r3', pinId: 'Pin1' });
  d.nets!.find((n) => n.id === to)!.connections!.push({ componentId: 'r3', pinId: 'Pin2' });
  return d;
};

test('a load does not move the output, and its current is in the supply', () => {
  const out = 2.5 * 1e5 / (1 + 1e5);
  // To ground: the output gives Vout/1k, which comes in at V+, on top of the
  // divider's 5/20k.
  const down = dc(loaded('gnd'));
  assert.ok(close(down.nodes.find((n) => n.net === 'OUT')!.volts, out, 1e-6));
  assert.ok(close(down.sources.find((s) => s.ref === 'V1')!.amps, 5 / 20000 + out / 1000, 1e-8));
  // To 5 V: the load's (5 − Vout)/1k comes from the supply through the load
  // itself; the output takes it in and it goes out at V−, which is ground.
  const up = dc(loaded('vcc'));
  assert.ok(close(up.nodes.find((n) => n.net === 'OUT')!.volts, out, 1e-6));
  assert.ok(close(up.sources.find((s) => s.ref === 'V1')!.amps, 5 / 20000 + (5 - out) / 1000, 1e-8));
  assert.ok(close(up.nodes.find((n) => n.net === 'MID')!.volts, 2.5, 1e-6), 'the inputs still take nothing');
});

test('a supply pin fed through a resistor drops what the output gives', () => {
  // 100 Ω between the 5 V rail and V+; the follower of 2 V gives 2 mA to a
  // 1 kΩ load, which comes in through the 100 Ω.
  const d = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '2V'), GND, OPAMP, R('rs', '100'), R('rl', '1k')],
    {
      VCC: ['v1.VCC', 'rs.Pin1'], VP: ['rs.Pin2', 'u1.V+'], IN: ['v2.VCC', 'u1.IN+'],
      OUT: ['u1.OUT', 'u1.IN-', 'rl.Pin1'], GND: ['g1.GND', 'u1.V-', 'rl.Pin2'],
    },
  );
  const r = solve(d);
  const out = 2 * 1e5 / (1 + 1e5);
  assert.ok(close(volts(r, 'OUT'), out, 1e-6));
  assert.ok(close(volts(r, 'VP'), 5 - 100 * out / 1000, 1e-6), `V+ ${volts(r, 'VP')} V`);
  assert.deepEqual(r.warnings, []);
});

test('an input on a net that nothing holds is floating, and the op-amp is left out', () => {
  // IN+ on a capacitor to ground and nothing else: nothing sets that net.
  const d = follower(['u1.IN+']);
  d.components!.push(part({ id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' }));
  d.nets!.push({ id: 'p', name: 'P', connections: [{ componentId: 'u1', pinId: 'IN+' }, { componentId: 'c1', pinId: 'Pin1' }] });
  d.nets!.find((n) => n.id === 'gnd')!.connections!.push({ componentId: 'c1', pinId: 'Pin2' });
  const r = solveDc(d, new Map([...refs, ['c1', 'C1']]));
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.warnings, [
    'C1 is open at DC — it shapes nothing in this result',
    'U1: the op-amp\'s IN+ is floating, so its output is unknown',
  ]);
  assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined, 'no number is made up for its output');
  assert.ok(close(r.nodes.find((n) => n.net === 'MID')!.volts, 2.5, 1e-6));
});

test('the op-amp\'s own output holds the net it feeds back to', () => {
  // A follower's IN- is on nothing but the output (test (a)); through a
  // resistor it is held the same way.
  const d = nonInverting('2V', OPAMP, { rf: '10k', rg: '1k' });
  d.nets!.find((n) => n.id === 'gnd')!.connections = d.nets!.find((n) => n.id === 'gnd')!.connections!.filter((c) => c.componentId !== 'rg');
  const r = solve(d);
  // With Rg on nothing, no current is in Rf and the stage is a follower.
  assert.ok(close(volts(r, 'OUT'), 2 * 1e5 / (1 + 1e5), 1e-6));
  assert.ok(close(volts(r, 'FB'), volts(r, 'OUT'), 1e-6));
});

test('a supply pin on a net that nothing holds is no supply', () => {
  for (const [pin, said] of [['V+', 'V+'], ['V-', 'V−']]) {
    const d = follower([`u1.${pin}`]);
    d.components!.push(part({ id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' }));
    d.nets!.push({ id: 'p', name: 'P', connections: [{ componentId: 'u1', pinId: pin }, { componentId: 'c1', pinId: 'Pin1' }] });
    d.nets!.find((n) => n.id === 'gnd')!.connections!.push({ componentId: 'c1', pinId: 'Pin2' });
    const r = solveDc(d, new Map([...refs, ['c1', 'C1']]));
    assert.equal(r.ok, true, r.ok ? '' : r.reason);
    if (!r.ok) return;
    assert.deepEqual(r.warnings, [
      'C1 is open at DC — it shapes nothing in this result',
      `U1: the op-amp has no supply on ${said}, so its output is unknown`,
    ]);
    assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined);
  }
});

test('an output wired straight to ground or to a supply is left out, and the rest solves', () => {
  for (const [to, said] of [
    ['gnd', 'U1: the op-amp\'s output is wired straight to ground, which sets that net, so it is left out'],
    ['vcc', 'U1: the op-amp\'s output is wired straight to V1, which sets that net, so it is left out'],
  ]) {
    const d = follower(['u1.OUT', 'u1.IN-']);
    d.nets!.find((n) => n.id === to)!.connections!.push({ componentId: 'u1', pinId: 'OUT' }, { componentId: 'u1', pinId: 'IN-' });
    const r = dc(d);
    assert.deepEqual(r.warnings, [said]);
    assert.ok(close(r.nodes.find((n) => n.net === 'MID')!.volts, 2.5, 1e-6));
    assert.ok(close(r.sources.find((s) => s.ref === 'V1')!.amps, 5 / 20000, 1e-8), 'no current is made up for it');
  }
});

test('an output wired to its own supply pin is left out', () => {
  // V+ behind 100 Ω with 900 Ω to ground, and the output on that same net.
  const d = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '2V'), GND, OPAMP, R('rs', '100'), R('rl', '900')],
    {
      VCC: ['v1.VCC', 'rs.Pin1'], VP: ['rs.Pin2', 'rl.Pin1', 'u1.V+', 'u1.OUT'], IN: ['v2.VCC', 'u1.IN+', 'u1.IN-'],
      GND: ['g1.GND', 'rl.Pin2', 'u1.V-'],
    },
  );
  const r = solve(d);
  assert.deepEqual(r.warnings, ['U1: the op-amp\'s output is wired to its own V+, so it is left out']);
  assert.ok(close(volts(r, 'VP'), 4.5, 1e-6), 'the rest solves as it does without the op-amp');
});

test('with less across its supply pins than its output stops short of them, it is left out', () => {
  // An LM358 stops 1.5 V below V+ and 5 mV above V−: on 1 V it has no output.
  const d = follower();
  d.components![0] = part({ id: 'v1', type: 'supply', name: 'V1', value: '1V' });
  const r = dc(d);
  assert.deepEqual(r.warnings, ['U1: the op-amp has 1.0000 V across V+ and V− and its output stops 1.5050 V short of them, so its output is unknown']);
  assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined, 'no number is made up for its output');
  assert.ok(close(r.nodes.find((n) => n.net === 'MID')!.volts, 0.5, 1e-6), 'the rest solves as it does without the op-amp');
  // On 2 V it has one, from 5 mV to 0.5 V: the follower of the divider's
  // 1 V stops at 0.5 V.
  d.components![0] = part({ id: 'v1', type: 'supply', name: 'V1', value: '2V' });
  const two = dc(d);
  assert.deepEqual(two.warnings, []);
  assert.ok(close(two.nodes.find((n) => n.net === 'OUT')!.volts, 0.5, 1e-6));
});

test('supply pins the wrong way round are said to be', () => {
  const d = follower(['u1.V+', 'u1.V-']);
  d.nets!.find((n) => n.id === 'gnd')!.connections!.push({ componentId: 'u1', pinId: 'V+' });
  d.nets!.find((n) => n.id === 'vcc')!.connections!.push({ componentId: 'u1', pinId: 'V-' });
  const r = dc(d);
  assert.deepEqual(r.warnings, ['U1: the op-amp\'s V+ is 5.0000 V below its V−, so its output is unknown: check that its supply pins are not swapped']);
  assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined);
});

test('an op-amp that hangs on one left out is left out too', () => {
  // U1's IN+ is on nothing but a capacitor; U2 follows U1's output.
  const u2 = part({ id: 'u2', type: 'opamp', name: 'Op-amp', value: 'LM358' });
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '10k'), part({ id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' }), OPAMP, u2],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'u1.V+', 'u2.V+'], MID: ['r1.Pin2', 'r2.Pin1'], P: ['c1.Pin1', 'u1.IN+'],
      A: ['u1.OUT', 'u1.IN-', 'u2.IN+'], B: ['u2.OUT', 'u2.IN-'], GND: ['g1.GND', 'r2.Pin2', 'c1.Pin2', 'u1.V-', 'u2.V-'],
    },
  );
  const r = solve(d);
  assert.deepEqual(r.warnings, [
    'C1 is open at DC — it shapes nothing in this result',
    'U1: the op-amp\'s IN+ is floating, so its output is unknown',
    'U2: the op-amp\'s IN+ is floating, so its output is unknown',
  ]);
  // Held, the two are a chain: each follows the one before.
  d.nets!.find((n) => n.id === 'mid')!.connections!.push({ componentId: 'u1', pinId: 'IN+' });
  d.nets = d.nets!.filter((n) => n.id !== 'p');
  d.components = d.components!.filter((c) => c.id !== 'c1');
  const chain = solve(d);
  const a = 2.5 * 1e5 / (1 + 1e5);
  assert.ok(close(volts(chain, 'A'), a, 1e-6));
  assert.ok(close(volts(chain, 'B'), a * 1e5 / (1 + 1e5), 1e-6));
  assert.deepEqual(chain.warnings, []);
});

test('an op-amp\'s output holds a MOSFET\'s gate', () => {
  // A comparator of the divider's 2.5 V against ground drives a 2N7000 that
  // switches an LED: 3.5 V on the gate, above the 2.1 V threshold.
  const d = board(
    [SUPPLY('v1', '5V'), GND, R('r1', '10k'), R('r2', '10k'), R('r3', '220'), part({ id: 'd1', type: 'led', name: 'LED', value: 'red' }),
      part({ id: 'q1', type: 'nmos', name: 'MOSFET', value: '2N7000' }), OPAMP],
    {
      VCC: ['v1.VCC', 'r1.Pin1', 'r3.Pin1', 'u1.V+'], MID: ['r1.Pin2', 'r2.Pin1', 'u1.IN+'], GATE: ['u1.OUT', 'q1.G'],
      A: ['r3.Pin2', 'd1.A'], K: ['d1.K', 'q1.D'], GND: ['g1.GND', 'r2.Pin2', 'u1.IN-', 'u1.V-', 'q1.S'],
    },
  );
  const r = solve(d);
  assert.ok(close(volts(r, 'GATE'), 3.5, 1e-6));
  assert.deepEqual(r.warnings, []);
  const q = r.devices.find((x) => x.ref === 'Q1')!;
  assert.equal(q.region, 'triode');
  assert.ok(q.amps > 0.013 && q.amps < 0.014, `LED ${q.amps} A`);
});

test('a pin of the Uno drives an input during Run', () => {
  const uno = part({ id: 'm1', type: 'module', name: 'Arduino Uno' });
  const d = follower(['u1.IN+', 'u1.IN-']);
  d.components!.push(uno);
  d.nets!.push({ id: 'pin', name: 'PIN', connections: [{ componentId: 'm1', pinId: 'D7' }, { componentId: 'u1', pinId: 'IN+' }] });
  d.nets!.find((n) => n.id === 'mid')!.connections!.push({ componentId: 'u1', pinId: 'IN-' });
  const run = (pinSources?: PinSource[]) => solveDc(d, new Map([...refs, ['m1', 'M1']]), pinSources ? { pinSources } : undefined);
  const out = (r: ReturnType<typeof run>) => (r.ok ? r.nodes.find((n) => n.net === 'OUT')?.volts : undefined);
  // HIGH is 5 V against the divider's 2.5 V; LOW is 0 V against it.
  assert.ok(close(out(run([{ comp: 'm1', pin: 'D7', volts: 5 }]))!, 3.5, 1e-6));
  assert.ok(close(out(run([{ comp: 'm1', pin: 'D7', volts: 0 }]))!, 0.005, 1e-6));
  // Not driven, the pin holds nothing.
  const idle = run();
  assert.equal(out(idle), undefined);
  assert.ok(idle.ok && idle.warnings.includes('U1: the op-amp\'s IN+ is floating, so its output is unknown'));
});

test('two outputs on one net are both left out, and each says of which', () => {
  const u2 = part({ id: 'u2', type: 'opamp', name: 'Op-amp', value: 'LM358' });
  const d = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '1V'), SUPPLY('v3', '2V'), GND, R('r1', '1k'), OPAMP, u2],
    {
      VCC: ['v1.VCC', 'u1.V+', 'u2.V+', 'r1.Pin1'], A: ['v2.VCC', 'u1.IN+'], B: ['v3.VCC', 'u2.IN+'],
      OUT: ['u1.OUT', 'u1.IN-', 'u2.OUT', 'u2.IN-'], GND: ['g1.GND', 'u1.V-', 'u2.V-', 'r1.Pin2'],
    },
  );
  const r = solve(d);
  assert.deepEqual(r.warnings, [
    'U1: the op-amp\'s output is wired to the output of U2, so it is left out',
    'U2: the op-amp\'s output is wired to the output of U1, so it is left out',
  ]);
  assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined);
});

// Feedback through a junction: the output belongs between its limits, where
// the op-amp is first driven against one while the junction is still off.
test('with a diode in its feedback the output sits a diode drop above the input', () => {
  const d = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '1V'), GND, OPAMP, part({ id: 'd1', type: 'diode', name: 'D1', value: '1N4148' }), R('r1', '10k')],
    { VCC: ['v1.VCC', 'u1.V+'], P: ['v2.VCC', 'u1.IN+'], OUT: ['u1.OUT', 'd1.A'], N: ['d1.K', 'u1.IN-', 'r1.Pin1'], GND: ['g1.GND', 'u1.V-', 'r1.Pin2'] },
  );
  const r = solve(d);
  // By hand: IN- follows the 1 V, less Vout/A0, and its 10 kΩ takes 0.1 mA,
  // which the diode carries.
  assert.ok(close(volts(r, 'N'), 1 - volts(r, 'OUT') / 1e5, 1e-6), `IN- ${volts(r, 'N')} V`);
  const diode = r.devices.find((x) => x.ref === 'D1')!;
  assert.ok(close(diode.amps, volts(r, 'N') / 10000, 1e-8), `D1 ${diode.amps} A`);
  assert.ok(close(volts(r, 'OUT') - volts(r, 'N'), diode.volts, 1e-9));
  assert.ok(diode.volts > 0.5 && diode.volts < 0.7, `D1 ${diode.volts} V`);
  assert.deepEqual(r.warnings, []);
});

test('with a transistor in its feedback it is a current sink', () => {
  // 1 V on IN+, the emitter on IN- and on 100 Ω to ground: the op-amp drives
  // the base until the emitter is at 1 V, 10 mA in the 100 Ω. A 2N2222's
  // collector carries β/(β + 1) of that, with β = 75.
  const npn = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '1V'), GND, OPAMP, part({ id: 'q1', type: 'npn', name: 'Transistor', value: '2N2222' }), R('rb', '1k'), R('re', '100'), R('rc', '100')],
    {
      VCC: ['v1.VCC', 'u1.V+', 'rc.Pin1'], P: ['v2.VCC', 'u1.IN+'], OUT: ['u1.OUT', 'rb.Pin1'], B: ['rb.Pin2', 'q1.B'],
      C: ['rc.Pin2', 'q1.C'], E: ['q1.E', 're.Pin1', 'u1.IN-'], GND: ['g1.GND', 'u1.V-', 're.Pin2'],
    },
  );
  const r = solve(npn);
  assert.ok(close(volts(r, 'E'), 1 - volts(r, 'OUT') / 1e5, 1e-6), `E ${volts(r, 'E')} V`);
  const q = r.devices.find((x) => x.ref === 'Q1')!;
  assert.equal(q.region, 'active');
  assert.ok(close(q.amps, (volts(r, 'E') / 100) * 75 / 76, 1e-6), `Ic ${q.amps} A`);
  assert.deepEqual(r.warnings, []);
  // The same with a 2N7000, whose gate takes nothing: 0.5 V over 100 Ω is
  // 5 mA in the drain.
  const fet = board(
    [SUPPLY('v1', '5V'), SUPPLY('v2', '0.5V'), GND, part({ ...OPAMP, value: 'MCP6002' }), part({ id: 'q1', type: 'nmos', name: 'MOSFET', value: '2N7000' }), R('re', '100'), R('rc', '100')],
    {
      VCC: ['v1.VCC', 'u1.V+', 'rc.Pin1'], P: ['v2.VCC', 'u1.IN+'], OUT: ['u1.OUT', 'q1.G'],
      D: ['rc.Pin2', 'q1.D'], E: ['q1.S', 're.Pin1', 'u1.IN-'], GND: ['g1.GND', 'u1.V-', 're.Pin2'],
    },
  );
  const m = solve(fet);
  const id = m.devices.find((x) => x.ref === 'Q1')!;
  assert.equal(id.region, 'saturation');
  assert.ok(close(id.amps, 0.005, 1e-6), `Id ${id.amps} A`);
  assert.deepEqual(m.warnings, []);
});

// A Schmitt trigger: 2.5 V on IN-, the input through 10 kΩ to IN+, and
// 100 kΩ from the output back to IN+. With the output at 3.5 V the input must
// be above 2.4 V for IN+ to stay above 2.5 V; with it at 5 mV, below 2.7495 V
// for IN+ to stay below.
const schmitt = (input: string): Design => board(
  [SUPPLY('v1', '5V'), SUPPLY('v2', input), SUPPLY('v3', '2.5V'), GND, OPAMP, R('r1', '10k'), R('r2', '100k')],
  {
    VCC: ['v1.VCC', 'u1.V+'], IN: ['v2.VCC', 'r1.Pin1'], P: ['r1.Pin2', 'r2.Pin1', 'u1.IN+'], N: ['v3.VCC', 'u1.IN-'],
    OUT: ['u1.OUT', 'r2.Pin2'], GND: ['g1.GND', 'u1.V-'],
  },
);

test('with positive feedback and one state it can be in, it is in that state', () => {
  const low = solve(schmitt('2V'));
  assert.ok(close(volts(low, 'OUT'), 0.005, 1e-6), `OUT ${volts(low, 'OUT')} V`);
  assert.ok(close(volts(low, 'P'), (2 * 100 + 0.005 * 10) / 110, 1e-6));
  assert.deepEqual(low.warnings, []);
  const high = solve(schmitt('3V'));
  assert.ok(close(volts(high, 'OUT'), 3.5, 1e-6), `OUT ${volts(high, 'OUT')} V`);
  assert.ok(close(volts(high, 'P'), (3 * 100 + 3.5 * 10) / 110, 1e-6));
  assert.deepEqual(high.warnings, []);
});

test('with positive feedback and two states it can be in, the result says it shows neither', () => {
  // 2.6 V is between the two thresholds. What solves is the point between
  // the states, IN+ at 2.5 V: (2.6·100k + Vout·10k)/110k = 2.5, Vout = 1.5 V.
  const r = solve(schmitt('2.6V'));
  assert.ok(close(volts(r, 'OUT'), 1.5, 1e-3), `OUT ${volts(r, 'OUT')} V`);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^U1: the op-amp's feedback is positive, so it does not rest at the 1\.50\d\d V shown, which is the point of balance: a real one sits at its upper or its lower limit, whichever it reached last$/);
});

test('negative feedback is not taken for positive', () => {
  // Every linear stage above settles with no such warning; so does one with
  // both, the negative the stronger: 1/3 of the output on IN+ and all of it
  // on IN-.
  const d = board(
    [SUPPLY('v1', '5V'), GND, OPAMP, R('r1', '10k'), R('r2', '10k'), R('r3', '10k'), R('r4', '100k'), part({ id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' })],
    {
      VCC: ['v1.VCC', 'u1.V+', 'r1.Pin1'], P: ['r1.Pin2', 'r2.Pin1', 'r3.Pin1', 'u1.IN+'], OUT: ['u1.OUT', 'r3.Pin2', 'r4.Pin1'],
      N: ['r4.Pin2', 'c1.Pin1', 'u1.IN-'], GND: ['g1.GND', 'u1.V-', 'r2.Pin2', 'c1.Pin2'],
    },
  );
  const r = solve(d);
  assert.deepEqual(r.warnings, ['C1 is open at DC — it shapes nothing in this result']);
  // By hand: IN- is the output, and IN+ is (5 + Vout)/3; they meet at 2.5 V.
  assert.ok(close(volts(r, 'OUT'), 2.5, 1e-3), `OUT ${volts(r, 'OUT')} V`);
});
