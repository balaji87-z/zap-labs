// P28 A-10: an op-amp in the DC solver. So far step 1 of the task: the
// op-amp is found by its five pins, and one that cannot be solved as it is
// wired says why. It has no DC model yet (steps 2 and 3).
// Run: node --test studio/app/tests/solver-p28-opamp.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { opampNets, solveDc, solveTransient, solveAc } from '../src/canvas/solver.ts';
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
const NOT_YET = 'These parts have no DC behaviour yet, so the solver treats them as open and invents no numbers for them: U1 · Op-amp (opamp).';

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

test('an op-amp with every pin wired has no DC model yet: it is open and named as before', () => {
  const r = dc(follower());
  assert.deepEqual(r.warnings, [NOT_YET]);
  assert.ok(Math.abs(r.nodes.find((n) => n.net === 'MID')!.volts - 2.5) < 1e-6);
  assert.equal(r.nodes.find((n) => n.net === 'OUT'), undefined, 'no number is made up for its output');
  assert.equal(r.devices.length, 0);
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
