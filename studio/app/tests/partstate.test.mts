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

// A 5 V supply with parts side by side across it: every part sits on the same
// two nets, so only what each part is can tell their currents apart.
const across = (parts: Array<{ id: string; type: string; name: string; value?: string }>, pins?: Record<string, [string, string]>): Design => ({
  components: [
    { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 },
    { id: 'g1', type: 'generic', name: 'GND', x: 0, y: 0 },
    ...parts.map((part) => ({ x: 0, y: 0, ...part })),
  ],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, ...parts.map((part) => ({ componentId: part.id, pinId: pins?.[part.id]?.[0] ?? 'Pin1' }))] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, ...parts.map((part) => ({ componentId: part.id, pinId: pins?.[part.id]?.[1] ?? 'Pin2' }))] },
  ],
});
const acrossRefs = new Map([['v1', 'V1'], ['g1', 'GND'], ['r1', 'R1'], ['r2', 'R2'], ['r3', 'R3'], ['c1', 'C1'], ['l1', 'L1'], ['s1', 'SW1'], ['x1', 'X1'], ['u1', 'U1']]);
const currents = (d: Design) => {
  const r = solveDc(d, acrossRefs);
  assert.equal(r.ok, true);
  return r.ok ? r.partCurrents : [];
};
const near = (got: number, want: number) => Math.abs(got / want - 1) < 1e-6;

test('resistors in parallel each report their own current', () => {
  // 5 V across 100 Ω, 1 kΩ and 10 kΩ: 50 mA, 5 mA and 0.5 mA.
  const parts = currents(across([
    { id: 'r1', type: 'resistor', name: 'R1', value: '100' },
    { id: 'r2', type: 'resistor', name: 'R2', value: '1k' },
    { id: 'r3', type: 'resistor', name: 'R3', value: '10k' },
  ]));
  assert.deepEqual(parts.map((p) => p.ref), ['R1', 'R2', 'R3']);
  for (const [ref, ohms, amps] of [['R1', 100, 0.05], ['R2', 1000, 0.005], ['R3', 10000, 0.0005]] as const) {
    const part = parts.find((p) => p.ref === ref)!;
    assert.equal(part.kind, 'resistor', ref);
    assert.ok(near(part.ohms!, ohms), `${ref}: ${part.ohms} Ω`);
    assert.ok(near(part.amps, amps), `${ref}: ${part.amps} A`);
  }
});

test('a resistor keeps its current beside a part that carries none', () => {
  // A capacitor, a part with no model, a transistor and a controller, each
  // across the same two nets as R1 and each open at DC.
  for (const other of [
    { id: 'c1', type: 'capacitor', name: 'C1', value: '100nF' },
    { id: 'x1', type: 'generic', name: 'Buzzer' },
    { id: 'x1', type: 'npn', name: 'Transistor', value: '2N2222' },
    { id: 'u1', type: 'module', name: 'Arduino Uno' },
  ]) {
    for (const parts of [[{ id: 'r1', type: 'resistor', name: 'R1', value: '1k' }, other], [other, { id: 'r1', type: 'resistor', name: 'R1', value: '1k' }]]) {
      const got = currents(across(parts));
      assert.deepEqual(got.map((p) => p.ref), ['R1'], `beside ${other.name}: only R1 carries a current`);
      assert.equal(got[0].kind, 'resistor');
      assert.ok(near(got[0].amps, 0.005), `beside ${other.name}: ${got[0].amps} A`);
    }
  }
});

test('a closed switch and an inductor report as what they are beside a resistor', () => {
  // The supply is shorted by neither: each is in series with nothing here, so
  // the resistor decides its own current and each short carries its own.
  const d = across([
    { id: 'r1', type: 'resistor', name: 'R1', value: '1k' },
    { id: 'r2', type: 'resistor', name: 'R2', value: '2k' },
  ]);
  // R2 goes to a middle net, from which a closed switch and an inductor both reach ground.
  d.nets[1].connections = d.nets[1].connections.filter((cn) => cn.componentId !== 'r2');
  d.components.push(
    { id: 's1', type: 'switch', name: 'Run switch', value: 'closed', x: 0, y: 0 },
    { id: 'l1', type: 'inductor', name: 'L1', value: '10mH', x: 0, y: 0 },
  );
  d.nets.push({ id: 'mid', name: 'MID', connections: [{ componentId: 'r2', pinId: 'Pin2' }, { componentId: 's1', pinId: 'Pin1' }, { componentId: 'l1', pinId: 'Pin1' }] });
  d.nets[1].connections.push({ componentId: 's1', pinId: 'Pin2' }, { componentId: 'l1', pinId: 'Pin2' });
  const parts = currents(d);
  assert.deepEqual(parts.map((p) => `${p.ref}:${p.kind}`).sort(), ['L1:inductor', 'R1:resistor', 'R2:resistor', 'SW1:switch']);
  const of = (ref: string) => parts.find((p) => p.ref === ref)!;
  assert.ok(near(of('R1').amps, 0.005), `R1: ${of('R1').amps} A`);
  // 2 kΩ in series with two 1 mΩ shorts side by side: 2.5 mA, shared equally.
  assert.ok(near(of('R2').amps, 5 / 2000.0005), `R2: ${of('R2').amps} A`);
  assert.ok(near(of('SW1').amps, of('R2').amps / 2), `SW1: ${of('SW1').amps} A`);
  assert.ok(near(of('L1').amps, of('R2').amps / 2), `L1: ${of('L1').amps} A`);
});

test('the halves of a potentiometer are not reported under another part', () => {
  // A 10 kΩ track across the supply at half way, with a resistor from the
  // wiper to ground: beside the lower half of the track.
  const d = across([{ id: 'r1', type: 'resistor', name: 'R1', value: '5k' }]);
  d.components.push({ id: 'p1', type: 'potentiometer', name: 'Pot', value: '10k', x: 0, y: 0 });
  d.nets[0].connections = d.nets[0].connections.filter((cn) => cn.componentId !== 'r1');
  d.nets[0].connections.push({ componentId: 'p1', pinId: 'CW' });
  d.nets[1].connections.push({ componentId: 'p1', pinId: 'CCW' });
  d.nets.push({ id: 'wiper', name: 'WIPER', connections: [{ componentId: 'p1', pinId: 'Wiper' }, { componentId: 'r1', pinId: 'Pin1' }] });
  const parts = currents(d);
  const r1 = parts.filter((p) => p.ref === 'R1');
  assert.equal(r1.length, 1, 'R1 is reported once');
  assert.ok(near(r1[0].ohms!, 5000), `R1: ${r1[0].ohms} Ω`);
  // 5 kΩ over (5 kΩ beside 5 kΩ): the wiper is at a third of 5 V.
  assert.ok(near(r1[0].amps, (5 / 3) / 5000), `R1: ${r1[0].amps} A`);
  assert.equal(parts.length, 3, 'and the two halves of the track');
});
