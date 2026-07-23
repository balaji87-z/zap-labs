// Thin client over the Netcheck Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

/** Result of a diagnostic run — surfaces the HTTP status + the exact command that ran. */
export interface CheckResult {
  ok: boolean;
  status: number;
  data?: any;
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

/**
 * Run a host diagnostic. The value is `encodeURIComponent`'d so shell metacharacters (`;`, `|`,
 * newline, spaces) survive the URL query parser and arrive at the server literally — the server
 * then drops it into a shell command. This is the injection surface.
 */
export async function runCheck(host: string): Promise<CheckResult> {
  const res = await fetch(`/api/check?host=${encodeURIComponent(host)}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}
