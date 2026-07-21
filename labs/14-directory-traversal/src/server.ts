// ZAP-LABS · Lab 14 — Basic Directory Traversal ("Docket" internal document portal).
//
// Docket serves company documents from a document root. `GET /api/read?path=<name>` returns a
// file from that root — but the path isn't confined to it, so `../` sequences read files OUTSIDE
// the root. The flag lives in a sibling `private/` directory next to the public docs; reach it by
// traversing out of the document root. (Real arbitrary read: `../../../../etc/passwd` works too.)
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference
// with no bypass (unscored, "study the fix"):
//   low    — NO validation. The path is joined to the doc root and read as-is → `../private/flag.txt`.
//   medium — the app strips `../` sequences, but only ONCE (non-recursive) → nest them so one strip
//            leaves a live `../`:  `....//private/flag.txt`  →  `../private/flag.txt`.
//   high   — strips `../` RECURSIVELY (so `....//` collapses to nothing), BUT then decodes the path
//            a SECOND time (a classic double-decode bug). Double-URL-encode the payload so no literal
//            `../` ever appears for the stripper, and the extra decode revives it:
//            `%252e%252e%252fprivate%252fflag.txt`.
//   impossible — decode fully, `path.resolve`, then confine to the doc root WITH a trailing separator
//            (`resolved === ROOT || resolved.startsWith(ROOT + sep)`). Every escape returns 403.
//
// The flag is injected per instance via FLAG and written to the private file at startup. Files live
// under /tmp (the container's writable tmpfs; rootfs stays read-only).

import path from 'path';
import fs from 'fs';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{directory_traversal_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// Document store (writable tmpfs). ROOT is served; the flag sits in a sibling dir you must escape to.
const SITE = process.env.SITE_DIR || '/tmp/docket';
const ROOT = path.join(SITE, 'docs');
const FLAG_FILE = path.join(SITE, 'private', 'flag.txt');
const PUBLIC_DOCS: Record<string, string> = {
  'welcome.txt': 'Welcome to Docket — the internal document portal.\nOpen a document from the sidebar to read it.',
  'handbook.txt': 'Employee handbook\n================\n1. Be excellent to each other.\n2. Do not paste secrets into documents.',
  'q3-report.txt': 'Q3 report (public summary)\nRevenue up 12%. Details in the finance drive.',
};

function seedFiles() {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.mkdirSync(path.dirname(FLAG_FILE), { recursive: true });
  for (const [name, body] of Object.entries(PUBLIC_DOCS)) fs.writeFileSync(path.join(ROOT, name), body);
  fs.writeFileSync(FLAG_FILE, `${FLAG}\n`);
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

// Per-tier resolution of a requested path to an absolute file to read (or a rejection).
type Resolved = { ok: true; abs: string } | { ok: false; status: number; reason: string };
function resolvePath(level: Level, userPath: string): Resolved {
  switch (level) {
    case 'low':
      // No validation at all.
      return { ok: true, abs: path.join(ROOT, userPath) };
    case 'medium': {
      // Strip "../" — but a single global pass is non-recursive: "....//" -> "../".
      const cleaned = userPath.replace(/\.\.\//g, '');
      return { ok: true, abs: path.join(ROOT, cleaned) };
    }
    case 'high': {
      // Strip "../" until none remain (kills "....//"), then — the bug — decode a second time.
      let cleaned = userPath;
      let prev: string;
      do { prev = cleaned; cleaned = cleaned.replace(/\.\.\//g, ''); } while (cleaned !== prev);
      return { ok: true, abs: path.join(ROOT, safeDecode(cleaned)) };
    }
    case 'impossible': {
      // Canonicalize, then confine to the doc root WITH a trailing separator (no prefix/escape holes).
      const abs = path.resolve(ROOT, safeDecode(userPath));
      if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
        return { ok: false, status: 403, reason: 'Path escapes the document root.' };
      }
      return { ok: true, abs };
    }
  }
}

// ── Sessions (in-memory; capped). Only the throwaway `demo` account is meant to be known. ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Staff' },
  { id: 'u_vale', username: 'a.vale', password: randomBytes(9).toString('hex'), name: 'Ada Vale' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));
const sessions = new Map<string, string>();
const MAX_SESSIONS = 2000;
function cap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

async function main() {
  seedFiles();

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

  // The list of public documents shown in the sidebar (never the private dir).
  app.get('/api/docs', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to browse documents.' });
    const files = fs.readdirSync(ROOT).filter((f) => fs.statSync(path.join(ROOT, f)).isFile());
    return { ok: true, docs: files };
  });

  // ── The vulnerable reader. Resolves `path` per tier and returns the file contents. ──
  app.get('/api/read', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to read documents.' });
    const userPath = String((req.query as any)?.path ?? '');
    if (!userPath) return reply.status(400).send({ ok: false, message: 'Provide a ?path= to read.' });

    const r = resolvePath(SEC_LEVEL, userPath);
    if (!r.ok) return reply.status(r.status).send({ ok: false, message: r.reason, path: userPath });
    try {
      if (fs.statSync(r.abs).isDirectory()) return reply.status(400).send({ ok: false, message: 'That is a directory.', path: userPath });
      const content = fs.readFileSync(r.abs, 'utf8');
      return { ok: true, path: userPath, content };
    } catch {
      // A not-found leaks the attempted absolute path — a realistic recon aid for traversal.
      return reply.status(404).send({ ok: false, message: 'No such document.', path: userPath, tried: r.ok ? r.abs : undefined });
    }
  });

  // Recon breadcrumb: hints that a private area exists next to the public docs.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send('User-agent: *\nDisallow: /private/\n# internal docs are served from ./docs; keep private/ out of the index\n');
  });

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-14 directory-traversal up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
