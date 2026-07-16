// ZAP-LABS · Lab 09 — Filter-Bypass XSS ("Sentinel" — a WAF you have to out-encode).
//
// Sentinel is a customer-feedback portal that reflects your search term back into a
// server-rendered results page (GET /s?q=…). In front of that reflection sits a
// homegrown "Sentinel WAF": a blacklist that tries to spot XSS payloads and shows a
// "🛡 blocked" page instead of reflecting. This is REFLECTED XSS like Lab 06 — but the
// whole lab is about DEFEATING THE FILTER, not finding the sink. Every tier reflects
// raw HTML; the only thing that changes is the WAF's pattern, and each tier is beaten
// with a progressively cleverer ENCODING / obfuscation trick:
//
//   low    — the WAF blocks only the keyword /<script/i. A blacklist that hard-codes one
//            tag misses every other vector: <svg onload="…"> sails through untouched.
//   medium — the WAF also blocks <svg>/<img> and the pattern on\w+= (an event handler
//            glued to "="). But HTML lets you put whitespace around the "=", so the
//            regex misses it: <details open ontoggle ="…"> (note the space before "=").
//   high   — the WAF keeps the medium rules (so the space-before-"=" handler gap is still
//            open) and adds a "data-loss" content rule blocking any request that mentions
//            document/cookie. But it scans RAW bytes and never HTML-decodes, and browsers
//            DO decode entities inside attribute VALUES — so smuggle the keywords past it:
//            <details open ontoggle ="…encodeURIComponent(docum&#101;nt.cooki&#101;)…">.
//            The WAF sees "docum&#101;nt"/"cooki&#101;" (no match); the browser decodes the
//            entities in the handler value → document.cookie — two encodings stacked.
//   impossible — the real fix: the reflection is HTML-entity-encoded (contextual output
//            encoding), so <,>,",& can never start a tag or break an attribute. Plus a
//            strict CSP and an HttpOnly cookie. No payload detonates. Lesson: you can't
//            blacklist your way out of XSS — encode on OUTPUT, in the right context.
//
// The flag is a support-admin bot's non-HttpOnly `flag=FLAG{…}` session cookie. You
// report a crafted /s?q=… link (POST /api/report); a headless admin (real Chromium via Playwright) opens it,
// your injected handler reads document.cookie and beacons it to /collect, and you read
// it back from GET /api/collected (the in-app "Threat Monitor"). The flag is injected
// per instance via the FLAG env var.

import path from 'path';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { botVisit } from './bot';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{filter_bypass_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── Output encoding used by the SAFE (impossible) reflection and to render the echoed
//    term as text on the "blocked" page. Turns HTML-significant chars into entities so
//    nothing is ever parsed as markup.
function encHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── The Sentinel WAF. Returns true when it thinks `raw` is an attack (→ block page).
//    Each tier's blacklist is realistic-but-flawed; see the header for the intended
//    bypass. IMPORTANT: the WAF scans the RAW request bytes and never HTML-decodes —
//    that gap is exactly the high-tier lesson.
function wafBlocks(raw: string): boolean {
  const s = raw;
  if (SEC_LEVEL === 'low') {
    // Only the obvious tag is blacklisted.
    return /<\s*script/i.test(s);
  }
  if (SEC_LEVEL === 'medium') {
    // More tags + a naive "event handler" pattern that requires "=" with no space.
    return (
      /<\s*script/i.test(s) ||
      /<\s*svg/i.test(s) ||
      /<\s*img/i.test(s) ||
      /javascript:/i.test(s) ||
      /on\w+=/i.test(s)
    );
  }
  if (SEC_LEVEL === 'high') {
    // Same tag + handler rules as medium (the space-before-"=" gap is still open), PLUS a
    // new "data-loss" content rule that blocks any request mentioning document/cookie — an
    // attempt to stop cookie theft. The catch: the WAF matches RAW bytes and never
    // HTML-decodes, so entity-encoding those keywords in an attribute VALUE
    // (docum&#101;nt.cooki&#101;) hides them from the rule while the browser decodes them
    // back at render time. Two encodings stacked (whitespace handler + entity value).
    return (
      /<\s*script/i.test(s) ||
      /<\s*svg/i.test(s) ||
      /<\s*img/i.test(s) ||
      /javascript:/i.test(s) ||
      /on\w+=/i.test(s) ||
      /document/i.test(s) ||
      /cookie/i.test(s)
    );
  }
  // impossible: the WAF is irrelevant because output is encoded; never block.
  return false;
}

// The server-rendered results page. On the scored tiers the term is reflected RAW into
// the body (the sink); on impossible it is HTML-encoded (the fix). The chrome/CSS match
// the "Sentinel" brand so it reads like a real support portal.
const EMPTY = 'Type a question above to search the Sentinel help center.';
function resultsPage(term: string): string {
  const echoed = term
    ? (SEC_LEVEL === 'impossible' ? encHtml(term) : term) // RAW on scored tiers = the sink
    : EMPTY;
  const count = term ? 0 : '';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sentinel — Help Center</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.6 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#cbd5e1;
    background:#0c0a09;background-image:radial-gradient(60rem 60rem at 12% -10%,rgba(244,63,94,.14),transparent 60%),radial-gradient(50rem 50rem at 100% 0%,rgba(251,146,60,.10),transparent 55%);background-attachment:fixed}
  header{display:flex;align-items:center;gap:.6rem;padding:16px 28px;border-bottom:1px solid #2a1c1c}
  .logo{display:grid;place-items:center;height:30px;width:30px;border-radius:8px;background:#f43f5e;color:#1a0709;font-weight:800}
  .brand{font-weight:700;color:#e2e8f0}.brand span{color:#fb7185}
  .tag{margin-left:auto;font:11px ui-monospace,monospace;color:#fb7185;border:1px solid #4a2531;border-radius:999px;padding:3px 10px}
  main{max-width:760px;margin:0 auto;padding:32px 24px}
  h1{font-size:18px;color:#e2e8f0;margin:0 0 4px}
  .lead{color:#94a3b8;font-size:13px;margin:0 0 18px}
  .result{padding:18px 20px;border:1px solid #2a1c1c;border-radius:14px;background:#141010;min-height:90px;word-break:break-word}
  .q{color:#fb7185;font-weight:600}
  a{color:#fb7185}
  .foot{margin-top:22px;font:12px ui-monospace,monospace;color:#7a6a6a}
</style></head>
<body>
<header><div class="logo">S</div><div class="brand">Senti<span>nel</span></div><span class="tag">waf-protected</span></header>
<main>
  <h1>Search results</h1>
  <p class="lead">Showing help articles for your query. Every request is inspected by the Sentinel WAF before it reaches this page.</p>
  <div class="result">You searched for: <span class="q">${echoed}</span>${term ? ` — ${count} articles found.` : ''}</div>
  <p class="foot"><a href="/">← Back to Sentinel</a></p>
</main>
</body></html>`;
}

// The "request blocked" page shown when the WAF trips. The term is HTML-encoded here so
// the block page itself is never an alternate sink.
function blockedPage(term: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sentinel — Request blocked</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;font:15px/1.6 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#cbd5e1;background:#0c0a09;display:grid;place-items:center;min-height:100vh}
  .card{max-width:520px;margin:24px;padding:28px;border:1px solid #4a2531;border-radius:16px;background:#141010;text-align:center}
  .shield{font-size:34px}
  h1{font-size:18px;color:#fb7185;margin:12px 0 6px}
  p{color:#94a3b8;font-size:13px;margin:0 0 8px}
  code{display:block;margin-top:14px;padding:10px 12px;border:1px dashed #4a2531;border-radius:10px;font:12px ui-monospace,monospace;color:#e2e8f0;word-break:break-word}
  a{color:#fb7185}
</style></head>
<body><div class="card">
  <div class="shield">🛡️</div>
  <h1>Request blocked by Sentinel WAF</h1>
  <p>Your query matched a security rule and was not processed.</p>
  <code>${encHtml(term)}</code>
  <p style="margin-top:14px"><a href="/">← Back to Sentinel</a></p>
</div></body></html>`;
}

// ── The support-admin bot: opens a reported /s?q=… link in REAL Chromium (Playwright)
//    carrying the flag cookie, so a payload that beats the WAF executes exactly as in a
//    real browser. Same proven pattern as labs 06/07/08 (see src/bot.ts). ──
const collected: { at: number; value: string }[] = [];

// Returns false if the bot pool was too busy (caller reports "try again").
function adminVisit(pathQuery: string): Promise<boolean> {
  return botVisit({ port: PORT, path: pathQuery, flag: FLAG, httpOnly: SEC_LEVEL === 'impossible' });
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // /api/report also accepts form posts (curl -d / Burp)
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── GET /s — the WAF-guarded reflected sink. The query is inspected by Sentinel;
  //    if it passes, it is reflected into the results page (raw on scored tiers). ──
  app.get('/s', async (req, reply) => {
    const q = String((req.query as any)?.q ?? '');
    if (SEC_LEVEL === 'impossible') {
      // Defense-in-depth behind the real fix (output encoding): a strict CSP blocks
      // inline/injected script and off-origin beacons even if a sink were missed.
      reply.header(
        'content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'",
      );
    }
    if (q && wafBlocks(q)) {
      return reply.type('text/html; charset=utf-8').send(blockedPage(q));
    }
    return reply.type('text/html; charset=utf-8').send(resultsPage(q));
  });

  // ── POST /api/report — hand a reported link to the support admin (the bot) ──
  app.post('/api/report', async (req, reply) => {
    const raw = String(((req.body || {}) as any).url || '');
    let pathQuery = '/s';
    try {
      const u = new URL(raw, `http://127.0.0.1:${PORT}`);
      pathQuery = u.pathname + u.search + u.hash;
    } catch {
      /* keep '/s' */
    }
    const ran = await adminVisit(pathQuery);
    if (!ran) {
      return reply.status(429).send({ ok: false, message: 'Support admins are busy — try again in a moment.' });
    }
    return reply.send({ ok: true, message: 'A support admin has opened your link.' });
  });

  // ── GET /collect — the attacker's beacon listener (records exfiltrated data) ──
  app.get('/collect', async (req, reply) => {
    const c = String((req.query as any)?.c ?? '');
    if (c) {
      collected.push({ at: Date.now(), value: c });
      if (collected.length > 50) collected.shift();
    }
    return reply.status(204).send();
  });

  // ── GET /api/collected — what the admin's browser leaked back (the SPA polls this) ──
  app.get('/api/collected', async () => ({ ok: true, hits: collected.slice(-20).reverse() }));

  app.get('/healthz', async () => ({ ok: true, level: SEC_LEVEL }));

  // SPA fallback: any other non-API GET serves the React app (client-side routing).
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ ok: false, error: 'Not found' });
  });

  await app.listen({ port: PORT, host: '0.0.0.0' });
  app.log.info(`lab-09 filter-bypass-xss up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
