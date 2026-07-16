import { useCallback, useEffect, useState } from 'react';
import { fetchSession, logout as apiLogout, type Session } from './api';
import LoginView from './components/LoginView';
import InboxView from './components/InboxView';

type Phase = 'loading' | 'anon' | 'auth';

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [session, setSession] = useState<Session | null>(null);

  const refresh = useCallback(async () => {
    const s = await fetchSession();
    setSession(s);
    setPhase(s.authed ? 'auth' : 'anon');
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleLogout = useCallback(async () => {
    await apiLogout();
    await refresh();
  }, [refresh]);

  if (phase === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center">
        <div className="flex items-center gap-3 text-slate-500">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-600 border-t-brand" />
          Loading MailBox…
        </div>
      </div>
    );
  }

  if (phase === 'auth' && session?.authed) {
    return <InboxView session={session} onLogout={handleLogout} />;
  }

  return <LoginView sid={session?.sid ?? ''} onAuthenticated={refresh} />;
}
