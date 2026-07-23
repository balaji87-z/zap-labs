import { useState, type FormEvent, type ReactNode } from 'react';
import { adminFlag, decodeJwt, login, whoami, type SessionUser } from './api';
import FlagBanner from './components/FlagBanner';

export default function App() {
  const [session, setSession] = useState<{ user: SessionUser; token: string } | null>(null);
  if (!session) return <LoginScreen onLogin={(user, token) => setSession({ user, token })} />;
  return <Console user={session.user} token={session.token} onLogout={() => setSession(null)} />;
}

function Logo() {
  return <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">K</span>;
}
function Brand() {
  return (
    <div>
      <div className="font-semibold text-white">
        Key<span className="text-brand-soft">hole</span>
      </div>
      <div className="text-xs text-slate-500">Admin console</div>
    </div>
  );
}

function LoginScreen({ onLogin }: { onLogin: (u: SessionUser, token: string) => void }) {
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
    if (r.ok && r.user && r.token) onLogin(r.user, r.token);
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
            Account — <span className="font-mono text-brand-soft">demo</span> / <span className="font-mono text-brand-soft">demo123</span> (role: user)
          </p>
        </form>
      </div>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6 ${className}`}>{children}</div>;
}

function Console({ user, token, onLogout }: { user: SessionUser; token: string; onLogout: () => void }) {
  const [custom, setCustom] = useState('');
  const [result, setResult] = useState<{ status: number; flag?: string; message?: string } | null>(null);
  const [claims, setClaims] = useState<any>(null);
  const activeToken = custom.trim() || token;
  const decoded = decodeJwt(activeToken);

  async function tryAdmin() {
    setResult(await adminFlag(activeToken));
  }
  async function inspect() {
    const w = await whoami(activeToken);
    setClaims(w.ok ? w.claims : { error: w.message });
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-4">
          <Logo />
          <div className="mr-auto"><Brand /></div>
          <span className="text-xs text-slate-400">{user.name} · <span className="font-mono">{user.role}</span></span>
          <button onClick={onLogout} className="rounded-lg border border-ink-600 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-brand hover:text-white">Sign out</button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold text-white">Admin console</h1>
          <p className="mt-1 text-sm text-slate-400">
            Your session is a JWT (Bearer). The flag lives behind <span className="font-mono text-brand-soft">/api/admin/flag</span> for
            role <span className="font-mono text-brand-soft">admin</span> — but you're a <span className="font-mono">user</span>. Forge an admin
            token (jwt.io, a script, or the attacker console), paste it below, and check. See <span className="font-mono text-brand-soft">/robots.txt</span> and <span className="font-mono text-brand-soft">/api/pubkey</span>.
          </p>
        </div>

        <Card>
          <div className="text-xs uppercase tracking-wide text-slate-500">Token in use</div>
          <textarea
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            spellCheck={false}
            rows={3}
            placeholder="(using your login token — paste a forged token here to override)"
            className="mt-1 w-full resize-y rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-[11px] text-white outline-none focus:border-brand"
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-ink-700 bg-ink-950/60 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">header</div>
              <pre className="mt-1 overflow-auto font-mono text-[11px] text-slate-300">{JSON.stringify(decoded.header ?? {}, null, 2)}</pre>
            </div>
            <div className="rounded-lg border border-ink-700 bg-ink-950/60 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">payload</div>
              <pre className="mt-1 overflow-auto font-mono text-[11px] text-slate-300">{JSON.stringify(decoded.payload ?? {}, null, 2)}</pre>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-3">
            <button onClick={tryAdmin} className="rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft">Open admin panel</button>
            <button onClick={inspect} className="rounded-lg border border-ink-600 px-4 py-2 text-sm text-slate-300 hover:border-brand hover:text-white">Verify token (/api/me)</button>
          </div>
        </Card>

        {claims && (
          <Card><div className="text-xs uppercase tracking-wide text-slate-500">/api/me says</div><pre className="mt-1 overflow-auto font-mono text-[11px] text-slate-300">{JSON.stringify(claims, null, 2)}</pre></Card>
        )}

        {result && (
          <div className="space-y-3">
            <Card>
              {result.flag ? (
                <p className="text-sm text-emerald-300">Admin access granted.</p>
              ) : (
                <p className="text-sm text-red-300">HTTP {result.status} — {result.message || 'Denied.'}</p>
              )}
            </Card>
            {result.flag && <FlagBanner flag={result.flag} heading="Forged an admin JWT the server accepted (JWT auth bypass)" />}
          </div>
        )}
      </main>
    </div>
  );
}
