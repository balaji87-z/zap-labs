// P5c-2 acceptance — editor parity: symbol rendering + wire bending.
// Browser: the editor canvas draws shared-core symbols (paths + pin dots),
// nets as pin-routed rounded paths with junctions, wires as spline strands
// that can be selected, bent (drag handle), extended (double-click inserts a
// bend) and trimmed (Alt-click deletes one) — every edit persisted to the
// API. Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const DEMO = { email: 'kavinchris007@gmail.com', password: 'Cyberr@40' };
const PREFIX = 'P5c2 ';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(150);
  }
  return last;
};
const apiReq = (cookie, method, path, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers: { Host: 'studio.zaplabs.me', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } },
    (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b, setCookie: res.headers['set-cookie'] || [] })); });
  r.on('error', reject);
  r.setTimeout(20000, () => r.destroy(new Error('apiReq timeout')));
  r.end(body ? JSON.stringify(body) : undefined);
});

// Horizontal first segment at y=500 → easy screen-coord math via the CTM.
const DESIGN = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 220, y: 260, rotation: 0 },
    { id: 'c2', type: 'led', name: 'D1', x: 460, y: 300, rotation: 0 },
    { id: 'c3', type: 'resistor', name: 'R1', x: 340, y: 380, rotation: 0, value: '330Ω' },
  ],
  nets: [
    { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1', pinId: '3V3' }, { componentId: 'c2', pinId: 'Anode' }, { componentId: 'c3', pinId: 'Pin1' }] },
    { id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c3', pinId: 'Pin2' }] },
  ],
  wires: [{ id: 'w1', points: [300, 500, 500, 500, 500, 620] }],
};

async function main() {
  const signin = await apiReq(null, 'POST', '/api/studio/auth/signin', { email: DEMO.email, password: DEMO.password, remember: true });
  const cookie = (signin.setCookie.find((c) => c.startsWith('studio_session=')) || '').split(';')[0];
  check('signin → cookie', signin.status === 200 && cookie.length > 10, `status=${signin.status}`);
  if (cookie.length < 10) throw new Error('no session');

  const pre = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
  for (const p of (pre.projects || []).filter((x) => x.name.startsWith(PREFIX))) {
    await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
  }

  const cr = await apiReq(cookie, 'POST', '/api/studio/projects', { name: `${PREFIX}Parity board`, mode: 'manual', design: DESIGN });
  const id = JSON.parse(cr.body).project.id;
  check('seeded parity board', !!id);

  let browser;
  try {
    browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1'] });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addCookies([{ name: 'studio_session', value: cookie.split('=')[1], domain: 'studio.zaplabs.me', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const pg = await ctx.newPage();
    const errors = [];
    pg.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

    await pg.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
    await until(() => pg.evaluate(() => !!document.querySelector('.stage-svg .c-sym')), 30000);
    // Let fit() + autosave animations settle: the world→screen CTM must be
    // identical across two polls before pointer math is trustworthy.
    await until(async () => {
      const a = await pg.evaluate(() => {
        const m = document.querySelector('.stage-svg > g').getScreenCTM();
        return [m.a, m.d, m.e, m.f].map((v) => Math.round(v * 100)).join(',');
      });
      await sleep(180);
      const b = await pg.evaluate(() => {
        const m = document.querySelector('.stage-svg > g').getScreenCTM();
        return [m.a, m.d, m.e, m.f].map((v) => Math.round(v * 100)).join(',');
      });
      return a === b ? a : null;
    }, 10000);

    const drawn = await pg.evaluate(() => ({
      syms: document.querySelectorAll('.c-sym').length,
      fills: document.querySelectorAll('.c-sym-fill').length,
      pins: document.querySelectorAll('.c-pin').length,
      netPaths: [...document.querySelectorAll('.c-net')].map((n) => ({ tag: n.tagName, d: n.getAttribute('d') || '' })),
      junctions: document.querySelectorAll('.c-junction').length,
      wireD: (document.querySelector('.c-wire') || {}).getAttribute ? document.querySelector('.c-wire').getAttribute('d') : '',
      refs: [...document.querySelectorAll('.c-part-ref')].map((t) => t.textContent).join(','),
    }));
    check('editor: symbols render as vectors with pins', drawn.syms >= 7 && drawn.fills >= 1 && drawn.pins >= 6,
      `syms=${drawn.syms} fills=${drawn.fills} pins=${drawn.pins}`);
    check('editor: nets are routed pin-to-pin paths + junction dots',
      drawn.netPaths.length >= 2 && drawn.netPaths.every((n) => n.tag === 'path' && n.d.includes('Q')) && drawn.junctions >= 1,
      `nets=${drawn.netPaths.length} junctions=${drawn.junctions}`);
    check('editor: refdes labels (R1/D1/U1)', /R1/.test(drawn.refs) && /D1/.test(drawn.refs) && /U1/.test(drawn.refs), drawn.refs);
    const wD = drawn.wireD || '';
    // The wire is a Catmull-Rom spline strand (c909c81): anchored at both
    // original points, sampled into many L segments between them.
    check('editor: wire renders as a spline strand',
      /^M300,500 L/.test(wD) && (wD.match(/L/g) || []).length >= 8 && wD.endsWith('500,620'),
      `${(wD.match(/L/g) || []).length} segs · ${wD.slice(0, 44)}…${wD.slice(-10)}`);

    // helper: world → screen coords using the live CTM of the canvas <g>
    const worldToScreen = (wx, wy) => pg.evaluate(([x, y]) => {
      const g = document.querySelector('.stage-svg > g');
      const m = g.getScreenCTM();
      const p = new DOMPoint(x, y).matrixTransform(m);
      return { x: p.x, y: p.y };
    }, [wx, wy]);

    // select the wire (click the first segment midpoint — world 400,500);
    // retry with fresh coordinates if the pointer math raced a relayout.
    let selected = null;
    for (let attempt = 0; attempt < 3 && !selected; attempt++) {
      const ptc = await worldToScreen(400, 500);
      await pg.mouse.click(ptc.x, ptc.y);
      selected = await until(() => pg.evaluate(() => ({
        sel: !!document.querySelector('.c-wire-group.sel'),
        bends: document.querySelectorAll('.c-bend').length,
      })), 4000);
      if (selected && !selected.sel) selected = null;
    }
    check('wire: click selects it and shows bend handles', !!selected && selected.sel && selected.bends === 3,
      selected ? `handles=${selected.bends}` : 'not selected');

    // drag the middle bend (world 500,500 → 560,540; snap 10 → exact)
    let pt = await worldToScreen(500, 500);
    await pg.mouse.move(pt.x, pt.y);
    await pg.mouse.down();
    pt = await worldToScreen(560, 540);
    await pg.mouse.move(pt.x, pt.y, { steps: 8 });
    await pg.mouse.up();
    const persisted = await until(async () => {
      const r = await apiReq(cookie, 'GET', `/api/studio/projects/${id}`);
      const pts = ((JSON.parse(r.body || '{}').project || {}).design || {}).wires?.[0]?.points || [];
      return pts.length === 6 && pts[2] === 560 && pts[3] === 540 ? pts : null;
    }, 10000);
    check('wire: dragging a bend moves it (grid-snapped) and persists', !!persisted, persisted ? persisted.join(',') : 'no persist');

    // double-click the (new) first segment to insert a bend: segment 300,500 → 560,540; dbl at ~world 430,520
    pt = await worldToScreen(430, 519);
    await pg.mouse.dblclick(pt.x, pt.y);
    const grown = await until(async () => {
      const r = await apiReq(cookie, 'GET', `/api/studio/projects/${id}`);
      const pts = ((JSON.parse(r.body || '{}').project || {}).design || {}).wires?.[0]?.points || [];
      return pts.length === 8 ? pts : null;
    }, 10000);
    check('wire: double-click inserts a bend (persists 8 coords)', !!grown, grown ? grown.join(',') : 'no insert');

    // alt-click the first bend handle to remove it
    const bends = await pg.evaluate(() => {
      const c = document.querySelector('.c-bend');
      const r = c.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await pg.keyboard.down('Alt');
    await pg.mouse.click(bends.x, bends.y);
    await pg.keyboard.up('Alt');
    const trimmed = await until(async () => {
      const r = await apiReq(cookie, 'GET', `/api/studio/projects/${id}`);
      const pts = ((JSON.parse(r.body || '{}').project || {}).design || {}).wires?.[0]?.points || [];
      return pts.length === 6 ? pts : null;
    }, 10000);
    check('wire: Alt-click removes a bend (back to 6 coords)', !!trimmed, trimmed ? trimmed.join(',') : 'no trim');

    // Escape clears the wire selection
    await pg.keyboard.press('Escape');
    await sleep(250);
    const escClear = await pg.evaluate(() => !document.querySelector('.c-wire-group.sel') && document.querySelectorAll('.c-bend').length === 0);
    check('wire: Escape clears selection + handles', escClear);

    check('editor: zero page/console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    const all = JSON.parse((await apiReq(cookie, 'GET', '/api/studio/projects')).body || '{}');
    const mine = (all.projects || []).filter((x) => x.name.startsWith(PREFIX));
    let n = 0;
    for (const p of mine) {
      const d = await apiReq(cookie, 'DELETE', `/api/studio/projects/${p.id}`);
      if (d.status === 200 || d.status === 204) n++;
    }
    check('cleanup: harness boards deleted', n === mine.length && mine.length >= 1, `${n}/${mine.length}`);
    if (browser) await browser.close();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.filter((r) => r.ok).length}/${results.length})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
