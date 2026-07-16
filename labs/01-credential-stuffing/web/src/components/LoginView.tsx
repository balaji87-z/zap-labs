import { useEffect, useState } from 'react';
import { fetchCaptcha, login, type CaptchaChallenge } from '../api';

export default function LoginView({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaChallenge | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [mfa, setMfa] = useState(false);
  const [busy, setBusy] = useState(false);

  // On load, ask whether a CAPTCHA is currently required for this client.
  useEffect(() => {
    void fetchCaptcha().then(setCaptcha);
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMfa(false);
    const res = await login({
      email,
      password,
      captcha: captchaAnswer || undefined,
      captcha_token: captcha?.token,
    });
    setBusy(false);

    if (res.ok) {
      onAuthenticated();
      return;
    }
    setError(res.error || 'Sign in failed.');
    setMfa(Boolean(res.mfa));
    // Server may hand back a fresh challenge (high tier after repeated failures).
    setCaptcha(res.captcha ?? null);
    setCaptchaAnswer('');
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      {/* ── Brand / marketing panel ── */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-white/5 bg-ink-900/60 p-12 lg:flex">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-lg font-semibold tracking-tight text-white">CorpPortal</span>
        </div>

        <div className="max-w-md">
          <h1 className="text-3xl font-semibold leading-tight text-white">
            Your workday, all in one place.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            Access payroll, documents, and internal tools from a single secure
            sign-on. Migrated from the legacy intranet in 2024.
          </p>
          <dl className="mt-10 grid grid-cols-3 gap-4 text-center">
            {[
              ['4,812', 'Employees'],
              ['99.98%', 'Uptime'],
              ['SSO', 'Single sign-on'],
            ].map(([n, l]) => (
              <div key={l} className="rounded-xl border border-white/5 bg-white/[0.02] px-3 py-4">
                <dt className="text-lg font-semibold text-white">{n}</dt>
                <dd className="mt-1 text-[11px] uppercase tracking-wide text-slate-500">{l}</dd>
              </div>
            ))}
          </dl>
        </div>

        <p className="text-xs text-slate-600">© 2024 CorpPortal Inc. · Internal use only</p>
      </aside>

      {/* ── Sign-in form ── */}
      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo />
            <span className="text-lg font-semibold text-white">CorpPortal</span>
          </div>

          <h2 className="text-xl font-semibold text-white">Sign in to your account</h2>
          <p className="mt-1 text-sm text-slate-400">Employee access to the internal dashboard.</p>

          {error && (
            <div
              role="alert"
              className={`mt-6 rounded-lg border px-3.5 py-3 text-sm ${
                mfa
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              {mfa && <span className="mr-1 font-semibold">MFA required —</span>}
              {error}
            </div>
          )}

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            <Field label="Work email">
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@corp.local"
                className={inputCls}
              />
            </Field>

            <Field label="Password">
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={inputCls}
              />
            </Field>

            {captcha && (
              <Field label={captcha.question}>
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  required
                  value={captchaAnswer}
                  onChange={(e) => setCaptchaAnswer(e.target.value)}
                  placeholder="Answer"
                  className={inputCls}
                />
              </Field>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition hover:bg-brand-soft disabled:opacity-60"
            >
              {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <div className="mt-6 rounded-lg border border-white/5 bg-white/[0.02] px-3.5 py-3 text-xs leading-relaxed text-slate-400">
            <span className="font-medium text-slate-300">Migrated from the old portal?</span>{' '}
            Some staff still reuse their previous passwords. A list is reportedly
            circulating:{' '}
            <a href="/dump.txt" className="font-medium text-brand-soft hover:underline">
              /dump.txt
            </a>
          </div>

          <p className="mt-8 text-center text-[11px] text-slate-600">CorpPortal v2.3 · internal use only</p>
        </div>
      </main>
    </div>
  );
}

const inputCls =
  'w-full rounded-lg border border-white/10 bg-ink-850 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-slate-400">{label}</span>
      {children}
    </label>
  );
}

function Logo() {
  return (
    <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-sm font-bold text-white shadow-lg shadow-brand/30">
      C
    </span>
  );
}
