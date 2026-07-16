// Thin client over the Sentinel Fastify API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export interface CollectedHit {
  at: number;
  value: string;
}

/** Hand a shared /view#… link to a reviewer — the bot opens it (the DOM-XSS trigger). */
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

/** Poll the beacon listener — what the reviewer's browser leaked back to you. */
export async function collected(): Promise<CollectedHit[]> {
  const res = await fetch('/api/collected', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.hits) ? data.hits : [];
}
