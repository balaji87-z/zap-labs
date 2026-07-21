import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { login, logout, me, myReports, uploadReport, type Report, type UploadResult, type User } from './api';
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

  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Snapline…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Console user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return (
    <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">S</span>
  );
}

function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">
        Snap<span className="text-brand-soft">line</span>
      </div>
      <div className="text-xs text-slate-500">Report automation</div>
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
            Analyst account — <span className="font-mono text-brand-soft">demo</span> /{' '}
            <span className="font-mono text-brand-soft">demo123</span>
          </p>
        </form>
      </div>
    </div>
  );
}

function Console({ user, onLogout }: { user: User; onLogout: () => void }) {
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
            <Brand />
          </div>
          <span className="text-xs text-slate-400">{user.name}</span>
          <button
            onClick={doLogout}
            className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-10">
        <ReportStudio />
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function StatusBadge({ status }: { status: number }) {
  const ok = status >= 200 && status < 300;
  const cls = ok
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
    : 'border-red-500/40 bg-red-500/10 text-red-300';
  return <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${cls}`}>HTTP {status}</span>;
}

const SAMPLE = 'data.metrics.reduce((a, b) => a + b, 0)';

function ReportStudio() {
  const [filename, setFilename] = useState('report.js');
  const [content, setContent] = useState(SAMPLE);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<Report[]>([]);

  const refresh = useCallback(async () => setReports(await myReports()), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function send() {
    setBusy(true);
    const r = await uploadReport(filename.trim() || 'report.bin', content);
    setResult(r);
    setBusy(false);
    void refresh();
  }

  const out = result?.data?.output;
  const flag = result ? flagFrom(out ?? result.data) : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Report studio</h1>
        <p className="mt-1 text-sm text-slate-400">
          Upload a report generator and Snapline runs it against the latest metrics, returning the rendered output.
          A benign generator reads <span className="font-mono text-brand-soft">data.metrics</span>; the server-side{' '}
          <span className="font-mono text-brand-soft">FLAG</span> is only reachable if you can make the server run code
          it shouldn't.
        </p>
      </div>

      <Card>
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500">File name</label>
            <input
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
              placeholder="report.js"
            />
          </div>
          <button
            onClick={send}
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Uploading…' : 'Upload & run'}
          </button>
        </div>
        <div className="mt-4">
          <label className="block text-xs uppercase tracking-wide text-slate-500">Report source</label>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck={false}
            rows={5}
            className="mt-1 w-full resize-y rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-xs leading-relaxed text-white outline-none focus:border-brand"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              onClick={() => setContent(SAMPLE)}
              className="rounded-full border border-ink-600 px-3 py-1 font-mono text-[11px] text-slate-300 hover:border-brand hover:text-white"
            >
              sample: sum metrics
            </button>
          </div>
        </div>
      </Card>

      {result && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <StatusBadge status={result.status} />
            {result.data?.executed !== undefined && (
              <span className="text-xs text-slate-500">
                executed: <span className="font-mono text-slate-300">{String(result.data.executed)}</span>
              </span>
            )}
          </div>
          <Card>
            <p className="text-xs uppercase tracking-wide text-slate-500">Server response</p>
            <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-300">
              {JSON.stringify(result.data, null, 2)}
            </pre>
          </Card>
          {flag && <FlagBanner flag={flag} heading="Server executed your uploaded file (unrestricted upload → RCE)" />}
        </div>
      )}

      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-white">Recent reports</h2>
        {reports.length === 0 ? (
          <Card>
            <p className="text-sm text-slate-500">No reports run yet.</p>
          </Card>
        ) : (
          reports.map((r) => (
            <Card key={r.id}>
              <div className="flex items-center justify-between gap-4">
                <span className="font-mono text-sm text-white">{r.filename}</span>
                <span className="rounded-full border border-ink-600 px-2 py-0.5 text-xs text-slate-300">
                  {r.executed ? 'executed' : 'stored'}
                </span>
              </div>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
