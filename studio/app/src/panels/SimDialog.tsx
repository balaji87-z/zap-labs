// Simulation dialog (spec §10.14, P7f — basic): analysis setup buffered
// locally and saved as ONE undoable design write (same meta.simulation the
// Inspector's Simulation section reads, so both stay in step), model
// coverage across the board's parts with a missing-only agent hand-off,
// and a deterministic connectivity netlist with a text export. The honest
// scope: readiness + connectivity are derived from the design; the solver
// and waveform view ship later — nothing here invents a result.
import { useState } from 'react';
import type { Design } from '../canvas/model';
import {
  ANALYSES, coverage, fillSimPrompt, missingModels,
  netlistFilename, netlistOf, simSetup,
} from '../canvas/sim';
import type { Analysis } from '../canvas/sim';

export default function SimDialog({ design, refs, name, readOnly, onChange, onSaved, onCancel, onFix }: {
  design: Design;
  refs: Map<string, string>;
  name: string;
  readOnly: boolean;
  onChange: (next: Design) => void;
  onSaved?: () => void;
  onCancel?: () => void;
  onFix?: (prompt: string) => void;
}) {
  const start = simSetup(design);
  const [analysis, setAnalysis] = useState<Analysis>(start.analysis);
  const [temp, setTemp] = useState(start.temp);
  const [err, setErr] = useState('');

  const cov = coverage(design, refs);
  const missing = missingModels(cov);
  const netlist = netlistOf(design, refs, name);

  const save = () => {
    if (readOnly) return;
    const t = parseFloat(temp);
    if (!Number.isFinite(t)) { setErr('Temperature must be a number of degrees Celsius.'); return; }
    setErr('');
    onChange({
      ...design,
      meta: {
        ...(design.meta || {}),
        simulation: { ...(design.meta?.simulation || {}), analysis, temp },
      },
    });
    onSaved?.();
  };

  const exportNetlist = () => {
    const blob = new Blob([netlist], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = netlistFilename(name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="sim-panel">
      <section className="sim-sec" aria-labelledby="sim-setup-h">
        <div className="sim-sec-head">
          <h3 id="sim-setup-h" className="sim-h">Analysis setup</h3>
        </div>
        <div className="sim-fields">
          <label className="field">
            <span className="field-label">Analysis</span>
            <select className="input sim-analysis" value={analysis} disabled={readOnly}
              aria-label="Analysis"
              onChange={(e) => { setAnalysis(e.target.value as Analysis); setErr(''); }}>
              {ANALYSES.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Temperature (°C)</span>
            <input className="input sim-temp mono" inputMode="decimal" value={temp} disabled={readOnly}
              aria-label="Temperature in degrees Celsius"
              onChange={(e) => { setTemp(e.target.value); setErr(''); }} />
          </label>
        </div>
        {err && <p className="sim-err" role="alert">{err}</p>}
      </section>

      <section className="sim-sec" aria-labelledby="sim-cov-h">
        <div className="sim-sec-head">
          <h3 id="sim-cov-h" className="sim-h">Model coverage</h3>
          <span className="chip sim-cov-chip" title="Parts with a linked simulation model">
            {cov.withModel} of {cov.total} part{cov.total === 1 ? '' : 's'} have simulation models
          </span>
          <button type="button" className="btn btn-soft btn-sm sim-fix" disabled={readOnly || !missing.length}
            title="Hand the unmodelled parts to the agent"
            onClick={() => onFix?.(fillSimPrompt(cov))}>
            Fill missing with agent
          </button>
        </div>
        {cov.total === 0 ? (
          <p className="dock-note">No parts on this board yet — place components to check coverage.</p>
        ) : (
          <ul className="sim-rows" aria-label="Parts by simulation model">
            {cov.parts.map((p) => (
              <li key={p.id} className="sim-row">
                <span className="sim-ref mono">{p.ref}</span>
                <span className="sim-what">{[p.type, p.value].filter(Boolean).join(' · ')}</span>
                {p.model
                  ? <span className="chip chip-ok sim-model" title="Linked model">{p.model}</span>
                  : <span className="chip sim-model-missing" title="No simModel on this part">No model</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="sim-sec" aria-labelledby="sim-net-h">
        <div className="sim-sec-head">
          <h3 id="sim-net-h" className="sim-h">Netlist</h3>
          <button type="button" className="btn btn-ghost btn-sm sim-export" onClick={exportNetlist}>
            Export netlist
          </button>
        </div>
        <pre className="sim-netlist mono" aria-label="Connectivity netlist">{netlist}</pre>
      </section>

      <p className="sim-foot dock-note">
        Setup saves with the board as one undoable change. Coverage and netlist are derived live
        from the design — no result is invented; solving and waveforms ship with the full runner.
      </p>

      <div className="sim-foot-btns">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-soft btn-sm sim-save" disabled={readOnly} onClick={save}>Save setup</button>
      </div>
    </div>
  );
}
