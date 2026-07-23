#!/usr/bin/env node
// ZAP-LABS · real-browser ATTACKER-CONSOLE smoke.
//
// The manager unit tests cover pure logic (specForVariant, reachableTarget), but nothing verifies
// that a launched console actually *renders and connects* in a browser — the gap that made the
// clipboard/XFCE work impossible to self-verify. This driver runs each attacker image, opens the
// same URL the SPA embeds in REAL Chromium (Playwright), and asserts:
//   terminal — the token path serves and the ttyd xterm mounts (`.xterm` appears); the no-token
//              path 404s (the per-box capability gate holds).
//   desktop  — noVNC connects (the RFB canvas gets real pixels), i.e. the whole Xvfb+XFCE+x11vnc
//              +websockify chain came up and authed with the token.
//
// Prereqs: images built (`bash attacker/build.sh` + `bash attacker/build-desktop.sh`) + a browser
// (`npx playwright install chromium`). Heavy → runs in the manual CI `smoke` job, not on every push.
//
//   node attacker/console-smoke.mjs                 # both variants
//   node attacker/console-smoke.mjs terminal        # one variant
//   DOCKER=/path/to/docker.exe node attacker/console-smoke.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';

const DOCKER = process.env.DOCKER || 'docker';
const VARIANTS = {
  terminal: { image: 'zaplabs/attacker',         health: (b, t) => `${b}/console/${t}/`, run: [] },
  desktop:  { image: 'zaplabs/attacker-desktop',  health: (b) => `${b}/vnc.html`,         run: ['--shm-size=512m'] },
};
const filter = process.argv.slice(2);
const wanted = Object.entries(VARIANTS).filter(([v]) => filter.length === 0 || filter.includes(v));

function docker(args, opts = {}) {
  return execFileSync(DOCKER, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}
function imageExists(image) {
  return spawnSync(DOCKER, ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
}
async function waitHttp(url, tries = 90) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return true; } catch { /* not up */ }
    await sleep(500);
  }
  return false;
}

async function checkVariant(browser, variant, spec, port) {
  if (!imageExists(spec.image)) return { variant, skipped: `image ${spec.image} not built` };
  const token = randomBytes(8).toString('hex');
  let cid;
  try {
    cid = docker(['run', '-d', '--rm', ...spec.run,
      '-e', 'PORT=3000', '-e', `CONSOLE_TOKEN=${token}`, '-e', 'TARGET=http://host.docker.internal:34000',
      '-p', `127.0.0.1:${port}:3000`, spec.image]);
    const base = `http://127.0.0.1:${port}`;
    if (!await waitHttp(spec.health(base, token))) return { variant, fail: 'console never served its health URL' };

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      if (variant === 'terminal') {
        // The capability gate: no-token path must 404.
        const bare = await fetch(`${base}/`).then((r) => r.status).catch(() => 0);
        if (bare !== 404) return { variant, fail: `no-token path returned ${bare}, expected 404` };
        // The token path must mount the ttyd xterm terminal.
        await page.goto(`${base}/console/${token}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForSelector('.xterm, .xterm-screen, textarea.xterm-helper-textarea', { timeout: 20000 });
        return { variant, ok: 'ttyd xterm mounted + token gate holds' };
      }
      // desktop: noVNC must connect and paint real pixels into the RFB canvas. The websocket is
      // gated by the full token via the websockify TokenFile path; the VNC password is secondary.
      const path = encodeURIComponent(`websockify?token=${token}`);
      await page.goto(`${base}/vnc.html?autoconnect=true&resize=remote&path=${path}&password=${token}`,
        { waitUntil: 'domcontentloaded', timeout: 20000 });
      const canvas = await page.waitForSelector('#noVNC_canvas, canvas', { timeout: 45000 });
      const painted = await page.waitForFunction((el) => el && el.width > 100 && el.height > 100, canvas, { timeout: 45000 })
        .then(() => true).catch(() => false);
      if (!painted) return { variant, fail: 'noVNC canvas never got a real framebuffer (connect/auth failed?)' };
      return { variant, ok: 'noVNC connected + framebuffer painted' };
    } finally {
      await ctx.close();
    }
  } catch (e) {
    return { variant, fail: e.message || String(e) };
  } finally {
    if (cid) try { docker(['rm', '-f', cid]); } catch { /* ignore */ }
  }
}

const browser = await chromium.launch();
let failed = 0, port = 35800;
for (const [variant, spec] of wanted) {
  const r = await checkVariant(browser, variant, spec, port++);
  if (r.skipped) console.log(`  [${variant}] SKIP — ${r.skipped}`);
  else if (r.ok) console.log(`  [${variant}] PASS — ${r.ok}`);
  else { console.log(`  [${variant}] FAIL — ${r.fail}`); failed++; }
}
await browser.close();
console.log(failed ? `== ${failed} console(s) failed ==` : '== consoles OK ==');
process.exit(failed ? 1 : 0);
