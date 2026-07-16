# ZAP-LABS · Lab 10 — IDOR / Horizontal Privilege Escalation ("Vaultly")

A personal document vault with **no database** and **no victim bot** — the first non-XSS lab.
Each file is a direct object addressed by a numeric `id` (`GET /api/documents/:id`) or a share
reference (`GET /api/documents/ref/:ref`). The bug is **broken object-level authorization
(IDOR)**: the server returns objects without checking the logged-in user owns them, so changing
the id (or forging a ref) reads another user's files. You hold only the throwaway `demo` account;
the executive `a.moreau`'s document **id 1007** holds the flag — you reach her *data*, not her login.

Because the attacker reads the data directly, there is no bot and no browser: plain HTTP + cookies,
so `curl` / Burp / DevTools all work. Lightweight stack — `node:20-alpine`, Fastify + React, the
default hardened runtime (128 MB, read-only rootfs, cap-drop ALL).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Vaultly", teal). Login gate →
  **My Vault** (your own docs, showing the id/ref scheme) · **Open Document** (the IDOR surface:
  fetch by id or ref, with the HTTP status shown like Burp). React is chrome only.
- **Backend** — `src/server.ts`: Fastify + `@fastify/cookie` sessions (in-memory, capped) + static
  SPA. Seed: 4 users, 8 documents (ids 1001–1008, sequential on purpose). `refFor(id) =
  base64url(id)` — deliberately reversible.

## The 4-tier `SEC_LEVEL` model (broken object-level authorization)

| level        | `GET /api/documents/:id`            | `GET /api/documents/ref/:ref`      | solve |
|--------------|-------------------------------------|------------------------------------|-------|
| `low`        | no auth, no ownership check         | no auth, no ownership check        | `curl /api/documents/1007` — enumerate |
| `medium`     | **auth required**, no ownership     | auth required, no ownership        | log in as `demo`, request id 1007 |
| `high`       | auth + **ownership checked** (403)  | auth, **ownership NOT checked**     | forge the ref = base64url("1007") = `MTAwNw` |
| `impossible` | auth + ownership on every path      | auth + ownership on every path     | none — always 403 |

Teaching arc: no-auth enumeration → authn≠authz → the fix applied to one path but forgotten on a
parallel "share" path (+ a reversible "unguessable" ref) → ownership enforced against the **server
session** on every path.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 10` — low/medium/high → flag, impossible → none, plus two
  negatives (medium blocks the no-auth request → 401; high blocks the authenticated direct `/:id`
  → 403). No DB, no browser → the default runtime profile (no `container.runtime` override).

See `SOLUTION.md` for the full beginner walkthrough.
