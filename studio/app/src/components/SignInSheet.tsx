// In-app sign-in sheet (spec §9 guest funnel). DORMANT while the studio host
// is gate-protected — every visitor is already signed in before this app even
// loads. Built now so the moment the marketing surface goes public
// (STUDIO_REQUIRE_AUTH=0), save/share can funnel guests into a session.
import { useState } from 'react';
import Dialog from './Dialog';
import { api } from '../api';
import { useSession } from '../session';

export default function SignInSheet({ onClose }: { onClose: () => void }) {
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.signIn(email.trim(), password);
      await refresh();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Sign in to save your board" onClose={onClose}>
      <form onSubmit={submit} className="signin-form">
        <p className="signin-lead">ZapLabs Studio uses your zaplabs.me account — one session everywhere.</p>
        <label className="field">
          <span className="field-label">Email</span>
          <input className="input" type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input className="input" type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </label>
        {error && <p className="inline-alert danger" role="alert">{error}</p>}
        <div className="signin-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <a className="btn btn-link" href="https://zaplabs.me/login.html">Open the full sign-in page →</a>
        </div>
      </form>
    </Dialog>
  );
}
