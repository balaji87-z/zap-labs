# scripts

Mostly the ZapLabs Studio's browser acceptance harnesses. Each prints `✓` / `✗` lines, a `-` line for anything it does not cover, a final `Name: passed/total`, and exits non-zero on a failure.

## The one command

```sh
npm ci && npm ci --prefix studio/app
npx playwright install chromium     # once
npm run studio:e2e                  # builds the app, then runs every offline harness
```

No server, database or credentials. About five minutes. CI runs it as the `studio-e2e` job.

`npm run studio:build` rewrites the committed `studio/app/dist`. Restore it unless the rebuild is the change: `git checkout -- studio/app/dist && git clean -fdq studio/app/dist`.

One harness, or a few: `node scripts/studio-e2e.js p7 p18` (after a build), or run the file itself. `-v` prints every line.

`STUDIO_E2E_SLOW=6` gives the page a sixth of the processor (Chromium only). A check that passes only because it reads the page before it has settled fails under it; use it on a new harness before trusting it on CI, whose runner is slower than a laptop.

## Offline harnesses

`studio-e2e.js` runs every `studio-*-verify.js` that uses one of the two support modules, so a new harness written on either is picked up without being listed.

**`studio-offline-harness.js`**: the built app in Chromium over a stand-in for `/api/studio`. The stand-in runs the real scripted agent (`server/hardware-ai.js`) and the real check rules (`server/hardware.js`), keeps boards in memory, and answers in the server's shapes. It proves what the client does. It does not prove a server route: a harness may seed the stand-in, never assert on what it answers.

| Harness | Covers |
|---|---|
| `studio-p3-verify.js` | dashboard, launcher, create / rename / star / archive / delete |
| `studio-p4a-verify.js`, `-p4b-`, `-p4c-` | editor frame, canvas, panels dock (the Library lists the parts `server/hardware-schema.sql` seeds) |
| `studio-p5c2-verify.js` | schematic symbols, wire bending |
| `studio-p7-verify.js`, `-p73d-` | PCB view, 3D view, undo / redo |
| `studio-p7c-layers-`, `-p7d-rules-`, `-p7e-bom-`, `-p7f-sim-` | layers, design rules, BOM, simulation dialog |
| `studio-p8a-states-`, `-p8b-a11y-` | error / offline / large-board states, accessibility |
| `studio-p9a-history-export-verify.js` | Version history and Export dialogs |
| `studio-p9b-solver-`, `-p10a-`, `-p10c-run-`, `-p11-breadboard-`, `-p14c-controls-`, `-p16-ac-` | DC solver, part models, Run, breadboard, control cards, AC sweep |
| `studio-p12b-code-`, `-p13-serial-` | Blockly → sketch → a running program (see fixtures below) |
| `studio-p13-probe-bridge-`, `-p13-characterise-`, `-p15-realism-agentloop-`, `-p18-fab-export-` | probe bridge, measured part models, schematic realism and the agent loop, fabrication export |
| `studio-p13-relay-browsers-verify.js` | the probe relay from each browser engine, from an http and an https page served by a real local server (`open({ browser, serve })`). Firefox and WebKit are reported as not run where Playwright cannot start them; `STUDIO_E2E_BROWSERS=firefox,webkit` makes that a failure |

**`studio-site-harness.js`**: the public site from the real server (`server/index.js`), started on a free port with no database configured. Nothing is stood in for.

| Harness | Covers |
|---|---|
| `studio-p5d-verify.js` | journal index and articles |
| `studio-p8d-seo-verify.js` | canonicals, Open Graph images, schema, sitemap |
| `studio-p8e-analytics-verify.js` | analytics events and the sink |
| `studio-p8c-responsive-verify.js` | site pages at four widths (and the editor's minimum viewport, offline) |
| `studio-p8f-perf-verify.js` | site budgets (and the heavy board in the worker, offline) |

**Compiled sketches** (`fixtures/`, `studio-sketch-fixtures.js`): the stand-in has no compiler. The two harnesses that run a program serve the real compile service's stored answer for exactly the sketch the page generates, and refuse any other sketch. After a change to the code generator, rebuild on a machine with the vendored toolchain (`scripts/studio-p12-vendor-avr.sh`): `STUDIO_FIXTURES=write node scripts/studio-p12b-code-verify.js` (and the same for `-p13-serial-`).

## Live-only harnesses

These prove server behaviour, so they need a running, configured server with its database. They are not part of `npm run studio:e2e` and do not run in CI.

The server is expected on this machine. Account and address come from the environment, read in one place (`harness-auth.js`); a harness exits with one line when they are unset.

```sh
export STUDIO_E2E_EMAIL=…            # an account on that server
export STUDIO_E2E_PASSWORD=…
export STUDIO_E2E_BASE=http://studio.zaplabs.me:3000   # optional; this is the default. Change the port, keep the host name
node scripts/studio-p5a-verify.js
```

| Harness | Proves | Needs |
|---|---|---|
| `studio-verify.js [baseUrl]` | host routing, the `/app` gate, public routes on both hosts | a server; no account |
| `studio-p5a-verify.js` | sign-in, sign-up, magic link, sign-out | account |
| `studio-p5b-verify.js` | public gallery endpoint and publish | account |
| `studio-p5c-verify.js` | public board viewer, server-rendered meta, fork | account |
| `studio-p8g-labretire-verify.js` | retired routes stay gone, current routes still gated | account |
| `studio-p9a-history-live.js` | revision routes: snapshot, detail, restore, 400 / 404 / 401 | account |
| `studio-p12-compile-verify.js` | the AVR compile service | account, the vendored toolchain |
| `studio-magic-e2e.js`, `studio-home-frag-e2e.js` | magic-link landings with real tokens | `STUDIO_SUPABASE_URL` and `STUDIO_SUPABASE_SERVICE_KEY` (environment or the repo's `.env`) |

`studio-p18-fab-verify.mjs` reads the fabrication files back with independent Python tools. It needs a Python venv (see the file's header) and stays out of the one command.

`studio-p22-ipc2581-verify.mjs` does the same for the IPC-2581 file: xmllint against the revision C schema, Diode's `pcbc` reading the file (part numbers and manufacturers included), `pcbc`'s design-rule check on each file as exported, and the P18 Python readers on the Gerbers `pcbc` makes from it. It fetches the schema and `pcbc` at run time (pinned by SHA-256, kept in `/tmp/ipc2581`), says what it could not check when a tool is missing, and stays out of the one command too. `studio-fab-expected.mjs` is what both verifiers expect of a Gerber, from the board model.

## Other scripts

`studio-og-generate.js` (Open Graph images; needs a running server), `gen-journal.mjs`, `studio-p12-vendor-avr.sh`, `docker-snapshot.sh`, `recover-harnesses.cjs`.
