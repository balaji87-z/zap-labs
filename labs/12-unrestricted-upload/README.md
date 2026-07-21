# ZAP-LABS · Lab 12 — Unrestricted File Upload ("Snapline")

A report-automation portal with **no database** and **no victim bot**. Analysts upload small
"report generator" files and Snapline **runs them server-side** and returns the rendered output.
Executing an attacker-supplied file is the bug — **unrestricted file upload leading to server-side
code execution** (the Node equivalent of dropping a webshell into an upload folder). The flag is
the server's `FLAG` env, reachable by any code the server can be tricked into running.

Because the attacker uploads and the server runs it directly, there is no bot and no browser: plain
multipart HTTP, so `curl` / Burp all work. Lightweight stack — `node:20-alpine`, Fastify + React,
the default hardened runtime (128 MB, read-only rootfs + writable `/tmp` for uploads, cap-drop ALL).

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Snapline", sky blue). Login gate →
  **Report studio**: name a file, paste its source, **Upload & run**, and read the server response
  (HTTP status + `executed` flag + rendered output) like Burp. React is chrome only.
- **Backend** — `src/server.ts`: Fastify + `@fastify/cookie` sessions + `@fastify/multipart` +
  static SPA. `POST /api/upload` (field `file`) validates per tier and, on the vulnerable tiers,
  **executes** the upload via `vm` and returns its output. Seed: 3 analyst users (`demo`/`demo123`
  is the throwaway account). Uploads are executed in-process; bytes are also written to `/tmp` for realism.

## The 4-tier `SEC_LEVEL` model (unrestricted upload → RCE)

| level        | validation                                              | solve |
|--------------|---------------------------------------------------------|-------|
| `low`        | **none** — any upload is executed with full capability  | upload `report.js` = `process.env.FLAG` |
| `medium`     | extension **blacklist** (`.js/.mjs/.cjs/.ts/.sh`) — but not lower-cased | rename to `report.JS` |
| `high`       | **content inspection** (blocks literal `process`/`require`/`constructor`/…) + `vm` **sandbox** | split-string filter bypass + constructor-chain sandbox escape via the leaked `data` object |
| `impossible` | uploads are **never executed** — stored as inert data   | none — nothing runs |

Teaching arc: no validation (never execute uploads) → leaky extension denylist (one missed case =
bypass; allowlist instead) → content filter + sandbox both bypassable (a substring denylist and a
`vm` with a host object leaked in are not real isolation) → the real fix is to never interpret an
uploaded file as code at all.

High solve (beats the content filter *and* escapes the sandbox):

```
data['con'+'structor']['con'+'structor']('return this.pro'+'cess.env.FLAG')()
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
