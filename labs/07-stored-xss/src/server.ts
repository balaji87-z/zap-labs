// ZAP-LABS · Lab 07 — Stored XSS ("Chatter" community message board).
//
// A realistic React message board (Vite + React + Tailwind) on this Fastify API. The
// SPA feed is only the chrome — React auto-escapes, so it is never the sink. The ACTUAL
// vulnerability is the SERVER-RENDERED moderation page GET /board, which lists every
// STORED message as raw HTML. Unlike reflected XSS there is no attacker-controlled URL:
// you POST a message once (POST /api/comments) and it PERSISTS; the payload then fires
// every time the page is rendered. You summon a human MODERATOR via POST /api/review;
// a headless moderator (real Chromium via Playwright) opens /board carrying a non-HttpOnly `flag=FLAG{…}`
// session cookie, your stored JS reads document.cookie and beacons it to /collect, and
// you read the stolen value back from GET /api/collected (the in-app "Activity" console).
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a
// secure reference with no bypass (unscored, "study the fix"):
//   low    — the message is stored and rendered into the board with NO encoding.
//            Classic <script>…</script> persists and runs.
//   medium — a blacklist strips <script> tags, but the regex is CASE-SENSITIVE (the dev
//            forgot the /i flag), so it only removes lowercase tags. Mixed case survives:
//            <ScRiPt>…</ScRiPt> is left untouched and HTML tag names are case-insensitive,
//            so it runs. (A classic "blacklists are brittle" bypass.)
//   high   — the message body IS correctly HTML-entity-encoded (tag injection is dead),
//            BUT the board also serializes the LATEST message into an inline hydration
//            script for a live counter — and that path builds the JSON by raw string
//            concatenation. A stored "</script>" closes the hydration <script> at parse
//            time, and a following <script> you supply runs as a sibling:
//              </script><script>…your js…</script>
//            (Note: even JSON.stringify would NOT save this — it does not escape "<".)
//   impossible — every context is encoded correctly (body entity-encoded, the hydration
//            value via JSON.stringify with "<" escaped to < so it can't close the
//            tag), a strict CSP blocks inline script + off-origin beacons, and the
//            session cookie is HttpOnly (unreadable from JS). Nothing detonates → no
//            flag. The lesson: encode per output context; CSP + HttpOnly are
//            defense-in-depth, not the primary fix.
//
// The flag is injected per instance via FLAG (the moderator's session cookie value).

import path from 'path';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { botVisit } from './bot';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{stored_xss_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── The persistent store: messages survive across requests (that's what makes this
//    STORED XSS). Seeded with a couple of benign posts; capped so it can't grow forever.
interface Message { id: number; author: string; body: string; at: number }
const messages: Message[] = [
  { id: 1, author: 'Priya', body: 'Loving the new dashboard — the dark theme is gorgeous.', at: Date.now() - 800000 },
  { id: 2, author: 'Marcus', body: 'Any plans for a mobile app? Would use it daily.', at: Date.now() - 400000 },
  { id: 3, author: 'Lena', body: 'Small typo on the pricing page: "montly" should be "monthly".', at: Date.now() - 100000 },
];
let seq = messages.length;
const MAX_MESSAGES = 200;

// ── Output-encoding helpers (the difference between the tiers) ──
const encHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// medium's flawed defence: strip <script> tags — but the regex is CASE-SENSITIVE (no /i
// flag), so only lowercase tags are removed. Mixed-case <ScRiPt> slips through.
const stripScriptCaseSensitive = (s: string) => s.replace(/<\/?script[^>]*>/g, '');
// The SAFE serializer for the hydration JSON string: JSON-encode AND escape "<" so a
// stored "</script>" can't terminate the inline <script> at parse time.
const safeJsScalar = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c');

// How a stored message body is rendered into the board HTML for this tier.
function renderBody(body: string): string {
  if (SEC_LEVEL === 'low') return body;                              // raw
  if (SEC_LEVEL === 'medium') return stripScriptCaseSensitive(body); // brittle blacklist
  return encHtml(body);                                              // high / impossible: safe body
}
// How the latest message is embedded in the inline hydration <script>.
function renderHydration(latest: string): string {
  // high regressed this to raw string concatenation — the forgotten second sink. A
  // stored "</script>" breaks out of the inline script at HTML-parse time.
  if (SEC_LEVEL === 'high') return `{"count": ${messages.length}, "latest": "${latest}"}`;
  return `{"count": ${messages.length}, "latest": ${safeJsScalar(latest)}}`; // low/medium/impossible: safe
}

// The server-rendered board — this IS the stored-XSS surface (what the moderator opens).
function boardPage(): string {
  const latest = messages.length ? messages[messages.length - 1].body : '';
  const rows = messages
    .map(
      (m) => `<article class="msg">
      <div class="meta"><span class="who">${encHtml(m.author)}</span><span class="when">#${m.id}</span></div>
      <div class="text">${renderBody(m.body)}</div>
    </article>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chatter — Moderation queue</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.5 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#cbd5e1;
    background:#0a0710;background-image:radial-gradient(60rem 60rem at 10% -10%,rgba(244,63,94,.14),transparent 60%),radial-gradient(50rem 50rem at 100% 0%,rgba(251,113,133,.10),transparent 55%);background-attachment:fixed}
  header{display:flex;align-items:center;gap:.6rem;padding:16px 28px;border-bottom:1px solid #2a1622}
  .logo{display:grid;place-items:center;height:30px;width:30px;border-radius:8px;background:#f43f5e;color:#2a0510;font-weight:800}
  .brand{font-weight:700;color:#e2e8f0}.brand span{color:#fb7185}
  .tag{margin-left:auto;font:11px ui-monospace,monospace;color:#fb7185;border:1px solid #4a1d2b;border-radius:999px;padding:3px 10px}
  main{max-width:760px;margin:0 auto;padding:28px 24px}
  h1{font-size:18px;color:#e2e8f0;margin:0 0 4px}
  .lead{color:#94a3b8;font-size:13px;margin:0 0 20px}
  .msg{padding:14px 16px;border:1px solid #2a1622;border-radius:12px;background:#140a11;margin-bottom:12px}
  .meta{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
  .who{font-weight:600;color:#e2e8f0;font-size:13px}
  .when{font:11px ui-monospace,monospace;color:#7c6069}
  .text{color:#cbd5e1;font-size:14px}
  a{color:#fb7185}
</style></head>
<body>
<header><div class="logo">C</div><div class="brand">Chat<span>ter</span></div><span class="tag">moderator view</span></header>
<main>
  <h1>Moderation queue</h1>
  <p class="lead">${messages.length} message(s) awaiting review. Newest last.</p>
  ${rows || '<p class="lead">The board is empty.</p>'}
  <p class="lead" style="margin-top:24px"><a href="/">← Back to Chatter</a></p>
</main>
<script>window.__CHATTER__ = ${renderHydration(latest)};
  // live counter: show how many messages are queued (demo only)
  try { document.title = 'Chatter — ' + window.__CHATTER__.count + ' queued'; } catch (e) {}
</script>
</body></html>`;
}

// ── The moderator bot: opens the board in REAL Chromium (Playwright) with the flag-
//    bearing session cookie, so a stored payload executes against a privileged user
//    exactly as it would for a human moderator (see src/bot.ts). ──
const collected: { at: number; value: string }[] = [];

// Stored XSS: the moderator always opens the SAME queue (/board) — no attacker URL
// needed. Returns false if the bot pool is at capacity (caller reports "try again").
function moderatorVisit(): Promise<boolean> {
  return botVisit({ port: PORT, path: '/board', flag: FLAG, httpOnly: SEC_LEVEL === 'impossible' });
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // endpoints also accept form posts (curl -d / Burp)
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── GET /board — the stored-XSS sink (server-rendered HTML of every stored message) ──
  app.get('/board', async (_req, reply) => {
    if (SEC_LEVEL === 'impossible') {
      // Defense-in-depth: a strict CSP blocks inline script execution and off-origin
      // beacons even if an encoding were missed. (The encoding above is the real fix.)
      reply.header(
        'content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'",
      );
    }
    return reply.type('text/html; charset=utf-8').send(boardPage());
  });

  // ── POST /api/comments — store a message (the PERSISTENCE step). Always succeeds;
  //    the write is not the vuln — the later render of the stored value is. ──
  app.post('/api/comments', async (req, reply) => {
    const b = (req.body || {}) as any;
    const author = String(b.author ?? '').slice(0, 60).trim() || 'anonymous';
    const body = String(b.message ?? b.body ?? '').slice(0, 2000);
    if (!body) return reply.status(400).send({ ok: false, error: 'message is required' });
    const msg: Message = { id: ++seq, author, body, at: Date.now() };
    messages.push(msg);
    while (messages.length > MAX_MESSAGES) messages.shift();
    return reply.send({ ok: true, id: msg.id });
  });

  // ── GET /api/comments — the SAFE JSON feed the SPA renders (React auto-escapes) ──
  app.get('/api/comments', async () => ({
    ok: true,
    messages: messages.slice(-50).map((m) => ({ id: m.id, author: m.author, body: m.body, at: m.at })),
  }));

  // ── POST /api/review — summon a moderator to clear the queue (the XSS trigger). No
  //    URL is taken from the client: stored XSS fires on the fixed moderation page. ──
  app.post('/api/review', async (_req, reply) => {
    const ran = await moderatorVisit();
    if (!ran) {
      return reply.status(429).send({ ok: false, message: 'Moderators are busy — try again in a moment.' });
    }
    return reply.send({ ok: true, message: 'A moderator has reviewed the queue.' });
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

  // ── GET /api/collected — what the moderator's browser leaked back (the SPA polls this) ──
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
  app.log.info(`lab-07 stored-xss up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
