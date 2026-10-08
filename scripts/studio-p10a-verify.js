// P10a acceptance — LED/diode junction DC model + switch model (§4.2). The
// Run section solves LEDs through the Shockley junction with Newton–Raphson:
// a red LED behind 330 Ω reads a real device row (Forward ≈ 2.0 V, I ≈ 9 mA)
// with no fabricated warnings; a bare LED across the rail is flagged past its
// 30 mA absolute max with the honest number; a reversed LED is flagged, not
// silently "solved"; a button valued "closed" conducts like a jumper while one
// open at rest names itself in the failure instead of being guessed shut.
// Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const STUDIO = 'studio.zaplabs.me';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const PREFIX = `p10a-${Date.now()}`;
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: () => { try { return JSON.parse(b); } catch { return null; } } })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

/** "9.2121 mA" / "1.0111 A" / "1.2 µV" → base SI value. */
const siNum = (s) => {
  const m = s.trim().match(/^([-\d.]+)\s*(G|M|k|m|µ|u|n|p)?(V|A)$/);
  if (!m) return NaN;
  const mult = { G: 1e9, M: 1e6, k: 1e3, m: 1e-3, 'µ': 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 }[m[2] || ''] || 1;
  return parseFloat(m[1]) * mult;
};

// Shared rails: 5V supply + GND reference.
const supplier = { id: 'v1', type: 'generic', name: '5V Supply', value: '5V', x: 60, y: 60 };
const earthed = { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 220 };
const rails = {
  vcc: { id: 'vcc', name: 'VCC', connections: [{ componentId: 'v1', pinId: 'VCC' }] },
  gnd: { id: 'gnd', name: 'GND', connections: [{ componentId: 'g1', pinId: 'GND' }] },
};
const net = (id, name, conns) => ({ id, name, connections: conns });

/* 5V ── R1(330) ── MID ── LED(anode MID, cathode GND): I ≈ (5−2)/330 ≈ 9.1 mA */
const ledResistor = {
  components: [supplier, earthed,
    { id: 'r1', type: 'resistor', name: 'R1', value: '330', x: 160, y: 60 },
    { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'r1', pinId: 'Pin1' }] },
    net('mid', 'MID', [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }]),
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

/* LED straight across the rail — the honest >30 mA burn warning. */
const ledBare = {
  components: [supplier, earthed, { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'led1', pinId: 'Anode' }] },
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Cathode' }] },
  ],
  wires: [], texts: [],
};

/* LED reversed: anode to GND, cathode to the 5 V rail — flagged, not solved. */
const ledReversed = {
  ...ledBare,
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'led1', pinId: 'Cathode' }] },
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'led1', pinId: 'Anode' }] },
  ],
};

/* 5V ── R1(1k) ── MID ── Start Button ── GND — closed conducts, open floats. */
const switched = (value) => ({
  components: [supplier, earthed,
    { id: 'r1', type: 'resistor', name: 'R1', value: '1k', x: 160, y: 60 },
    { id: 'sw1', type: 'button', name: 'Start Button', value, x: 260, y: 160 }],
  nets: [
    { ...rails.vcc, connections: [...rails.vcc.connections, { componentId: 'r1', pinId: 'Pin1' }] },
    net('mid', 'MID', [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'sw1', pinId: 'Pin1' }]),
    { ...rails.gnd, connections: [...rails.gnd.connections, { componentId: 'sw1', pinId: 'Pin2' }] },
  ],
  wires: [], texts: [],
});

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
  const ledResId = await mk(`${PREFIX} led-res`, ledResistor);
  const ledBareId = await mk(`${PREFIX} led-bare`, ledBare);
  const ledRevId = await mk(`${PREFIX} led-rev`, ledReversed);
  const swClosedId = await mk(`${PREFIX} sw-closed`, switched('closed'));
  const swOpenId = await mk(`${PREFIX} sw-open`, switched(''));
  ok(!!ledResId && !!ledBareId && !!ledRevId && !!swClosedId && !!swOpenId, '5 harness boards created');
  if (!ledResId || !ledBareId || !ledRevId || !swClosedId || !swOpenId) process.exit(1);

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
  const runDc = async () => {
    await page.click('.sim-run-dc');
    await page.waitForSelector('.sim-results table, .sim-run-err', { timeout: 8000 });
  };
  const devCell = (n) => page.locator('.sim-results table:has(th:text-is("Device")) tr:has-text("D1") td.sim-num').nth(n).innerText();

  try {
    /* ── clean LED + 330 Ω: a real device row, KVL-consistent, no warnings ── */
    await openSim(ledResId);
    await runDc();
    const fwd = siNum(await devCell(0));
    const cur = siNum(await devCell(1));
    ok(!Number.isNaN(fwd) && Math.abs(fwd - 2.0) < 0.15, `D1 Forward ≈ 2.0 V red-die table (read ${fwd.toFixed(4)} V)`);
    ok(!Number.isNaN(cur) && Math.abs(cur - (5 - fwd) / 330) / ((5 - fwd) / 330) < 0.02,
      `D1 Current satisfies KVL with R1: I ≈ (5−Vf)/330 (read ${(cur * 1e3).toFixed(3)} mA)`);
    ok(cur > 0.005 && cur < 0.012, `D1 current is a sane LED drive, not a short (read ${(cur * 1e3).toFixed(3)} mA)`);
    ok((await page.locator('.sim-results .sim-warn').count()) === 0, 'a properly resistored LED fabricates no warnings');

    /* ── bare LED across the rail: flagged past 30 mA with the number ───── */
    await page.keyboard.press('Escape');
    await openSim(ledBareId);
    await runDc();
    const bareWarn = await page.locator('.sim-results .sim-warn').innerText();
    ok(/D1/.test(bareWarn) && /30 mA absolute max/.test(bareWarn) && /series resistor/.test(bareWarn),
      `bare LED warns overcurrent naming D1 (${bareWarn.trim().slice(0, 64)}…)`);
    const bareCur = siNum(await devCell(1));
    ok(!Number.isNaN(bareCur) && bareCur > 0.030, `warning carries the honest number: D1 conducts ${(bareCur * 1e3).toFixed(1)} mA > 30 mA`);

    /* ── reversed LED: flagged, never reported as conducting forward ────── */
    await page.keyboard.press('Escape');
    await openSim(ledRevId);
    await runDc();
    const revWarn = await page.locator('.sim-results .sim-warn').innerText();
    ok(/D1 is reverse-biased/.test(revWarn) && /5 V reverse/.test(revWarn),
      `reversed LED is flagged, not silently solved (${revWarn.trim().slice(0, 64)}…)`);
    const revFwd = siNum(await devCell(0));
    ok(revFwd <= -(5 - 0.05) + 1e-9, `reverse estimate is honest, unclamped: Forward reads ${revFwd.toFixed(4)} V (≈ −5 V)`);

    /* ── button closed: conducts like a jumper — V(MID) ≈ 0, I ≈ 5 mA ───── */
    await page.keyboard.press('Escape');
    await openSim(swClosedId);
    await runDc();
    const midClosed = siNum((await page.locator('.sim-results tr:has-text("MID") td.sim-num').first().innerText()));
    const v1Closed = siNum((await page.locator('.sim-results tr:has-text("V1") td.sim-num').first().innerText()));
    ok(Math.abs(midClosed) < 0.002, `closed button bridges MID to ground: V(MID) ≈ 0 (read ${(midClosed * 1e3).toFixed(3)} mV)`);
    ok(Math.abs(v1Closed - 5e-3) / 5e-3 < 0.01, `R1 carries the full drop: I(V1) ≈ 5 mA (read ${(v1Closed * 1e3).toFixed(3)} mA)`);

    /* ── button open at rest: the failure names the part, never guesses ── */
    await page.keyboard.press('Escape');
    await openSim(swOpenId);
    await runDc();
    const errText = await page.locator('.sim-run-err').innerText();
    ok(/Start Button/.test(errText) && /open at rest/.test(errText),
      `open-at-rest button names itself in the failure (${errText.trim().slice(0, 72)}…)`);
    ok((await page.locator('.sim-results').count()) === 0, 'no result rows invented for a floating node');

    await page.keyboard.press('Escape');
    ok(errors.length === 0, 'browser: zero console/page errors across the junction flows');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P10a harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
