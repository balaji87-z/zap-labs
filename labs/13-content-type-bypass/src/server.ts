// ZAP-LABS · Lab 13 — Content-Type Bypass ("Pixelvault" image host).
//
// Pixelvault lets members upload images to a gallery and "report" one to a moderator, who opens
// it in a REAL browser (headless Chromium via Playwright). The app tries to keep uploads to safe
// image types, but its type checks are bypassable — so you can store ACTIVE content (an HTML page
// or, crucially, an SVG) that executes when the moderator views it at /u/:id (same origin). The
// moderator's session cookie is the flag; a beacon exfiltrates it to /collect.
//
// The recurring lesson: an SVG is a *valid image* AND *active content*, so it defeats both
// "trust the Content-Type header" and "verify the real bytes". The fix is a raster allowlist +
// serving uploads inertly (attachment + nosniff) + an HttpOnly session cookie.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure
// reference with no bypass (unscored, "study the fix"):
//   low    — NO type check. /u/:id serves by file extension, so an uploaded .html runs as a page.
//   medium — the upload must CLAIM an image/* Content-Type, and /u/:id serves that claimed type
//            (no nosniff). Bypass: claim `image/svg+xml` with an SVG that carries <script> — SVG
//            is an image (passes) and active (runs). Never trust a client-supplied Content-Type.
//   high   — the server SNIFFS the real bytes (ignores the claim), requires a recognized image,
//            and serves the detected type with `nosniff`. The header-forge is dead — but a
//            genuinely valid SVG is still a recognized image AND still runs script.
//   impossible — allowlist RASTER images only (PNG/JPEG/GIF, verified by magic bytes), reject
//            SVG/HTML, and serve every upload as `Content-Disposition: attachment` +
//            `application/octet-stream` + `nosniff` + a sandbox CSP, with the moderator cookie
//            HttpOnly. Nothing renders as active content, and the cookie is unreadable anyway.

import path from 'path';
import fs from 'fs';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';
import { botVisit } from './bot';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{content_type_bypass_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/pixelvault-uploads';
const MAX_UPLOAD = 512 * 1024;      // 512 KB per image
const QUOTA_FILES = 25;
const QUOTA_BYTES = 2 * 1024 * 1024;

const RASTER_TYPES = ['image/png', 'image/jpeg', 'image/gif'];
const IMAGE_TYPES = [...RASTER_TYPES, 'image/svg+xml'];

const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', xml: 'application/xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', txt: 'text/plain', js: 'text/javascript', json: 'application/json',
};

// ── Seed users (in-memory). Only the throwaway `demo` account's credentials are meant to be
//    known (shown on the login page). ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Member' },
  { id: 'u_reyes', username: 'i.reyes', password: randomBytes(9).toString('hex'), name: 'Ivy Reyes' },
  { id: 'u_kwon', username: 'j.kwon', password: randomBytes(9).toString('hex'), name: 'Jae Kwon' },
];
const userById = new Map(USERS.map((u) => [u.id, u]));

interface Upload {
  id: string; owner: string; filename: string; size: number;
  claimedType: string; detectedType: string; servedType: string;
  nosniff: boolean; attachment: boolean; content: Buffer; when: number;
}
const UPLOADS: Upload[] = [];
const MAX_UPLOADS_GLOBAL = 2000;

const collected: { at: number; value: string }[] = [];
const sessions = new Map<string, string>();
const MAX_SESSIONS = 2000;
function capArr<T>(arr: T[], max: number) { while (arr.length > max) arr.shift(); }
function capMap<K, V>(m: Map<K, V>, max: number) { while (m.size > max) m.delete(m.keys().next().value as K); }

function extOf(name: string): string {
  const base = name.split(/[\\/]/).pop() || name;
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i + 1).toLowerCase() : '';
}
function mimeByExt(name: string): string {
  return MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
}

// Detect a file's real type from its bytes (magic numbers for raster images; a small text
// sniff for SVG/XML/HTML). This is the "full file analysis" the high tier relies on.
function sniffType(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a/.test(buf.slice(0, 6).toString('latin1'))) return 'image/gif';
  const head = buf.slice(0, 512).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if (head.startsWith('<?xml') || head.startsWith('<svg')) return head.includes('<svg') ? 'image/svg+xml' : 'application/xml';
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script') || head.includes('<script')) return 'text/html';
  if (head.startsWith('<')) return 'text/html';
  return 'application/octet-stream';
}

type Decision =
  | { accept: false; reason: string }
  | { accept: true; servedType: string; nosniff: boolean; attachment: boolean };

// Per-tier upload validation + how /u/:id will serve the file. SEC_LEVEL is fixed per container,
// so we bake the serving decision into the stored record at upload time.
function decide(level: Level, filename: string, claimedType: string, detectedType: string): Decision {
  switch (level) {
    case 'low':
      // No check. Serve by extension → an uploaded .html is served as text/html (and runs).
      return { accept: true, servedType: mimeByExt(filename), nosniff: false, attachment: false };
    case 'medium':
      // Trust the CLAIMED Content-Type; only require it to be image/*. Serve it back verbatim.
      if (!claimedType.toLowerCase().startsWith('image/')) {
        return { accept: false, reason: `Only image uploads are accepted — the Content-Type was "${claimedType || 'unknown'}".` };
      }
      return { accept: true, servedType: claimedType, nosniff: false, attachment: false };
    case 'high':
      // Ignore the claim; require the real bytes to be a recognized image; serve detected + nosniff.
      if (!IMAGE_TYPES.includes(detectedType)) {
        return { accept: false, reason: `File content is not a recognized image (analysed as "${detectedType}").` };
      }
      return { accept: true, servedType: detectedType, nosniff: true, attachment: false };
    case 'impossible':
      // Raster allowlist only, verified by bytes; serve inert (attachment + octet-stream + nosniff).
      if (!RASTER_TYPES.includes(detectedType)) {
        return { accept: false, reason: 'Only PNG, JPEG and GIF images are accepted.' };
      }
      return { accept: true, servedType: 'application/octet-stream', nosniff: true, attachment: true };
  }
}

function uploadView(u: Upload) {
  return {
    id: u.id, filename: u.filename, size: u.size,
    claimedType: u.claimedType, detectedType: u.detectedType, servedType: u.servedType,
    when: u.when, url: `/u/${u.id}`,
  };
}

// Hand a reported upload to the moderator (the bot). httpOnly on impossible hides the cookie.
function moderatorVisit(id: string): Promise<boolean> {
  return botVisit({ port: PORT, path: `/u/${id}`, flag: FLAG, httpOnly: SEC_LEVEL === 'impossible' });
}

async function main() {
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch { /* tmpfs; best-effort */ }

  const app = Fastify({ trustProxy: true, bodyLimit: MAX_UPLOAD + 4096 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1, fields: 4 } });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // Buffer ANY non-multipart, non-JSON body as raw bytes, so plain HTTP tools can upload with an
  // arbitrary Content-Type (which becomes the "claimed type"). JSON stays for /api/login.
  const bufParser = (_req: any, body: Buffer, done: any) => done(null, body);
  app.addContentTypeParser('text/plain', { parseAs: 'buffer' }, bufParser);
  app.addContentTypeParser('*', { parseAs: 'buffer' }, bufParser);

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

  // ── Gallery: list own uploads (metadata + view URL) + quota. ──
  app.get('/api/gallery', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to view your gallery.' });
    const mine = UPLOADS.filter((x) => x.owner === u.id);
    return {
      ok: true,
      uploads: mine.slice(-50).reverse().map(uploadView),
      quota: { files: QUOTA_FILES, bytes: QUOTA_BYTES, usedFiles: mine.length, usedBytes: mine.reduce((n, x) => n + x.size, 0) },
    };
  });

  // ── The upload endpoint. Accepts multipart "file" (browser/Burp) or a raw body with an
  //    arbitrary Content-Type (curl). Validates the type per tier and records how /u/:id serves it. ──
  app.post('/api/upload', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to upload.' });

    let buf: Buffer;
    let filename: string;
    let claimedType: string;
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
      filename = String(part.filename || 'upload.bin');
      claimedType = String(part.mimetype || 'application/octet-stream');
    } else {
      const raw = (req as any).body;
      buf = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : String(raw ?? ''));
      if (!buf.length) return reply.status(400).send({ ok: false, message: 'Empty upload — send the file body, or a multipart "file" field.' });
      if (buf.length > MAX_UPLOAD) return reply.status(413).send({ ok: false, message: `Upload exceeds ${MAX_UPLOAD} bytes.` });
      filename = String((req.query as any)?.filename || req.headers['x-filename'] || 'upload.bin');
      claimedType = (ct.split(';')[0] || '').trim() || 'application/octet-stream';
    }

    const owned = UPLOADS.filter((x) => x.owner === u.id);
    if (owned.length >= QUOTA_FILES || owned.reduce((n, x) => n + x.size, 0) + buf.length > QUOTA_BYTES) {
      return reply.status(413).send({ ok: false, message: 'Storage quota exceeded — delete older uploads.' });
    }

    const detectedType = sniffType(buf);
    const d = decide(SEC_LEVEL, filename, claimedType, detectedType);
    if (!d.accept) {
      return reply.status(415).send({ ok: false, filename, claimedType, detectedType, message: d.reason });
    }

    const id = randomBytes(6).toString('hex');
    try { fs.writeFileSync(path.join(UPLOAD_DIR, `${id}_${path.basename(filename)}`), buf); } catch { /* ignore */ }
    const rec: Upload = {
      id, owner: u.id, filename, size: buf.length, claimedType, detectedType,
      servedType: d.servedType, nosniff: d.nosniff, attachment: d.attachment, content: buf, when: Date.now(),
    };
    UPLOADS.push(rec);
    capArr(UPLOADS, MAX_UPLOADS_GLOBAL);
    return { ok: true, ...uploadView(rec) };
  });

  // ── /u/:id — the SINK. Serves the stored bytes with the tier's chosen Content-Type/headers.
  //    No auth: an image host serves images publicly (and the moderator bot has no session on
  //    this app anyway — its only cookie is the flag). ──
  app.get('/u/:id', async (req, reply) => {
    const rec = UPLOADS.find((x) => x.id === (req.params as any).id);
    if (!rec) return reply.status(404).send({ ok: false, message: 'Not found.' });
    reply.header('content-type', rec.servedType);
    if (rec.nosniff) reply.header('x-content-type-options', 'nosniff');
    if (rec.attachment) reply.header('content-disposition', `attachment; filename="${path.basename(rec.filename)}"`);
    if (SEC_LEVEL === 'impossible') reply.header('content-security-policy', "default-src 'none'; sandbox");
    return reply.send(rec.content);
  });

  // ── POST /api/report — ask a moderator (the bot) to review an upload. Accepts {id} or {url}. ──
  app.post('/api/report', async (req, reply) => {
    const b = (req.body || {}) as any;
    let id = String(b.id || '');
    if (!id && b.url) {
      const m = String(b.url).match(/\/u\/([a-f0-9]+)/i);
      if (m) id = m[1];
    }
    if (!id || !UPLOADS.some((x) => x.id === id)) {
      return reply.status(404).send({ ok: false, message: 'Unknown upload id.' });
    }
    const ran = await moderatorVisit(id);
    if (!ran) return reply.status(429).send({ ok: false, message: 'Moderators are busy — try again in a moment.' });
    return reply.send({ ok: true, message: 'A moderator has opened your image.' });
  });

  // ── GET /collect — the attacker's beacon listener (records exfiltrated data). ──
  app.get('/collect', async (req, reply) => {
    const c = String((req.query as any)?.c ?? '');
    if (c) {
      collected.push({ at: Date.now(), value: c });
      if (collected.length > 50) collected.shift();
    }
    return reply.status(204).send();
  });

  // ── GET /api/collected — what the moderator's browser leaked back (the SPA polls this). ──
  app.get('/api/collected', async () => ({ ok: true, hits: collected.slice(-20).reverse() }));

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  // SPA fallback: any other non-API, non-/u GET serves the React app.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/u/') && !req.url.startsWith('/collect')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-13 content-type-bypass up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
