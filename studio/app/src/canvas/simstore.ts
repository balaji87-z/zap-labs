// Sim runtime store (P10c, plan §5.1/§4.1) — zustand (the plan's §13 pick).
// Holds the Run lifecycle's live state: phase, sim clock, per-part visual
// states, faults, the probe chip and the pressed-button overrides. The
// pressed map is browser-local and transient (§5.2: controls are live
// interactions) — it never touches the saved design.
import { create } from 'zustand';
import type { LedState, ResistorState } from './partstate.ts';

export type SimPhase = 'idle' | 'running' | 'stopped';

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
  simMs: number;                       // the sim clock (wall ms since start)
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
  setProgram: (hex: string | null, error?: string | null) => void;
  setPin: (pin: string, high: boolean) => void;
  clearPins: () => void;
  start: () => void;
  stop: () => void;
  tick: (ms: number) => void;
  applyResult: (states: Record<string, PartSimState>, faults: SimFault[]) => void;
  setProbe: (p: SimStore['probe']) => void;
  togglePressed: (id: string) => void;
  ignoreFault: (ref: string) => void;
  reset: () => void;
}

export const useSim = create<SimStore>((set) => ({
  phase: 'idle',
  simMs: 0,
  states: {},
  faults: [],
  ignored: [],
  probe: null,
  pressed: {},
  programHex: null,
  programError: null,
  pinStates: {},

  setProgram: (hex, error = null) => set({ programHex: hex, programError: hex ? null : error }),
  setPin: (pin, high) => set((s) => (s.pinStates[pin] === high ? {} : { pinStates: { ...s.pinStates, [pin]: high } })),
  clearPins: () => set({ pinStates: {} }),
  start: () => set({ phase: 'running', simMs: 0, ignored: [], probe: null, faults: [], states: {}, pinStates: {} }),
  stop: () => set({ phase: 'stopped', probe: null, pinStates: {} }),
  tick: (ms) => set((s) => (s.phase === 'running' ? { simMs: s.simMs + ms } : {})),
  applyResult: (states, faults) => set({ states, faults }),
  setProbe: (p) => set({ probe: p }),
  togglePressed: (id) => set((s) => ({ pressed: { ...s.pressed, [id]: !s.pressed[id] } })),
  ignoreFault: (ref) => set((s) => ({ ignored: [...s.ignored, ref] })),
  reset: () => set({ phase: 'idle', simMs: 0, states: {}, faults: [], ignored: [], probe: null, pressed: {}, pinStates: {} }),
}));
