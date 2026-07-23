#!/usr/bin/env node
// ZAP-LABS · attacker-console MANAGER smoke.
//
// console-smoke.mjs drives a raw `docker run`; this one exercises the REAL manager end-to-end so the
// orchestration path is covered, not just the container: launch (capacity lock + dedicated network +
// health-gate) → boxForToken (proxy lookup) → reachable on the published port → reuse (same user/
// variant returns the SAME box) → release (TTL shortened) → terminate. Needs Docker + the built
// terminal image (the light one) — runs in CI's smoke job.
//
//   node attacker/manager-smoke.mjs            # terminal (default)
//   DOCKER=... node attacker/manager-smoke.mjs
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const manager = require('../server/attacker/manager');

const USER = `smoke_${Date.now()}`;
const fail = (m) => { console.log(`  FAIL — ${m}`); process.exitCode = 1; };
const ok = (m) => console.log(`  ok   — ${m}`);

async function main() {
  if (!(await manager.imageBuilt('terminal'))) {
    console.log('  SKIP — zaplabs/attacker not built');
    return;
  }
  let box;
  try {
    box = await manager.launch(USER, '', 'terminal');
    if (!box || box.status !== 'running' || !box.token) return fail(`launch returned a bad box: ${JSON.stringify(box)}`);
    ok(`launched ${box.id.slice(0, 12)} on ${box.url}`);

    const resolved = await manager.boxForToken(box.token);
    if (!resolved || resolved.variant !== 'terminal') return fail(`boxForToken did not resolve the token: ${JSON.stringify(resolved)}`);
    ok(`boxForToken → port ${resolved.port} (${resolved.variant})`);

    // Reachable on its published port under the /console/<token>/ base-path (health-gate means it's up).
    let served = 0;
    for (let i = 0; i < 20; i++) {
      try { served = (await fetch(`${box.url}/console/${box.token}/`)).status; if (served === 200) break; } catch { /* not up */ }
      await sleep(500);
    }
    if (served !== 200) return fail(`console not reachable through its port (last status ${served})`);
    ok('console reachable on its published port');

    const reuse = await manager.launch(USER, '', 'terminal');
    if (!reuse.reused || reuse.id !== box.id) return fail('second launch did not reuse the running box');
    ok('reuse returns the same box');

    if (!(await manager.release(USER))) return fail('release returned false');
    ok('release shortened the TTL');
  } finally {
    const killed = await manager.terminate(USER).catch(() => false);
    ok(killed ? 'terminated' : 'nothing to terminate');
  }
  console.log(process.exitCode ? '== manager smoke FAILED ==' : '== manager smoke OK ==');
}
main().catch((e) => { fail(e.message || String(e)); process.exit(1); });
