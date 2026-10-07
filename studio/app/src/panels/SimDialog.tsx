// Simulation dialog (spec §10.14): analysis setup buffered locally and saved
// as ONE undoable design write (same meta.simulation the Inspector's
// Simulation section reads, so both stay in step), model coverage across the
// board's parts with a missing-only agent hand-off, and a deterministic
// connectivity netlist with a text export (P7f). P9b adds the DC operating
// point itself (canvas/solver MNA, run locally on the board as shown), and
// P10a adds nonlinear junctions: LED/diode forward current + voltage with
// overcurrent/reverse warnings. AC/transient and waveforms still ship with
// the full runner — nothing here invents a result.
import { useState } from 'react';
import type { Design } from '../canvas/model';
import {
  ANALYSES, coverage, fillSimPrompt, missingModels,
  netlistFilename, netlistOf, simSetup,
} from '../canvas/sim';
import type { Analysis } from '../canvas/sim';
import { solveDc, fmtV, fmtA } from '../canvas/solver';
import type { SolveResult } from '../canvas/solver';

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
  const [runResult, setRunResult] = useState<SolveResult | null>(null);  // P9b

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

      <section className="sim-sec" aria-labelledby="sim-run-h">
        <div className="sim-sec-head">
          <h3 id="sim-run-h" className="sim-h">Run</h3>
          {analysis === 'DC' ? (
            <button type="button" className="btn btn-soft btn-sm sim-run-dc"
              disabled={cov.total === 0}
              title={cov.total === 0 ? 'Place components before solving' : 'Solve the DC operating point of the board as shown'}
              onClick={() => setRunResult(solveDc(design, refs))}>
              Run DC operating point
            </button>
          ) : (
            <span className="chip sim-run-later"
              title="This release solves the DC operating point; AC small-signal and transient ship with the full runner">
              {analysis} solving ships later
            </span>
          )}
        </div>
        {analysis === 'DC' && runResult && (runResult.ok ? (
          <div className="sim-results" aria-live="polite" aria-label="DC operating point">
            <table className="sim-table">
              <thead><tr><th>Net</th><th className="sim-num">Voltage</th></tr></thead>
              <tbody>
                {runResult.nodes.map((n) => (
                  <tr key={n.net}><td className="mono sim-net-name">{n.net}</td><td className="mono sim-num">{fmtV(n.volts)}</td></tr>
                ))}
              </tbody>
            </table>
            {runResult.sources.length > 0 && (
              <table className="sim-table">
                <thead><tr><th>Source</th><th className="sim-num">Current delivered</th></tr></thead>
                <tbody>
                  {runResult.sources.map((s) => (
                    <tr key={s.ref}><td className="mono sim-net-name">{s.ref}</td><td className="mono sim-num">{fmtA(s.amps)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {runResult.devices.length > 0 && (
              <table className="sim-table">
                <thead><tr><th>Device</th><th className="sim-num">Forward</th><th className="sim-num">Current</th></tr></thead>
                <tbody>
                  {runResult.devices.map((d) => (
                    <tr key={d.ref}><td className="mono sim-net-name">{d.ref}</td><td className="mono sim-num">{fmtV(d.volts)}</td><td className="mono sim-num">{fmtA(d.amps)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {runResult.warnings.length > 0 && (
              <ul className="sim-warn" aria-label="Solver warnings">
                {runResult.warnings.map((w, i) => <li key={i} className="sim-warn-row">⚠ {w}</li>)}
              </ul>
            )}
          </div>
        ) : (
          <p className="sim-run-err" role="alert">{runResult.reason}</p>
        ))}
        <p className="dock-note sim-run-note">
          Solving runs locally on the board as shown — re-run after edits.
          AC, transient and waveforms ship with the full runner; this is never a waveform.
        </p>
      </section>

      <p className="sim-foot dock-note">
        Setup saves with the board as one undoable change. Coverage, netlist and the DC
        result are derived from the design — nothing is invented; AC/transient and
        waveforms ship with the full runner.
      </p>

      <div className="sim-foot-btns">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-soft btn-sm sim-save" disabled={readOnly} onClick={save}>Save setup</button>
      </div>
    </div>
  );
}
