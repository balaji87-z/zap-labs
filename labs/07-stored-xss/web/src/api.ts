// Thin client over the Chatter Fastify API. Same origin in production (Fastify serves
// this SPA); proxied to :3000 during `vite dev`.

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export interface Message {
  id: number;
  author: string;
  body: string;
  at: number;
}

export interface CollectedHit {
  at: number;
  value: string;
}

/** The SAFE in-app feed (React renders it, so it is never a sink). */
export async function comments(): Promise<Message[]> {
  const res = await fetch('/api/comments', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.messages) ? data.messages : [];
}

/** Persist a message to the board (the STORED step). */
export async function post(author: string, message: string): Promise<{ ok: boolean; id?: number }> {
  const res = await fetch('/api/comments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ author, message }),
    credentials: 'same-origin',
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, id: data.id };
}

/** Summon a moderator to review the queue — the moderator bot opens /board (the XSS trigger). */
export async function review(): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch('/api/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    credentials: 'same-origin',
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, message: data.message };
}

/** Poll the beacon listener — what the moderator's browser leaked back to you. */
export async function collected(): Promise<CollectedHit[]> {
  const res = await fetch('/api/collected', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.hits) ? data.hits : [];
}
