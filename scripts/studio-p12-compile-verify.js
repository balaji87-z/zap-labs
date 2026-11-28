// P12 acceptance — the server-side AVR compile service (§6/§14, locked
// decision #8). Drives POST /api/studio/compile through the REAL origin with
// a real studio session: auth gate, the pinned toolchain's honest output
// (valid Intel HEX inside the Uno budget, gcc stderr with no server paths),
// link-time honesty for missing setup/loop, rate + concurrency caps, and —
// because avr8js is what §6 actually feeds — the produced hex BOOTS in the
// ATmega328P simulator (setup() runs: DDRB gets LED_BUILTIN, Serial.begin
// writes UBRR0). Rate limiting notes: the route's limiter prefers the
// Authorization header over the ip, so the minute-window burn uses a per-run
// bogus header (isolated key — the limiter runs BEFORE auth, so those calls
// land 401s on their own bucket) while real compiles use cookie auth on the
// shared 12/min ip bucket; the server's limiter is in-memory, so restart
// zaplabs between back-to-back harness runs. No boards are created; nothing
// to clean up.
const http = require('http');
const fs = require('fs');
const path = require('path');

const { account, STUDIO, PORT } = require('./harness-auth');

const ROOT = path.join(__dirname, '..');
const { email: EMAIL, password: PASSWORD } = account();
const COOKIE = 'studio_session';
const RUN_KEY = `Bearer p12-${Date.now()}`;
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie, extraHeaders) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: PORT, path: p, method,
    headers: {
      'Content-Type': 'application/json', Host: STUDIO,
      ...(extraHeaders || {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
    },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: () => { try { return JSON.parse(b); } catch { return null; } } })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

const BLINK = `#include <Arduino.h>
void setup() { pinMode(LED_BUILTIN, OUTPUT); Serial.begin(9600); }
void loop() {
  digitalWrite(LED_BUILTIN, HIGH); delay(500);
  digitalWrite(LED_BUILTIN, LOW);  delay(500);
  Serial.println(millis());
}
`;

/** Minimal Intel HEX → Uint16Array program memory (records: LL AAAA TT [DD…] CC).
 *  avr8js's CPU takes WORDS: progMem[i] is an opcode; progBytes (the Intel
 *  HEX byte order) is derived from the same buffer, so bytes load little-endian. */
function hexToFlash(hex) {
  const raw = new Uint8Array(32768);            // ATmega328P: 32 KB = 16 K words
  for (const line of hex.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    if (!s.startsWith(':')) throw new Error('bad record start: ' + s.slice(0, 20));
    const bytes = [];
    for (let i = 1; i < s.length; i += 2) bytes.push(parseInt(s.slice(i, i + 2), 16));
    const [len, hi, lo, type] = bytes;
    if (bytes.length !== len + 5) throw new Error('record length mismatch');
    const sum = bytes.reduce((a, b) => a + b, 0) & 0xff;
    if (sum !== 0) throw new Error('checksum mismatch');
    if (type === 0) {
      const addr = (hi << 8) | lo;
      for (let i = 0; i < len; i++) raw[addr + i] = bytes[4 + i];
    } else if (type === 1) break;
  }
  return new Uint16Array(raw.buffer);
}

async function bootInSim(hex) {
  const pkgPath = path.join(ROOT, 'studio/app/node_modules/avr8js/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  // The ESM entry uses bundler-style extensionless imports Node can't load;
  // the CJS build ("main") runs fine under require().
  const { CPU, avrInstruction } = require(path.join(path.dirname(pkgPath), pkg.main));
  const cpu = new CPU(hexToFlash(hex));
  // This build's avrInstruction(cpu) is void — it advances cpu.pc and
  // cpu.cycles in place (NOT upstream's return-the-cycles API).
  // setup(): pinMode(LED_BUILTIN=PB5,OUTPUT) → DDRB(0x24) |= 0x20;
  // Serial.begin(9600) → UCSR0A gets U2X0 (double-speed), UBRR0L(0xC4)=207,
  // UCSR0B(0xC1) TX+RX enabled.
  let instr = 0;
  for (; instr < 500000 && cpu.cycles < 50_000_000; instr++) {
    avrInstruction(cpu);
    if ((cpu.data[0x24] & 0x20) && cpu.data[0xc4] === 103) break;
  }
  return {
    ddrb: cpu.data[0x24], ubrr0l: cpu.data[0xc4], ucsr0b: cpu.data[0xc1],
    pc: cpu.pc, cycles: cpu.cycles, instr,
  };
}

(async () => {
  /* ── auth gate: no session → 401, never a compile ─────────────────────── */
  const anon = await req('POST', '/api/studio/compile', { source: BLINK });
  ok(anon.status === 401 && anon.json()?.ok === false, `anonymous compile refused (${anon.status})`);

  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  /* ── real compile: valid HEX, Uno budget, honest warnings-only stderr ─── */
  const t0 = Date.now();
  const c1 = await req('POST', '/api/studio/compile', { source: BLINK }, cookie);
  const ms1 = Date.now() - t0;
  const j1 = c1.json();
  ok(c1.status === 200 && j1?.ok === true, `blink compiles (${c1.status}, ${ms1} ms)`);
  ok(typeof j1?.hex === 'string' && j1.hex.startsWith(':') && j1.hex.trimEnd().endsWith(':00000001FF'),
    'Intel HEX with a proper EOF record');
  ok(Number.isInteger(j1?.flashBytes) && j1.flashBytes > 0 && j1.flashBytes <= 32256,
    `flash ${j1?.flashBytes} B inside the 32,256 B Uno budget`);
  ok(j1?.fitsTarget === true, 'fitsTarget true for a real sketch');
  ok(!String(j1?.stderr || '').includes(ROOT) && !String(j1?.stderr || '').includes('zap-avr-'),
    'no server paths in the compile output');

  /* ── hex boots: setup() ran — LED pin set + UART configured ───────────── */
  const boot = await bootInSim(j1.hex);
  ok((boot.ddrb & 0x20) === 0x20, `simulated MCU: DDRB LED_BUILTIN bit set (DDRB=0x${boot.ddrb.toString(16)})`);
  ok(boot.ubrr0l === 207, `simulated MCU: Serial.begin(9600) wrote UBRR0L=207 — Arduino sets U2X0 double-speed (read ${boot.ubrr0l})`);
  ok((boot.ucsr0b & 0x08) === 0x08, `simulated MCU: TX enabled in UCSR0B (0x${boot.ucsr0b.toString(16)})`);

  /* ── honest gcc failure: names the symbol, leaks no paths ─────────────── */
  const bad = await req('POST', '/api/studio/compile', { source: '#include <Arduino.h>\nvoid setup() { nope(); }\n' }, cookie);
  const jb = bad.json();
  ok(bad.status === 200 && jb?.ok === false && /error:/.test(jb?.stderr || '') && /nope/.test(jb?.stderr || ''),
    'gcc error surfaces as ok:false with the real diagnostic');
  ok(jb?.hex === undefined, 'no hex fabricated when compilation fails');
  ok(!String(jb?.stderr || '').includes(ROOT), 'no repo path leaks in the error');

  /* ── caps: body validation + concurrency ──────────────────────────────── */
  ok((await req('POST', '/api/studio/compile', {}, cookie)).status === 400, 'empty source → 400');
  const big = await req('POST', '/api/studio/compile', { source: '// x\n'.repeat(4000) }, cookie);
  ok(big.status === 413, `oversize source → 413 (${big.status})`);
  // Pre-warm the auth connection pool: the studio session validates via an
  // outbound fetch, and establishing FRESH TLS (~110 ms) is slower than a
  // whole compile (~105 ms) — without warm sockets the three auths straggle
  // past the compile window and the cap never sees overlap (root-caused via
  // server logs). A burst of cheap authed calls (isolated rate-limit key,
  // body rejected after auth) opens the pooled sockets the real burst reuses.
  await Promise.all(Array.from({ length: 5 }, (_, i) =>
    req('POST', '/api/studio/compile', {}, cookie, { Authorization: `Bearer p12-prime-${Date.now()}-${i}` })));
  const par = await Promise.all([
    req('POST', '/api/studio/compile', { source: BLINK }, cookie),
    req('POST', '/api/studio/compile', { source: BLINK }, cookie),
    req('POST', '/api/studio/compile', { source: BLINK }, cookie),
  ]);
  const parStatuses = par.map((r) => r.status);
  ok(parStatuses.includes(429) && parStatuses.filter((s) => s === 200).length <= 2,
    `concurrency cap holds under 3 parallel builds (${parStatuses})`);

  /* ── rate limit: 13th keyed call in the window → 429 ────────────────── */
  // Burn on a per-run Authorization key (the limiter runs BEFORE auth, so
  // these land 401s on the isolated bucket — the shared ip bucket used by the
  // cookie-authed calls above stays untouched).
  let last = null;
  for (let i = 0; i < 13; i++) last = await req('POST', '/api/studio/compile', { source: BLINK }, cookie, { Authorization: RUN_KEY });
  ok(last.status === 429 && /slow down/i.test(last.json()?.error || ''),
    `13th compile on one key → 429 (${last.status})`);;

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
