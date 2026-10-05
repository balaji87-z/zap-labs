// Cookie-session helpers: stateless httpOnly session cookies holding the user's
// Supabase tokens. The server NEVER trusts claims inside the cookie — it only
// uses the tokens as bearer credentials toward Supabase (/auth/v1/user), exactly
// as it did with Authorization headers. Tampered tokens just fail validation.
//
// Why a cookie instead of localStorage: any XSS (this platform hosts
// deliberately vulnerable labs proxied same-origin) could exfiltrate persisted
// tokens. httpOnly cookies are invisible to JS; SameSite=Lax is the CSRF
// defense for our same-origin fetch POSTs.
const SESSION_COOKIE = 'zaplabs_session';
const REMEMBER_MAX_AGE = 2592000; // 30 days, matches "remember me" persistence

// Optional parent-domain SSO (ZapLabs Studio on studio.zaplabs.me): when
// COOKIE_DOMAIN is set (e.g. `.zaplabs.me`), session cookies are shared across
// the security range and the studio app so sign-in happens once. Host-only
// cookies remain the default with the env unset. Loosely validated — the value
// must look like a real dotted domain (so localhost dev, where Domain would be
// rejected and silently break logins, degrades to host-only instead).
const COOKIE_DOMAIN = (process.env.COOKIE_DOMAIN || '').trim();
const SAFE_DOMAIN = /^\.?[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+$/i.test(COOKIE_DOMAIN) ? COOKIE_DOMAIN : '';
const DOMAIN_PART = SAFE_DOMAIN ? `; Domain=${SAFE_DOMAIN}` : '';

function parseCookies(req) {
  const out = {};
  const raw = req.headers?.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = '';
    }
  }
  return out;
}

// Returns { access_token, refresh_token, remember } or null. Shape-checked;
// oversized values are rejected before any upstream call. `name` defaults to
// the shared range cookie; the studio subdomain passes its own cookie name.
function readSessionCookie(req, name = SESSION_COOKIE) {
  try {
    const raw = parseCookies(req)[name];
    if (!raw) return null;
    if (raw.length > 8192) return null;
    const s = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!s || typeof s.access_token !== 'string' || !s.access_token ||
        typeof s.refresh_token !== 'string' || !s.refresh_token) return null;
    if (s.access_token.length > 8192 || s.refresh_token.length > 4096) return null;
    return { access_token: s.access_token, refresh_token: s.refresh_token, remember: s.remember ? 1 : 0 };
  } catch {
    return null;
  }
}

// Bearer header wins when present AND non-empty; otherwise the cookie. Empty
// `Bearer ` (memory session cleared, cookie alive) must fall through.
function bearerOrSessionToken(req, name = SESSION_COOKIE) {
  const h = req.headers?.authorization || '';
  if (h.startsWith('Bearer ') && h.slice(7).trim()) return h.slice(7).trim();
  const sess = readSessionCookie(req, name);
  return sess ? sess.access_token : '';
}

function encodeSessionValue(sess) {
  return Buffer.from(JSON.stringify({
    access_token: sess.access_token,
    refresh_token: sess.refresh_token,
    remember: sess.remember ? 1 : 0,
  })).toString('base64url');
}

// Swap the session cookie in the LIVE request headers so downstream handlers
// in THIS request already see refreshed tokens (the response Set-Cookie covers
// later requests). base64url values never contain ';', so segment surgery is
// exact and other cookies pass through byte-identical.
function setRequestSessionValue(req, value, name = SESSION_COOKIE) {
  const raw = req.headers?.cookie || '';
  const seg = new RegExp(`${name}=[^;]*`);
  if (seg.test(raw)) {
    req.headers.cookie = raw.replace(new RegExp(`${name}=[^;]*`), `${name}=${value}`);
  } else {
    req.headers.cookie = raw ? `${raw}; ${name}=${value}` : `${name}=${value}`;
  }
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase();
  return proto.split(',').map((s) => s.trim()).includes('https');
}

function buildSessionCookie(req, sess, remember) {
  const val = encodeSessionValue({ ...sess, remember: remember ? 1 : 0 });
  // Secure only over HTTPS: emitting it over plain-http localhost would make
  // browsers reject the cookie and silently break local dev logins.
  const secure = isSecureRequest(req) ? '; Secure' : '';
  const maxAge = remember ? `; Max-Age=${REMEMBER_MAX_AGE}` : '';
  return `${SESSION_COOKIE}=${val}; Path=/; HttpOnly; SameSite=Lax${DOMAIN_PART}${maxAge}${secure}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${DOMAIN_PART}`;
}

// Multi-header variants: when a parent Domain is configured, the host-only
// cookie set BEFORE the change is a DIFFERENT cookie triple (name+domain+path)
// — the browser keeps both and sends both, and Cookie ordering is
// (longer path, earlier creation) first, so the stale host-only value can
// shadow a fresh domain-scoped session and look like a logout loop. Setting
// the domain cookie must therefore also expire the host-only twin (and logout
// must clear both variants).
function sessionCookieHeaders(req, sess, remember) {
  const primary = buildSessionCookie(req, sess, remember);
  if (!DOMAIN_PART) return [primary];
  return [primary, `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`];
}

function clearSessionCookieHeaders() {
  const primary = clearSessionCookie();
  if (!DOMAIN_PART) return [primary];
  return [primary, `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`];
}

// Expiry (seconds) of a JWT, unverified — used ONLY to decide whether a
// refresh attempt is worthwhile. Authenticity is always checked server-side
// via Supabase afterwards, so a forged exp can at most trigger a wasted call.
function jwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

module.exports = {
  SESSION_COOKIE,
  REMEMBER_MAX_AGE,
  parseCookies,
  isSecureRequest,
  readSessionCookie,
  bearerOrSessionToken,
  encodeSessionValue,
  setRequestSessionValue,
  buildSessionCookie,
  clearSessionCookie,
  sessionCookieHeaders,
  clearSessionCookieHeaders,
  jwtExp,
};
