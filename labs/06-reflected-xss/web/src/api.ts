// Thin client over the HelpHub Fastify API. Same origin in production (Fastify
// serves this SPA); proxied to :3000 during `vite dev`.

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export interface Article {
  id: string;
  title: string;
  body: string;
}

export interface CollectedHit {
  at: number;
  value: string;
}

/** Safe in-app search (React renders the results, so it is never a sink). */
export async function search(q: string): Promise<Article[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.results) ? data.results : [];
}

/** Hand a link to a support agent — the agent bot opens it (the XSS trigger). */
export async function report(url: string): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch('/api/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
    credentials: 'same-origin',
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, message: data.message };
}

/** Poll the beacon listener — what the agent's browser leaked back to you. */
export async function collected(): Promise<CollectedHit[]> {
  const res = await fetch('/api/collected', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.hits) ? data.hits : [];
}
