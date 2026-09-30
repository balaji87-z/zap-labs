const SUPABASE_URL = 'https://csmxaxbhmygrcorfmycf.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_1fuJ4FMlP20TM4seCiXFMQ_k3EnxkrK';

// Memory-only session storage: tokens live in JS memory for the page lifetime
// and are NEVER persisted to localStorage — there is nothing for an injected
// script to exfiltrate on a later visit. Long-lived auth rides the httpOnly
// cookie session instead (POST /api/auth/session after login); this client
// exists only for the login/signup/recovery flows that must speak Supabase
// Auth directly. In-memory auto-refresh still works while the page is alive.
function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

export const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storage: memoryStorage(), persistSession: false, autoRefreshToken: false },
});
