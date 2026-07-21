#!/usr/bin/env node
// ZAP-LABS · new-lab scaffolder.
//
// Generates labs/<NN>-<suffix> from labs/_template (placeholders replaced, build artefacts
// stripped, shared files synced) and prints the exact snippets to register it in the three
// catalogs. It intentionally does NOT auto-edit server/labs.js / js/labs-data.js /
// labs/smoke-test.sh — paste the printed snippets so you review each registration.
//
//   node labs/create-lab.mjs <NN> <suffix> <slug> ["Title"]
//   e.g. node labs/create-lab.mjs 14 path-traversal path_traversal "Directory Traversal"

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LABS = path.dirname(fileURLToPath(import.meta.url));
const [, , idArg, suffix, slug, ...titleParts] = process.argv;

if (!idArg || !suffix || !slug) {
  console.error('usage: node labs/create-lab.mjs <NN> <suffix> <slug> ["Title"]');
  process.exit(2);
}
const id = String(idArg).padStart(2, '0');
if (!/^\d\d$/.test(id)) { console.error(`bad id "${idArg}" — use a number like 14`); process.exit(2); }
if (!/^[a-z0-9-]+$/.test(suffix)) { console.error(`bad suffix "${suffix}" — kebab-case only`); process.exit(2); }
if (!/^[a-z0-9_]+$/.test(slug)) { console.error(`bad slug "${slug}" — snake_case only`); process.exit(2); }
const title = titleParts.join(' ') || suffix.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const dir = `${id}-${suffix}`;
const src = path.join(LABS, '_template');
const dest = path.join(LABS, dir);
if (!fs.existsSync(src)) { console.error('labs/_template missing'); process.exit(1); }
if (fs.existsSync(dest)) { console.error(`labs/${dir} already exists`); process.exit(1); }

const SKIP = new Set(['node_modules', 'dist', 'public']);
const TEXT = /\.(ts|tsx|js|mjs|cjs|json|md|sh|css|html|txt)$|(^|\/)(Dockerfile|\.dockerignore|\.gitignore)$/;

function replaceTokens(s) {
  return s
    .replace(/zaplabs-lab-template-web/g, `zaplabs-lab-${id}-${suffix}-web`)
    .replace(/zaplabs-lab-template/g, `zaplabs-lab-${id}-${suffix}`)
    .replace(/TEMPLATE \(copy me\)/g, title)
    .replace(/\bLab NN\b/g, `Lab ${id}`)
    .replace(/\blab NN\b/g, `lab ${id}`)
    .replace(/\bTEMPLATE\b/g, title);
}

let files = 0;
(function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const f = path.join(from, entry.name);
    const t = path.join(to, entry.name);
    if (entry.isDirectory()) { copyDir(f, t); continue; }
    if (TEXT.test(f)) fs.writeFileSync(t, replaceTokens(fs.readFileSync(f, 'utf8')));
    else fs.copyFileSync(f, t);
    files++;
  }
})(src, dest);

// Pull shared files (postcss/tsconfig/.dockerignore/copy-public, and FlagBanner/bot where present).
try { execFileSync(process.execPath, [path.join(LABS, 'sync-shared.mjs')], { stdio: 'ignore' }); } catch { /* non-fatal */ }

const pointsGuess = 10;
console.log(`\n✓ created labs/${dir} (${files} files) from _template.\n`);
console.log('Register it in THREE places (review + paste):\n');
console.log(`1) server/labs.js — add inside module.exports:`);
console.log(`  ${Number(id)}: {
    title: '${title}',
    points: ${pointsGuess},
    flag: 'FLAG{${slug}_pwned}',
    container: { image: 'zaplabs/lab-${id}', slug: '${slug}', isolated: true, dir: '${dir}' },
  },\n`);
console.log(`2) js/labs-data.js — add a catalog entry { id: ${Number(id)}, module, title, description,`);
console.log(`   difficulty, points: ${pointsGuess}, security: { low, medium, high, impossible }, hints[], impossible }`);
console.log(`   (labels must not contain raw < or > — they go through the launch modal).\n`);
console.log(`3) labs/smoke-test.sh — add to the LABS=( … ) list:`);
console.log(`  "${dir}:zaplabs/lab-${id}"\n`);
console.log(`Then: implement the 4 tiers in src/server.ts, write smoke.sh (+ SMOKE_NEG) & SOLUTION.md,`);
console.log(`and run:  bash labs/smoke-test.sh ${id}`);
