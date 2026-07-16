// ZAP-LABS · Lab 03 — Basic UNION SQL Injection ("ShopFront" storefront).
//
// A realistic React store (Vite + React + Tailwind) on this Fastify JSON API,
// backed by an in-container PostgreSQL (node-postgres; see db.ts). The product search builds SQL from
// user input; a 2-column UNION SELECT lifts the admin password — the per-instance
// flag — out of the users table.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a
// secure reference with no bypass (unscored, "study the fix"):
//   low    — search is raw string concatenation. Classic quote-break UNION.
//   medium — a keyword blacklist strips union/select once, but the strip is
//            non-recursive → interleave the keywords (UNunionION) to survive it.
//   high   — the main search is parameterized (safe), BUT a forgotten legacy
//            endpoint (/api/legacy/products?category=) was never refactored and is
//            still raw-concatenated. Find it and UNION there.
//   impossible — every query is parameterized and the legacy endpoint is gone.
//                No injectable sink → no flag.
//
// The flag is injected per instance via FLAG (seeded as the admin password).

import path from 'path';
import Fastify from 'fastify';
import fstatic from '@fastify/static';
import { initDb, queryRaw, queryParams, type Row } from './db';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// medium's naive defence: strip the keywords once (non-recursive, so it's bypassable
// by interleaving — e.g. "UNunionION" collapses to "UNION" after a single pass).
function stripBlacklist(s: string): string {
  return s.replace(/union/gi, '').replace(/select/gi, '');
}

async function main() {
  initDb();
  const app = Fastify({ trustProxy: true });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── Product search — the primary (vulnerable on low/medium) sink ──
  app.get('/api/products', async (req, reply) => {
    const q = String((req.query as any)?.q ?? '');
    try {
      let rows: Row[];
      if (SEC_LEVEL === 'low') {
        rows = await queryRaw(`SELECT name, blurb FROM products WHERE name ILIKE '%${q}%'`);
      } else if (SEC_LEVEL === 'medium') {
        rows = await queryRaw(`SELECT name, blurb FROM products WHERE name ILIKE '%${stripBlacklist(q)}%'`);
      } else {
        // high / impossible: parameterized — user input can never change the query.
        rows = await queryParams(`SELECT name, blurb FROM products WHERE name ILIKE $1`, [`%${q}%`]);
      }
      return reply.send({ ok: true, products: rows });
    } catch (err: any) {
      // Error-based feedback (realistic on the raw-SQL tiers). Never leaks on the
      // parameterized tiers because valid input can't produce a SQL error.
      return reply.status(400).send({ ok: false, error: String(err?.message || err) });
    }
  });

  // ── Legacy category listing — the forgotten, still-vulnerable endpoint (high). ──
  // Removed entirely on `impossible`; on high it's the intended (only) sink because
  // the main search is parameterized.
  if (SEC_LEVEL !== 'impossible') {
    app.get('/api/legacy/products', async (req, reply) => {
      const category = String((req.query as any)?.category ?? '');
      try {
        // Never refactored — still raw string concatenation.
        const rows = await queryRaw(`SELECT name, blurb FROM products WHERE category = '${category}'`);
        return reply.send({ ok: true, products: rows, legacy: true });
      } catch (err: any) {
        return reply.status(400).send({ ok: false, error: String(err?.message || err) });
      }
    });
  }

  // A breadcrumb so the legacy endpoint is discoverable (as in the real world).
  app.get('/robots.txt', async (_req, reply) => {
    const body =
      SEC_LEVEL === 'impossible'
        ? 'User-agent: *\nDisallow: /admin\n'
        : 'User-agent: *\nDisallow: /admin\nDisallow: /api/legacy/\n';
    reply.type('text/plain; charset=utf-8').send(body);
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
  app.log.info(`lab-03 sql-injection up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
