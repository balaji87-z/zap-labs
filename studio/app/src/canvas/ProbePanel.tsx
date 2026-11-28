// Probe panel (P13): connect a physical probe (studio/probe) and read the real
// board next to the simulation. Each lead is put on a net; while the
// simulation runs, every reading is compared with the solver's voltage for
// that net and a divergence is flagged with what it suggests.
//
// A recording also says what the board's parts actually are (characterise.ts):
// the Measure parts section lists them, and a measured value can be put to
// use in the simulation, which is the one thing here that edits the design.
//
// The connection belongs to the workspace (probelink.ts), so it survives
// switching dock tabs; this panel only renders the store.
import { useState } from 'react';
import { useProbe, probe, webSerialAvailable, WebSerialTransport, RelayTransport, SimulatedTransport, RELAY_URL } from './probelink';
import { PROBE_TOL_ABS, PROBE_TOL_REL, netKey } from './probe';
import type { CompareRow, CompareStatus } from './probe';
import { withMeasuredModel } from './characterise';
import type { Characterisation, Finding } from './characterise';
import type { Design } from './model';

const STATUS: Record<CompareStatus, { mark: string; label: string }> = {
  match: { mark: '✓', label: 'matches' },
  diverges: { mark: '✗', label: 'diverges' },
  unsafe: { mark: '!', label: 'outside the input range' },
  changing: { mark: '~', label: 'changing, not compared' },
  'no-prediction': { mark: '–', label: 'nothing to compare with' },
  'no-signal': { mark: '', label: 'no reading' },
  unmapped: { mark: '', label: 'not connected' },
};

const fileName = (project: string, suffix: string) =>
  `${(project || 'board').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'board'}-${suffix}`;

function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

interface Props {
  design: Design;
  name: string;
  /** the simulation is running, so the solver has voltages to compare with */
  solving: boolean;
  readOnly: boolean;
  onChange: (next: Design) => void;
}

export default function ProbePanel({ design, name, solving, readOnly, onChange }: Props) {
  const { phase, source, error, snap, openMs, recording, fault, mapEdited, rows, tally, measure, recorded } = useProbe();
  const [allLeads, setAllLeads] = useState(false);
  const nets = design.nets || [];
  const on = phase === 'on';
  const live = on && snap?.status === 'live';

  const shown = rows.filter((r) => allLeads || r.kind === 'analog' || r.status !== 'unmapped');
  const hiddenCount = rows.length - shown.length;

  let state = 'Not connected';
  if (phase === 'connecting') state = 'Connecting…';
  else if (on && snap) {
    if (snap.status === 'live' && snap.hello) {
      state = `Live · ${snap.hello.firmware} · reference ${(snap.hello.vrefMv / 1000).toFixed(2)} V · ${snap.hello.hz} frames/s`;
    } else if (snap.status === 'stale') {
      state = 'The probe has gone quiet. Check the cable.';
    } else if (openMs < 3000) {
      state = 'Connected. Waiting for the probe…';
    } else {
      state = 'Connected, but nothing on this port speaks the probe protocol. Upload the zap_probe sketch (studio/probe) to the board.';
    }
  }

  let verdict: string;
  if (tally.mapped === 0) verdict = 'Choose the net each lead is clipped to.';
  else if (!solving) verdict = 'Run the simulation to compare the readings with the solver.';
  else if (!live) verdict = 'Connect a probe to compare the board with the simulation.';
  else {
    const compared = tally.match + tally.diverges;
    verdict = tally.diverges
      ? `${tally.diverges} of ${compared} compared lead${compared === 1 ? '' : 's'} diverge${tally.diverges === 1 ? 's' : ''} from the simulation.`
      : compared
        ? `${compared === 1 ? 'The compared lead matches' : `All ${compared} compared leads match`} the simulation.`
        : 'No lead can be compared yet.';
  }

  return (
    <div className="probepanel" data-testid="probe-panel">
      <div className="probe-head">
        <p className={`probe-state${live ? ' is-live' : ''}`} role="status" data-testid="probe-state">
          <span className="probe-dot" aria-hidden="true" />{state}
        </p>
        {phase === 'off' ? (
          <div className="probe-connect">
            <button type="button" className="btn btn-soft btn-sm" disabled={!webSerialAvailable()}
              title={webSerialAvailable() ? 'Pick the probe\u2019s USB serial port' : 'This browser cannot open serial ports'}
              onClick={() => void probe.connect(new WebSerialTransport())}>Connect USB probe</button>
            <button type="button" className="btn btn-ghost btn-sm" title={`Connect through the relay at ${RELAY_URL}`}
              onClick={() => void probe.connect(new RelayTransport())}>Use relay</button>
            <button type="button" className="btn btn-ghost btn-sm" title="No hardware: replays the simulation\u2019s voltages as a probe would read them"
              onClick={() => void probe.connect(new SimulatedTransport(() => probe.simulatedInputs()))}>Simulated probe</button>
          </div>
        ) : (
          <div className="probe-connect">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void probe.disconnect()}>Disconnect</button>
          </div>
        )}
        {phase === 'off' && !webSerialAvailable() && (
          <p className="dock-note">This browser cannot open serial ports. Use Chrome or Edge, or start the relay: <span className="mono">node studio/probe/relay.js</span></p>
        )}
        {error && <p className="probe-error" role="alert">{error}</p>}
      </div>

      {tally.unsafe > 0 && (
        <p className="probe-error" role="alert" data-testid="probe-unsafe">
          {tally.unsafe === 1 ? 'One lead is' : `${tally.unsafe} leads are`} on a net the design drives outside the probe’s 0 to 5 V input range. Do not connect {tally.unsafe === 1 ? 'it' : 'them'}.
        </p>
      )}

      <p className={`probe-verdict${live && solving && tally.diverges ? ' is-bad' : live && solving && tally.match ? ' is-good' : ''}`} data-testid="probe-verdict">{verdict}</p>

      <table className="probe-table">
        <thead>
          <tr>
            <th scope="col">Lead</th>
            <th scope="col">Net</th>
            <th scope="col">Board</th>
            <th scope="col">Solver</th>
            <th scope="col"><span className="sr-only">Result</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r: CompareRow) => (
            <ProbeRow key={r.channel} row={r} nets={nets} />
          ))}
        </tbody>
      </table>

      <div className="probe-acts">
        {(hiddenCount > 0 || allLeads) && (
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={allLeads} onClick={() => setAllLeads(!allLeads)}>
            {allLeads ? 'Hide unused digital leads' : `Show ${hiddenCount} unused digital lead${hiddenCount === 1 ? '' : 's'}`}
          </button>
        )}
        {mapEdited && (
          <button type="button" className="btn btn-ghost btn-sm" title="Put each lead back on the controller pin with its name"
            onClick={() => probe.resetMap()}>Reset leads</button>
        )}
      </div>

      {on && source === 'sim' && (
        <div className="probe-sim">
          <p className="dock-note">
            The simulated probe reads back the solver’s own voltages with ADC noise, so it agrees with the simulation until you break a lead.
          </p>
          <label className="probe-fault">
            <span>Break a lead</span>
            <select className="select insp-input" value={fault || ''} data-testid="probe-fault"
              onChange={(e) => probe.setFault(e.target.value || null)}>
              <option value="">None</option>
              {rows.filter((r) => r.status !== 'unmapped').map((r) => (
                <option key={r.channel} value={r.channel}>{r.channel} reads 0 V</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {on && snap && (
        <div className="probe-foot">
          <p className="probe-counts mono" data-testid="probe-counts">
            {snap.frames.toLocaleString('en-US')} frames · {snap.bad} damaged · {snap.dropped} lost
          </p>
          <div className="probe-acts">
            <button type="button" className="btn btn-ghost btn-sm" disabled={!live && !recording} aria-pressed={recording}
              onClick={() => probe.setRecording(!recording)}>
              {recording ? `Stop recording (${snap.recorded.toLocaleString('en-US')})` : 'Record'}
            </button>
            {!recording && snap.recorded > 0 && (
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => { const csv = probe.recordingCsv(); if (csv) download(fileName(name, 'probe.csv'), csv); }}>
                Download CSV ({snap.recorded.toLocaleString('en-US')} frames)
              </button>
            )}
          </div>
        </div>
      )}

      {measure.findings.length > 0 && (
        <MeasureParts measure={measure} recording={recording} recorded={recorded} readOnly={readOnly}
          onModel={(partId, model) => onChange(withMeasuredModel(design, partId, model))}
          onDownload={() => { const json = probe.datasetJson(name); if (json) download(fileName(name, 'parts.json'), json, 'application/json'); }} />
      )}

      <p className="dock-note">
        A reading matches within ±({PROBE_TOL_ABS.toFixed(2)} V + {Math.round(PROBE_TOL_REL * 100)} %). The leads are 0 to 5 V inputs:
        connect the probe’s GND to the board’s ground first, and never to a net above 5 V.
      </p>
    </div>
  );
}

function ProbeRow({ row, nets }: { row: CompareRow; nets: NonNullable<Design['nets']> }) {
  const st = STATUS[row.status];
  return (
    <>
      <tr className={`probe-row st-${row.status}`} data-lead={row.channel} data-status={row.status}>
        <th scope="row" className="mono">{row.channel}</th>
        <td>
          <select className="select insp-input" aria-label={`Net for lead ${row.channel}`} value={row.netId || ''}
            onChange={(e) => probe.setLead(row.channel, e.target.value || null)}>
            <option value="">—</option>
            {nets.map((n) => <option key={n.id} value={n.id}>{netKey(n)}</option>)}
          </select>
        </td>
        <td className="mono probe-val" data-col="board">{row.measured}</td>
        <td className="mono probe-val" data-col="solver"
          title={row.kind === 'digital' && row.predictedVolts !== null ? `${row.predictedVolts.toFixed(2)} V` : undefined}>{row.predicted}</td>
        <td className="probe-mark">
          {st.mark && <span aria-hidden="true">{st.mark}</span>}
          <span className="sr-only">{st.label}</span>
        </td>
      </tr>
      {row.note && (
        <tr className={`probe-note st-${row.status}`} data-note-for={row.channel}>
          <td colSpan={5}>{row.note}</td>
        </tr>
      )}
    </>
  );
}

interface MeasureProps {
  measure: Characterisation;
  recording: boolean;
  recorded: boolean;
  readOnly: boolean;
  onModel: (partId: string, model: string | null) => void;
  onDownload: () => void;
}

function MeasureParts({ measure, recording, recorded, readOnly, onModel, onDownload }: MeasureProps) {
  const measured = measure.findings.filter((f) => f.measured).length;
  let intro: string;
  if (recording) intro = 'Recording. Stop to see what it measured.';
  else if (!recorded) intro = 'A recording can work out what these parts really are. Record while the board runs, then stop.';
  else {
    const secs = measure.seconds < 10 ? measure.seconds.toFixed(1) : String(Math.round(measure.seconds));
    const moving = measure.moving >= 0.05 ? `; the leads were moving for ${Math.round(measure.moving * 100)} % of it` : '';
    intro = `From ${secs} s recorded: ${measure.points} steady reading${measure.points === 1 ? '' : 's'}${moving}.`;
  }
  return (
    <section className="probe-parts" data-testid="probe-parts" aria-labelledby="probe-parts-h">
      <h3 id="probe-parts-h" className="probe-parts-h">Measure parts</h3>
      <p className="dock-note" data-testid="probe-parts-intro">{intro}</p>
      {recorded && measure.simulated && (
        <p className="dock-note" data-testid="probe-parts-sim">
          This recording came from the simulated probe, so these are the solver’s own numbers, not measurements of a board.
        </p>
      )}
      <ul className="probe-findings">
        {measure.findings.map((f: Finding) => (
          <li key={f.key} className={`probe-finding st-${f.state}`} data-finding={f.key} data-state={f.state}>
            <p className="probe-finding-title">
              {f.title}
              {f.inUse && <span className="chip probe-inuse">measured model in use</span>}
            </p>
            <p className="probe-finding-line">{f.line}</p>
            {f.notes.length > 0 && (
              <details className="probe-finding-notes">
                <summary>How it was read</summary>
                <ul>{f.notes.map((n) => <li key={n}>{n}</li>)}</ul>
              </details>
            )}
            {!readOnly && (f.apply || f.inUse) && (
              <div className="probe-acts">
                {f.apply && (
                  <button type="button" className="btn btn-soft btn-sm" title="The simulation models this part as measured. Its value, and the BOM, stay as designed."
                    onClick={() => onModel(f.apply!.partId, f.apply!.model)}>{f.apply.label} in the simulation</button>
                )}
                {f.inUse && (
                  <button type="button" className="btn btn-ghost btn-sm" title="Remove the measured model: the simulation goes back to the design value"
                    onClick={() => onModel(f.partIds[0], null)}>Back to the design value</button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {recorded && measured > 0 && (
        <div className="probe-acts">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDownload}>
            Download dataset ({measured} part{measured === 1 ? '' : 's'}, JSON)
          </button>
        </div>
      )}
    </section>
  );
}
