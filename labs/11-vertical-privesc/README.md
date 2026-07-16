# ZAP-LABS · Lab 11 — Vertical Privilege Escalation ("Meridian")

A team operations console with **no database** and **no victim bot**. Admin-only *functions*
(list every user, read the org's secret settings) are exposed as endpoints; the bug is **broken
function-level authorization (BFLA / OWASP API #5)**: the server checks that you're logged in but
not that you hold the **admin** role, so an ordinary member invokes admin functionality. You hold
only the throwaway `demo` **member** account; the org's admin-only **integration master key**
(`GET /api/admin/settings`) is the flag — you gain admin *capability*, not admin *credentials*.

Because the attacker calls the endpoints directly, there is no bot and no browser: plain HTTP +
cookies, so `curl` / Burp / DevTools all work. Lightweight stack — `node:20-alpine`, Fastify +
React, the default hardened runtime (128 MB, read-only rootfs, cap-drop ALL). Sibling of Lab 10
(IDOR = *object*-level authz; this = *function*-level authz).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Meridian", amber). Login gate →
  **My Projects** (your own work) · **Admin Console** (the escalation surface: an "Act as
  (X-User-Role)" selector + an endpoint prober showing the HTTP status like Burp). React is chrome only.
- **Backend** — `src/server.ts`: Fastify + `@fastify/cookie` sessions (in-memory, capped) + static
  SPA. Seed: 4 users (`demo` = member; `s.harlow` = admin, password unknown to you), 4 projects, one
  org-settings object holding the flag. A single `authorizeAdmin(req, routeGuarded)` helper encodes
  the per-tier authorization decision (200/401/403); `/robots.txt` leaks the `/api/internal/` namespace.

## The 4-tier `SEC_LEVEL` model (broken function-level authorization)

| level        | `/api/admin/settings` (guarded)          | `/api/internal/settings` (legacy alias) | solve |
|--------------|------------------------------------------|-----------------------------------------|-------|
| `low`        | login only, **no role check**            | login only, no role check               | `curl -b jar /api/admin/settings` |
| `medium`     | role from **client header** `X-User-Role`| trusts the same header                  | add `-H 'X-User-Role: admin'` |
| `high`       | **session role** checked (member → 403)  | **guard forgotten** — no role check     | `curl -b jar /api/internal/settings` |
| `impossible` | central RBAC off the session (403)       | central RBAC off the session (403)      | none — always 403 |

Teaching arc: no role check (authn≠authz) → the check trusts client-controlled input → the check is
correct but a parallel/legacy route forgot it → one central RBAC pre-handler off the **server
session** covers every privileged route.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api` + `/robots.txt`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 11` — low/medium/high → flag, impossible → none, plus two
  negatives (medium blocks the plain authed member → 403; high blocks the forged header → 403).
  No DB, no browser → the default runtime profile (no `container.runtime` override).

See `SOLUTION.md` for the full beginner walkthrough.
