# ZAP-LABS

A self-hosted **web-security training platform** — a mini PortSwigger/HTB. Learners launch
deliberately-vulnerable web apps as **per-user, ephemeral Docker containers**, exploit them to reveal
a per-instance `FLAG{…}`, and submit it back to score points, earn ZAP-coins, and climb a leaderboard.

> **Deep dive:** `summary.md` is the full engineering handoff (architecture, every lab, every bug &
> fix, verification status). `docs/` has the generated lab catalog + architecture notes. This README
> is the front door.

## What's here

- **Control plane** — a Node/Express server (`server/`) with a Dockerode-based lab manager that
  launches/reaps hardened containers, plus a service-role scoring + ZAP-coin economy backed by Supabase.
- **Labs** (`labs/NN-*`) — 20 built vulnerable targets across SQL injection, XSS, access control,
  file upload, path traversal, command injection, SSRF, JWT, and business logic. Each is a Vite+React SPA over a Fastify JSON API, with a 4-tier `SEC_LEVEL` model
  (`low`/`medium`/`high` all solvable + scored; `impossible` is the secure reference).
- **Front-end** (`index.html`, `js/`, `css/`) — a static multi-page SPA (auth, dashboard, launch
  modal, hints, walkthroughs, leaderboard).

| module | labs |
|--------|------|
| Auth | 01 credential-stuffing · 02 session-fixation |
| SQL injection | 03 union · 04 blind · 05 second-order |
| XSS (real Chromium bots) | 06 reflected · 07 stored · 08 DOM · 09 filter-bypass |
| Access control | 10 IDOR · 11 vertical priv-esc |
| File upload | 12 unrestricted-upload (SSTI) · 13 content-type-bypass |
| Path traversal | 14 directory-traversal · 15 null-byte-bypass |
| Command injection | 16 command-injection · 17 blind-command-injection |
| SSRF | 18 ssrf-internal-discovery |
| JWT | 19 jwt-auth-bypass |
| Business logic | 20 price-manipulation |

## Prerequisites

- **Node** 20+ · **Docker** (Desktop or Engine) running · **Bash** (Git Bash on Windows) for the smoke harness.
- Docker/`gh` may not be on `PATH` on Windows — see `summary.md` §2 for the full-path invocations.

## Run the platform

```bash
npm install
npm start                 # http://localhost:3000  (server/index.js)
```

`GET /healthz` → `{ok, configured, uptime}` is a fast liveness probe for load balancers / uptime
monitors. Set secrets in a gitignored `.env` (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `RESEND_API_KEY`) to enable
auth/scoring/coins; without them the app runs in a local dev mode (walkthroughs free, no persistence).
Apply the database schema once by running **`supabase_setup.sql`** in the Supabase SQL editor (the
single canonical migration; older piecemeal files live in `supabase/legacy/`).

## Build & test the labs

```bash
# Build every lab image (derives dir/image from server/labs.js)
bash labs/build-all.sh [filter]

# Smoke test: build each image, run every tier, assert flag captured / defense held
bash labs/smoke-test.sh [filter]      # e.g. '12' runs only lab 12; no filter = all (77 checks)

npm test                              # unit tests: scoring, coins, rate-limiter, locks, wallet, pickBest
node labs/sync-shared.mjs --check     # fail if any lab's shared file drifted from labs/_shared/
node labs/spa-smoke.mjs [filter]      # real-browser render check (needs built images + npx playwright install chromium)
```

Operators can open **`/admin.html`** for a read-only overview (live instances + completion stats),
gated on a `role='admin'` row in `public.users`.

## Add a lab

Scaffold one with `node labs/create-lab.mjs <NN> <suffix> <slug> ["Title"]` (clones `labs/_template`,
replaces placeholders, prints the registration snippets), or `cp -r` the closest sibling
(`labs/12-unrestricted-upload` for a light upload/authz lab;
`labs/13-content-type-bypass` or `labs/09-filter-bypass-xss` for a Chromium-bot XSS-style lab;
`labs/05-second-order-injection` for a DB lab), strip build artefacts, implement the 4 tiers +
`impossible`, write `smoke.sh` (with `SMOKE_NEG`) and a detailed `SOLUTION.md`, then register in
**three** places: `server/labs.js` (flag + container), `js/labs-data.js` (tiers + hints + impossible),
and `labs/smoke-test.sh` (the `LABS` line). See `labs/_template/` and `summary.md` §5. Files common
to many labs (`bot.ts`, `FlagBanner.tsx`, `postcss`/`tsconfig`/`.dockerignore`, `copy-public.mjs`)
have a single source of truth in **`labs/_shared/`** — edit there, then `node labs/sync-shared.mjs`.

## Security model

- Real flags are **per-instance random**, injected via the `FLAG` env at launch, and never reach the
  client bundle or `js/labs-data.js` (SOLUTION.md files contain only `FLAG{…}` placeholders).
- Lab containers are hardened: cap-drop ALL, no-new-privileges, ephemeral, mem/pids limits, read-only
  rootfs (except where a DB/Chromium needs a writable path), and an isolated network.
- Flag submission is validated **server-side** with the service role; RLS keeps clients select-own only.
- `.env` holds real secrets — gitignored, never commit.
