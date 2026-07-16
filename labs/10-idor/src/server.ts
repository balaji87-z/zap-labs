// ZAP-LABS · Lab 10 — IDOR / Horizontal Privilege Escalation ("Vaultly" document vault).
//
// Vaultly is a personal document vault: you log in and read YOUR files. Each file is a
// "direct object" addressed by an id (GET /api/documents/:id) or by a share reference
// (GET /api/documents/ref/:ref). The bug is **broken object-level authorization** (IDOR):
// the server returns objects without properly checking that the *logged-in* user owns
// them. By changing the id (or forging a share ref) you read ANOTHER user's documents —
// including an executive's file that holds the flag. Unlike the XSS labs there is no
// victim bot: YOU are the low-privileged user, and you reach data you shouldn't.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure
// reference with no bypass (unscored, "study the fix"):
//   low    — the object endpoint has NO authentication at all. Anyone can GET
//            /api/documents/<id> and enumerate ids (1001, 1002, …) to read every file.
//   medium — now you must be LOGGED IN, but the endpoint still never checks ownership:
//            any authenticated user can read any id. (Authentication ≠ authorization —
//            logging in as the throwaway `demo` account is enough to read the exec's file.)
//   high   — the /:id path finally verifies ownership (403 if the file isn't yours), BUT
//            files are ALSO reachable by an "unguessable" share reference
//            /api/documents/ref/<ref>, and that path was forgotten — it grants access to
//            anyone holding the ref, with no owner check. The ref is generated predictably
//            (base64url of the numeric id), so decode your own ref, bump the id, re-encode,
//            and fetch the victim's file. (Obscured/opaque ids are NOT access control.)
//   impossible — EVERY object path (id and ref) checks ownership against the server-side
//            session. Forging an id or a ref returns 403. The lesson: authorize every
//            object access against the authenticated session — never trust the reference.
//
// The flag lives in one executive's document (id 1007), injected per instance via FLAG.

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
const FLAG = process.env.FLAG || 'FLAG{idor_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── Seed data (in-memory; no DB needed — IDOR is an authorization flaw, not injection) ──
interface User { id: string; username: string; password: string; name: string; role: string; }
interface Doc { id: number; ownerId: string; title: string; body: string; }

// Only the throwaway `demo` account's credentials are meant to be known to a learner
// (they're shown on the login screen). You never learn the other users' passwords —
// IDOR reaches their DATA, not their login.
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo User', role: 'user' },
  { id: 'u_okonkwo', username: 'j.okonkwo', password: randomBytes(9).toString('hex'), name: 'Jomo Okonkwo', role: 'user' },
  { id: 'u_lindqvist', username: 'e.lindqvist', password: randomBytes(9).toString('hex'), name: 'Elsa Lindqvist', role: 'user' },
  { id: 'u_moreau', username: 'a.moreau', password: randomBytes(9).toString('hex'), name: 'Aurélie Moreau', role: 'exec' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));

// Sequential ids on purpose — enumeration is the low/medium technique. Doc 1007 (owned by
// the executive a.moreau) carries the flag; the demo user owns 1001 and 1003.
const DOCS: Doc[] = [
  { id: 1001, ownerId: 'u_demo', title: 'Welcome to Vaultly', body: 'Thanks for joining Vaultly! Upload contracts, payslips and IDs — only you can see your files.' },
  { id: 1002, ownerId: 'u_okonkwo', title: 'Q3 expense report', body: 'Reimbursement total: $4,120. Approved by finance on the 14th.' },
  { id: 1003, ownerId: 'u_demo', title: 'Mutual NDA (signed)', body: 'This NDA between Demo User and Vaultly Inc. is effective as of signing. Countersigned copy attached.' },
  { id: 1004, ownerId: 'u_lindqvist', title: 'Payslip — March', body: 'Net pay: kr 38,400. Tax withheld: kr 12,100. Employer: Vaultly Nordics AB.' },
  { id: 1005, ownerId: 'u_moreau', title: 'Board offsite itinerary', body: 'Executive offsite, Annecy. Day 1: strategy. Day 2: FY roadmap. Travel booked under corporate card.' },
  { id: 1006, ownerId: 'u_okonkwo', title: 'Vendor contract — Northwind', body: 'Master services agreement with Northwind Ltd. Auto-renews annually unless cancelled 60 days prior.' },
  { id: 1007, ownerId: 'u_moreau', title: 'CONFIDENTIAL — account recovery codes', body: `Executive account recovery codes. Do not share.\nMaster recovery key: ${FLAG}` },
  { id: 1008, ownerId: 'u_lindqvist', title: 'Home insurance policy', body: 'Policy VLT-4471. Coverage: contents + liability. Renewal due in October.' },
];
const docById = new Map(DOCS.map((d) => [d.id, d]));

// The share reference: an "opaque, unguessable" handle for a document — except it is just
// base64url of the numeric id, so it is trivially forgeable (that is the high-tier lesson).
const refFor = (id: number) => Buffer.from(String(id)).toString('base64url');
const idFromRef = (ref: string): number | null => {
  try {
    const n = Number(Buffer.from(ref, 'base64url').toString('utf8'));
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
};

// ── Sessions (in-memory; capped so a long enumeration/bruteforce can't grow it unbounded) ──
const sessions = new Map<string, string>(); // sid -> userId
const MAX_SESSIONS = 2000;
function cap<K, V>(m: Map<K, V>, max: number) {
  while (m.size > max) m.delete(m.keys().next().value as K);
}

function publicDoc(d: Doc) {
  const owner = userById.get(d.ownerId);
  return { id: d.id, title: d.title, body: d.body, ref: refFor(d.id), owner: owner?.name ?? 'Unknown' };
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

  // ── The legit view: a user's OWN documents (always ownership-scoped, every tier) ──
  app.get('/api/documents', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view your vault.' });
    const mine = DOCS.filter((d) => d.ownerId === u.id).map(publicDoc);
    return { ok: true, documents: mine };
  });

  // ── The IDOR sink #1 — fetch a document by id. Authorization varies by tier. ──
  app.get('/api/documents/:id', async (req, reply) => {
    const id = Number((req.params as any).id);
    const u = currentUser(req);

    // low is the only tier with NO authentication on this endpoint.
    if (SEC_LEVEL !== 'low' && !u) {
      return reply.status(401).send({ ok: false, message: 'Sign in to open a document.' });
    }
    const d = docById.get(id);
    if (!d) return reply.status(404).send({ ok: false, message: 'Document not found.' });

    // Ownership is enforced on this path only at high/impossible. low/medium hand back
    // any document regardless of who owns it (the core IDOR).
    if ((SEC_LEVEL === 'high' || SEC_LEVEL === 'impossible') && d.ownerId !== u!.id) {
      return reply.status(403).send({ ok: false, message: 'You do not have access to this document.' });
    }
    return { ok: true, document: publicDoc(d) };
  });

  // ── The IDOR sink #2 — fetch a document by its share reference. ──
  //    On the scored tiers, possession of the ref is treated as authorization (no owner
  //    check) — the "forgotten" path that keeps high solvable after /:id was fixed. Only
  //    `impossible` also authorizes the ref path against the session.
  app.get('/api/documents/ref/:ref', async (req, reply) => {
    const u = currentUser(req);
    if (SEC_LEVEL !== 'low' && !u) {
      return reply.status(401).send({ ok: false, message: 'Sign in to open a shared document.' });
    }
    const id = idFromRef(String((req.params as any).ref));
    const d = id != null ? docById.get(id) : undefined;
    if (!d) return reply.status(404).send({ ok: false, message: 'Shared document not found.' });

    if (SEC_LEVEL === 'impossible' && d.ownerId !== u!.id) {
      return reply.status(403).send({ ok: false, message: 'You do not have access to this document.' });
    }
    return { ok: true, document: publicDoc(d) };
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
  app.log.info(`lab-10 idor up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
