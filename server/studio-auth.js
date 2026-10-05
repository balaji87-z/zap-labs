// P5a — the studio subdomain's OWN auth surface. The studio product is
// self-contained: its own sign-in page (/login), its own dedicated Supabase
// project (STUDIO_SUPABASE_*), and routes mounted at /api/studio/auth/* with a
// HOST-ONLY `studio_session` cookie. The security range's /api/auth/* routes
// and zaplabs_session cookie stay byte-identical — zero blast radius.
//
// Routes (all under /api/studio/auth, registered before the hardware alias):
//   POST /signin   email+password → server-side grant → cookie (the client
//                  never touches Supabase; keys stay server-side)
//   POST /signup   email+password(+Turnstile when configured) → session now,
//                  or { needsConfirmation:true } when email-confirmation is on
//   POST /magic    email → Supabase OTP link (redirect → /callback); generic
//                  success so accounts can't be enumerated; 3/15min per IP
//   GET  /callback Supabase lands here (?token_hash=…&type=… ) → verify →
//                  cookie → 302 /app; errors → 302 /login?error=…
//   GET  /me       session boot for the SPA (cookie or Bearer)
//   POST /logout   best-effort revoke + cookie clear
//
// The resolver doubles as the /app gate check in the studio middleware.
'use strict';

const express = require('express');
const { rateLimiter } = require('./ratelimit');
const {
  parseCookies, encodeSessionValue, isSecureRequest, REMEMBER_MAX_AGE,
  readSessionCookie, bearerOrSessionToken,
} = require('./session');

const STUDIO_COOKIE = 'studio_session';

// ── Host-only cookie kit (same base64url token envelope as session.js; only
//    the name differs and no parent Domain — the studio never leaks to or
//    shadows the range's shared cookie) ────────────────────────────────────────
function readStudioSession(req) {
  try {
    const raw = parseCookies(req)[STUDIO_COOKIE];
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
function studioBearerToken(req) {
  const h = req.headers?.authorization || '';
  if (h.startsWith('Bearer ') && h.slice(7).trim()) return h.slice(7).trim();
  const sess = readStudioSession(req);
  return sess ? sess.access_token : '';
}
function studioCookieHeader(req, sess, remember) {
  const val = encodeSessionValue({ ...sess, remember: remember ? 1 : 0 });
  // Secure only over HTTPS: plain-http localhost would get the cookie rejected.
  const secure = isSecureRequest(req) ? '; Secure' : '';
  const maxAge = remember ? `; Max-Age=${REMEMBER_MAX_AGE}` : '';
  return `${STUDIO_COOKIE}=${val}; Path=/; HttpOnly; SameSite=Lax${maxAge}${secure}`;
}
function clearStudioCookieHeader() {
  return `${STUDIO_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// Same-origin redirect target for Supabase OTP/OAuth links (per-request host).
function callbackUrl(req) {
  const proto = isSecureRequest(req) ? 'https' : 'http';
  return `${proto}://${req.headers?.host || 'studio.zaplabs.me'}/api/studio/auth/callback`;
}

// Generic auth errors — never echo whether an email exists.
const GENERIC_BAD = 'Invalid email or password.';

async function verifyTurnstile(token, secret) {
  if (!token || !secret) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }),
    });
    return ((await r.json()) || {}).success === true;
  } catch {
    return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

module.exports = function makeStudioAuth({ SUPABASE_URL, SERVICE_KEY, CONFIGURED, TURNSTILE_SECRET = '', TURNSTILE_SITEKEY = '' } = {}) {
  const authLimiter = rateLimiter({ windowMs: 15 * 60_000, max: 10 });
  const magicLimiter = rateLimiter({ windowMs: 15 * 60_000, max: 3 });
  // Turnstile is required on signup ONLY when both halves are configured —
  // a secret without a sitekey can't render the widget and would lock
  // sign-up out entirely.
  const CAPTCHA_REQUIRED = !!TURNSTILE_SECRET && !!TURNSTILE_SITEKEY;

  // Resolve a request to a user id via the STUDIO cookie/bearer (mirrors
  // lab-manager/auth.js but reads the studio cookie). Used by the routes below
  // AND by the studio middleware's /app gate.
  async function resolveStudioUserId(req, { allowDev = false } = {}) {
    const token = studioBearerToken(req);
    if (CONFIGURED && token) {
      try {
        const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
          headers: { Authorization: `Bearer ${token}`, apikey: SERVICE_KEY },
        });
        if (u.ok) {
          const id = (await u.json()).id;
          if (id) return id;
        }
      } catch { /* fall through */ }
    }
    if (allowDev && !CONFIGURED) {
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update(token || 'local-dev').digest('hex');
      return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-${((parseInt(hash[16], 16) & 3) | 8).toString(16)}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    }
    return null;
  }

  const router = express.Router();

  // ── POST /signin — server-side password grant ─────────────────────────────
  router.post('/signin', authLimiter, async (req, res) => {
    if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
    const { email, password, remember } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email) ||
        typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ ok: false, error: 'Enter a valid email and password.' });
    }
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SERVICE_KEY },
        body: JSON.stringify({ email, password }),
      });
      if (!r.ok) return res.status(401).json({ ok: false, error: GENERIC_BAD });
      const j = await r.json();
      if (!j || typeof j.access_token !== 'string' || typeof j.refresh_token !== 'string') {
        return res.status(401).json({ ok: false, error: GENERIC_BAD });
      }
      res.append('Set-Cookie', studioCookieHeader(req, { access_token: j.access_token, refresh_token: j.refresh_token }, remember !== false));
      return res.json({ ok: true });
    } catch {
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
  });

  // ── POST /signup — creates the account; email-confirmation decides session ─
  router.post('/signup', authLimiter, async (req, res) => {
    if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
    const { email, password, captchaToken } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email) ||
        typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ ok: false, error: 'Use a valid email and a password of at least 8 characters.' });
    }
    if (CAPTCHA_REQUIRED) {
      const ok = await verifyTurnstile(captchaToken, TURNSTILE_SECRET);
      if (!ok) return res.status(400).json({ ok: false, error: 'CAPTCHA verification failed.' });
    }
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SERVICE_KEY },
        body: JSON.stringify({ email, password }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 422 || /already|registered|exists/i.test(j.msg || j.error_description || '')) {
          return res.status(409).json({ ok: false, error: 'An account with this email already exists — sign in instead.' });
        }
        if (r.status === 400 && /rate|limit/i.test(j.msg || j.error_description || '')) {
          return res.status(429).json({ ok: false, error: 'Too many attempts — try again in a few minutes.' });
        }
        return res.status(400).json({ ok: false, error: j.error_description || j.msg || 'Could not create the account.' });
      }
      // Email confirmation ON → no session yet; the UI shows "check your email".
      if (!j.session || typeof j.access_token !== 'string') {
        return res.json({ ok: true, needsConfirmation: true });
      }
      res.append('Set-Cookie', studioCookieHeader(req, { access_token: j.access_token, refresh_token: j.refresh_token || '' }, false));
      return res.json({ ok: true });
    } catch {
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
  });

  // ── POST /magic — email OTP link, generic success (no enumeration) ─────────
  router.post('/magic', magicLimiter, async (req, res) => {
    if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
    const { email } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) {
      return res.status(400).json({ ok: false, error: 'Enter a valid email.' });
    }
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SERVICE_KEY },
        // gotrue only honors redirect_to as a TOP-LEVEL field — verified live
        // with admin/generate_link variants. The nested options form is kept
        // as a harmless fallback for any future client-shape change.
        body: JSON.stringify({ email, create_user: true, redirect_to: callbackUrl(req), options: { email_redirect_to: callbackUrl(req) } }),
      });
      if (!r.ok && r.status !== 429) {
        // Even on upstream rejection answer success-shaped: enumeration-safe.
        return res.json({ ok: true, sent: true });
      }
      if (r.status === 429) return res.status(429).json({ ok: false, error: 'Too many emails — try again in a few minutes.' });
      return res.json({ ok: true, sent: true });
    } catch {
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
  });

  // ── POST /session — establish a cookie from client-held tokens ─────────────
  // The magic-link/OAuth flows hand the browser tokens in the URL fragment; the
  // shim (see /callback) POSTs them here — validate before storing (only
  // genuinely-issued tokens become a cookie), exactly like /api/auth/session.
  router.post('/session', authLimiter, async (req, res) => {
    if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
    const { access_token, refresh_token, remember } = req.body || {};
    if (typeof access_token !== 'string' || !access_token ||
        typeof refresh_token !== 'string' || !refresh_token) {
      return res.status(400).json({ ok: false, error: 'Missing tokens.' });
    }
    if (access_token.length > 8192 || refresh_token.length > 4096) {
      return res.status(400).json({ ok: false, error: 'Tokens too large.' });
    }
    try {
      const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { Authorization: `Bearer ${access_token}`, apikey: SERVICE_KEY },
      });
      if (!u.ok) return res.status(401).json({ ok: false, error: 'Invalid session.' });
      await u.json();
      res.append('Set-Cookie', studioCookieHeader(req, { access_token, refresh_token }, remember !== false));
      return res.json({ ok: true });
    } catch {
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
  });

  // ── GET /callback — Supabase OTP/OAuth landing: verify → cookie → /app ─────
  // Supabase's default email template redirects with the session in the URL
  // FRAGMENT (#access_token=…), which servers never receive — when no
  // token_hash/code query params are present, serve a tiny shim that reads the
  // fragment client-side and POSTs the tokens to /session for validation.
  const CALLABCK_SHIM = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Signing you in…</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FBF7F2;color:#1C1815;font-family:system-ui,sans-serif}p{margin:0;font-size:15px}</style>
</head><body><p>Signing you in…</p>
<script>
(async () => {
  try {
    const p = new URLSearchParams(location.hash.slice(1));
    const at = p.get('access_token');
    const rt = p.get('refresh_token');
    if (!at || !rt) { location.replace('/login?error=' + encodeURIComponent('That sign-in link is invalid or expired — request a new one.')); return; }
    const r = await fetch('/api/studio/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: at, refresh_token: rt, remember: true }),
    });
    const j = await r.json().catch(() => ({}));
    location.replace(r.ok && j.ok ? '/app' : '/login?error=' + encodeURIComponent(j.error || 'Sign-in failed — request a new link.'));
  } catch {
    location.replace('/login?error=' + encodeURIComponent('Network error — try again.'));
  }
})();
<\/script></body></html>`;

  router.get('/callback', async (req, res) => {
    if (!CONFIGURED) return res.redirect(302, '/login?error=' + encodeURIComponent('Auth is not configured.'));
    const { token_hash: tokenHash, type = 'email', code } = req.query;
    if (!tokenHash && !code) {
      // Implicit-flow fragment landing — hand off to the client-side shim.
      res.type('text/html; charset=utf-8').send(CALLABCK_SHIM);
      return;
    }
    try {
      let session = null;
      if (tokenHash && typeof tokenHash === 'string') {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SERVICE_KEY },
          body: JSON.stringify({ type, token: tokenHash }),
        });
        if (r.ok) session = await r.json();
      } else if (code && typeof code === 'string') {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SERVICE_KEY },
          body: JSON.stringify({ auth_code: code }),
        });
        if (r.ok) session = await r.json();
      }
      if (!session || typeof session.access_token !== 'string' || typeof session.refresh_token !== 'string') {
        return res.redirect(302, '/login?error=' + encodeURIComponent('That sign-in link has expired — request a new one.'));
      }
      res.append('Set-Cookie', studioCookieHeader(req, { access_token: session.access_token, refresh_token: session.refresh_token }, true));
      return res.redirect(302, '/app');
    } catch {
      return res.redirect(302, '/login?error=' + encodeURIComponent('Sign-in failed — try again.'));
    }
  });

  // ── GET /me — session boot for the SPA ─────────────────────────────────────
  router.get('/me', async (req, res) => {
    if (!CONFIGURED) return res.json({ ok: true, authenticated: false });
    const userId = await resolveStudioUserId(req, { allowDev: false });
    if (!userId) return res.json({ ok: true, authenticated: false });
    try {
      const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { Authorization: `Bearer ${studioBearerToken(req)}`, apikey: SERVICE_KEY },
      });
      if (!u.ok) return res.json({ ok: true, authenticated: false });
      const j = await u.json();
      return res.json({
        ok: true,
        authenticated: true,
        user: { id: j.id || userId, email: j.email || null, username: j.user_metadata?.username || null },
      });
    } catch {
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
  });

  // ── POST /logout — best-effort revoke + cookie clear ────────────────────────
  router.post('/logout', async (req, res) => {
    const sess = readStudioSession(req);
    if (CONFIGURED && sess) {
      try {
        await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${sess.access_token}`, apikey: SERVICE_KEY },
        });
      } catch { /* best-effort — cookie clear below ends the session regardless */ }
    }
    res.append('Set-Cookie', clearStudioCookieHeader());
    return res.json({ ok: true });
  });

  return { router, resolveStudioUserId, cookieName: STUDIO_COOKIE, readSession: readStudioSession, bearerToken: studioBearerToken, cookieHeader: studioCookieHeader, clearHeader: clearStudioCookieHeader };
};

module.exports.STUDIO_COOKIE = STUDIO_COOKIE;
