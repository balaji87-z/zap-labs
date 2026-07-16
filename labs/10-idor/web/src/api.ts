// Thin client over the Vaultly Fastify JSON API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
  role: string;
}

export interface Doc {
  id: number;
  title: string;
  body: string;
  ref: string;
  owner: string;
}

/** Result of an object fetch — surfaces the HTTP status so the UI reads like Burp. */
export interface FetchResult {
  ok: boolean;
  status: number;
  document?: Doc;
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

/** The learner's own vault (always ownership-scoped, every tier). */
export async function myDocuments(): Promise<Doc[]> {
  const res = await fetch('/api/documents', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.documents) ? data.documents : [];
}

/** The IDOR surface: fetch a document by id. */
export async function openById(id: string): Promise<FetchResult> {
  const res = await fetch(`/api/documents/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, document: data.document, message: data.message };
}

/** The IDOR surface: fetch a document by its share reference. */
export async function openByRef(ref: string): Promise<FetchResult> {
  const res = await fetch(`/api/documents/ref/${encodeURIComponent(ref)}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, document: data.document, message: data.message };
}
