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
  visibility: 'private' | 'public';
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

// Design-check row as stored in hardware_validations (P4d · Checks).
export interface ValidationRow {
  id: string;
  project_id?: string;
  severity: 'error' | 'warning' | 'info';
  category: string;
  message: string;
  component_ids?: string[] | null;
  net_ids?: string[] | null;
  created_at?: string;
}

// AI change row as stored in hardware_ai_changes (P4d · Agent).
export interface AiChangeRow {
  id: string;
  project_id?: string;
  status: string;                 // 'pending' | 'applied' | 'rejected'
  change_set: any;                // scripted proposal (see agent.ts)
  created_at?: string;
}

// Hardware_revisions row (P9a §9.5 · Version history). The list omits the
// snapshot; the detail route adds it as `design` (what preview/restore read).
export interface RevisionRow {
  id: string;
  revisionNumber: number;
  changeSummary: string;
  createdAt: string;
  design?: any;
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
  // GET (not the rate-limited signin POST) — cheap identity probe per boot.
  // The studio's OWN auth surface (P5a): /api/studio/auth/* + host-only
  // studio_session cookie; the server does every Supabase call.
  me: async (): Promise<Me | null> => {
    const r = await fetch('/api/studio/auth/me', { credentials: 'same-origin' });
    if (!r.ok) return null;
    const d = await r.json().catch(() => ({}));
    return d?.authenticated && d.user ? d.user as Me : null;
  },
  signIn: (email: string, password: string) =>
    req('/api/studio/auth/signin', { method: 'POST', body: JSON.stringify({ email, password, remember: true }) }),
  signOut: () => req('/api/studio/auth/logout', { method: 'POST', body: '{}' }),
  signUp: (email: string, password: string) =>
    req<{ ok: true; needsConfirmation?: boolean }>('/api/studio/auth/signup', { method: 'POST', body: JSON.stringify({ email, password }) }),
  magicLink: (email: string) =>
    req<{ ok: true; sent?: boolean }>('/api/studio/auth/magic', { method: 'POST', body: JSON.stringify({ email }) }),
  establishSession: (access_token: string, refresh_token: string) =>
    req('/api/studio/auth/session', { method: 'POST', body: JSON.stringify({ access_token, refresh_token, remember: true }) }),

  list: () => req<{ projects: Project[] }>('/api/studio/projects'),
  get: (id: string) => req<{ project: Project }>(`/api/studio/projects/${encodeURIComponent(id)}`),
  create: (body: { name: string; description?: string; mode?: string; design?: any }) =>
    req<{ project: Project }>('/api/studio/projects', { method: 'POST', body: JSON.stringify(body) }),
  patch: (id: string, body: Partial<Pick<Project, 'name' | 'description' | 'visibility'>> & { design?: any }) =>
    req<{ project: Project }>(`/api/studio/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  remove: (id: string) =>
    req(`/api/studio/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Version history (P9a §9.5): list → preview snapshot → server-side restore
  // (restore writes a new `Restored revision N` row; nothing is destructed).
  revisions: (id: string) =>
    req<{ revisions: RevisionRow[] }>(`/api/studio/projects/${encodeURIComponent(id)}/revisions`),
  revision: (id: string, rev: number) =>
    req<{ revision: RevisionRow & Required<Pick<RevisionRow, 'design'>> }>(
      `/api/studio/projects/${encodeURIComponent(id)}/revisions/${encodeURIComponent(String(rev))}`),
  restoreRevision: (id: string, rev: number) =>
    req<{ project: Project }>(
      `/api/studio/projects/${encodeURIComponent(id)}/revisions/${encodeURIComponent(String(rev))}/restore`,
      { method: 'POST', body: '{}' }),

  catalog: () => req<{ ok: true; components: CatalogPart[] }>('/api/studio/components'),

  // Design checks (P4d · §10.11): run + list stored validations.
  validate: (id: string) =>
    req<{ ok: true; validations: ValidationRow[] }>(`/api/studio/projects/${encodeURIComponent(id)}/validate`, { method: 'POST', body: '{}' }),
  validations: (id: string) =>
    req<{ ok: true; validations: ValidationRow[] }>(`/api/studio/projects/${encodeURIComponent(id)}/validation`),

  // Dry run of the same checks on a design that is not saved yet — how the
  // agent verifies a proposed change before the user approves it.
  previewChecks: (id: string, design: unknown) =>
    req<{ ok: true; validations: ValidationRow[] }>(`/api/studio/projects/${encodeURIComponent(id)}/checks/preview`, { method: 'POST', body: JSON.stringify({ design }) }),

  // Scripted agent (P4d · §10.10): proposal is stored server-side; changes
  // are merged into the design client-side and marked applied on approval.
  propose: (id: string, prompt: string) =>
    req<{ ok: true; proposal: AiChangeRow }>(`/api/studio/projects/${encodeURIComponent(id)}/ai/propose`, { method: 'POST', body: JSON.stringify({ prompt }) }),
  applyChange: (id: string, changeId: string) =>
    req<{ ok: true; change: AiChangeRow }>(`/api/studio/projects/${encodeURIComponent(id)}/ai/apply`, { method: 'POST', body: JSON.stringify({ changeId }) }),
};

export { ApiError };
