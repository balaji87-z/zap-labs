// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`.
//
// Two steps, matching the second-order flow: saveProfile() STORES a value (safely,
// via a parameterized insert), then findSimilar() TRIGGERS the read that
// concatenates that stored value into a new query.

export interface Colleague {
  username: string;
  value: string;
}

export interface SaveResult {
  ok: boolean;
  id?: number;
  username?: string;
  error?: string;
}

export interface SimilarResult {
  ok: boolean;
  field: 'name' | 'title';
  colleagues: Colleague[];
  error?: string;
}

async function asJson(res: Response): Promise<any> {
  try { return await res.json(); } catch { return {}; }
}

export async function saveProfile(displayName: string, title: string): Promise<SaveResult> {
  const res = await fetch('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ displayName, title }),
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, id: data.id, username: data.username, error: data.error };
}

export async function findSimilar(id: number, field: 'name' | 'title'): Promise<SimilarResult> {
  const res = await fetch(`/api/similar?id=${encodeURIComponent(id)}&field=${field}`, {
    credentials: 'same-origin',
  });
  const data = await asJson(res);
  return {
    ok: res.ok && data.ok !== false,
    field,
    colleagues: Array.isArray(data.colleagues) ? data.colleagues : [],
    error: data.error,
  };
}
