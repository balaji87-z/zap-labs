// ZAP-LABS · Lab 04 — Blind SQL Injection ("TrackPoint" shipment tracking).
//
// A realistic React tracking portal (Vite + React + Tailwind) on this Fastify JSON
// API, backed by an in-container PostgreSQL (see db.ts / entrypoint.sh). The
// tracking lookup concatenates user input into SQL — but the query returns NO data
// to the attacker. All you ever learn is a side channel. The admin password (the
// per-instance flag) must be inferred one character at a time.
//
// The four tiers are the three canonical blind techniques, in escalating subtlety,
// plus the real fix. Every scored tier (low/medium/high) is SOLVABLE; `impossible`
// is the secure reference (unscored, "study the fix"):
//
//   low    — CONTENT oracle (boolean-based). The response literally differs:
//            "shipment found" vs "no shipment found". Inject a boolean condition
//            and watch which one comes back.
//   medium — the found/not-found text is NORMALIZED (always the same 200 body), so
//            boolean-by-content is dead. BUT the raw SQL still runs and an
//            uncaught DB error surfaces as HTTP 500. Force a CONDITIONAL ERROR
//            (divide-by-zero when your guess is true) → 500 vs 200 is the oracle.
//   high   — content AND status are normalized (errors are caught → always a
//            generic 200). No content or error signal survives. Only TIME leaks:
//            conditionally run pg_sleep() and measure the response latency.
//   impossible — the lookup is PARAMETERIZED. Input can never change the query, so
//                none of the three channels exist. This is the point: you don't fix
//                SQLi by hiding output (medium/high still leaked!) — you fix it by
//                never mixing data into code.
//
// The flag is injected per instance via FLAG (seeded as the admin password).

import path from 'path';
import Fastify from 'fastify';
import fstatic from '@fastify/static';
import { initDb, queryRaw, queryParams, type ShipmentRow } from './db';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// The normalized message medium/high return regardless of what the query did. It
// deliberately reveals nothing about whether a row matched.
const NEUTRAL = 'If a matching shipment exists, tracking details have been sent to the account on file.';

async function main() {
  await initDb();
  const app = Fastify({ trustProxy: true });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── Shipment tracking lookup — the single injectable sink ──
  // The response shape is what changes per tier; the vulnerability (string
  // concatenation into SQL) is identical on low/medium/high.
  app.get('/api/track', async (req, reply) => {
    const code = String((req.query as any)?.code ?? '');

    // impossible: parameterized. Input is data, never code — nothing to inject.
    if (SEC_LEVEL === 'impossible') {
      const rows = await queryParams(`SELECT code, status, hub FROM shipments WHERE code = $1`, [code]);
      return reply.send(shape(rows, /*revealContent=*/true));
    }

    const sql = `SELECT code, status, hub FROM shipments WHERE code = '${code}'`;

    if (SEC_LEVEL === 'high') {
      // Errors are swallowed and the body is constant → no content or error signal.
      // Only the wall-clock time to serve the request can leak (pg_sleep).
      try {
        await queryRaw(sql);
      } catch {
        /* swallowed: the "hardened" app never leaks DB errors */
      }
      return reply.send({ ok: true, message: NEUTRAL });
    }

    if (SEC_LEVEL === 'medium') {
      // Content is normalized (boolean-by-content is dead), BUT the query is NOT
      // wrapped: a DB error propagates and Fastify answers 500. Conditional errors
      // therefore remain a usable oracle.
      await queryRaw(sql); // may throw → 500 (that IS the side channel)
      return reply.send({ ok: true, message: NEUTRAL });
    }

    // low: the honest UX — the body tells you whether a row matched. That boolean
    // is the oracle. (A DB error here also surfaces as 500, so it's the easiest tier.)
    const rows = await queryRaw(sql);
    return reply.send(shape(rows, /*revealContent=*/true));
  });

  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain; charset=utf-8').send('User-agent: *\nDisallow: /admin\n');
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
  app.log.info(`lab-04 blind-sql-injection up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

/** Build the found/not-found response body from matched rows. */
function shape(rows: ShipmentRow[], revealContent: boolean) {
  if (!revealContent) return { ok: true, message: NEUTRAL };
  if (rows.length > 0) {
    const r = rows[0];
    return { ok: true, found: true, status: r.status, hub: r.hub, matches: rows.length };
  }
  return { ok: true, found: false };
}

main().catch((err) => { console.error(err); process.exit(1); });
