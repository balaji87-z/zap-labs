// Probe panel (P13): connect a physical probe (studio/probe) and read the real
// board next to the simulation. Each lead is put on a net; while the
// simulation runs, every reading is compared with the solver's voltage for
// that net and a divergence is flagged with what it suggests.
//
// A recording also says what the board's parts actually are (characterise.ts):
// the Measure parts section lists them, and a measured value can be put to
// use in the simulation, which is the one thing here that edits the design.
// Measurements can be kept in the part library, which carries them to other
// boards that use the same parts.
//
// A capacitor's ESR and an inductor's inductance are read from a fast capture,
// during which the probe drives one of its own leads. That is the only time
// the probe is not passive, so the control names the net it will drive and
// asks before it does.
//
// The connection belongs to the workspace (probelink.ts), so it survives
// switching dock tabs; this panel only renders the store.
import { useMemo, useRef, useState } from 'react';
import { useProbe, probe, webSerialAvailable, WebSerialTransport, RelayTransport, SimulatedTransport, RELAY_URL } from './probelink';
import { PROBE_TOL_ABS, PROBE_TOL_REL, netKey } from './probe';
import type { CompareRow, CompareStatus } from './probe';
import { withMeasuredModel, fmtEng } from './characterise';
import type { Characterisation, Finding, Trace } from './characterise';
import type { FastState } from './probelink';
import { libraryMatches, withLibraryValue } from './partlib';
import type { LibMatch } from './partlib';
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
  refdes: Map<string, string>;
  /** sets a live control of the running simulation (never saved) */
  onControl: (partId: string, control: string, value: number) => void;
}

export default function ProbePanel({ design, name, solving, readOnly, onChange, refdes, onControl }: Props) {
  const { phase, source, error, waiting, snap, openMs, recording, fault, mapEdited, rows, tally, measure, recorded, captured, fast, library } = useProbe();
  const matches = useMemo(() => libraryMatches(library, design, refdes), [library, design, refdes]);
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
              onClick={() => void probe.connect(new SimulatedTransport(() => probe.simulatedInputs(), (req) => probe.simulatedBurst(req)))}>Simulated probe</button>
          </div>
        ) : (
          <div className="probe-connect">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void probe.disconnect()}>{phase === 'connecting' ? 'Cancel' : 'Disconnect'}</button>
          </div>
        )}
        {phase === 'connecting' && waiting && <p className="dock-note" role="status" data-testid="probe-waiting">{waiting}</p>}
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
        <MeasureParts measure={measure} recording={recording} recorded={recorded} captured={captured} readOnly={readOnly} solving={solving}
          fast={fast} connected={on} live={live} simulatedProbe={source === 'sim'} viaRelay={source === 'relay'} firmware={snap?.hello?.firmware || ''}
          onFast={(key) => probe.fastCapture(key)}
          onModel={(partId, model) => onChange(withMeasuredModel(design, partId, model))}
          onControl={onControl}
          onSave={() => probe.saveToLibrary(name)}
          onDownload={() => { const json = probe.datasetJson(name); if (json) download(fileName(name, 'parts.json'), json, 'application/json'); }} />
      )}

      {matches.length > 0 && (
        <PartLibrarySection matches={matches} readOnly={readOnly}
          onUse={(ids, model) => onChange(withLibraryValue(design, ids, model))} />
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

/** The captured edge: the readings, the fitted curve over them, and a dashed line where the drive switched. */
function EdgePlot({ trace, title }: { trace: Trace; title: string }) {
  const W = 280; const H = 92; const PAD = 4;
  const t0 = trace.seconds[0]; const t1 = trace.seconds[trace.seconds.length - 1];
  const x = (t: number) => PAD + ((t - t0) / Math.max(1e-12, t1 - t0)) * (W - 2 * PAD);
  const y = (v: number) => H - PAD - (Math.max(0, Math.min(trace.top, v)) / trace.top) * (H - 2 * PAD);
  const at = (i: number, v: number) => `${x(trace.seconds[i]).toFixed(1)},${y(v).toFixed(1)}`;
  // the fit is only drawn where it was made: runs of readings that were fitted
  const runs: string[][] = [];
  let run: string[] = [];
  trace.fit.forEach((v, i) => {
    if (v === null) { if (run.length > 1) runs.push(run); run = []; } else run.push(at(i, v));
  });
  if (run.length > 1) runs.push(run);
  const span = fmtEng(t1 - t0, 's');
  return (
    <figure className="probe-plot" data-testid="probe-plot">
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${title}: ${trace.volts.length} readings over ${span}, from ${Math.min(...trace.volts).toFixed(2)} V to ${Math.max(...trace.volts).toFixed(2)} V.`}>
        <line className="probe-plot-axis" x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} />
        {trace.edges.map((e) => <line key={e} className="probe-plot-edge" x1={x(e)} x2={x(e)} y1={PAD} y2={H - PAD} />)}
        <polyline className="probe-plot-read" points={trace.volts.map((v, i) => at(i, v)).join(' ')} />
        {runs.map((r) => <polyline key={r[0]} className="probe-plot-fit" points={r.join(' ')} />)}
      </svg>
      <figcaption>
        {trace.volts.length} readings over {span}, 0 to {trace.top.toFixed(2)} V. The drive switched at the dashed line{trace.edges.length === 1 ? '' : 's'}
        {runs.length ? '; the fitted curve is drawn over the readings it was fitted to.' : '.'}
      </figcaption>
    </figure>
  );
}

interface MeasureProps {
  measure: Characterisation;
  recording: boolean;
  recorded: boolean;
  captured: boolean;
  fast: FastState;
  connected: boolean;
  /** a probe is connected and delivering frames */
  live: boolean;
  simulatedProbe: boolean;
  viaRelay: boolean;
  firmware: string;
  onFast: (key: string) => void;
  readOnly: boolean;
  solving: boolean;
  onModel: (partId: string, model: string | null) => void;
  onControl: (partId: string, control: string, value: number) => void;
  onSave: () => { added: number; skipped: string[] };
  onDownload: () => void;
}

/** Why a fast capture cannot be asked for right now, or null when it can. */
function fastBlocked(fast: FastState, connected: boolean, live: boolean, recording: boolean, firmware: string, viaRelay: boolean): string | null {
  if (!connected) return 'Connect a probe to make a fast capture.';
  if (!live) return 'Waiting for the probe to answer.';
  if (fast.support === 'unknown') return 'Asking the probe whether its firmware has a fast capture\u2026';
  if (fast.support === 'no') {
    return `This firmware${firmware ? ` (${firmware})` : ''} has no fast capture: it did not answer when asked. Upload the current zap_probe sketch (studio/probe) to the probe, then connect again.`
      + (viaRelay ? ' A relay that is replaying a file rather than reading a port cannot pass the question on, and looks the same from here.' : '');
  }
  if (fast.support === 'read-only') return 'This connection only listens to the probe, so it cannot ask for a fast capture.';
  if (recording) return 'Stop the recording before making a fast capture.';
  return null;
}

function MeasureParts({
  measure, recording, recorded, captured, fast, connected, live, simulatedProbe, viaRelay, firmware, onFast, readOnly, solving, onModel, onControl, onSave, onDownload,
}: MeasureProps) {
  const measured = measure.findings.filter((f) => f.measured).length;
  // what the library keeps: one part's own property, not a ratio or a knob position; never what the simulated probe gave
  const keepable = measure.findings.filter((f) => {
    const m = f.measured;
    if (!m) return false;
    if (f.fast !== undefined) return !f.simulated && (m.kind === 'inductance' || (m.kind === 'esr' && (m.ohms !== null || m.farads !== null)));
    return recorded && !measure.simulated && (m.kind === 'junction' || m.kind === 'rc');
  }).length;
  const [armed, setArmed] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const save = () => {
    const { added, skipped } = onSave();
    const left = skipped.length ? ` ${skipped.join(', ')} ${skipped.length === 1 ? 'has' : 'have'} no value or part number to file ${skipped.length === 1 ? 'it' : 'them'} under.` : '';
    setSaved(`${added ? `Saved ${added} measurement${added === 1 ? '' : 's'} to the part library.` : 'Nothing was saved.'}${left}`);
  };
  let intro: string;
  if (recording) intro = 'Recording. Stop to see what it measured.';
  else if (!recorded) {
    intro = captured
      ? 'From fast captures only so far. A recording can work out the other parts: record while the board runs, then stop.'
      : 'A recording can work out what these parts really are. Record while the board runs, then stop.';
  }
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
            {f.simulated && (
              <p className="dock-note" data-testid="probe-fast-sim">
                Captured from the simulated probe: the design’s own values played back, not a measurement of a board.
              </p>
            )}
            {f.measured?.kind === 'esr' && (
              <p className="dock-note" data-testid="probe-esr-why">
                {f.measured.ohms !== null ? 'The ESR is kept in the dataset and the part library. ' : ''}
                The simulation models a capacitor without ESR, so an ESR is never offered to it.
              </p>
            )}
            {f.trace && <EdgePlot trace={f.trace} title={f.title} />}
            {f.notes.length > 0 && (
              <details className="probe-finding-notes">
                <summary>How it was read</summary>
                <ul>{f.notes.map((n) => <li key={n}>{n}</li>)}</ul>
              </details>
            )}
            {f.fast && (() => {
              const plan = f.fast;
              const blocked = fastBlocked(fast, connected, live, recording, firmware, viaRelay);
              const busy = fast.busy === f.key;
              const error = fast.error && fast.error.key === f.key ? fast.error.text : null;
              return (
                <div className="probe-fast" data-testid="probe-fast">
                  {busy ? (
                    <p className="dock-note" role="status">Capturing: about {plan.seconds < 1.5 ? 'a second' : `${Math.ceil(plan.seconds)} seconds`}. The probe is driving {plan.driveNet}.</p>
                  ) : armed === f.key && !blocked ? (
                    <>
                      <p className="probe-fast-warn">{simulatedProbe ? `Simulated probe: nothing is driven. On a board, ${plan.warning.replace(/^The probe will/, 'the probe would')}` : plan.warning}</p>
                      <div className="probe-acts">
                        <button type="button" className="btn btn-soft btn-sm" disabled={fast.busy !== null}
                          onClick={() => { setArmed(null); onFast(f.key); }}>Drive {plan.drive} and capture</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setArmed(null)}>Cancel</button>
                      </div>
                    </>
                  ) : (
                    <div className="probe-acts">
                      <button type="button" className="btn btn-soft btn-sm" disabled={!!blocked || fast.busy !== null}
                        title={`Samples ${plan.lead} at the probe’s full speed while it drives ${plan.driveNet} from ${plan.drive}`}
                        onClick={() => setArmed(f.key)}>{f.trace ? 'Fast capture again' : 'Fast capture'}</button>
                    </div>
                  )}
                  {blocked && !busy && <p className="dock-note" data-testid="probe-fast-blocked">{blocked}</p>}
                  {error && !busy && <p className="probe-error" role="alert">{error}</p>}
                </div>
              );
            })()}
            {f.control && (
              <div className="probe-acts">
                <button type="button" className="btn btn-soft btn-sm" disabled={!solving}
                  title={solving ? 'Moves the running simulation\u2019s control. The saved design is not changed.' : 'Run the simulation first: the control only exists while it runs'}
                  onClick={() => onControl(f.control!.partId, f.control!.control, f.control!.value)}>{f.control.label}</button>
              </div>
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
      {(recorded || captured) && measured > 0 && (
        <div className="probe-acts">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDownload}>
            Download dataset ({measured} part{measured === 1 ? '' : 's'}, JSON)
          </button>
          {keepable > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={save}
              title="Keeps these measurements by kind of part, for other boards that use the same parts">
              Save to part library
            </button>
          )}
        </div>
      )}
      {(recorded || captured) && saved && <p className="dock-note" role="status" data-testid="probe-saved">{saved}</p>}
    </section>
  );
}

function PartLibrarySection({ matches, readOnly, onUse }: {
  matches: LibMatch[];
  readOnly: boolean;
  onUse: (partIds: string[], model: string) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const here = matches.filter((m) => m.open.length > 0).length;
  // open when there is something to offer; after that it is the user's to open and close
  const [open, setOpen] = useState(here > 0);
  return (
    <details className="probe-library" data-testid="probe-library" open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        Part library · {matches.length} part{matches.length === 1 ? '' : 's'}
        {here > 0 ? `, ${here} on this board` : ''}
      </summary>
      <p className="dock-note">Parts measured on real boards, kept in this browser. A part is recognised by its part number, or by its type, value and footprint.</p>
      <ul className="probe-findings">
        {matches.map(({ entry, value, open, using, here: onBoard }) => (
          <li key={entry.key} className="probe-finding" data-entry={entry.key}>
            <p className="probe-finding-title">{entry.label}</p>
            <p className="probe-finding-line">
              {value.text}{entry.quantity === 'forward-voltage' ? ' at its reference current' : ''}
              {`, ${value.spreadText}`}
              {` · ${value.n} measurement${value.n === 1 ? '' : 's'} on ${value.boards} board${value.boards === 1 ? '' : 's'}`}
              {using.length > 0 ? ` · in use by ${using.join(', ')}` : ''}
            </p>
            {value.model === null && (
              <p className="dock-note">
                A record only{onBoard.length ? ` (${onBoard.join(', ')} on this board)` : ''}: the simulation models a capacitor without ESR, so there is nothing to put it in.
              </p>
            )}
            <div className="probe-acts">
              {!readOnly && open.length > 0 && value.model !== null && (
                <button type="button" className="btn btn-soft btn-sm"
                  title="The simulation models these parts as measured. Their value, and the BOM, stay as designed."
                  onClick={() => onUse(open.map((p) => p.id), value.model!)}>
                  Use {value.text} for {open.map((p) => p.ref).join(', ')}
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => probe.removeFromLibrary(entry.key)}
                aria-label={`Remove ${entry.label} from the part library`}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
      <div className="probe-acts">
        <button type="button" className="btn btn-ghost btn-sm"
          onClick={() => download('zaplabs-part-library.json', probe.libraryJson(), 'application/json')}>Download library</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => file.current?.click()}>Import…</button>
        <input ref={file} type="file" accept="application/json,.json" hidden data-testid="probe-library-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            void f.text().then((text) => {
              const n = probe.importLibrary(text);
              setNote(n ? `Imported ${n} part${n === 1 ? '' : 's'}.` : 'That file is not a ZapLabs part library.');
            });
          }} />
      </div>
      {note && <p className="dock-note" role="status">{note}</p>}
    </details>
  );
}
