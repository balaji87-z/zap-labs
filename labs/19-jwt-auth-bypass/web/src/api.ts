// Thin client over the Keyhole Fastify JSON API. The session is a JWT Bearer token held in memory.

export interface SessionUser {
  username: string;
  name: string;
  role: string;
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export async function login(username: string, password: string): Promise<{ ok: boolean; user?: SessionUser; token?: string; message?: string }> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, user: data.user, token: data.token, message: data.message };
}

/** Try the admin-only endpoint with a given Bearer token. */
export async function adminFlag(token: string): Promise<{ ok: boolean; status: number; flag?: string; message?: string }> {
  const res = await fetch('/api/admin/flag', { headers: { Authorization: `Bearer ${token}` } });
  const data = await asJson(res);
  return { ok: res.ok && data.ok === true, status: res.status, flag: data.flag, message: data.message };
}

/** What the server makes of a token (verified per tier) — useful for checking a forgery. */
export async function whoami(token: string): Promise<{ ok: boolean; claims?: any; message?: string }> {
  const res = await fetch('/api/me', { headers: { Authorization: `Bearer ${token}` } });
  const data = await asJson(res);
  return { ok: res.ok && data.ok === true, claims: data.claims, message: data.message };
}

export async function pubkey(): Promise<string> {
  const res = await fetch('/api/pubkey');
  return res.ok ? res.text() : '';
}

/** Decode a JWT's header + payload for display (no verification). */
export function decodeJwt(token: string): { header?: any; payload?: any } {
  const parts = token.split('.');
  if (parts.length < 2) return {};
  const dec = (s: string) => {
    try {
      return JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
    } catch {
      return undefined;
    }
  };
  return { header: dec(parts[0]), payload: dec(parts[1]) };
}
