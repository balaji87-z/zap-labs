// ZAP-LABS · Lab 06 — Reflected XSS ("HelpHub" support portal).
//
// A realistic React help-center (Vite + React + Tailwind) on this Fastify API. The
// SPA is only the chrome; the ACTUAL vulnerability is the SERVER-RENDERED search
// results page GET /search?q=… which echoes your query straight back into HTML — so
// curl/Burp see the raw reflection and a browser executes it. XSS is client-side, so
// the flag is captured the realistic way: you email a crafted link to a support
// AGENT via POST /api/report; a headless agent (real Chromium via Playwright) opens it
// carrying a non-HttpOnly `flag=FLAG{…}` session cookie; your injected JS reads document.cookie
// and beacons it to /collect; you read the stolen value back from GET /api/collected
// (the in-app "Agent activity" console). Same admin-bot idea as lab 02's report flow,
// but the payload genuinely runs.
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a
// secure reference with no bypass (unscored, "study the fix"):
//   low    — the query is reflected into the page body with NO encoding. Classic
//            <script>…</script> runs verbatim.
//   medium — a blacklist strips <script> tags, but in a single non-recursive pass —
//            so nested tags survive: <scr<script>ipt>…</scr<script>ipt> collapses to
//            a live <script> after one strip. (Everything but the word "script" is
//            still reflected raw.)
//   high   — the body IS correctly HTML-entity-encoded (tag injection is dead), BUT
//            the query is also dropped, un-escaped, into an inline analytics script as
//            a JS string:  var HELP_QUERY = "…";  — a forgotten second context. Break
//            out of the string:  ";<your js>//
//   impossible — every context is encoded correctly (body entity-encoded, JS value
//            via JSON.stringify), a strict CSP blocks inline script + off-origin
//            beacons, and the session cookie is HttpOnly (unreadable from JS). No
//            reflection detonates → no flag. The lesson: encode per context; CSP and
//            HttpOnly are defense-in-depth, not the primary fix.
//
// The flag is injected per instance via FLAG (the agent's session cookie value).

import path from 'path';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { botVisit } from './bot';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{reflected_xss_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── Help-center content (drives the safe JSON search the SPA renders in-app) ──
const ARTICLES = [
  { id: 'kb-101', title: 'Reset your password', body: 'Use the "Forgot password" link on the sign-in page to receive a reset email.' },
  { id: 'kb-118', title: 'Enable two-factor authentication', body: 'Open Settings → Security and add an authenticator app or a hardware key.' },
  { id: 'kb-204', title: 'Update billing details', body: 'Go to Billing → Payment methods to add or change a card. Invoices are emailed monthly.' },
  { id: 'kb-233', title: 'Invite a teammate', body: 'Admins can invite members from Settings → Team. Invites expire after 7 days.' },
  { id: 'kb-310', title: 'Export your data', body: 'Request a full export from Settings → Data. Large exports are delivered as a download link.' },
  { id: 'kb-402', title: 'Troubleshoot email delivery', body: 'If notifications are missing, check spam and confirm your address is verified.' },
];

// ── Output-encoding helpers (the difference between the tiers) ──
const encHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// medium's flawed defence: strip <script> tags in ONE non-recursive pass, so nested
// tags survive (the classic blacklist bypass). All other markup is left untouched.
const stripScript = (s: string) => s.replace(/<\/?script[^>]*>/gi, '');

// How the query is reflected into the results HTML for this tier.
function reflectBody(q: string): string {
  if (SEC_LEVEL === 'low') return q;                 // raw
  if (SEC_LEVEL === 'medium') return stripScript(q); // blacklisted (bypassable)
  return encHtml(q);                                  // high / impossible: safe body
}
function reflectAnalytics(q: string): string {
  // high regressed this line to string concatenation — the forgotten JS-string sink.
  if (SEC_LEVEL === 'high') return `var HELP_QUERY = "${q}";`;
  return `var HELP_QUERY = ${JSON.stringify(q)};`; // low/medium/impossible: safe value
}

// The server-rendered results page — this IS the reflected-XSS surface.
function resultsPage(q: string): string {
  const hasQuery = q.length > 0;
  const needle = q.toLowerCase();
  const matches = ARTICLES.filter(
    (a) => a.title.toLowerCase().includes(needle) || a.body.toLowerCase().includes(needle),
  );
  const cards = matches
    .map((a) => `<article class="card"><h3>${encHtml(a.title)}</h3><p>${encHtml(a.body)}</p><span class="kb">${a.id}</span></article>`)
    .join('\n');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>HelpHub — Search</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.5 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#cbd5e1;
    background:#080b11;background-image:radial-gradient(60rem 60rem at 12% -10%,rgba(6,182,212,.14),transparent 60%),radial-gradient(50rem 50rem at 100% 0%,rgba(34,211,238,.10),transparent 55%);background-attachment:fixed}
  header{display:flex;align-items:center;gap:.6rem;padding:16px 28px;border-bottom:1px solid #1d2636}
  .logo{display:grid;place-items:center;height:30px;width:30px;border-radius:8px;background:#06b6d4;color:#04222a;font-weight:800}
  .brand{font-weight:700;color:#e2e8f0}.brand span{color:#22d3ee}
  main{max-width:820px;margin:0 auto;padding:32px 24px}
  form{display:flex;gap:10px;margin:8px 0 22px}
  input{flex:1;padding:11px 14px;border-radius:10px;border:1px solid #2a3546;background:#0b0f17;color:#e2e8f0}
  button{padding:11px 18px;border-radius:10px;border:0;background:#06b6d4;color:#04222a;font-weight:700;cursor:pointer}
  .lead{color:#94a3b8;font-size:13px;margin:0 0 6px}
  .reflect{padding:14px 16px;border:1px solid #1d2636;border-radius:12px;background:#0b0f17aa;margin-bottom:22px}
  .card{padding:14px 16px;border:1px solid #1d2636;border-radius:12px;background:#0b0f17;margin-bottom:12px}
  .card h3{margin:0 0 4px;color:#e2e8f0;font-size:15px}.card p{margin:0;color:#94a3b8;font-size:13px}
  .kb{display:inline-block;margin-top:8px;font:11px ui-monospace,monospace;color:#22d3ee}
  a{color:#22d3ee}
</style></head>
<body>
<header><div class="logo">H</div><div class="brand">Help<span>Hub</span> Support</div></header>
<main>
  <p class="lead">Search the help center</p>
  <form method="get" action="/search"><input name="q" value="${encHtml(q)}" placeholder="Search articles…" autofocus><button>Search</button></form>
  ${hasQuery ? `<div class="reflect">Showing results for: ${reflectBody(q)}</div>` : ''}
  ${hasQuery ? (cards || '<p class="lead">No articles matched. Try another term.</p>') : '<p class="lead">Popular: password, billing, two-factor, export.</p>'}
  <p class="lead" style="margin-top:26px"><a href="/">← Back to HelpHub</a></p>
</main>
<script>${reflectAnalytics(q)}
  // analytics: record the searched term (demo only)
  try { window.__lastQuery = HELP_QUERY; } catch (e) {}
</script>
</body></html>`;
}

// ── The support-agent bot: opens the reported link in a REAL browser (Playwright /
//    Chromium) with the flag-bearing session cookie, so a working payload executes
//    exactly as it would for a human agent (see src/bot.ts). ──
const collected: { at: number; value: string }[] = [];

// Returns false if the bot pool was too busy (caller reports "try again").
function agentVisit(pathQuery: string): Promise<boolean> {
  return botVisit({ port: PORT, path: pathQuery, flag: FLAG, httpOnly: SEC_LEVEL === 'impossible' });
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // /api/report also accepts form posts (curl -d / Burp)
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── GET /search — the reflected-XSS sink (server-rendered HTML) ──
  app.get('/search', async (req, reply) => {
    const q = String((req.query as any)?.q ?? '');
    if (SEC_LEVEL === 'impossible') {
      // Defense-in-depth: a strict CSP blocks inline script execution and off-origin
      // beacons even if a reflection were missed. (The encoding above is the real fix.)
      reply.header(
        'content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'",
      );
    }
    return reply.type('text/html; charset=utf-8').send(resultsPage(q));
  });

  // ── GET /api/search — the SAFE JSON search the SPA renders (React auto-escapes) ──
  app.get('/api/search', async (req) => {
    const q = String((req.query as any)?.q ?? '');
    const needle = q.toLowerCase();
    const results = q
      ? ARTICLES.filter((a) => a.title.toLowerCase().includes(needle) || a.body.toLowerCase().includes(needle))
      : ARTICLES;
    return { ok: true, q, results };
  });

  // ── POST /api/report — hand a link to a support agent (the XSS-triggering bot) ──
  app.post('/api/report', async (req, reply) => {
    const raw = String(((req.body || {}) as any).url || '');
    let pathQuery = '/';
    try {
      const u = new URL(raw, `http://127.0.0.1:${PORT}`);
      pathQuery = u.pathname + u.search; // same-origin path only
    } catch {
      /* keep '/' */
    }
    const ran = await agentVisit(pathQuery);
    if (!ran) {
      return reply.status(429).send({ ok: false, message: 'Support agents are busy — try again in a moment.' });
    }
    return reply.send({ ok: true, message: 'A support agent has reviewed your link.' });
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

  // ── GET /api/collected — what the agent's browser leaked back (the SPA polls this) ──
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
  app.log.info(`lab-06 reflected-xss up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
