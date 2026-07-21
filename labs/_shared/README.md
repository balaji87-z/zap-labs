# `labs/_shared/` — single source of truth for duplicated lab files

Each lab builds in its own Docker context, so it can't `COPY` from a sibling directory — files that
are common across labs must physically exist in every lab. To stop them from drifting into divergent
copies (which had already happened to `FlagBanner.tsx`), the **canonical version lives here** and is
propagated by `labs/sync-shared.mjs`.

| file here | lands at (per lab) | applies to |
|-----------|--------------------|------------|
| `bot.ts` | `src/bot.ts` | labs that run the Chromium victim bot (06–09, 13) |
| `FlagBanner.tsx` | `web/src/components/FlagBanner.tsx` | labs whose SPA shows a flag banner (06–13) |
| `copy-public.mjs` | `scripts/copy-public.mjs` | all labs |
| `postcss.config.js` | `web/postcss.config.js` | all labs |
| `web-tsconfig.json` | `web/tsconfig.json` | all labs |
| `dockerignore` | `.dockerignore` | all labs |

## Workflow

- **Change a shared file:** edit it *here*, then run `node labs/sync-shared.mjs` to propagate.
- **CI enforces sync:** `node labs/sync-shared.mjs --check` fails (listing the drift) if any lab's copy
  differs from its canonical source — so a hand-edit to one lab's copy can't silently diverge.

Per-lab files that legitimately differ (each lab's `tailwind.config.js` accent, `web/vite.config.ts`
dev-proxy paths, `src/server.ts`, `api.ts`, `App.tsx`, `package.json`) are **not** managed here.
