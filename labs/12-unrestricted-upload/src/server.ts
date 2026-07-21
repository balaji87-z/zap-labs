// ZAP-LABS · Lab 12 — Unrestricted File Upload ("Snapline" report-automation portal).
//
// Snapline is a templated-report engine: analysts upload a report TEMPLATE containing `${…}`
// expressions, and the server renders it against the latest metrics. Because those expressions
// are evaluated as code, an uploaded template is really uploaded code — Server-Side Template
// Injection (SSTI, CWE-1336), the realistic form of "unrestricted file upload → RCE" (think of
// an invoice/report builder that lets you drop in a template). The flag is the server's FLAG
// env, reachable by any expression the server can be tricked into evaluating (process.env.FLAG).
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure
// reference with no bypass (unscored, "study the fix"):
//   low    — templates are rendered with NO restriction: `${…}` runs with full scope
//            (process/require in reach). Upload a template of `${process.env.FLAG}`.
//   medium — an extension BLACKLIST rejects template/script types (.tmpl/.ejs/.hbs/.js/…), but
//            the check compares the raw extension without lower-casing it, so `report.TMPL`
//            slips through and is still rendered. (Denylists leak; one missed case = bypass.)
//   high   — CONTENT INSPECTION rejects templates whose text contains dangerous identifiers
//            (process, require, constructor, …), and expressions are evaluated in a vm SANDBOX
//            exposing only benign helpers. Two holes: the filter matches literal substrings
//            (build the words by concatenation), and a HOST object (`data`) is passed into the
//            sandbox, so its .constructor chain reaches the host realm (classic vm escape).
//   impossible — LOGIC-LESS rendering: `${…}` is treated as a DATA-PATH lookup only (resolved
//            against the report data by key), never evaluated as code. No expression executes,
//            so no payload runs. Lesson: don't execute templates — use logic-less templating,
//            treat uploads as opaque data, validate by allowlist, never interpret content as code.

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
const MAX_UPLOAD = 256 * 1024;      // 256 KB per template
const QUOTA_FILES = 25;             // per-analyst file count cap
const QUOTA_BYTES = 1024 * 1024;    // per-analyst total-bytes cap

// ── The medium-tier extension denylist. INTENTIONAL BUG: compared without lower-casing, so an
//    upper/mixed-case extension (report.TMPL) is not matched and is still rendered. ──
const BLOCKED_EXT = ['tmpl', 'ejs', 'hbs', 'mustache', 'njk', 'js', 'mjs', 'cjs'];

// ── The high-tier content denylist. Reject a template whose text contains any of these as a
//    literal substring. Escapable by never letting the literal appear ('con'+'structor'). ──
const BLOCKED_TOKENS = ['process', 'require', 'constructor', 'global', 'child_process', 'eval', 'import'];

// The report data an uploaded template is rendered against. `total` is pre-aggregated so even a
// logic-less template can show it. This is a HOST-realm object — which is exactly why leaking it
// into the high-tier vm sandbox enables the constructor-chain escape.
function reportData() {
  const metrics = [12, 47, 8, 93];
  return { orgName: 'Snapline', total: metrics.reduce((a, b) => a + b, 0), metrics, generatedAt: new Date().toISOString() };
}

// A trimmed `process` facade for the executing tiers: exposes `env` (so ${process.env.FLAG}
// works — the intended solve) but neuters the accidental footgun `${process.exit()}` that would
// kill the container mid-session. `require` is still present, so low/medium remain genuine RCE
// (require('child_process') etc.) — that IS the vulnerability; the facade just avoids a trivial
// self-DoS, not the RCE itself.
function procFacade() {
  return {
    env: process.env,
    platform: process.platform, arch: process.arch,
    version: process.version, versions: process.versions, pid: process.pid,
    cwd: () => process.cwd(),
    exit: () => { throw new Error('process.exit is disabled in the report engine'); },
  };
}

const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain', tmpl: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  json: 'application/json', js: 'application/javascript', mjs: 'application/javascript',
  html: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf',
};

// ── Seed users (in-memory; role is irrelevant — any valid session may upload). Only the
//    throwaway `demo` account's credentials are meant to be known (shown on the login page). ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Analyst' },
  { id: 'u_okoro', username: 'b.okoro', password: randomBytes(9).toString('hex'), name: 'Bola Okoro' },
  { id: 'u_lund', username: 'e.lund', password: randomBytes(9).toString('hex'), name: 'Erik Lund' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));

// Uploaded reports (in-memory, capped). We keep the raw bytes so the file can be served back.
interface Report {
  id: string; owner: string; filename: string; size: number; mime: string;
  executed: boolean; blocked: boolean; output: string; content: Buffer; when: number;
}
const REPORTS: Report[] = [];
const MAX_REPORTS_GLOBAL = 2000;

const sessions = new Map<string, string>(); // sid -> userId
const MAX_SESSIONS = 2000;
function capArr<T>(arr: T[], max: number) { while (arr.length > max) arr.shift(); }
function capMap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

function extOf(name: string): string {
  const base = name.split(/[\\/]/).pop() || name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i + 1) : '';
}
function mimeOf(name: string): string {
  return MIME_BY_EXT[extOf(name).toLowerCase()] || 'application/octet-stream';
}
function stringifyValue(v: any): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

// Resolve a dotted/indexed path (e.g. "orgName", "metrics[0]", "a.b.c") against the data object.
// Used ONLY by the logic-less (impossible) renderer — anything that isn't a plain path (parens,
// operators, quotes → i.e. code) fails the shape check and yields '' without evaluating.
const PATH_RE = /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*|\[\d+\])*$/;
function resolvePath(expr: string, data: any): string {
  const clean = expr.trim();
  if (!PATH_RE.test(clean)) return '';
  let cur: any = data;
  for (const key of clean.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (cur == null) return '';
    cur = cur[key];
  }
  return stringifyValue(cur);
}

const EXPR_RE = /\$\{([^}]*)\}/g;

// Render a report template per tier. Returns the rendered string; `executed` is false only for
// the logic-less (impossible) path.
function renderTemplate(tpl: string, level: Level): { output: string; executed: boolean } {
  const data = reportData();
  if (level === 'impossible') {
    // Logic-less: every ${…} is a data-path lookup, never code.
    return { output: tpl.replace(EXPR_RE, (_m, e) => resolvePath(String(e), data)), executed: false };
  }
  // Executing tiers: evaluate each ${…} expression in a vm context.
  const sandbox: Record<string, unknown> =
    level === 'high'
      // "Sandboxed": only benign helpers + the (host-realm) data — no process/require. The data
      // object is the leak that makes the sandbox escapable.
      ? { ...data, data, Math, Date, JSON, console: { log() {} } }
      // low/medium: full scope, no isolation — process (facade) + require are reachable (SSTI→RCE).
      : { ...data, data, process: procFacade(), require, Buffer, Math, Date, JSON, console: { log() {} } };
  const output = tpl.replace(EXPR_RE, (_m, e) => {
    try {
      return stringifyValue(vm.runInNewContext(String(e), sandbox, { timeout: 1000 }));
    } catch (err: any) {
      return `[render error: ${err?.message || err}]`;
    }
  });
  return { output, executed: true };
}

type Outcome =
  | { blocked: true; status: number; reason: string }
  | { blocked: false; executed: boolean; output: string };

function processUpload(filename: string, content: string, level: Level): Outcome {
  if (level === 'medium') {
    const ext = extOf(filename); // BUG: not lower-cased → mixed-case extension bypasses
    if (BLOCKED_EXT.includes(ext)) {
      return { blocked: true, status: 400, reason: `Blocked file type ".${ext}" — report templates of that type are not allowed.` };
    }
  }
  if (level === 'high') {
    const hit = BLOCKED_TOKENS.find((t) => content.includes(t));
    if (hit) {
      return { blocked: true, status: 400, reason: `Template rejected: content inspection flagged a disallowed identifier ("${hit}").` };
    }
  }
  const { output, executed } = renderTemplate(content, level);
  return { blocked: false, executed, output };
}

function reportView(r: Report) {
  return {
    id: r.id, filename: r.filename, size: r.size, mime: r.mime,
    executed: r.executed, blocked: r.blocked, when: r.when,
    url: `/api/reports/${r.id}/raw`,
  };
}

async function main() {
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch { /* tmpfs; best-effort */ }

  const app = Fastify({ trustProxy: true, bodyLimit: MAX_UPLOAD + 4096 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1, fields: 4 } });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // Accept a RAW-body upload too (not just multipart), so plain HTTP tools work: the request
  // body IS the file and the name comes from ?filename= or an X-Filename header.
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

  // ── File manager: list own uploaded reports (metadata + a share/download URL). ──
  app.get('/api/reports', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view reports.' });
    const mine = REPORTS.filter((r) => r.owner === u.id).slice(-50).reverse().map(reportView);
    const used = REPORTS.filter((r) => r.owner === u.id).reduce((n, r) => n + r.size, 0);
    return { ok: true, reports: mine, quota: { files: QUOTA_FILES, bytes: QUOTA_BYTES, usedBytes: used, usedFiles: mine.length } };
  });

  // ── View one report: metadata + the rendered output. ──
  app.get('/api/reports/:id', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view reports.' });
    const r = REPORTS.find((x) => x.id === (req.params as any).id && x.owner === u.id);
    if (!r) return reply.status(404).send({ ok: false, message: 'Report not found.' });
    return { ok: true, report: { ...reportView(r), output: r.output } };
  });

  // ── Download the raw uploaded template. Served DEFENSIVELY (as an attachment, text/plain,
  //    nosniff) so the retrieval path itself never becomes a second vuln (served active content
  //    / MIME sniffing is Lab 13's subject, not this lab's). ──
  app.get('/api/reports/:id/raw', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to download reports.' });
    const r = REPORTS.find((x) => x.id === (req.params as any).id && x.owner === u.id);
    if (!r) return reply.status(404).send({ ok: false, message: 'Report not found.' });
    reply
      .header('content-type', 'text/plain; charset=utf-8')
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename="${path.basename(r.filename)}"`);
    return reply.send(r.content);
  });

  // ── The upload → render endpoint (the vulnerable surface). Accepts multipart field "file"
  //    (browser/Burp) OR a raw body (curl/sqlmap); validates + renders per tier. ──
  app.post('/api/upload', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to upload a report template.' });

    let buf: Buffer;
    let filename: string;
    const ct = String(req.headers['content-type'] || '');
    if (ct.startsWith('multipart/')) {
      let part: any;
      try { part = await (req as any).file(); } catch (e: any) {
        return reply.status(413).send({ ok: false, message: `Upload rejected: ${e?.message || 'too large'}.` });
      }
      if (!part) return reply.status(400).send({ ok: false, message: 'No file uploaded (field name must be "file").' });
      try { buf = await part.toBuffer(); } catch {
        return reply.status(413).send({ ok: false, message: `Upload exceeds ${MAX_UPLOAD} bytes.` });
      }
      filename = String(part.filename || 'report.tmpl');
    } else {
      const raw = (req as any).body;
      buf = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : String(raw ?? ''));
      if (!buf.length) return reply.status(400).send({ ok: false, message: 'Empty upload — send the template as the request body, or a multipart "file" field.' });
      if (buf.length > MAX_UPLOAD) return reply.status(413).send({ ok: false, message: `Upload exceeds ${MAX_UPLOAD} bytes.` });
      filename = String((req.query as any)?.filename || req.headers['x-filename'] || 'report.tmpl');
    }

    // Per-analyst quota (realistic; also bounds memory).
    const owned = REPORTS.filter((r) => r.owner === u.id);
    const usedBytes = owned.reduce((n, r) => n + r.size, 0);
    if (owned.length >= QUOTA_FILES || usedBytes + buf.length > QUOTA_BYTES) {
      return reply.status(413).send({ ok: false, message: 'Storage quota exceeded — delete older reports.' });
    }

    const content = buf.toString('utf8');
    const outcome = processUpload(filename, content, SEC_LEVEL);
    const id = randomBytes(6).toString('hex');
    try { fs.writeFileSync(path.join(UPLOAD_DIR, `${id}_${path.basename(filename)}`), buf); } catch { /* ignore */ }

    const rec: Report = {
      id, owner: u.id, filename, size: buf.length, mime: mimeOf(filename),
      executed: outcome.blocked ? false : outcome.executed,
      blocked: outcome.blocked, output: outcome.blocked ? '' : outcome.output,
      content: buf, when: Date.now(),
    };
    REPORTS.push(rec);
    capArr(REPORTS, MAX_REPORTS_GLOBAL);

    if (outcome.blocked) {
      return reply.status(outcome.status).send({ ok: false, ...reportView(rec), blocked: true, message: outcome.reason });
    }
    return { ok: true, ...reportView(rec), output: outcome.output };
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
