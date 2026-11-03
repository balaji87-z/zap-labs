# ZAP-LABS

A hosted **web-security training platform** with decoupled, dedicated lab infrastructure — a mini PortSwigger / HackTheBox. Learners launch deliberately-vulnerable web apps as **per-user, ephemeral Docker containers** on a dedicated lab execution server, exploit them to reveal a per-instance `FLAG{…}`, and submit it back to score points, earn ZAP-coins, and climb a leaderboard.

> **Deep dive:** `summary.md` is the full engineering handoff (architecture, multi-server deployment, every lab, every bug & fix, verification status). `docs/` has the generated lab catalog + architecture notes. `deploy/DEPLOY.md` contains the production deployment recipe.

## What's here

- **Control plane** — a Node/Express server (`server/`) with a Dockerode-based lab manager that orchestrates hardened containers across local or remote Docker hosts (`DOCKER_HOST`), plus a service-role scoring + ZAP-coin economy backed by Supabase.
- **Dedicated lab infrastructure** — Traefik reverse proxy (`docker-compose.yml`) + Caddy TLS front (`deploy/Caddyfile`) handling dynamic per-instance subdomain routing (`http://lab-<id>-<token>.<domain>`) and WebSocket proxying for in-browser consoles.
- **Labs** (`labs/NN-*`) — 20 built vulnerable targets across SQL injection, XSS, access control, file upload, path traversal, command injection, SSRF, JWT, and business logic. Each is a Vite+React SPA over a Fastify JSON API, with a 4-tier `SEC_LEVEL` model (`low`/`medium`/`high` all solvable + scored; `impossible` is the secure reference).
- **Front-end** (`index.html`, `js/`, `css/`) — a static multi-page SPA (auth, dashboard, launch modal, hints, walkthroughs, leaderboard).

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

## Hosted Multi-Server Architecture

To prevent untrusted exploit traffic and vulnerable workloads from compromising the primary platform or database, ZAP-LABS separates the control plane from the lab execution host:

```
[ Learners / Web Browsers ]
             │
             ▼ HTTPS / wss
┌────────────────────────────────────────────────────────┐
│  Platform & Control Server                             │
│  - Caddy / Edge Proxy (Auto-TLS & same-origin wss)     │
│  - Control Plane (Node.js / Express 5 API)             │
│  - Supabase (Auth, RLS, Progress, Economy & Scoring)   │
└───────────────────────────┬────────────────────────────┘
                            │ DOCKER_HOST (TLS) / Remote Orchestration
                            ▼
┌────────────────────────────────────────────────────────┐
│  Dedicated Lab Execution Server                        │
│  - Traefik v3 (Dynamic wildcard subdomain ingress)     │
│  - Docker Engine (Per-user ephemeral lab containers)   │
│  - In-browser Attacker Boxes (ttyd terminal / noVNC)   │
│  - Network Segmentation (zaplabs_net, zaplabs_isolated)│
│  - Host Egress Firewall (attacker/egress-firewall.sh)  │
└────────────────────────────────────────────────────────┘
```

- **Platform Server:** Serves the frontend SPA, handles user authentication via Supabase, validates flag submissions against per-instance tokens, scores challenges, and records analytics.
- **Dedicated Lab Server:** A separate compute host that runs Docker and Traefik. It executes vulnerable targets and ephemeral attacker containers in a restricted environment with strict egress limits.
- **Dynamic Routing:** Under hosted mode (`ROUTING_MODE=traefik`), lab instances receive dedicated URLs (`http://lab-<id>-<token>.<domain>`), preventing port conflicts across concurrent learners.

## Prerequisites

- **Node** 20+ · **Docker** (Docker Engine on Linux for production, or Docker Desktop for local dev).
- **Bash** (Git Bash on Windows) for running test and build harnesses.
- For hosted deployment: Domain DNS pointing to your servers (A/AAAA records with wildcard support for labs).

## Running the Platform

### Option A: Hosted Production Deployment
1. **Lab Execution Server:**
   - Install Docker & Traefik:
     ```bash
     docker network create zaplabs_net
     docker compose up -d                  # starts Traefik ingress
     ```
   - Build or pull the lab images:
     ```bash
     bash labs/build-all.sh
     bash attacker/build.sh
     ```
   - Lock down outbound traffic (vital on shared lab hosts):
     ```bash
     sudo bash attacker/egress-firewall.sh
     ```

2. **Platform / Control Server:**
   - Configure `.env` with production keys and hosted routing:
     ```bash
     ROUTING_MODE=traefik
     LAB_DOMAIN=labs.zaplabs.me
     DOCKER_HOST=tcp://lab-server-ip:2376  # or run control plane on the host via socket
     SUPABASE_URL=https://your-project.supabase.co
     SUPABASE_SERVICE_KEY=your_service_role_key
     ```
   - Run Caddy TLS front:
     ```bash
     cd deploy && docker compose up -d
     ```
   - Start the platform service (`deploy/zaplabs.service` or direct `npm start`).

### Option B: Local Development
```bash
npm install
npm start                 # http://localhost:3000 (ROUTING_MODE=port default)
```

`GET /healthz` → `{ok, configured, uptime}` is a fast liveness probe for load balancers and uptime monitors. Apply the database schema once by running **`supabase_setup.sql`** in your Supabase SQL editor.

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

Operators can open **`/admin.html`** for a read-only overview (live instances + completion stats), gated on a `role='admin'` row in `public.users`.

## Add a lab

Scaffold one with `node labs/create-lab.mjs <NN> <suffix> <slug> ["Title"]` (clones `labs/_template`, replaces placeholders, prints the registration snippets), or `cp -r` the closest sibling (`labs/12-unrestricted-upload` for a light upload/authz lab; `labs/13-content-type-bypass` or `labs/09-filter-bypass-xss` for a Chromium-bot XSS-style lab; `labs/05-second-order-injection` for a DB lab), strip build artefacts, implement the 4 tiers + `impossible`, write `smoke.sh` (with `SMOKE_NEG`) and a detailed `SOLUTION.md`, then register in **three** places: `server/labs.js` (flag + container), `js/labs-data.js` (tiers + hints + impossible), and `labs/smoke-test.sh` (the `LABS` line). See `labs/_template/` and `summary.md` §5. Files common to many labs (`bot.ts`, `FlagBanner.tsx`, `postcss`/`tsconfig`/`.dockerignore`, `copy-public.mjs`) have a single source of truth in **`labs/_shared/`** — edit there, then `node labs/sync-shared.mjs`.

## Security model

- Real flags are **per-instance random**, injected via the `FLAG` env at launch, and never reach the client bundle or `js/labs-data.js` (SOLUTION.md files contain only `FLAG{…}` placeholders).
- Lab containers are hardened: cap-drop ALL, no-new-privileges, ephemeral, mem/pids limits, read-only rootfs (except where a DB/Chromium needs a writable path), and isolated container networks (`zaplabs_isolated`).
- Strict egress firewalling on the dedicated lab host ensures student exploits cannot pivot outside the container sandbox.
- Flag submission is validated **server-side** with the service role; RLS keeps clients select-own only.
- `.env` holds real secrets — gitignored, never commit.
