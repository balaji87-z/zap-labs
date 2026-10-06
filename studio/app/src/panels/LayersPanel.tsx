// Layers / Stackup (spec §10.13, P7c): copper presets 2/4/6, per-layer
// visibility, lock and active state, orphan warnings when a preset change
// drops layers that still hold objects, and a link out to the impedance
// tooling. Everything persists through design.stackup — object counts come
// from the wires/texts that name a layer (unlayered objects count as top).
import { useMemo, useState } from 'react';
import { listTexts, listWires, stackOf, stackSetPreset } from '../canvas/model';
import type { Design, StackLayer } from '../canvas/model';
import { useToast } from '../components/Toast';

const EYE = <><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></>;
const EYE_OFF = <><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" /><path d="M1 1l22 22" /></>;
const LOCK = <><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>;
const UNLOCK = <><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 9.9-1" /></>;

export default function LayersPanel({ design, readOnly, onChange }: {
  design: Design | undefined;
  readOnly: boolean;
  onChange: (next: Design) => void;
}) {
  const toast = useToast();
  const stack = useMemo(() => stackOf(design), [design]);
  const [orphans, setOrphans] = useState<string[]>([]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    const bump = (l?: string) => { const id = l || 'top'; m.set(id, (m.get(id) || 0) + 1); };
    listWires(design).forEach((w) => bump(w.layer));
    listTexts(design).forEach((t) => bump(t.layer));
    return m;
  }, [design]);

  if (!design) return <p className="dock-note">Loading board…</p>;

  const setPreset = (p: 2 | 4 | 6) => {
    if (readOnly || p === stack.preset) return;
    const next = stackSetPreset(stack, p);
    const gone = stack.layers.filter((l) => !next.layers.some((n) => n.id === l.id) && (counts.get(l.id) || 0) > 0);
    onChange({ ...design, stackup: next });
    setOrphans(gone.map((l) => `${l.name} · ${counts.get(l.id)} object${counts.get(l.id) === 1 ? '' : 's'}`));
    if (gone.length) toast(`${gone.length} layer${gone.length > 1 ? 's' : ''} left the stack — those objects stay saved but hide on the canvas`);
  };

  const patch = (id: string, change: Partial<StackLayer>) => {
    if (readOnly) return;
    onChange({ ...design, stackup: { ...stack, layers: stack.layers.map((l) => (l.id === id ? { ...l, ...change } : l)) } });
  };
  const setActive = (id: string) => {
    if (readOnly) return;
    onChange({ ...design, stackup: { ...stack, active: id } });
  };

  return (
    <div className="lyr-panel">
      <div className="lyr-top">
        <h2 className="dock-title">Stackup</h2>
        <div className="lyr-preset" role="group" aria-label="Layer count preset">
          {([2, 4, 6] as const).map((p) => (
            <button key={p} type="button" className="chip" aria-pressed={stack.preset === p}
              disabled={readOnly}
              title={`${p}-layer stackup${p === 2 ? ' (default)' : ''}`}
              onClick={() => setPreset(p)}>{p}</button>
          ))}
        </div>
      </div>

      <p className="dock-note lyr-intro">
        The stackup decides which layers exist, what you see, and what you can touch —
        hidden layers vanish from the canvas, locked layers refuse edits. Parts always
        show; wires and text follow their layer. The active layer stamps new wires and text.
      </p>

      {orphans.length > 0 && (
        <p className="lyr-warn" role="status">
          <strong>Outside the stack:</strong> {orphans.join(' · ')} — still saved, hidden until a preset brings their layer back.
        </p>
      )}

      <ul className="lyr-rows">
        {stack.layers.map((l) => {
          const n = counts.get(l.id) || 0;
          const active = stack.active === l.id;
          return (
            <li key={l.id} className={`lyr-row${l.visible ? '' : ' is-hidden'}`}>
              <button type="button" className="lyr-active" aria-pressed={active} disabled={readOnly}
                title={`Active layer — new wires and text land on ${l.name}`}
                onClick={() => setActive(l.id)}>
                <span className={`lyr-dot lyr-dot-${l.kind}`} aria-hidden="true" />
                <span className="mono lyr-id">{l.id}</span>
                <span className="lyr-name">{l.name}</span>
                <span className="chip lyr-count mono" title={`Wires and text on ${l.name}`}>{n}</span>
                {active && <span className="lyr-active-tag mono">active</span>}
              </button>
              <button type="button" className="btn btn-ghost btn-icon lyr-toggle" disabled={readOnly}
                aria-label={`${l.visible ? 'Hide' : 'Show'} ${l.name}`} aria-pressed={!l.visible}
                title={l.visible ? `Hide ${l.name} on the canvas` : `${l.name} is hidden`}
                onClick={() => patch(l.id, { visible: !l.visible })}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{l.visible ? EYE : EYE_OFF}</svg>
              </button>
              <button type="button" className="btn btn-ghost btn-icon lyr-toggle" disabled={readOnly}
                aria-label={`${l.locked ? 'Unlock' : 'Lock'} ${l.name}`} aria-pressed={l.locked}
                title={l.locked ? `${l.name} is locked — wires and text on it refuse edits` : `Lock ${l.name} against edits`}
                onClick={() => patch(l.id, { locked: !l.locked })}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{l.locked ? LOCK : UNLOCK}</svg>
              </button>
            </li>
          );
        })}
      </ul>

      <p className="lyr-foot">
        <a className="lyr-link" href="/tools/trace-width.html" target="_blank" rel="noopener noreferrer">
          Trace width &amp; impedance →
        </a>
        <span className="lyr-foot-note">Opens the bench calculator in a new tab.</span>
      </p>
    </div>
  );
}
