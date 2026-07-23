// Thin client over the Linkpeek Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface FetchResult {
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
 * Preview a URL — the server fetches it and returns the response. Because the fetch happens
 * server-side, the URL you supply is the SSRF surface (it can reach things the server can, but you
 * can't). The value is sent in a JSON body, so no URL-encoding is needed.
 */
export async function previewUrl(url: string): Promise<FetchResult> {
  const res = await fetch('/api/fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ url }),
  });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}
