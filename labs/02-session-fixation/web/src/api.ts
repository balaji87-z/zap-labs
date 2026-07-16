// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`.

export interface Session {
  ok: true;
  sid: string;
  authed: boolean;
  user: string | null;
  flag: string | null;
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export async function fetchSession(): Promise<Session> {
  const res = await fetch('/api/session', { credentials: 'same-origin' });
  return (await asJson(res)) as Session;
}

export async function login(input: {
  username: string;
  password: string;
  remember: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ...input, remember: input.remember ? 'on' : '' }),
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, error: data.error };
}

export async function reportLink(url: string): Promise<void> {
  await fetch('/api/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ url }),
  });
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
}
