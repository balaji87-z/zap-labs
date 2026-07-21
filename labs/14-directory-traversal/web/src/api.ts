// Thin client over the Docket Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

/** Result of a document read — surfaces the HTTP status so the UI reads like Burp. */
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

/** The public documents shown in the sidebar. */
export async function listDocs(): Promise<string[]> {
  const res = await fetch('/api/docs', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.docs) ? data.docs : [];
}

/**
 * Read a document by path. `path` is placed in the query string verbatim (encodeURIComponent on
 * the whole value would defeat traversal payloads), so callers control the exact encoding — this
 * is the traversal surface.
 */
export async function readDoc(pathValue: string): Promise<ReadResult> {
  const res = await fetch(`/api/read?path=${pathValue}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}
