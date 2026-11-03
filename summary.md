# ZAP-LABS — Project Handoff & Codebase Summary

> **Purpose of this document:** a complete, self-contained brief so a fresh chat (or a new
> engineer) can understand the ZAP-LABS codebase, everything built so far, how to build/run/
> test it, every notable bug and its fix, and what to do next — without re-deriving it all.
>
> **Repo root:** `/home/kali/Downloads/ascii-matrix-bg` (**migrated Windows → Linux/Kali 2026-07-24** — see §18; older sections still say `D:\ascii-matrix-bg` / PowerShell)  ·  **Platform:** Kali Linux, zsh, native Docker 29.5  ·  **Date of this snapshot:** 2026-08-25
> **Status:** **ALL 20 web-app labs complete and verified** — full bash suite **119/119** (0 failed;
> re-run in full this session across labs 1–20). Lab 20 — **Business Logic / Price Manipulation ("Cartflow"), 45 pts — is the
> CAPSTONE and the last unbuilt lab** (§6, Lab 20). Modules: auth (1–2), SQLi (3–5), XSS (6–9),
> access-control (10–11), upload (12–13), traversal (14–15), command-injection (16–17), SSRF (18), JWT (19),
> business-logic (20). Earlier status (labs 1–14) preserved below for history.
> SQL-injection module (labs 3–5) done; **XSS module COMPLETE** — **Lab 6 (Reflected)** + **Lab 7 (Stored)** +
> **Lab 8 (DOM-based)** + **Lab 9 (Filter-bypass)** built. **Access-control module: Lab 10 (Horizontal
> priv-esc / IDOR) + Lab 11 (Vertical priv-esc / broken function-level authz) built** (first non-XSS labs).
> **Upload module: Lab 12 (Unrestricted File Upload → SSTI → RCE, "Snapline") + Lab 13 (Content-Type
> Bypass → stored XSS via uploaded SVG, "Pixelvault", real Chromium moderator bot) built** (6/6 each);
> Lab 12 given a real-app pass — drag-drop file upload, served-back uploads + file manager, quota (§6).
> **Traversal module started: Lab 14 (Basic Directory Traversal, "Docket") built** (6/6 smoke).
> **XSS victim bots migrated jsdom → real headless Chromium (Playwright)** so every XSS vector
> behaves like a real browser (§6.1); labs 6–9 re-smoked 6/6 each.
> Labs 1/2/5 hardened (unbounded-map caps, username uniqueness); ZAP-coins economy added (§4.6).
> **Now under git + pushed to a PRIVATE GitHub repo** (`balaji87-z/zap-labs`); **Chromium deduped into a
> shared base image** (~5 GB reclaimed, §6.1); **control-plane hardened** (rate-limit, body cap, wider flag,
> concurrency races closed — §4.7).
> **Removed (2026-07-21):** the Cloudflare Tunnel deploy kit (`deploy/cloudflare/`) and the
> `ROUTING_MODE=proxy` single-origin reverse proxy (`server/lab-manager/proxy.js` + its `/i/<token>/`
> mount and manager branch), reverting commits `f9c2fed` and `47a4c26`. Routing is back to two modes:
> **`port`** (default, local dev) and **`traefik`** (real Linux host). Tests still 11/11.
> **Internet access:** ngrok permanent tunnel (`./start.sh` / `./stop.sh`) —
> `https://recreate-swaddling-swimwear.ngrok-free.dev` (see §21.1, §21.6).

---

## 1. What ZAP-LABS is

ZAP-LABS is a **hosted web-security training platform** (think a hosted mini-PortSwigger/HTB with dedicated lab infrastructure).
It runs on a decoupled multi-server architecture separating the web platform / control plane from the lab execution host.

It has two tracks:

- **Web-app labs (`LABS`)** — vulnerable web apps that run as **per-user, ephemeral Docker
  containers** on a dedicated lab execution server, orchestrated by the control plane via Dockerode
  (local socket or remote `DOCKER_HOST`). Each instance gets a **per-instance random flag**.
- **Machine labs (`MACHINES`: Kali / VulnHub / Windows AD)** — intended to run as **Proxmox
  KVM VMs** on a separate hypervisor cluster (can't be containers). Front-end only so far; orchestration is a later phase.

A learner opens the SPA, launches a lab (gets an isolated container URL via Traefik routing), exploits it to reveal a
`FLAG{...}`, and submits the flag back in ZAP-LABS to score points. Kali tools (Burp, hydra,
ffuf, sqlmap, nmap) work against these because they are real HTTP services.

---

## 2. Environment & tooling (READ THIS FIRST)

- **Primary working dir:** `D:\ascii-matrix-bg` (**now a git repo**, `main`, pushed to the private
  GitHub repo `balaji87-z/zap-labs` — see §11).
- **`gh` CLI** at `C:\Program Files\GitHub CLI\gh.exe` (not on PATH), authenticated as `balaji87-z`.
  Git is configured to use it as the credential helper (`gh auth setup-git`), so `git push` is
  non-interactive; push over HTTPS is just slow — run it backgrounded if it exceeds 2 min.
- **Shell:** PowerShell 7 (`pwsh`). `&&`/`||` work.
- **Docker CLI is NOT on PATH.** Invoke via the full path:
  `C:\Program Files\Docker\Docker\resources\bin\docker.exe`
  (Docker Desktop, Server 29.6.1, linux/amd64 via WSL2 — a *preview* build.)
- **Git Bash IS installed** (user installed it 2026-07-10): `C:\Program Files\Git\bin\bash.exe`.
  **Use the bash smoke harness from here on.** It auto-adds the Docker bin to PATH.
- **WSL Ubuntu cannot reach the Docker daemon** here (integration is off for that distro) —
  don't try to run smoke via WSL.
- **Node** v24 locally.
- **Scratchpad** (temp files): `C:\Users\kavin\AppData\Local\Temp\claude\D--ascii-matrix-bg\<session>\scratchpad`.

### Key commands
```powershell
# Run the platform server (foreground blocks; use Start-Process to detach)
Start-Process -FilePath "node" -ArgumentList "server/index.js" -WorkingDirectory "D:\ascii-matrix-bg" -WindowStyle Hidden
# Platform runs on http://localhost:3000

# Build all lab images
& "C:\Program Files\Git\bin\bash.exe" -lc "cd /d/ascii-matrix-bg && bash labs/build-all.sh [filter]"

# Smoke test (builds each image, runs every tier, asserts flag captured / defense held)
& "C:\Program Files\Git\bin\bash.exe" -lc "cd /d/ascii-matrix-bg && bash labs/smoke-test.sh [filter]"
#   e.g. filter '05' runs only lab 5. No filter = all labs.

# Unit tests (scoring)
npm test    # node --test server/*.test.js
```

Restart the server after editing `server/labs.js` or `js/labs-data.js` (they're loaded at
boot / served statically). Kill listener on :3000 then `Start-Process node server/index.js`.

---

## 3. Repository map

```
D:\ascii-matrix-bg\
├─ index.html, app.html, profile.html, reset.html, verify.html   # static multi-page SPA shells
├─ style.css, favicon.svg
├─ package.json            # zap-labs; deps: express, dockerode, claude; scripts: start/dev/test/smoke
├─ docker-compose.yml      # traefik v3.5 + zaplabs_net (ROUTING_MODE=traefik; default is 'port')
├─ .env                    # SECRETS (Supabase service key, Resend key) — gitignored, NEVER commit
├─ supabase_*.sql          # DB migrations to run in the Supabase SQL editor
├─ js\                     # front-end modules (ES modules, no bundler)
│   ├─ app-spa.js          # the main SPA controller (lab list, launch modal, hints/walkthrough)
│   ├─ labs-data.js        # CLIENT lab catalog (titles/points/tiers/hints) — NO flags
│   ├─ supabase.js, gamification.js, icons.js, audit.js, ... (auth, XP, SVG icons, logging)
├─ css\  (tokens.css, deck.css, dashboard.css, auth.css)
├─ server\
│   ├─ index.js            # Express app: catalog, solution, submit, static; mounts lab-manager
│   ├─ labs.js             # SERVER lab catalog — SINGLE SOURCE OF TRUTH incl. FLAGS + container infra
│   ├─ scoring.js          # pure per-level scoring (applySolve/levelPoints); + scoring.test.js
│   ├─ db\cyberlabs.db     # (sqlite, legacy/local)
│   └─ lab-manager\        # Dockerode orchestrator
│       ├─ manager.js      # launch/reuse/terminate/reap, runtime hardening, missingImages()
│       ├─ routes.js       # /api/labs/:id/instances endpoints
│       ├─ docker.js, auth.js
├─ labs\
│   ├─ _template\          # canonical copy-me scaffold for a new lab (NOT registered)
│   ├─ build-all.sh        # builds every image (derives dir/image from server/labs.js)
│   ├─ smoke-test.sh       # the harness: build → run per SEC_LEVEL → assert → teardown
│   ├─ 01-credential-stuffing\
│   ├─ 02-session-fixation\
│   ├─ 03-sql-injection\
│   ├─ 04-blind-sql-injection\
│   ├─ 05-second-order-injection\
│   ├─ 06-reflected-xss\        # jsdom admin-bot XSS lab (no DB)
│   ├─ 07-stored-xss\           # jsdom moderator-bot stored-XSS lab (no DB)
│   ├─ 08-dom-xss\              # jsdom reviewer-bot DOM-XSS lab (hash→innerHTML, no DB)
│   ├─ 09-filter-bypass-xss\    # Chromium admin-bot WAF-bypass reflected-XSS lab (no DB)
│   ├─ 10-idor\                 # IDOR / horizontal priv-esc "Vaultly" (no DB, no bot, node:20-alpine)
│   ├─ 11-vertical-privesc\     # BFLA / vertical priv-esc "Meridian" (no DB, no bot, node:20-alpine)
│   ├─ 12-unrestricted-upload\  # Unrestricted upload → SSTI/RCE "Snapline" (no DB, no bot, node:20-alpine)
│   ├─ 13-content-type-bypass\  # Content-type bypass → stored XSS "Pixelvault" (Chromium moderator bot)
│   └─ 14-directory-traversal\  # Path traversal file-read "Docket" (no DB, no bot, node:20-alpine)
├─ docs\labs-architecture.md, docs\labs\lab-01-credential-stuffing.md
└─ models\, videos\        # 3D/media assets for the marketing SPA
```

---

## 4. Platform architecture (control plane)

### 4.1 Express server — `server/index.js`
Routes (mounted in this order — order matters, `/solution` is before the manager mount):
- `GET  /api/labs/catalog` — returns `{labs:[{id, points, hasContainer}]}`. **No flags.** The
  client reads points + whether a launchable container exists from here.
- `GET  /api/labs/:id/solution` — serves `labs/<container.dir>/SOLUTION.md` as `{ok, markdown}`
  (404 if the lab has no `dir`). Files contain only `FLAG{...}` *placeholders*, safe to serve.
- `use  /api/labs` → **lab-manager routes** (instance lifecycle).
- `POST /api/labs/:id/submit` — validates a submitted flag against the caller's **per-instance**
  flag (`manager.flagForUserLab`), falling back to the static `server/labs.js` flag. On success
  applies scoring, writes to Supabase `user_progress` with the **service role**, and (by default)
  auto-terminates the instance. **Every PostgREST write's `.ok` is now checked** (see the bug in §9).
- `use  express.static(..)` — serves the static site (index.html, js/, css/, ...).

### 4.2 Lab manager — `server/lab-manager/` (Dockerode)
- Per-lab instance API under `/api/labs/:id/instances`: **POST** (launch or reuse existing),
  **GET** (current instance), **POST .../extend** (+15 min), **DELETE** (terminate).
- **Multi-Server & Remote Daemon Support:** `docker.js` checks `process.env.DOCKER_HOST`. In the hosted
  architecture, Dockerode communicates directly with the remote Docker daemon on the dedicated lab execution host,
  keeping container execution isolated from the control plane server.
- **Registry = Docker labels** (`zaplabs.*`) — no separate DB. Server-authoritative SEC_LEVEL is
  read from the container's `zaplabs.level` label (never trusted from the client).
- **Routing:**
  - **Hosted Production (`ROUTING_MODE=traefik`):** Uses Traefik v3 (`docker-compose.yml`) to route subdomains
    (`http://lab-<id>-<token>.<domain>`) dynamically based on container labels (`Host(...)` rules). Eliminates
    port exhaustion and conflicts on the public interface.
  - **Local Development (`ROUTING_MODE=port`):** Publishes loopback host ports in `34000–34999`.
- **Reaper** every 30s expires old instances. **Caps:** `MAX_INSTANCES` (20) global +
  `MAX_INSTANCES_PER_USER` (3); reuse of an existing (user,lab) instance is never capped (429 on breach).
- **Runtime hardening:** `DEFAULT_RUNTIME = {memoryMb:128, pidsLimit:128, readonlyRootfs:true}`,
  cap-drop ALL, no-new-privileges. Per-lab overrides via `container.runtime` in `server/labs.js`
  (DB labs use `{memoryMb:256, readonlyRootfs:false, pidsLimit:256}` for a writable PGDATA).
  `removeContainer` uses `remove({force:true, v:true})` to drop the postgres base image's anon volume.
- `manager.missingImages()` + `init()` log any un-built images at boot with the build command.
- **Isolated network & Egress filtering:** labs with `isolated:true` join a dedicated `zaplabs_isolated` bridge.
  On the hosted lab server, `attacker/egress-firewall.sh` enforces host-level egress blocking so compromised containers
  cannot reach the internet or pivot back to control infrastructure.

### 4.3 Scoring — `server/scoring.js` (pure, unit-tested)
- Each lab has 3 scored levels. `low=3, medium=3, high=lab.points−6` (sums to full points).
- A lab is `status:'completed'` only when **all three** are solved (any order).
- `impossible` is **excluded** (`LEVELS = ['low','medium','high']`) — it can never score.
- `applySolve(row, solvedLevel, totalPoints)` merges a newly-solved level into the user's row
  (handles legacy pre-per-level `completed` rows). `user_progress` has a `levels` jsonb column
  (migration `supabase_lab_levels.sql`).

### 4.4 Catalog split (important invariant)
- `server/labs.js` = **server truth**: title, points, **flag**, and `container {image, slug,
  isolated, dir, runtime}`. Flags live here and **never reach the client bundle**.
- `js/labs-data.js` = **client catalog**: titles, points, difficulty, per-tier `security` labels,
  progressive `hints`, and the `impossible` descriptor. **No flags.** 20 labs are declared here
  (ids 1–20); only those with a container in `server/labs.js` are launchable (others show "SOON").

### 4.5 Supabase
- `.env` holds real `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `RESEND_API_KEY`.
  `CONFIGURED = !!(SUPABASE_URL && SERVICE_KEY && !SERVICE_KEY.startsWith('your_'))`.
- **`supabase_setup.sql` is the SINGLE canonical migration** — run this one file in the Supabase
  SQL editor and it builds/secures every table (`users`, `user_progress`, `user_wallet`,
  `user_unlocks`, `audit_logs`) + the signup trigger + the coin back-fill. Idempotent &
  non-destructive; supersedes the older piecemeal files (grants / lab_levels / audit_logs /
  zap_coins / lockdown, which are kept only for history). **Validated** by running it against a
  real Postgres with stubbed Supabase `auth` (clean run, idempotent re-run, trigger + backfill
  math + grants all asserted).
- **RLS invariant (enforced by that script):** clients (anon key + JWT) get **select-own only** on
  `users`/`user_progress`/`user_wallet`/`user_unlocks`; **every write goes through the server
  (service role, bypasses RLS)**. `audit_logs` additionally allows client insert of own/anon
  events. This closed two real holes found 2026-07-11: (1) `user_progress` was client-writable →
  players could forge their own scores; (2) the `users` table had a `FOR ALL USING
  (auth.role()='authenticated')` policy → **any logged-in user could read AND edit every other
  user's profile, including their own `role`** (IDOR + privilege escalation). The client never
  reads/writes `public.users` (name/email come from the auth object), so locking it broke nothing.

### 4.6 ZAP coins economy (added 2026-07-11)
A coin currency that gates the full walkthrough so students practise before reading the answer.
- **Coins are SEPARATE from points.** *Points* = the `score` column (drives rank/level/XP/leaderboard);
  *coins* = the `user_wallet` currency. A solve awards both independently (toast shows `+X pts · +N coins`).
- **Rules:** every user starts with **200** coins; solving a level pays **low +10 / medium +20 /
  high +30** (once each, idempotent); a lab's full **walkthrough costs 50 coins** (per lab, unlock
  once, view forever). Config lives in `server/coins.js` (`STARTING_COINS`, `WALKTHROUGH_COST`,
  `LEVEL_REWARD`, `coinsForLevels`) — unit-tested (`server/coins.test.js`).
- **Storage (Supabase, `supabase_zap_coins.sql`):** `user_wallet(user_id pk, coins, updated_at)` +
  `user_unlocks(user_id, lab_id, pk(user_id,lab_id))`. RLS = read-own for `authenticated`; **all
  mutations go through the server with the service role** (client can't mint/spend). The migration
  **back-fills** every existing user: `200 + retroactive` (10/30/30 per already-completed level, read
  from `user_progress.levels`), `on conflict do nothing`.
- **Server (`server/wallet.js` = service-role coin store; wired in `server/index.js`):**
  `GET /api/wallet` (balance + owned unlocks), `POST /api/labs/:id/unlock` (spend 50; idempotent,
  402 if insufficient), and **`GET /api/labs/:id/solution` is now AUTH-GATED** — it 401s without a
  token and 402s (`needsUnlock`) until bought (previously it served the SOLUTION.md to anyone).
  Wallet lazily created with 200 on first touch (covers pre-existing users). Coins awarded inside
  `POST /api/labs/:id/submit` from `applySolve().newLevels` (best-effort; a wallet hiccup never fails
  a saved solve); the submit payload now carries `coinsAwarded` + `coins`.
- **Client (`js/app-spa.js`):** `this.wallet = {coins, unlocks:Set}` loaded in `renderDashboard`;
  balance shown in the dashboard hero pill (`.hero-coins`) and inside the launch modal; the
  walkthrough button reads "Unlock walkthrough (50 coins)" → confirm → `POST /unlock` → reveal, or
  "Full walkthrough" if owned; solve toast shows `+N coins`. `dev/unconfigured` serves walkthroughs
  free so local dev isn't blocked.
- **DEPLOY STEP:** run `supabase_zap_coins.sql` in the Supabase SQL editor once. Until then, authed
  coin endpoints 502 (tables missing) and the walkthrough shows "not available".

### 4.7 Control-plane hardening (added 2026-07-16, from a targeted code-read of `index.js`/`manager.js`)
Seven findings, all fixed. **No new deps; all locks/limiters are in-memory** — correct for the
**single-process** control plane (if ever scaled horizontally, move rate-limit + progress-merge to
Postgres RPC/row-locks and the capacity reservation to a shared store).
- **Body cap** — `express.json({ limit: '64kb' })` (was unbounded → memory-pressure vector).
- **`/submit` rate limit** — in-memory sliding window, **30 attempts / 60 s per caller** (keyed on the
  auth header/IP) → **429** + `Retry-After`; throttles flag brute-force. Helper `rateLimiter()` in `index.js`.
- **Flag entropy** — `genFlag` widened `randomBytes(4)`→`randomBytes(16)` (**32-bit → 128-bit**).
- **Lost-update race on `user_progress`** — the submit flow is a read-modify-write (merge the solved
  level into `levels`/`score`); two concurrent level solves could clobber each other. Fixed with a
  **per-`(user,lab)` FIFO async mutex** (`withProgressLock` in `index.js`) around the read→write;
  keys self-GC when their chain drains. Verified serialization (max-concurrency 1, FIFO, drains).
- **Capacity-cap TOCTOU in `launch()`** — the running-count check and the container create/start
  weren't atomic → a burst could overshoot `MAX_INSTANCES`/`MAX_PER_USER`. Fixed with a **global
  in-proc launch lock** (`withLaunchLock`) serializing the capacity-gated section (`launchLocked`).
- **`instanceMeta`/`findForUserLab` pick-first** — when a `(user,lab)` has duplicate containers (a
  fresh running one + a leftover exited one), it now uses a shared **`pickBest()`** that prefers the
  **running** container, then the **most recently created** — so `/submit` never validates against a
  stale container's old flag/level.
- **Post-launch health gate** — `launch()` now waits for the new container's Docker HEALTHCHECK to
  report `healthy` (15 s cap, best-effort) **before** returning its URL, so a fast user can't hit a
  still-booting app/DB. Runs **outside** the launch lock (doesn't stall other launches); reused
  instances skip it; images with no healthcheck / a slow boot return anyway (never blocks forever).

---

## 5. The lab pattern (the reusable recipe)

Every web lab follows the **same structure**, reified in `labs/_template/`. To make a new lab:
`cp -r labs/_template labs/NN-...`, customize, then register in three places.

### 5.1 Four-tier SEC_LEVEL model (CONVENTION)
- `low` / `medium` / `high` — all **solvable** (harder each tier), **scored**, required for completion.
- `impossible` — the **secure reference build** with no known bypass: **unscored, no flag** ("study
  the fix"). Every lab must implement `SEC_LEVEL=impossible` and add `impossible:noflag` to its smoke.

### 5.2 Per-lab file layout
```
labs/NN-name/
├─ web/                    # Vite + React 18 + TypeScript + Tailwind v3 (PostCSS, NO CDN) SPA
│   ├─ src/App.tsx, main.tsx, index.css, api.ts, components/<View>.tsx
│   ├─ index.html, package.json, package-lock.json, tailwind.config.js, postcss.config.js,
│   │  vite.config.ts (base:'./', proxies /api→:3000 in dev), tsconfig.json
├─ src/server.ts           # Fastify JSON API + @fastify/static serving public/ with SPA fallback
├─ src/db.ts               # (DB labs) node-postgres against embedded PostgreSQL
├─ scripts/copy-public.mjs # cpSync web/dist → public
├─ Dockerfile              # multi-stage: web build → server tsc → runtime
├─ entrypoint.sh           # (DB labs) initdb + pg_ctl start → exec node
├─ smoke.sh                # SMOKE_CASES + smoke_solve() + SMOKE_NEG + smoke_block()
├─ SOLUTION.md             # detailed 8-section beginner walkthrough
├─ package.json (+lock), tsconfig.json, .dockerignore
```
- **Server** (`src/server.ts`): Fastify + `@fastify/static` (root=public, `wildcard:false`, and
  `index:false` if you declare your own `GET /`). SPA fallback: non-`/api` GET → `index.html`.
  Endpoints accept **JSON *and* form bodies** so Burp/curl/hydra/sqlmap work.
- **The vulnerability lives server-side** and is toggled by `SEC_LEVEL` (low/medium/high/impossible).
- **Build:** `npm run build` = build:web (vite) → build:server (tsc) → copy:public. All Dockerfiles
  use `npm ci` (lockfiles enforced). Each lab (and the template) ships its own lockfiles.

### 5.3 Embedded PostgreSQL (DB labs 3/4/5)
Real **PostgreSQL 16 inside the lab container** (so sqlmap fingerprints/dumps for real):
- Runtime stage `FROM postgres:16-alpine` + `RUN apk add --no-cache nodejs`; `ENV PGDATA=/pgdata`
  (outside the base image's declared VOLUME); `USER postgres`; HEALTHCHECK `start-period=25s`
  probing `127.0.0.1` (BusyBox wget prefers ::1 but the app binds IPv4).
- `entrypoint.sh`: first boot runs `initdb --auth=trust --no-sync`; `pg_ctl start`
  (`listen 127.0.0.1`, `shared_buffers=32MB`, `fsync=off`); then `exec node dist/server.js`.
- `db.ts`: `pg.Pool` → 127.0.0.1:5432, trust auth, `waitForPg()` retry loop, parameterized
  idempotent seed. `queryRaw(sql)` = injectable path; `queryParams(sql, values)` = safe path.
- Smoke `wait_healthy` bumped to 120 tries (60s) for DB cold-boot.

### 5.4 smoke.sh convention
- `SMOKE_CASES="low:flag medium:flag high:flag impossible:noflag"`.
- `smoke_solve <base_url> <level>` runs the exploit, echoes the captured `FLAG{...}` (or nothing).
- **Negatives:** `SMOKE_NEG="<levels>"` + `smoke_block(...)` run a weaker/cross-tier payload that
  MUST be blocked (captures nothing) — proves each tier's defense actually holds.
- The harness (`labs/smoke-test.sh`) has a `LABS=( "dir:image" )` registry (add a line per lab).

### 5.5 SOLUTION.md convention
Every lab ships a **detailed, beginner-teaching** SOLUTION.md (NOT a terse cheat-sheet). 8-section
structure: concept + plain-words analogy → key technique → setup → low → medium → high (each with
**Browser way** + **Terminal way** + "what just happened" + lesson) → impossible (the real fix) →
glossary. Include real-tool usage (sqlmap/hydra/Burp) where relevant. Served in-app via
`/api/labs/:id/solution` and rendered by a dependency-free `mdToHtml()` in `js/app-spa.js`.

### 5.6 In-app hints/walkthrough
`js/labs-data.js` gives each lab a progressive `hints[]` array. The launch modal ("// INTEL"
section in `app-spa.js`) has **Show a hint** (reveals hints one at a time) and **Full walkthrough**
(behind a confirm; fetches the SOLUTION.md and renders it). CSS in `css/deck.css` (`.launch-intel`).

---

## 6. Labs built so far (1–11)

All use the React-SPA + Fastify-JSON pattern. Flag = admin's secret, extracted per tier.
The nav bars in every lab are now **functional** (client-side tabs → real secondary pages), not
dead text — see §7.

### 6.1 XSS victim-bot engine: real Chromium (Playwright) — migrated 2026-07-16
The XSS labs (6–9) originally simulated the victim (agent/moderator/reviewer/admin) with **jsdom**,
which only executes a subset of real browser behaviour and forced jsdom-shaped payloads. They now
open reported links in **real headless Chromium via Playwright**, so **every XSS vector behaves
exactly as against a human** — `<script>`, `<img onerror>`, `<svg onload>`, `<details ontoggle>`,
`fetch`/`Image`/XHR beacons all work; **CSP is truly enforced**; **HttpOnly** truly hides the cookie.
- **Shared bot:** each lab has `src/bot.ts` exporting `botVisit({port,path,flag,httpOnly})` — one
  lazily-launched `chromium.launch({args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']})`
  reused across visits; each visit is a fresh `browser.newContext()` (cookie-isolated) that adds the
  `flag` cookie (HttpOnly on `impossible`) and `page.goto`s the link. `MAX_CONCURRENT_BOTS=2` kept.
- **Container:** base `node:20-bookworm-slim` (glibc — Playwright doesn't support alpine/musl);
  healthcheck uses `node -e fetch(...)` (no busybox wget on Debian). Dep `playwright@1.49.1` replaced
  `jsdom`; lockfiles regenerated.
- **Chromium deduped into a shared base image (2026-07-16):** Chromium + OS deps (~1.5 GB) are no
  longer installed per-lab. They live once in **`labs/_base-chromium`** (`zaplabs/base-chromium`,
  `npx playwright@1.49.1 install --with-deps chromium` → `/ms-playwright`); each lab's runtime stage
  does **`FROM zaplabs/base-chromium`** so Docker shares the layers across labs 6–9. `build-all.sh`
  and `smoke-test.sh` gained `ensure_base_image()` (grep lab Dockerfiles for the `FROM`, build the
  base first on demand). **`docker system df` total 8.70 GB → 3.70 GB (~5 GB reclaimed).** Note:
  `docker images` still shows ~2 GB per lab because it double-counts shared layers per row — the
  `system df` TOTAL is the true figure.
- **Runtime profile (labs 6–9):** `{ memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 }` —
  Chromium needs a writable /tmp+profile and many pids. **Hardening preserved & verified:** cap-drop
  ALL + no-new-privileges + `USER node` + isolated + ephemeral (Chromium runs fine under it).
  On-disk footprint is now dominated by the **shared** Chromium base (see the dedup note above).
- **Vector truth (probed in real Chromium):** parser-inserted `<script>`/`<img onerror>`/`<svg onload>`/
  `<details ontoggle>` all fire; the `innerHTML` sink runs those handler elements + `<iframe srcdoc>`
  but **not** a bare `<script>` (a real-browser rule). The vectors the labs already chose still fire,
  so **tier logic and smoke were unchanged** — a pure engine/infra swap, each re-smoked **6/6**.
- **Lab 08 CSP nonce:** its `impossible` /view now uses a **nonce-based CSP** (`script-src 'self'
  'nonce-…'`) so the page's own textContent sink still renders while injected inline scripts are
  blocked — real Chromium enforces CSP, unlike jsdom which ignored it.

> Per-lab notes below still describe each lab's vuln/tiers; where they mention "jsdom" the engine is
> now Chromium per §6.1, but the tiers, payloads, and teaching points are unchanged.

### Lab 01 — Credential Stuffing · "CorpPortal" · 10 pts · `isolated:false`
- Auth breach scenario. `POST /api/login` (JSON+form), `GET /api/me` (flag only for victim
  `j.reyes@corp.local`), `GET /api/captcha`, `POST /api/logout`, `/dump.txt` (leaked combo list).
- Tiers: low=no rate limit; medium=rate limit; high=rate limit+CAPTCHA (all let a valid login
  through — defenses slow automation, not a correct first-try); **impossible=MFA** (correct leaked
  password still blocked). UI "CorpPortal": split-screen login + dashboard; sidebar now routes
  (Dashboard/Documents/Payroll/Directory/Settings). Smoke: low/med/high flag, impossible noflag, +1 neg.

### Lab 02 — Session Fixation · "MailBox" webmail (purple) · 20 pts · `isolated:true`
- Mechanic lives server-side (`currentSid`/`doLogin`/`adminVisit`). The URL-session sink fires on
  the HTML navigations, so `GET /` and `GET /welcome` are explicit handlers (register static with
  `index:false` to avoid the `GET /` collision). API: `GET /api/session` (flag if admin),
  `POST /api/login` (admin bot posts here), `POST /api/report` (triggers the bot), `POST /api/logout`.
- Tiers: low=SESSIONID from URL any page; medium=only `/welcome` is a sink; **high=session
  regenerated on login BUT the remember-me token (RMEMBER) is minted from the pre-login fixed
  session and never rotated → hijack via the persistent cookie**; impossible=random token+SameSite.
  UI: added a folder rail (Inbox/Sent/Drafts/Archive/Spam). Smoke: 4 + 2 neg.

### Lab 03 — Basic UNION SQL Injection · "ShopFront" store (emerald) · 15 pts · `isolated:true`
- Embedded real PostgreSQL. `GET /api/products?q=` (low=raw concat, medium=blacklist strip
  `union`/`select` once → bypass with `UNunionION`, high/impossible=parameterized $1);
  `GET /api/legacy/products?category=` (raw concat; the high-tier sink; discoverable via
  `/robots.txt`; absent on impossible). Prize = admin password via `UNION SELECT username,password
  FROM users`. UI: search + legacy toggle + **rich product cards** (per-name price/rating/SVG
  glyph, Add-to-cart, cart counter) + Deals/Orders(cart+checkout)/Support tabs. Smoke: 4 + 2 neg.

### Lab 04 — Blind SQL Injection · "TrackPoint" tracker (indigo) · 25 pts · `isolated:true`
- Embedded PostgreSQL. Single sink `GET /api/track?code=` returns **no data** — infer the admin
  password bit by bit. Tiers = the 3 canonical blind techniques + the fix:
  low=**boolean** (body says found:true/false); medium=content normalized but a **conditional
  error** leaks (HTTP 500 vs 200); high=content+errors swallowed, only **timing** leaks
  (`pg_sleep`); impossible=parameterized (teaches: hiding output ≠ fixing SQLi). UI "Response
  inspector" surfaces HTTP/time/found so the oracle is visible in-browser; Ship(quote)/Rates/
  Support tabs. SOLUTION has per-tier binary-search bash loops + `sqlmap --technique=BT`. Smoke: 4 + 2 neg.
- **GOTCHA:** error-based payload MUST be `1/(SELECT 0)` NOT `1/0` — Postgres const-folds a bare
  `1/0` at plan time and throws on EVERY request (even in an untaken CASE arm), so the 500-oracle
  is always true. A sub-select divisor isn't constant → errors only at runtime when the guess is true.

### Lab 05 — Second-Order SQL Injection · "Rolodex" directory (amber) · 40 pts · `isolated:true`
- Embedded PostgreSQL. **The write is ALWAYS parameterized** (first-order form tests do nothing);
  the vuln is on the **read** path that re-reads a stored value and concatenates it.
  `POST /api/profile {displayName,title}` (param insert, per-tier validation) → returns `id`;
  `GET /api/similar?id=&field=name|title` (the sink). Also an inline urlencoded content-type
  parser (no dep) so `curl -d`/Burp form posts work.
- Tiers: low=read raw-concat display_name → plant UNION in name, trigger "same name";
  medium=read escapes only the **first** quote (`replace(/'/,"''")` non-global) → bypass with
  **two** quotes `x'' UNION…`; high=display_name validated+parameterized (dead) but the **job
  title** field was never fixed (unvalidated + raw read) → inject via title; impossible=all fields
  validated + all reads parameterized. Prize via `UNION SELECT username,password FROM staff`.
  UI "Rolodex": profile form (store) + "find colleagues" buttons (trigger) + flag banner +
  Teams/Help tabs. SOLUTION covers the two-quote bypass + sqlmap `--second-url`. Smoke: 4 + 2 neg.

### Lab 06 — Reflected XSS · "HelpHub" support portal (cyan) · 10 pts · `isolated:true` · no DB
- **First XSS lab.** The flag = an admin agent's session cookie, stolen client-side. The vuln sink
  is a **server-rendered HTML page** (`GET /search?q=`) that is *separate* from the React SPA (jsdom
  won't execute Vite's `<script type=module>`, so the payload runs against server-rendered HTML). A
  **jsdom-based admin-bot** (`agentVisit`) visits a reported `/search?q=…` link with a `flag=…`
  cookie in its jar and executes any injected inline `<script>`; the payload exfiltrates
  `document.cookie` to `GET /collect?c=…`, which the SPA's Agent Monitor tab polls (`/api/collected`).
- Routes: `GET /search` (the sink; sets a strict CSP header on impossible), `GET /api/search` (safe
  JSON, used by the SPA search box), `POST /api/report` (triggers `agentVisit`), `GET /collect`
  (records exfil), `GET /api/collected`, `GET /healthz`. `src/server.ts` helpers: `encHtml()`,
  `stripScript()` (single non-recursive `<script>` strip), `reflectBody(q)`, `reflectAnalytics(q)`.
- Tiers: **low** = raw reflection into HTML body → `<script>…</script>`; **medium** = strips
  `<script>` once (non-recursive) → bypass with nested `<scr<script>ipt>…</scr<script>ipt>`;
  **high** = body IS html-encoded, but the query is also echoed **into a JS-string sink** in an
  inline analytics script (`var HELP_QUERY = "…";`) → break out with `x";<payload>;//`; **impossible**
  = contextual encoding + CSP + **HttpOnly** cookie (payload runs but can't read the cookie).
  Exfil uses **XMLHttpRequest** (jsdom won't fire `<img onerror>`, won't fetch a detached
  `new Image().src`, and has no `fetch`). UI "HelpHub": Help Center (search) / Knowledge Base /
  Share with Agent (report form) / Agent Monitor (polls beacons, shows FlagBanner). Smoke: 4 + 2 neg.
- **jsdom gotchas (locked via probes):** only inline `<script>` executes reliably; `fetch`
  undefined; `<img onerror>`/detached `Image().src` don't fire; HttpOnly hides the cookie from
  `document.cookie`. Runtime override `{memoryMb:256}` (jsdom is heavy; rootfs stays read-only —
  no disk writes). Base image is `node:20-alpine` (~243 MB) — no embedded DB, so much smaller than
  labs 3/4/5 (~531 MB, `postgres:16-alpine`); jsdom adds ~22 MB of `node_modules` over labs 1/2.

### Lab 07 — Stored XSS · "Chatter" message board (rose) · 20 pts · `isolated:true` · no DB
- **Second XSS lab; STORED (persistent).** Same jsdom admin-bot idea as Lab 6 but there is
  **no attacker-controlled URL** — you POST a message that **persists**, and it fires whenever
  the page is rendered. Flag = a **moderator's** session cookie, stolen client-side.
- Routes: `POST /api/comments` (persist a message to an in-memory store, seeded, FIFO cap 200),
  `GET /api/comments` (safe JSON feed the SPA renders — React auto-escapes, *not* the sink),
  `GET /board` (the server-rendered moderation queue = the sink; sets a strict CSP on impossible),
  `POST /api/review` (triggers `moderatorVisit()` — the bot opens the **fixed** `/board`, no URL
  param), `GET /collect`, `GET /api/collected`, `GET /healthz`.
- **Two server sinks** on `/board`: (a) each message **body**; (b) an inline **hydration** script
  `window.__CHATTER__={…,"latest":"<latest msg>"}` (a "live counter"). Tiers: **low** = body raw
  → `<script>` persists and runs; **medium** = strips `<script>` but the regex is **case-sensitive**
  (dev forgot `/i`) → bypass with mixed case `<ScRiPt>…</ScRiPt>`; **high** = body IS HTML-encoded
  (dead), but the hydration is built by **raw concatenation** → a stored `</script>` closes the
  inline script at parse time → `</script><script>…</script>` **breakout** (a *parser-level*
  `</script>` breakout, distinct from Lab 6's *JS-string* quote breakout); **impossible** = body
  encoded + hydration via `JSON.stringify(msg).replace(/</g,'<')` + CSP + **HttpOnly** cookie.
  Exfil uses **XMLHttpRequest** (same jsdom constraints as Lab 6). UI "Chatter": Message Board
  (post + safe feed) / Summon Moderator (trigger) / Activity Monitor (beacons + FlagBanner).
  Smoke: 4 tiers + 2 negatives = **6/6**.
- **Key teaching point (probed):** naive `JSON.stringify` does **not** escape `<`/`/`, so a stored
  `</script>` *still* breaks out — the real fix is the `<`→`<` escape. The hydration sink is
  safe at low/medium/impossible and vulnerable **only at high**, so the medium negative (a lowercase
  `<script>`, which a raw hydration would also close) can't leak. Base image `node:20-alpine` (jsdom,
  no DB); runtime `{memoryMb:256}`, rootfs stays read-only.

### Lab 08 — DOM-based XSS · "Driftpad" note-sharer (violet) · 25 pts · `isolated:true` · no DB
- **First DOM-based XSS.** The bug is entirely client-side: an inline script on the
  server-rendered `GET /view` page reads **`location.hash`** (the source — a URL fragment that
  is *never sent to the server*) and writes it to **`element.innerHTML`** (the sink). The server
  does **zero reflection** — it ships identical HTML to everyone. Flag = a **reviewer** bot's
  session cookie, stolen client-side.
- Routes: `GET /view` (the sink page; per-tier inline `sinkScript()`; CSP on impossible),
  `POST /api/report` (bot opens the attacker's `/view#…` link — the `#fragment` is preserved as
  the payload), `GET /collect`, `GET /api/collected`, `GET /healthz`. SPA "Driftpad": Compose
  (builds a `/view#<encoded note>` link) / Share with Reviewer (trigger) / Activity Monitor.
- **Executing vector = `<svg onload>`** (locked by probes: `innerHTML` never runs a bare
  `<script>`, and jsdom won't fire `<img onerror>`, but **does** fire `<svg onload>` and
  `<details ontoggle>`). Tiers: **low** = `innerHTML = decodeURIComponent(hash)` raw →
  `<svg onload=…>`; **medium** = decode then strip `<script>`/`<svg>` tags → bypass with the
  **forgotten** `<details open ontoggle=…>`; **high** = strip tags + `on\w+=` handlers **but on
  the still-encoded fragment, decoding afterwards** (order bug) → URL-encode the payload so
  `onload%3D` slips the filter and `decodeURIComponent` revives it; **impossible** = `textContent`
  sink (never parses HTML) + CSP + HttpOnly. Smoke: 4 tiers + 2 negatives = **6/6** (the smoke
  encodes two ways — full vs `=`-literal — to drive the high solve vs high negative).
- **Key lesson:** DOM XSS is fixed at the **sink** (`textContent`), not with tag denylists or
  encoding. Base image `node:20-alpine` (jsdom, no DB); `{memoryMb:256}`; the reviewer-bot
  endpoint is concurrency-capped (`MAX_CONCURRENT_BOTS`, same guard as labs 6/7).

### Lab 09 — Filter-Bypass XSS · "Sentinel" WAF-guarded help center (rose/red) · 35 pts · `isolated:true` · no DB
- **Last XSS lab; REFLECTED behind a WAF.** Same jsdom admin-bot + XHR-exfil pattern as labs 6–8,
  but the whole lab is about **out-encoding a filter**, not finding the sink. `GET /s?q=` reflects
  the query into a server-rendered results page (**raw HTML on every scored tier**); a homegrown
  **"Sentinel WAF"** (`wafBlocks()`) inspects each request first and returns a "🛡 blocked" page on a
  match. Flag = a support-admin's session cookie. Routes: `GET /s` (the WAF-guarded sink; CSP on
  impossible), `POST /api/report` (admin bot `adminVisit`), `GET /collect`, `GET /api/collected`,
  `GET /healthz`. `MAX_CONCURRENT_BOTS=2` (same guard as 06/07/08).
- Tiers (each beaten by a cleverer **encoding** trick): **low** = WAF blocks only `/<script/i` →
  use another vector `<svg onload=…>`; **medium** = blocks `<script>/<svg>/<img>` + `on\w+=` (no
  space) → whitespace before `=`: `<details open ontoggle =…>`; **high** = keeps medium rules (the
  space gap stays open) + a **data-loss content rule** blocking `document`/`cookie` → keep the space
  handler AND **entity-encode the keywords in the attribute VALUE**
  `encodeURIComponent(docum&#101;nt.cooki&#101;)` (two encodings stacked); **impossible** =
  contextual output-encode of the reflection (the real fix) + CSP + **HttpOnly**. Smoke: 4 tiers +
  2 neg = **6/6** (medium blocks the low `<svg onload>`; high blocks medium's cleartext
  `document.cookie`).
- **KEY jsdom fact locked by probe:** HTML entities decode in attribute **VALUES** but **NOT** in
  attribute/tag **NAMES** — an initial high design with the entity in the handler *name*
  (`ontoggl&#101;=`) did **not** fire (failed smoke); moving the entity into the *value* fixed it.
  `<svg onload>`, `<details open ontoggle>`, space-before-`=`, slash-separator, and entity-in-value
  all execute; `<img onerror>` and a bare injected `<script>` do **not**. (Engine note: the bot is
  now real Chromium per §6.1; these payloads all fire there too — tiers unchanged.)

### Lab 10 — IDOR / Horizontal Privilege Escalation · "Vaultly" document vault (teal) · 15 pts · `isolated:true` · no DB · no bot
- **First non-XSS lab; first IDOR (broken object-level authorization / OWASP API #1).** No DB and
  **no victim bot** — the attacker reads the data directly, so it's a lightweight stack: cloned
  Lab 01 (Fastify + `@fastify/cookie` + React, **`node:20-alpine`**), dropped `@fastify/rate-limit`.
  Uses the **DEFAULT hardened runtime** (128 MB, read-only rootfs, cap-drop ALL) — no
  `container.runtime` override. In-memory 4 users + 8 documents (ids 1001–1008, **sequential on
  purpose**); the learner holds only `demo`/`demo123`; the exec `a.moreau`'s document **id 1007**
  carries the flag (you reach her *data*, not her login).
- Two object paths: `GET /api/documents/:id` and `GET /api/documents/ref/:ref` where
  `ref = base64url(id)` (**deliberately reversible**). Tiers: **low** = no auth + no ownership check
  (enumerate ids); **medium** = auth **required** (401 without a session) but still no ownership check
  → *authentication ≠ authorization* (the `demo` login suffices); **high** = the `/:id` path is finally
  ownership-checked (403), **but the share-ref path was forgotten** (no owner check) and the ref is
  forgeable → `base64url("1007")="MTAwNw"` via `/ref/`; **impossible** = ownership checked against the
  **server session** on **both** paths → always 403. UI "Vaultly": login gate → My Vault (own docs,
  reveals the id/ref scheme) → Open Document (fetch by id or ref, shows the **HTTP status like Burp**)
  + FlagBanner. Smoke: 4 tiers + 2 neg = **6/6** (medium neg = no-auth →401; high neg = authed direct
  `/:id` →403). SOLUTION teaches enumeration (Burp Intruder), the authn/authz distinction, decoding
  your own ref to forge the victim's, and "authorize every path against the session."

### Lab 11 — Vertical Privilege Escalation · "Meridian" ops console (amber) · 25 pts · `isolated:true` · no DB · no bot
- **Second access-control lab; broken FUNCTION-level authorization (OWASP API #5).** Sibling to
  Lab 10 (object-level → function-level authz). Cloned Lab 10 (Fastify + `@fastify/cookie` + React,
  **`node:20-alpine`**, DEFAULT hardened runtime, no override). In-memory 4 users (`demo`/`demo123`
  = **member**; `s.harlow` = **admin**, password unknown to the learner) + 4 projects + one org-settings
  object whose `integrationMasterKey` **carries the flag**. A low-privileged member invokes admin-only
  *functions* — gaining admin *capability*, not admin *credentials*.
- Privileged endpoints `GET /api/admin/users`, `GET /api/admin/settings` (the flag), and a legacy
  alias `GET /api/internal/settings`. One helper `authorizeAdmin(req, routeGuarded)` returns the
  per-tier HTTP decision (200/401/403). Tiers: **low** = no role check (any logged-in member reads
  the secrets — *authn ≠ authz*); **medium** = role read from a **client-controlled header**
  `X-User-Role` (the "gateway" role the backend wrongly trusts) → send `X-User-Role: admin`; **high** =
  role checked against the **server session** on `/api/admin/*` (member → 403) **but the legacy
  `/api/internal/settings` alias was never guarded** (`routeGuarded=false`) → hit it directly (leaked
  via `/robots.txt`); **impossible** = one central RBAC decision off the session on **every**
  `/api/admin/*` + `/api/internal/*` route → always 403. UI "Meridian": login gate → My Projects
  (member view) + Admin Console (an "Act as (X-User-Role)" selector + a Burp-like endpoint prober
  showing HTTP status) + FlagBanner. Smoke: 4 tiers + 2 neg = **6/6** (medium neg = plain authed
  member →403; high neg = forged header on the guarded route →403). SOLUTION teaches authn/authz,
  never trusting a client-set role, the forgotten-route class of bug, and central deny-by-default RBAC.

### Lab 12 — Unrestricted File Upload / SSTI · "Snapline" report-automation portal (sky blue) · 10 pts · `isolated:true` · no DB · no bot
- **First upload lab; unrestricted upload → Server-Side Template Injection → RCE.** Snapline renders
  uploaded report **templates** (`${…}` expressions) server-side via a small `vm`-backed engine, so an
  uploaded template is uploaded code — a far more realistic product story than "eval your .js" (think
  invoice/report builders). Cloned Lab 11 (Fastify + `@fastify/cookie` + React, **`node:20-alpine`**,
  DEFAULT hardened runtime, no override; uploads in tmpfs `/tmp`). Added dep **`@fastify/multipart`**.
  Login `demo`/`demo123`. Flag = server `FLAG` env; any evaluated `${…}` reads `process.env.FLAG`.
  `POST /api/upload` accepts **multipart** (field `file`, browser/Burp) **and a raw body**
  (`?filename=`/`X-Filename`, so plain curl works — see the gotcha below).
- Tiers: **low** = no validation → `${process.env.FLAG}` evaluated; **medium** = extension **blacklist**
  (`.tmpl/.ejs/.hbs/.js/…`) but **not lower-cased** → upload as `report.TMPL`; **high** = **content
  inspection** (rejects literal `process`/`require`/`constructor`/`global`/`eval`/`import`) **+ `vm`
  sandbox** (only `data`/`Math`/`Date`/`JSON`) — beat both by (a) building banned words from pieces and
  (b) escaping via a **host object leaked into the sandbox**:
  `${data['con'+'structor']['con'+'structor']('return this.pro'+'cess.env.FLAG')()}` (host-realm
  object's `.constructor.constructor` = host `Function` → host global → real `process`); **impossible**
  = **logic-less** rendering — `${…}` is a data-path lookup only (`${total}` works, `${process.env.FLAG}`
  → empty), never evaluated. Smoke: 4 tiers + 2 neg = **6/6** (medium neg = plain `.js` → blocked; high
  neg = literal `process`/`constructor` → content-filter blocked). SOLUTION teaches SSTI/RCE, why
  denylists leak (allowlist), substring-filter bypass, the `vm` sandbox escape, and the real fix
  (logic-less templating — never evaluate an uploaded template).
- **Real-app pass (2026-07-21, on user request "make it real-world"):** the SPA now has a real
  **drag-and-drop `<input type=file>` dropzone** (+ an "advanced" paste editor) instead of a filename
  textbox; a **file manager** side panel lists your uploads (size/MIME/time, `download raw`, storage
  **quota** meter); uploads are **served back** — `GET /api/reports` (list+quota), `/:id` (rendered
  output), `/:id/raw` (download, served **defensively** as `text/plain`+`nosniff`+attachment so the
  retrieval path isn't a second vuln — served-content/MIME-sniff is Lab 13's job). Per-analyst quota
  (25 files / 1 MB). The RCE-`process.exit` footgun is neutered via a `process` facade (env still
  readable) so a fumbled payload can't kill the instance — RCE itself is unchanged.
- **GOTCHA (host quirk, not a lab bug):** this box's **mingw curl 8.21.0 `-F` (multipart) is silently
  broken** (HTTP 000, no output) — but the server is correct (browser `FormData`/`fetch` → 200, and a
  headless-Chromium SSR/render check of the studio passed). So the endpoint also accepts a **raw-body**
  upload and `smoke.sh` uses `curl --data-binary @file '…/upload?filename=NAME'` instead of `-F`.
  SOLUTION shows both. Verified locally (all 4 tiers via tsx + `ReportStudio` SSR render) **before** the
  Docker smoke.

### Lab 13 — Content-Type Bypass · "Pixelvault" image host (fuchsia) · 20 pts · `isolated:true` · no DB · Chromium moderator bot
- **Second upload lab; content-type bypass → stored XSS via uploaded active content.** Pixelvault
  serves uploads at `/u/:id`; a **real Chromium moderator bot** (Playwright, shared `src/bot.ts` from
  labs 6–9) opens a reported upload carrying the flag as its session cookie. Bypass the type check to
  store active content (HTML/SVG) that runs same-origin in the moderator's browser and beacons
  `document.cookie` to `/collect`. Cloned Lab 12's upload infra (multipart **+ raw catch-all** body so
  any `Content-Type` can be sent) + grafted lab-09's Chromium bot/collect. Runtime = the labs-6–9
  profile (`{memoryMb:512, readonlyRootfs:false, pidsLimit:512}`, `node:20-bookworm-slim` +
  `zaplabs/base-chromium`). Login `demo`/`demo123`.
- Tiers (the type gate on `/api/upload` + how `/u/:id` serves): **low** = no check, served by
  extension → upload `.html` with a `<script>` beacon; **medium** = must **claim** `image/*` and it
  serves that claimed type → forge `image/svg+xml` on an `<svg><script>…</script></svg>` (SVG is an
  image AND active); **high** = **sniffs the real bytes** (magic numbers), requires a recognized image,
  serves detected type + `nosniff` → the header-forge is dead but a **genuinely valid SVG** still
  passes and still runs (same payload); **impossible** = **raster allowlist** (PNG/JPEG/GIF by magic
  bytes), SVG/HTML rejected, served `attachment`+`application/octet-stream`+`nosniff`+sandbox CSP,
  moderator cookie **HttpOnly**. Smoke: 4 tiers + 2 neg = **6/6** (medium neg = `text/html` upload →
  rejected; high neg = HTML body forged as `image/svg+xml` → byte analysis rejects). **Key lesson: SVG
  is a valid image AND active content**, defeating both "trust the header" and "verify the bytes" —
  the fix is an inert-raster allowlist + serving uploads as downloads from an isolated origin + HttpOnly.
- **Recon/UI:** SPA has a drag-drop uploader + a **"Craft a raw upload"** panel (set filename +
  Content-Type + body — the attacker toolkit), a gallery with **Report to moderator**, and a
  **Moderation monitor** polling `/api/collected` → FlagBanner. Verified: server+web `tsc` clean;
  local per-tier upload/sniff/serve-header checks; `Studio` SSR render (no throw); Docker smoke 6/6
  with the real bot. (Hints in `js/labs-data.js` contain literal `<script>`/`<svg>` payload text —
  safe because the launch modal renders hints via `textContent`, not `innerHTML`.)

### Lab 14 — Basic Directory Traversal · "Docket" document portal (lime) · 10 pts · `isolated:true` · no DB · no bot
- **First traversal lab (new "traversal" module); path traversal → arbitrary file read (CWE-22).**
  `GET /api/read?path=` serves a file from the doc root without confining the path, so `../` climbs out.
  Cloned Lab 11 (Fastify + `@fastify/cookie` + React, **`node:20-alpine`**, DEFAULT hardened runtime).
  Login `demo`/`demo123`. On boot the server seeds `/tmp/docket/docs/*.txt` (public) and writes the
  FLAG to `/tmp/docket/private/flag.txt`; the target is **`../private/flag.txt`** (a sibling of the doc
  root). `/robots.txt` leaks `private/` and a 404 echoes the attempted absolute path (recon aids).
- Tiers (three genuinely distinct traversal encodings): **low** = no check → `../private/flag.txt`;
  **medium** = strips `../` **once** (non-recursive) → nest it `....//private/flag.txt` (one strip
  leaves a live `../`); **high** = strips `../` **recursively** (kills `....//`) **but then decodes the
  path a second time** (double-decode bug) → **double-URL-encode** `%252e%252e%252fprivate%252fflag.txt`
  (framework decodes once → `%2e%2e%2f`, no literal `../` for the stripper; the extra decode revives it);
  **impossible** = `decodeURIComponent → path.resolve → confine` (`resolved === ROOT ||
  resolved.startsWith(ROOT + path.sep)` — trailing sep so a sibling-prefix dir can't sneak past) → 403.
  Smoke: 4 tiers + 2 neg = **6/6** (medium neg = plain `../` stripped; high neg = `....//` recursively
  stripped). SOLUTION teaches nesting, the double-decode class, and canonicalize-then-confine / allowlist.
- **Key point:** stripping `../` is a leaky denylist (nest it / double-encode it); the fix is to
  canonicalize the path *once* then verify the resolved result is inside the base — or serve an
  allowlist of known files. Files live under the writable tmpfs `/tmp` so the rootfs stays read-only.
  Verified: server+web `tsc` clean; all 4 tiers locally via tsx; `Reader` SSR render; Docker smoke 6/6.

### Lab 15 — Null Byte Bypass · "Ledgerline" report viewer (orange) · 20 pts · `isolated:true` · no DB · no bot
- **Second traversal-module lab; appended-extension bypass via null byte.** `GET /api/read?doc=<name>`
  **appends `.txt`** and reads `reports/<name>.txt`; the flag is a non-report file `reports/secret.cfg`,
  so the appended extension is meant to hide it. `..` is rejected at every tier → the lab is purely the
  extension/null trick. Cloned Lab 14 (Fastify + `@fastify/cookie` + React, **`node:20-alpine`**, DEFAULT
  hardened runtime, writable `/tmp`). Login `demo`/`demo123`. NOTE: use `String.fromCharCode(0)` for the
  null constant — a literal `\0` in source makes the file "binary" and breaks tooling.
- Tiers (Fastify decodes the query **once**): **low** = appends `.txt` then truncates at the first null
  → `?doc=secret.cfg%00`; **medium** = strips raw nulls (kills `%00`) but decodes again + truncates →
  double-encode `?doc=secret.cfg%2500`; **high** = `?doc=` fully decoded + null-stripped (both dead) but
  a **forgotten legacy `X-Report-Name` header** feeds the reader raw → header `secret.cfg%00`;
  **impossible** = reject any null byte after full decode + force the `.txt` extension + confine. Smoke:
  4 tiers + 2 neg = **6/6** (medium neg = raw `%00` stripped; high neg = `%2500` fully decoded+stripped).
  SOLUTION teaches `%00` truncation, double-encoding a denylisted char, the forgotten-sink class, and
  reject-don't-strip + allowlist. **Key lesson: appending an extension is not a security control.** SPA
  "Ledgerline" reader + an "advanced: use the legacy X-Report-Name header" toggle (solves high in-browser).
- Registered in `server/labs.js` (id 15, `zaplabs/lab-15`), `js/labs-data.js` (real tiers+hints+impossible),
  `labs/smoke-test.sh`. Verified: server+web `tsc` clean; standalone resolver logic 10/10; Docker smoke 6/6.

### Lab 16 — Basic OS Command Injection · "Netcheck" host diagnostics (red) · 25 pts · `isolated:true` · no DB · no bot
- **First command-injection module lab.** `GET /api/check?host=<host>` runs `nslookup <host>` by
  **shelling out** (`child_process.exec` → `/bin/sh -c`) and returns the output; the host is concatenated
  into the command, so shell metacharacters run arbitrary commands. Flag written to `/tmp/flag.txt`, read
  back via the command output. Cloned Lab 15 (Fastify + React, **`node:20-alpine`** — busybox provides
  `nslookup`; **`isolated`** so an injected command has no egress). Login `demo`/`demo123`.
- Tiers: **low** = raw `nslookup <host>` → `;cat /tmp/flag.txt`; **medium** = strip `;`&`&` → pipe
  `|cat /tmp/flag.txt` (cat with a file arg ignores stdin); **high** = strip `;`&`&`&`|` → **newline**
  (`%0A`) which the denylist forgot; **impossible** = `execFile('nslookup',[host])` — no shell, host is one
  argv → metacharacters literal. Smoke: 4 tiers + 2 neg = **6/6**. SOLUTION teaches shell chaining/pipe/
  newline, `exec` vs `execFile`, and "remove the shell (argv), don't blacklist". SPA "Netcheck" runs the
  command + shows it (`$ nslookup …`); api.ts `encodeURIComponent`s the host so metachars survive.
- **GOTCHAS:** (1) the URL query parser treats a raw `;` as a delimiter → percent-encode payload metachars
  (`;`=`%3B`, newline=`%0A`, space=`%20`). (2) **shell semantics are OS-specific** — `;`/newline only chain
  under `/bin/sh` (Linux/container), NOT Windows `cmd.exe`, so local `tsx` on Windows mis-tests them; the
  **Docker smoke is authoritative** (`|` happens to work on both). Registered in the 3 files; docs
  regenerated (20 labs, 16 built); `npm test` 77/77; shared files in sync.

### Lab 17 — Blind OS Command Injection · "Pulsecheck" host monitor (violet) · 30 pts · `isolated:true` · no DB · no bot
- **Second cmdi lab; BLIND.** `POST /api/monitor {host}` runs `nslookup <host>` via `child_process.exec`
  but returns **no command output** (only a message + timing) — so you exfiltrate **out-of-band**. Two
  side channels: **timing** (synchronous run → injected `sleep` delays the reply) and an **in-lab OOB
  collector** (`GET /collect?d=…` records beacons; SPA "Beacon monitor" polls `/api/collected` — same
  collect/monitor pattern as the XSS labs). Flag in `/tmp/flag.txt`.
- Tiers (all exfil via a `wget` beacon; busybox has `wget`/`sleep`): **low** = raw → `; wget …`;
  **medium** = strip `;`&`&` → **newline** chain; **high** = strip `;`&`&`&`|`&newline → **`$(wget …)`
  substitution** (side-effect beacon); **impossible** = `execFile('nslookup',[host])` (no shell → no
  delay/beacon). Smoke 4+2 = **6/6** (fresh container per case, so in-memory `/collect` never leaks
  solve→neg). SOLUTION teaches timing confirmation, OOB exfil, substitution, "blindness changes
  exploitation not the fix".
- **Design:** injection host is a **JSON body** (no URL-encoding needed); beacon targets the app's own
  `127.0.0.1:3000`; `isolated` keeps it in-lab; nested `$()` works in busybox ash. Registered in 3 files;
  docs regenerated (20 labs, 17 built); `npm test` 77/77; shared files in sync.

### Lab 18 — SSRF / Internal Service Discovery · "Linkpeek" URL preview (sky) · 25 pts · `isolated:true` · no DB · no bot
- **First SSRF lab.** `POST /api/fetch {url}` fetches a URL **server-side** (Node global `fetch`/undici,
  no new deps) and returns the body. The container runs a **second internal HTTP service on loopback
  `:8081` bound to `127.0.0.1` AND `::1`, NOT published** — reachable only via SSRF; `/admin/keys` holds
  the flag. That dual-stack internal listener is the key design piece.
- Tiers (all forms validated in real node:20-alpine before building — undici connects to `0.0.0.0`/`[::1]`,
  WHATWG normalises `127.1`/decimal/hex→`127.0.0.1`): **low** = raw → `http://127.0.0.1:8081/admin/keys`;
  **medium** = string-block `127.0.0.1`/`localhost` → `http://0.0.0.0:8081/…`; **high** = parse + block
  IPv4 loopback/private host (catches the normalised numeric forms) but **forgets IPv6** →
  `http://[::1]:8081/…`; **impossible** = `dns.lookup` the host + block if resolved IP is internal (IPv4
  **and** IPv6). Smoke 4+2 = **6/6**. SOLUTION teaches IP-representation tricks, IPv6/`0.0.0.0`/link-local
  coverage, resolve-the-address, allowlist, and DNS-rebinding/pin-the-IP as the complete fix.
- **Design:** URL in a JSON body (no encoding); `redirect:'manual'` + 3s timeout on the fetch; `isolated`
  so the only reachable target is the in-container service. Registered in 3 files; docs regenerated
  (20 labs, 18 built); `npm test` 77/77; shared files in sync.

### Lab 19 — JWT Authentication Bypass · "Keyhole" admin console (amber) · 30 pts · `isolated:true` · no DB · no bot
- **First JWT lab.** Login issues a JWT (`Authorization: Bearer`) with your `role`; `GET /api/admin/flag`
  needs `role=admin`. `demo` is a plain user — forge an admin token by abusing the per-tier VERIFIER.
  **JWT signing/verify is hand-rolled with `node:crypto`** (no library) precisely so each tier can show a
  real flaw a library would prevent. RSA keypair generated at boot; public key at `/api/pubkey`.
- Tiers: **low** = accepts **`alg:none`** (unsigned) → forge `{role:admin}` with empty sig; **medium** =
  HS256 with a **weak secret** (`s3cr3t`) → crack it (wordlist, hashcat 16500) + sign admin; **high** =
  **RS256/HS256 confusion** — verifier trusts the header `alg` and HMACs an HS256 token with the RSA
  public key → sign HS256 with the PEM from `/api/pubkey`; **impossible** = pin RS256 + verify with the
  public key + reject none/HS + check `exp`. Smoke 4+2 = **6/6**.
- **Design:** the crypto forgery for the smoke lives in `forge.mjs` (host-side helper, `$labdir`-relative,
  NOT shipped in the image) — techniques `none`/`crack`/`confusion`. SPA "Keyhole" decodes your token
  (header/payload) and lets you paste a forged token to test `/api/admin/flag` + `/api/me`. Local tsx
  forge test + Docker smoke both green (crypto is platform-agnostic, unlike the shell labs). Registered in
  3 files; docs regenerated (20 labs, 19 built); `npm test` 77/77; shared files in sync.

### Lab 20 — Business Logic / Price Manipulation · "Cartflow" store (green) · 45 pts · `isolated:true` · no DB · no bot
- **THE CAPSTONE (highest points; last unbuilt lab). First business-logic lab.** Cartflow is a small store
  with a per-user in-memory **wallet** (100 credits); the premium **Vault Pass** (`itemId: vault`, **500
  credits**) returns the FLAG in its checkout receipt. You can't afford it honestly, so you break the
  *rules of commerce*. Cloned Lab 16 (Fastify + `@fastify/cookie` + React, **`node:20-alpine`**, DEFAULT
  hardened runtime, no DB/bot). Login `demo`/`demo123`. Endpoints: `GET /api/catalog`, `GET /api/wallet`,
  `POST /api/redeem {code}` (single-use `WELCOME` promo, +250 — the RACE sink), `POST /api/checkout
  {itemId,qty,unitPrice?,discountPercent?,coupon?}` (the price sinks).
- **Three distinct business-logic bug classes, one per tier:** **low** = checkout **trusts a client
  `unitPrice`** → `{itemId:"vault",unitPrice:0}` buys it free; **medium** = server price + `qty>=1` range
  check but an **unbounded client `discountPercent`** → `discountPercent:100` → total 0 (>100 goes negative
  → wallet credited); **high** = price + discount fully **server-authoritative** (only capped server coupons
  `SAVE10`/`SAVE20` apply — not enough), the weak spot moved to the single-use `WELCOME` promo which
  redeems with a **check-then-act TOCTOU race** (`if(redeemed) reject → await persist → mark+credit`) →
  fire ~20 concurrent `/api/redeem` so they all pass the check before any commits → wallet credited several
  times → push past 500 → buy vault honestly; **impossible** = server-authoritative price/discount +
  **atomic** redeem (the redemption is **claimed synchronously BEFORE the await**) → exactly one winner
  (the other 19 get 409), one +250 = 350 < 500. Smoke 4 tiers + 2 neg = **6/6** (medium neg = client
  `unitPrice:0` ignored → 500 > 100 → 402; high neg = client `discountPercent:100` ignored → 402).
- **The race is genuine even on single-threaded Node** — Node interleaves requests at every `await`, so
  the `await persist()` between the check and the commit is a real TOCTOU. **GOTCHA (host-timing, not a lab
  bug):** the simulated-persist window is **`REDEEM_LATENCY_MS = 300`** (a deliberately generous "slow DB"),
  NOT a tight 50 ms — on this Windows box backgrounded `curl` processes spawn too slowly (~tens of ms each)
  to overlap a 50 ms window, so they serialised and the race couldn't be won in smoke; 300 ms is reliable on
  both this box and a fast Linux CI runner. The in-app **"⚡ Redeem ×20"** button uses `Promise.all` (true
  concurrency) so it wins regardless of the window.
- **UI "Cartflow":** login gate → store (item grid + highlighted Vault Pass) + a **Checkout console**
  (craft the raw `POST /api/checkout` body with attacker fields `unitPrice`/`discountPercent`/`coupon`,
  shows the HTTP status + JSON like a proxy) + a **Promo panel** ("Redeem once" vs "⚡ Redeem ×20
  concurrent" — solves high in-browser) + FlagBanner. SOLUTION teaches client-price trust, range/bounds
  validation, the TOCTOU race (parallel curl loop + Burp Intruder null-payload single-packet), and the fix
  (server-authoritative value + atomic claim: unique constraint / `ON CONFLICT` / `SELECT … FOR UPDATE` /
  compare-and-set / per-key lock). Verified: server+web `tsc` clean; per-tier tsx+curl (race wins at high:
  wallet 2350; atomic holds at impossible: wallet 350); Docker smoke **6/6**. Registered in the 3 files;
  docs regenerated (20 labs, **20 built**); `npm test` 77/77; shared files in sync.

### Hardening pass (2026-07-11)
- **Labs 06 & 07 — unbounded jsdom bot concurrency.** `agentVisit`/`moderatorVisit` spawned a
  full jsdom realm (several–tens of MB) per `POST /api/report` / `POST /api/review` with no cap —
  a burst of parallel trigger calls could OOM the 256 MB container (attacker self-DoS). Added
  `MAX_CONCURRENT_BOTS = 2` + a `botsInFlight` counter; the visit fn returns `false` at capacity
  (no spawn) and the route replies **429** `{ok:false, message:"…busy, try again…"}`. Server-only;
  smoke fires triggers sequentially so it stays green. Verified: labs 6&7 re-smoked **12/12**, and a
  burst of 10 parallel `/api/review` → exactly `{200:2, 429:8}`. (Lab 2's bot uses lightweight
  `fetch`, not jsdom, so it was left alone.)
- **Labs 01 & 02 — unbounded in-memory maps** (`failures`, `sessions`, `rememberTokens`) never
  evicted → memory could grow to the 128 MB cap under a long hydra/sqlmap run. Added a FIFO `cap()`
  helper (`while (m.size > max) m.delete(m.keys().next().value)`), MAX=2000, called after each
  `.set()`. Ephemeral+reaper made this low-risk, but now bounded.
- **Lab 05 — username collisions:** `insertProfile` used `Math.random().toString(36).slice(2,8)`
  (~1 B space, no uniqueness constraint). Now `user_<seq36>_<rand>` via a monotonic `userSeq++`
  counter — collision-free within an instance. Cosmetic (didn't affect the exploit) but tidy.

---

## 7. UI-completeness pass (2026-07-10)

User feedback: nav items were dead static text; apps felt like mockups. Made **every** lab SPA's
navigation functional (client-side tab/view state, **no backend change**) so they feel like real
apps. All flag-surfacing logic preserved. Details per lab in §6 (Lab 1 sidebar routes, Lab 2 folder
rail, Lab 3 rich cards + cart + tabs, Lab 4 Ship/Rates/Support, Lab 5 Teams/Help + the profile flow).
Frontend-only → rebuilt all images + full smoke stayed green.

---

## 8. Errors encountered & fixes (chronological-ish)

1. **@fastify/static "Method 'GET' already declared for route '/'" (Lab 2)** — static
   auto-registers `GET /`; collided with the explicit sink-bearing `GET /`. **Fix:** register
   static with `index:false`. (Lab 1 didn't hit it — no `/` route.)
2. **Lab 2 fixation returned no flags initially** — root cause was the above crash (server never
   started). Fixed by `index:false`.
3. **Lab 2 high was unsolvable (a bug)** — session regenerates on login. **Fix:** made the
   remember-me token (RMEMBER) mint from the fixed pre-login session and never rotate → the
   intended high-tier hijack. Every scored level must be solvable.
4. **tailwind typo** `'#2a3purposely'` in Lab 1 → `'#2a3546'`.
5. **Lab 3 pg-mem broken seed loop** → rewritten; later **pg-mem replaced by real PostgreSQL**
   (user chose "embed Postgres") so real sqlmap works. Introduced the per-lab runtime overrides.
6. **Supabase completions didn't persist (points/streak stayed 0)** — the `service_role` had **no
   grants on `public.user_progress`** (403 on read/write). **Fix:** `supabase_user_progress_grants.sql`
   now also `grant select, insert, update ... to service_role;` (run in Supabase SQL editor).
   Aggravating bug: submit handler didn't check the REST write's `.ok`, so a 403 was reported to the
   client as `{ok:true}` with a fake "+points" toast — now every PostgREST `.ok` is checked (502 on fail).
7. **Lab 4 error-based tier: `1/0` const-folding** — see §6 Lab 04 gotcha. **Fix:** `1/(SELECT 0)`.
   Found because the medium smoke extracted all `~` (0x7e) — the 500-oracle was always true.
8. **Lab 3 rendered a BLANK page after the UI pass (2026-07-10)** — in `StoreView` `meta()`, the
   swatch index used a **signed** shift `(h >> 3) % SWATCHES.length`; `h` is a uint32 hash, so with
   the high bit set `h>>3` goes negative → `neg % 4` negative → `SWATCHES[-2]` undefined →
   destructuring `[grad,ink]` throws "undefined is not iterable" → whole React tree unmounts → blank.
   **Fix:** unsigned shift `h >>> 3`. Only Lab 3 had hashing/computed-index destructuring.
9. **Background "node server" tasks report `failed exit 127` on teardown** — a harness artifact,
   not a real failure. The server works while running; use `Start-Process` to detach it.
10. **WSL Ubuntu can't reach the Docker daemon** — integration off. Worked around with a PowerShell
    smoke port; now Git Bash is installed and is the way (`labs/smoke-test.sh`).
11. **Lab 6 ENGAGE button didn't open the launch modal (2026-07-11)** — the launch modal in
    `js/app-spa.js` builds via `innerHTML`, interpolating per-tier `security` labels. Lab 6's medium
    label `'Strips <script> (non-recursive)'` contains a literal `<script>` which corrupted the
    modal markup → downstream elements became null → `hintBtn.addEventListener` threw → `launchLab()`
    aborted before adding the `show` class → invisible modal. **Fix:** added a module-scoped
    `escHtml()` helper and escaped `lab.title` and each tier `s.label` before interpolation.
    (The pre-existing `esc` helper was scoped *inside* `mdToHtml`, not reachable at module level.)

---

## 9. Debugging techniques discovered (reusable)

- **Headless React render to catch browser-only crashes** (no console access): `vite build`
  doesn't type/runtime-check, so runtime throws only show in the browser. To catch them, bundle the
  real component with **esbuild** (stub `.css` + the `../api` module, bundle React in for a single
  instance) and **SSR via `react-dom/server.node.js` `renderToString`**. Reuse a sibling lab's
  `web/node_modules` via esbuild `nodePaths` when the target lab's deps aren't installed. On Windows,
  static ESM imports need `file:///` URLs and `import(pathToFileURL(x).href)`. Scripts saved in the
  session scratchpad as `ssrtest*.mjs`. This is how bug #8 was pinpointed (initial render OK, but a
  `ProductCard` grid threw with an exact `meta()` stack).
- **After an image rebuild the running instance is stale** — the manager reuses a user's instance,
  so the user must Terminate + relaunch (or wait for the reaper) to get the new image.

---

## 10. Verification status

- **Full bash smoke: 119/119 (0 failed) across ALL 20 labs** — re-run in full this session (builds every
  image + runs all tiers + negatives). Each lab is 6 checks (4 tiers + 2 neg) except Lab 01 (single
  negative) → 19×6 + 5 = **119**. Run the whole suite from Git Bash:
  `bash labs/smoke-test.sh` (via `C:\Program Files\Git\bin\bash.exe`, which auto-adds the Docker bin to PATH);
  filter to one lab with `bash labs/smoke-test.sh NN`.
  Historical note: the "83/83 across labs 1–14" figure below predates labs 15–20.
- **Real-browser SPA smoke: 11/11** — a host-side Playwright driver (`spa-smoke.mjs` in the session
  scratchpad) runs each container, loads `/` in real Chromium, and asserts the SPA actually rendered
  (`#root` non-empty, brand text present, no uncaught JS errors) — catches blank-page/React crashes
  the curl exploit smoke can't see (precedent: the Lab-3 blank-page bug §8#8). Labs 01 & 10 log one
  benign `console.error` (a pre-login fetch/favicon 404), not a crash; lab 11 renders clean.
- Tests: `npm test` → **48/48** (scoring 8, coins 3, rate-limiter 4, locks 5, wallet 5, pickBest 4
  [P1]; markdown 6, admin-overview 4 [P3]; **9 end-to-end control-plane tests** [P3-followup] that boot
  the real Express app and drive /submit, /wallet, /admin, catalog, /healthz + rate-limit over HTTP with
  a faked Supabase + stubbed Docker — see §15).
- Server catalog live at `:3000` shows labs 1–14 with `hasContainer:true`; `/api/labs/14/solution`
  serves the walkthrough (8 sections, coin-gated → 401 unauth); no flag leaks in the client bundle.
- All 14 images built. Labs 3–5 embed a real PostgreSQL (~531 MB); labs 1/2/10/11/12/14 are
  `node:20-alpine` (~221–250 MB); **labs 6–9 + 13 run real Chromium (Playwright) on
  `node:20-bookworm-slim`, sharing one `zaplabs/base-chromium` layer** (see §6.1 dedup note).

---

## 11. Roadmap / what to do next

- **git DONE (2026-07-16, with the user's explicit approval):** repo is under version control on
  `main` and pushed to the **private** GitHub repo `balaji87-z/zap-labs` (initial 329-file commit +
  the dedup/hardening commits this session). `.env`, `.env.json`, `*.db`, `node_modules/`, build
  output are in a hardened `.gitignore` and verified NOT tracked (no secrets in history). `gh` is
  the git credential helper (see §2). Keep committing/pushing only when the user asks.
- **ALL 20 WEB-APP LABS ARE NOW BUILT.** SQLi (3–5), XSS (6–9), access-control (10–11), upload (12–13),
  traversal (14–15), command-injection (16–17), SSRF (18), JWT (19), and — as of this session —
  **business-logic Lab 20 (Price Manipulation, "Cartflow", 45 pts, the CAPSTONE)** are all DONE (6/6 each).
  `js/labs-data.js` declares ids 1–20 and every one has a container in `server/labs.js` → all launchable.
  **There is no next web-app lab in the current 20-lab plan.** Options from here: (a) extend the catalog
  beyond 20 (new modules — e.g. XXE, deserialization, GraphQL, request smuggling, prototype pollution),
  (b) a real-browser SPA-smoke pass over labs 15–20 (only lab 20's exploit smoke was run this session; the
  Playwright `spa-smoke.mjs` render check is CI-runnable — this box lacks the browser binaries), or
  (c) the deferred deploy/machine-lab work below.
- **Machine labs (Proxmox VMs)** untouched — a later phase.
- **Traefik routing** works on a standard Linux host but not on this preview Docker build; the
  default `port` mode is fully working for local/dev.

To build the next lab: `cp -r labs/11-vertical-privesc labs/NN-...` (or `labs/10-idor`) for another
authz/stateful lab — same Fastify+cookie+React, `node:20-alpine`, no DB/bot, and both already show the
Burp-like endpoint-prober UI pattern; or `cp -r labs/09-filter-bypass-xss`
for a Chromium-bot XSS-style lab, or `cp -r labs/05-second-order-injection` for a DB lab. Strip
`node_modules dist public web/node_modules web/dist`, implement the 4 tiers + `impossible`, write
`smoke.sh` (with `SMOKE_NEG`) and a detailed `SOLUTION.md`, register in `server/labs.js` (id, container),
`js/labs-data.js` (real tiers + hints + impossible), and `labs/smoke-test.sh` (add the `LABS` line),
then `bash labs/smoke-test.sh NN`. **Reuse the jsdom admin-bot pattern** (bot visit → inline-`<script>`
execution → XHR exfil to `/collect` → HttpOnly on impossible). jsdom primitives already locked
(scratchpad probes): inline `<script>` runs (any case), `</script>` breakout runs, `<`→`<`
escaping blocks it, but **no `fetch`, no `<img onerror>`, no `<script type=module>`**. Remember:
`node:20-alpine` runtime, `{memoryMb:256}`, and **escape any tier `security` label containing HTML**
in `js/labs-data.js` or it corrupts the launch modal (see §8 bug #11).

---

## 12. Security & operational constraints

- `.env` holds **real secrets** (Supabase service key, Resend key). Gitignored. NEVER
  commit or echo them.
- SOLUTION.md files contain only `FLAG{...}` **placeholders** — safe to serve publicly. **Real flags
  are per-instance random**, injected via the `FLAG` env at container launch, and never in the client
  bundle or in `js/labs-data.js`.
- The lab containers are hardened (cap-drop ALL, no-new-privileges, ephemeral, mem/pids limits,
  read-only rootfs except DB labs which need a writable PGDATA).

---

## 13. Persistent memory (auto-memory index)

Two memory files live in `C:\Users\kavin\.claude\projects\D--ascii-matrix-bg\memory\` (loaded each
session via `MEMORY.md`):

1. **`labs-containerization.md`** (type: project) — the full plan + progress log for making the labs
   real containerized targets: locked decisions (Docker+Dockerode / Proxmox split, Fastify+React+PG
   stack), the 4-tier convention, the realistic-UI pattern, per-lab build notes for labs 1–5, the
   embedded-Postgres recipe + runtime overrides, the UI-completeness pass, the Lab-3 blank-page bug +
   the SSR debug technique, the Lab-4 `1/0` const-fold gotcha, and the "use bash `labs/smoke-test.sh`
   via Git Bash" note. This is the richest source; read it first.
2. **`progress-save-service-role-grant.md`** (type: project) — RESOLVED. Why completions didn't
   persist (service_role lacked grants on `user_progress`) and the fix (run the updated
   `supabase_user_progress_grants.sql`). Includes the false-`{ok:true}` submit bug fix.

---

## 14. Quick start for a new session

```powershell
# 1. Confirm Docker + Git Bash
& "C:\Program Files\Docker\Docker\resources\bin\docker.exe" version --format '{{.Server.Version}}'
Test-Path "C:\Program Files\Git\bin\bash.exe"

# 2. Start the platform (detached)
Start-Process -FilePath "node" -ArgumentList "server/index.js" -WorkingDirectory "D:\ascii-matrix-bg" -WindowStyle Hidden
Invoke-WebRequest http://localhost:3000/api/labs/catalog -UseBasicParsing | Select-Object -Expand Content

# 3. Build + smoke a lab (or all)
& "C:\Program Files\Git\bin\bash.exe" -lc "cd /d/ascii-matrix-bg && bash labs/smoke-test.sh"   # expect 77/77

# 4. To add a lab: cp -r labs/13-content-type-bypass labs/14-... ; implement; register in 3 files; smoke it.
```

---

## 15. Platform-hardening pass (P1, 2026-07-21)

From a whole-codebase review, the highest-leverage non-lab improvements:
- **CI added** — `.github/workflows/ci.yml`: a `unit` job (`npm test`), a `labs-typecheck` matrix
  (server + web `tsc --noEmit` per lab, so a shared-code change can't silently break a lab), and a
  manual `smoke` job (`workflow_dispatch`, builds every image + runs the Chromium bots).
- **Control-plane now unit-tested (11 → 29)** — extracted the inline `rateLimiter` → `server/ratelimit.js`
  and the per-(user,lab) progress mutex → `server/locks.js` (`makeKeyedMutex`), both now used by
  `index.js`; exported `manager.pickBest`. New tests: `ratelimit.test.js` (4), `locks.test.js` (5,
  serialize/FIFO/self-GC/reject-without-wedge), `wallet.test.js` (5, spend idempotency / insufficient /
  getState, via a fake-PostgREST `global.fetch`), `lab-manager/manager.test.js` (4, pickBest). `npm test`
  glob widened to include `server/lab-manager/*.test.js`.
- **Cleanups** — removed the **unused `claude` dependency** (root `package.json` + lockfile); added a
  root **`README.md`** (the repo had none); consolidated the 6 `supabase_*.sql` files → kept the canonical
  **`supabase_setup.sql`** at root, moved the 5 superseded ones to **`supabase/legacy/`** (+ a README);
  updated the `/submit` DB-permission error string to point at `supabase_setup.sql`.
### P2 pass (2026-07-21, "all of P2 except deploy")
- **Lab-scaffold de-dup + drift guard** — `labs/_shared/` is now the single source of truth for the
  files that were copy-pasted across labs (`bot.ts` [06–09,13], `FlagBanner.tsx` [06–13],
  `copy-public.mjs`, `web/postcss.config.js`, `web/tsconfig.json`, `.dockerignore` [all]). Each lab still
  needs a physical copy (per-lab Docker build context), so `labs/sync-shared.mjs` propagates them
  (`--check` mode fails CI on drift — wired into the `unit` job). Running it reconciled the **2 drifted
  `FlagBanner.tsx` versions** (06–09 had `text-white` on the copy button; canonicalised to the newer
  `text-ink-950` — cosmetic; rebuild 06–09 images to see it). Per-lab files that legitimately differ
  (tailwind accent, vite dev-proxy, server/api/App) are not managed.
- **Launch/terminate rate-limited** — `server/lab-manager/routes.js` now puts the shared `rateLimiter`
  (40/60s per caller) on the lifecycle *mutations* (launch/extend/terminate); reads are unlimited. Was
  only `/submit` before, so a caller could thrash container churn.
- **`labs/spa-smoke.mjs` committed** — the real-browser render driver (was scratchpad-only): runs each
  built image, opens `/` in Chromium (Playwright, now a root devDep), asserts `#root` non-empty + no
  uncaught page error (catches blank-page/render crashes the curl smoke can't). Wired into the manual
  CI `smoke` job (build-all → spa-smoke → exploit smoke). *Couldn't run locally — this box's Playwright
  browser binaries are missing/stubbed (same env quirk as the curl `-F` issue); it's CI-runnable.*
### P3 pass (2026-07-21, "all of P3")
- **`app-spa.js` slimmed + tested** — extracted the pure, DOM-free helpers (`escHtml`, `mdToHtml`) to
  **`js/markdown.js`** (imported by `app-spa.js`), with **`js/markdown.test.js`** (6 tests). Made `js/`
  an ESM dir (`js/package.json` `{"type":"module"}`) so browser modules are Node-unit-testable; widened
  `npm test` to `js/*.test.js`. Verified the browser still loads it (`/js/markdown.js` → `text/javascript`).
  A *full* dismantling of the DOM controller was deliberately NOT attempted — it's browser-only and this
  box can't run a browser (Playwright binaries missing), so a big blind refactor was out of scope; this
  is the safe, verifiable slice.
- **Instructor/admin overview** — `GET /api/admin/overview` (role-gated: reads `users.role==='admin'`
  server-side via the service role) returns live instances (new `manager.listInstances()`) + platform
  completion stats. Pure aggregators in **`server/admin.js`** (`summarizeInstances`, `aggregateProgress`)
  with **`server/admin.test.js`** (4). Standalone **`admin.html`** renders it (reuses shared `escHtml`).
  Live-checked: 401 unauth / 200 catalog / admin.html served.
- **`create-lab` scaffolder** — `node labs/create-lab.mjs <NN> <suffix> <slug> ["Title"]` clones
  `labs/_template` (placeholders replaced, artefacts stripped, shared files synced) and prints the three
  registration snippets (it doesn't auto-edit the catalogs). Tested by generating + removing a throwaway.
- **Docs** — `docs/gen-labs.mjs` generates **`docs/labs.md`** (always-current catalog of all 20 labs
  from `js/labs-data.js` + `server/labs.js`); added **`docs/README.md`** as the docs index.
### P3 follow-up (2026-07-21, "e2e test + CI polish + health")
- **End-to-end control-plane test** — `server/index.test.js` boots the REAL Express app (index.js now
  `module.exports = app` + guards `listen` behind `require.main === module`) and drives it over HTTP with
  a **delegating fake `fetch`** (calls to the fake Supabase backend are stubbed; calls to our own server
  pass through to real fetch) + a **stubbed manager**. 9 tests: /healthz, catalog (asserts no `flag`
  leak), /submit (401 no-token / 401 bad-token / ok:false wrong-flag / correct-flag → points+coins),
  admin overview (401/403/200), /wallet, and the /submit 429 rate limit. Closes the "wiring untested" gap.
- **Platform `GET /healthz`** — fast, dependency-free liveness (`{ok, configured, uptime}`) for LBs /
  uptime monitors / orchestrators (was only per-lab before). A prerequisite for the deferred deploy work.
- **CI guards added** to the `unit` job: **docs-drift** (`gen-labs.mjs` + `git diff --exit-code
  docs/labs.md` so the catalog can't go stale), a **no-secret-files-tracked** guard, and **`npm audit`
  --omit=dev --audit-level=high**. (All verified locally: in-sync / clean / 0 vulns.)
### P3 follow-up 2 (2026-07-21, "SPA extraction + housekeeping")
- **More `app-spa.js` pure logic extracted + tested** — `renderLineChart` + a now-injectable
  `weeklyPoints` moved to **`js/charts.js`** (imported back; `getWeeklyPoints()` delegates), with
  **`js/charts.test.js`** (4). Also added **`js/gamification.test.js`** (5) covering the existing but
  untested pure progression math (`getRank`/`getNextRankInfo`/`getLevel`/`getStreak`) — it imports
  cleanly in Node (its DOM deps only touch the DOM inside constructors). `npm test` → **57/57**.
- **Housekeeping** — deleted the dead **`.env.json`** (keys `JWT_SECRET/PORT/DB_PATH` were for the
  abandoned sqlite/JWT backend; zero code refs; current app uses `.env`+Supabase) and fixed the docs
  that claimed it held live secrets. Fixed a **Docker anonymous-volume leak**: `labs/smoke-test.sh` now
  `docker rm -f -v` (was `-f`), so postgres-lab anon volumes are cleaned per run (they had accumulated
  to ~139 dangling volumes; run `docker volume prune -f` once to reclaim existing ones).
- **Still open (deferred, P2 #7 + beyond):** deploy story — TLS/prod path (Cloudflare kit removed,
  Traefik unverified) + Proxmox machine-lab orchestration (front-end only) — *user will handle later*;
  a fuller `app-spa.js` DOM-controller split + a11y/mobile pass and a client build/minify for
  `three-bg.js` (all need browser verification, not attempted here).

## 16. Engagement features (2026-07-22): attacker console + achievements/first-blood/seasons

Two flagship features added (npm test **57 → 68**; all pure logic unit-tested).

### 16.1 In-browser attacker console (the "web Kali")
Per-user, ephemeral **ttyd web terminal** preloaded with a pentest toolkit, so learners exploit
labs from the browser without installing anything.
- **Image `attacker/`** (`zaplabs/attacker`, alpine): `ttyd` + `curl/wget/nmap/sqlmap/nc/dig/openssl/
  python3/jq/git` + a bundled `wordlist.txt` + a themed MOTD (`motd.sh`) that shows `$TARGET` and
  example commands. **Build once: `bash attacker/build.sh`** (not built on this box yet).
- **`server/attacker/manager.js`** — its own `zaplabs.attacker=1` label namespace + reaper (separate
  from the lab manager). One box per user, `MAX_ATTACKERS=10`, TTL 30 min, port band **35000–35999**
  (above the labs' 34xxx). Same hardening (cap-drop ALL, no-new-privileges, mem/pids caps, ephemeral).
  Reaches host-published lab ports via `ExtraHosts: host.docker.internal:host-gateway`;
  `reachableTarget()` rewrites `localhost/127.0.0.1` → `host.docker.internal` (unit-tested).
- **`server/attacker/routes.js`** mounted at **`/api/attacker`** (`status`/`instance` GET/POST/DELETE/
  extend), rate-limited, auth like the lab routes. Reaper started in `index.js` boot.
- **SPA:** "⚡ Attack console" button in the launch modal's live-instance row → `openAttackConsole()`
  spins up (or reuses) the box, embeds ttyd full-screen (`.console-overlay`), pointed at the live
  target. **Per-box auth token (2026-07-23):** the manager mints a 128-bit `CONSOLE_TOKEN` per box;
  the terminal serves ttyd under `--base-path /<token>/` (no/wrong token → 404) and the desktop sets
  it as the x11vnc VNC password (noVNC embeds `?password=<token>`). The token is returned only to the
  authenticated owner in the launch response and echoed on reuse (from the `zaplabs.token` label).
  Verified: `/token/` 200 while `/` and `/wrong/` 404 (+ bash spawns via `/token/ws`); desktop x11vnc
  runs `-rfbauth` not `-nopw`.
- **Localhost-only port binding (2026-07-23):** both managers now publish host ports on
  **`127.0.0.1`** by default (`PUBLISH_IP` env), so labs + consoles are reachable from the browser on
  the Docker host but **not from the LAN**. Verified on Docker Desktop the console still reaches labs
  via `host.docker.internal` even when both are 127.0.0.1-bound. For a remote/native-Linux deploy set
  `PUBLISH_IP=0.0.0.0` (+ TLS/auth in front) or use `ROUTING_MODE=traefik`. (Token + localhost bind
  close network exposure for local use; TLS is still the remaining piece for a public remote deploy.)
- **Labs-page launcher** (target-driven): the **Labs page** (under the catalog) lists your LIVE lab
  instances (`manager.listForUser` → `GET /api/attacker/targets`) with an Attack button each, plus
  "open without a target". You can't recon a lab that isn't running, so it attacks what IS running.
  (`renderConsolePanel`/`bindConsolePanel`/`refreshLabsConsole`; moved here from the dashboard.)
- **GUI desktop variant (2026-07-22):** a second flavour — `attacker/Dockerfile.desktop` →
  `zaplabs/attacker-desktop` (~4 GB): **noVNC** (Xvfb + **XFCE session** + x11vnc + websockify) streaming a
  Linux desktop with **Burp Suite CE + OWASP ZAP + Firefox** (Burp/ZAP also in the app menu, or launched
  from the terminal via `burp`/`zap` wrappers on JRE 21). Same manager, selected by `variant`
  (`terminal`|`desktop`) in `POST /api/attacker/instance`; `manager.specForVariant` picks image + runtime
  (desktop = 2 GB RAM, 1.5 vCPU, 512 MB shm; unit-tested). One box per user — asking for a different
  flavour replaces the old one. SPA console panel has a **Terminal / Desktop GUI** toggle; desktop embeds
  `/vnc.html?autoconnect`. Build with `bash attacker/build-desktop.sh`. `/api/attacker/status` reports
  `{images:{terminal,desktop}}` so the UI can flag an unbuilt image.
- **Clipboard + interactive desktop pass (2026-07-23, commit `594fb68`):** copy-paste was broken/awkward
  in both consoles, and the GUI was a bare grey fluxbox root window. Fixes:
  - **Terminal (ttyd):** added `-t copyOnSelect=true` (+ `rightClickSelectsWord`, `fontSize=15`) and, more
    importantly, **documented the clipboard keys that actually work in a cross-origin iframe** (SPA `:3000`
    → box `:<port>`): **select + `Ctrl+Insert`** to copy, **`Shift+Insert` / `Ctrl+Shift+V`** to paste — the
    *synchronous* keyboard clipboard events work cross-origin, whereas the *async* right-click /
    `navigator.clipboard` paths are browser-blocked cross-origin. `Ctrl+C`/`Ctrl+V` are terminal signals,
    not copy/paste — the #1 confusion. Shown in `motd.sh` + a new hint in the SPA console bar.
  - **Desktop:** **fluxbox → a full XFCE session** (`xfce4-session xfwm4 xfce4-panel xfdesktop4
    xfce4-terminal xfce4-settings thunar`) — panel, app menu, window decorations, right-click desktop menu,
    settings, file manager. **Burp/ZAP app-menu launchers** added (`/usr/share/applications/*.desktop`).
    **Clipboard bridged with `autocutsel`** (a daemon per PRIMARY + CLIPBOARD selection) so copy-paste works
    inside the desktop and syncs with the **noVNC clipboard panel** (host↔desktop: expand the noVNC bar →
    Clipboard). The XFCE apt layer is placed **after** the cached ZAP/Burp/JRE download layers in
    `Dockerfile.desktop` so a UX change doesn't re-pull them (~+80 MB, 4.07 GB total). `XFCE_PANEL_MIGRATE_DEFAULT=1`
    skips the first-run panel prompt on the headless box; HEALTHCHECK start-period bumped 20s→30s; SPA desktop
    mount delay 5s→8s.
  - **GOTCHA (boot hang, fixed):** `autocutsel -fork` did **not** detach on this build and ran in the
    foreground → the entrypoint blocked after the first autocutsel and **only Xvfb + one autocutsel started**
    (no XFCE/x11vnc/websockify, `/vnc.html` never 200). Fix: background autocutsel with `&` (drop `-fork`),
    and move the `x11vnc -storepasswd` into the `if` CONDITION so a non-zero exit can't trip `set -e`.
  - **Verified (services only):** terminal box token-gated (200 vs 404) + ttyd flags accepted; desktop box
    brings up XFCE (xfwm4/panel/xfdesktop/xfsettingsd) + autocutsel + x11vnc(`-rfbauth`) + websockify,
    `/vnc.html` 200 in ~4s, Burp/ZAP launchers present on JRE 21; `npm test` 77/77. **NOT verified:** the
    actual in-browser clipboard round-trip (this box has no display / Playwright browser binaries) — the
    daemons/flags are all in place but the click-level clipboard behaviour needs a real browser to confirm.
- **Console hardening + UX arc (2026-07-23, commits `0f002fd` → `42553d6` → `7d915fe`, + this pass):** a
  run of console improvements on top of the XFCE pass. See `attacker/README.md` for the current shape.
  - **Health-gate launch** — `manager.launch()` waits for the box HEALTHCHECK before returning (desktop
    ≤45s, terminal ≤12s); SPA mount delay dropped to ~1.5s/0.3s. No more blank first paint.
  - **Extend + idle-TTL** — console overlay has a live ⏱ timer + a +15 min button + auto-extend under 3
    min; `manager.release()` + `POST /instance/release` soft-releases the box on overlay close (TTL → a
    2-min grace) so an abandoned console reaps promptly.
  - **Tools + wordlists** — ffuf, gobuster, jwt_tool, hydra, john + a curated SecLists subset (`~/wordlists`)
    via a shared `attacker/install-extras.sh` (both images); terminal adds `trz`/`tsz` (ttyd trzsz file
    transfer). Distro tools are best-effort per-package (Alpine lacks hashcat/whatweb; Debian lacks nikto).
  - **Toolkit expansion (2026-07-24, commits `5ee71b4` → `a60b81a`) — build-validated on both images.**
    Added a curated set matched to the 20 labs' attack classes: **dalfox** (XSS module, labs 6–9;
    Go single-binary via `install-extras.sh`), **exiftool + imagemagick** (craft polyglot/malicious
    uploads, labs 12–13), **socat + tmux** (shell/relay + multi-pane sessions for the cmdi labs 16–17) —
    all four distro tools go through each image's existing best-effort apk/apt loop (Alpine `exiftool`;
    Debian `libimage-exiftool-perl`). **mitmproxy split — DESKTOP-ONLY:** its `mitmproxy-rs`/`aioquic`
    deps ship only glibc (manylinux) wheels, so it installs on the **debian desktop** box (verified
    `mitmproxy 11.0.2` + `mitmdump`) but is **skipped on the terminal's musl/alpine base** (no Rust
    toolchain to build them) — the best-effort `pip3 || echo skip` keeps the build green, and the
    terminal MOTD/README were corrected to not promise it. **Both images rebuilt & the tools confirmed
    at runtime** (terminal: dalfox/exiftool/imagemagick/tmux/socat present, mitmproxy absent; desktop:
    all six present). Skipped as low-yield for these bespoke, internal, isolated targets: subfinder/
    amass/gau/waybackurls/theHarvester (no OSINT/DNS surface) and nuclei (known-CVE templates).
  - **Firefox ↔ Burp/ZAP** — a preconfigured `burp` Firefox profile (proxy 127.0.0.1:8080 + enterprise
    roots) + a "Firefox (Burp proxy)" launcher; the `burp`/`zap` wrappers auto-import the proxy CA once it's
    up (`attacker/trust-proxy-ca.sh`, via certutil into the profile — no root). Default Firefox stays direct.
  - **Strong desktop auth** — the noVNC **websocket** is gated by the full 128-bit token via websockify's
    TokenFile plugin (VNC-password auth alone truncates to ~32 bits); noVNC sends `?path=websockify?token=…`.
  - **Network segmentation** — boxes run on a dedicated `zaplabs_attacker` bridge. True internet-egress
    blocking is host-level (`attacker/egress-firewall.sh`, Linux deploy hosts only — boxes are cap-drop ALL
    so they can't firewall themselves).
  - **Image trim** — dropped the redundant `default-jre` (Java 17; Burp/ZAP run on Temurin 21). Desktop
    `docker images` size now ~1.6 GB (the old 4 GB figure double-counted shared layers).
  - **Desktop resize** — noVNC `resize=remote` + x11vnc `-xrandr resize` + Xvfb 1920×1080 RANDR.
  - **★ Same-origin console proxy (`server/attacker/proxy.js`)** — the big one. The SPA now embeds each box
    under the PLATFORM origin at `/console/<token>/` (HTTP + a raw-socket WS proxy, scoped to `/console/*`,
    gated by `CONSOLE_SAME_ORIGIN`, default on). Same-origin ⇒ the browser clipboard API is unrestricted
    (a cross-origin iframe blocked it). ttyd's base-path is now `/console/<token>` (proxy passes through);
    noVNC strips the prefix; `manager.boxForToken()` maps token→port; the SPA falls back to the box origin if
    the flag is off. **Verified HEADLESSLY end-to-end:** HTTP 200 + ttyd page through the proxy, **WS upgrade
    101 + `Sec-WebSocket-Accept`**, wrong-token 404, non-console routes untouched. **Still needs a real
    browser:** the visual clipboard round-trip + the desktop `resize=remote` fit.
  - **Tests** — `attacker/manager-smoke.mjs` (real manager: launch→health-gate→network→boxForToken→reuse→
    release→terminate — passes locally) + `attacker/console-smoke.mjs` (real Chromium: ttyd mounts + token
    gate; noVNC connects + framebuffer paints); both wired into CI's manual `smoke` job. **`proxy.js` also
    unit-tested** (`server/attacker/proxy.test.js`: `matchConsoleUpgrade` + `consoleTargetPath` routing).
  - **★ BROWSER-CONFIRMED (2026-07-24):** the user verified the consoles live — same-origin clipboard
    copy-paste, held-key auto-repeat, and the desktop filling the modal all work. (Supersedes the earlier
    "still needs a real browser" caveats above.) Two follow-up fixes it drove: WS-proxy **TCP_NODELAY** (laggy
    keystrokes), **`xset r on`** / TigerVNC (held-key repeat), and the **desktop switched Xvfb+x11vnc →
    TigerVNC Xvnc** so noVNC `resize=remote` (client-driven `SetDesktopSize`) fills the modal crisply; the
    console modal was enlarged to near full-viewport, and got an **a11y/mobile pass** (role=dialog/aria-modal,
    Esc-to-close, focus-on-open, full-screen + wrapping bar on phones, reduced-motion).
  - **Deploy/TLS kit (`deploy/`)** — Caddy auto-HTTPS front (`Caddyfile` + `docker-compose.yml` +
    `.env.example` + `zaplabs.service` + `DEPLOY.md`). Because the consoles are same-origin, ONE TLS front
    covers the SPA + API + console `wss`. Platform binds `127.0.0.1:3000`; Caddy terminates TLS. Compose
    validated; **not deploy-verified here** (no public domain). Labs: remote learners exploit them FROM the
    console (host.docker.internal) over HTTPS; direct browser access to a lab's own UI still needs
    `ROUTING_MODE=traefik` (documented as the remaining piece).

### 16.2 Achievements, first-blood & seasons
- **Pure modules (unit-tested):** `server/achievements.js` (10 achievements + `evaluate(ctx)`/
  `newlyEarned`), `server/seasons.js` (ISO-week `seasonId`/`currentSeason`). Tests: `achievements.test.js`
  (5), `seasons.test.js` (4), `attacker/manager.test.js` (2).
- **`server/achievements-store.js`** (service role, wallet.js pattern): `recordSolve()` claims first
  blood (race-safe via the `first_bloods` composite PK), adds season points, and unlocks newly-earned
  achievements; plus `getUserAchievements` / `getSeasonLeaderboard` / `getRecentFirstBloods` (usernames
  joined server-side since `users` is select-own). All best-effort — a hiccup never fails a saved solve.
- **Schema:** appended **section 7 to `supabase_setup.sql`** — `first_bloods`, `user_achievements`,
  `season_scores` (server-write-only; `user_achievements` select-own; leaderboards via endpoints).
  **DEPLOY STEP: re-run `supabase_setup.sql`** (idempotent) to create the three tables.
- **Wiring:** `/submit` calls `recordSolve` (on a newly-solved level) and returns `firstBlood` +
  `newAchievements` + `season`. New read endpoints: **`/api/achievements`**, **`/api/leaderboard/season`**,
  **`/api/first-bloods`** (all degrade to empty when unconfigured — live-verified).
- **SPA:** solve toasts for 🩸 first blood + 🏅 achievements; a dashboard **Achievements grid** +
  **weekly-season leaderboard** panel (`renderAchievements`/`renderSeasonBoard`, CSS in `deck.css`).
  Added icons `flag/shield/crown/star/bolt/blood` to `js/icons.js`.

### 16.3 Season rollover rewards (weekly #1 payout)
When an ISO-week season ends, it's **settled**: the #1 gets **100 coins** (`SEASON_CHAMPION_COINS`
in `coins.js`) + the one-off **`season_champion`** badge (event achievement, `test:()=>false` so
threshold eval never grants it).
- **Pure (unit-tested):** `seasons.js` gained `hasEnded` / `settleableSeasons` / `pickWinner`
  (highest points, tie → earliest `updated_at` → user_id). `season-rollover.test.js` (4) drives the
  full settle against a fake PostgREST: pays once, **idempotent** (no double-pay), skips the current
  week, empty season pays nobody.
- **`server/season-rollover.js`** (service role + wallet): `settle()` finds ended-but-unsettled
  seasons and, **claim-first** (insert `season_results` row → only the 201 winner pays; 409 loser
  skips), pays coins + grants the badge. Idempotent & concurrency-safe; the rare crash-between-claim-
  and-pay leaves settled-but-unpaid (safer than double-pay). `getRecentResults()` = hall of fame.
- **Schema:** `supabase_setup.sql` **section 7d** adds `season_results` (PK season_id = the claim).
- **Wiring:** `index.js` runs `seasonRollover.settle()` **on boot + hourly** (`.unref()`), independent
  of Docker (needs only Supabase). New endpoint **`/api/leaderboard/season/results`**.
- **SPA:** season panel shows the "win → champion + 100 coins" note + a **past-champions** list
  (`renderSeasonChampions`); the badge appears in the achievements grid. npm test **68 → 75**.

## 17. Legal / consent UI (2026-07-23)
Public-launch basics (all static/client-side — no server logic, no image rebuild):
- **`privacy.html` + `terms.html`** — self-contained pages (shared `css/legal.css`) covering data
  collected (email/username/progress/audit-logs incl. IP+UA), storage (localStorage only, no
  tracking cookies), processors (Supabase/Resend), GDPR rights, and — critically for a hacking
  platform — an **Acceptable-Use Policy** (only attack the provided labs; no unauthorised testing) +
  liability disclaimer. Both carry a "template, not legal advice — have a lawyer review + fill the
  `[…]` placeholders" banner.
- **Signup consent checkbox** — `#consentField` in `index.html` (shown only in register mode via
  `form.js` `toggleMode`); `handleRegister` blocks registration until it's checked. Footer `.legal-links`.
- **Storage notice** — `js/cookie-notice.js` (self-injecting banner + styles, dismissal saved to
  localStorage) included on `index.html` + `app.html`. Informational, NOT a consent gate — the app
  uses only essential/functional storage (auth session + prefs), which is consent-exempt; add a real
  consent gate only if analytics/tracking is ever introduced.
- Verified: pages serve 200 (`/privacy.html`, `/terms.html`, `/css/legal.css`), JS clean, tests 77/77.

## 18. Linux migration + verification pass (2026-07-24)

The project moved off Windows (Docker Desktop preview / PowerShell / `D:\`) onto **Kali Linux**
(`/home/kali/Downloads/ascii-matrix-bg`, zsh, **native Docker 29.5.0 on PATH**, Node 24). This
removed every Windows-only limitation noted earlier (WSL can't reach the daemon, Git-Bash-only smoke
harness, mingw `curl -F` breakage, stubbed Playwright, unverifiable Traefik). The harness scripts are
portable (`command -v docker`), so `labs/build-all.sh` / `labs/smoke-test.sh` run directly.

### 18.1 Full native verification (all green)
- **Unit tests `npm test` → 81/81** (grown from 77).
- **All 20 lab images built** (`build-all.sh`, 0 failed) + the shared `zaplabs/base-chromium`.
- **Full bash smoke → 119/119** (every tier + negatives, incl. Postgres labs + real Chromium bots).
- **Both attacker consoles built:** `zaplabs/attacker` (terminal, ~2.6 GB) + `zaplabs/attacker-desktop`
  (noVNC/XFCE/Burp/ZAP/Firefox, ~5 GB per `docker images`' layer double-count). Platform reports
  `{images:{terminal:true,desktop:true}}`.
- **spa-smoke (real-browser render check):** intentionally **not run** this session (host Playwright
  chromium/headless-shell install kept getting corrupted by overlapping installs stepping on the
  same `~/.cache/ms-playwright` dir — lesson: run ONE `playwright install` and don't `rm`/re-run its
  cache dir mid-extraction). It's optional (curl smoke already covers exploit paths); re-runnable via
  `node labs/spa-smoke.mjs` once the browser is cleanly installed.
- **One-time host note:** the Windows-copied `node_modules/.bin/*` shims lost their exec bit;
  `chmod +x` fixed all 32 `.bin` dirs so `npx` works.

### 18.2 Traefik routing — PROVEN on Linux (was "unverifiable")
`ROUTING_MODE=traefik` now works. The Windows 400-wall (daemon newer than Traefik's client) is gone;
the remaining issue is that Docker Engine 29 defaults to **MinAPIVersion 1.40** while Traefik 3.5.6
negotiates the **1.24** floor (`client version 1.24 is too old`). The compose's `DOCKER_API_VERSION=1.44`
env is a **no-op** (Traefik ignores it — verified set-in-container yet unused). **Fix is daemon-side:**
a systemd drop-in `Environment="DOCKER_MIN_API_VERSION=1.24"` + restart docker. After that a labelled
container auto-routed end-to-end (`trtest@docker → Host(...) | enabled`, reachable via Traefik :80).
Captured in `docker-compose.yml` comments + `deploy/DEPLOY.md` (commit `47e0503`) and the
`traefik-linux-daemon-fix` memory. **sudo is password-gated** on this box (user applies daemon changes).

### 18.3 Local TLS deploy verification (no public domain)
Verified the whole deploy topology locally with **Caddy's internal CA** (new `deploy/Caddyfile.local`,
`tls internal` for `labs.localhost`): TLSv1.3 handshake, **cert chain validates** (curl `--cacert`,
`ssl_verify_result:0`), `healthz`/`catalog`/SPA all **200 over HTTPS** → loopback platform, and the
**console `wss` upgrade forwarded through Caddy** (404 on a bogus token = proxy wired; 101 needs a live
box). Only unexercised bits: real Let's Encrypt issuance (needs a public domain) + a live attacker-box
`wss`. Torn down after (platform/Caddy/Traefik/`zaplabs_net` all removed; the 23 images stay).

### 18.4 Impossible-tier "Network error" — root-caused & fixed (commit `ae4a012`)
Reported bug: launching the **impossible** tier failed with "Network error — is the server running?"
across all labs. Root cause is **`net::ERR_NETWORK_CHANGED`**, NOT a lab/tier/server bug: starting (or
removing) a lab container makes Docker create/tear down a `veth` on the host, Chrome sees the network
change and **aborts in-flight requests**. The launch POST was held open **15–31 s** across the
health-gate, so it was almost always in-flight during its own container's veth creation → aborted,
even though the box came up. Impossible looked special only because it's the tier launched **fresh**
most often (low/med/high were usually reused → no new container → no churn). Proven: container serves
identically at impossible (200/healthy), `manager.launch(...,'impossible')` returns a valid target,
`/instances` responds in 18 ms.
- **Fix (async launch + recovery):** new `manager.precheck()` (fast container-free image/reuse/capacity
  gate); `POST /instances` now **reuses synchronously (200)** or **ACKs a new launch with 202
  `{status:'starting'}`** and creates the container **in the background** — the POST returns in ~0.2 s
  instead of spanning the churn. `launch()` keeps its authoritative race-safe reuse/capacity/health
  logic under the lock. Client (`app-spa.js`) handles 202 by polling `/current`, recovers from a
  mid-flight abort the same way, and confirms/retries on a terminate abort.
- **Verified server-side:** `npm test` 81/81; end-to-end 202→poll(up on poll 1)→reuse(200)→terminate.
  **Still needs a browser** to confirm the console noise is actually gone (deferred by the user).

### 18.5 Git
Committed to `main` (as `kavin2808 <kavinchris007@gmail.com>` — matching repo history; identity had to
be set locally) and **pushed** to `balaji87-z/zap-labs` via `gh auth setup-git` (the Linux box had no
credential helper): `ae4a012` (async-launch fix) + `47e0503` (deploy/Traefik docs + `Caddyfile.local`).

## 19. Hardening pass (2026-07-25)

A full-perspective improvement sweep on the Linux deploy. All committed to `main` and verified live
against the local-TLS stack (Caddy internal CA → loopback platform). Tests **93/93**, ESLint clean.

- **19.1 Security headers** (`b20e701`) — both Caddyfiles now set HSTS, `X-Frame-Options: SAMEORIGIN`
  (console is iframed same-origin — **not** `DENY`), a CSP pinned to the CDNs/Supabase the pages use,
  `Permissions-Policy`, and drop the `Server` header. Verified over HTTPS. `'unsafe-inline'` is
  required (inline scripts/handlers, no nonce pipeline) — documented as defense-in-depth. Gotcha:
  Caddy bind-mounts the Caddyfile by inode, so an edit needs a container **restart** (reload alone
  keeps the old inode).
- **19.2 Async-launch failures surfaced** (`b20e701`) — the 202 background launch was fire-and-forget;
  a failure left the client polling to a silent timeout. Added a per-(user,lab) failure registry in
  the lab manager; `GET /current` now reports the reason and the SPA shows it. Unit-tested.
- **19.3 ESLint + CI lint** (`3a8fc71`) — bug-focused flat config scoped to our code (server CJS,
  browser-ESM client, `.mjs` tooling; vendored lab apps + `.claude` ignored); `npm run lint` wired
  into the fast CI job. Surfaced + fixed real dead code (unused `completed`, unused `genToken`) and
  documented the intentional iframe-reload self-assign. Playwright bumped `1.49.1 → ^1.62.0` (clears
  the SSL-download advisory; prod-only audit CI gates on is 0).
- **19.4 Observability** (`d93c90d`) — `server/metrics.js` (dependency-free counters/gauge +
  Prometheus renderer) and `server/obs-log.js` (JSONL lifecycle log; reserved keys can't be clobbered
  by caller fields). `GET /metrics` is **off unless `METRICS_TOKEN` is set** (404 otherwise), then
  Bearer-gated — because the platform sits behind a public proxy. Verified live: 404→401→200,
  `zaplabs_lab_launches_total` increments on launch. Subtlety: `launch()` resolves only after
  `waitHealthy`, so a metric read right when `/current` first shows the URL can race ahead of the
  counter — not a bug.
- **19.5 Deploy docs** (this commit) — `deploy/DEPLOY.md`: egress firewall elevated to **REQUIRED**
  for shared deploys, `METRICS_TOKEN` documented, and a **single-node scale-ceiling** note (in-memory
  rate limiter / expiry / counters don't scale horizontally as-is — shared state needed for multi-node).

## 20. Linux deploy routing & DNS fixes (2026-08-24)

Full infrastructure fixes for host browser and desktop console lab access on the Linux deploy.

### 20.1 — The `*.localhost` problem & domain migration

**Root cause:** glibc's `getaddrinfo()` and Firefox special-case `*.localhost` → `127.0.0.1`,
bypassing `/etc/hosts` entirely. No `/etc/hosts` entry, dnsmasq, or `resolv.conf` trick can
override this — it's hardcoded before DNS resolution.

**Fix:** changed `LAB_DOMAIN` from `labs.localhost` to `labs.local`. The `.local` TLD is not
special-cased by glibc, so `/etc/hosts` entries work normally.

**File:** `server/lab-manager/manager.js` line 40
```js
const LAB_DOMAIN = process.env.LAB_DOMAIN || 'labs.local';
```
(was `'labs.localhost'`)

### 20.2 — Entrypoint hostname injection

Both entrypoints now parse the `TARGET` env var, extract the hostname, and add it to `/etc/hosts`
pointing at `host.docker.internal` (Docker gateway).

**File:** `attacker/entrypoint.sh` (Alpine, terminal)
```sh
if [ -n "$TARGET" ]; then
  HOST=$(echo "$TARGET" | sed 's|https\?://||;s|/.*||;s|:.*||')
  if [ -n "$HOST" ] && ! grep -q "$HOST" /etc/hosts; then
    echo "host.docker.internal $HOST" >> /etc/hosts
  fi
fi
```

**File:** `attacker/entrypoint-desktop.sh` (Debian, desktop) — same logic, but Debian requires
`su root` which fails without a password. Workaround: Docker `ExtraHosts` injects the entry at
container creation time (see §20.4).

**Alpine vs Debian gotcha:** `su root` works on Alpine (no password), fails on Debian (password
required). Entrypoint `/etc/hosts` writes must use Docker's `ExtraHosts` for Debian-based images.

### 20.3 — Traefik host-based routing

**Path-based attempt (abandoned):** `PathPrefix(/slug)` + `StripPrefix` loaded all assets
correctly (HTML/CSS/JS/API all 200), but the React SPA rendered a blank page — unknown SPA
routing/initialization issue with path rewriting.

**Restored:** host-based `Host(\`lab-X-token.labs.local\`)` rule. Works correctly.

**File:** `server/lab-manager/manager.js` — Traefik label generation
```js
`traefik.http.routers.${name}.rule=Host(\`${hostname}.${LAB_DOMAIN}\`)`,
```

### 20.4 — ExtraHosts & network bridging

**File:** `server/attacker/manager.js` — dynamic ExtraHosts per lab container
```js
ExtraHosts: [`${labHostname}:host-gateway`],
```
Docker's `host-gateway` magic resolves to the host IP on the container's bridge network.

**File:** `server/lab-manager/manager.js` — post-start network connect
```js
const ATTACKER_NETWORK = 'zaplabs_attacker';
// After container.start():
await docker.getNetwork(ATTACKER_NETWORK).connect({ Container: container.id });
```
This ensures every lab container is on both `zaplabs_net` (Traefik routing) and
`zaplabs_attacker` (console segmentation).

### 20.5 — Host-side DNS (dnsmasq-labs)

Installed a standalone dnsmasq systemd service for host browser resolution of `*.labs.local`.

**File:** `/etc/systemd/system/dnsmasq-labs.service`
```ini
[Unit]
Description=dnsmasq for *.labs.local
After=network.target

[Service]
ExecStart=/usr/sbin/dnsmasq --no-daemon --address=/labs.local/127.0.0.1 --port=53
Restart=always

[Install]
WantedBy=multi-user.target
```

**NetworkManager config:**
```
ipv4.dns=127.0.0.1
ipv4.ignore-auto-dns=yes
```

**Why standalone:** NetworkManager's built-in dnsmasq plugin doesn't bind to port 53 (it's
internal only). A standalone dnsmasq service on port 53 is needed for host-side resolution.

### 20.6 — E2E verification results

Full infrastructure chain verified end-to-end:

| Component | Status | Detail |
|---|---|---|
| Platform `:3000` | ✅ | Healthy, uptime tracked |
| Traefik `:80`/`:8080` | ✅ | 4 routers, 5 services |
| dnsmasq-labs | ✅ | `*.labs.local` → `127.0.0.1` |
| Lab launch (202 async) | ✅ | Lab 1 running, Traefik host-based routing |
| Host browser access | ✅ | `http://lab-X-token.labs.local/` → 200, HTML/CSS/JS serve |
| Desktop console | ✅ | Port 35440, noVNC, Firefox inside XFCE |
| Desktop → lab access | ✅ | `/etc/hosts` → Docker gateway → Traefik → 200 |
| Flag submission | ✅ | Requires real Supabase JWT (by design for scoring integrity) |

### 20.7 — Egress firewall

**File:** `attacker/egress-firewall.sh` — host-side iptables rules for `zaplabs_attacker` network.

Creates chain `ZAPLABS_ATTACKER_EGRESS` that allows:
- Established/related return traffic
- DNS (`udp/tcp 53`)
- Docker host gateway (lab ports + platform)
- Intra-network traffic (box↔box)

Drops all other outbound (internet).

Inserted into `DOCKER-USER` chain.

**Run:** `sudo bash attacker/egress-firewall.sh zaplabs_attacker`
**Undo:** `iptables -D DOCKER-USER -i $BRIF -j $CHAIN; iptables -F $CHAIN; iptables -X $CHAIN`

## 21 — Internet Exposure + Desktop Console Fixes (2026-08-24, updated 2026-08-25)

### 21.1 — Internet exposure via ngrok (permanent URL)

ISP uses CGNAT (Airtel India, public IPv4 `106.51.150.101` is not routable). VirtualBox
port forwarding is useless. Solution: **ngrok** for permanent internet access.

**Setup:**
```bash
# Install (one-time)
curl -s https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-amd64.tgz -o /tmp/ngrok.tgz
tar xzf /tmp/ngrok.tgz -C ~/bin

# Authenticate (one-time)
~/bin/ngrok config add-authtoken <YOUR_TOKEN>

# Start tunnel
~/bin/ngrok http 3000
```

**Current permanent URL:** `https://recreate-swaddling-swimwear.ngrok-free.dev`
(Assigned to ngrok account; does not change on restart.)

**Previous:** Cloudflare Quick Tunnel (`cloudflared`) — removed because URL changed on restart.
DuckDNS registered: `zap-labs.duckdns.org` → `106.51.150.101` (token `2eda9e83-1fff-4e76-b3ba-6614b5a74e8b`).
DuckDNS record is kept current but cannot receive inbound traffic due to CGNAT.

**Files:** `deploy/.env`, `.env` (root)

### 21.2 — Lab proxy route for traefik mode through tunnel

**Problem:** In traefik mode, lab URLs are relative paths (`/api/labs/proxy/<token>/`).
These work in the SPA (same-origin) but not inside Docker containers or through the tunnel
as standalone URLs.

**Fix:** Added `/api/labs/proxy/:token/{*path}` route in `server/index.js` (line ~49) that
proxies HTTP requests to the lab container's Docker IP. Container IPs stored in-memory
(`tokenToIp` map in `server/lab-manager/manager.js`) with Docker API fallback for
pre-existing labs.

**Express 5 notes:** `{*path}` syntax required (path-to-regexp v8); `req.params.path`
returns an array; path normalization strips `./` prefix.

### 21.3 — Desktop console target URL fix (relative → absolute)

**Problem:** In traefik mode, `reachableTarget()` in `server/attacker/manager.js` only
handled `http://localhost:*` URLs. Relative proxy paths (`/api/labs/proxy/<token>/`)
passed through unchanged, causing Firefox autostart inside the container to try opening
a filesystem path instead of an HTTP URL.

**Fix:** `reachableTarget()` now detects relative paths (starting with `/`) and rewrites
them to `http://host.docker.internal:<PORT>/api/labs/proxy/<token>/`. The container can
reach the platform via `host.docker.internal:host-gateway` (ExtraHosts), and the platform
proxies to the lab container.

**Verified chain:**
1. Lab URL generated: `/api/labs/proxy/e9fd436641/`
2. `reachableTarget()` → `http://host.docker.internal:3000/api/labs/proxy/e9fd436641/`
3. Firefox autostart opens this URL
4. Container → host.docker.internal:3000 → platform proxy → lab → HTTP 200

**Files:** `server/attacker/manager.js:122-130`

### 21.4 — Console launch error handling

**Problem:** The catch block at `js/app-spa.js:1872` discarded all error details, showing
a generic "Network error starting the console" regardless of the actual cause (auth failure,
network error, non-JSON response, etc.).

**Fixes:**
1. `authHeaders()` wrapped in try-catch — falls back to empty Bearer token if Supabase throws
2. `res.ok` check before `res.json()` — handles non-JSON error pages gracefully
3. One automatic retry on transient failures (1.5s delay)
4. Actual error message shown instead of generic text
5. `console.error()` logging for debugging

**Files:** `js/app-spa.js:1771-1778`, `js/app-spa.js:1867-1891`

### 21.5 — .env configuration

Root `.env` now includes:
```
ALLOW_DEV_LAUNCH=true
ROUTING_MODE=traefik
```

**Note:** `.env` loader only sets vars NOT already in `process.env`. To force
`ROUTING_MODE=traefik`, either set it in the shell before starting the server
(`ROUTING_MODE=traefik node server/index.js`) or ensure no stale env var exists.

### 21.6 — Deployment scripts

**Start everything:**
```bash
./start.sh
```
Starts Traefik → Platform → ngrok in order. Prints the permanent tunnel URL at the end.

**Stop everything:**
```bash
./stop.sh
```
Kills ngrok, platform, and Traefik cleanly.

**Components managed:**
| Component | Start | Stop | Check |
|---|---|---|---|
| Traefik | `docker compose up -d` | `docker compose down` | `docker ps` |
| Platform | `ROUTING_MODE=traefik node server/index.js` | `pkill -f "node server/index.js"` | `curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/` |
| ngrok | `~/bin/ngrok http 3000` | `pkill ngrok` | `curl -s http://127.0.0.1:4040/api/tunnels` |

**Files:** `start.sh`, `stop.sh` (repo root)

## 22 — Performance, Leaderboard & User Management Fixes (2026-08-25)

### 22.1 — Server TTFB fix (1,744ms → 11ms)

**Problem:** The custom gzip middleware in `server/index.js` did `fs.readFile()` + `zlib.gzip()` on every single request — no caching, no streaming. This added ~1.7s of disk I/O + compression per document load.

**Fix:** Removed the 20-line custom gzip middleware. Replaced with:
- `compression` npm package (streaming gzip with in-memory caching)
- `express.static()` with `maxAge: '1d'`, `etag: true`, `lastModified: true`

**Results:**
| Metric | Before | After |
|---|---|---|
| TTFB (app.html) | 1,744ms | 11ms |
| TTFB (CSS/JS) | — | 4-9ms |
| JS gzip | uncompressed | 71% smaller |
| Cache headers | none | `max-age=86400`, ETag |

**Files:** `server/index.js:44-46`, `package.json` (added `compression`)

### 22.2 — Lab launch optimization (4 Docker API calls → 1)

**Problem:** `launchLocked()` called `listManaged()` (Docker API round-trip) 4 times per launch — once for reuse check, once for stale cleanup, once for capacity check, once for port selection.

**Fix:** `launchLocked()` now calls `listManaged()` **once** and passes the cached result to `findForUserLab()` and `buildRouting()→pickPort()`.

**Files:** `server/lab-manager/manager.js:331-340` (launchLocked), `manager.js:161` (findForUserLab), `manager.js:167` (pickPort), `manager.js:211` (buildRouting)

### 22.3 — Client polling optimization

**Problem:** After a 202 async launch, the client polled `GET /current` every 2 seconds (max 8 attempts = 16s budget).

**Fix:** Reduced polling interval from 2s → 1s, increased attempts from 8 → 12 (same ~12s budget, detects readiness twice as fast).

**Files:** `js/app-spa.js:1113`

### 22.4 — Leaderboard fix (showed only "anon")

**Problem:** The Leaderboard page (`renderLeaderboard`) queried only the current user's `user_progress` client-side, building a single-entry array. The server-side `GET /api/leaderboard/season` endpoint existed and worked but was never called by the leaderboard page.

**Root cause:** `supabase.auth.signUp()` was called without `options: { data: { username } }`, so the SQL trigger stored `NULL` in `public.users.username`. The `usernamesFor()` function mapped every NULL username to `'anon'`.

**Fixes:**
1. **Signup** (`js/form.js:297-300`): Added `options: { data: { username } }` to the `signUp()` call
2. **Leaderboard** (`js/app-spa.js:1415-1437`): Now calls `loadSeason()` and renders from `this.season.board` (server-side data with all users)
3. **Username edit** (`js/app-spa.js:1486-1569`): Profile page now has EDIT/SAVE/CANCEL for username
4. **Server endpoint** (`server/index.js:180-212`): `PUT /api/users/username` validates + updates via service role
5. **Supabase sync** (`js/app-spa.js:1562`): After server update, calls `supabase.auth.updateUser({ data: { username } })` to sync JWT metadata

**Files:** `js/form.js:297-300`, `js/app-spa.js:1415-1437`, `js/app-spa.js:1486-1569`, `server/index.js:180-212`, `css/dashboard.css:889-910`

### 22.5 — Username uniqueness enforcement

**Problem:** No uniqueness check on usernames during registration. Multiple users could register with the same username.

**Fixes:**
1. **SQL** (`supabase_setup.sql:36`): Added partial unique index `CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON public.users (username) WHERE username IS NOT NULL`
2. **Server** (`server/index.js:179-192`): `GET /api/users/username/check?username=X` — public availability check
3. **Client** (`js/form.js:277-282`): During registration, checks availability before calling `signUp()`

**DEPLOY STEP:** Run in Supabase SQL Editor:
```sql
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique
  ON public.users (username) WHERE username IS NOT NULL;
```

### 22.6 — CSS deferral (89KB off critical path)

**Problem:** `deck.css` (56KB) and `dashboard.css` (33KB) were render-blocking in the `<head>`.

**Fix:** Both deferred via `media="print" onload="this.media='all'"` pattern — no lab rebuild needed.

**Files:** `app.html` (deferred stylesheet links)

### 22.7 — Scroll fix

**Problem:** `html,body{height:100%}` locked the body to viewport height, preventing scroll.

**Fix:** Changed to `html{overflow-x:hidden}` + `body{min-height:100vh}`.

**Files:** `css/deck.css`

### 22.8 — Challenge a Friend (C3) Complete

**Feature:** Head-to-head lab races between two users.

**Implementation:**
- **SQL:** `challenges` table (challenger/opponent, lab, status, times, winner) + RLS
- **Server endpoints:** `GET /api/challenges`, `POST /api/challenges`, `POST /api/challenges/:id/accept`, `POST /api/challenges/:id/decline`, `GET /api/users/search`
- **Submit integration:** When a lab is completed, checks for active challenges involving the user. Records time, determines winner if both finished, awards +50 coins
- **Client:** "Challenges" nav item, challenges page with pending/active/completed sections, polling every 5s
- **Launch modal:** "Challenge a Friend" section with user search, send challenge button
- **CSS:** Challenge card styles, search results, countdown timer, win/loss badges

**Files:** `server/index.js`, `server/lab-manager/auth.js`, `js/icons.js`, `js/app-spa.js`, `css/deck.css`, `app.html`

### 22.9 — Clans (C1) Complete

**Feature:** Team-based groups that contribute to a shared clan score.

**Implementation:**
- **SQL:** `clans`, `clan_members`, `clan_scores` tables with RLS policies
- **Server endpoints:** `GET /api/clans`, `GET /api/clans/my`, `POST /api/clans`, `POST /api/clans/:id/join`, `POST /api/clans/:id/leave`
- **Submit integration:** When a lab is completed, points are added to the user's clan score
- **Client:** "Clans" nav item, clans page showing all clans + your clan, create/join/leave UI, member list
- **CSS:** Clan cards, create modal, member badges, tag styling

**Files:** `server/index.js`, `js/icons.js`, `js/app-spa.js`, `css/deck.css`, `app.html`

*End of handoff. When in doubt, read `labs/_template/README.md` for the lab recipe and
`server/labs.js` + `js/labs-data.js` for how a lab is wired into the platform.*


## 23. Hosted Infrastructure & Dedicated Lab Server Architecture (2026-11)

### 23.1 — Architectural Decoupling & Motivation
ZAP-LABS has transitioned from a single-machine local setup to a **hosted, multi-server production architecture**.
Separating the learner-facing web application from the lab execution host solves critical production requirements:
1. **Security Isolation & Exploit Blast Radius:** Vulnerable lab apps (which deliberately execute arbitrary commands, SQL injections, SSTI, and file uploads) run on a physically or logically distinct lab execution server. Even if a container breakout or aggressive SSRF occurs, it cannot touch the control-plane server holding Supabase service credentials, Resend API keys, or platform database connections.
2. **Resource & Compute Isolation:** Memory-intensive workloads (headless Chromium instances for XSS bots, concurrent compiler/node processes, PostgreSQL instances) do not degrade control-plane API responsiveness or user dashboard performance.
3. **Strict Egress Lockdown:** On the dedicated lab server, host-level iptables rules (`attacker/egress-firewall.sh`) drop all outbound connections except required local DNS and Docker gateway routing.

### 23.2 — Multi-Server Topology

```
[ Learners / Public Browsers ]
             │
             ▼ HTTPS / wss
┌────────────────────────────────────────────────────────┐
│  Platform & Control Server                             │
│  - Caddy Reverse Proxy (Auto-TLS, HTTP/2, Brotli/gzip) │
│  - Express 5 Control Plane API (:3000)                 │
│  - Supabase (PostgreSQL, Auth, RLS, Coins Economy)     │
└───────────────────────────┬────────────────────────────┘
                            │ DOCKER_HOST (TLS) / Remote Management
                            ▼
┌────────────────────────────────────────────────────────┐
│  Dedicated Lab Execution Server                        │
│  - Traefik v3 Reverse Proxy (:80/:443 ingress)         │
│  - Docker Engine 29+ (Host-isolated runtime)           │
│  - 20 Deliberately Vulnerable Lab Containers           │
│  - In-Browser Attacker Boxes (ttyd / noVNC websockets) │
│  - Segmented Networks (zaplabs_net, zaplabs_isolated)  │
│  - Host Egress Firewall (attacker/egress-firewall.sh)  │
└────────────────────────────────────────────────────────┘
```

### 23.3 — Configuration & Routing Invariants
- **`DOCKER_HOST`:** Supports pointing `server/lab-manager/docker.js` to a remote Docker daemon (`tcp://lab-host:2376` with TLS).
- **`ROUTING_MODE=traefik`:** Automatically set in hosted environments. Lab containers attach to the external `zaplabs_net` bridge and register dynamic `Host(`${hostname}.${LAB_DOMAIN}`)` rules with Traefik.
- **Same-Origin Console Proxying:** In-browser terminal and desktop attacker consoles are reverse-proxied same-origin via `/console/<token>/`, allowing Caddy to handle TLS and WebSocket upgrades (`wss`) without opening raw ports.
- **Domain Configuration:** Standard deployment targets `zaplabs.me`, `studio.zaplabs.me`, and wildcard subdomains for labs (`*.zaplabs.me` or `*.labs.zaplabs.me`).
