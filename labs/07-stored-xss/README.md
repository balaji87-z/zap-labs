# ZAP-LABS · Lab 07 — Stored XSS ("Chatter")

A community message board. Anyone posts a public message (`POST /api/comments`) that is
**persisted**; a moderator bot (real Chromium via Playwright) later opens the server-rendered moderation queue
`GET /board` — which lists every stored message as raw HTML — carrying a `flag=FLAG{…}`
session cookie. A stored `<script>` runs in the moderator's browser, reads
`document.cookie`, and beacons it to `/collect`; you read it back from `/api/collected`.

Unlike Lab 06 (reflected), there is **no attacker URL** — the payload fires purely
because it was stored and re-rendered. Same real-browser admin-bot pattern as lab 06 (see `src/bot.ts`).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Chatter", rose). The
  in-app feed renders via `GET /api/comments` and React **auto-escapes**, so it is *not*
  the sink — it's the chrome. Tabs: Message Board · Summon Moderator · Activity Monitor.
- **Backend** — `src/server.ts`: Fastify JSON API + `@fastify/static` (SPA fallback). The
  vulnerability is the server-rendered `GET /board`.

## The 4-tier `SEC_LEVEL` model

| level        | body sink (message list)            | hydration sink (`window.__CHATTER__`) | solve |
|--------------|-------------------------------------|----------------------------------------|-------|
| `low`        | raw                                 | safe                                   | `<script>…</script>` in the message |
| `medium`     | **case-sensitive** `<script>` strip | safe                                   | mixed case `<ScRiPt>…</ScRiPt>` |
| `high`       | HTML-entity-encoded (dead)          | **raw concat** (`</script>` breakout)  | `</script><script>…</script>` |
| `impossible` | HTML-encoded                        | `JSON.stringify` + `<`→`<`         | none — plus CSP + HttpOnly cookie |

Teaching point at high: even `JSON.stringify` does **not** escape `<` / `/`, so a stored
`</script>` still closes the inline script. The real fix escapes `<`→`<`.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 07` — expect low/medium/high → flag, impossible → none,
  plus two negatives (medium blocks the lowercase `<script>`, high blocks the mixed-case
  one). Bundles real Chromium → `runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 }`
  in `server/labs.js`; the moderator-bot endpoint is concurrency-capped (`MAX_CONCURRENT_BOTS`).

See `SOLUTION.md` for the full beginner walkthrough.
