// Checks panel (P4d · §10.11): ERC/DRC-style list fed by POST /validate.
// Severity icons, focus-on-click (select + cross-probe the object), filters,
// per-finding actions — Explain (asks the agent), Fix (scripted remedy),
// Waive (with reason, browser-local). Top-bar counts live in Workspace.
//
// Waivers key on category|message (stable across runs — the server stores a
// fresh row per run, so row ids can't key a waiver).
import { useCallback, useMemo, useState } from 'react';
import type { ValidationRow } from '../api';
import type { Design } from '../canvas/model';
import { selectFrom } from '../selectbus';
import { crossProbe } from '../canvas/crossprobe';

export type Waiver = Record<string, string>;   // "category|message" → reason

export const checkKey = (r: Pick<ValidationRow, 'category' | 'message'>) => `${r.category}|${r.message}`;

interface Props {
  design: Design;
  readOnly: boolean;
  rows: ValidationRow[] | null;      // null = never ran; [] = ran, clean
  loading: boolean;
  onRun: () => void;                 // re-run checks
  onExplain: (message: string) => void;   // hands a prompt to the Agent dock
  onFix: (message: string) => void;       // hands a fix prompt to the Agent dock
  waivers: Waiver;
  onWaive: (checkId: string, reason: string) => void;
  onUnwaive: (checkId: string) => void;
}

const SEV_ICON: Record<string, string> = { error: '✗', warning: '▲', info: 'ℹ' };
type Filter = 'all' | 'error' | 'warning';

export default function ChecksPanel({ design, readOnly, rows, loading, onRun, onExplain, onFix, waivers, onWaive, onUnwaive }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [waiving, setWaiving] = useState<string | null>(null);   // checkKey being waived
  const [waiverReason, setWaiverReason] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null); // checkKey detail

  const run = useCallback(() => { if (!readOnly && !loading) onRun(); }, [readOnly, loading, onRun]);

  const counts = useMemo(() => {
    const live = (rows || []).filter((r) => !waivers[checkKey(r)]);
    return {
      error: live.filter((r) => r.severity === 'error').length,
      warning: live.filter((r) => r.severity === 'warning').length,
      info: live.filter((r) => r.severity === 'info').length,
      waived: (rows || []).length - live.length,
      total: live.length,
    };
  }, [rows, waivers]);
  const shown = useMemo(() => {
    const all = rows || [];
    if (filter === 'all') return all;
    return all.filter((r) => r.severity === filter);
  }, [rows, filter]);

  // Resolve a finding's component for focus-on-click: stored ids first, then
  // a refdes-ish name match against the board.
  const compFor = useCallback((row: ValidationRow): string | null => {
    const ids = Array.isArray(row.component_ids) ? row.component_ids : (Array.isArray((row as any).componentIds) ? (row as any).componentIds : []);
    if (ids.length) return ids[0];
    const names = (design.components || []).map((c) => c.name);
    const hit = names.find((nm) => nm && row.message.includes(nm));
    if (hit) return (design.components || []).find((c) => c.name === hit)!.id;
    return null;
  }, [design]);

  const focus = useCallback((row: ValidationRow) => {
    const cid = compFor(row);
    if (!cid) return;
    selectFrom([cid], 'panel', true);
    crossProbe(cid);
  }, [compFor]);

  const fixPrompt = useCallback((row: ValidationRow) => `Fix: ${row.message}`, []);
  const explainPrompt = useCallback((row: ValidationRow) => `Explain this finding and how to resolve it: ${row.message}`, []);

  return (
    <div className="checkspanel" data-testid="checks-panel">
      <div className="checkspanel-head">
        <div className="checkspanel-filters" role="group" aria-label="Filter findings by severity">
          {(['all', 'error', 'warning'] as Filter[]).map((f) => (
            <button key={f} type="button" className={`checkspanel-filter${filter === f ? ' on' : ''}`}
              aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : <><span aria-hidden="true">{SEV_ICON[f]}</span> {f[0].toUpperCase() + f.slice(1)} {counts[f]}</>}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-soft btn-sm" disabled={readOnly || loading} onClick={run}>
          {loading ? 'Checking…' : 'Run checks'}
        </button>
      </div>

      {rows === null && !loading && (
        <p className="dock-note">Run checks to analyze this board — power rails, pin shorts, LED resistors.</p>
      )}
      {loading && <p className="dock-note" role="status">Running design checks…</p>}

      {/* P8b §14 — finished counts announce politely, not just the run/clean states. */}
      {rows !== null && !loading && (
        <p className="sr-only" role="status">
          Design checks: {counts.error} error{counts.error === 1 ? '' : 's'}, {counts.warning} warning{counts.warning === 1 ? '' : 's'}, {counts.info} info{counts.info === 1 ? '' : 's'}.
        </p>
      )}

      {rows !== null && !loading && counts.total === 0 && (
        <div className="checkspanel-clean" role="status">
          <span className="checkspanel-clean-icon" aria-hidden="true">✓</span>
          <p>All checks pass{counts.waived ? ` — ${counts.waived} waived` : ''}.</p>
        </div>
      )}

      {rows !== null && !loading && shown.length > 0 && (
        <ul className="checkspanel-list" aria-label="Design findings">
          {shown.map((row) => {
            const key = checkKey(row);
            const waived = waivers[key];
            const cid = compFor(row);
            const isWaiving = waiving === key;
            const isOpen = expanded === key;
            return (
              <li key={row.id || key} className={`checkspanel-row sev-${row.severity}${isOpen ? ' open' : ''}${waived ? ' waived' : ''}`}>
                <div className="checkspanel-rowline">
                  <span className={`checkspanel-sev sev-${row.severity}`} aria-hidden="true">{SEV_ICON[row.severity] || '·'}</span>
                  <button type="button" className="checkspanel-msg"
                    title={cid ? 'Click to focus the part on the canvas' : undefined}
                    onClick={() => { setExpanded(isOpen ? null : key); if (cid && !waived) focus(row); }}>
                    {row.message}
                  </button>
                  <span className="checkspanel-cat mono">{row.category}</span>
                </div>
                {isOpen && (
                  <div className="checkspanel-detail">
                    <div className="checkspanel-acts">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onExplain(explainPrompt(row))}>Explain</button>
                      {!readOnly && !waived && row.severity !== 'info' && (
                        <button type="button" className="btn btn-soft btn-sm" onClick={() => onFix(fixPrompt(row))}>Fix with agent</button>
                      )}
                      {!readOnly && !waived && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setWaiving(key); setWaiverReason(''); }}>
                          Waive
                        </button>
                      )}
                      {!readOnly && waived && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onUnwaive(key)}>Unwaive</button>
                      )}
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setExpanded(null); }}>Close</button>
                    </div>
                    {isWaiving && (
                      <div className="checkspanel-waive">
                        <label className="field">
                          <span className="field-label">Why waive this? (required)</span>
                          <input className="input" value={waiverReason} autoFocus
                            placeholder="e.g. external pull-ups on the carrier board"
                            onChange={(e) => setWaiverReason(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && waiverReason.trim()) { onWaive(key, waiverReason.trim()); setWaiving(null); }
                            }} />
                        </label>
                        <div className="checkspanel-waive-acts">
                          <button type="button" className="btn btn-soft btn-sm" disabled={!waiverReason.trim()}
                            onClick={() => { onWaive(key, waiverReason.trim()); setWaiving(null); }}>Waive</button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setWaiving(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                    {waived && !isWaiving && (
                      <p className="checkspanel-waived mono" title={waived}>waived — {waived}</p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {rows !== null && !loading && counts.total > 0 && shown.length === 0 && (
        <p className="dock-note">No {filter} findings — switch the filter to see the rest.</p>
      )}
    </div>
  );
}
