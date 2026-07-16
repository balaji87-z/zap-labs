// Thin client over the Meridian Fastify JSON API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
  role: string;
}

export interface Project {
  id: number;
  name: string;
  status: string;
}

/** Result of a privileged fetch — surfaces the HTTP status so the UI reads like Burp. */
export interface FetchResult {
  ok: boolean;
  status: number;
  data?: any;
  message?: string;
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export async function me(): Promise<User | null> {
  const res = await fetch('/api/me', { credentials: 'same-origin' });
  if (!res.ok) return null;
  const data = await asJson(res);
  return data.user ?? null;
}

export async function login(username: string, password: string): Promise<{ ok: boolean; user?: User; message?: string }> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ username, password }),
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, user: data.user, message: data.message };
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
}

/** The member's own projects (works for everyone, every tier). */
export async function myProjects(): Promise<Project[]> {
  const res = await fetch('/api/projects', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.projects) ? data.projects : [];
}

/**
 * Call a privileged endpoint by path, optionally claiming a role via the gateway header.
 * This is the escalation surface: change the path / claimed role and watch the HTTP status.
 */
export async function callAdmin(pathname: string, claimedRole: string): Promise<FetchResult> {
  const headers: Record<string, string> = {};
  // A real app wouldn't let you pick your own role; Meridian's "act as" control forwards
  // it in the same X-User-Role header the gateway uses — the medium-tier weakness.
  if (claimedRole) headers['X-User-Role'] = claimedRole;
  const res = await fetch(pathname, { credentials: 'same-origin', headers });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data, message: data.message };
}
