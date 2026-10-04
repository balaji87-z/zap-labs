// Same-origin API client for the studio app. Session rides the shared
// zaplabs.me cookie (COOKIE_DOMAIN=.zaplabs.me) — no tokens in JS memory here.

export interface Project {
  id: string;
  name: string;
  description: string;
  mode: 'ai_assisted' | 'manual' | 'hybrid';
  targetPlatform: string;
  powerSource: string;
  design: any;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface Me {
  id: string;
  email: string;
  username?: string;
}

// Public component catalog row (GET /api/studio/components → Supabase).
export interface CatalogPart {
  id: string;
  name: string;
  category: string;
  part_number: string | null;
  manufacturer: string | null;
  pins?: Array<{ name: string; type: string; number: number; signalType?: string; voltageRange?: string }>;
  symbol?: string | null;
  footprint?: string | null;
  properties?: Record<string, string | number | boolean | null>;
  datasheet_url?: string | null;
  source?: string | null;
  license?: string | null;
  verification_status?: string | null;
  version?: string | null;
  created_at?: string;
}

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function req<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = await r.json().catch(() => ({})) as any;
  if (!r.ok || data?.ok === false) {
    throw new ApiError(data?.error || `Request failed (${r.status})`, r.status);
  }
  return data as T;
}

export const api = {
  // GET (not the rate-limited session POST) — cheap identity probe per boot.
  me: async (): Promise<Me | null> => {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!r.ok) return null;
    const d = await r.json().catch(() => ({}));
    return d?.authenticated && d.user ? d.user as Me : null;
  },
  signIn: (email: string, password: string) =>
    req('/api/auth/session', { method: 'POST', body: JSON.stringify({ email, password, remember: true }) }),
  signOut: () => req('/api/auth/logout', { method: 'POST', body: '{}' }),

  list: () => req<{ projects: Project[] }>('/api/studio/projects'),
  get: (id: string) => req<{ project: Project }>(`/api/studio/projects/${encodeURIComponent(id)}`),
  create: (body: { name: string; description?: string; mode?: string; design?: any }) =>
    req<{ project: Project }>('/api/studio/projects', { method: 'POST', body: JSON.stringify(body) }),
  patch: (id: string, body: Partial<Pick<Project, 'name' | 'description'>> & { design?: any }) =>
    req<{ project: Project }>(`/api/studio/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  remove: (id: string) =>
    req(`/api/studio/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  catalog: () => req<{ ok: true; components: CatalogPart[] }>('/api/studio/components'),
};

export { ApiError };
