// ZAP-LABS · Lab NN — TEMPLATE. Copy this and implement the real vulnerability.
//
// A Fastify JSON API that also serves the built React SPA (public/). The vuln lives
// here, server-side; vary behaviour by SEC_LEVEL. Keep endpoints scriptable so
// Burp / curl / hydra / sqlmap work against them directly.

import path from 'path';
import Fastify from 'fastify';
import fstatic from '@fastify/static';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{template_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── Example vulnerable endpoint. Replace with the real lab logic. ──
  // Demonstrates the 4-tier shape: low/medium/high reveal the flag (here, always —
  // your real lab gates this on the exploit); impossible never does.
  app.get('/api/example', async (req, reply) => {
    if (SEC_LEVEL === 'impossible') {
      return reply.status(403).send({ ok: false, error: 'Secure build — no bypass.' });
    }
    // TODO: only return the flag once the exploit for this SEC_LEVEL succeeds.
    const solved = String((req.query as any)?.solved || '') === '1';
    return reply.send({ ok: true, flag: solved ? FLAG : null });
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
  app.log.info(`lab-template up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
