// Thin client over the vulnerable Fastify JSON API. Same origin in production
// (Fastify serves this SPA); proxied to :3000 during `vite dev`.
//
// Blind SQLi has no data channel, so this client surfaces the *side channels*
// instead: the HTTP status, the round-trip time, and the raw body. Those are the
// oracles an attacker reads — the UI makes them visible so you can watch a boolean
// flip, an error fire, or a delay appear as you tune a payload.

export interface TrackResult {
  ok: boolean;
  found?: boolean;
  status?: string;
  hub?: string;
  message?: string;
  // Side-channel telemetry (added client-side, not from the server body).
  httpStatus: number;
  elapsedMs: number;
  raw: string;
}

export async function track(code: string): Promise<TrackResult> {
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`/api/track?code=${encodeURIComponent(code)}`, {
      credentials: 'same-origin',
    });
  } catch (e) {
    return { ok: false, httpStatus: 0, elapsedMs: performance.now() - t0, raw: String(e) };
  }
  const elapsedMs = performance.now() - t0;
  const raw = await res.text();
  let data: any = {};
  try {
    data = JSON.parse(raw);
  } catch {
    /* non-JSON (e.g. a 500 error page) — leave data empty, raw still shown */
  }
  return {
    ok: res.ok && data.ok !== false,
    found: data.found,
    status: data.status,
    hub: data.hub,
    message: data.message,
    httpStatus: res.status,
    elapsedMs,
    raw,
  };
}
