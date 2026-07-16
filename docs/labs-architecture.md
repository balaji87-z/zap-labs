# ZAP-LABS — Containerized Labs: Tech Stack & Architecture

Decision record for turning the placeholder lab flow into **real, per-user,
containerized vulnerable targets**. Written before implementation.

## Decisions (locked)

| Fork | Choice |
|------|--------|
| Orchestration | **Single host + Dockerode** (Node talks to Docker Engine API). No Kubernetes. |
| Instance model | **Per-user ephemeral** containers, auto-destroyed on TTL. |
| Lab app language | **Modern web stack** — Node.js 20 + TypeScript (Fastify / Next.js), Postgres + Prisma, JWT. |
| Flags | **Per-instance dynamic** — unique flag injected per launch, validated server-side. |

## System components

```
 Browser (SPA)                         Host machine (Docker Engine)
 ┌──────────────┐   launch/terminate   ┌───────────────────────────────┐
 │ launchLab UI │ ───────────────────▶ │  lab-manager (Node+Dockerode) │
 │  + timer     │ ◀─── instance URL ── │   • create/reap containers    │
 └──────┬───────┘                      │   • generate dynamic flags    │
        │ exploit target               │   • instance registry (SQLite)│
        ▼                              └──────────────┬────────────────┘
 ┌──────────────┐   dynamic host route                │ docker labels
 │   Traefik    │ ◀───────────────────────────────────┘
 │ reverse proxy│ ──▶ lab-<id>-<token>.labs.localhost ──▶ [ vulnerable container ]
 └──────────────┘                                         (Node/TS, isolated, TTL)
        │ submit flag
        ▼
 POST /api/labs/:id/submit  (existing control plane, now checks per-instance flag)
```

## The stack, by layer

### 1. Orchestration — `lab-manager` (new service)
- **Runtime:** Node.js 20, TypeScript.
- **Docker control:** [`dockerode`](https://github.com/apocas/dockerode) — create, start, inspect, stop, remove containers via the Engine API.
- **API (internal, auth'd by Supabase JWT):**
  - `POST /api/labs/:id/instances` — launch (returns `{ url, flag_id, expires_at }`)
  - `GET  /api/labs/:id/instances/current` — status / time left
  - `POST /api/labs/:id/instances/current/extend` — bump TTL
  - `DELETE /api/labs/:id/instances/current` — terminate
- **Rules:** one active instance per (user, lab); global max-instances cap; **reaper** `setInterval` that removes expired/orphaned containers on boot and every 30s.
- **Instance registry:** local **SQLite** via `better-sqlite3` (reuse `server/db/`). Columns: `id, user_id, lab_id, container_id, host, flag, status, created_at, expires_at`. Kept out of Supabase — it's ephemeral infra state, not user data.

### 2. Routing — **Traefik v3**
- Runs as a container; watches the Docker socket.
- Each lab container gets **dynamic labels** (`traefik.http.routers…`) so Traefik auto-publishes `lab-<id>-<token>.labs.localhost` → container. No manual port allocation.
- Dev: wildcard `*.labs.localhost` → 127.0.0.1. Prod (single VPS): wildcard DNS + Let's Encrypt via Traefik.

### 3. Vulnerable lab apps — **modern web stack**
- **Base:** Node.js 20 + TypeScript, one Docker image per lab (`zaplabs/lab-<id>`).
- **Frameworks by vuln class:**
  - API / auth / IDOR / SSRF / JWT / business-logic → **Fastify**.
  - Reflected / stored / DOM XSS, client-side → **Next.js / React**.
  - SQLi → **Fastify + PostgreSQL + Prisma** (with a deliberately raw-query path for the vulnerable level).
  - File upload / path traversal → Fastify + local FS sandbox in-container.
- **Security levels (low/medium/high)** already modeled in `js/labs-data.js` are implemented as **runtime toggles** inside each lab (env `SEC_LEVEL=low|medium|high`) — one image, three behaviors.
- **Scaffold:** a shared `labs/_template/` (Dockerfile, TS config, flag bootstrap, healthcheck) so new labs are copy-and-fill.

### 4. Dynamic flags
- `lab-manager` generates `FLAG{<lab-slug>_<random>}` per launch, injects via `-e FLAG=…`, and stores it on the instance row.
- **Control-plane change:** `POST /api/labs/:id/submit` (in `server/index.js`) validates the submitted flag against the caller's **active instance flag**, not the static table in `server/labs.js`. Static `labs.js` is retired for launched labs (kept only as fallback for any non-containerized lab).

### 5. Container isolation (defense-in-depth for hostile-by-design apps)
- `--cap-drop=ALL`, `--security-opt=no-new-privileges`, non-root user in image.
- `--read-only` rootfs + explicit `tmpfs` where writes are needed.
- Limits: `--memory`, `--cpus`, `--pids-limit`; `--network` = a dedicated internal bridge (no host network, no access to the manager or Supabase).
- `--restart=no`, TTL-based teardown; images built offline (no runtime `npm install`).
- (Later hardening option: gVisor / `runsc` runtime.)

### 6. Local dev & build
- `labs/` monorepo folder — one dir per lab + `docker-compose.dev.yml` to run a single lab standalone while authoring.
- `npm run labs:build` → builds all `zaplabs/lab-*` images.
- Traefik + lab-manager brought up via a top-level `docker-compose.yml`.

## Frontend changes (SPA)
- `launchLab()` modal in `js/app-spa.js` gains a **Launch** button → calls the manager, then shows the **instance URL**, a **countdown timer**, and **Extend / Terminate** controls.
- Flag submit UI is unchanged; it now validates against the per-instance flag.

## New dependencies
| Package | Where | Purpose |
|---------|-------|---------|
| `dockerode` | lab-manager | Docker Engine API |
| `better-sqlite3` | lab-manager | instance registry |
| `typescript`, `tsx` | lab-manager + labs | build/run TS |
| `fastify` | labs | vulnerable APIs |
| `next`, `react` | client-side labs | XSS/DOM labs |
| `prisma`, `@prisma/client` | SQLi/IDOR labs | ORM + raw-query vuln path |
| Traefik v3 | infra (container) | reverse proxy / routing |

## Build order (proposed)
1. `lab-manager` skeleton + SQLite registry + Dockerode create/reap (no real lab yet — use a hello container).
2. Traefik wired in; confirm dynamic routing to a test container.
3. Convert **Lab 1 (Credential Stuffing)** to a real Fastify image with `SEC_LEVEL` toggles + dynamic flag.
4. Switch `submit` control plane to per-instance flag validation.
5. SPA launch/timer/terminate UI.
6. Template + one lab per remaining module.
