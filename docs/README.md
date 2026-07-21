# ZAP-LABS docs

- **[labs.md](labs.md)** — catalog of every declared lab (module, difficulty, points, tiers, build
  status, image). Generated from `js/labs-data.js` + `server/labs.js` by `docs/gen-labs.mjs` — run
  `node docs/gen-labs.mjs` after adding/changing a lab (keeps it from going stale).
- **[labs-architecture.md](labs-architecture.md)** — how the containerized-lab track is designed
  (the 4-tier `SEC_LEVEL` model, the Fastify+React+Docker pattern, routing, hardening).
- **[labs/](labs/)** — long-form per-lab notes (each lab also ships a detailed `SOLUTION.md` in
  `labs/NN-*/`).

For the platform as a whole see the root **[`README.md`](../README.md)** (setup/run/test) and
**[`summary.md`](../summary.md)** (the full engineering handoff: architecture, every lab, every bug &
fix, verification status, and the P1–P3 hardening passes).

## Common tasks

```bash
node docs/gen-labs.mjs               # regenerate the lab catalog
node labs/create-lab.mjs 14 path-traversal path_traversal "Directory Traversal"   # scaffold a new lab
node labs/sync-shared.mjs            # propagate shared lab files from labs/_shared/
npm test                             # unit tests (control plane + scoring + coins + markdown)
bash labs/smoke-test.sh              # build + exploit every lab (77 checks)
node labs/spa-smoke.mjs              # real-browser render check (needs built images + chromium)
```
