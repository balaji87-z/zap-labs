// Thin client over the Pulsecheck Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface MonitorResult {
  ok: boolean;
  status: number;
  data?: any;
}

export interface Beacon {
  data: string;
  at: number;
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

/**
 * Schedule a (blind) reachability check. The host goes in a JSON body, so shell metacharacters need
 * no URL-encoding — type the raw payload. The response never contains the command output (blind);
 * you only learn that it ran and how long it took (the timing side channel).
 */
export async function scheduleMonitor(host: string): Promise<MonitorResult> {
  const res = await fetch('/api/monitor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ host }),
  });
  const data = await asJson(res);
  return { ok: res.ok, status: res.status, data };
}

/** Poll the out-of-band collector — beacons an injected command sent land here (the exfil channel). */
export async function getCollected(): Promise<Beacon[]> {
  const res = await fetch('/api/collected', { credentials: 'same-origin' });
  const data = await asJson(res);
  return Array.isArray(data.beacons) ? data.beacons : [];
}
