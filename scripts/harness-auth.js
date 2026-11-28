// The one place the live-server harnesses get their account and their server.
//
// A live harness signs in to a running Studio server with a real account. It
// reads both from the environment and from nowhere else:
//   STUDIO_E2E_EMAIL     the account's email
//   STUDIO_E2E_PASSWORD  its password
//   STUDIO_E2E_BASE      where the server listens (default http://studio.zaplabs.me:3000)
// The server is expected on this machine: requests go to 127.0.0.1 on the
// port of STUDIO_E2E_BASE with its host name as the Host header, and the
// browser is told to resolve that name to 127.0.0.1.
//
//   const { account, token, req, BASE, STUDIO, PORT, COOKIE } = require('./harness-auth');
//   const { email, password } = account();   // exits with one line when unset
//   const key = setting('STUDIO_SUPABASE_SERVICE_KEY');   // environment, then the repo's .env
//   const cookie = `${COOKIE}=${await token()}`;
//
// token() signs in once per 15-minute window and caches the session on disk.
// The Studio's auth limiter allows 10 sign-ins per 15 minutes
// (server/studio-auth.js): a battery of harnesses each signing in fresh burns
// it, and then every request 401s and looks like data loss.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = (process.env.STUDIO_E2E_BASE || 'http://studio.zaplabs.me:3000').replace(/\/+$/, '');
const at = new URL(BASE);
const STUDIO = at.hostname;
const PORT = Number(at.port) || (at.protocol === 'https:' ? 443 : 80);
const CACHE = path.join(os.tmpdir(), 'studio-harness-token.json');
const COOKIE = 'studio_session';

/** The account to sign in as. Exits when the environment does not name one. */
function account() {
  const email = process.env.STUDIO_E2E_EMAIL;
  const password = process.env.STUDIO_E2E_PASSWORD;
  if (!email || !password) {
    console.error('This harness needs a live Studio server and an account: set STUDIO_E2E_EMAIL and STUDIO_E2E_PASSWORD (see scripts/README.md).');
    process.exit(2);
  }
  return { email, password };
}

/** A server setting (a Supabase URL or key): the environment first, then the
 *  repo's .env, the file the server itself reads. Exits when it is in neither. */
function setting(name) {
  let value = process.env[name];
  if (!value) {
    try {
      for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && m[1] === name) value = m[2].replace(/^["']|["']$/g, '');
      }
    } catch { /* no .env */ }
  }
  if (!value) {
    console.error(`This harness needs ${name}: set it in the environment or in the repo's .env (see scripts/README.md).`);
    process.exit(2);
  }
  return value;
}

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: PORT, path: p, method,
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
  const { email, password } = account();
  // Reuse a cached token while it still authenticates, for this account on this server.
  try {
    const cached = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (cached && cached.token && cached.email === email && cached.base === BASE && Date.now() - (cached.at || 0) < 12 * 60_000) {
      const me = await req('GET', '/api/studio/auth/me', null, `${COOKIE}=${cached.token}`);
      if (me.status === 200 && me.json()?.ok) return cached.token;
    }
  } catch { /* no cache yet, or expired */ }
  // Sign in: the call the limiter counts, once per window.
  const si = await req('POST', '/api/studio/auth/signin', { email, password });
  if (si.status === 429) throw new Error('auth rate-limited — wait 15 min or reduce harness signins');
  const tok = (((si.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  if (!tok) throw new Error(`signin failed (${si.status})`);
  try { fs.writeFileSync(CACHE, JSON.stringify({ token: tok, email, base: BASE, at: Date.now() }), { mode: 0o600 }); } catch { /* the cache is best-effort */ }
  return tok;
}

module.exports = { account, setting, token, req, BASE, STUDIO, PORT, COOKIE };
