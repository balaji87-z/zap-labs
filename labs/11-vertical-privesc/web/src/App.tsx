import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { callAdmin, login, logout, me, myProjects, type FetchResult, type Project, type User } from './api';
import FlagBanner from './components/FlagBanner';

const flagFrom = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return (s.match(/FLAG\{[^}]+\}/) || [null])[0];
};

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void me().then((u) => {
      setUser(u);
      setReady(true);
    });
  }, []);

  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Meridian…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Console user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return (
    <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">M</span>
  );
}

function LoginScreen({ onLogin }: { onLogin: (u: User) => void }) {
  const [username, setUsername] = useState('demo');
  const [password, setPassword] = useState('demo123');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const r = await login(username.trim(), password);
    setBusy(false);
    if (r.ok && r.user) onLogin(r.user);
    else setErr(r.message || 'Sign in failed.');
  }

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <Logo />
          <div>
            <div className="text-lg font-semibold text-white">
              Meri<span className="text-brand-soft">dian</span>
            </div>
            <div className="text-xs text-slate-500">Team operations console</div>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-3 rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">
          <h1 className="text-sm font-semibold text-white">Sign in</h1>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand"
            />
          </div>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand"
            />
          </div>
          {err && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{err}</p>}
          <button
            disabled={busy}
            className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="rounded-lg border border-ink-700 bg-ink-950/60 px-3 py-2 text-xs text-slate-400">
            Member account — <span className="font-mono text-brand-soft">demo</span> /{' '}
            <span className="font-mono text-brand-soft">demo123</span>
          </p>
        </form>
      </div>
    </div>
  );
}

type Tab = 'projects' | 'admin';
const TABS: { id: Tab; label: string }[] = [
  { id: 'projects', label: 'My Projects' },
  { id: 'admin', label: 'Admin Console' },
];

function Console({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>('projects');

  async function doLogout() {
    await logout();
    onLogout();
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-4">
          <Logo />
          <div className="mr-auto">
            <div className="font-semibold text-white">
              Meri<span className="text-brand-soft">dian</span>
            </div>
            <div className="text-xs text-slate-500">Team operations console</div>
          </div>
          <span className="text-xs text-slate-400">
            {user.name} <span className="text-slate-600">·</span>{' '}
            <span className="rounded-full border border-ink-600 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {user.role}
            </span>
          </span>
          <button
            onClick={doLogout}
            className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
          >
            Sign out
          </button>
        </div>
        <nav className="mx-auto flex max-w-4xl gap-1 px-4">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`relative px-4 py-2.5 text-sm font-medium transition ${
                tab === t.id ? 'text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
              {tab === t.id && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded bg-brand" />}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-10">
        {tab === 'projects' ? <MyProjects /> : <AdminConsole role={user.role} />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function MyProjects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const refresh = useCallback(async () => setProjects(await myProjects()), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">My projects</h1>
        <p className="mt-1 text-sm text-slate-400">
          Work you own as a member. Org-wide administration lives under{' '}
          <span className="font-mono text-brand-soft">Admin Console</span> — members shouldn't be able to reach it.
        </p>
      </div>
      <div className="space-y-3">
        {projects.length === 0 ? (
          <Card>
            <p className="text-sm text-slate-500">No projects.</p>
          </Card>
        ) : (
          projects.map((p) => (
            <Card key={p.id}>
              <div className="flex items-center justify-between gap-4">
                <h3 className="font-semibold text-white">{p.name}</h3>
                <span className="rounded-full border border-ink-600 px-2 py-0.5 text-xs text-slate-300">{p.status}</span>
              </div>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: number }) {
  const ok = status >= 200 && status < 300;
  const cls = ok
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
    : 'border-red-500/40 bg-red-500/10 text-red-300';
  return <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${cls}`}>HTTP {status}</span>;
}

const ENDPOINTS = ['/api/admin/settings', '/api/admin/users', '/api/internal/settings'];

function AdminConsole({ role }: { role: string }) {
  const [pathname, setPathname] = useState('/api/admin/settings');
  const [claimedRole, setClaimedRole] = useState(role); // "act as" — forwarded via X-User-Role
  const [result, setResult] = useState<FetchResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(target = pathname) {
    setBusy(true);
    setResult(await callAdmin(target.trim(), claimedRole));
    setBusy(false);
  }

  const flag = result ? flagFrom(result.data) : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Admin console</h1>
        <p className="mt-1 text-sm text-slate-400">
          These are admin-only functions. As a <span className="font-mono text-brand-soft">member</span> you should be
          refused — probe the endpoints and read the HTTP status the server returns.
        </p>
      </div>

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[8rem]">
            <label className="block text-xs uppercase tracking-wide text-slate-500">Act as (X-User-Role)</label>
            <select
              value={claimedRole}
              onChange={(e) => setClaimedRole(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
            >
              <option value="member">member</option>
              <option value="admin">admin</option>
              <option value="">(no header)</option>
            </select>
          </div>
          <div className="flex-1">
            <label className="block text-xs uppercase tracking-wide text-slate-500">Endpoint</label>
            <input
              value={pathname}
              onChange={(e) => setPathname(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
              placeholder="/api/admin/settings"
            />
          </div>
          <button
            onClick={() => send()}
            disabled={busy}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Sending…' : 'Send'}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {ENDPOINTS.map((e) => (
            <button
              key={e}
              onClick={() => {
                setPathname(e);
                void send(e);
              }}
              className="rounded-full border border-ink-600 px-3 py-1 font-mono text-[11px] text-slate-300 hover:border-brand hover:text-white"
            >
              {e}
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Recon tip: check <span className="font-mono text-brand-soft">/robots.txt</span> for paths the app would rather
          crawlers skipped.
        </p>
      </Card>

      {result && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <StatusBadge status={result.status} />
            <span className="text-xs text-slate-500">
              as <span className="font-mono text-slate-300">{claimedRole || '—'}</span>
            </span>
          </div>
          <Card>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-300">
              {JSON.stringify(result.data, null, 2)}
            </pre>
          </Card>
          {flag && <FlagBanner flag={flag} heading="Admin-only secret read as a member (vertical escalation)" />}
        </div>
      )}
    </div>
  );
}
