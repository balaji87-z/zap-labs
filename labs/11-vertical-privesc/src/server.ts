// ZAP-LABS · Lab 11 — Vertical Privilege Escalation ("Meridian" operations console).
//
// Meridian is a team operations console. A normal *member* manages their own projects;
// an *admin* additionally manages the organisation and can read its secrets (SSO client
// secret, SMTP password, and the integration master key that carries the flag). You hold
// only the throwaway `demo` MEMBER account — you never learn an admin's password. The bug
// is **broken function-level authorization** (OWASP API #5): privileged, admin-only
// *functions* are reachable by a low-privileged user because the server fails to verify
// the caller's role. Where Lab 10 (IDOR) was about reaching another user's *objects*, this
// is about invoking an *action/endpoint* above your privilege level — vertical escalation.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure
// reference with no bypass (unscored, "study the fix"):
//   low    — the admin endpoints have NO role check at all. Any authenticated member can
//            call GET /api/admin/settings and read the org secrets. (Being logged in is
//            treated as being allowed to do everything — the classic missing check.)
//   medium — a role check exists, but it trusts a CLIENT-CONTROLLED value: the app sits
//            behind a "gateway" that forwards the caller's role in an `X-User-Role` header,
//            and the backend believes it. Send `X-User-Role: admin` and you're an admin.
//            (Never trust a role the client can set — authenticate the role server-side.)
//   high   — the role is finally checked against the SERVER SESSION on the admin routes,
//            so a member gets 403 … except a forgotten LEGACY endpoint,
//            GET /api/internal/settings, was never given the guard. It returns the same
//            secrets with no role check. (A denylist/gate you have to remember to add to
//            every route WILL be forgotten — one missed route is full escalation.)
//            The path is discoverable via /robots.txt.
//   impossible — a single server-side RBAC pre-handler guards EVERY privileged route
//            (/api/admin/* and /api/internal/*) off the session role. Forged headers and
//            legacy aliases all return 403. The lesson: enforce authorization centrally,
//            from the trusted session, on every privileged function.
//
// The flag is the org's integration master key, injected per instance via FLAG.

import path from 'path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{privesc_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── Seed data (in-memory; no DB needed — this is an authorization flaw, not injection) ──
interface User { id: string; username: string; password: string; name: string; role: 'member' | 'admin'; }
interface Project { id: number; ownerId: string; name: string; status: string; }

// Only the throwaway `demo` MEMBER account's credentials are meant to be known (they're
// shown on the login screen). You never learn an admin's password — vertical escalation
// grants admin *capability*, not admin *credentials*.
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Member', role: 'member' },
  { id: 'u_park', username: 'h.park', password: randomBytes(9).toString('hex'), name: 'Hana Park', role: 'member' },
  { id: 'u_costa', username: 'r.costa', password: randomBytes(9).toString('hex'), name: 'Rui Costa', role: 'member' },
  { id: 'u_harlow', username: 's.harlow', password: randomBytes(9).toString('hex'), name: 'Sam Harlow', role: 'admin' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));

const PROJECTS: Project[] = [
  { id: 1, ownerId: 'u_demo', name: 'Website relaunch', status: 'In progress' },
  { id: 2, ownerId: 'u_demo', name: 'Mobile onboarding', status: 'Review' },
  { id: 3, ownerId: 'u_park', name: 'Data warehouse', status: 'Blocked' },
  { id: 4, ownerId: 'u_costa', name: 'Billing migration', status: 'In progress' },
];

// The org's crown jewels — admin-only. `integrationMasterKey` carries the flag.
const ORG_SETTINGS = {
  orgName: 'Meridian Labs',
  plan: 'Enterprise',
  ssoClientSecret: 'sso_' + randomBytes(8).toString('hex'),
  smtpPassword: 'smtp_' + randomBytes(8).toString('hex'),
  integrationMasterKey: FLAG,
};

// ── Sessions (in-memory; capped so a long enumeration/bruteforce can't grow it unbounded) ──
const sessions = new Map<string, string>(); // sid -> userId
const MAX_SESSIONS = 2000;
function cap<K, V>(m: Map<K, V>, max: number) {
  while (m.size > max) m.delete(m.keys().next().value as K);
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(cookie);
  await app.register(formbody); // accept form posts too (curl -d / Burp)
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // Resolve the logged-in user from the session cookie (null if not authenticated).
  const currentUser = (req: any): User | null => {
    const sid = req.cookies?.sid;
    if (!sid) return null;
    const uid = sessions.get(sid);
    return uid ? userById.get(uid) ?? null : null;
  };

  // ── Function-level authorization decision for a privileged route. Returns an HTTP
  //    status: 200 = allowed, 401 = not signed in, 403 = signed in but not permitted.
  //    `routeGuarded` marks routes that carry the tier's role check; the high-tier
  //    "forgotten" legacy route passes routeGuarded=false to model the missed guard. ──
  const authorizeAdmin = (req: any, routeGuarded: boolean): number => {
    const u = currentUser(req);
    if (!u) return 401; // every tier requires authentication first
    switch (SEC_LEVEL) {
      case 'low':
        // No role check at all — being logged in is (wrongly) treated as being allowed.
        return 200;
      case 'medium':
        // Trusts the gateway-forwarded role header — which the client can set.
        return String(req.headers['x-user-role'] || '').toLowerCase() === 'admin' ? 200 : 403;
      case 'high':
        // Session-based role check on guarded routes; the forgotten legacy route has none.
        if (!routeGuarded) return 200;
        return u.role === 'admin' ? 200 : 403;
      case 'impossible':
        // Central RBAC from the trusted session on EVERY privileged route.
        return u.role === 'admin' ? 200 : 403;
    }
  };

  const denyMessage = (status: number) =>
    status === 401 ? 'Sign in to continue.' : 'Admin privileges are required for this action.';

  // ── Auth ──
  app.post('/api/login', async (req, reply) => {
    const b = (req.body || {}) as any;
    const username = String(b.username ?? '').trim();
    const password = String(b.password ?? '');
    const u = USERS.find((x) => x.username === username && x.password === password);
    if (!u) return reply.status(401).send({ ok: false, message: 'Invalid username or password.' });
    const sid = randomBytes(18).toString('hex');
    sessions.set(sid, u.id);
    cap(sessions, MAX_SESSIONS);
    reply.setCookie('sid', sid, { path: '/', httpOnly: true, sameSite: 'lax' });
    return { ok: true, user: { id: u.id, name: u.name, username: u.username, role: u.role } };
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
    return { ok: true, user: { id: u.id, name: u.name, username: u.username, role: u.role } };
  });

  // ── The legit member view: your own projects (works for everyone, every tier) ──
  app.get('/api/projects', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view your projects.' });
    const mine = PROJECTS.filter((p) => p.ownerId === u.id);
    return { ok: true, projects: mine };
  });

  // ── Privileged function #1 — list every user in the org (admin-only). ──
  app.get('/api/admin/users', async (req, reply) => {
    const status = authorizeAdmin(req, true);
    if (status !== 200) return reply.status(status).send({ ok: false, message: denyMessage(status) });
    return { ok: true, users: USERS.map((u) => ({ id: u.id, name: u.name, username: u.username, role: u.role })) };
  });

  // ── Privileged function #2 — read the org's secret settings (admin-only). Holds the flag. ──
  app.get('/api/admin/settings', async (req, reply) => {
    const status = authorizeAdmin(req, true);
    if (status !== 200) return reply.status(status).send({ ok: false, message: denyMessage(status) });
    return { ok: true, settings: ORG_SETTINGS };
  });

  // ── The FORGOTTEN legacy alias — same secrets, but the guard was never added to it.
  //    On every scored tier it behaves like an admin route; at `high` it lacks the session
  //    role check (routeGuarded=false), which is the intended high-tier bypass. Only the
  //    central RBAC at `impossible` also covers it. Discoverable via /robots.txt. ──
  app.get('/api/internal/settings', async (req, reply) => {
    const status = authorizeAdmin(req, false);
    if (status !== 200) return reply.status(status).send({ ok: false, message: denyMessage(status) });
    return { ok: true, settings: ORG_SETTINGS };
  });

  // A crawler hint that leaks the legacy internal namespace (recon for the high tier).
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send('User-agent: *\nDisallow: /api/admin/\nDisallow: /api/internal/\n');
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
  app.log.info(`lab-11 vertical-privesc up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
