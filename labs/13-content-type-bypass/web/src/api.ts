// Thin client over the Pixelvault Fastify JSON API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface UploadMeta {
  id: string;
  filename: string;
  size: number;
  claimedType: string;
  detectedType: string;
  servedType: string;
  when: number;
  url: string;
}

export interface Quota {
  files: number;
  bytes: number;
  usedFiles: number;
  usedBytes: number;
}

export interface UploadResult {
  ok: boolean;
  status: number;
  data?: any;
}

export interface Hit {
  at: number;
  value: string;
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

export async function myGallery(): Promise<{ uploads: UploadMeta[]; quota: Quota | null }> {
  const res = await fetch('/api/gallery', { credentials: 'same-origin' });
  const data = await asJson(res);
  return { uploads: Array.isArray(data.uploads) ? data.uploads : [], quota: data.quota ?? null };
}

/** Upload a real File chosen from disk / dropped in (multipart — the browser sets the part type). */
export async function uploadFile(file: File): Promise<UploadResult> {
  const fd = new FormData();
  fd.append('file', file, file.name);
  const res = await fetch('/api/upload', { method: 'POST', credentials: 'same-origin', body: fd });
  return { ok: res.ok, status: res.status, data: await asJson(res) };
}

/** Upload a raw body with an explicit claimed Content-Type (the "advanced" attacker path). */
export async function uploadRaw(filename: string, contentType: string, content: string): Promise<UploadResult> {
  const res = await fetch(`/api/upload?filename=${encodeURIComponent(filename)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': contentType },
    body: content,
  });
  return { ok: res.ok, status: res.status, data: await asJson(res) };
}

/** Ask a moderator (the bot) to review an upload. */
export async function reportUpload(id: string): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch('/api/report', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  return asJson(res);
}

/** Poll what the moderator's browser leaked back to /collect. */
export async function collected(): Promise<Hit[]> {
  const res = await fetch('/api/collected', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.hits) ? data.hits : [];
}
