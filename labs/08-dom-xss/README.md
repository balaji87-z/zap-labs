# ZAP-LABS · Lab 08 — DOM-based XSS ("Driftpad")

A note sharer with **no database** — the note rides in the URL `#fragment` and is
rendered by client-side JS on `GET /view`. The payload is **never sent to the server**
(fragments aren't); the bug is purely `location.hash` (source) → `element.innerHTML`
(sink) in the page's own inline script. A reviewer bot (real Chromium via Playwright) opens
a shared `/view#…` link carrying a `flag=FLAG{…}` cookie; the injected JS reads
`document.cookie` and beacons it to `/collect`; you read it back from `/api/collected`.

Same real-browser bot pattern as labs 06/07 (see `src/bot.ts`), but the vector is DOM-based
and the detonating element is an auto-firing handler like **`<svg onload>`** (a bare
`<script>` set via innerHTML never runs — a real-browser rule). Impossible uses a
**nonce-based CSP** so the page's own textContent sink still renders while injected inline
scripts are blocked.

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Driftpad", violet).
  Tabs: Compose (build a `/view#…` link) · Share with Reviewer (trigger the bot) ·
  Activity Monitor (beacons + flag). React is chrome only.
- **Backend** — `src/server.ts`: Fastify serving the SPA + `GET /view` (the sink page,
  with a per-tier inline script), `POST /api/report` (reviewer bot), `GET /collect`,
  `GET /api/collected`. The server does **zero** reflection of the payload.

## The 4-tier `SEC_LEVEL` model (source `location.hash` → sink `innerHTML`)

| level        | client-side handling                                        | solve |
|--------------|-------------------------------------------------------------|-------|
| `low`        | `innerHTML = decodeURIComponent(hash)`                      | `<svg onload=…>` |
| `medium`     | decode, then strip `<script>`/`<svg>` tags                  | `<details open ontoggle=…>` (forgotten element) |
| `high`       | strip tags + `on\w+=` **on the still-encoded** hash, decode after | URL-encode the payload so `onload%3D` slips the filter |
| `impossible` | `textContent` (never parses HTML) + CSP + HttpOnly cookie   | none |

The high tier teaches the **sanitise-before-decode** order bug; impossible teaches that
DOM XSS is fixed at the **sink** (`textContent`), not with denylists/encoding.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 08` — low/medium/high → flag, impossible → none, plus
  two negatives (medium strips the low `<svg>`; high catches a non-encoded `onload=`).
  bundles real Chromium → `runtime: { memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 }`; the reviewer-bot endpoint is concurrency-
  capped (`MAX_CONCURRENT_BOTS`).

See `SOLUTION.md` for the full beginner walkthrough.
