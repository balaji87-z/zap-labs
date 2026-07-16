// ZAP-LABS · Lab 01 — Credential Stuffing vulnerable target.
//
// A realistic "CorpPortal" SaaS: a Vite + React + Tailwind single-page app talking
// to this Fastify JSON API. The API is the real attack surface — every endpoint is
// scriptable with standard tooling (Burp, hydra, ffuf, curl). /api/login accepts
// BOTH JSON and form-encoded bodies so form-oriented tools work unchanged.
//
// One image, behaviors via SEC_LEVEL. low/medium/high are all solvable (a valid
// leaked credential logs in — the controls only slow automation):
//   low        — no anti-automation controls (stuffing just works)
//   medium     — rate limit 10/min per IP on /api/login
//   high       — rate limit + arithmetic CAPTCHA required after 5 failures per IP
//   impossible — MFA: even the correct leaked password can't reach the account
//                without a second factor the attacker doesn't have (unscored,
//                no flag — the secure reference that defeats credential stuffing).
//
// The flag is injected per instance via the FLAG env var and returned only to the
// authenticated victim via GET /api/me.

import path from 'path';
import crypto from 'crypto';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fstatic from '@fastify/static';
import { authenticate, VICTIM_EMAIL } from './users';
import { DUMP_TXT } from './dump';
import * as captcha from './captcha';

type SecLevel = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as SecLevel;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{cred_stuffing_local_dev}';
const CAPTCHA_AFTER = 5; // high: failures per IP before CAPTCHA kicks in
// Built SPA assets. Docker places them at /app/public; local `npm run build` copies
// web/dist -> ./public. Overridable for `npm run dev` against the Vite dev server.
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── Ephemeral in-memory session + failure tracking (fine for a throwaway box) ──
const sessions = new Map<string, { email: string }>(); // sid -> session
const failures = new Map<string, number>();             // ip  -> consecutive fails

// Bound the maps so a long-lived instance under an automated stuffing run (which
// mints a session per successful login) can't grow unbounded against the 128 MB cap.
// Maps keep insertion order, so evicting `keys().next()` drops the oldest entry (FIFO).
const MAX_SESSIONS = 2000;
const MAX_FAILURE_IPS = 2000;
function cap<K, V>(m: Map<K, V>, max: number): void {
  while (m.size > max) m.delete(m.keys().next().value as K);
}

const clientIp = (req: { ip: string }) => req.ip || 'unknown';
const captchaRequired = (ip: string) => SEC_LEVEL === 'high' && (failures.get(ip) || 0) >= CAPTCHA_AFTER;

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // accept application/x-www-form-urlencoded too
  await app.register(cookie);
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // Rate limiting: enabled for medium/high, scoped to /api/login via route config.
  if (SEC_LEVEL !== 'low') {
    await app.register(rateLimit, { global: false });
  }
  const loginRateConfig =
    SEC_LEVEL === 'low'
      ? {}
      : { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  // ── GET /dump.txt — the leaked breach combo list (served as-is) ──
  app.get('/dump.txt', async (_req, reply) => {
    reply.type('text/plain; charset=utf-8').send(DUMP_TXT);
  });

  // ── GET /api/captcha — tells the SPA whether a challenge is currently required ──
  app.get('/api/captcha', async (req, reply) => {
    if (captchaRequired(clientIp(req))) {
      const c = captcha.issue();
      return reply.send({ required: true, token: c.token, question: c.question });
    }
    return reply.send({ required: false });
  });

  // ── POST /api/login — the vulnerable auth endpoint (JSON or form body) ──
  app.post('/api/login', loginRateConfig, async (req, reply) => {
    const body = (req.body || {}) as Record<string, string>;
    const ip = clientIp(req);
    const email = String(body.email || '');
    const password = String(body.password || '');

    // high: enforce CAPTCHA once the failure threshold is crossed.
    if (captchaRequired(ip)) {
      if (!captcha.verify(body.captcha_token, body.captcha)) {
        const c = captcha.issue();
        return reply.status(400).send({
          ok: false,
          error: 'CAPTCHA required — solve the challenge to continue.',
          captcha: { token: c.token, question: c.question },
        });
      }
    }

    const user = authenticate(email, password);
    if (!user) {
      failures.set(ip, (failures.get(ip) || 0) + 1);
      cap(failures, MAX_FAILURE_IPS);
      const c = captchaRequired(ip) ? captcha.issue() : null;
      return reply.status(401).send({
        ok: false,
        error: 'Invalid email or password.',
        captcha: c ? { token: c.token, question: c.question } : null,
      });
    }

    // impossible: the password is correct, but MFA is required — the attacker has
    // no second factor, so a stuffed credential never reaches the account. No flag.
    if (SEC_LEVEL === 'impossible') {
      failures.delete(ip);
      return reply.status(401).send({
        ok: false,
        mfa: true,
        error: 'Password correct — but multi-factor authentication is required. A one-time code was sent to the account owner.',
      });
    }

    // Success — reset failure count, mint a session.
    failures.delete(ip);
    const sid = crypto.randomBytes(24).toString('hex');
    sessions.set(sid, { email: user.email });
    cap(sessions, MAX_SESSIONS);
    reply.setCookie('sid', sid, { httpOnly: true, sameSite: 'lax', path: '/' });
    return reply.send({ ok: true, user: { email: user.email, displayName: user.displayName } });
  });

  // ── GET /api/me — session probe; flag returned only to the authenticated victim ──
  app.get('/api/me', async (req, reply) => {
    const sid = req.cookies?.sid || '';
    const sess = sid ? sessions.get(sid) : undefined;
    if (!sess) return reply.status(401).send({ ok: false });
    const isVictim = sess.email.toLowerCase() === VICTIM_EMAIL.toLowerCase();
    const displayName = isVictim ? 'Jordan Reyes' : sess.email.split('@')[0];
    return reply.send({
      ok: true,
      email: sess.email,
      displayName,
      // Only the victim account holds the flag; decoys log in but see nothing.
      flag: isVictim ? FLAG : null,
    });
  });

  // ── POST /api/logout ──
  app.post('/api/logout', async (req, reply) => {
    const sid = req.cookies?.sid || '';
    if (sid) sessions.delete(sid);
    reply.clearCookie('sid', { path: '/' });
    return reply.send({ ok: true });
  });

  // ── GET /healthz — liveness for manager/Traefik ──
  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  // ── SPA fallback: any non-API GET serves the React app (client-side routing) ──
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-01 credential-stuffing up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
