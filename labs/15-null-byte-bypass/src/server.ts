// ZAP-LABS · Lab 15 — Null Byte Bypass ("Ledgerline" financial report viewer).
//
// Ledgerline lets staff open text reports. To "only serve reports", the reader APPENDS a fixed
// `.txt` extension to the requested name before reading: `GET /api/read?doc=<name>` reads
// `reports/<name>.txt`. The flag lives in a NON-report file in the same folder — `secret.cfg` — so
// the appended extension is meant to keep it unreadable. Defeat the appended extension to read it.
// (This is the classic null-byte truncation bug — `file=secret.cfg%00` → `secret.cfg\0.txt` →
// truncates at the null → `secret.cfg` — reproduced faithfully in Node.)
//
// Traversal (`..`) is rejected at every tier, so the ONLY intended path is the extension/null trick.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference:
//   low    — appends `.txt`, then "cleans" the name by cutting it off at the first null byte →
//            `?doc=secret.cfg%00` truncates the extension away.  (legacy %00 truncation)
//   medium — strips raw null bytes first (kills %00), but then DECODES again and still truncates →
//            double-URL-encode the null: `?doc=secret.cfg%2500` (the strip sees literal "%00", the
//            second decode revives the null).
//   high   — the query param is fully decoded + null-stripped (both %00 and %2500 are dead), BUT a
//            legacy `X-Report-Name` request header feeds the SAME reader UNSANITIZED (a forgotten
//            sink): send `X-Report-Name: secret.cfg%00`.
//   impossible — reject any input whose fully-decoded form contains a null byte, force the `.txt`
//            extension, and confine to the reports folder. Every trick returns 400/404 → `secret.cfg`
//            is unreachable.
//
// The flag is injected per instance via FLAG and written to secret.cfg at startup. Files live under
// /tmp (the container's writable tmpfs; rootfs stays read-only).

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
const FLAG = process.env.FLAG || 'FLAG{null_byte_bypass_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// The null byte. Kept as a named constant so it never appears as an invisible literal in source.
const NUL = String.fromCharCode(0); // the null byte, built without an invisible source literal

// Report store (writable tmpfs). The reader appends EXT; the flag is a non-report file in here.
const SITE = process.env.SITE_DIR || '/tmp/ledgerline';
const ROOT = path.join(SITE, 'reports');
const EXT = '.txt';
const FLAG_FILE = path.join(ROOT, 'secret.cfg'); // NOT a .txt report → hidden by the appended ext
const PUBLIC_REPORTS: Record<string, string> = {
  'welcome.txt': 'Welcome to Ledgerline.\nPick a report on the left, or type a report name — the reader adds ".txt" for you.',
  'q3-summary.txt': 'Q3 summary (public)\n===================\nRevenue up 12%. Full ledgers are in the finance drive.',
  'expenses.txt': 'Expense report (public)\nTravel and office supplies within budget this quarter.',
};

function seedFiles() {
  fs.mkdirSync(ROOT, { recursive: true });
  for (const [name, body] of Object.entries(PUBLIC_REPORTS)) fs.writeFileSync(path.join(ROOT, name), body);
  // A backend config left in the reports folder — not a ".txt" report, so it isn't listed.
  fs.writeFileSync(FLAG_FILE, `# Ledgerline service config — DO NOT SHARE\nservice=ledgerline\nflag=${FLAG}\n`);
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}
const truncNull = (s: string) => s.split(NUL)[0];            // C-style truncation at the first null
const stripNull = (s: string) => s.split(NUL).join('');      // remove all null bytes
function fullyDecode(s: string): string {                    // percent-decode until stable
  let prev: string;
  do { prev = s; s = safeDecode(s); } while (s !== prev);
  return s;
}

// Per-tier resolution of an input name → the final filename to read under ROOT (or a rejection).
type Resolved = { ok: true; name: string } | { ok: false; status: number; reason: string };
function resolveName(level: Level, input: string): Resolved {
  // This lab is about the appended extension / null byte — traversal is out of scope, always blocked.
  if (input.includes('..')) return { ok: false, status: 400, reason: 'Path traversal is not allowed.' };
  switch (level) {
    case 'low':
      // Append the extension, then "tidy" the name by cutting at the first null byte.
      return { ok: true, name: truncNull(input + EXT) };
    case 'medium': {
      // Strip raw null bytes (kills a plain %00) — but then decode once more and still truncate,
      // so a double-encoded null (%2500) slips the strip and is revived by the second decode.
      const d = safeDecode(stripNull(input));
      return { ok: true, name: truncNull(d + EXT) };
    }
    case 'high': {
      // Fully decode and strip nulls on the query param → both %00 and %2500 are dead here.
      const d = stripNull(fullyDecode(input));
      return { ok: true, name: d + EXT };
    }
    case 'impossible': {
      // Reject any null byte outright (however it was encoded), then force the extension + confine.
      const d = fullyDecode(input);
      if (d.includes(NUL)) return { ok: false, status: 400, reason: 'Null bytes are not allowed.' };
      return { ok: true, name: d + EXT };
    }
  }
}

// ── Sessions (in-memory; capped). Only the throwaway `demo` account is meant to be known. ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Staff' },
  { id: 'u_koll', username: 'r.koll', password: randomBytes(9).toString('hex'), name: 'Rae Koll' },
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

  // The list of public reports shown in the sidebar — only `.txt` files (so secret.cfg never
  // appears), returned WITHOUT the extension since the reader appends `.txt` for you.
  app.get('/api/reports', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to browse reports.' });
    const files = fs.readdirSync(ROOT)
      .filter((f) => f.endsWith(EXT) && fs.statSync(path.join(ROOT, f)).isFile())
      .map((f) => f.slice(0, -EXT.length));
    return { ok: true, reports: files };
  });

  // ── The vulnerable reader. Appends `.txt`, resolves per tier, returns the file contents. ──
  app.get('/api/read', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to read reports.' });

    // A legacy "export/print" feature can override the report name via this header. At `high` the
    // query param is sanitized but this header sink was forgotten (fed to the reader raw).
    const headerName = req.headers['x-report-name'];
    const hdr = Array.isArray(headerName) ? headerName[0] : headerName;

    let source: string;
    let r: Resolved;
    if (SEC_LEVEL === 'high' && typeof hdr === 'string' && hdr.length) {
      // Forgotten sink: decode + truncate, no sanitization.
      if (hdr.includes('..')) r = { ok: false, status: 400, reason: 'Path traversal is not allowed.' };
      else r = { ok: true, name: truncNull(safeDecode(hdr) + EXT) };
      source = hdr;
    } else {
      source = typeof hdr === 'string' && hdr.length ? hdr : String((req.query as any)?.doc ?? '');
      if (!source) return reply.status(400).send({ ok: false, message: 'Provide a ?doc= report name to read.' });
      r = resolveName(SEC_LEVEL, source);
    }

    if (!r.ok) return reply.status(r.status).send({ ok: false, message: r.reason, doc: source });

    const abs = path.join(ROOT, r.name); // `..` already rejected; join keeps us under ROOT
    try {
      if (fs.statSync(abs).isDirectory()) return reply.status(400).send({ ok: false, message: 'That is a directory.', doc: source });
      const content = fs.readFileSync(abs, 'utf8');
      return { ok: true, doc: source, resolved: r.name, content };
    } catch {
      // A not-found leaks the resolved filename — shows how the extension was (or wasn't) appended.
      return reply.status(404).send({ ok: false, message: 'No such report.', doc: source, resolved: r.name });
    }
  });

  // Recon breadcrumb: the reader appends .txt, a legacy header override exists, and a .cfg is around.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(
      'User-agent: *\n' +
      'Disallow: /reports/secret.cfg\n' +
      '# reports are served from ./reports and the reader appends ".txt".\n' +
      '# legacy export still honours the X-Report-Name header. keep secret.cfg out of the index.\n',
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
  app.log.info(`lab-15 null-byte-bypass up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
