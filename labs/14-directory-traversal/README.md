# ZAP-LABS · Lab 14 — Basic Directory Traversal ("Docket")

A document portal with **no database** and **no victim bot**. `GET /api/read?path=<name>` serves a
file from the document root, but the path isn't confined to it — so `../` climbs out and reads files
that should be off-limits (**path traversal, CWE-22**). The flag lives in a sibling `private/`
directory next to the public docs, reachable at `../private/flag.txt` (and `../../../../etc/passwd`
is readable too — real arbitrary read).

Plain HTTP + cookies, so `curl` / Burp / DevTools all work. Lightweight stack — `node:20-alpine`,
Fastify + React, the **default hardened runtime** (128 MB, read-only rootfs + writable `/tmp` for the
seeded document store, cap-drop ALL, no-new-privileges, ephemeral). Sibling of the upload labs (a
"user input becomes a filesystem path" class).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Docket", lime). Login gate → a
  document **Reader**: a sidebar of public docs + a `path` field that goes straight into `?path=…`
  and a content viewer that shows the HTTP status like Burp. React is chrome only.
- **Backend** — `src/server.ts`: Fastify + `@fastify/cookie` sessions + static SPA. On boot it seeds
  `/tmp/docket/docs/*.txt` (public) and writes the flag to `/tmp/docket/private/flag.txt`.
  `GET /api/read?path=` resolves the path **per tier** and returns the file; `GET /api/docs` lists the
  public docs; `/robots.txt` leaks the `private/` area as a recon breadcrumb; a 404 echoes the
  attempted absolute path (info leak that aids traversal).

## The 4-tier `SEC_LEVEL` model (path traversal)

| level        | how `?path=` is resolved                                 | solve |
|--------------|----------------------------------------------------------|-------|
| `low`        | joined to the doc root, **no check**                     | `../private/flag.txt` |
| `medium`     | strips `../` **once** (non-recursive)                    | `....//private/flag.txt` |
| `high`       | strips `../` **recursively**, then **decodes again** (bug) | `%252e%252e%252fprivate%252fflag.txt` (double-encoded) |
| `impossible` | `decode → path.resolve → confine to root + separator`    | none — 403 |

Teaching arc: no check → strip `../` (leaky denylist, nest it) → recursive strip **but** a
double-decode reopens it → the real fix: canonicalize once, then confine the *resolved* path to the
base (with a trailing separator so a sibling-prefix dir can't sneak past), or serve an allowlist.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api` + `/robots.txt`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 14` — low/medium/high → flag, impossible → none, plus two
  negatives (medium strips the plain `../`; high strips `....//` recursively). No DB, no browser →
  the default runtime profile (no `container.runtime` override).

See `SOLUTION.md` for the full beginner walkthrough.
