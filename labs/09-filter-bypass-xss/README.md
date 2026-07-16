# ZAP-LABS · Lab 09 — Filter-Bypass XSS ("Sentinel")

A WAF-protected help center with **no database**. `GET /s?q=…` reflects your search term
into a server-rendered results page (raw HTML on the scored tiers) — but a homegrown
**"Sentinel WAF"** inspects every request first and shows a "🛡 blocked" page if it matches
a rule. The whole lab is about **out-encoding the filter**, not finding the sink. A support-
admin bot (real Chromium via Playwright) opens a reported `/s?q=…` link carrying a
`flag=FLAG{…}` cookie; the injected handler reads `document.cookie` and beacons it to
`/collect`; you read it back from `/api/collected`.

Same real-browser bot pattern as labs 06/07/08 (see `src/bot.ts`). Executing vectors are
**auto-firing handlers** (`<svg onload>`, `<details ontoggle>`); the encoding tricks are
whitespace-before-`=` (dodges a `on\w+=` regex) and **HTML entities inside an attribute
value** (`docum&#101;nt.cooki&#101;` — dodges a `document`/`cookie` content rule, then the
browser decodes it back).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Sentinel", rose/red).
  Tabs: Help Center (build a `/s?q=…` link) · Report to Admin (trigger the bot) · Threat
  Monitor (beacons + flag). React is chrome only.
- **Backend** — `src/server.ts`: Fastify serving the SPA + `GET /s` (the WAF-guarded
  reflected sink), `POST /api/report` (admin bot), `GET /collect`, `GET /api/collected`.

## The 4-tier `SEC_LEVEL` model (defeat the `wafBlocks()` blacklist)

| level        | Sentinel WAF rule                                          | solve (encoding trick) |
|--------------|-----------------------------------------------------------|------------------------|
| `low`        | blocks `/<script/i` only                                  | other vector: `<svg onload=…>` |
| `medium`     | + `<svg>`/`<img>` tags + `on\w+=` (handler glued to `=`)   | space before `=`: `<details open ontoggle =…>` |
| `high`       | keeps medium rules + a `document`/`cookie` content rule    | space handler + entity-encode keywords in the value: `…encodeURIComponent(docum&#101;nt.cooki&#101;)…` |
| `impossible` | HTML-encode the reflection (real fix) + CSP + HttpOnly     | none |

The WAF scans **raw request bytes and never HTML-decodes**, while browsers decode entities
inside attribute **values** — that gap is the high-tier lesson. Impossible drops the WAF
entirely and fixes it with **contextual output encoding**.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 09` — low/medium/high → flag, impossible → none, plus two
  negatives (medium blocks the low `<svg onload>`; high blocks the medium space-before-`=`).
  bundles real Chromium → `runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 }`; the admin-bot endpoint is concurrency-capped
  (`MAX_CONCURRENT_BOTS`).

See `SOLUTION.md` for the full beginner walkthrough.
