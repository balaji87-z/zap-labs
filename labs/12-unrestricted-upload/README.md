# ZAP-LABS · Lab 12 — Unrestricted File Upload / SSTI ("Snapline")

A report-automation portal with **no database** and **no victim bot**. Analysts upload report
**templates** (`${…}` expressions) and Snapline **renders them server-side** against the latest
metrics. Because the expressions are evaluated as code, an uploaded template is uploaded code —
**Server-Side Template Injection (SSTI, CWE-1336)**, the realistic form of "unrestricted file
upload → RCE" (think of an invoice/report builder that lets you drop in a template). The flag is
the server's `FLAG` env, reachable by any expression the server can be tricked into evaluating.

Because the attacker uploads and the server renders it directly, there is no bot and no browser
required: plain multipart **or raw-body** HTTP, so `curl` / Burp all work. Lightweight stack —
`node:20-alpine`, Fastify + React, the default hardened runtime (128 MB, read-only rootfs +
writable `/tmp` for uploads, cap-drop ALL).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Snapline", sky blue). Login gate →
  **Report studio**: a real **drag-and-drop file dropzone** (`<input type=file>`) with an "advanced"
  paste-a-template editor, an **Upload & run** action showing the rendered report + HTTP status like
  Burp, and a **file manager** side panel (own uploads with size/MIME/time, download-raw links, and a
  storage-quota meter). React is chrome only.
- **Backend** — `src/server.ts`: Fastify + `@fastify/cookie` sessions + `@fastify/multipart` +
  static SPA. `POST /api/upload` (field `file`, **or** a raw body with `?filename=`) validates per
  tier and renders the template via a small `${…}` engine backed by `vm`. `GET /api/reports`
  (list + quota), `GET /api/reports/:id` (rendered output), `GET /api/reports/:id/raw` (download —
  served **defensively** as `text/plain` + `nosniff` + attachment, so the retrieval path is not a
  second vuln; served active content / MIME sniffing is Lab 13's subject). Uploads are kept in memory
  (raw bytes, capped + per-analyst quota) and mirrored to `/tmp` for realism.

## The 4-tier `SEC_LEVEL` model (unrestricted upload → SSTI → RCE)

| level        | validation                                                        | solve |
|--------------|-------------------------------------------------------------------|-------|
| `low`        | **none** — `${…}` evaluated with full scope                       | upload `${process.env.FLAG}` |
| `medium`     | extension **blacklist** (`.tmpl/.ejs/.hbs/.js/…`) — not case-folded | rename to `report.TMPL` |
| `high`       | **content inspection** (blocks literal `process`/`constructor`/…) + `vm` **sandbox** | split-string filter bypass + constructor-chain sandbox escape via the leaked `data` object |
| `impossible` | **logic-less** rendering — `${…}` is a data-path lookup, never code | none — nothing is evaluated |

Teaching arc: no validation (never render untrusted templates as code) → leaky extension denylist
(one missed case = bypass; allowlist instead) → content filter + sandbox both bypassable (a substring
denylist and a `vm` with a host object leaked in are not real isolation) → the real fix is a
**logic-less** template that only interpolates data and never evaluates expressions.

High solve (beats the content filter *and* escapes the sandbox):

```
${data['con'+'structor']['con'+'structor']('return this.pro'+'cess.env.FLAG')()}
```

`'con'+'structor'` / `'pro'+'cess'` keep the banned substrings from ever appearing literally; `data`
is a host-realm object, so `data.constructor.constructor` is the host `Function`, whose `this` is the
host global — reaching `process.env.FLAG` outside the sandbox.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite, proxies `/api`).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 12` — low/medium/high → flag, impossible → none, plus two
  negatives (medium blocks a plain `.js`; high blocks literal `process`/`constructor`). No DB, no
  browser → the default runtime profile (no `container.runtime` override).

See `SOLUTION.md` for the full beginner walkthrough.
