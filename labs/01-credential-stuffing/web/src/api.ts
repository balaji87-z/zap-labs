// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`.

export interface CaptchaChallenge {
  token: string;
  question: string;
}

export interface Me {
  ok: true;
  email: string;
  displayName: string;
  flag: string | null;
}

export interface LoginResult {
  ok: boolean;
  error?: string;
  mfa?: boolean;
  captcha?: CaptchaChallenge | null;
  user?: { email: string; displayName: string };
}

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export async function fetchMe(): Promise<Me | null> {
  const res = await fetch('/api/me', { credentials: 'same-origin' });
  if (!res.ok) return null;
  return (await asJson(res)) as Me;
}

export async function fetchCaptcha(): Promise<CaptchaChallenge | null> {
  const res = await fetch('/api/captcha', { credentials: 'same-origin' });
  const data = await asJson(res);
  return data.required ? { token: data.token, question: data.question } : null;
}

export async function login(input: {
  email: string;
  password: string;
  captcha?: string;
  captcha_token?: string;
}): Promise<LoginResult> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(input),
  });
  const data = (await asJson(res)) as LoginResult;
  return { ...data, ok: res.ok && data.ok !== false };
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
}
