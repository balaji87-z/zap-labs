#!/usr/bin/env node
// Every Studio browser harness that needs no server of its own, no database
// and no credentials, one after another.
//
//   npm run studio:e2e                 # builds the app first, then runs them all
//   node scripts/studio-e2e.js p7 p18  # only the harnesses whose name holds one of these
//   node scripts/studio-e2e.js -v      # every line of every harness
//
// A harness belongs here when it is a scripts/studio-*-verify.js that uses
// scripts/studio-offline-harness.js (the built app over a stand-in API) or
// scripts/studio-site-harness.js (the public site from the real server,
// started locally). Nothing is listed by hand: a new harness written on
// either module is picked up. The live-server harnesses use neither and are
// left out (scripts/README.md).
//
// Prints each harness's tally, the failed checks of any that fail, and exits
// non-zero if one did.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIR = __dirname;
const args = process.argv.slice(2);
const verbose = args.includes('-v') || args.includes('--verbose');
const only = args.filter((a) => !a.startsWith('-'));

const OFFLINE = /require\('\.\/studio-(offline|site)-harness'\)/;
const harnesses = fs.readdirSync(DIR)
  .filter((f) => /^studio-.*-verify\.js$/.test(f))
  .filter((f) => OFFLINE.test(fs.readFileSync(path.join(DIR, f), 'utf8')))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

const run = (file) => new Promise((resolve) => {
  const started = Date.now();
  const child = spawn(process.execPath, [path.join(DIR, file)], { cwd: path.join(DIR, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const take = (chunk) => { out += chunk; if (verbose) process.stdout.write(chunk); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  child.on('close', (code) => resolve({ file, code, out, seconds: (Date.now() - started) / 1000 }));
});

(async () => {
  if (!fs.existsSync(path.join(DIR, '..', 'studio', 'app', 'dist', 'index.html'))) {
    console.error('studio/app/dist is missing — run: npm run studio:build (npm run studio:e2e does both)');
    process.exit(1);
  }
  if (!harnesses.length) {
    console.error(`no offline harness matches ${only.join(', ')}`);
    process.exit(1);
  }
  const started = Date.now();
  const failed = [];
  let passed = 0;
  let total = 0;
  for (const file of harnesses) {
    if (verbose) console.log(`\n── ${file}`);
    const r = await run(file);
    // The last "Name: passed/total" line a harness prints is its tally.
    const tallies = r.out.split('\n').filter((l) => /^.+: \d+\/\d+( .*)?$/.test(l));
    const tally = tallies[tallies.length - 1];
    const m = tally && /: (\d+)\/(\d+)/.exec(tally);
    if (m) { passed += Number(m[1]); total += Number(m[2]); }
    const good = r.code === 0 && !!m && m[1] === m[2];
    console.log(`${good ? '✓' : '✗'} ${file.padEnd(46)} ${tally || `no tally (exit ${r.code})`}  ${r.seconds.toFixed(1)} s`);
    if (!good) {
      failed.push(file);
      if (!verbose) {
        const lines = r.out.trimEnd().split('\n');
        const crosses = lines.filter((l) => l.includes('✗'));
        for (const l of (crosses.length ? crosses : lines.slice(-15))) console.log(`    ${l.trim()}`);
        if (crosses.length && !m) for (const l of lines.slice(-8)) console.log(`    ${l.trim()}`);
      }
    }
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`\nStudio offline harnesses: ${harnesses.length - failed.length}/${harnesses.length} passed, ${passed}/${total} checks, ${seconds} s`);
  if (failed.length) console.log(`failed: ${failed.join(', ')}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
