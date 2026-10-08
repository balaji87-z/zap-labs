// Part visual states (P10c, plan §3.2/§3.18): the brightness model, heat
// model, glow colours and fault text the Run lifecycle drives — pure +
// deterministic, unit-testable. Numbers come from the solver (device currents
// / part currents); nothing here invents a result.
import type { DioParams } from './solver.ts';
import { dioParams } from './solver.ts';

// ── §3.2 LED colours (body tint / lit core / glow) — ZapLabs' own values ────

export const LED_GLOW: Array<{ re: RegExp; core: string; glow: string }> = [
  { re: /red|rgb/i, core: '#FF5A4D', glow: '#FF3B30' },
  { re: /orange|amber/i, core: '#FFB347', glow: '#FF9500' },
  { re: /yellow/i, core: '#FFE066', glow: '#FFC400' },
  { re: /green/i, core: '#7CFF8A', glow: '#2EEA4F' },
  { re: /blue|cyan/i, core: '#6FA3FF', glow: '#2F7BFF' },
  { re: /white|pink|uv|violet/i, core: '#FFFFFF', glow: '#FFF4DC' },
];

export const ledGlowFor = (value: string | undefined, name: string): { core: string; glow: string } => {
  const hay = `${value || ''} ${name || ''}`;
  const hit = LED_GLOW.find((c) => c.re.test(hay));
  return hit ? { core: hit.core, glow: hit.glow } : { core: '#FF5A4D', glow: '#FF3B30' };
};

// ── §3.2 brightness model ───────────────────────────────────────────────────

export const LED_IF = 0.020;          // nominal @20 mA reference current
export const LED_ABS_MAX = 0.030;     // §3.2: absolute max 20–30 mA
export const LED_OFF_FLOOR = 0.0001;  // below 0.1 mA → off (dim 3% to show nonzero)

export type LedState = 'off' | 'dim' | 'lit' | 'overcurrent';

/** b = clamp(I/0.020, 0, 1.5)^0.6 — the plan's perceived-brightness gamma. */
export function ledBrightness(amps: number): { b: number; state: LedState } {
  const a = Math.max(0, amps || 0);
  const state: LedState = a > LED_ABS_MAX ? 'overcurrent' : a < LED_OFF_FLOOR ? 'off' : a < LED_IF * 0.5 ? 'dim' : 'lit';
  const b = a < LED_OFF_FLOOR ? 0.03 : Math.pow(Math.min(a / LED_IF, 1.5), 0.6);
  return { b, state };   // 1.5^0.6 ≈ 1.2757 — CSS clamps opacity at 1 (overdriven = full)
}

/** Bloom blur radius in SVG units: 2 + 8·b (§3.2). */
export const ledBloom = (b: number): number => 2 + 8 * Math.max(0, b);

// ── §3.1 resistor heat model ────────────────────────────────────────────────

export const RESISTOR_RATED = 0.25;   // ¼ W axial (nominal)

export type ResistorState = 'normal' | 'hot' | 'overload';

/** I²R against the rated power: >120 % hot (scorch mark), >200 % overload. */
export function resistorHeat(amps: number, ohms: number, rated = RESISTOR_RATED): { watts: number; ratio: number; state: ResistorState } {
  const watts = Math.max(0, (amps || 0)) * Math.max(0, (amps || 0)) * Math.max(0, ohms || 0);
  const ratio = rated > 0 ? watts / rated : Infinity;
  const state: ResistorState = ratio > 2 ? 'overload' : ratio > 1.2 ? 'hot' : 'normal';
  return { watts, ratio, state };
}

// ── §5.3.1 fault text + the honest resistor suggestion ─────────────────────

export const E12 = [10, 12, 15, 18, 22, 27, 33, 39, 47, 56, 68, 82];

/** The next E12 value ≥ (Vs − Vf)/limit — the plan's own §5.3.1 example
    (38 mA past a 20 mA limit suggests ≥ 150 Ω = (5−2)/0.02 exactly). */
export function resistorSuggestion(vs: number, vf: number, limit: number): number | null {
  if (!(limit > 0) || !(vs > vf)) return null;
  const rMin = (vs - vf) / limit;
  let decade = 1;
  while (decade * E12[E12.length - 1] < rMin) decade *= 10;
  for (const e of E12) if (decade * e >= rMin) return Math.round(decade * e);
  return Math.round(decade * 10);
}

// The banner speaks the NOMINAL limit (§3.2's If = 20 mA) — the state itself
// still fires at the 30 mA absolute max.
export function ledFaultText(ref: string, amps: number, limit = LED_IF, vs = 5, vf = 2): string {
  const r = resistorSuggestion(vs, vf, limit);
  const rText = r ? ` Add a resistor of ≥ ${r} Ω.` : '';
  // A junction driven straight across the rail carries an absurd exponential
  // current — display it honestly but READABLY (>1.8e+16 A), never a 20-digit
  // milliamp string.
  const shown = amps > 2 ? `>${amps.toPrecision(2)} A` : `${Math.round(amps * 1000)} mA`;
  return `${ref} would burn: ${shown} (limit ${Math.round(limit * 1000)} mA).${rText}`;
}

/** The agent hand-off for the fault banner's "Fix with agent" (§5.3.1). */
export function ledFixPrompt(ref: string, amps: number, limit = LED_IF, vs = 5, vf = 2): string {
  const r = resistorSuggestion(vs, vf, limit);
  return `LED ${ref} is overcurrent at ${Math.round(amps * 1000)} mA (limit ${Math.round(limit * 1000)} mA). ${r ? `Insert a series resistor of at least ${r} Ω between the supply and the LED anode` : 'Reduce the supply or add series resistance'}, keeping the LED's anode/cathode orientation unchanged.`;
}

/** Junction params for the state layer (re-exported shape for convenience). */
export const dioParamsFor = (value: string | undefined, name: string): { p: DioParams; note?: string } =>
  dioParams('led', value, name);
