// Version history dialog (spec §9.5, P9a): lists the snapshot rows the server
// has been writing to hardware_revisions on every design save, read-only
// previews them in the canvas (Workspace swaps the shown design behind a
// "Viewing revision N" banner), and restores a chosen snapshot with the
// server-written restore route (design := snapshot, revision bumps, a new row
// records "Restored revision N" — nothing is destroyed). Undo/redo stays
// per-tab per the spec.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { Project, RevisionRow } from '../api';
import type { Design } from '../canvas/model';

export default function VersionHistoryDialog({ project, readOnly, onPreview, onRestore }: {
  project: Project;
  readOnly: boolean;                       // small-screen viewer (§10.19)
  onPreview: (rev: number, design: Design) => void;   // workspace swaps + closes
  onRestore: (rev: number) => Promise<string>;        // '' = success (workspace closes)
}) {
  const [rows, setRows] = useState<RevisionRow[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<number | null>(null);   // rev with an action in flight
  const [confirming, setConfirming] = useState(0);          // rev awaiting restore confirm

  const list = useCallback(async () => {
    setErr('');
    try {
      const { revisions } = await api.revisions(project.id);
      setRows(revisions);
    } catch (e: any) {
      setErr(e?.message || 'Could not load the revision history.');
    }
  }, [project.id]);

  useEffect(() => { void list(); }, [list]);

  const preview = async (rev: number) => {
    setBusy(rev); setErr('');
    try {
      const { revision } = await api.revision(project.id, rev);
      onPreview(rev, revision.design as Design);
    } catch (e: any) {
      setErr(e?.message || 'Could not load that snapshot.');
      setBusy(null);
    }
  };

  const restore = async (rev: number) => {
    setBusy(rev); setErr('');
    const msg = await onRestore(rev);
    if (msg) { setErr(msg); setBusy(null); setConfirming(0); }
    // success → onRestore closed the dialog and the confirm banner is showing
  };

  return (
    <div className="hist-panel">
      <p className="dock-note">
        Every design save becomes a restore point (latest 50 shown). Undo/redo stays per-tab —
        history is shared and survives reloads.
      </p>

      {err && (
        <p className="hist-err" role="alert">
          {err}
          {' '}
          <button type="button" className="btn btn-ghost btn-xs hist-retry" onClick={() => void list()}>Retry</button>
        </p>
      )}

      {rows === null && !err ? (
        <p className="dock-note hist-loading" aria-busy="true">Loading revisions…</p>
      ) : Array.isArray(rows) && rows.length === 0 ? (
        <p className="dock-note hist-empty">No restore points yet — save a change and it appears here.</p>
      ) : Array.isArray(rows) ? (
        <ul className="hist-list" aria-label="Board revisions">
          {rows.map((r) => {
            const current = r.revisionNumber === project.revision;
            const rowBusy = busy === r.revisionNumber;
            return (
              <li key={r.id} className={`hist-row${current ? ' current' : ''}`}>
                <span className="hist-num mono">r{r.revisionNumber}</span>
                <span className="hist-what">
                  {r.changeSummary || 'Schematic saved'}
                  {current && <span className="chip hist-current-chip" title="This is the state the board is in now">current</span>}
                </span>
                <time className="hist-when" dateTime={r.createdAt}>{new Date(r.createdAt).toLocaleString()}</time>
                {confirming === r.revisionNumber ? (
                  <span className="hist-confirm" role="alert">
                    Restore revision {r.revisionNumber}? A new revision records the restore — nothing is lost.
                    <span className="hist-confirm-btns">
                      <button type="button" className="btn btn-soft btn-xs hist-confirm-yes" disabled={busy !== null}
                        onClick={() => void restore(r.revisionNumber)}>
                        {rowBusy ? 'Restoring…' : 'Confirm restore'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-xs" disabled={busy !== null}
                        onClick={() => setConfirming(0)}>
                        Cancel
                      </button>
                    </span>
                  </span>
                ) : (
                  <span className="hist-actions">
                    <button type="button" className="btn btn-ghost btn-xs hist-preview" disabled={busy !== null}
                      title="Show this revision on the canvas (read-only until you exit the preview)"
                      onClick={() => void preview(r.revisionNumber)}>
                      {rowBusy ? 'Loading…' : 'Preview'}
                    </button>
                    <button type="button" className="btn btn-soft btn-xs hist-restore"
                      disabled={busy !== null || readOnly || current}
                      title={current ? 'This is the current revision' : readOnly ? 'Read-only on small screens' : 'Roll the board back to this snapshot'}
                      onClick={() => setConfirming(r.revisionNumber)}>
                      Restore
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
