import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { getCollected, login, logout, me, scheduleMonitor, type Beacon, type MonitorResult, type User } from './api';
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
  if (!ready) return <div className="grid min-h-screen place-items-center text-slate-500">Loading Pulsecheck…</div>;
  if (!user) return <LoginScreen onLogin={setUser} />;
  return <Portal user={user} onLogout={() => setUser(null)} />;
}

function Logo() {
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">P</span>;
}
function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">
        Pulse<span className="text-brand-soft">check</span>
      </div>
      <div className="text-xs text-slate-500">Uptime monitor</div>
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
            Ops account — <span className="font-mono text-brand-soft">demo</span> / <span className="font-mono text-brand-soft">demo123</span>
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
      <main className="mx-auto grid max-w-5xl gap-6 px-6 py-10 lg:grid-cols-[1fr_20rem]">
        <Monitor />
        <BeaconMonitor />
      </main>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6 ${className}`}>{children}</div>;
}

function Monitor() {
  const [host, setHost] = useState('127.0.0.1');
  const [result, setResult] = useState<MonitorResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setResult(await scheduleMonitor(host));
    setBusy(false);
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Reachability check</h1>
        <p className="mt-1 text-sm text-slate-400">
          Runs <span className="font-mono text-brand-soft">nslookup &lt;host&gt;</span> in the background and reports
          only that it ran — <span className="text-white">the command output is never shown</span> (blind). You get
          the response <span className="text-white">timing</span>, and beacons land in the monitor →. See{' '}
          <span className="font-mono text-brand-soft">/robots.txt</span>.
        </p>
      </div>

      <Card>
        <label className="block text-xs uppercase tracking-wide text-slate-500">host</label>
        <textarea
          value={host}
          onChange={(e) => setHost(e.target.value)}
          spellCheck={false}
          rows={2}
          className="mt-1 w-full resize-y rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-sm text-white outline-none focus:border-brand"
          placeholder="127.0.0.1"
        />
        <div className="mt-3 flex items-center gap-3">
          <button
            onClick={run}
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Checking…' : 'Schedule check'}
          </button>
          <span className="text-[11px] text-slate-500">A newline is allowed in this field (Shift+Enter).</span>
        </div>
      </Card>

      {result && (
        <Card>
          <p className="text-sm text-slate-200">{result.data?.message || 'Scheduled.'}</p>
          {typeof result.data?.ms === 'number' && (
            <p className="mt-2 font-mono text-xs text-slate-500">
              response time: <span className={result.data.ms > 2000 ? 'text-amber-300' : 'text-emerald-300'}>{result.data.ms} ms</span>
              {result.data.ms > 2000 && ' — a delay you can control is a blind-injection oracle'}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}

function BeaconMonitor() {
  const [beacons, setBeacons] = useState<Beacon[]>([]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const b = await getCollected();
      if (alive) setBeacons(b);
    };
    void tick();
    const id = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const flag = flagFrom(beacons.map((b) => b.data).join('\n'));

  return (
    <aside className="space-y-3">
      <h2 className="text-sm font-semibold text-white">Beacon monitor</h2>
      <p className="text-[11px] leading-relaxed text-slate-500">
        Out-of-band collector — anything an injected command sends to{' '}
        <span className="font-mono text-brand-soft">/collect?d=…</span> shows up here.
      </p>
      <Card className="p-4">
        {beacons.length === 0 ? (
          <p className="text-xs text-slate-500">No beacons yet.</p>
        ) : (
          <ul className="space-y-2">
            {beacons.map((b, i) => (
              <li key={i} className="break-words font-mono text-[11px] text-slate-300">
                <span className="text-slate-600">{new Date(b.at).toLocaleTimeString()} · </span>
                {b.data}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {flag && <FlagBanner flag={flag} heading="Exfiltrated the flag out-of-band (blind command injection)" />}
    </aside>
  );
}
