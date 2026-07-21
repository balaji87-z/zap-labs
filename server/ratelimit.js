// In-memory sliding-window rate limiter (no dependency). Keyed per caller; used to throttle
// flag brute-force on /submit (and reusable for other lifecycle routes). The control plane is
// a single process, so a Map is sufficient — if it is ever scaled horizontally, move this to a
// shared store (e.g. Redis / a Postgres RPC). Extracted from index.js for reuse + unit testing.
//
// `now` is injectable purely so tests can advance time deterministically; production uses Date.now.
function rateLimiter({ windowMs, max, now = Date.now }) {
  const hits = new Map(); // key -> number[] (timestamps within the current window)
  return function limiter(req, res, next) {
    const key = String(req.headers?.authorization || req.ip || 'anon').slice(0, 200);
    const t = now();
    const arr = (hits.get(key) || []).filter((ts) => t - ts < windowMs);
    if (arr.length >= max) {
      res.setHeader('Retry-After', Math.ceil(windowMs / 1000));
      return res.status(429).json({ ok: false, error: 'Too many attempts — slow down' });
    }
    arr.push(t);
    hits.set(key, arr);
    // Opportunistic GC so a flood of distinct keys can't grow the map without bound.
    if (hits.size > 5000) for (const [k, v] of hits) if (v.every((ts) => t - ts >= windowMs)) hits.delete(k);
    return next();
  };
}

module.exports = { rateLimiter };
