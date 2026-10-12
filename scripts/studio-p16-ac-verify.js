// P16 §4.3 acceptance — AC small-signal sweep (Bode). The Simulation dialog's
// AC analysis is no longer a "ships later" chip: a Run AC sweep button drives a
// phasor MNA sweep of a probed net against a named sine source. The reference
// circuit is an RC low-pass (1k/1µF, fc = 159.15 Hz): the sweep must read the
// −3 dB corner at the calculated frequency within a fraction of a dB, the phase
// at the corner must sit near −45°, the DC-only-supply and missing-probe
// refusals must name what to fix, and no warnings are fabricated on a clean
// circuit. Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p16-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

/** Parse a cell that carries an SI unit: '158.50 Hz' → 158.5, '1.59 kHz'
 *  → 1590, '708.587 mV' → 0.708587, '-2.99 dB' → -2.99, '-44.9°' → -44.9. */
const num = (s) => {
  const m = String(s || '').match(/(-?[\d.]+)\s*(kHz|MHz|GHz|Hz|mV|µV|nV|V|dB|°)?/);
  if (!m) return NaN;
  const v = parseFloat(m[1]);
  const u = m[2] || '';
  return v * ({ kHz: 1e3, MHz: 1e6, GHz: 1e9, mV: 1e-3, µV: 1e-6, nV: 1e-9 }[u] || 1);
};

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b, json: () => { try { return JSON.parse(b); } catch { return null; } } })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

// 1V sine (1 kHz) ── R1(1k) ── OUT ── C1(1µF) ── GND  — an RC low-pass,
// fc = 1/(2π·1k·1µF) = 159.15 Hz
const SUPPLY = { id: 'v1', type: 'generic', name: 'AC Source', value: 'sine 1 1000', x: 60, y: 60 };
const GND = { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 };
const R1 = { id: 'r1', type: 'resistor', name: 'R1', value: '1k', x: 160, y: 60 };
const C1 = { id: 'c1', type: 'capacitor', name: 'C1', value: '1µF', x: 260, y: 60 };
const rcLowPass = {
  components: [SUPPLY, GND, R1, C1],
  nets: [
    { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
};

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  const mk = async (name, design) => {
    const r = await req('POST', '/api/studio/projects', { name, mode: 'manual', design }, cookie);
    return r.json()?.project?.id;
  };
  const rcId = await mk(`${PREFIX} rc-lowpass`, rcLowPass);
  ok(!!rcId, `RC low-pass board created (${(rcId || '').slice(0, 8)}…)`);
  // a board whose only supply is DC — the sweep must refuse it by name
  const dcId = await mk(`${PREFIX} dc-only`, {
    ...rcLowPass,
    components: [{ id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 }, GND, R1, C1],
  });
  ok(!!dcId, `DC-only board created (${(dcId || '').slice(0, 8)}…)`);
  // a board with a real DC supply — the DC regression check solves this one
  // (1k/1k divider → V(OUT) = 2.500 V, the reference the P9b harness uses)
  const dcSolveId = await mk(`${PREFIX} dc-solve`, {
    components: [{ id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 }, GND, R1, { id: 'r2', type: 'resistor', name: 'R2', value: '1k', x: 260, y: 60 }],
    nets: [
      { id: 'vin', name: 'VIN', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'out', name: 'OUT', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
    ],
    wires: [], texts: [],
  });
  ok(!!dcSolveId, `DC-solve board created (${(dcSolveId || '').slice(0, 8)}…)`);
  if (!rcId || !dcId || !dcSolveId) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const openSim = async (boardId) => {
    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-proj-menu', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    await page.click('.ws-proj-menu');
    await page.locator('.ovm-item:has-text("Simulation")').click();
    await page.waitForSelector('.dialog[aria-label="Simulation"] .sim-analysis', { timeout: 15000 });
  };

  try {
    /* ── the sweep runs: AC analysis → a real Run button, not "ships later" ─ */
    await openSim(rcId);
    await page.selectOption('.sim-analysis', 'AC');
    await sleep(120);
    ok((await page.locator('.sim-run-later').count()) === 0, 'analysis AC no longer shows a "ships later" chip');
    ok((await page.locator('.sim-run-ac').count()) === 1, 'AC analysis offers a Run AC sweep button');
    ok((await page.locator('.sim-ac-probe').count()) === 1, 'the probe-net picker is present');
    ok((await page.locator('.sim-ac-source').count()) === 1, 'the AC-source picker is present');
    ok((await page.locator('.sim-ac-start').count()) === 1 && (await page.locator('.sim-ac-stop').count()) === 1, 'start/stop frequency fields are present');

    /* ── the refusals fire before anything is picked (warn, don't invent) ── */
    await page.click('.sim-run-ac');
    await page.waitForSelector('.sim-run-err', { timeout: 5000 });
    ok(/probe/i.test(await page.locator('.sim-run-err').innerText()), 'running with no probe picked says to pick a net');

    /* ── the sweep: the RC corner at 159.15 Hz reads −3 dB and ≈−45° ──────── */
    await page.selectOption('.sim-ac-probe', 'out');
    await page.selectOption('.sim-ac-source', 'v1');
    await page.fill('.sim-ac-start', '1');
    await page.fill('.sim-ac-stop', '100k');
    await page.fill('.sim-ac-perdec', '50');
    await page.click('.sim-run-ac');
    await page.waitForSelector('.sim-results table', { timeout: 10000 });
    const head = await page.locator('.sim-ac-head').innerText();
    ok(/OUT/.test(head) && /U1/.test(head), `the results header names the probe and the source (${head.trim()})`);

    // find the row closest to the corner in log space and read its gain/phase
    const rows = await page.locator('.sim-results tbody tr').all();
    ok(rows.length > 10, `the sweep produced a table of points (${rows.length} rows)`);
    let best = null;
    let bestDist = Infinity;
    for (const row of rows) {
      const cells = await row.locator('td').allInnerTexts();
      const f = num(cells[0]);
      if (!Number.isFinite(f)) continue;
      const dist = Math.abs(Math.log10(f / 159.15));
      if (dist < bestDist) { bestDist = dist; best = { f, gain: num(cells[1]), phase: num(cells[2]), mag: num(cells[3]) }; }
    }
    ok(!!best && bestDist < 0.05, `a sweep point sits within a twentieth of a decade of fc=159.15 Hz (nearest ${best ? best.f.toFixed(1) + ' Hz' : 'none'})`);
    if (best) {
      ok(Number.isFinite(best.gain) && Math.abs(best.gain - (-3.0103)) < 0.35,
        `the corner reads ≈−3.01 dB within 0.35 dB (${best.gain.toFixed(2)} dB at ${best.f.toFixed(1)} Hz)`);
      ok(Number.isFinite(best.phase) && Math.abs(best.phase - (-45)) < 4,
        `the corner's phase is ≈−45° within 4° (${best.phase.toFixed(1)}° at ${best.f.toFixed(1)} Hz)`);
      // the probe amplitude at the corner = 1/√2 of the 1 V source
      ok(Number.isFinite(best.mag) && Math.abs(best.mag - 1 / Math.SQRT2) < 0.02,
        `|V(probe)| at the corner ≈ 0.707 V (read ${best.mag.toFixed(4)} V)`);
    }

    /* ── the low band is flat at 0 dB (a capacitor is an open at DC) ─────── */
    await page.fill('.sim-ac-start', '1');
    await page.fill('.sim-ac-stop', '10');
    await page.fill('.sim-ac-perdec', '20');
    await page.click('.sim-run-ac');
    await page.waitForSelector('.sim-results table', { timeout: 10000 });
    const lowRows = await page.locator('.sim-results tbody tr').all();
    const lowGains = [];
    for (const row of lowRows) {
      const cells = await row.locator('td').allInnerTexts();
      const f = num(cells[0]);
      // the grid can carry the source's own frequency (1 kHz) — well outside
      // the requested 1..10 Hz low band, so it is not a low-band point
      if (!Number.isFinite(f) || f > 20) continue;
      const g = num(cells[1]);
      if (Number.isFinite(g)) lowGains.push(g);
    }
    ok(lowGains.length > 0 && lowGains.every((g) => Math.abs(g) < 0.5),
      `the low band is flat within 0.5 dB of 0 dB (read ${lowGains.length} points, max |g| = ${Math.max(...lowGains.map(Math.abs)).toFixed(3)} dB)`);

    /* ── a clean board fabricates no warnings ────────────────────────────── */
    ok((await page.locator('.sim-warn').count()) === 0, 'a clean RC sweep fabricates no warnings');

    /* ── a DC-only supply is refused with the source's name ──────────────── */
    await page.keyboard.press('Escape');
    await openSim(dcId);
    await page.selectOption('.sim-analysis', 'AC');
    await page.selectOption('.sim-ac-probe', 'out');
    await page.selectOption('.sim-ac-source', 'v1');
    await page.click('.sim-run-ac');
    await page.waitForSelector('.sim-run-err', { timeout: 8000 });
    const err = await page.locator('.sim-run-err').innerText();
    ok(/U1/.test(err) || /V1/.test(err), `the refusal names the source (${err.trim().slice(0, 60)}…)`);
    ok(/sine/i.test(err), 'the refusal says what to set');

    /* ── DC and Transient still work (the AC addition regressed nothing) ─── */
    await page.keyboard.press('Escape');
    await openSim(dcSolveId);
    await page.selectOption('.sim-analysis', 'DC');
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table', { timeout: 8000 });
    const dcText = await page.locator('.sim-results').innerText();
    ok(/\bVIN\b/.test(dcText) && /\bGND\b/.test(dcText), 'the DC operating point still solves after the AC addition');
    const midCell = (await page.locator('.sim-results tr:has-text("OUT") td.sim-num').first().innerText()).trim();
    const midV = parseFloat(midCell);
    ok(/V$/.test(midCell) && Math.abs(midV - 2.5) / 2.5 < 0.01, `the DC divider still reads 2.500 V at OUT (${midCell})`);

    await page.selectOption('.sim-analysis', 'Transient');
    await page.waitForSelector('.sim-tran-stop', { timeout: 8000 }).catch(() => {});
    ok((await page.locator('.sim-run-tran').count()) === 1, 'the transient runner is still reachable');

    await page.keyboard.press('Escape');
  } catch (e) {
    console.log('  ✗ harness threw: ' + (e && e.message));
    fail++;
  } finally {
    await browser.close();
    for (const id of [rcId, dcId, dcSolveId]) if (id) await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
  }

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'} (${total - fail}/${total})`);
  if (errors.length) console.log('console/page errors:\n' + errors.join('\n'));
  process.exit(fail === 0 ? 0 : 1);
})();
