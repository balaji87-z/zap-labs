// ZAP-LABS · Lab 19 — JWT Authentication Bypass ("Keyhole" admin console).
//
// Keyhole issues a JWT on login (Bearer token) that carries your username + role. `/api/admin/flag`
// returns the flag only for role=admin. The `demo` account is a plain user — forge an admin token by
// abusing how the server VERIFIES the JWT. JWT signing/verification is implemented by hand with
// node:crypto (no library) so each tier can demonstrate a specific real-world flaw.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference:
//   low    — accepts `alg:none`: an UNSIGNED token is trusted. Forge `{alg:none}` + `{role:admin}`.
//   medium — HS256 with a WEAK secret. Crack the secret from your own token (wordlist), then sign a
//            `{role:admin}` token with it.
//   high   — RS256/HS256 algorithm confusion: the verifier trusts the token's `alg`, and for HS256 it
//            uses the RSA PUBLIC key (exposed at /api/pubkey) as the HMAC secret. Sign an HS256
//            `{role:admin}` token using the public key as the secret.
//   impossible — pin RS256, verify with the public key, reject none/HS, check exp. No forgery works.
//
// The flag is injected per instance via FLAG. `isolated`, no DB, no bot.

import path from 'path';
import crypto from 'crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{jwt_auth_bypass_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// Signing material. HS_SECRET is strong (low doesn't rely on cracking it); WEAK_SECRET is the
// crackable one used at medium; the RSA keypair is used at high/impossible.
const HS_SECRET = randomBytes(32).toString('hex');
const WEAK_SECRET = 's3cr3t';                          // medium: guessable HMAC key (in common wordlists)
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }) as string;

// ── Hand-rolled JWT (base64url segments; HS256 via HMAC, RS256 via RSA-SHA256). ──
const b64urlJson = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const decodeSeg = (seg: string) => JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
const hmacSign = (input: string, secret: string) => crypto.createHmac('sha256', secret).update(input).digest('base64url');
function eqConst(a: string, b: string): boolean {
  const ab = Buffer.from(a); const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
function rsaSign(input: string) {
  return crypto.createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url');
}
function rsaVerify(input: string, sig: string): boolean {
  try { return crypto.createVerify('RSA-SHA256').update(input).verify(PUBLIC_PEM, Buffer.from(sig, 'base64url')); }
  catch { return false; }
}

interface Claims { sub: string; role: string; iat: number; exp: number; }
function issue(level: Level, user: { username: string; role: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: Claims = { sub: user.username, role: user.role, iat: now, exp: now + 3600 };
  if (level === 'low' || level === 'medium') {
    const header = { alg: 'HS256', typ: 'JWT' };
    const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
    const secret = level === 'low' ? HS_SECRET : WEAK_SECRET;
    return `${input}.${hmacSign(input, secret)}`;
  }
  // high / impossible: RS256
  const header = { alg: 'RS256', typ: 'JWT' };
  const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
  return `${input}.${rsaSign(input)}`;
}

type Verified = { ok: true; claims: Claims } | { ok: false };
function verify(level: Level, token: string): Verified {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false };
  const [h64, p64, s64] = parts;
  let header: any, claims: Claims;
  try { header = decodeSeg(h64); claims = decodeSeg(p64); } catch { return { ok: false }; }
  const input = `${h64}.${p64}`;

  switch (level) {
    case 'low':
      // BUG: trusts alg=none (no signature). Also accepts a valid HS256.
      if (header.alg === 'none') return { ok: true, claims };
      if (header.alg === 'HS256' && eqConst(s64, hmacSign(input, HS_SECRET))) return { ok: true, claims };
      return { ok: false };
    case 'medium':
      // HS256 only — but with a WEAK secret (crackable).
      if (header.alg === 'HS256' && eqConst(s64, hmacSign(input, WEAK_SECRET))) return { ok: true, claims };
      return { ok: false };
    case 'high':
      // BUG: algorithm chosen from the header. RS256 verifies with the public key (correct), but
      // HS256 is "verified" by HMAC-ing with the PUBLIC KEY — the classic confusion.
      if (header.alg === 'RS256' && rsaVerify(input, s64)) return { ok: true, claims };
      if (header.alg === 'HS256' && eqConst(s64, hmacSign(input, PUBLIC_PEM))) return { ok: true, claims };
      return { ok: false };
    case 'impossible':
      // Pin the algorithm to RS256, verify with the public key, reject the rest, check expiry.
      if (header.alg !== 'RS256') return { ok: false };
      if (!rsaVerify(input, s64)) return { ok: false };
      if (typeof claims.exp === 'number' && Math.floor(Date.now() / 1000) > claims.exp) return { ok: false };
      return { ok: true, claims };
  }
}

// ── Users. `demo` is a plain user; `s.root` is admin but its password is unknown. ──
interface User { id: string; username: string; password: string; role: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', role: 'user', name: 'Demo User' },
  { id: 'u_root', username: 's.root', password: randomBytes(9).toString('hex'), role: 'admin', name: 'System Root' },
];

async function main() {
  const app = Fastify({ trustProxy: true, bodyLimit: 64 * 1024 });
  await app.register(cookie);
  await app.register(formbody);
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  const bearer = (req: any): string => {
    const h = String(req.headers.authorization || '');
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  };

  app.post('/api/login', async (req, reply) => {
    const b = (req.body || {}) as any;
    const u = USERS.find((x) => x.username === String(b.username ?? '').trim() && x.password === String(b.password ?? ''));
    if (!u) return reply.status(401).send({ ok: false, message: 'Invalid username or password.' });
    const token = issue(SEC_LEVEL, u);
    return { ok: true, user: { username: u.username, name: u.name, role: u.role }, token };
  });

  // Who the presented token says you are (verified per tier). Handy for inspecting forgeries.
  app.get('/api/me', async (req, reply) => {
    const v = verify(SEC_LEVEL, bearer(req));
    if (!v.ok) return reply.status(401).send({ ok: false, message: 'Invalid or missing token.' });
    return { ok: true, claims: v.claims };
  });

  // The prize: admin-only. Verifies the presented token per tier and checks role.
  app.get('/api/admin/flag', async (req, reply) => {
    const v = verify(SEC_LEVEL, bearer(req));
    if (!v.ok) return reply.status(401).send({ ok: false, message: 'Invalid or missing token.' });
    if (v.claims.role !== 'admin') return reply.status(403).send({ ok: false, message: `Forbidden — role "${v.claims.role}" is not admin.` });
    return { ok: true, flag: FLAG };
  });

  // The RSA public key (as a real service would expose for RS256 verification). Fuels the high-tier
  // algorithm-confusion attack.
  app.get('/api/pubkey', async (_req, reply) => {
    reply.type('text/plain').send(PUBLIC_PEM);
  });

  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(
      'User-agent: *\n' +
      'Disallow: /api/admin/\n' +
      '# sessions are JWTs (Authorization: Bearer). the RS256 public key is at /api/pubkey.\n' +
      '# the flag is at /api/admin/flag for role=admin.\n',
    );
  });

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-19 jwt-auth-bypass up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
