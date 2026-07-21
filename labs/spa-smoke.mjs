#!/usr/bin/env node
// ZAP-LABS · real-browser SPA smoke.
//
// The exploit smoke (labs/smoke-test.sh) drives each lab with curl and asserts the FLAG is
// capturable — but it never loads the React UI, so it can't catch a blank-page/render crash
// (precedent: the Lab-3 signed-shift bug that unmounted the whole tree). This driver runs each
// lab image, opens `/` in REAL Chromium (Playwright), and asserts the SPA actually rendered:
// `#root` is non-empty and no uncaught page error fired.
//
// Prereqs: images already built (`bash labs/build-all.sh`) + a browser (`npx playwright install
// chromium`). On Windows, point DOCKER at docker.exe (the smoke harness adds it to PATH for you).
//
//   node labs/spa-smoke.mjs            # every built lab
//   node labs/spa-smoke.mjs 12 13      # only these labs
//   DOCKER=/path/to/docker.exe node labs/spa-smoke.mjs

import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const LABS = require('../server/labs.js');
const DOCKER = process.env.DOCKER || 'docker';

const filter = process.argv.slice(2);
const wanted = Object.entries(LABS)
  .filter(([, l]) => l.container?.image)
  .filter(([id]) => filter.length === 0 || filter.includes(id) || filter.includes(String(id).padStart(2, '0')));

function docker(args, opts = {}) {
  return execFileSync(DOCKER, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}
function imageExists(image) {
  return spawnSync(DOCKER, ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
}
async function waitHealthy(base, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) return true; } catch { /* not up yet */ }
    await sleep(500);
  }
  return false;
}

async function checkLab(browser, id, lab, port) {
  const image = lab.container.image;
  if (!imageExists(image)) return { id, skipped: `image ${image} not built` };
  let cid;
  try {
    cid = docker(['run', '-d', '--rm', '-e', 'SEC_LEVEL=low', '-e', `FLAG=FLAG{spa_${id}}`,
      '-p', `${port}:3000`, image]);
    const base = `http://127.0.0.1:${port}`;
    if (!await waitHealthy(base)) return { id, fail: 'container never became healthy' };

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    try {
      await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 15000 });
    } catch (e) {
      await ctx.close();
      return { id, fail: `navigation failed: ${e.message}` };
    }
    const rootLen = await page.$eval('#root', (el) => el.innerHTML.trim().length).catch(() => 0);
    await ctx.close();
    if (errors.length) return { id, fail: `uncaught page error: ${errors[0]}` };
    if (rootLen < 30) return { id, fail: `#root looks empty (${rootLen} chars) — blank page?` };
    return { id, ok: true, rootLen };
  } catch (e) {
    return { id, fail: e.message };
  } finally {
    if (cid) try { docker(['stop', cid]); } catch { /* already gone */ }
  }
}

const browser = await chromium.launch();
let pass = 0, fail = 0, skip = 0, port = 38100;
try {
  for (const [id, lab] of wanted) {
    const r = await checkLab(browser, id, lab, port++);
    if (r.ok) { pass++; console.log(`  [lab ${id}] PASS — SPA rendered (#root ${r.rootLen} chars)`); }
    else if (r.skipped) { skip++; console.log(`  [lab ${id}] SKIP — ${r.skipped}`); }
    else { fail++; console.error(`  [lab ${id}] FAIL — ${r.fail}`); }
  }
} finally {
  await browser.close();
}
console.log(`\n== ${pass} passed, ${fail} failed, ${skip} skipped ==`);
process.exit(fail ? 1 : 0);
