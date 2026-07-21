#!/usr/bin/env node
// ZAP-LABS · lab scaffold de-duplication.
//
// Several files are byte-identical across labs and had already drifted into multiple versions
// (e.g. FlagBanner.tsx). Because each lab is built in its own Docker context it can't COPY from a
// sibling, so the files must physically exist per lab — but their SINGLE SOURCE OF TRUTH lives in
// `labs/_shared/`. This script propagates them.
//
//   node labs/sync-shared.mjs           # write: copy _shared/* into every consuming lab
//   node labs/sync-shared.mjs --check   # verify in-sync; exit 1 (listing drift) if not — used by CI
//
// After editing a shared file, edit it in `labs/_shared/` and run this script (no --check).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LABS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHARED = path.join(LABS_DIR, '_shared');

// All built labs (NN-name dirs).
const allLabs = fs.readdirSync(LABS_DIR)
  .filter((d) => /^\d\d-/.test(d) && fs.statSync(path.join(LABS_DIR, d)).isDirectory())
  .sort();
// Labs that run the shared Chromium victim bot.
const botLabs = allLabs.filter((d) => fs.existsSync(path.join(LABS_DIR, d, 'src', 'bot.ts')));
// Labs whose SPA renders the shared FlagBanner.
const flagBannerLabs = allLabs.filter((d) => fs.existsSync(path.join(LABS_DIR, d, 'web', 'src', 'components', 'FlagBanner.tsx')));

// { source in _shared → destination path within a lab, and which labs it applies to }
const MANIFEST = [
  { src: 'bot.ts', dest: 'src/bot.ts', labs: botLabs },
  { src: 'FlagBanner.tsx', dest: 'web/src/components/FlagBanner.tsx', labs: flagBannerLabs },
  { src: 'copy-public.mjs', dest: 'scripts/copy-public.mjs', labs: allLabs },
  { src: 'postcss.config.js', dest: 'web/postcss.config.js', labs: allLabs },
  { src: 'web-tsconfig.json', dest: 'web/tsconfig.json', labs: allLabs },
  { src: 'dockerignore', dest: '.dockerignore', labs: allLabs },
];

const check = process.argv.includes('--check');
let drift = 0;
let wrote = 0;

for (const entry of MANIFEST) {
  const canonical = fs.readFileSync(path.join(SHARED, entry.src), 'utf8');
  for (const lab of entry.labs) {
    const target = path.join(LABS_DIR, lab, entry.dest);
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (current === canonical) continue;
    if (check) {
      drift++;
      console.error(`DRIFT: ${path.relative(LABS_DIR, target)} differs from _shared/${entry.src}`);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, canonical);
      wrote++;
      console.log(`synced ${path.relative(LABS_DIR, target)}`);
    }
  }
}

if (check) {
  if (drift) {
    console.error(`\n${drift} shared file(s) out of sync. Edit labs/_shared/ then run: node labs/sync-shared.mjs`);
    process.exit(1);
  }
  console.log('shared lab files are in sync ✓');
} else {
  console.log(wrote ? `\n${wrote} file(s) synced from labs/_shared/.` : 'already in sync ✓');
}
