// ZAP-LABS · Lab 18 — SSRF / Internal Service Discovery ("Linkpeek" URL preview).
//
// Linkpeek fetches a URL you give it and shows the response — a "link preview" / webhook tester.
// The fetch happens SERVER-SIDE, so you can make the server request things YOU can't reach: an
// internal service the container runs on 127.0.0.1:8081 (and [::1]:8081) that is NOT published to
// the host. Its /admin/keys endpoint holds the flag. Point the fetcher inward to read it — that's
// Server-Side Request Forgery (SSRF).
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference:
//   low    — no validation → `http://127.0.0.1:8081/admin/keys`.
//   medium — blocks the STRINGS `127.0.0.1` / `localhost` in the raw URL → use another loopback form:
//            `http://0.0.0.0:8081/admin/keys` (0.0.0.0 routes to loopback on Linux).
//   high   — parses the URL and blocks IPv4 loopback/private/0.0.0.0 hostnames (WHATWG even normalises
//            127.1 / decimal / hex to 127.0.0.1, so those are caught) — but FORGETS IPv6 loopback:
//            `http://[::1]:8081/admin/keys`.
//   impossible — RESOLVES the hostname (dns.lookup) and rejects it if the resolved IP is loopback or
//            private (IPv4 and IPv6). Nothing internal is reachable. (Full fix also pins the request
//            to that IP to stop DNS rebinding — see SOLUTION.)
//
// The flag is injected per instance via FLAG. The container is `isolated`: the only thing reachable is
// the in-container internal service, which is the point.

import path from 'path';
import { lookup } from 'dns/promises';
import http from 'http';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{ssrf_internal_discovery_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');
const INTERNAL_PORT = Number(process.env.INTERNAL_PORT || 8081);

// ── The internal service. Bound to loopback only (127.0.0.1 + ::1), NOT published, so it's reachable
//    only from inside the container — i.e. only via SSRF through the public fetcher. ──
function startInternalService() {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = (req.url || '/').split('?')[0];
    res.setHeader('content-type', 'text/plain');
    if (url === '/status') return res.end('ok\n');
    if (url === '/admin/keys') return res.end(`service-token=${FLAG}\n`);
    // Registry banner — reachable once you SSRF in; reveals the paths and that it also binds IPv6.
    return res.end(
      'internal service registry (metadata)\n' +
      'binds: 127.0.0.1 and ::1 on this port — not exposed to the internet\n' +
      'endpoints:\n  /status       liveness\n  /admin/keys   service token (sensitive)\n',
    );
  };
  // Two listeners on the same port: one IPv4 loopback, one IPv6 loopback.
  http.createServer(handler).listen(INTERNAL_PORT, '127.0.0.1');
  const v6 = http.createServer(handler);
  v6.on('error', () => { /* some envs lack ::1; low/medium still work over IPv4 */ });
  v6.listen(INTERNAL_PORT, '::1');
}

// IPv4 loopback / private / 0.0.0.0 / link-local (the `high` check — note it forgets IPv6).
function isBlockedIpv4Host(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  return /^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0$|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
}
// Loopback/private for ANY resolved IP (the `impossible` check — IPv4 and IPv6).
function isInternalIp(ip: string): boolean {
  const a = ip.replace(/^::ffff:/i, ''); // unwrap IPv4-mapped IPv6
  if (a === '::1' || a === '::' || a === '0.0.0.0') return true;
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(a)) return true;
  if (/^(fc|fd|fe80)/i.test(a)) return true; // ULA + link-local IPv6
  return false;
}

type Guard = { ok: true } | { ok: false; message: string };
async function guard(level: Level, rawUrl: string): Promise<Guard> {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return { ok: false, message: 'Not a valid URL.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, message: 'Only http(s) URLs are allowed.' };

  switch (level) {
    case 'low':
      return { ok: true };
    case 'medium':
      // Naive: reject if the raw URL text mentions localhost / 127.0.0.1.
      if (/localhost|127\.0\.0\.1/i.test(rawUrl)) return { ok: false, message: 'Requests to localhost are blocked.' };
      return { ok: true };
    case 'high':
      // Parse and block loopback/private IPv4 hostnames (WHATWG normalises 127.1/decimal/hex too).
      if (isBlockedIpv4Host(u.hostname)) return { ok: false, message: 'Requests to internal/loopback addresses are blocked.' };
      return { ok: true };
    case 'impossible': {
      // Resolve the name and block if it points anywhere internal (IPv4 or IPv6).
      if (isBlockedIpv4Host(u.hostname)) return { ok: false, message: 'Blocked internal address.' };
      try {
        const { address } = await lookup(u.hostname);
        if (isInternalIp(address)) return { ok: false, message: 'Host resolves to an internal address — blocked.' };
      } catch { return { ok: false, message: 'Could not resolve host.' }; }
      return { ok: true };
    }
  }
}

// ── Sessions (in-memory; capped). Only the throwaway `demo` account is meant to be known. ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo User' },
  { id: 'u_odin', username: 'k.odin', password: randomBytes(9).toString('hex'), name: 'Kai Odin' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));
const sessions = new Map<string, string>();
const MAX_SESSIONS = 2000;
function cap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

async function main() {
  startInternalService();

  const app = Fastify({ trustProxy: true, bodyLimit: 64 * 1024 });
  await app.register(cookie);
  await app.register(formbody);
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  const currentUser = (req: any): User | null => {
    const sid = req.cookies?.sid;
    if (!sid) return null;
    const uid = sessions.get(sid);
    return uid ? userById.get(uid) ?? null : null;
  };

  app.post('/api/login', async (req, reply) => {
    const b = (req.body || {}) as any;
    const u = USERS.find((x) => x.username === String(b.username ?? '').trim() && x.password === String(b.password ?? ''));
    if (!u) return reply.status(401).send({ ok: false, message: 'Invalid username or password.' });
    const sid = randomBytes(18).toString('hex');
    sessions.set(sid, u.id);
    cap(sessions, MAX_SESSIONS);
    reply.setCookie('sid', sid, { path: '/', httpOnly: true, sameSite: 'lax' });
    return { ok: true, user: { id: u.id, name: u.name, username: u.username } };
  });

  app.post('/api/logout', async (req, reply) => {
    const sid = req.cookies?.sid;
    if (sid) sessions.delete(sid);
    reply.clearCookie('sid', { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Not signed in.' });
    return { ok: true, user: { id: u.id, name: u.name, username: u.username } };
  });

  // ── The SSRF sink: fetch a user-supplied URL server-side and return the response. ──
  app.post('/api/fetch', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to preview links.' });
    const url = String((req.body as any)?.url ?? '').trim().slice(0, 2048);
    if (!url) return reply.status(400).send({ ok: false, message: 'Provide a URL.' });

    const g = await guard(SEC_LEVEL, url);
    if (!g.ok) return reply.status(403).send({ ok: false, blocked: true, url, message: g.message });

    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
      const body = (await res.text()).slice(0, 4096);
      return { ok: true, url, status: res.status, body };
    } catch (e: any) {
      return { ok: true, url, status: 0, body: `(request failed: ${e?.cause?.code || e?.name || 'error'})` };
    }
  });

  // Recon breadcrumb: there's an internal service the fetcher can reach.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(
      'User-agent: *\n' +
      'Disallow: /api/fetch\n' +
      `# link previews are fetched server-side. an internal metadata service runs on port ${INTERNAL_PORT}\n` +
      '# (loopback only, not exposed). its /admin/keys holds a service token. keep it internal.\n',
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
  app.log.info(`lab-18 ssrf up on :${PORT} (SEC_LEVEL=${SEC_LEVEL}); internal service on :${INTERNAL_PORT}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
