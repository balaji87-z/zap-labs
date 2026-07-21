// ZAP-LABS · Lab 12 — Unrestricted File Upload ("Snapline" report-automation portal).
//
// Snapline lets team members upload small "report generator" scripts; the server RUNS an
// uploaded report against the latest metrics and returns the rendered output. That server-
// side execution of an attacker-supplied file is the vulnerability class — the Node-stack
// equivalent of dropping a webshell into a PHP upload folder and browsing to it. The flag is
// injected per instance via FLAG and lives in the server's environment, so ANY code that the
// server executes can read it (`process.env.FLAG`).
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure
// reference with no bypass (unscored, "study the fix"):
//   low    — NO validation at all. Whatever you upload is executed as a report script with
//            full capability (process/require in scope). Upload a one-liner that returns
//            process.env.FLAG and the server hands it back. (Never execute uploads.)
//   medium — an extension BLACKLIST rejects executable types (.js/.mjs/.cjs/.ts/.sh), but
//            the check compares the raw extension without lower-casing it — so "payload.JS"
//            slips through and is still executed. (Denylists are leaky; one missed case =
//            full bypass. Allowlist + never execute.)
//   high   — CONTENT INSPECTION rejects uploads whose text contains dangerous identifiers
//            (process, require, constructor, …), and execution is moved into a vm SANDBOX
//            with only benign helpers. Two holes: (1) the content filter matches literal
//            substrings, so building the words by string concatenation slips it; (2) a HOST
//            object (`data`) is passed into the sandbox, and its .constructor chain reaches
//            the host realm — the classic vm sandbox escape. Combine both to reach process.
//   impossible — uploads are NEVER executed. They are stored as inert bytes and the report is
//            rendered from a fixed server template (the file is parsed as data, never run).
//            No payload executes, so the flag is unreachable. The lesson: treat uploaded
//            files as opaque, untrusted DATA — validate by allowlist, store outside any
//            executable/served path, and never interpret their contents as code.

import path from 'path';
import fs from 'fs';
import vm from 'vm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{unrestricted_upload_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/snapline-uploads';
const MAX_UPLOAD = 256 * 1024; // 256 KB — reports are tiny

// ── The medium-tier extension denylist. INTENTIONAL BUG: the comparison uses the raw
//    extension without lower-casing, so an upper/mixed-case extension (payload.JS) is not
//    matched and still gets executed. ──
const BLOCKED_EXT = ['js', 'mjs', 'cjs', 'ts', 'sh'];

// ── The high-tier content denylist. Reject an upload whose text contains any of these
//    dangerous identifiers as a literal substring. Escapable by never letting the literal
//    appear (e.g. 'con'+'structor', 'pro'+'cess'). ──
const BLOCKED_TOKENS = ['process', 'require', 'constructor', 'global', 'child_process', 'eval', 'import'];

// ── Seed users (in-memory; role is irrelevant here — any valid session may upload). Only the
//    throwaway `demo` account's credentials are meant to be known (shown on the login page). ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Analyst' },
  { id: 'u_okoro', username: 'b.okoro', password: randomBytes(9).toString('hex'), name: 'Bola Okoro' },
  { id: 'u_lund', username: 'e.lund', password: randomBytes(9).toString('hex'), name: 'Erik Lund' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));

// Uploaded-report metadata (in-memory, capped so a long fuzz can't grow it unbounded).
interface Report { id: string; owner: string; filename: string; executed: boolean; when: number; }
const REPORTS: Report[] = [];
const MAX_REPORTS = 500;

const sessions = new Map<string, string>(); // sid -> userId
const MAX_SESSIONS = 2000;
function cap<T>(arr: T[], max: number) { while (arr.length > max) arr.shift(); }
function capMap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

function extOf(name: string): string {
  const base = name.split(/[\\/]/).pop() || name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i + 1) : '';
}

function stringifyResult(r: any): string {
  if (r === undefined) return '(report produced no output)';
  if (typeof r === 'string') return r;
  try { return JSON.stringify(r); } catch { return String(r); }
}

// Render a report WITHOUT executing the upload (impossible tier). The file is treated as
// opaque data: if it parses as JSON we surface a safe field summary, otherwise we just note
// it was stored. No code path runs the contents, so nothing can read the flag.
function renderInertReport(filename: string, content: string): string {
  let out = `Stored "${filename}" (${Buffer.byteLength(content)} bytes) as an inert attachment — no code was executed. `;
  try {
    const parsed = JSON.parse(content);
    const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 8) : [];
    out += keys.length ? `Parsed report fields: ${keys.join(', ')}.` : 'Parsed as data.';
  } catch {
    out += 'Content saved verbatim; the file was not interpreted.';
  }
  return out;
}

// Execute an uploaded report script per tier and return its rendered output.
function runReport(code: string, level: Level): string {
  try {
    if (level === 'high') {
      // "Sandboxed": a fresh vm context with only benign helpers. BUG: a HOST object
      // (`data`) is passed in — its .constructor chain reaches the host realm, so the
      // sandbox is escapable. Combined with the content filter, the intended solve builds
      // the escape identifiers by string concatenation to avoid the denylist.
      const data = { metrics: [12, 47, 8, 93], generatedAt: new Date().toISOString() };
      const sandbox: Record<string, unknown> = { data, Math, Date, JSON, console: { log() {} } };
      const r = vm.runInNewContext(String(code), sandbox, { timeout: 1000 });
      return stringifyResult(r);
    }
    // low / medium: run with FULL capability and NO isolation — process/require are in
    // scope, so uploaded code has complete server access (upload → RCE). The completion
    // value of the script (or module.exports) becomes the rendered report.
    const sandbox: Record<string, unknown> = {
      process, require, Buffer, console: { log() {} }, module: { exports: {} }, exports: {},
    };
    const r = vm.runInNewContext(String(code), sandbox, { timeout: 1000 });
    return stringifyResult(r !== undefined ? r : (sandbox.module as any).exports);
  } catch (e: any) {
    return `report error: ${e?.message || e}`;
  }
}

type Outcome =
  | { blocked: true; status: number; reason: string }
  | { blocked: false; executed: boolean; output: string };

function processUpload(filename: string, content: string, level: Level): Outcome {
  if (level === 'medium') {
    const ext = extOf(filename); // BUG: not lower-cased → mixed-case extension bypasses
    if (BLOCKED_EXT.includes(ext)) {
      return { blocked: true, status: 400, reason: `Blocked file type ".${ext}" — executable report scripts are not allowed.` };
    }
  }
  if (level === 'high') {
    const hit = BLOCKED_TOKENS.find((t) => content.includes(t));
    if (hit) {
      return { blocked: true, status: 400, reason: `Report rejected: content inspection flagged a disallowed identifier ("${hit}").` };
    }
  }
  if (level === 'impossible') {
    return { blocked: false, executed: false, output: renderInertReport(filename, content) };
  }
  return { blocked: false, executed: true, output: runReport(content, level) };
}

async function main() {
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch { /* tmpfs; best-effort */ }

  const app = Fastify({ trustProxy: true, bodyLimit: MAX_UPLOAD + 4096 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1, fields: 4 } });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // Accept a RAW-body upload too (not just multipart), so plain HTTP tools work: the request
  // body IS the file and the name comes from ?filename= or an X-Filename header. Keeps the
  // browser's multipart form working while letting curl/Burp/sqlmap POST a body directly.
  app.addContentTypeParser(
    ['application/octet-stream', 'text/plain', 'application/javascript', 'text/javascript'],
    { parseAs: 'buffer' },
    (_req, body, done) => done(null, body),
  );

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
    capMap(sessions, MAX_SESSIONS);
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

  // ── The recent-reports feed (own uploads) — lets the UI show what ran. ──
  app.get('/api/reports', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view reports.' });
    const mine = REPORTS.filter((r) => r.owner === u.id).slice(-20).reverse();
    return { ok: true, reports: mine };
  });

  // ── The upload → run endpoint (the vulnerable surface). Accepts multipart field "file";
  //    validates + executes per tier; returns the rendered report output. ──
  app.post('/api/upload', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to upload a report.' });

    let buf: Buffer;
    let filename: string;
    const ct = String(req.headers['content-type'] || '');
    if (ct.startsWith('multipart/')) {
      // Browser / Burp multipart form (field name "file").
      let part: any;
      try { part = await (req as any).file(); } catch (e: any) {
        return reply.status(413).send({ ok: false, message: `Upload rejected: ${e?.message || 'too large'}.` });
      }
      if (!part) return reply.status(400).send({ ok: false, message: 'No file uploaded (field name must be "file").' });
      try { buf = await part.toBuffer(); } catch {
        return reply.status(413).send({ ok: false, message: `Upload exceeds ${MAX_UPLOAD} bytes.` });
      }
      filename = String(part.filename || 'report.bin');
    } else {
      // Raw-body upload: the request body IS the file; name from ?filename= or X-Filename.
      const raw = (req as any).body;
      buf = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : String(raw ?? ''));
      if (!buf.length) return reply.status(400).send({ ok: false, message: 'Empty upload — send the file as the request body, or a multipart "file" field.' });
      if (buf.length > MAX_UPLOAD) return reply.status(413).send({ ok: false, message: `Upload exceeds ${MAX_UPLOAD} bytes.` });
      filename = String((req.query as any)?.filename || req.headers['x-filename'] || 'report.bin');
    }
    const content = buf.toString('utf8');

    const outcome = processUpload(filename, content, SEC_LEVEL);

    // Persist bytes to the upload dir (best-effort; realism only — the exploit runs in-proc).
    const id = randomBytes(6).toString('hex');
    try { fs.writeFileSync(path.join(UPLOAD_DIR, `${id}_${path.basename(filename)}`), buf); } catch { /* ignore */ }

    if (outcome.blocked) {
      return reply.status(outcome.status).send({ ok: false, id, filename, blocked: true, message: outcome.reason });
    }

    REPORTS.push({ id, owner: u.id, filename, executed: outcome.executed, when: Date.now() });
    cap(REPORTS, MAX_REPORTS);
    return { ok: true, id, filename, executed: outcome.executed, output: outcome.output };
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
  app.log.info(`lab-12 unrestricted-upload up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
