// ZAP-LABS · Lab 08 — DOM-based XSS ("Driftpad" — notes that live in the link).
//
// Driftpad shares notes WITHOUT a server database: the note content rides in the URL
// fragment (#…), and a client-side script on GET /view reads location.hash and renders
// it. That means the vulnerability is purely in the browser — the payload after "#" is
// NEVER sent to the server (open DevTools' Network tab: the fragment isn't in the
// request). This is DOM-based XSS: an untrusted SOURCE (location.hash) flows into a
// dangerous SINK (element.innerHTML) with no safe encoding. Unlike labs 06/07, the
// server never sees or reflects the payload; only the client's own JS does.
//
// The React SPA is the chrome (compose a note → get a shareable /view#… link → send it
// to a reviewer). The ACTUAL sink is the server-rendered /view page's inline script.
// The flag is a reviewer bot's non-HttpOnly `flag=FLAG{…}` session cookie: you send a
// crafted /view#… link via POST /api/report, a headless reviewer (real Chromium via Playwright) opens it, your
// injected JS reads document.cookie and beacons it to /collect, and you read it back
// from GET /api/collected (the in-app "Activity Monitor").
//
// SEC_LEVEL — every scored level (low/medium/high) is SOLVABLE; `impossible` is a
// secure reference with no bypass (unscored, "study the fix"):
//   low    — the fragment is decoded and written straight to innerHTML. Classic DOM XSS:
//            #<svg onload=…> runs. (Note: innerHTML never runs a bare <script>, so the
//            vector is an auto-firing element like <svg onload> / <img onerror>.)
//   medium — a client-side blacklist strips <script> and <svg> tags after decoding.
//            But a tag blacklist is never complete — other elements auto-run handlers:
//            <details open ontoggle=…> sails straight through.
//   high   — a stronger filter strips <script>/<svg> tags AND on…= event handlers, BUT
//            it sanitises the STILL-ENCODED fragment and decodes AFTERWARDS. Because the
//            filter runs before decoding, URL-encode your payload (…onload%3D…) and it
//            passes the filter untouched, then decodeURIComponent revives it at the sink.
//   impossible — the fragment is rendered with textContent (never parsed as HTML), so no
//            markup is ever interpreted; plus a strict CSP and an HttpOnly cookie. No
//            sink detonates. Lesson: DOM XSS is fixed at the SINK — don't hand untrusted
//            data to innerHTML; use textContent / safe DOM APIs. Sanitising before
//            decoding (or blacklisting tags) is not enough.
//
// The flag is injected per instance via FLAG (the reviewer's session cookie value).

import path from 'path';
import { randomBytes } from 'crypto';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fstatic from '@fastify/static';
import { botVisit } from './bot';

type Level = 'low' | 'medium' | 'high' | 'impossible';
const SEC_LEVEL = (['low', 'medium', 'high', 'impossible'].includes(process.env.SEC_LEVEL || '')
  ? process.env.SEC_LEVEL : 'low') as Level;
const PORT = Number(process.env.PORT || 3000);
const FLAG = process.env.FLAG || 'FLAG{dom_xss_local_dev}';
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(process.cwd(), 'public');

// ── The client-side source→sink, baked per tier into the /view page's inline <script>.
//    This is DOM XSS: it runs in the visitor's browser and reads location.hash (the
//    SOURCE) directly — the server does no reflection at all. The tier changes only how
//    (and whether) the value is neutralised before hitting innerHTML (the SINK).
const EMPTY_MSG = 'Paste a Driftpad link — your note lives after the # and renders here in your browser.';
function sinkScript(): string {
  if (SEC_LEVEL === 'low') {
    // Raw: decode the fragment and drop it straight into innerHTML.
    return `
      var raw = location.hash.slice(1);
      if (!raw) { out.textContent = ${JSON.stringify(EMPTY_MSG)}; return; }
      var decoded; try { decoded = decodeURIComponent(raw); } catch (e) { decoded = raw; }
      out.innerHTML = decoded;`;
  }
  if (SEC_LEVEL === 'medium') {
    // Decode, THEN strip <script>/<svg> tags. Correct order, but a tag blacklist misses
    // other handler-bearing elements (e.g. <details ontoggle>).
    return `
      var raw = location.hash.slice(1);
      if (!raw) { out.textContent = ${JSON.stringify(EMPTY_MSG)}; return; }
      var decoded; try { decoded = decodeURIComponent(raw); } catch (e) { decoded = raw; }
      out.innerHTML = decoded.replace(/<\\/?(?:script|svg)[^>]*>/gi, '');`;
  }
  if (SEC_LEVEL === 'high') {
    // ORDER BUG: sanitise the STILL-ENCODED fragment (strip tags + on…= handlers), then
    // decode. A URL-encoded payload hides "onload=" (→ "onload%3D") from the filter, and
    // decodeURIComponent revives it at the sink.
    return `
      var raw = location.hash.slice(1);
      if (!raw) { out.textContent = ${JSON.stringify(EMPTY_MSG)}; return; }
      var cleaned = raw.replace(/<\\/?(?:script|svg)[^>]*>/gi, '').replace(/on\\w+\\s*=/gi, '');
      var decoded; try { decoded = decodeURIComponent(cleaned); } catch (e) { decoded = cleaned; }
      out.innerHTML = decoded;`;
  }
  // impossible: render as TEXT — the fragment is never parsed as HTML.
  return `
      var raw = location.hash.slice(1);
      if (!raw) { out.textContent = ${JSON.stringify(EMPTY_MSG)}; return; }
      var decoded; try { decoded = decodeURIComponent(raw); } catch (e) { decoded = raw; }
      out.textContent = decoded;`;
}

// The server-rendered preview page. The server ships the SAME static HTML for every
// request — the payload only ever exists client-side, in location.hash. The legit sink
// script carries a per-response `nonce` so that, on `impossible`, the CSP can allow THIS
// script (so the note still renders via the safe textContent sink) while blocking any
// injected inline script — the realistic modern CSP pattern.
function viewPage(nonce: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Driftpad — Preview</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.6 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#cbd5e1;
    background:#0b0a14;background-image:radial-gradient(60rem 60rem at 12% -10%,rgba(139,92,246,.16),transparent 60%),radial-gradient(50rem 50rem at 100% 0%,rgba(167,139,250,.10),transparent 55%);background-attachment:fixed}
  header{display:flex;align-items:center;gap:.6rem;padding:16px 28px;border-bottom:1px solid #241d3a}
  .logo{display:grid;place-items:center;height:30px;width:30px;border-radius:8px;background:#8b5cf6;color:#160a2e;font-weight:800}
  .brand{font-weight:700;color:#e2e8f0}.brand span{color:#a78bfa}
  .tag{margin-left:auto;font:11px ui-monospace,monospace;color:#a78bfa;border:1px solid #3a2d5c;border-radius:999px;padding:3px 10px}
  main{max-width:760px;margin:0 auto;padding:32px 24px}
  h1{font-size:18px;color:#e2e8f0;margin:0 0 4px}
  .lead{color:#94a3b8;font-size:13px;margin:0 0 18px}
  .note{padding:18px 20px;border:1px solid #241d3a;border-radius:14px;background:#141024;min-height:90px;word-break:break-word}
  a{color:#a78bfa}
  .foot{margin-top:22px;font:12px ui-monospace,monospace;color:#6d6489}
</style></head>
<body>
<header><div class="logo">D</div><div class="brand">Drift<span>pad</span></div><span class="tag">client-side preview</span></header>
<main>
  <h1>Note preview</h1>
  <p class="lead">This note is rendered entirely in your browser from the link's fragment — nothing was sent to our servers.</p>
  <div class="note" id="out"></div>
  <p class="foot"><a href="/">← Back to Driftpad</a></p>
</main>
<script nonce="${nonce}">
  (function () {
    var out = document.getElementById('out');
    ${sinkScript()}
  })();
</script>
</body></html>`;
}

// ── The reviewer bot: opens the shared /view#… link in REAL Chromium (Playwright) with
//    the flag-bearing cookie, so the client-side DOM-XSS payload executes exactly as in a
//    real browser — the #fragment is preserved and read by the page's own JS (see
//    src/bot.ts). ──
const collected: { at: number; value: string }[] = [];

// Returns false if the bot pool was too busy (caller reports "try again"). The #fragment
// in `pathQuery` is the payload — a real browser sets location.hash from it before the
// page's inline sink script runs.
function reviewerVisit(pathQuery: string): Promise<boolean> {
  return botVisit({ port: PORT, path: pathQuery, flag: FLAG, httpOnly: SEC_LEVEL === 'impossible' });
}

async function main() {
  const app = Fastify({ trustProxy: true });
  await app.register(formbody); // /api/report also accepts form posts (curl -d / Burp)
  await app.register(fstatic, { root: PUBLIC_DIR, wildcard: false });

  // ── GET /view — the DOM-XSS surface. The HTML is identical for everyone; the payload
  //    lives only in the client's location.hash. ──
  app.get('/view', async (_req, reply) => {
    const nonce = randomBytes(16).toString('base64');
    if (SEC_LEVEL === 'impossible') {
      // Defense-in-depth: a nonce-based CSP allows THIS page's own sink script (so the
      // note still renders via the safe textContent sink) while blocking any injected
      // inline script + off-origin beacons. (Using textContent is the real fix.)
      reply.header(
        'content-security-policy',
        `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'`,
      );
    }
    return reply.type('text/html; charset=utf-8').send(viewPage(nonce));
  });

  // ── POST /api/report — hand a shared link to a reviewer (the DOM-XSS-triggering bot) ──
  app.post('/api/report', async (req, reply) => {
    const raw = String(((req.body || {}) as any).url || '');
    let pathQuery = '/view';
    try {
      const u = new URL(raw, `http://127.0.0.1:${PORT}`);
      pathQuery = u.pathname + u.search + u.hash; // KEEP the #fragment — it's the payload
    } catch {
      /* keep '/view' */
    }
    const ran = await reviewerVisit(pathQuery);
    if (!ran) {
      return reply.status(429).send({ ok: false, message: 'Reviewers are busy — try again in a moment.' });
    }
    return reply.send({ ok: true, message: 'A reviewer has opened your link.' });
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

  // ── GET /api/collected — what the reviewer's browser leaked back (the SPA polls this) ──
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
  app.log.info(`lab-08 dom-xss up on :${PORT} (SEC_LEVEL=${SEC_LEVEL})`);
}

main().catch((err) => { console.error(err); process.exit(1); });
