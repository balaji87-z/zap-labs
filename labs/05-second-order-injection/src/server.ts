// ZAP-LABS · Lab 05 — Second-Order SQL Injection ("Rolodex" staff directory).
//
// A realistic React directory (Vite + React + Tailwind) on this Fastify JSON API,
// backed by an in-container PostgreSQL (see db.ts / entrypoint.sh). You save a
// profile (display name, job title); later, a "find colleagues like me" feature
// re-reads your STORED value and builds a new query from it. The write is always
// safe (parameterized) — so first-order tests on the form do nothing — but the
// read concatenates the stored value, so the injection fires on retrieval.
//
// Every scored tier (low/medium/high) is SOLVABLE; `impossible` is the secure
// reference (unscored):
//   low    — the read concatenates the stored value raw. Store a UNION in your
//            display name; trigger "same name" → the admin password comes back.
//   medium — the read "escapes" quotes, but the escape only doubles the FIRST
//            quote. Neutralised for a single-quote payload → defeat it with TWO.
//   high   — display name is now validated on write AND read via a bound param
//            (safe). But the "job title" field was never fixed: it isn't validated
//            and its "same title" read is still raw-concatenated. Inject there.
//   impossible — every field is validated on write and every read is parameterized.
//                Nothing detonates → no flag.
//
// The flag is injected per instance via FLAG (seeded as admin's password).

import path from 'path';
import Fastify from 'fastify';
import fstatic from '@fastify/static';
import { initDb, insertProfile, getProfile, queryRaw, queryParams } from './db';

type Level = 'low' | 'medium' | 'high' | 'impossible';
type Field = 'name' | 'title';
type Policy = 'raw' | 'escape' | 'param';

const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// How each stored field is read back into the "similar" query, per tier.
const READ_POLICY: Record<Level, Record<Field, Policy>> = {
  low: { name: 'raw', title: 'raw' },
  medium: { name: 'escape', title: 'escape' },
  high: { name: 'param', title: 'raw' }, // name fixed; title forgotten
  impossible: { name: 'param', title: 'param' },
};

// Which fields are validated on write, per tier (validation rejects the payload up
// front — the "ORM with validation" defense — so those fields can't be a sink).
const WRITE_VALIDATE: Record<Level, Field[]> = {
  low: [],
  medium: [],
  high: ['name'],
  impossible: ['name', 'title'],
};

// Allow ordinary names/titles; reject the characters an injection needs (quotes etc.).
const CLEAN = /^[A-Za-z0-9 .,&()\-]*$/;

// Monotonic per-instance counter so generated usernames are unique within a
// container (no DB uniqueness constraint), avoiding the ~1B-space birthday collisions
// of a bare Math.random() slug. Username is an internal label; lookups use the id.
let userSeq = 0;

// medium's flawed defence: double only the FIRST quote (non-global). A single-quote
// payload is neutralised, but a second quote sails straight through.
function escapeFirstQuote(s: string): string {
  return s.replace(/'/, "''");
}

const colFor = (f: Field) => (f === 'title' ? 'title' : 'display_name');

async function main() {
  await initDb();
  const app = Fastify({ trustProxy: true });
  // Accept urlencoded form bodies too (so Burp/curl -d and hydra work), no extra dep.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    try { done(null, Object.fromEntries(new URLSearchParams(body as string))); } catch (e) { done(e as Error); }
  });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── Save a profile — the WRITE path. Always parameterized; validation per tier. ──
  app.post('/api/profile', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const displayName = String(body.displayName ?? body.display_name ?? '').slice(0, 200);
    const title = String(body.title ?? '').slice(0, 200);
    if (!displayName) return reply.status(400).send({ ok: false, error: 'displayName is required' });

    for (const f of WRITE_VALIDATE[SEC_LEVEL]) {
      const val = f === 'name' ? displayName : title;
      if (val && !CLEAN.test(val)) {
        return reply.status(400).send({ ok: false, error: `${f === 'name' ? 'Display name' : 'Job title'} contains disallowed characters.` });
      }
    }

    const username = 'user_' + (userSeq++).toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const id = await insertProfile(username, displayName, title);
    return reply.send({ ok: true, id, username });
  });

  // ── Find colleagues "like me" — the READ path (the second-order sink). ──
  // Reads YOUR previously stored value, then builds a query from it per tier policy.
  app.get('/api/similar', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const id = Number(q.id);
    const field: Field = q.field === 'title' ? 'title' : 'name';
    if (!Number.isFinite(id)) return reply.send({ ok: true, field, colleagues: [] });

    const profile = await getProfile(id);
    if (!profile) return reply.send({ ok: true, field, colleagues: [] });

    const stored = field === 'title' ? profile.title : profile.display_name;
    const col = colFor(field);
    const policy = READ_POLICY[SEC_LEVEL][field];

    try {
      let rows;
      if (policy === 'param') {
        rows = await queryParams(`SELECT username, ${col} AS value FROM staff WHERE ${col} = $1`, [stored]);
      } else {
        const v = policy === 'escape' ? escapeFirstQuote(stored) : stored;
        // The dormant injection wakes up here — `v` came out of the database.
        rows = await queryRaw(`SELECT username, ${col} AS value FROM staff WHERE ${col} = '${v}'`);
      }
      return reply.send({ ok: true, field, colleagues: rows });
    } catch (err: any) {
      // Error-based feedback on the raw tiers (helps when tuning a payload).
      return reply.status(400).send({ ok: false, error: String(err?.message || err) });
    }
  });

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-05 second-order-injection up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
