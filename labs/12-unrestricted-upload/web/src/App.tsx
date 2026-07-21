import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import {
  getReport, login, logout, me, myReports, uploadFile, uploadTemplate,
  type Quota, type ReportMeta, type UploadResult, type User,
} from './api';
import FlagBanner from './components/FlagBanner';

const flagFrom = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return (s.match(/FLAG\{[^}]+\}/) || [null])[0];
};

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const fmtTime = (t: number) => new Date(t).toLocaleTimeString();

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
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">S</span>;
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
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-6 py-4">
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
      <main className="mx-auto max-w-5xl px-6 py-10">
        <ReportStudio />
      </main>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6 ${className}`}>{children}</div>;
}

function StatusBadge({ status }: { status: number }) {
  const ok = status >= 200 && status < 300;
  const cls = ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300';
  return <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${cls}`}>HTTP {status}</span>;
}

const SAMPLES: { label: string; body: string }[] = [
  { label: 'monthly summary', body: 'Report for ${orgName}\nTotal across ${metrics.length} metrics: ${total}\nGenerated: ${generatedAt}' },
  { label: 'sum expression', body: 'Total sales: ${data.metrics.reduce((a, b) => a + b, 0)}' },
];

function ReportStudio() {
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [filename, setFilename] = useState('report.tmpl');
  const [content, setContent] = useState(SAMPLES[0].body);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [viewing, setViewing] = useState<any | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const r = await myReports();
    setReports(r.reports);
    setQuota(r.quota);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      setFile(f);
      setAdvanced(false);
    }
  }

  async function send() {
    setBusy(true);
    setViewing(null);
    const r = advanced ? await uploadTemplate(filename.trim() || 'report.tmpl', content) : file ? await uploadFile(file) : null;
    if (r) setResult(r);
    setBusy(false);
    void refresh();
  }

  async function view(id: string) {
    const rep = await getReport(id);
    setViewing(rep);
    setResult(null);
  }

  const canSend = advanced ? content.length > 0 : !!file;
  const out = result?.data?.output;
  const resultFlag = result ? flagFrom(out ?? result.data) : null;
  const viewFlag = viewing ? flagFrom(viewing.output) : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-white">Report studio</h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload a report <span className="font-mono text-brand-soft">template</span> and Snapline renders it against
            the latest metrics. Templates can interpolate values with{' '}
            <span className="font-mono text-brand-soft">{'${…}'}</span> — e.g.{' '}
            <span className="font-mono text-brand-soft">{'${total}'}</span>.
          </p>
        </div>

        <Card>
          {!advanced ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => inputRef.current?.click()}
              className={`grid cursor-pointer place-items-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
                dragging ? 'border-brand bg-brand/[0.06]' : 'border-ink-600 hover:border-brand/60'
              }`}
            >
              <input
                ref={inputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setFile(f);
                }}
              />
              <div className="text-sm text-slate-300">
                {file ? (
                  <>
                    <span className="font-mono text-brand-soft">{file.name}</span>{' '}
                    <span className="text-slate-500">({fmtBytes(file.size)})</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-white">Drop a template file here</span> or click to choose
                  </>
                )}
              </div>
              <div className="mt-1 text-xs text-slate-500">.tmpl / .txt report templates · max 256 KB</div>
            </div>
          ) : (
            <div>
              <label className="block text-xs uppercase tracking-wide text-slate-500">File name</label>
              <input
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
                placeholder="report.tmpl"
              />
              <label className="mt-4 block text-xs uppercase tracking-wide text-slate-500">Template source</label>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                rows={5}
                className="mt-1 w-full resize-y rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-xs leading-relaxed text-white outline-none focus:border-brand"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {SAMPLES.map((s) => (
                  <button
                    key={s.label}
                    onClick={() => setContent(s.body)}
                    className="rounded-full border border-ink-600 px-3 py-1 font-mono text-[11px] text-slate-300 hover:border-brand hover:text-white"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between gap-3">
            <button
              onClick={() => setAdvanced((v) => !v)}
              className="text-xs text-slate-400 underline-offset-2 hover:text-brand-soft hover:underline"
            >
              {advanced ? '← Upload a file instead' : 'Paste a template instead →'}
            </button>
            <button
              onClick={send}
              disabled={busy || !canSend}
              className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-50"
            >
              {busy ? 'Rendering…' : 'Upload & run'}
            </button>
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
            {typeof out === 'string' && (
              <Card>
                <p className="text-xs uppercase tracking-wide text-slate-500">Rendered report</p>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-200">{out}</pre>
              </Card>
            )}
            <Card>
              <p className="text-xs uppercase tracking-wide text-slate-500">Server response</p>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-400">
                {JSON.stringify(result.data, null, 2)}
              </pre>
            </Card>
            {resultFlag && <FlagBanner flag={resultFlag} heading="Server evaluated your template (unrestricted upload → SSTI → RCE)" />}
          </div>
        )}

        {viewing && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm text-white">{viewing.filename}</span>
              <span className="rounded-full border border-ink-600 px-2 py-0.5 text-[11px] text-slate-300">
                {viewing.blocked ? 'blocked' : viewing.executed ? 'rendered' : 'stored'}
              </span>
            </div>
            <Card>
              <p className="text-xs uppercase tracking-wide text-slate-500">Rendered report</p>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-200">
                {viewing.output || '(no output)'}
              </pre>
            </Card>
            {viewFlag && <FlagBanner flag={viewFlag} heading="Stored template rendered the server's secret (SSTI)" />}
          </div>
        )}
      </div>

      {/* File manager */}
      <aside className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">My reports</h2>
          {quota && (
            <span className="text-[11px] text-slate-500">
              {quota.usedFiles}/{quota.files} · {fmtBytes(quota.usedBytes)}
            </span>
          )}
        </div>
        {reports.length === 0 ? (
          <Card className="!p-4">
            <p className="text-xs text-slate-500">No reports yet.</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {reports.map((r) => (
              <div key={r.id} className="rounded-xl border border-ink-700/70 bg-ink-900/50 p-3">
                <button onClick={() => void view(r.id)} className="block w-full text-left">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs text-white">{r.filename}</span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${
                        r.blocked
                          ? 'border-red-500/40 bg-red-500/10 text-red-300'
                          : r.executed
                            ? 'border-brand/40 bg-brand/10 text-brand-soft'
                            : 'border-ink-600 text-slate-400'
                      }`}
                    >
                      {r.blocked ? 'blocked' : r.executed ? 'rendered' : 'stored'}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                    <span>{r.mime}</span>
                    <span>·</span>
                    <span>{fmtBytes(r.size)}</span>
                    <span>·</span>
                    <span>{fmtTime(r.when)}</span>
                  </div>
                </button>
                <a
                  href={r.url}
                  className="mt-1 inline-block text-[10px] text-slate-500 underline-offset-2 hover:text-brand-soft hover:underline"
                >
                  download raw
                </a>
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}
