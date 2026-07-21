# ZAP-LABS · Lab 13 — Content-Type Bypass ("Pixelvault")

An image host with **no database** and a **real Chromium moderator bot** (Playwright). Members
upload images and can "report" one to a moderator, who opens it at `/u/:id` in a real browser. The
app tries to keep uploads to safe image types, but its type checks are bypassable — so you can
store **active content** (an HTML page, or an **SVG**) that runs when the moderator views it on the
**same origin**, exfiltrating their session cookie (the flag). This is the canonical **stored XSS
via uploaded active content / content-type confusion** lab.

Because the moderator is a real browser, every vector behaves exactly as against a human (script
runs, `document.cookie` is readable unless HttpOnly, `nosniff`/CSP are truly enforced). Runtime:
`node:20-bookworm-slim` + the shared **`zaplabs/base-chromium`** image (same as labs 06–09),
`{ memoryMb: 512, readonlyRootfs: false, pidsLimit: 512 }`, isolated + cap-drop ALL + ephemeral.

## Architecture

- **Frontend** — `web/`: Vite + React 18 + TS + Tailwind v3 SPA ("Pixelvault", fuchsia). Login gate →
  a **drag-and-drop image uploader** with a **"Craft a raw upload"** panel (set the filename +
  **Content-Type** + body yourself — the attacker path), a **gallery** of your uploads with a **Report
  to moderator** action, and a **Moderation monitor** that polls `/api/collected` and shows a
  FlagBanner when the moderator's cookie is beaconed back.
- **Backend** — `src/server.ts`: Fastify + cookie sessions + `@fastify/multipart` + a raw catch-all
  body parser (so any Content-Type can be sent). `POST /api/upload` validates the type per tier;
  `GET /u/:id` is the **sink** (serves the stored bytes with the tier's Content-Type/headers);
  `POST /api/report` hands the upload to the moderator (`src/bot.ts` — shared real-Chromium bot);
  `GET /collect` + `GET /api/collected` are the exfil listener/feed.

## The 4-tier `SEC_LEVEL` model (content-type bypass → stored XSS)

| level        | upload type gate                                  | how `/u/:id` serves       | solve |
|--------------|---------------------------------------------------|---------------------------|-------|
| `low`        | **none**                                          | by file extension         | upload `x.html` with a `<script>` beacon |
| `medium`     | **claimed** `Content-Type` must be `image/*`      | the claimed type (no nosniff) | forge `image/svg+xml` + an SVG carrying `<script>` |
| `high`       | **sniffs bytes** → must be a recognized image     | the detected type + `nosniff` | a genuinely valid SVG (still an image, still active) |
| `impossible` | **raster allowlist** (PNG/JPEG/GIF by magic bytes) | attachment + octet-stream + nosniff + CSP; cookie HttpOnly | none |

Teaching arc: no check → trusting the client's Content-Type → verifying the real bytes (but SVG is a
*real* image and *active*) → the only safe design: allow inert raster types, serve uploads as
downloads with `nosniff`, from an isolated origin, with HttpOnly session cookies.

Payloads: `low` = `<script>new Image().src='/collect?c='+encodeURIComponent(document.cookie)</script>`;
`medium`/`high` = the same beacon inside `<svg xmlns="http://www.w3.org/2000/svg"><script>…</script></svg>`.

## Build, run, test

- `npm run dev` (API, tsx watch) + `npm run dev:web` (Vite).
- `npm run build` → SPA build + `tsc` + copy `web/dist` → `public/`.
- Smoke: `bash labs/smoke-test.sh 13` — low/medium/high → flag (bot visits → beacon → `/collect`),
  impossible → none, plus two negatives (medium blocks a `text/html` upload; high blocks a forged
  `image/svg+xml` header on an HTML body). Runs a real Chromium bot → the `{memoryMb:512}` profile.

See `SOLUTION.md` for the full beginner walkthrough.
