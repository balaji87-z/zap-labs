'use strict';
// P12 §6/§14 — server-side AVR compile service (locked decision #8, user
// 2026-10-08). POST /api/studio/compile {source} →
//   {ok, hex, stderr, flashBytes, fitsTarget}
// Pipeline: avr-g++ compiles sketch.cpp against the vendored ArduinoCore-avr
// 1.8.6 (scripts/studio-p12-vendor-avr.sh, SHA-256 pinned), links against a
// ONE-TIME cached set of core objects (built lazily on first use), avr-objcopy
// emits Intel HEX, avr-size gives flash = text + data; fitsTarget checks the
// Uno's 32,256 B upload budget. The sketch object is always named sketch.o —
// the core ships its own main.cpp (which defines main and calls setup/loop).
// Caps: source ≤ 16 KB, 20 s wall-clock timeout killing the gcc process
// GROUP, ≤ 2 concurrent builds, 12 compiles/min per caller, tmpdir cleaned
// in finally. Honest failure: gcc's own stderr (paths scrubbed) — never a
// fabricated number or a swallowed diagnostic.

const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const { spawn } = require('child_process');
const { rateLimiter } = require('./ratelimit');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'vendor', 'avr', 'bin');
const CORE = path.join(ROOT, 'vendor', 'arduino-core', 'cores', 'arduino');
const VARIANT = path.join(ROOT, 'vendor', 'arduino-core', 'variants', 'standard');
const OBJCACHE = path.join(ROOT, 'vendor', 'avr-objcache');
const UNO_FLASH = 32256;

const DEFAULT_LIMITS = {
  source: 16 * 1024,
  timeoutMs: 20_000,
  concurrent: 2,
  rate: { windowMs: 60_000, max: 12 },
};

const FLAGS = [
  '-c', '-Os', '-Wall', '-ffunction-sections', '-fdata-sections',
  '-mmcu=atmega328p', '-DF_CPU=16000000L', '-DARDUINO=10819',
  '-DARDUINO_AVR_UNO', '-DARDUINO_ARCH_AVR',
  `-I${CORE}`, `-I${VARIANT}`,
];

// ── child-process runner: captures output, kills the whole GROUP on timeout ──

function run(bin, args, { cwd, timeoutMs } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, timedOut: false, stdout: '', stderr: String(e.message) });
      return;
    }
    let out = ''; let err = ''; let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    }, timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 65536) err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, timedOut, stdout: out, stderr: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut, stdout: out, stderr: err }); });
  });
}

// gcc's diagnostics carry absolute paths (tmpdir + repo root) — never leak
// server paths to the browser (honest diagnostics, scrubbed locations).
const scrub = (s, tmpdir) => String(s)
  .split(tmpdir + path.sep).join('')
  .split(ROOT + path.sep).join('');

// ── core object cache (built once, reused by every compile) ─────────────────

let coreBuild = null;
async function ensureCore() {
  if (!coreBuild) {
    coreBuild = (async () => {
      await fsp.mkdir(OBJCACHE, { recursive: true });
      const stamp = path.join(OBJCACHE, '.stamp');
      if (fs.existsSync(stamp)) return;
      const files = (await fsp.readdir(CORE)).filter((f) => /\.(cpp|c)$/.test(f));
      if (files.length === 0) throw new Error('vendored core missing — run scripts/studio-p12-vendor-avr.sh');
      for (const f of files) {
        const obj = path.join(OBJCACHE, f.replace(/\.(cpp|c)$/, '.o'));
        const r = await run(path.join(BIN, f.endsWith('.cpp') ? 'avr-g++' : 'avr-gcc'),
          [...FLAGS, path.join(CORE, f), '-o', obj], { timeoutMs: 60_000 });
        if (r.code !== 0) throw new Error(`core build failed: ${f}: ${r.stderr.slice(0, 400)}`);
      }
      await fsp.writeFile(stamp, `core objects: ${files.length}\n`);
    })().catch((e) => { coreBuild = null; throw e; });
  }
  return coreBuild;
}

// ── one sketch build ────────────────────────────────────────────────────────

let active = 0;

async function compileSketch(source, limits) {
  const tmpdir = await fsp.mkdtemp(path.join(os.tmpdir(), 'zap-avr-'));
  try {
    await fsp.writeFile(path.join(tmpdir, 'sketch.cpp'), source);
    const objs = fs.readdirSync(OBJCACHE).filter((f) => f.endsWith('.o')).map((f) => path.join(OBJCACHE, f));
    const c = await run(path.join(BIN, 'avr-g++'),
      [...FLAGS, 'sketch.cpp', '-o', 'sketch.o'], { cwd: tmpdir, timeoutMs: limits.timeoutMs });
    if (c.timedOut) return { ok: false, stderr: `compile timed out after ${limits.timeoutMs / 1000} s — simplify the sketch and retry`, timedOut: true };
    if (c.code !== 0) return { ok: false, stderr: scrub(c.stderr, tmpdir) || 'compile failed with no diagnostic' };

    const l = await run(path.join(BIN, 'avr-gcc'),
      ['-Os', '-Wl,--gc-sections', '-mmcu=atmega328p', 'sketch.o', ...objs, '-lm', '-o', 'sketch.elf'],
      { cwd: tmpdir, timeoutMs: limits.timeoutMs });
    if (l.timedOut) return { ok: false, stderr: `link timed out after ${limits.timeoutMs / 1000} s`, timedOut: true };
    if (l.code !== 0) return { ok: false, stderr: scrub(l.stderr, tmpdir) || 'link failed with no diagnostic' };

    const o = await run(path.join(BIN, 'avr-objcopy'),
      ['-O', 'ihex', '-R', '.eeprom', 'sketch.elf', 'sketch.hex'],
      { cwd: tmpdir, timeoutMs: limits.timeoutMs });
    if (o.code !== 0) return { ok: false, stderr: scrub(o.stderr, tmpdir) || 'objcopy failed' };

    const s = await run(path.join(BIN, 'avr-size'), ['sketch.elf'], { cwd: tmpdir, timeoutMs: 10_000 });
    const row = (s.stdout.trim().split('\n')[1] || '').trim().split(/\s+/).map(Number);
    const flashBytes = Number.isFinite(row[0]) && Number.isFinite(row[1]) ? row[0] + row[1] : null;

    const hex = await fsp.readFile(path.join(tmpdir, 'sketch.hex'), 'utf8');
    if (!hex.startsWith(':') || !hex.trimEnd().endsWith(':00000001FF')) {
      return { ok: false, stderr: 'objcopy produced malformed Intel HEX — refusing to hand it to the simulator' };
    }
    return {
      ok: true,
      hex: hex.trimEnd() + '\n',
      stderr: scrub(c.stderr, tmpdir),          // warnings only (code === 0)
      flashBytes,
      fitsTarget: flashBytes !== null && flashBytes <= UNO_FLASH,
    };
  } finally {
    fsp.rm(tmpdir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── router ──────────────────────────────────────────────────────────────────

module.exports = function createCompileRouter({ resolveUserId, limits: over = {} } = {}) {
  const limits = { ...DEFAULT_LIMITS, ...over };
  const r = express.Router();
  const limiter = rateLimiter(limits.rate);

  r.post('/', limiter, async (req, res) => {
    try {
      const userId = await resolveUserId(req);
      if (!userId) { res.status(401).json({ ok: false, error: 'Sign in to compile firmware' }); return; }

      const source = req.body && req.body.source;
      if (typeof source !== 'string' || !source.trim()) {
        res.status(400).json({ ok: false, error: 'POST {source: "<sketch C++>"}' }); return;
      }
      if (Buffer.byteLength(source, 'utf8') > limits.source) {
        res.status(413).json({ ok: false, error: `source over ${Math.round(limits.source / 1024)} KB — trim the sketch` }); return;
      }      if (active >= limits.concurrent) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ ok: false, error: 'compiler busy — retry in a moment' }); return;
      }
      active++;
      try {
        await ensureCore();
      } catch (e) {
        active--;
        res.status(503).json({ ok: false, error: `compile toolchain unavailable: ${e.message}` });
        return;
      }
      try {
        const result = await compileSketch(source, limits);
        res.status(200).json(result);
      } finally {
        active--;
      }
    } catch (e) {
      console.error('[studio-compile] error:', e.message);
      res.status(500).json({ ok: false, error: 'compile failed: ' + e.message });
    }
  });

  return r;
};

module.exports.limits = DEFAULT_LIMITS;
module.exports.UNO_FLASH = UNO_FLASH;
module.exports.run = run;   // exported for tests (timeout/group-kill path)
// One build with no HTTP in front: the probe firmware's test compiles the real
// sketch through the same pipeline (studio/app/tests/probe-firmware.test.mts).
module.exports.buildSketch = async (source, limits = DEFAULT_LIMITS) => {
  await ensureCore();
  return compileSketch(source, limits);
};
