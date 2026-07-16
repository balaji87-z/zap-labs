import { useCallback, useEffect, useState } from 'react';
import { fetchMe, logout as apiLogout, type Me } from './api';
import LoginView from './components/LoginView';
import DashboardView from './components/DashboardView';

type Phase = 'loading' | 'anon' | 'auth';

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [me, setMe] = useState<Me | null>(null);

  const refresh = useCallback(async () => {
    const data = await fetchMe();
    if (data && data.ok) {
      setMe(data);
      setPhase('auth');
    } else {
      setMe(null);
      setPhase('anon');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleLogout = useCallback(async () => {
    await apiLogout();
    setMe(null);
    setPhase('anon');
  }, []);

  if (phase === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center">
        <div className="flex items-center gap-3 text-slate-500">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-600 border-t-brand" />
          Loading CorpPortal…
        </div>
      </div>
    );
  }

  if (phase === 'auth' && me) {
    return <DashboardView me={me} onLogout={handleLogout} />;
  }

  return <LoginView onAuthenticated={refresh} />;
}
