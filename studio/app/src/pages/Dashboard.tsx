// Dashboard (spec §9.1): header strip (search overlay, New Project, avatar
// menu), filter/sort toolbar, project grid with JSONB thumbnails, overflow
// actions (rename/star/archive/delete), archive section, prompt-composer
// empty state. Star/archive are client-side prefs for now (server columns
// land with the lifecycle phase).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api';
import type { Project } from '../api';
import { deniedCopy, loadKind } from '../states';
import { useSession } from '../session';
import { navigate } from '../router';
import { loadPrefs, savePrefs } from '../prefs';
import type { Prefs } from '../prefs';
import { relTime, modeLabel } from '../util';
import { TEMPLATE_CHIPS } from '../templates';
import DesignThumb from '../thumb';
import OverflowMenu from '../components/OverflowMenu';
import Dialog from '../components/Dialog';
import Launcher from '../components/Launcher';
import SearchOverlay from '../components/SearchOverlay';
import SignInSheet from '../components/SignInSheet';
import { useToast } from '../components/Toast';

type LoadState = 'loading' | 'ok' | 'denied' | 'offline' | 'err';

export default function Dashboard({ initialPrompt }: { initialPrompt?: string }) {
  const { user, signOut } = useSession();
  const toast = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadStatus, setLoadStatus] = useState<number | undefined>();   // failing response (P8a)
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [searchOpen, setSearchOpen] = useState(false);
  const [launcherOpen, setLauncherOpen] = useState(initialPrompt !== undefined);
  const [signInOpen, setSignInOpen] = useState(false);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [archOpen, setArchOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Re-key prefs to the actual user once identity resolves.
  useEffect(() => { setPrefs(loadPrefs(user?.id)); }, [user?.id]);
  const updatePrefs = useCallback((next: Prefs) => {
    setPrefs(next);
    savePrefs(user?.id, next);
  }, [user?.id]);

  const load = useCallback(async () => {
    setLoadState('loading');
    try {
      const { projects } = await api.list();
      setProjects(projects);
      setLoadState('ok');
      // Drop pref flags for projects that no longer exist.
      const ids = new Set(projects.map((p) => p.id));
      const star = Object.fromEntries(Object.entries(prefs.star).filter(([id]) => ids.has(id)));
      const arch = Object.fromEntries(Object.entries(prefs.arch).filter(([id]) => ids.has(id)));
      if (Object.keys(star).length !== Object.keys(prefs.star).length
        || Object.keys(arch).length !== Object.keys(prefs.arch).length) {
        updatePrefs({ ...prefs, star, arch });
      }
    } catch (e) {
      // P8a §10.19: lapsed session → permission-limited, no connection →
      // offline (retries on `online`), anything else → error + Retry.
      const status = e instanceof ApiError ? e.status : undefined;
      setLoadStatus(status);
      if (status && loadKind(status) === 'denied') setLoadState('denied');
      else if (!navigator.onLine) setLoadState('offline');
      else setLoadState('err');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => { load(); }, [load]);

  // A failed list load retries itself the moment the connection returns.
  useEffect(() => {
    if (loadState !== 'err' && loadState !== 'offline') return;
    const on = () => load();
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [loadState, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const visible = useMemo(() => {
    let list = projects.filter((p) => !prefs.arch[p.id]);
    if (prefs.view === 'starred') list = list.filter((p) => prefs.star[p.id]);
    if (prefs.type !== 'all') list = list.filter((p) => p.mode === prefs.type);
    const sorted = [...list];
    if (prefs.sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (prefs.sort === 'created') sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else if (prefs.sort === 'starred') sorted.sort((a, b) => Number(!!prefs.star[b.id]) - Number(!!prefs.star[a.id]) || b.updatedAt.localeCompare(a.updatedAt));
    else sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sorted;
  }, [projects, prefs]);

  const archived = useMemo(
    () => projects.filter((p) => prefs.arch[p.id]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [projects, prefs],
  );

  const toggleFlag = (p: Project, flag: 'star' | 'arch') => {
    const next = { ...prefs, [flag]: { ...prefs[flag] } };
    const was = !!next[flag][p.id];
    if (was) delete next[flag][p.id]; else next[flag][p.id] = true;
    updatePrefs(next);
    if (flag === 'star') toast(was ? 'Unstarred' : `Starred “${p.name}”`);
    else toast(was ? `Restored “${p.name}”` : `Archived “${p.name}”`);
  };

  const doRename = async () => {
    if (!renaming || !renameDraft.trim() || busy) return;
    setBusy(true);
    try {
      const { project } = await api.patch(renaming.id, { name: renameDraft.trim() });
      setProjects((ps) => ps.map((p) => (p.id === project.id ? project : p)));
      toast('Renamed');
      setRenaming(null);
    } catch (e: any) {
      toast(e?.message || 'Rename failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await api.remove(deleting.id);
      setProjects((ps) => ps.filter((p) => p.id !== deleting.id));
      toast(`Deleted “${deleting.name}”`);
      setDeleting(null);
    } catch (e: any) {
      toast(e?.message || 'Delete failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const cardItems = (p: Project) => [
    { key: 'open', label: 'Open', onPick: () => navigate(`/app/p/${p.id}`) },
    { key: 'rename', label: 'Rename…', onPick: () => { setRenaming(p); setRenameDraft(p.name); } },
    { key: 'star', label: prefs.star[p.id] ? 'Unstar' : 'Star', onPick: () => toggleFlag(p, 'star') },
    prefs.arch[p.id]
      ? { key: 'arch', label: 'Restore', onPick: () => toggleFlag(p, 'arch') }
      : { key: 'arch', label: 'Archive', onPick: () => toggleFlag(p, 'arch') },
    { key: 'delete', label: 'Delete…', danger: true, onPick: () => setDeleting(p) },
  ];

  const renderCard = (p: Project) => (
    <a
      key={p.id}
      className="pcard"
      href={`/app/p/${p.id}`}
      onClick={(e) => { e.preventDefault(); navigate(`/app/p/${p.id}`); }}
      aria-label={`Open ${p.name}`}
    >
      <DesignThumb design={p.design} seed={p.id} />
      <div className="pcard-body">
        <div className="pcard-top">
          <h3 className="pcard-name">{p.name}</h3>
          <OverflowMenu label={`Actions for ${p.name}`} items={cardItems(p)} />
        </div>
        <p className="pcard-sub mono">{relTime(p.updatedAt)} · {modeLabel(p.mode)}</p>
        <div className="pcard-chips">
          <span className="chip c-chip-sm">Private</span>
          {prefs.star[p.id] && (
            <span className="pcard-star" title="Starred" aria-label="Starred" role="img">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="m12 3 2.7 5.5 6 .9-4.4 4.3 1 6-5.3-2.8L6.7 19.7l1-6L3.3 9.4l6-.9Z" />
              </svg>
            </span>
          )}
        </div>
      </div>
    </a>
  );

  return (
    <div className="dash">
      <header className="dash-head">
        <a className="dash-wordmark" href="/" title="Back to the ZapLabs Studio site">
          <svg width="26" height="26" viewBox="0 0 100 100" aria-hidden="true">
            <rect x="4" y="4" width="92" height="92" rx="22" fill="var(--accent)" />
            <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="var(--inverse-text)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>ZapLabs Studio</span>
        </a>
        <div className="dash-head-actions">
          <button className="btn btn-soft" type="button" onClick={() => setSearchOpen(true)} aria-label="Search projects (Cmd K)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
            </svg>
            Search
            <kbd className="mono">⌘K</kbd>
          </button>
          <a className="btn btn-soft" href="/tools" target="_blank" rel="noopener" title="Bench calculators — trace width, divider, colour codes, LED, units, Ohm's wheel">
            Tools
          </a>
          <button className="btn btn-primary" type="button" onClick={() => setLauncherOpen(true)}>New project</button>
          <OverflowMenu
            label="Account menu"
            triggerClass="dash-avatar"
            trigger={
              <span className="dash-avatar-face" aria-hidden="true">
                {(user?.username || user?.email || '?').slice(0, 2).toUpperCase()}
              </span>
            }
            items={[
              { key: 'who', label: user?.username ? `@${user.username}` : (user?.email || 'Not signed in'), disabled: true },
              { key: 'profile', label: 'My profile', onPick: () => user?.username ? navigate(`/app/u/${user.username}`) : undefined, disabled: !user?.username, hint: user?.username ? '' : 'no handle' },
              { key: 'site', label: 'Studio site', href: '/' },
              { key: 'range', label: 'ZapLabs range', href: 'https://zaplabs.me/' },
              { key: 'out', label: 'Sign out', danger: true, onPick: () => { void signOut(); } },
            ]}
          />
        </div>
      </header>

      <div className="dash-toolbar">
        <div className="seg" role="tablist" aria-label="Board filter">
          <button type="button" role="tab" aria-selected={prefs.view === 'all'} onClick={() => updatePrefs({ ...prefs, view: 'all' })}>All boards</button>
          <button type="button" role="tab" aria-selected={prefs.view === 'starred'} onClick={() => updatePrefs({ ...prefs, view: 'starred' })}>Starred</button>
        </div>
        <label className="dash-select">
          <span className="sr-only">Filter by type</span>
          <select className="select" value={prefs.type} onChange={(e) => updatePrefs({ ...prefs, type: e.target.value })}>
            <option value="all">All types</option>
            <option value="manual">Manual</option>
            <option value="ai_assisted">AI-assisted</option>
            <option value="hybrid">Hybrid</option>
          </select>
        </label>
        <label className="dash-select">
          <span className="sr-only">Sort boards</span>
          <select className="select" value={prefs.sort} onChange={(e) => updatePrefs({ ...prefs, sort: e.target.value as Prefs['sort'] })}>
            <option value="edited">Last edited</option>
            <option value="starred">Starred first</option>
            <option value="created">Created</option>
            <option value="name">Name</option>
          </select>
        </label>
        <span className="dash-count mono" aria-live="polite">
          {loadState === 'ok' ? `${visible.length} board${visible.length === 1 ? '' : 's'}` : ''}
        </span>
      </div>

      {loadState === 'err' && (
        <p className="inline-alert danger" role="alert">
          Couldn’t load your boards.{' '}
          <button className="btn btn-link" type="button" onClick={load}>Retry</button>
        </p>
      )}
      {loadState === 'denied' && (
        <p className="inline-alert danger" role="alert">
          {deniedCopy(loadStatus).title} —{' '}
          <button className="btn btn-link" type="button" onClick={() => location.assign('/login?next=%2Fapp')}>Sign in again</button>
        </p>
      )}
      {loadState === 'offline' && (
        <p className="inline-alert danger" role="alert">
          You’re offline — reconnect to load your boards.{' '}
          <button className="btn btn-link" type="button" onClick={load}>Retry</button>
        </p>
      )}

      {loadState === 'loading' && (
        <div className="board-grid" aria-hidden="true">
          {[0, 1, 2].map((i) => <div key={i} className="pcard-skel"><div className="skeleton" style={{ height: 96 }} /><div className="skeleton" style={{ height: 14, margin: '10px 12px' }} /></div>)}
        </div>
      )}

      {loadState === 'ok' && visible.length === 0 && projects.length === 0 && (
        <div className="dash-empty empty-state">
          <img src="/img/zap-idle.svg" alt="" width="72" height="72" />
          <h2>Describe your first board.</h2>
          <p>Name the job in plain words — the agent drafts, you steer. Or start blank / from a template.</p>
          <form className="empty-composer" onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const prompt = String(f.get('prompt') || '').trim();
            navigate(prompt ? `/app/new?prompt=${encodeURIComponent(prompt)}` : '/app/new');
          }}>
            <input className="input" name="prompt" placeholder="Two-layer sensor node for a cold-storage room…" aria-label="Describe the board" />
            <button className="btn btn-primary" type="submit">Start</button>
          </form>
          <div className="launcher-chips">
            {TEMPLATE_CHIPS.slice(0, 3).map((c) => (
              <button key={c} type="button" className="chip chip-filter"
                onClick={() => navigate(`/app/new?prompt=${encodeURIComponent(c)}`)}>{c}</button>
            ))}
          </div>
          <button className="btn btn-link" type="button" onClick={() => setLauncherOpen(true)}>Browse templates instead</button>
        </div>
      )}

      {loadState === 'ok' && visible.length === 0 && projects.length > 0 && (
        <p className="sr-empty">Nothing matches this view — <button className="btn btn-link" type="button" onClick={() => updatePrefs({ ...prefs, view: 'all', type: 'all' })}>clear filters</button>.</p>
      )}

      {visible.length > 0 && <div className="board-grid">{visible.map(renderCard)}</div>}

      {archived.length > 0 && prefs.view === 'all' && (
        <section className="dash-archive">
          <button
            type="button"
            className="dash-archive-head"
            aria-expanded={archOpen}
            onClick={() => setArchOpen((v) => !v)}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              className={`chev${archOpen ? ' open' : ''}`} aria-hidden="true">
              <path d="m9 6 6 6-6 6" />
            </svg>
            Archived <span className="mono">({archived.length})</span>
          </button>
          {archOpen && <div className="board-grid">{archived.map(renderCard)}</div>}
        </section>
      )}

      {searchOpen && <SearchOverlay projects={projects} onClose={() => setSearchOpen(false)} />}

      {launcherOpen && (
        <Launcher
          prefill={initialPrompt || ''}
          onClose={() => { setLauncherOpen(false); if (initialPrompt !== undefined) navigate('/app'); }}
          onCreated={(p) => {
            toast(`Created “${p.name}”`);
            navigate(`/app/p/${p.id}`);
          }}
        />
      )}

      {signInOpen && <SignInSheet onClose={() => setSignInOpen(false)} />}

      {renaming && (
        <Dialog title="Rename board" onClose={() => setRenaming(null)}
          footer={(
            <>
              <button className="btn btn-ghost" type="button" onClick={() => setRenaming(null)} disabled={busy}>Cancel</button>
              <button className="btn btn-primary" type="button" onClick={doRename} disabled={busy || !renameDraft.trim()}>Save name</button>
            </>
          )}
        >
          <label className="field">
            <span className="field-label">Board name</span>
            <input className="input" value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') doRename(); }} />
          </label>
        </Dialog>
      )}

      {deleting && (
        <Dialog title="Delete board" onClose={() => setDeleting(null)}
          footer={(
            <>
              <button className="btn btn-ghost" type="button" onClick={() => setDeleting(null)} disabled={busy}>Keep it</button>
              <button className="btn btn-destructive" type="button" onClick={doDelete} disabled={busy}>
                {busy ? 'Deleting…' : 'Delete'}
              </button>
            </>
          )}
        >
          <p>Delete <strong>“{deleting.name}”</strong>? Its revisions and checks go with it — there’s no undo.</p>
          <p className="dialog-note">Nothing is emailed or shared; it simply disappears from your bench.</p>
        </Dialog>
      )}
    </div>
  );
}
