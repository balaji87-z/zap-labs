// Thin client over the Snapline Fastify JSON API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface Report {
  id: string;
  filename: string;
  executed: boolean;
  when: number;
}

/** Result of the upload → run request — surfaces the HTTP status so the UI reads like Burp. */
export interface UploadResult {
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

/** The analyst's recent uploaded reports (works for every tier). */
export async function myReports(): Promise<Report[]> {
  const res = await fetch('/api/reports', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.reports) ? data.reports : [];
}

/**
 * Upload a report file (multipart field "file"). The server validates per SEC_LEVEL and, on
 * the vulnerable tiers, EXECUTES it and returns the rendered output — the exploit surface.
 */
export async function uploadReport(filename: string, content: string): Promise<UploadResult> {
  const fd = new FormData();
  fd.append('file', new Blob([content], { type: 'application/octet-stream' }), filename);
  const res = await fetch('/api/upload', { method: 'POST', credentials: 'same-origin', body: fd });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}
