// A driven pin on a net where no modelled part sits: the pin still sets that
// net's voltage, and the rest of the board solves as it would without it.
// Run: node --test studio/app/tests/solver-pin-source.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { solveDc } from '../src/canvas/solver.ts';
import type { PinSource } from '../src/canvas/solver.ts';

type Part = { id: string; type: string; name: string; value?: string };
const part = (p: Part) => ({ x: 0, y: 0, ...p });
const GND = part({ id: 'g1', type: 'generic', name: 'GND' });
const UNO = part({ id: 'u1', type: 'module', name: 'Arduino Uno' });
const R1 = part({ id: 'r1', type: 'resistor', name: 'R1', value: '220' });
const LED = part({ id: 'd1', type: 'led', name: 'LED', value: 'red' });
const BUZZER = part({ id: 'b1', type: 'generic', name: 'Buzzer' });

const board = (parts: ReturnType<typeof part>[], nets: Record<string, string[]>): Design => ({
  components: parts,
  nets: Object.entries(nets).map(([name, pins]) => ({
    id: name.toLowerCase(),
    name,
    connections: pins.map((at) => { const [componentId, pinId] = at.split('.'); return { componentId, pinId }; }),
  })),
});
const refs = (d: Design) => new Map(d.components!.map((c) => [c.id, c.id.toUpperCase()]));
const run = (d: Design, pinSources: PinSource[]) => solveDc(d, refs(d), { pinSources });
const HIGH = (pin: string): PinSource => ({ comp: 'u1', pin, volts: 5 });
const LOW = (pin: string): PinSource => ({ comp: 'u1', pin, volts: 0 });

// D13 lights an LED through 220 Ω; D8 goes to a buzzer, which has no DC model.
const ledAndBuzzer = (): Design => board([UNO, GND, R1, LED, BUZZER], {
  D13: ['u1.D13', 'r1.Pin1'],
  A: ['r1.Pin2', 'd1.A'],
  GND: ['d1.K', 'g1.GND', 'b1.Pin2'],
  BUZ: ['u1.D8', 'b1.Pin1'],
});
const ledAmps = (d: Design, pins: PinSource[]): number => {
  const r = run(d, pins);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) throw new Error(r.reason);
  return r.devices.find((x) => x.ref === 'D1')!.amps;
};

test('a HIGH pin on a part with no DC model does not stop the rest of the board', () => {
  const d = ledAndBuzzer();
  const alone = ledAmps(d, [HIGH('D13')]);
  assert.ok(alone > 0.005 && alone < 0.03, `the LED is lit (${alone * 1000} mA)`);
  // The buzzer is open, so the pin that drives it changes nothing else.
  assert.equal(ledAmps(d, [HIGH('D13'), HIGH('D8')]), alone);
  assert.equal(ledAmps(d, [HIGH('D13'), LOW('D8')]), alone);
});

test('the net such a pin drives is in the result at the pin\'s voltage, and the pin gives no current', () => {
  const r = run(ledAndBuzzer(), [HIGH('D13'), HIGH('D8')]);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
  if (!r.ok) return;
  assert.equal(r.nodes.find((n) => n.net === 'BUZ')?.volts, 5);
  assert.ok(r.warnings.some((w) => /no DC behaviour yet/.test(w) && /Buzzer/.test(w)), 'the buzzer is still named as not modelled');
});

test('a HIGH pin on a net with nothing else on it does not stop the board either', () => {
  const d = board([UNO, GND, R1, LED], {
    D13: ['u1.D13', 'r1.Pin1'],
    A: ['r1.Pin2', 'd1.A'],
    GND: ['d1.K', 'g1.GND'],
    LOOSE: ['u1.D7'],
  });
  assert.equal(ledAmps(d, [HIGH('D13'), HIGH('D7')]), ledAmps(d, [HIGH('D13')]));
});

test('a board where pins drive only parts with no DC model has nothing to solve', () => {
  const d = board([UNO, GND, BUZZER], { BUZ: ['u1.D8', 'b1.Pin1'], GND: ['g1.GND', 'b1.Pin2'] });
  const r = run(d, [HIGH('D8')]);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false ? r.kind : '', 'empty');
});

test('a HIGH pin wired straight to ground is still refused', () => {
  const d = board([UNO, GND, R1, LED], {
    D13: ['u1.D13', 'r1.Pin1'],
    A: ['r1.Pin2', 'd1.A'],
    GND: ['d1.K', 'g1.GND', 'u1.D8'],
  });
  const r = run(d, [HIGH('D13'), HIGH('D8')]);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false ? r.kind : '', 'singular');
});
