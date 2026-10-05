// Session context: boots once via GET /api/auth/me (the full studio host is
// gate-protected today, so by the time this runs the user is almost always
// signed in — the guest path + sign-in sheet are built for the day the gate
// relaxes for public marketing pages).
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from './api';
import type { Me } from './api';

interface SessionState {
  user: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser(await api.me());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // P5a: Supabase magic links land with the session in the URL fragment
        // (#access_token=…) — fragments never reach the server, so establish
        // the cookie here and strip the hash before the normal boot.
        const hash = new URLSearchParams(location.hash.slice(1));
        const at = hash.get('access_token');
        const rt = hash.get('refresh_token');
        if (at && rt) {
          try { await api.establishSession(at, rt); } catch { /* fall through to the unauth state */ }
          history.replaceState(null, '', location.pathname + location.search);
        }
        const u = await api.me();
        if (alive) setUser(u);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.signOut();
    } finally {
      // The studio is self-contained now (P5a): sign-out lands on its own
      // sign-in page, never bounced to the range.
      window.location.href = '/login';
    }
  }, []);

  return (
    <Ctx.Provider value={{ user, loading, refresh, signOut }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession used outside SessionProvider');
  return v;
}
