import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { login, logout, me, previewUrl, type FetchResult, type User } from './api';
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
  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Linkpeek…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Portal user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">L</span>;
}
function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">
        Link<span className="text-brand-soft">peek</span>
      </div>
      <div className="text-xs text-slate-500">URL preview</div>
    </div>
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
          <Brand />
        </div>
        <form onSubmit={submit} className="space-y-3 rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">
          <h1 className="text-sm font-semibold text-white">Sign in</h1>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand" />
          </div>
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">Password</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-sm text-white outline-none focus:border-brand" />
          </div>
          {err && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{err}</p>}
          <button disabled={busy} className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60">
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="rounded-lg border border-ink-700 bg-ink-950/60 px-3 py-2 text-xs text-slate-400">
            Account — <span className="font-mono text-brand-soft">demo</span> / <span className="font-mono text-brand-soft">demo123</span>
          </p>
        </form>
      </div>
    </div>
  );
}

function Portal({ user, onLogout }: { user: User; onLogout: () => void }) {
  async function doLogout() {
    await logout();
    onLogout();
  }
  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 py-4">
          <Logo />
          <div className="mr-auto">
            <Brand />
          </div>
          <span className="text-xs text-slate-400">{user.name}</span>
          <button onClick={doLogout} className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white">
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-10">
        <Preview />
      </main>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6 ${className}`}>{children}</div>;
}
function StatusBadge({ status }: { status: number }) {
  const ok = status >= 200 && status < 400;
  const cls = ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300';
  return <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${cls}`}>HTTP {status || '—'}</span>;
}

function Preview() {
  const [url, setUrl] = useState('https://example.com');
  const [result, setResult] = useState<FetchResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setResult(await previewUrl(url));
    setBusy(false);
  }

  const body = result?.data?.body;
  const flag = result ? flagFrom(body ?? '') : null;
  const blocked = result?.status === 403;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Preview a link</h1>
        <p className="mt-1 text-sm text-slate-400">
          The <span className="text-white">server</span> fetches the URL and shows the response. It can reach things
          your browser can't. See <span className="font-mono text-brand-soft">/robots.txt</span>.
        </p>
      </div>

      <Card>
        <label className="block text-xs uppercase tracking-wide text-slate-500">url</label>
        <div className="mt-1 flex gap-3">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && run()}
            spellCheck={false}
            className="flex-1 rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
            placeholder="https://example.com"
          />
          <button
            onClick={run}
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Fetching…' : 'Preview'}
          </button>
        </div>
      </Card>

      {result && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <StatusBadge status={result.status} />
            {result.data?.url && <span className="truncate font-mono text-[11px] text-slate-500">{result.data.url}</span>}
          </div>
          <Card>
            {blocked ? (
              <p className="text-sm text-red-300">{result.data?.message || 'Blocked.'}</p>
            ) : (
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-200">{body || '(empty response)'}</pre>
            )}
          </Card>
          {flag && <FlagBanner flag={flag} heading="Reached an internal-only service through the fetcher (SSRF)" />}
        </div>
      )}
    </div>
  );
}
