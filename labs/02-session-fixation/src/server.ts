// ZAP-LABS · Lab 02 — Session Fixation vulnerable target ("MailBox" webmail).
//
// A realistic React webmail client (Vite + React + Tailwind) on this Fastify JSON
// API. The vulnerability is unchanged and lives entirely server-side: the SPA is
// served from the same origin, and the URL-session sink still fires on the HTML
// navigations (GET / and GET /welcome) — exactly the requests the victim bot and
// any HTTP tool make. The attacker fixes a session token, gets the admin bot to
// authenticate on it, then rides that session to read the flag.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a
// secure reference with no bypass (unscored, "study the fix"):
//   low    — the app adopts ?SESSIONID= from the URL on ANY page; no regeneration
//            on login. Trivial fixation.
//   medium — URL session ids are only honoured on the overlooked /welcome sink;
//            still no regeneration. Find the sink.
//   high   — SESSIONID IS regenerated on login (naive fixation fails), BUT the
//            "remember me" token is minted from the pre-login (attacker-fixed)
//            session and is never rotated. Hijack via the persistent cookie.
//   impossible — regeneration + HttpOnly + SameSite=Strict + a RANDOM remember
//            token bound to the user. No fixable value → no flag.
//
// The built-in "admin bot" (POST /api/report) visits a submitted link and logs in
// (with "remember me"), simulating the victim. The flag is injected per instance
// via FLAG and returned by GET /api/session only to a session authenticated as the
// admin.

import path from 'path';
import crypto from 'crypto';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{session_fixation_local_dev}';
const COOKIE = 'SESSIONID';
const REMEMBER = 'RMEMBER';
const REGENERATES = SEC_LEVEL === 'high' || SEC_LEVEL === 'impossible';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

const ADMIN_USER = 'admin@corp.local';
const ADMIN_PASS = 'Adm1n!Sess#' + crypto.randomBytes(3).toString('hex');

// Server-side stores: session id -> {user}, and persistent remember token -> {user}.
const sessions = new Map<string, { user: string | null }>();
const rememberTokens = new Map<string, { user: string }>();

// Bound the stores so a scanner that generates a fresh session per cookie-less request
// (currentSid mints one each time) can't grow them unbounded against the 128 MB cap.
// Maps keep insertion order, so evicting `keys().next()` drops the oldest entry (FIFO).
const MAX_SESSIONS = 2000;
const MAX_REMEMBER = 2000;
function cap<K, V>(m: Map<K, V>, max: number): void {
  while (m.size > max) m.delete(m.keys().next().value as K);
}

const genSid = () => crypto.randomBytes(16).toString('hex');
const genToken = () => crypto.randomBytes(24).toString('hex');
const validSid = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9]{1,64}$/.test(s);

// May a URL-supplied SESSIONID be adopted for this request path? (the fixation sink)
function canAdoptFromUrl(path: string): boolean {
  if (SEC_LEVEL === 'low') return true;      // any page trusts the URL
  return path === '/welcome';                // medium/high/impossible: only the overlooked redirect
}

function currentSid(req: any, reply: any): string {
  const path = String(req.url || '/').split('?')[0];
  let sid = req.cookies?.[COOKIE];
  const urlSid = (req.query as any)?.SESSIONID;
  if (canAdoptFromUrl(path) && validSid(urlSid)) sid = urlSid; // fixation sink
  if (!validSid(sid)) sid = genSid();
  if (!sessions.has(sid)) { sessions.set(sid, { user: null }); cap(sessions, MAX_SESSIONS); }
  reply.setCookie(COOKIE, sid, { path: '/', httpOnly: SEC_LEVEL !== 'low', sameSite: 'lax' });
  return sid;
}

function isAuthed(req: any, sid: string): boolean {
  if (sessions.get(sid)?.user === ADMIN_USER) return true;
  const rtok = req.cookies?.[REMEMBER];
  return !!(rtok && rememberTokens.get(rtok)?.user === ADMIN_USER);
}

function extractCookie(setCookies: string[], name: string): string | null {
  for (const c of setCookies) {
    const m = new RegExp(`^${name}=([^;]+)`).exec(c);
    if (m) return m[1];
  }
  return null;
}

// The admin bot: visit the reported link (same-origin path only), then log in with
// "remember me" — exactly what a phished victim would do. It posts to /api/login.
async function adminVisit(pathQuery: string) {
  const base = `http://127.0.0.1:${PORT}`;
  try {
    const r1 = await fetch(base + pathQuery, { redirect: 'manual', headers: { 'user-agent': 'MailBox-AdminBot' } });
    const sid = extractCookie(r1.headers.getSetCookie?.() || [], COOKIE);
    await fetch(base + '/api/login', {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(sid ? { cookie: `${COOKIE}=${sid}` } : {}) },
      body: `username=${encodeURIComponent(ADMIN_USER)}&password=${encodeURIComponent(ADMIN_PASS)}&remember=on`,
    });
  } catch { /* bot best-effort */ }
}

function doLogin(req: any, reply: any): { ok: boolean; error?: string } {
  const preSid = currentSid(req, reply); // pre-login session (attacker-controllable via the sink)
  const body = (req.body || {}) as Record<string, string>;
  const remember = !!body.remember;
  if (body.username === ADMIN_USER && body.password === ADMIN_PASS) {
    if (REGENERATES) {
      // Secure primary session: regenerate on login so a fixed SESSIONID never authenticates.
      sessions.delete(preSid);
      const nsid = genSid();
      sessions.set(nsid, { user: ADMIN_USER });
      reply.setCookie(COOKIE, nsid, { path: '/', httpOnly: true, sameSite: SEC_LEVEL === 'impossible' ? 'strict' : 'lax' });
    } else {
      sessions.set(preSid, { user: ADMIN_USER }); // low/medium: no regeneration → fixation
    }
    if (remember) {
      // high: the remember token IS the pre-login (attacker-fixed) session id and
      // is never rotated → the residual fixation vector. impossible: a fresh random
      // token, so there is nothing to fix.
      const rtok = SEC_LEVEL === 'impossible' ? genToken() : preSid;
      rememberTokens.set(rtok, { user: ADMIN_USER });
      cap(rememberTokens, MAX_REMEMBER);
      reply.setCookie(REMEMBER, rtok, { path: '/', httpOnly: SEC_LEVEL !== 'low', sameSite: SEC_LEVEL === 'impossible' ? 'strict' : 'lax' });
    }
    return { ok: true };
  }
  return { ok: false, error: 'Invalid email or password.' };
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // login also accepts form bodies (the bot posts form-encoded)
  await app.register(cookie);
  // index:false so @fastify/static does NOT own `GET /` — our own `/` handler does,
  // because it must run currentSid (the URL-session sink) on that navigation.
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false, index: false });

  // ── SPA-serving HTML routes — these run currentSid so the URL-session sink still
  //    fires on real navigations (this IS the fixation entry point). ──
  app.get('/', async (req, reply) => {
    currentSid(req, reply);
    return reply.type('text/html').sendFile('index.html');
  });

  // Overlooked redirect that still trusts a URL session id (medium+ sink). Kept as a
  // 302 so the bot (redirect:manual) reads the Set-Cookie and a browser lands on /.
  app.get('/welcome', async (req, reply) => {
    currentSid(req, reply);
    return reply.redirect('/');
  });

  // ── JSON API ──
  // Session probe: sets/keeps SESSIONID (sink for low + any-path), reports auth +
  // the current token, and returns the flag only to an authenticated admin session.
  app.get('/api/session', async (req, reply) => {
    const sid = currentSid(req, reply);
    const authed = isAuthed(req, sid);
    return reply.send({
      ok: true,
      sid,
      authed,
      user: authed ? ADMIN_USER : null,
      flag: authed ? FLAG : null,
    });
  });

  // The vulnerable auth endpoint (JSON or form body; the admin bot posts form).
  app.post('/api/login', async (req, reply) => {
    const result = doLogin(req, reply);
    if (result.ok) return reply.send({ ok: true, user: ADMIN_USER });
    return reply.status(401).send({ ok: false, error: result.error });
  });

  // "Share a page with the admin" — the admin bot visits the link and logs in.
  app.post('/api/report', async (req, reply) => {
    const raw = String(((req.body || {}) as any).url || '');
    let pathQuery = '/';
    try { const u = new URL(raw, `http://127.0.0.1:${PORT}`); pathQuery = u.pathname + u.search; } catch { /* keep '/' */ }
    await adminVisit(pathQuery);
    return reply.send({ ok: true });
  });

  app.post('/api/logout', async (req, reply) => {
    const sid = req.cookies?.[COOKIE];
    const rtok = req.cookies?.[REMEMBER];
    if (sid) sessions.delete(sid);
    if (rtok) rememberTokens.delete(rtok);
    reply.clearCookie(COOKIE, { path: '/' });
    reply.clearCookie(REMEMBER, { path: '/' });
    return reply.send({ ok: true });
  });

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  // SPA fallback: any other non-API GET serves the React app (client-side routing).
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-02 session-fixation up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
