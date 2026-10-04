// Workspace (P3 scope): the P0 frame becomes real — loads the project, inline
// name edit with a quiet Saving/Saved indicator, notes field persisting to
// the design's description, stats card. Canvas, tools and panels land in P4.
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import type { Project } from '../api';
import { useSession } from '../session';
import { navigate } from '../router';
import { relTime, modeLabel } from '../util';
import DesignThumb from '../thumb';
import OverflowMenu from '../components/OverflowMenu';
import { useToast } from '../components/Toast';

type LoadState = 'loading' | 'ok' | 'missing' | 'err';
type SaveState = 'idle' | 'saving' | 'saved';

export default function Workspace({ id }: { id: string }) {
  const { user, signOut } = useSession();
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [project, setProject] = useState<Project | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const { project } = await api.get(id);
      setProject(project);
      setDraft(project.name);
      setNotes(project.description || '');
      setState('ok');
    } catch (e: any) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) setState('missing');
      else setState('err');
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const save = useCallback(async (patch: { name?: string; description?: string }, fallback: string) => {
    setSaveState('saving');
    setSaveError('');
    try {
      const { project } = await api.patch(id, patch);
      setProject(project);
      setSaveState('saved');
      return true;
    } catch (e: any) {
      setSaveState('idle');
      setSaveError(e?.message || fallback);
      toast(e?.message || fallback, 'error');
      return false;
    }
  }, [id, toast]);

  const commitName = async () => {
    const name = draft.trim();
    setEditingName(false);
    if (!project || !name || name === project.name) { setDraft(project?.name || ''); return; }
    const ok = await save({ name }, 'Rename failed');
    if (ok) toast('Renamed');
    else setDraft(project.name);
  };

  const comps = Array.isArray(project?.design?.components) ? project!.design.components.length : 0;
  const nets = Array.isArray(project?.design?.nets) ? project!.design.nets.length : 0;

  let statusText = 'Ready';
  if (saveState === 'saving') statusText = 'Saving…';
  else if (saveState === 'saved') statusText = `Saved · rev ${project?.revision ?? '—'}`;
  else if (saveError) statusText = 'Save failed';

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <button className="topbar-home" type="button" onClick={() => navigate('/app')} title="Back to your boards">
            <svg width="24" height="24" viewBox="0 0 100 100" aria-hidden="true">
              <rect x="4" y="4" width="92" height="92" rx="22" fill="var(--accent)" />
              <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="var(--inverse-text)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <span className="chip c-chip-sm ws-crumbs" aria-hidden="true">boards /</span>
          {editingName ? (
            <input
              className="input ws-name-input"
              value={draft}
              autoFocus
              aria-label="Board name"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') { setDraft(project?.name || ''); setEditingName(false); }
              }}
            />
          ) : (
            <button
              className="chip ws-name"
              type="button"
              onClick={() => { if (project) { setDraft(project.name); setEditingName(true); } }}
              title="Rename"
            >
              {project?.name || '…'}
            </button>
          )}
          {project && <span className="chip c-chip-sm mono">{modeLabel(project.mode)}</span>}
        </div>
        <nav className="view-tabs" aria-label="Editor views">
          <button className="view-tab view-tab-active" type="button" aria-selected="true" disabled>Schematic</button>
          <button className="view-tab" type="button" aria-selected="false" disabled title="Ships in P7">PCB</button>
          <button className="view-tab" type="button" aria-selected="false" disabled title="Ships in P7">3D</button>
        </nav>
        <div className="topbar-right">
          <span className="chip chip-save" aria-live="polite" role="status">{statusText}</span>
          <button className="btn btn-soft" type="button" disabled title="Sharing ships in P6">Share</button>
          <OverflowMenu
            label="Account menu"
            triggerClass="dash-avatar"
            trigger={<span className="dash-avatar-face" aria-hidden="true">{(user?.username || user?.email || '?').slice(0, 2).toUpperCase()}</span>}
            items={[
              { key: 'boards', label: 'My boards', onPick: () => navigate('/app') },
              { key: 'site', label: 'Studio site', href: '/' },
              { key: 'out', label: 'Sign out', danger: true, onPick: () => { void signOut(); } },
            ]}
          />
        </div>
      </header>

      <div className="workarea">
        <aside className="dock dock-left" aria-label="Agent dock">
          <h2 className="dock-title">Agent</h2>
          <p className="dock-note">The agent dock lands in P4d — prompt, plan, steer, approve.</p>
        </aside>

        <main className="canvas-area" aria-label="Board overview">
          {state === 'loading' && (
            <div className="ws-loading" aria-hidden="true">
              <div className="skeleton" style={{ width: 220, height: 20 }} />
              <div className="skeleton" style={{ width: 320, height: 120, marginTop: 16 }} />
            </div>
          )}
          {state === 'missing' && (
            <div className="ws-message">
              <h1 className="ws-title">Project not found</h1>
              <p>It may have been deleted, or the link is off.</p>
              <button className="btn btn-primary" type="button" onClick={() => navigate('/app')}>Back to your boards</button>
            </div>
          )}
          {state === 'err' && (
            <div className="ws-message">
              <h1 className="ws-title">Couldn’t load this board</h1>
              <p>Something went sideways fetching it.</p>
              <button className="btn btn-primary" type="button" onClick={load}>Retry</button>
            </div>
          )}
          {state === 'ok' && project && (
            <div className="ws-canvas-inner">
              <div className="ws-preview">
                <DesignThumb design={project.design} seed={project.id} />
              </div>
              <div className="ws-stats mono" aria-label="Board stats">
                <span>{comps} part{comps === 1 ? '' : 's'}</span>
                <span>{nets} net{nets === 1 ? '' : 's'}</span>
                <span>rev {project.revision}</span>
                <span>edited {relTime(project.updatedAt)}</span>
              </div>
              <p className="ws-note">
                The interactive canvas lands in P4. For now this sheet: rename from the top bar,
                keep notes below, and it all saves to the board.
              </p>
              <label className="field ws-notes">
                <span className="field-label">Design notes</span>
                <textarea
                  className="textarea"
                  rows={4}
                  value={notes}
                  placeholder="Constraints, fab target, that thing you must not forget…"
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <div className="ws-notes-actions">
                <button
                  className="btn btn-primary"
                  type="button"
                  disabled={saveState === 'saving' || notes === (project.description || '')}
                  onClick={async () => { const ok = await save({ description: notes }, 'Could not save notes'); if (ok) toast('Notes saved'); }}
                >
                  {saveState === 'saving' ? 'Saving…' : 'Save notes'}
                </button>
                {notes !== (project.description || '') && (
                  <span className="mono ws-dirty">unsaved changes</span>
                )}
              </div>
            </div>
          )}
        </main>

        <aside className="dock dock-right" aria-label="Library and inspector">
          <h2 className="dock-title">Library / Inspector</h2>
          <p className="dock-note">Library, Objects tree and Inspector land in P4c.</p>
        </aside>
      </div>

      <footer className="statusbar">
        <span className="mono">{project ? `${project.name} · rev ${project.revision}` : '—'}</span>
        <span className="mono">mm</span>
        <span className="mono">2-layer</span>
        <span className="spacer" />
        <span className="mono">studio shell · P3</span>
      </footer>
    </div>
  );
}
