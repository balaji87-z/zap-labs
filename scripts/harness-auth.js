// Shared harness auth: one signin per 15-minute window, cached to disk.
// The studio's auth limiter is 10 attempts / 15 min (server/studio-auth.js:91)
// — every harness signing in fresh burns it in a battery, and then every
// request silently 401s and looks like data loss (P13 debug 2026-10-09).
// Reuse the token until it stops authenticating, then refresh exactly once.
const http = require('http');
const fs = require('fs');
const path = require('path');

const STUDIO = 'studio.zaplabs.me';
const CACHE = path.join('/tmp/opencode', 'studio-harness-token.json');
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => {
    let b = '';
    res.on('data', (c) => { b += c; });
    res.on('end', () => resolve({
      status: res.statusCode,
      headers: res.headers,
      json: () => { try { return JSON.parse(b); } catch { return null; } },
    }));
  });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

/** A session cookie that still authenticates, or a fresh one. Throws on 429. */
async function token() {
  // 1 ▸ reuse a cached token if it still authenticates
  try {
    const cached = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (cached && cached.token && Date.now() - (cached.at || 0) < 12 * 60_000) {
      const me = await req('GET', '/api/studio/auth/me', null, `${COOKIE}=${cached.token}`);
      if (me.status === 200 && me.json()?.ok) return cached.token;
    }
  } catch { /* no cache yet, or expired */ }
  // 2 ▸ signin (this is the call the limiter counts — once per window)
  const si = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  if (si.status === 429) throw new Error('auth rate-limited — wait 15 min or reduce harness signins');
  const tok = (((si.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  if (!tok) throw new Error(`signin failed (${si.status})`);
  try { fs.mkdirSync('/tmp/opencode', { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify({ token: tok, at: Date.now() })); } catch { /* cache is best-effort */ }
  return tok;
}

module.exports = { token, req, COOKIE, STUDIO };
