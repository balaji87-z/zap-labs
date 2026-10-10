// Control cards (§5.4): auto-generated from each part's live controls while
// the sim runs. A potentiometer's wiper is a slider docked in the Live
// controls tray at the bottom of the canvas — dragging it re-solves the
// board without touching the saved design (§5.2: controls are transient).
//
// The tray is the plan's collapsible dock; the leader-line variant ships
// with per-part art (§2). Keyboard: ←/→ ±1%, Shift ±10%, Home = 50%.
import { useCallback } from 'react';
import { useSim } from '../canvas/simstore';
import { roleOf, potTotalOhms, potPosition } from '../canvas/solver';
import { listComps } from '../canvas/model';
import type { CComp } from '../canvas/model';

export interface ControlCardProps {
  design: import('../canvas/model').Design;
  refs: Map<string, string>;
  /** the solved net voltages — the card reads its wiper's live value back */
  simVolts?: Record<string, number>;
  /** a control moved → re-solve now */
  onSolve: () => void;
}

/** One card's control descriptor, derived from the part's role. */
export interface ControlDescriptor {
  kind: 'slider';
  control: 'wiper';
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** the position the run currently holds (0..1) */
  value: number;
  /** the live read-back (the wiper's solved volts), if any */
  readback?: string;
}

/** The live control descriptor for a part, or null when it has none. */
export function controlFor(c: CComp, controls: Record<string, number>): ControlDescriptor | null {
  if (roleOf(c) !== 'potentiometer') return null;
  const total = potTotalOhms(c);
  const value = controls[`${c.id}|wiper`] ?? potPosition(c, undefined);
  const ohms = total ? (total * (1 - value)) / 1000 : null;
  return {
    kind: 'slider',
    control: 'wiper',
    label: 'Wiper position',
    unit: '%',
    min: 0,
    max: 1,
    step: 0.01,
    value,
    readback: ohms !== null ? `${ohms.toFixed(1)} kΩ to ground` : undefined,
  };
}

export default function ControlCards({ design, refs, simVolts, onSolve }: ControlCardProps) {
  const controls = useSim((s) => s.controls);
  const phase = useSim((s) => s.phase);
  const setControl = useSim((s) => s.setControl);
  const live = phase === 'running' || phase === 'paused';

  const comps = listComps(design);
  const cards = comps
    .map((c) => ({ c, d: controlFor(c, controls) }))
    .filter((x): x is { c: CComp; d: ControlDescriptor } => !!x.d);

  const onMove = useCallback((id: string, v: number) => {
    setControl(id, 'wiper', Math.max(0, Math.min(1, v)));
    onSolve();
  }, [setControl, onSolve]);

  if (!live || cards.length === 0) return null;

  return (
    <div className="cc-tray" role="group" aria-label="Live controls">
      <div className="cc-tray-head">
        <span className="cc-tray-title">Live controls</span>
        <span className="cc-tray-count mono">{cards.length}</span>
      </div>
      <div className="cc-cards">
        {cards.map(({ c, d }) => {
          const ref = refs.get(c.id) || c.name;
          const pct = Math.round(d.value * 100);
          return (
            <div key={c.id} className="cc-card" role="group"
              aria-label={`${ref} · ${c.name} — ${d.label} at ${pct} percent`}>
              <div className="cc-card-head">
                <span className="cc-card-ref mono">{ref}</span>
                <span className="cc-card-name">{c.name}</span>
              </div>
              <label className="cc-field">
                <span className="cc-field-label">{d.label}</span>
                <input
                  className="cc-slider"
                  type="range" min={d.min} max={d.max} step={d.step}
                  value={d.value}
                  aria-label={`${d.label} for ${c.name}`}
                  aria-valuetext={`${pct} percent`}
                  onChange={(e) => onMove(c.id, parseFloat(e.target.value))}
                />
                <span className="cc-value mono" aria-hidden="true">{`${pct}${d.unit}`}</span>
              </label>
              {d.readback && (
                <span className="cc-readback mono">{d.readback}</span>
              )}
              {(() => {
                // the wiper's solved volts — the analog read the sketch sees
                const nets = (design.nets || []);
                const hit = nets.find((n) => (n.connections || []).some((cn) => cn.componentId === c.id && /wiper|^pin2$|^w$/i.test(String(cn.pinId || ''))));
                if (!hit) return null;
                const v = simVolts?.[hit.name || hit.id];
                return typeof v === 'number'
                  ? <span className="cc-volts mono">{`${v.toFixed(2)} V`}</span>
                  : null;
              })()}
            </div>
          );
        })}
      </div>
    </div>
  );
}
