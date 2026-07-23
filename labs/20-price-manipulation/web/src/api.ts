// Thin client over the Cartflow Fastify JSON API. Same origin in production (Fastify serves this
// SPA); proxied to :3000 during `vite dev`.

export interface User {
  id: string;
  name: string;
  username: string;
}

export interface Item {
  id: string;
  name: string;
  price: number;
  blurb: string;
  premium: boolean;
}

export interface WalletState {
  credits: number;
  owned: string[];
  redeemed: string[];
}

/** Surfaces the HTTP status + parsed body — so the UI can show it like a proxy would. */
export interface ApiResult {
  ok: boolean;
  status: number;
  data: any;
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

async function post(path: string, body: unknown): Promise<ApiResult> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body ?? {}),
  });
  return { ok: res.ok, status: res.status, data: await asJson(res) };
}

export async function me(): Promise<User | null> {
  const res = await fetch('/api/me', { credentials: 'same-origin' });
  if (!res.ok) return null;
  return (await asJson(res)).user ?? null;
}

export async function login(username: string, password: string): Promise<{ ok: boolean; user?: User; message?: string }> {
  const r = await post('/api/login', { username, password });
  return { ok: r.ok && r.data.ok !== false, user: r.data.user, message: r.data.message };
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
}

export async function getCatalog(): Promise<Item[]> {
  const res = await fetch('/api/catalog', { credentials: 'same-origin' });
  return (await asJson(res)).items ?? [];
}

export async function getWallet(): Promise<WalletState | null> {
  const res = await fetch('/api/wallet', { credentials: 'same-origin' });
  if (!res.ok) return null;
  const d = await asJson(res);
  return { credits: d.credits ?? 0, owned: d.owned ?? [], redeemed: d.redeemed ?? [] };
}

/** Redeem the single-use promo. Returns the raw result so the UI can fire many of these at once. */
export function redeem(code: string): Promise<ApiResult> {
  return post('/api/redeem', { code });
}

/**
 * Check out an order. `body` is passed through verbatim so the UI can add attacker-controlled fields
 * (unitPrice, discountPercent, coupon) — those are the business-logic sinks.
 */
export function checkout(body: Record<string, unknown>): Promise<ApiResult> {
  return post('/api/checkout', body);
}
