// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`. Add your lab's
// real calls here.

async function asJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/** Example call — replace with the real lab endpoints. */
export async function fetchExample(solved: boolean): Promise<{ ok: boolean; flag: string | null }> {
  const res = await fetch(`/api/example?solved=${solved ? '1' : '0'}`, { credentials: 'same-origin' });
  const data = await asJson(res);
  return { ok: res.ok && data.ok !== false, flag: data.flag ?? null };
}
