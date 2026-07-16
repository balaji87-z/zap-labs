# ZAP-LABS lab template

Canonical scaffold for a web-app lab. Copy it to start a new lab:

```bash
cp -r labs/_template labs/NN-my-lab
```

Every web lab in this repo follows this shape, so keep new labs consistent with it
(the existing labs 01–03 already match). `_template` is **not** a real lab — it is
ignored by the manager (`server/labs.js`) and the smoke runner (`labs/smoke-test.sh`),
both of which use explicit registries, never directory globbing.

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TypeScript + Tailwind v3 (PostCSS, no CDN).
  A single-page app that talks to the API on the same origin.
- **Backend** — `src/server.ts`: Fastify JSON API **and** `@fastify/static` serving
  the built SPA from `public/`, with an SPA fallback (`GET` non-`/api` → `index.html`).
- The **vulnerability lives server-side**; the SPA is just a realistic client. Keep
  endpoints scriptable (accept JSON *and* form bodies where a tool would post a form)
  so Burp / hydra / ffuf / sqlmap work unchanged.

## The 4-tier `SEC_LEVEL` convention (required)

Every lab implements four levels via the `SEC_LEVEL` env var:

| level        | scored? | flag? | meaning                                             |
|--------------|---------|-------|-----------------------------------------------------|
| `low`        | yes     | yes   | easiest — the vuln with no controls                 |
| `medium`     | yes     | yes   | a control that *slows* but is bypassable            |
| `high`       | yes     | yes   | harder, still solvable (a residual/forgotten flaw)  |
| `impossible` | **no**  | **no**| the secure reference — no bypass; study the fix     |

All three scored levels **must be solvable** (a lab only completes when low+medium+high
are all solved). `impossible` is excluded from scoring and must leak nothing.

The per-instance flag arrives via the `FLAG` env var — reveal it only to the
"solved" state. Never bake a static flag into the image.

## Build & run

- `npm run dev` runs the API (tsx watch); `npm run dev:web` runs the Vite dev server
  (it proxies `/api` to the API). `npm run build` builds the SPA, compiles the server,
  and copies `web/dist` → `public/`.
- The `Dockerfile` is a 3-stage build (web → server → runtime) using `npm ci`.
  Hardened runtime: non-root, read-only rootfs, cap-drop, 128 MB. If your lab needs
  more (e.g. an embedded DB), add a `container.runtime` override in `server/labs.js`
  (see lab 03) — do **not** loosen the Dockerfile globally.

## Register the lab

1. Add an entry to `server/labs.js` (`title`, `points`, `flag`, `container`).
2. Add `"NN-my-lab:zaplabs/lab-NN"` to the `LABS` array in `labs/smoke-test.sh`.
3. Fill in `smoke.sh` (`SMOKE_CASES` + `smoke_solve`) — include `impossible:noflag`.
4. `bash labs/smoke-test.sh NN` must be green (low/medium/high → flag, impossible → none).

## Write the solution guide (required)

Every lab ships a **`SOLUTION.md`** — a copy-pasteable walkthrough of how to solve
**low, medium, and high** (and why `impossible` can't be), matching what `smoke.sh` does.
Start from the `SOLUTION.md` stub in this template and keep it in sync with the exploit.
