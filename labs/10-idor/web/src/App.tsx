import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { login, logout, me, myDocuments, openById, openByRef, type Doc, type FetchResult, type User } from './api';
import FlagBanner from './components/FlagBanner';

const flagFrom = (s?: string): string | null => (s ? (s.match(/FLAG\{[^}]+\}/) || [null])[0] : null);

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void me().then((u) => {
      setUser(u);
      setReady(true);
    });
  }, []);

  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Vaultly…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Vault user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return (
    <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">V</span>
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
              Vault<span className="text-brand-soft">ly</span>
            </div>
            <div className="text-xs text-slate-500">Your private document vault</div>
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
            Demo account — <span className="font-mono text-brand-soft">demo</span> /{' '}
            <span className="font-mono text-brand-soft">demo123</span>
          </p>
        </form>
      </div>
    </div>
  );
}

type Tab = 'vault' | 'open';
const TABS: { id: Tab; label: string }[] = [
  { id: 'vault', label: 'My Vault' },
  { id: 'open', label: 'Open Document' },
];

function Vault({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>('vault');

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
              Vault<span className="text-brand-soft">ly</span>
            </div>
            <div className="text-xs text-slate-500">Your private document vault</div>
          </div>
          <span className="text-xs text-slate-400">
            {user.name} <span className="text-slate-600">·</span> <span className="font-mono">{user.username}</span>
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
        {tab === 'vault' ? <MyVault /> : <OpenDocument />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function MyVault() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const refresh = useCallback(async () => setDocs(await myDocuments()), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">My vault</h1>
        <p className="mt-1 text-sm text-slate-400">
          Files you own. Each has a numeric <span className="font-mono text-brand-soft">id</span> and an “unguessable”
          share <span className="font-mono text-brand-soft">reference</span> — note how they're formed.
        </p>
      </div>
      <div className="space-y-3">
        {docs.length === 0 ? (
          <Card>
            <p className="text-sm text-slate-500">No documents.</p>
          </Card>
        ) : (
          docs.map((d) => (
            <Card key={d.id}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="font-semibold text-white">{d.title}</h3>
                  <p className="mt-1 text-sm text-slate-400">{d.body}</p>
                </div>
                <div className="shrink-0 text-right text-xs text-slate-500">
                  <div>
                    id <span className="font-mono text-brand-soft">{d.id}</span>
                  </div>
                  <div className="mt-1">
                    ref <span className="font-mono text-brand-soft">{d.ref}</span>
                  </div>
                </div>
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

function ResultPanel({ result }: { result: FetchResult }) {
  const flag = flagFrom(result.document?.body);
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-center gap-2">
        <StatusBadge status={result.status} />
        {result.document && (
          <span className="text-xs text-slate-500">
            owner: <span className="text-slate-300">{result.document.owner}</span>
          </span>
        )}
      </div>
      {result.document ? (
        <Card>
          <h3 className="font-semibold text-white">{result.document.title}</h3>
          <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-sm text-slate-300">{result.document.body}</pre>
          <div className="mt-3 text-xs text-slate-500">
            id <span className="font-mono text-brand-soft">{result.document.id}</span> · ref{' '}
            <span className="font-mono text-brand-soft">{result.document.ref}</span>
          </div>
        </Card>
      ) : (
        <p className="rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-400">
          {result.message || 'No document returned.'}
        </p>
      )}
      {flag && <FlagBanner flag={flag} heading="Another user's document read via IDOR" />}
    </div>
  );
}

function OpenDocument() {
  const [id, setId] = useState('1007');
  const [ref, setRef] = useState('');
  const [byId, setById] = useState<FetchResult | null>(null);
  const [byRef, setByRef] = useState<FetchResult | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Open a document</h1>
        <p className="mt-1 text-sm text-slate-400">
          Vaultly addresses each file by a direct reference. Change the value and see what comes back — the server
          decides whether you're allowed to read it.
        </p>
      </div>

      <Card>
        <label className="block text-xs uppercase tracking-wide text-slate-500">Open by document id</label>
        <div className="mt-1 flex gap-2">
          <input
            value={id}
            onChange={(e) => setId(e.target.value)}
            className="flex-1 rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
            placeholder="e.g. 1001"
          />
          <button
            onClick={async () => setById(await openById(id.trim()))}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft"
          >
            Open
          </button>
        </div>
        {byId && <ResultPanel result={byId} />}
      </Card>

      <Card>
        <label className="block text-xs uppercase tracking-wide text-slate-500">Open by share reference</label>
        <div className="mt-1 flex gap-2">
          <input
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            className="flex-1 rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
            placeholder="e.g. MTAwMQ"
          />
          <button
            onClick={async () => setByRef(await openByRef(ref.trim()))}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft"
          >
            Open
          </button>
        </div>
        {byRef && <ResultPanel result={byRef} />}
      </Card>
    </div>
  );
}
