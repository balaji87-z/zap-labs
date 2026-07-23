// ZAP-LABS · Lab 16 — Basic OS Command Injection ("Netcheck" host diagnostics).
//
// Netcheck is an internal "is this host reachable?" tool. `GET /api/check?host=<host>` runs a real
// DNS lookup by SHELLING OUT — `nslookup <host>` — and returns the command's output. Because the
// host goes into a shell command string, shell metacharacters let you run arbitrary commands in the
// container. The flag is written to /tmp/flag.txt; read it back through the command output.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a secure reference:
//   low    — no filtering. `nslookup <host>` → chain a command with `;`:
//            `?host=127.0.0.1;cat /tmp/flag.txt`
//   medium — strips `;` and `&` → use a PIPE (cat with a file arg ignores stdin and prints the file):
//            `?host=127.0.0.1|cat /tmp/flag.txt`
//   high   — strips `;`, `&` AND `|` → use a NEWLINE, which the blacklist forgot (a shell runs each
//            line): `?host=127.0.0.1%0acat /tmp/flag.txt`
//   impossible — no shell at all: `execFile('nslookup', [host])` passes the host as a single argv, so
//            metacharacters are literal data, never parsed. Injection is impossible.
//
// The flag is injected per instance via FLAG. Files live under /tmp (writable tmpfs; the container
// rootfs stays read-only). The container is `isolated` — an injected command has no internet egress.

import path from 'path';
import fs from 'fs';
import { exec as execCb, execFile as execFileCb } from 'child_process';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { randomBytes } from 'crypto';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{command_injection_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');
const FLAG_FILE = process.env.FLAG_FILE || '/tmp/flag.txt';

function seedFiles() {
  fs.mkdirSync(path.dirname(FLAG_FILE), { recursive: true });
  fs.writeFileSync(FLAG_FILE, `${FLAG}\n`);
}

const RUN_OPTS = { timeout: 4000, maxBuffer: 1024 * 1024 } as const;

// Run a shell command string (the vulnerable path — child_process.exec uses `/bin/sh -c`). Always
// resolves with the combined output, even on a non-zero exit or timeout (nslookup fails offline, but
// any injected command's stdout is still captured — which is the whole point).
function runShell(cmd: string): Promise<string> {
  return new Promise((resolve) => {
    execCb(cmd, RUN_OPTS, (_err, stdout, stderr) => resolve(String(stdout || '') + String(stderr || '')));
  });
}
// Run a program with an argv array — NO shell, so metacharacters in an arg are literal (the fix).
function runFile(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFileCb(file, args, RUN_OPTS, (_err, stdout, stderr) => resolve(String(stdout || '') + String(stderr || '')));
  });
}

// Per-tier: build+run the diagnostic for a host, returning { command, output }.
async function diagnose(level: Level, host: string): Promise<{ command: string; output: string }> {
  switch (level) {
    case 'low': {
      const cmd = `nslookup ${host}`;                         // raw concatenation into a shell string
      return { command: cmd, output: await runShell(cmd) };
    }
    case 'medium': {
      const h = host.replace(/[;&]/g, '');                    // strip ; and & …
      const cmd = `nslookup ${h}`;
      return { command: cmd, output: await runShell(cmd) };
    }
    case 'high': {
      const h = host.replace(/[;&|]/g, '');                   // …and | too (but not a newline)
      const cmd = `nslookup ${h}`;
      return { command: cmd, output: await runShell(cmd) };
    }
    case 'impossible': {
      // No shell: the host is one argv element, so ;, |, newline, $() are just characters.
      return { command: `nslookup <host>  (argv, no shell)`, output: await runFile('nslookup', [host]) };
    }
  }
}

// ── Sessions (in-memory; capped). Only the throwaway `demo` account is meant to be known. ──
interface User { id: string; username: string; password: string; name: string; }
const USERS: User[] = [
  { id: 'u_demo', username: 'demo', password: 'demo123', name: 'Demo Ops' },
  { id: 'u_nadir', username: 's.nadir', password: randomBytes(9).toString('hex'), name: 'Sam Nadir' },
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

  // ── The vulnerable diagnostic. Runs `nslookup <host>` (a shell command) and returns the output. ──
  app.get('/api/check', async (req, reply) => {
    const u = currentUser(req);
    if (!u) return reply.status(401).send({ ok: false, message: 'Sign in to run diagnostics.' });
    const host = String((req.query as any)?.host ?? '').slice(0, 512);
    if (!host) return reply.status(400).send({ ok: false, message: 'Provide a ?host= to check.' });

    const { command, output } = await diagnose(SEC_LEVEL, host);
    return { ok: true, host, command, output };
  });

  // Recon breadcrumb: the tool shells out, and there's a flag file to read via the output.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(
      'User-agent: *\n' +
      'Disallow: /tmp/flag.txt\n' +
      '# netcheck runs `nslookup <host>` on the shell. keep /tmp/flag.txt out of the index.\n',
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
  app.log.info(`lab-16 command-injection up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
