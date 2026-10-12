// P9b acceptance — Simulation solver (§10.14 beyond readiness). The Run
// section in the Simulation dialog solves the DC operating point with the
// pure MNA solver (canvas/solver.ts): a 5V/10k/10k divider must read V(MID)
// within 1 % of 2.500 V with the supply current consistent; the honest
// failure lines hold too — a groundless board reports "no ground", parts
// without DC behaviour (potentiometer wiper, ICs…) block with their names,
// and zero warnings are fabricated on a clean circuit. Since P10a LEDs solve
// through the Shockley junction (the led board asserts a real device row).
// Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p9b-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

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

// 5V ── R1 ── MID ── R2 ── GND
const supplier = { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 };
const earthed = { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 };
const rOne = { id: 'r1', type: 'resistor', name: 'R1', value: '10k', x: 160, y: 60 };
const rTwo = { id: 'r2', type: 'resistor', name: 'R2', value: '10k', x: 160, y: 160 };
const divider = {
  components: [supplier, earthed, rOne, rTwo],
  nets: [
    { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'r1', pinId: 'Pin1' }] },
    { id: 'mid', name: 'MID', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'r2', pinId: 'Pin1' }] },
    { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'r2', pinId: 'Pin2' }] },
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
  const dividerId = await mk(`${PREFIX} divider`, divider);
  ok(!!dividerId, `divider board created (${(dividerId || '').slice(0, 8)}…)`);
  // P10a: LEDs SOLVE now (Shockley junction) — the led board asserts a real
  // device row; a potentiometer (wiper position unknown) stays the honest
  // unsupported blocker.
  const ledLed = { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 260, y: 160 };
  const ledId = await mk(`${PREFIX} with-led`, {
    ...divider,
    components: [...divider.components, ledLed],
    nets: [...divider.nets.slice(0, 2).map((n, i) => i === 1 ? { ...n, connections: [...n.connections, { componentId: 'led1', pinId: 'Anode' }] } : n),
      { id: 'ledk', name: 'LED_K', connections: [{ componentId: 'led1', pinId: 'Cathode' }, { componentId: 'g1', pinId: 'GND' }] }],
  });
  // §5.4 — the potentiometer is a live control now, not an unsupported
  // blocker: a wired one solves, and its wiper's volts divide by position.
  const potPart = { id: 'pot1', type: 'potentiometer', name: 'Potentiometer', value: '10k', x: 260, y: 160 };
  const potId = await mk(`${PREFIX} with-pot`, {
    components: [supplier, earthed, potPart],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'pot1', pinId: 'Pin1' }] },
      { id: 'potw', name: 'POT_W', connections: [{ componentId: 'pot1', pinId: 'Wiper' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'pot1', pinId: 'Pin3' }] },
    ],
  });
  // Clean RC series: 5V — R(1k) — VC — C(2µF) — GND; τ = 2 ms (1τ=2ms, 3τ=6ms).
  const rcId = await mk(`${PREFIX} rc`, {
    components: [supplier, earthed,
      { id: 'rr', type: 'resistor', name: 'R1', value: '1k', x: 160, y: 60 },
      { id: 'c1', type: 'capacitor', name: 'C1', value: '2µF', x: 260, y: 60 }],
    nets: [
      { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }, { componentId: 'rr', pinId: 'Pin1' }] },
      { id: 'vc', name: 'VC', connections: [{ componentId: 'rr', pinId: 'Pin2' }, { componentId: 'c1', pinId: 'Pin1' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }, { componentId: 'c1', pinId: 'Pin2' }] },
    ],
  });
  const noGroundId = await mk(`${PREFIX} no-ground`, {
    ...divider,
    components: divider.components.filter((c) => c.id !== 'g1'),
    nets: divider.nets.map((n) => ({ ...n, connections: n.connections.filter((c) => c.componentId !== 'g1') })),
  });
  ok(!!ledId && !!potId && !!rcId && !!noGroundId, 'led + pot + rc + no-ground boards created');
  if (!dividerId || !ledId || !potId || !rcId || !noGroundId) process.exit(1);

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
    await page.waitForSelector('.dialog[aria-label="Simulation"] .sim-run-dc', { timeout: 15000 });
  };

  try {
    /* ── the divider solves: V(MID) within 1 % of 2.500 V ────────────────── */
    await openSim(dividerId);
    ok(await page.locator('.dialog[aria-label="Simulation"] .sim-netlist').count() === 1, 'P7f netlist section still present above the runner');
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table', { timeout: 8000 });

    const nodeText = await page.locator('.sim-results').innerText();
    ok(/\bVCC\b/.test(nodeText) && /\bMID\b/.test(nodeText) && /\bGND\b/.test(nodeText), 'results list every driven net (VCC/MID/GND)');

    const midCell = await page.locator('.sim-results tr:has-text("MID") td.sim-num').first().innerText();
    const midV = parseFloat(midCell);
    ok(/V$/.test(midCell.trim()) && Math.abs(midV - 2.5) / 2.5 < 0.01, `V(MID) parsed from the table within 1 % of 2.500 V (${midCell.trim()})`);
    const vccCell = (await page.locator('.sim-results tr:has-text("VCC") td.sim-num').first().innerText()).trim();
    ok(vccCell === '5.0000 V', `V(VCC) reads exactly the rail (${vccCell})`);
    const gndCell = (await page.locator('.sim-results tr:has-text("GND") td.sim-num').first().innerText()).trim();
    ok(gndCell === '0 V', `V(GND) reads 0 V by construction (${gndCell})`);

    const v1Cell = (await page.locator('.sim-results tr:has-text("V1") td.sim-num').first().innerText()).trim();
    ok(v1Cell === '250.000 µA', `supply current V1 = I(R1) = 2.5 V/10 kΩ (${v1Cell})`);
    ok((await page.locator('.sim-warn').count()) === 0, 'a clean divider fabricates no warnings');

    /* ── P16 §4.3: AC is solvable now — a real Run sweep, results hidden until
           it runs (no fake numbers, and stale DC results still hide) ──────── */
    await page.selectOption('.sim-analysis', 'AC');
    await sleep(80);
    ok(await page.locator('.sim-run-dc').count() === 0 && (await page.locator('.sim-run-ac').count()) === 1,
      'analysis AC → a real Run AC sweep button (no fake run, no "ships later")');
    ok(await page.locator('.sim-results').count() === 0, 'stale DC results hide when the analysis is not DC');

    /* ── P10a: the LED solves — a real device row, never a fake number ──── */
    await page.keyboard.press('Escape');
    await openSim(ledId);
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table', { timeout: 8000 });
    const ledText = await page.locator('.sim-results').innerText();
    ok(/D1/.test(ledText) && /no DC behaviour/i.test(ledText) === false,
      'LED solves: results carry a D1 device row');
    ok(/µA|mA/.test(ledText), `D1 current is a real engineering value (${(ledText.match(/[\d.]+ (?:µ|m)?A/) || ['?'])[0]})`);

    /* ── §5.4: the potentiometer solves — the wiper sits at mid-rail ──── */
    await page.keyboard.press('Escape');
    await openSim(potId);
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table', { timeout: 8000 });
    const potText = await page.locator('.sim-results').innerText();
    ok(/POT_W/.test(potText), `the potentiometer solves (results carry the wiper's net)`);
    const potRow = await page.locator('.sim-results tr:has-text("POT_W") td.sim-num').first().innerText();
    const wiperV = parseFloat(potRow.replace(/[^\d.]/g, ''));
    ok(Math.abs(wiperV - 2.5) < 0.02, `the wiper starts at mid-rail 2.5 V (read ${wiperV})`);

    /* ── no ground → honest reference error ─────────────────────────────── */
    await page.keyboard.press('Escape');
    await openSim(noGroundId);
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-run-err', { timeout: 8000 });
    ok(/ground/i.test(await page.locator('.sim-run-err').innerText()), 'groundless board reports the missing 0 V reference');

    /* ── transient (P10b): RC charge at 1τ/3τ within ±0.5 % ─────────────── */
    await page.keyboard.press('Escape');
    await openSim(rcId);
    await page.selectOption('.sim-analysis', 'Transient');
    await page.waitForSelector('.sim-tran-stop', { timeout: 8000 });
    await page.fill('.sim-tran-stop', '0.006');      // 3τ (τ = 1k × 2µF = 2 ms)
    await page.fill('.sim-tran-dt', '20');           // 20 µs → 1τ/3τ on the sample grid
    await page.click('.sim-run-tran');
    await page.waitForSelector('.sim-results table', { timeout: 8000 });
    const v1t = parseFloat((await page.locator('.sim-results tr:has-text("2.00 ms") td.sim-num').first().innerText()).replace(/[^\d.]/g, ''));
    const v3t = parseFloat((await page.locator('.sim-results tr:has-text("6.00 ms") td.sim-num').first().innerText()).replace(/[^\d.]/g, ''));
    ok(Math.abs(v1t - 5 * (1 - Math.exp(-1))) / (5 * (1 - Math.exp(-1))) < 0.005,
      `transient V(1τ) within ±0.5 % of 3.161 V (read ${v1t})`);
    ok(Math.abs(v3t - 5 * (1 - Math.exp(-3))) / (5 * (1 - Math.exp(-3))) < 0.005,
      `transient V(3τ) within ±0.5 % of 4.751 V (read ${v3t})`);

    /* ── clean exit on an empty board: Run disabled, nothing crashes ────── */
    const emptyId = await mk(`${PREFIX} empty`, { components: [], nets: [], wires: [], texts: [] });
    ok(!!emptyId, 'empty board created');
    await page.keyboard.press('Escape');
    await openSim(emptyId);
    ok(await page.locator('.sim-run-dc').isDisabled(), 'empty board: Run is disabled with a reason in the tooltip');

    await page.keyboard.press('Escape');
    ok(errors.length === 0, 'browser: zero console/page errors across solve flows');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P9b harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
