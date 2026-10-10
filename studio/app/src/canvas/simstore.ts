// Sim runtime store (P10c, plan §5.1/§4.1; §4.4 virtual-time scheduling) —
// zustand (the plan's §13 pick). Holds the Run lifecycle's live state: phase,
// sim clock, per-part visual states, faults, the probe chip and the
// pressed-button overrides. The pressed map is browser-local and transient
// (§5.2: controls are live interactions) — it never touches the saved design.
//
// §4.4: the clock's virtual speed (1× = real time) and pause/step. The MCU
// worker scales its cycles-per-tick by `speed`; pause halts both the worker
// loop and the wall clock, step advances exactly one tick.
import { create } from 'zustand';
import type { LedState, ResistorState } from './partstate.ts';

export type SimPhase = 'idle' | 'running' | 'paused' | 'stopped';

export const SIM_SPEEDS = [1, 2, 5, 10] as const;
export type SimSpeed = (typeof SIM_SPEEDS)[number];

export interface PartSimState {
  ref: string;
  kind: string;
  amps: number;
  led?: LedState;
  resistor?: ResistorState;
  watts?: number;
}

export interface SimFault {
  ref: string;
  text: string;
  prompt: string;
}

interface SimStore {
  phase: SimPhase;
  simMs: number;                       // the sim clock (virtual ms since start)
  speed: SimSpeed;                     // §4.4 — 1× is real time
  states: Record<string, PartSimState>;  // partId → visual state (solved)
  faults: SimFault[];                  // overcurrent/reverse — §5.3.1
  ignored: string[];                   // "Ignore once" — refs hidden this run
  probe: { net: string; text: string } | null;
  pressed: Record<string, boolean>;    // button partId → pressed (live control)
  // P12b §6: the compiled program + the MCU's live pin states (the worker
  // posts them; the solver reads pinStates as driving sources).
  programHex: string | null;
  programError: string | null;         // the last failed compile's stderr head
  pinStates: Record<string, boolean>;  // 'D13' → high
  // §4.5b — PWM pins post their average level, not a boolean edge: an
  // analogWrite() waveform's DC value is duty/255 × Vcc. The solver drives the
  // net with that voltage, so the LED dims instead of saturating full-on.
  pinVolts: Record<string, number>;    // 'D9' → 3.92 (duty 200/255 × 5 V)
  // §4.5a — the Serial monitor: lines the sketch printed (capped, newest last)
  serialLines: string[];
  // §4.5b — the analog pins' solved volts, posted to the MCU's ADC each solve
  analogVolts: Record<string, number>;
  // §5.4 — live control values: partId → controlId → value. The run owns
  // these; they shadow the saved properties while Running and re-solve the
  // board on every drag (§5.2: controls are transient, the design is not).
  controls: Record<string, number>;    // `${partId}|${controlId}` → value
  setProgram: (hex: string | null, error?: string | null) => void;
  setControl: (part: string, control: string, value: number) => void;
  setPin: (pin: string, high: boolean) => void;
  setPinVolts: (pin: string, volts: number) => void;
  clearPins: () => void;
  pushSerial: (line: string) => void;
  setAnalogVolts: (v: Record<string, number>) => void;
  start: () => void;
  stop: () => void;
  tick: (ms: number) => void;
  setSpeed: (speed: SimSpeed) => void;
  pause: () => void;
  resume: () => void;
  applyResult: (states: Record<string, PartSimState>, faults: SimFault[]) => void;
  setProbe: (p: SimStore['probe']) => void;
  togglePressed: (id: string) => void;
  ignoreFault: (ref: string) => void;
  reset: () => void;
}

export const useSim = create<SimStore>((set) => ({
  phase: 'idle',
  simMs: 0,
  speed: 1,
  states: {},
  faults: [],
  ignored: [],
  probe: null,
  pressed: {},
  programHex: null,
  programError: null,
  pinStates: {},
  pinVolts: {},
  serialLines: [],
  analogVolts: { A0: 0, A1: 0, A2: 0, A3: 0, A4: 0, A5: 0 },
  controls: {},

  setProgram: (hex, error = null) => set({ programHex: hex, programError: hex ? null : error }),
  // §5.4 — a control value moved during Run. Keyed `${partId}|${controlId}`
  // so a part can carry several controls. NaN is refused (never a silent NaN
  // into the solver); the caller re-solves on change.
  setControl: (part: string, control: string, value: number) => set((s) => {
    if (!Number.isFinite(value)) return {};
    const k = `${part}|${control}`;
    const v = Math.max(0, Math.min(1, value));
    return s.controls[k] === v ? {} : { controls: { ...s.controls, [k]: v } };
  }),
  setPin: (pin, high) => set((s) => (s.pinStates[pin] === high ? {} : { pinStates: { ...s.pinStates, [pin]: high } })),
  // §4.5b — a PWM pin's DC level (duty/255 × Vcc). 0 clears it: a duty of 0
  // is a driven low, and the solver's pinSources only adds entries present here.
  setPinVolts: (pin, volts) => set((s) => {
    const v = Math.max(0, Math.min(5, volts || 0));
    if (v > 0) return s.pinVolts[pin] === v ? {} : { pinVolts: { ...s.pinVolts, [pin]: v } };
    if (!(pin in s.pinVolts)) return {};
    const next = { ...s.pinVolts };
    delete next[pin];
    return { pinVolts: next };
  }),
  clearPins: () => set({ pinStates: {}, pinVolts: {} }),
  // §4.5a — keep the monitor to the last 500 lines (a runaway println loop
  // would otherwise grow unbounded over a long run).
  pushSerial: (line) => set((s) => {
    const next = [...s.serialLines, String(line || '')];
    return { serialLines: next.length > 500 ? next.slice(next.length - 500) : next };
  }),
  setAnalogVolts: (v) => set(() => {
    const next: Record<string, number> = {};
    for (const k of ['A0', 'A1', 'A2', 'A3', 'A4', 'A5']) if (typeof v[k] === 'number') next[k] = v[k];
    return { analogVolts: next };
  }),
  start: () => set({ phase: 'running', simMs: 0, speed: 1, ignored: [], probe: null, faults: [], states: {}, pinStates: {}, pinVolts: {}, serialLines: [], controls: {} }),
  stop: () => set({ phase: 'stopped', probe: null, pinStates: {}, pinVolts: {}, controls: {} }),
  tick: (ms) => set((s) => (s.phase === 'running' ? { simMs: s.simMs + ms } : {})),
  // §4.4: speed/pause are virtual-time controls — the worker re-scales its
  // cycle budget, pause freezes the clock + the worker loop. Speed only changes
  // mid-run; start() always boots at 1× so a stale fast setting can't leak into
  // the next Run (the UI hides the segmented off-run — no silent state).
  setSpeed: (speed) => set((s) => (s.phase === 'running' ? { speed } : {})),
  pause: () => set((s) => (s.phase === 'running' ? { phase: 'paused' } : {})),
  resume: () => set((s) => (s.phase === 'paused' ? { phase: 'running' } : {})),
  applyResult: (states, faults) => set({ states, faults }),
  setProbe: (p) => set({ probe: p }),
  togglePressed: (id) => set((s) => ({ pressed: { ...s.pressed, [id]: !s.pressed[id] } })),
  ignoreFault: (ref) => set((s) => ({ ignored: [...s.ignored, ref] })),
  reset: () => set({ phase: 'idle', simMs: 0, speed: 1, states: {}, faults: [], ignored: [], probe: null, pressed: {}, pinStates: {}, pinVolts: {}, controls: {} }),
}));
