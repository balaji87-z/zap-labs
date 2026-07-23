// Thin client over the Ledgerline Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

/** Result of a report read — surfaces the HTTP status so the UI reads like Burp. */
export interface ReadResult {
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

/** The public report names shown in the sidebar (without the `.txt` — the reader appends it). */
export async function listReports(): Promise<string[]> {
  const res = await fetch('/api/reports', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.reports) ? data.reports : [];
}

/**
 * Read a report by name. The reader appends `.txt`. `doc` is placed in the query string verbatim so
 * callers control the exact encoding (encodeURIComponent would defeat the %00 payloads). When
 * `viaHeader` is set, the name is sent through the legacy `X-Report-Name` header instead of ?doc=.
 */
export async function readReport(doc: string, viaHeader = false): Promise<ReadResult> {
  const res = viaHeader
    ? await fetch('/api/read', { credentials: 'same-origin', headers: { 'X-Report-Name': doc } })
    : await fetch(`/api/read?doc=${doc}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}
