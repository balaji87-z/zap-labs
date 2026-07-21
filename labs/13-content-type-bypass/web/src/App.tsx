import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import {
  collected, login, logout, me, myGallery, reportUpload, uploadFile, uploadRaw,
  type Hit, type Quota, type UploadMeta, type UploadResult, type User,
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
  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Pixelvault…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Console user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">P</span>;
}
function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">
        Pixel<span className="text-brand-soft">vault</span>
      </div>
      <div className="text-xs text-slate-500">Image host</div>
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
            Member account — <span className="font-mono text-brand-soft">demo</span> / <span className="font-mono text-brand-soft">demo123</span>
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
          <button onClick={doLogout} className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white">
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-10">
        <Studio />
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

const CT_OPTIONS = ['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'text/html', 'application/octet-stream'];

function Studio() {
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [filename, setFilename] = useState('avatar.svg');
  const [contentType, setContentType] = useState('image/svg+xml');
  const [body, setBody] = useState('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#d946ef"/></svg>');
  const [result, setResult] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState<UploadMeta[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const g = await myGallery();
    setUploads(g.uploads);
    setQuota(g.quota);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Poll the moderation monitor for anything the moderator's browser leaked back.
  useEffect(() => {
    const t = setInterval(() => {
      void collected().then(setHits);
    }, 2000);
    void collected().then(setHits);
    return () => clearInterval(t);
  }, []);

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
    const r = advanced ? await uploadRaw(filename.trim() || 'upload.bin', contentType, body) : file ? await uploadFile(file) : null;
    if (r) setResult(r);
    setBusy(false);
    void refresh();
  }

  async function report(id: string) {
    setNote(null);
    const r = await reportUpload(id);
    setNote(r.message || (r.ok ? 'Reported.' : 'Report failed.'));
  }

  const flag = flagFrom(hits.map((h) => h.value).join('\n'));
  const canSend = advanced ? body.length > 0 : !!file;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-white">Your gallery</h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload images to your gallery, then <span className="font-mono text-brand-soft">Report to a moderator</span> to
            have one reviewed. Uploads are served at <span className="font-mono text-brand-soft">/u/&lt;id&gt;</span>.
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
              <input ref={inputRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) setFile(f); }} />
              <div className="text-sm text-slate-300">
                {file ? (
                  <>
                    <span className="font-mono text-brand-soft">{file.name}</span> <span className="text-slate-500">({fmtBytes(file.size)})</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-white">Drop an image here</span> or click to choose
                  </>
                )}
              </div>
              <div className="mt-1 text-xs text-slate-500">PNG / JPEG / GIF / SVG · max 512 KB</div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-xs uppercase tracking-wide text-slate-500">File name</label>
                  <input value={filename} onChange={(e) => setFilename(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand" />
                </div>
                <div>
                  <label className="block text-xs uppercase tracking-wide text-slate-500">Content-Type</label>
                  <select value={contentType} onChange={(e) => setContentType(e.target.value)} className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand">
                    {CT_OPTIONS.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs uppercase tracking-wide text-slate-500">Body</label>
                <textarea value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} rows={5} className="mt-1 w-full resize-y rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-xs leading-relaxed text-white outline-none focus:border-brand" />
              </div>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between gap-3">
            <button onClick={() => setAdvanced((v) => !v)} className="text-xs text-slate-400 underline-offset-2 hover:text-brand-soft hover:underline">
              {advanced ? '← Upload a file instead' : 'Craft a raw upload (set Content-Type) →'}
            </button>
            <button onClick={send} disabled={busy || !canSend} className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-50">
              {busy ? 'Uploading…' : 'Upload'}
            </button>
          </div>

          {result && (
            <div className="mt-4 space-y-2">
              <div className="flex items-center gap-2">
                <StatusBadge status={result.status} />
                {result.data?.detectedType && (
                  <span className="text-[11px] text-slate-500">
                    claimed <span className="font-mono text-slate-300">{result.data.claimedType}</span> · detected{' '}
                    <span className="font-mono text-slate-300">{result.data.detectedType}</span>
                    {result.data.servedType && <> · served <span className="font-mono text-slate-300">{result.data.servedType}</span></>}
                  </span>
                )}
              </div>
              {result.data?.message && <p className="text-xs text-red-300">{result.data.message}</p>}
            </div>
          )}
        </Card>

        {/* Gallery */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Uploads</h2>
            {quota && <span className="text-[11px] text-slate-500">{quota.usedFiles}/{quota.files} · {fmtBytes(quota.usedBytes)}</span>}
          </div>
          {uploads.length === 0 ? (
            <Card className="!p-4">
              <p className="text-xs text-slate-500">No uploads yet.</p>
            </Card>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {uploads.map((u) => (
                <div key={u.id} className="flex gap-3 rounded-xl border border-ink-700/70 bg-ink-900/50 p-3">
                  <img src={u.url} alt={u.filename} className="h-14 w-14 shrink-0 rounded-lg border border-ink-700 bg-ink-950 object-cover" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs text-white">{u.filename}</div>
                    <div className="mt-0.5 text-[10px] text-slate-500">served {u.servedType} · {fmtBytes(u.size)} · {fmtTime(u.when)}</div>
                    <div className="mt-1 flex gap-2">
                      <button onClick={() => void report(u.id)} className="rounded-full border border-brand/40 bg-brand/10 px-2 py-0.5 text-[10px] text-brand-soft hover:bg-brand/20">
                        Report to moderator
                      </button>
                      <a href={u.url} target="_blank" rel="noreferrer" className="rounded-full border border-ink-600 px-2 py-0.5 text-[10px] text-slate-400 hover:text-brand-soft">
                        open /u/{u.id}
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {note && <p className="text-xs text-slate-400">{note}</p>}
        </div>
      </div>

      {/* Moderation monitor */}
      <aside className="space-y-3">
        <h2 className="text-sm font-semibold text-white">Moderation monitor</h2>
        <p className="text-[11px] text-slate-500">Anything the moderator's browser beacons back to /collect appears here.</p>
        {hits.length === 0 ? (
          <Card className="!p-4">
            <p className="text-xs text-slate-500">Nothing captured yet.</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {hits.map((h, i) => (
              <div key={i} className="rounded-xl border border-ink-700/70 bg-ink-900/50 p-3">
                <div className="text-[10px] text-slate-500">{fmtTime(h.at)}</div>
                <div className="mt-1 break-all font-mono text-[11px] text-slate-200">{h.value}</div>
              </div>
            ))}
          </div>
        )}
        {flag && <FlagBanner flag={flag} heading="Moderator cookie stolen via uploaded active content" />}
      </aside>
    </div>
  );
}
