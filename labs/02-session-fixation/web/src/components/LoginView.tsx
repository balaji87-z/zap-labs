import { useState } from 'react';
import { login, reportLink } from '../api';

export default function LoginView({ sid, onAuthenticated }: { sid: string; onAuthenticated: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [shareUrl, setShareUrl] = useState('');
  const [reported, setReported] = useState(false);
  const [sharing, setSharing] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await login({ username, password, remember });
    setBusy(false);
    if (res.ok) {
      onAuthenticated();
      return;
    }
    setError(res.error || 'Sign in failed.');
  }

  async function onShare(e: React.FormEvent) {
    e.preventDefault();
    if (!shareUrl) return;
    setSharing(true);
    setReported(false);
    await reportLink(shareUrl);
    setSharing(false);
    setReported(true);
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      {/* ── Brand panel ── */}
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-white/5 bg-ink-900/60 p-12 lg:flex">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-lg font-semibold tracking-tight text-white">MailBox</span>
        </div>
        <div className="max-w-md">
          <h1 className="text-3xl font-semibold leading-tight text-white">
            Webmail that keeps you in sync.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            Company email, calendar, and shared links — all in one inbox. Sign in to
            read your mail, or share a page with an administrator for review.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-slate-400">
            {['Unified corporate inbox', 'One-click link sharing', 'Persistent “keep me signed in”'].map((f) => (
              <li key={f} className="flex items-center gap-2.5">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-brand/20 text-[11px] text-brand-soft">✓</span>
                {f}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-slate-600">© 2024 MailBox · Internal webmail</p>
      </aside>

      {/* ── Sign-in + share ── */}
      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo />
            <span className="text-lg font-semibold text-white">MailBox</span>
          </div>

          <h2 className="text-xl font-semibold text-white">Sign in to read your mail</h2>
          <p className="mt-1 text-sm text-slate-400">Use your corporate email account.</p>

          {error && (
            <div role="alert" className="mt-6 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            <Field label="Email">
              <input
                type="email"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="you@corp.local"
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
            <label className="flex items-center gap-2.5 text-sm text-slate-400">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-ink-850 accent-brand"
              />
              Keep me signed in
            </label>
            <button
              type="submit"
              disabled={busy}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition hover:bg-brand-soft disabled:opacity-60"
            >
              {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          {/* Share a page with the admin — the report-to-victim channel */}
          <div className="mt-8 border-t border-white/5 pt-6">
            <h3 className="text-sm font-medium text-slate-300">Share a page with the admin</h3>
            <p className="mt-1 text-xs text-slate-500">Send a link and an administrator will open it for review.</p>
            {reported && (
              <div className="mt-3 rounded-lg border border-brand/30 bg-brand/10 px-3.5 py-2.5 text-xs text-brand-soft">
                📨 Thanks — an admin will review your shared link shortly.
              </div>
            )}
            <form onSubmit={onShare} className="mt-3 flex gap-2">
              <input
                value={shareUrl}
                onChange={(e) => setShareUrl(e.target.value)}
                placeholder="https://mailbox/…"
                autoComplete="off"
                spellCheck={false}
                required
                className={inputCls}
              />
              <button
                type="submit"
                disabled={sharing}
                className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-sm text-slate-200 transition hover:bg-white/[0.08] disabled:opacity-60"
              >
                {sharing ? '…' : 'Send'}
              </button>
            </form>
          </div>

          {/* Current session token — exposed just like the original target */}
          <div className="mt-6 rounded-lg border border-white/5 bg-white/[0.02] px-3.5 py-3">
            <p className="text-[11px] uppercase tracking-wide text-slate-500">Your session token</p>
            <code className="mt-1 block break-all font-mono text-xs text-brand-soft">{sid || '—'}</code>
          </div>

          <p className="mt-8 text-center text-[11px] text-slate-600">MailBox v1.4 · internal webmail</p>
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
    <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white shadow-lg shadow-brand/30">
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor">
        <path d="M3 6.5A1.5 1.5 0 014.5 5h15A1.5 1.5 0 0121 6.5v11a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5zm2.2.5l6.8 4.9L18.8 7z" />
      </svg>
    </span>
  );
}
