// Thin client over the Snapline Fastify JSON API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface ReportMeta {
  id: string;
  filename: string;
  size: number;
  mime: string;
  executed: boolean;
  blocked?: boolean;
  when: number;
  url: string;
}

export interface Quota {
  files: number;
  bytes: number;
  usedFiles: number;
  usedBytes: number;
}

/** Result of the upload → render request — surfaces the HTTP status so the UI reads like Burp. */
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

/** List the analyst's uploaded report templates + storage quota. */
export async function myReports(): Promise<{ reports: ReportMeta[]; quota: Quota | null }> {
  const res = await fetch('/api/reports', { credentials: 'same-origin' });
  const data = await asJson(res);
  return { reports: Array.isArray(data.reports) ? data.reports : [], quota: data.quota ?? null };
}

/** Fetch one report's metadata + rendered output. */
export async function getReport(id: string): Promise<any | null> {
  const res = await fetch(`/api/reports/${id}`, { credentials: 'same-origin' });
  if (!res.ok) return null;
  const data = await asJson(res);
  return data.report ?? null;
}

async function postUpload(file: File): Promise<UploadResult> {
  const fd = new FormData();
  fd.append('file', file, file.name);
  const res = await fetch('/api/upload', { method: 'POST', credentials: 'same-origin', body: fd });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}

/** Upload a real File chosen from disk / dropped in (multipart, like a browser form). */
export function uploadFile(file: File): Promise<UploadResult> {
  return postUpload(file);
}

/** Upload a template typed/pasted in the "advanced" editor, as if it were a file. */
export function uploadTemplate(filename: string, content: string): Promise<UploadResult> {
  return postUpload(new File([content], filename || 'report.tmpl', { type: 'text/plain' }));
}
