// P10c state tests: the §3.2 brightness model (b = clamp(I/0.02,0,1.5)^0.6),
// the §3.1 heat model, the honest fault text + E12 resistor suggestion, and
// the solver's per-part currents (I = ΔV·G from the settled nodes).
// Run: node --test studio/app/tests/partstate.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import {
  ledBrightness, ledBloom, resistorHeat, resistorSuggestion,
  ledFaultText, ledFixPrompt, ledGlowFor, LED_ABS_MAX, LED_IF,
} from '../src/canvas/partstate.ts';
import { solveDc } from '../src/canvas/solver.ts';

test('brightness model: b = clamp(I/If, 0, 1.5)^0.6 with the plan’s states', () => {
  assert.equal(ledBrightness(0.00005).state, 'off');            // < 0.1 mA
  assert.equal(ledBrightness(0.00005).b, 0.03);                 // dim 3 % (nonzero shown)
  assert.equal(ledBrightness(0.005).state, 'dim');              // < If/2
  assert.equal(ledBrightness(0.02).state, 'lit');               // at If
  assert.ok(Math.abs(ledBrightness(0.02).b - 1) < 1e-12, 'b = 1 at exactly If');
  assert.ok(Math.abs(ledBrightness(0.03).b - Math.pow(1.5, 0.6)) < 1e-9, '1.5×If → 1.5^0.6');
  assert.equal(ledBrightness(0.05).state, 'overcurrent');       // > 30 mA
  assert.ok(ledBrightness(0.05).b <= Math.pow(1.5, 0.6) + 1e-9, 'b never exceeds the formula');
});

test('bloom radius: 2 + 8·b units (§3.2)', () => {
  assert.equal(ledBloom(0), 2);
  assert.ok(Math.abs(ledBloom(1) - 10) < 1e-12);
  assert.ok(Math.abs(ledBloom(0.5) - 6) < 1e-12);
});

test('heat model: I²R against ¼ W — hot at 120 %, overload at 200 %', () => {
  assert.equal(resistorHeat(0.01, 330).state, 'normal');        // 33 mW
  const hot = resistorHeat(0.02, 330);                          // 132 mW = 53 % — normal
  assert.equal(hot.state, 'normal');
  const over = resistorHeat(0.04, 330);                         // 528 mW = 211 % — overload
  assert.equal(over.state, 'overload');
  assert.ok(Math.abs(over.watts - 0.528) < 1e-12);
  const edge = resistorHeat(0.031, 330);                        // 317 mW = 127 % — hot
  assert.equal(edge.state, 'hot');
});

test('resistor suggestion: the next E12 ≥ (Vs−Vf)/limit — the plan’s own example', () => {
  assert.equal(resistorSuggestion(5, 2, 0.02), 150);   // §5.3.1: 38 mA past 20 mA → ≥ 150 Ω
  assert.equal(resistorSuggestion(5, 2, 0.03), 100);   // limit 30 mA → ≥ 100 Ω
  assert.equal(resistorSuggestion(5, 2, 0.032), 100);  // 93.75 → E12 up = 100
  assert.equal(resistorSuggestion(5, 2, 0.1), 33);     // 30 → E12 up = 33
  assert.equal(resistorSuggestion(5, 2, 0), null, 'no limit → no suggestion');
  assert.equal(resistorSuggestion(2, 2, 0.03), null, 'supply at Vf → nothing to drop');
});

test('fault text speaks the plan’s §5.3.1 sentence with the honest number', () => {
  const t = ledFaultText('D1', 0.038, LED_IF, 5, 2);
  assert.match(t, /D1 would burn: 38 mA \(limit 20 mA\)/);
  assert.match(t, /≥ 150 Ω/);
  const p = ledFixPrompt('D1', 0.038, LED_IF, 5, 2);
  assert.match(p, /series resistor of at least 150 Ω/);
  assert.match(p, /anode\/cathode orientation unchanged/);
  // a junction driven straight across the rail: honest but READABLE
  const absurd = ledFaultText('D1', 1.75e16, LED_IF, 5, 2);
  assert.match(absurd, />1\.8e\+16 A \(limit 20 mA\)/);
  assert.doesNotMatch(absurd, /\d{10,} mA/, 'never a 20-digit milliamp string');
});

test('glow colours are ZapLabs’ own table, colour-name driven', () => {
  assert.equal(ledGlowFor('red', 'LED').glow, '#FF3B30');
  assert.equal(ledGlowFor('green', 'LED').core, '#7CFF8A');
  assert.equal(ledGlowFor('blue', 'LED').glow, '#2F7BFF');
  assert.equal(ledGlowFor(undefined, 'Red LED').glow, '#FF3B30');
  assert.equal(ledGlowFor('magenta', 'LED').glow, '#FF3B30', 'unknown → red default');
});

test('solver partCurrents: I = ΔV·G per two-terminal element, ref named', () => {
  const GND = { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 };
  const d: Design = {
    components: [
      { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 },
      GND,
      { id: 'r1', type: 'resistor', name: 'R1', value: '330', x: 0, y: 0 },
      { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 0, y: 0 },
    ],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'led1', pinId: 'Cathode' }] },
    ],
  };
  const r = solveDc(d, new Map([['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['led1', 'D1']]));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const r1 = r.partCurrents.find((p) => p.ref === 'R1');
  assert.ok(r1, 'R1 named');
  assert.equal(r1!.kind, 'resistor');
  assert.ok(Math.abs(r1!.amps - 0.0092) < 1e-4, `I(R1)=${r1!.amps}`);
  assert.ok(Math.abs(r1!.ohms! - 330) < 1e-9);
  // …and it matches the LED's device current (series circuit)
  const d1 = r.devices.find((p) => p.ref === 'D1')!;
  assert.ok(Math.abs(r1!.amps - d1.amps) < 1e-9, 'series: R1 current = D1 current');
});
