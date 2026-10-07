// P4b acceptance — interactive canvas (spec §10.3/§9.4/§10.9/§10.16/§10.20).
// Structure (role=application + instructions + live summary), tool pill
// (7 tools incl. Pan, Esc→Select, active accent bar), zoom (wheel/buttons/keys 0+1,
// status-chip parity), pan (space+drag), selection (click/Shift/directional
// marquee), relative snapping (green guides + copper diamond + persistence),
// wire/place/comment mutations (persist via PATCH), §10.9 context menus
// (empty-canvas AI prompts → agent dock scaffold; part AI + Lock/Duplicate),
// measure, cross-probe event, read-only below the editing minimum, quiet
// motion. Cleanup scoped to "P4b Canvas" boards (never the user's).
const fs = require('fs');
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const env = {};
for (const line of fs.readFileSync('/var/labsstorage/home/Kavinharish/zap-labs/.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const BASE = 'http://studio.zaplabs.me:3000';
const OUT = '/tmp/opencode/p4b';
const BOARD = `P4b Canvas ${Date.now()}`;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // P5a: sign in through the studio's OWN auth route (server-side grant
  // against the dedicated project) and lift the host-only studio_session cookie.
  const rawReq0 = (method, path, body, cookie) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { Host: 'studio.zaplabs.me', 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = 'studio_session=' + cookie;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers }, (res) => {
      const sc = (res.headers['set-cookie'] || []).find((s) => s.startsWith('studio_session='));
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(buf); } catch { /* not json */ }
        resolve({ status: res.statusCode, json: j, cookie: sc ? sc.split(';')[0].split('=')[1] : null });
      });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const signin0 = await rawReq0('POST', '/api/studio/auth/signin', { email: 'kavinchris007@gmail.com', password: 'Cyberr@40' });
  if (!signin0.cookie) throw new Error('login failed');
  const cookieVal = signin0.cookie;
  const me0 = await rawReq0('GET', '/api/studio/auth/me', null, cookieVal);
  const userId = me0.json.user && me0.json.user.id;

  // /etc/hosts lost the studio entry — map the host in Chromium's resolver,
  // and talk to the API from Node with a Host-header request to 127.0.0.1
  // (Playwright's ctx.request resolves via system DNS and cannot see it).
  const rawReq = (method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: 'studio.zaplabs.me', Cookie: 'studio_session=' + cookieVal, 'Content-Type': 'application/json' };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(buf); } catch { /* not json */ }
        resolve({ status: () => res.statusCode, json: async () => j, body: () => buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  const client = {
    post: (url, o = {}) => rawReq('POST', url.replace(BASE, ''), o.data),
    delete: (url, o = {}) => rawReq('DELETE', url.replace(BASE, ''), o.data),
    patch: (url, o = {}) => rawReq('PATCH', url.replace(BASE, ''), o.data),
    get: (url, o = {}) => rawReq('GET', url.replace(BASE, ''), o.data),
  };

  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'],
  });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{
    name: 'studio_session', value: cookieVal, domain: 'studio.zaplabs.me',
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  const wire = (p) => {
    p.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
    p.on('response', (r) => {
      if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    return p;
  };
  const page = wire(await ctx.newPage());
  await page.addInitScript(() => {
    window.__xp = [];
    window.addEventListener('zs:crossprobe', (e) => window.__xp.push(e.detail && e.detail.id));
  });
  const getDesign = (bid) => page.evaluate(async (id) => {
    const r = await fetch(`/api/studio/projects/${id}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    return (d.project && d.project.design) || {};
  }, bid);
  const live = () => page.evaluate(() => (document.querySelector('.stage p[aria-live]') || {}).textContent || '');
  const bbox = (sel, i = 0) => page.locator(sel).nth(i).boundingBox();
  const waitChip = async (re) => {
    for (let n = 0; n < 40; n++) {
      const t = (await page.textContent('.chip-save').catch(() => '')) || '';
      if (re.test(t)) return t;
      await sleep(150);
    }
    return (await page.textContent('.chip-save').catch(() => '')) || '';
  };
  const waitDesign = async (bid, fn) => {
    for (let n = 0; n < 40; n++) {
      const d = await getDesign(bid);
      if (fn(d)) return d;
      await sleep(150);
    }
    return getDesign(bid);
  };

  /* ── 0. deterministic frame prefs ─────────────────────────────────────── */
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.evaluate(({ uid }) => {
    localStorage.setItem(`zs-app-frame:${uid}`, JSON.stringify({
      leftW: 360, rightW: 320, leftRail: false, rightRail: false,
      focus: false, grid: true, snap: true,
    }));
    localStorage.setItem('zs-theme', 'day');
  }, { uid: userId });

  /* ── 1. seed a board with parts + nets via API ────────────────────────── */
  const seedResp = await client.post(`${BASE}/api/studio/projects`, {
    data: {
      name: BOARD, description: 'P4b canvas checks', mode: 'manual',
      design: {
        components: [
          { id: 'c1', type: 'resistor', name: 'Resistor', x: 200, y: 200, rotation: 0 },
          { id: 'c2', type: 'esp32', name: 'ESP32 Dev Board', x: 400, y: 200, rotation: 0 },
          { id: 'c3', type: 'led', name: 'LED', x: 400, y: 360, rotation: 0 },
        ],
        nets: [
          { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1' }, { componentId: 'c2' }] },
          { id: 'n2', name: 'SIG', connections: [{ componentId: 'c2' }, { componentId: 'c3' }] },
        ],
      },
    },
    maxRedirects: 0,
  });
  const seedBody = await seedResp.json().catch(() => ({}));
  const id = seedBody.project && seedBody.project.id;
  check('seed board via API (3 parts, 2 nets)', (seedResp.status() === 201 || seedResp.status() === 200) && !!id, `${seedResp.status()} ${id || ''}`);

  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.stage', { timeout: 10000 });
  await page.waitForTimeout(700);   // rAF fit

  /* ── 2. structure: role=application, instructions, live summary ───────── */
  const struct = await page.evaluate(() => {
    const svg = document.querySelector('.stage-svg');
    // aria-describedby is an IDREF list (P8b added ws-canvas-summary to it) —
    // resolve every id it names, not the raw attribute as one id.
    const ids = ((svg && svg.getAttribute('aria-describedby')) || '').split(/\s+/).filter(Boolean);
    const help = ids.map((i) => document.getElementById(i)).filter(Boolean);
    return {
      role: svg && svg.getAttribute('role'),
      helpLen: help.map((el) => ((el.textContent || '').trim())).filter(Boolean).join(' ').length,
      live: (document.querySelector('.stage p[aria-live]') || {}).textContent || '',
    };
  });
  check('canvas is role=application with a describedby instructions block',
    struct.role === 'application' && struct.helpLen > 80, `role=${struct.role} help=${struct.helpLen}ch`);
  check('live region summarises parts/nets/selection',
    /3 parts/.test(struct.live) && /2 nets/.test(struct.live) && /nothing selected/.test(struct.live), struct.live);

  /* ── 3. tool pill (§10.3) ─────────────────────────────────────────────── */
  const tools = await page.evaluate(() => [...document.querySelectorAll('.tool-btn')].map((b) => ({
    label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'),
    title: b.getAttribute('title'),
  })));
  const want = ['Select — V', 'Pan — H', 'Wire — W', 'Place part — P', 'Comment — C', 'Measure — M', 'Text — T'];
  check('tool pill: 7 tools with shortcut labels, Select active',
    tools.length === 7 && want.every((w, i) => tools[i].label === w) && tools[0].pressed === 'true',
    tools.map((t) => t.label).join(' | '));
  const bar = await page.evaluate(() => {
    const b = document.querySelector('.tool-btn.active');
    const cs = b && getComputedStyle(b, '::before');
    return { bg: b && getComputedStyle(b).backgroundColor, barW: cs && cs.width, barBg: cs && cs.backgroundColor };
  });
  check('active tool = soft accent bg + 2px accent bar (§9.3)',
    /color-mix|rgba/.test(bar.bg || '') && bar.barW === '2px', `bg=${bar.bg} bar=${bar.barW}`);

  /* ── 4. tool keys + Esc → Select ──────────────────────────────────────── */
  await page.mouse.move(700, 450);
  await page.keyboard.press('w');
  await sleep(80);
  const afterW = await page.evaluate(() => document.querySelector('.tool-btn[aria-label^="Wire"]')?.getAttribute('aria-pressed'));
  await page.keyboard.press('Escape');
  await sleep(80);
  const afterEsc = await page.evaluate(() => document.querySelector('.tool-btn[aria-label^="Select"]')?.getAttribute('aria-pressed'));
  check('W picks Wire; Escape returns to Select', afterW === 'true' && afterEsc === 'true', `w=${afterW} esc=${afterEsc}`);

  /* ── 5. zoom control parity + quiet motion ────────────────────────────── */
  const zoomUI = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('.zoom-ctl button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()),
    pct: (document.querySelector('.zoom-pct') || {}).textContent,
    chip: [...document.querySelectorAll('.statusbar .chip')].map((c) => c.textContent).find((t) => /\d+%/.test(t)),
    trans: (() => {
      const cs = getComputedStyle(document.querySelector('.tool-btn'));
      return { prop: cs.transitionProperty, dur: cs.transitionDuration };
    })(),
  }));
  check('zoom control: out, %, in, Fit, Real size 1:1',
    zoomUI.labels.length === 5 && zoomUI.labels[0] === 'Zoom out' && /\d+%/.test(zoomUI.labels[1])
    && zoomUI.labels[2] === 'Zoom in' && zoomUI.labels[3] === 'Fit board'
    && zoomUI.labels[4] === 'Real size, 1:1',
    zoomUI.labels.join(' | '));
  check('status-bar zoom % mirrors the canvas zoom',
    /\d+%/.test(zoomUI.pct) && zoomUI.pct === zoomUI.chip, `${zoomUI.pct} vs ${zoomUI.chip}`);
  const durs = zoomUI.trans.dur.split(', ').map((d) => parseFloat(d));
  const props = zoomUI.trans.prop.split(', ');
  check('quiet motion: tool hover transitions color-only ≤ 240ms',
    durs.every((d) => d <= 0.24) && props.every((p) => ['background-color', 'color', 'opacity', 'transform'].includes(p)),
    `${zoomUI.trans.prop} ${zoomUI.trans.dur}`);

  /* ── 6. stats float + no empty hint (board has content) ──────────────── */
  const stats = await page.evaluate(() => ({
    stats: (document.querySelector('.ws-stats') || {}).textContent || '',
    hint: !!document.querySelector('.stage-hint'),
    float: !!document.querySelector('.ws-stats-float'),
  }));
  check('stats float shows parts/nets/rev; no blank-sheet hint on a full board',
    /3 parts/.test(stats.stats) && /2 nets/.test(stats.stats) && /rev 1/.test(stats.stats)
    && stats.float && !stats.hint, `${stats.stats}`);

  /* ── 7. object + net rendering with accessible names ──────────────────── */
  const objs = await page.evaluate(() => ({
    partLabels: [...document.querySelectorAll('.c-part')].map((g) => g.getAttribute('aria-label')),
    netGroups: [...document.querySelectorAll('.c-net-group')].map((g) => g.getAttribute('aria-label')),
    netLines: document.querySelectorAll('.c-net').length,
  }));
  check('parts carry accessible names (R1/U1/D1) and nets their titles',
    objs.partLabels.length === 3 && objs.partLabels[0].startsWith('R1, Resistor')
    && objs.partLabels[1].startsWith('U1, ESP32') && objs.partLabels[2].startsWith('D1, LED')
    && objs.netGroups.join('|') === 'Net VCC|Net SIG' && objs.netLines === 2,
    `${objs.partLabels.join(' / ')} || ${objs.netGroups.join(',')}`);

  /* ── 8. status-bar coords track the pointer in world mm ───────────────── */
  await page.mouse.move(500, 600);
  await sleep(120);
  const coords = (await page.textContent('.ws-coords')) || '';
  check('status bar tracks pointer coords in world mm', coords !== '0.0, 0.0' && /\d/.test(coords), coords);

  /* ── 9. click select + Shift add + clear; cross-probe event ───────────── */
  const stage = await bbox('.stage');
  const EMPTY = { x: stage.x + 25, y: stage.y + 25 };   // top-left corner of the canvas, clear of parts/palette
  const b1 = await bbox('.c-part');
  await page.mouse.click(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await sleep(150);
  const sel1 = await page.evaluate(() => ({
    selCount: document.querySelectorAll('.c-part.sel').length,
    handles: document.querySelectorAll('.c-part.sel .c-handle').length,
    live: (document.querySelector('.stage p[aria-live]') || {}).textContent || '',
    xp: window.__xp.slice(),
  }));
  check('click selects a part: .sel + 4 handles + live summary names it',
    sel1.selCount === 1 && sel1.handles === 4 && /1 selected: R1/.test(sel1.live),
    `${sel1.selCount} sel, ${sel1.handles} handles, "${sel1.live}"`);
  check('selection dispatches the cross-probe event (§9.5 scaffold)',
    sel1.xp.includes('c1'), JSON.stringify(sel1.xp));
  const b3 = await bbox('.c-part', 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(b3.x + b3.width / 2, b3.y + b3.height / 2);
  await page.keyboard.up('Shift');
  await sleep(150);
  const sel2 = await live();
  check('Shift-click adds to the selection', /2 selected/.test(sel2) && /R1/.test(sel2) && /D1/.test(sel2), sel2);
  await page.mouse.click(EMPTY.x, EMPTY.y);   // empty canvas
  await sleep(150);
  const sel3 = await page.evaluate(() => document.querySelectorAll('.c-part.sel').length);
  check('click on empty canvas clears the selection', sel3 === 0, `${sel3} selected`);

  /* ── 10. directional marquee: right = window, left = crossing (§9.4) ──── */
  const b2 = await bbox('.c-part', 1);
  const winStart = { x: Math.min(b1.x, b2.x) - 30, y: Math.min(b1.y, b2.y) - 30 };
  const winEnd = { x: Math.max(b1.x + b1.width, b2.x + b2.width) + 30, y: Math.max(b1.y + b1.height, b2.y + b2.height) + 30 };
  await page.mouse.move(winStart.x, winStart.y);
  await page.mouse.down();
  await page.mouse.move(winEnd.x, winEnd.y, { steps: 8 });
  const marqMid = await page.evaluate(() => ({
    n: document.querySelectorAll('.c-marquee').length,
    crossing: document.querySelector('.c-marquee') ? document.querySelector('.c-marquee').classList.contains('crossing') : null,
  }));
  await page.mouse.up();
  await sleep(150);
  const winSel = await live();
  check('rightward marquee = window mode (fully-inside) selects both parts',
    marqMid.n === 1 && marqMid.crossing === false && /2 selected/.test(winSel), `${winSel} | marquee=${JSON.stringify(marqMid)}`);
  await page.mouse.click(EMPTY.x, EMPTY.y);
  await sleep(120);
  const crossStart = { x: b2.x + b2.width + 25, y: b2.y + b2.height / 2 };
  const crossEnd = { x: b2.x + 8, y: b2.y + b2.height / 2 + 4 };
  await page.mouse.move(crossStart.x, crossStart.y);
  await page.mouse.down();
  await page.mouse.move(crossEnd.x, crossEnd.y, { steps: 8 });
  const marqMid2 = await page.evaluate(() => ({
    crossing: document.querySelector('.c-marquee') ? document.querySelector('.c-marquee').classList.contains('crossing') : null,
  }));
  await page.mouse.up();
  await sleep(150);
  const crossSel = await live();
  check('leftward marquee = crossing mode (partial overlap counts) + dashed style',
    marqMid2.crossing === true && /1 selected/.test(crossSel) && /U1/.test(crossSel), `${crossSel} crossing=${marqMid2.crossing}`);
  await page.mouse.click(EMPTY.x, EMPTY.y);
  await sleep(120);

  /* ── 11. move + relative snapping: green guides, diamond, persistence ─── */
  const kb = (b2.x - b1.x) / 200;   // px per world unit from the two centers
  const tgt = { x: b1.x + b1.width / 2 + (150 - 200) * kb, y: b1.y + b1.height / 2 + (220 - 200) * kb };
  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await page.mouse.down();
  await page.mouse.move(b1.x + b1.width / 2 - 30, b1.y + b1.height / 2 + 10, { steps: 3 });
  await page.mouse.move(tgt.x, tgt.y, { steps: 8 });
  const snapMid = await page.evaluate(() => ({
    guides: document.querySelectorAll('.c-guide').length,
    diamond: document.querySelectorAll('.c-diamond').length,
  }));
  await page.mouse.up();
  const chip = await waitChip(/Saved/);
  const d1 = await waitDesign(id, (d) => {
    const c = (d.components || []).find((x) => x.id === 'c1');
    return c && Math.abs(c.y - 222) < 0.5;
  });
  const c1after = (d1.components || []).find((x) => x.id === 'c1') || {};
  check('drag shows green alignment guides + copper snap diamond (§9.4)',
    snapMid.guides >= 1 && snapMid.diamond >= 1, JSON.stringify(snapMid));
  check('relative snap lands c1 on c2’s edge (y 222, x grid 150) and saves',
    Math.abs(c1after.y - 222) < 0.5 && Math.abs(c1after.x - 150) < 0.5 && /Saved/.test(chip),
    `c1=(${c1after.x},${c1after.y}) chip="${chip}"`);
  await page.screenshot({ path: `${OUT}/v-01-after-move.png` });

  /* ── 12. zoom: wheel, buttons, keys 0 + 1 ─────────────────────────────── */
  await page.mouse.move(700, 500);
  const z0 = (await page.textContent('.zoom-pct')) || '';
  await page.mouse.wheel(0, -240);
  await sleep(200);
  const z1 = (await page.textContent('.zoom-pct')) || '';
  await page.click('.zoom-btn[aria-label="Zoom in"]');
  await sleep(200);
  const z2 = (await page.textContent('.zoom-pct')) || '';
  check('wheel + Zoom-in buttons change the live zoom %',
    z0 !== z1 && parseInt(z2, 10) > parseInt(z1, 10), `${z0} → ${z1} → ${z2}`);
  await page.keyboard.press('0');
  await sleep(200);
  const zFit = (await page.textContent('.zoom-pct')) || '';
  await page.keyboard.press('1');
  await sleep(200);
  const z100 = await page.evaluate(() => ({
    pct: (document.querySelector('.zoom-pct') || {}).textContent,
    chip: [...document.querySelectorAll('.statusbar .chip')].map((c) => c.textContent).find((t) => /\d+%/.test(t)),
  }));
  check('key 0 fits the board; key 1 returns to real size 100% (chip + control)',
    zFit !== z1 && z100.pct === '100%' && z100.chip === '100%', `0→${zFit}, 1→${z100.pct}/${z100.chip}`);

  /* ── 13. pan: space + drag moves the view transform ───────────────────── */
  const t0 = await page.evaluate(() => document.querySelector('.stage-svg > g').getAttribute('transform'));
  await page.keyboard.down(' ');
  await sleep(60);
  await page.mouse.move(700, 500);
  await page.mouse.down();
  await page.mouse.move(780, 560, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  await sleep(120);
  const t1 = await page.evaluate(() => document.querySelector('.stage-svg > g').getAttribute('transform'));
  check('space + drag pans the canvas', t0 !== t1, `${t0} → ${t1}`);

  /* ── 14. wire tool: click points, Enter finishes, persists ────────────── */
  const S1 = { x: stage.x + stage.width * 0.20, y: stage.y + stage.height * 0.70 };
  const S2 = { x: S1.x + 130, y: S1.y - 50 };
  await page.mouse.move(stage.x + 400, stage.y + 400);
  await page.keyboard.press('w');
  await sleep(80);
  await page.mouse.click(S1.x, S1.y);
  await page.mouse.click(S2.x, S2.y);
  await page.keyboard.press('Enter');
  await sleep(150);
  const wireN = await page.evaluate(() => document.querySelectorAll('.c-wire').length);
  const dWire = await waitDesign(id, (d) => (d.wires || []).length === 1);
  check('wire tool draws and persists a copper wire', wireN === 1 && (dWire.wires || []).length === 1,
    `polylines=${wireN} wires=${JSON.stringify((dWire.wires || []).map((w) => w.points.length))}`);
  await page.keyboard.press('Escape');

  /* ── 15. place tool: ghost click adds a component, persists ───────────── */
  await page.keyboard.press('p');
  await sleep(80);
  const P1 = { x: stage.x + stage.width * 0.62, y: stage.y + stage.height * 0.86 };
  const ghostOn = await page.evaluate(async (pt) => {
    const el = document.elementFromPoint(pt.x, pt.y);
    return { overStage: !!(el && el.closest('.stage')), ghost: document.querySelectorAll('.c-ghost').length };
  }, P1);
  await page.mouse.move(P1.x, P1.y);
  await sleep(120);
  const ghost2 = await page.evaluate(() => document.querySelectorAll('.c-ghost').length);
  await page.mouse.click(P1.x, P1.y);
  await sleep(150);
  const placeN = await page.evaluate(() => document.querySelectorAll('.c-part').length);
  const dPlace = await waitDesign(id, (d) => (d.components || []).length === 4);
  check('place tool shows a follow-ghost and adds a component that persists',
    ghostOn.ghost === 0 && ghost2 === 1 && placeN === 4 && (dPlace.components || []).length === 4,
    `ghost=${ghost2} parts=${placeN} api=${(dPlace.components || []).length}`);
  await page.keyboard.press('Escape');

  /* ── 16. comment tool (§10.16): click → dialog → pin persists ─────────── */
  await page.keyboard.press('c');
  await sleep(80);
  const C1 = { x: stage.x + stage.width * 0.35, y: stage.y + stage.height * 0.62 };
  await page.mouse.click(C1.x, C1.y);
  await page.waitForSelector('.dialog textarea', { timeout: 3000 });
  await page.fill('.dialog textarea', 'Watch the 60 °C threshold');
  await page.click('.dialog .btn-primary');
  await sleep(150);
  const cmN = await page.evaluate(() => document.querySelectorAll('.c-comment').length);
  const dCm = await waitDesign(id, (d) => (d.comments || []).length === 1);
  check('comment tool drops a pin via dialog and persists the text',
    cmN === 1 && (dCm.comments || [{}])[0].text === 'Watch the 60 °C threshold', `pins=${cmN}`);
  await page.keyboard.press('Escape');

  /* ── 17. context menu — empty canvas (§10.9) ──────────────────────────── */
  const M1 = { x: stage.x + stage.width * 0.88, y: stage.y + stage.height * 0.09 };
  await page.mouse.click(M1.x, M1.y, { button: 'right' });
  await page.waitForSelector('.ctx-anchor .ovm-menu', { timeout: 3000 });
  const menu1 = await page.evaluate(() => [...document.querySelectorAll('.ctx-anchor .ovm-item')].map((b) => b.textContent.trim()));
  check('right-click (empty) opens §10.9 menu: 4 AI prompts + Insert Comment',
    menu1.length === 5
    && menu1[0].includes('Explain this circuit') && menu1[1].includes('Check decoupling')
    && menu1[2].includes('reset and boot') && menu1[3].includes('Review the whole design')
    && menu1[4].includes('Insert Comment'),
    menu1.join(' | '));

  /* ── 18. AI item → agent dock scaffold + toast ────────────────────────── */
  await page.click('.ctx-anchor .ovm-item:has-text("Explain this circuit")');
  await sleep(250);
  const agent = await page.evaluate(() => ({
    bubble: (document.querySelector('.dock-left .agent-bubble') || {}).textContent || '',
    toast: document.body.innerText.includes('Sent to the Agent'),
  }));
  check('AI item sends its predefined prompt into the Agent dock (P4d live agent)',
    agent.bubble.includes('Explain this circuit'), `"${agent.bubble.slice(0, 60)}"`);

  /* ── 19. context menu — on a part: AI + Lock + Duplicate ──────────────── */
  const b2b = await bbox('.c-part[aria-label^="U1,"]');
  await page.mouse.click(b2b.x + b2b.width / 2, b2b.y + b2b.height / 2, { button: 'right' });
  await page.waitForSelector('.ctx-anchor .ovm-menu', { timeout: 3000 });
  const menu2 = await page.evaluate(() => [...document.querySelectorAll('.ctx-anchor .ovm-item')].map((b) => b.textContent.trim()));
  check('right-click (part) menu: part-level AI + Lock + Duplicate',
    menu2.length === 5
    && menu2[0].includes('Recommend replacement') && menu2[1].includes('Suggest values')
    && menu2[2].includes('connections') && menu2[3].trim() === 'Lock' && menu2[4].includes('Duplicate'),
    menu2.join(' | '));
  await page.click('.ctx-anchor .ovm-item:has-text("Duplicate")');
  await sleep(250);
  const dupN = await page.evaluate(() => ({
    parts: document.querySelectorAll('.c-part').length,
    live: (document.querySelector('.stage p[aria-live]') || {}).textContent || '',
  }));
  check('Duplicate adds a copy and selects it', dupN.parts === 5 && /1 selected/.test(dupN.live), `${dupN.parts} parts, "${dupN.live}"`);

  /* ── 20. Lock marks the part and blocks dragging ──────────────────────── */
  await page.mouse.click(b2b.x + b2b.width / 2, b2b.y + b2b.height / 2, { button: 'right' });
  await page.waitForSelector('.ctx-anchor .ovm-menu', { timeout: 3000 });
  await page.click('.ctx-anchor .ovm-item:has-text("Lock")');
  await sleep(250);
  const locked = await page.evaluate(() => document.querySelectorAll('.c-part.locked').length);
  check('Lock marks the part as locked', locked === 1, `${locked} locked`);

  /* ── 21. measure tool: dimension line + mono readout, Esc clears ──────── */
  await page.mouse.move(stage.x + 400, stage.y + 400);
  await page.keyboard.press('m');
  await sleep(80);
  await page.mouse.move(S1.x, S1.y);
  await page.mouse.down();
  await page.mouse.move(S2.x, S2.y, { steps: 6 });
  await page.mouse.up();
  await sleep(120);
  const meas = await page.evaluate(() => ({
    n: document.querySelectorAll('.c-measure').length,
    label: (document.querySelector('.c-measure-label') || {}).textContent || '',
  }));
  await page.keyboard.press('Escape');
  await sleep(100);
  const measAfter = await page.evaluate(() => document.querySelectorAll('.c-measure').length);
  check('measure tool draws a dimension with a mm readout; Esc clears it',
    meas.n === 1 && /\d+\.\d\d mm/.test(meas.label) && measAfter === 0, `"${meas.label}" after-esc=${measAfter}`);

  await page.screenshot({ path: `${OUT}/v-02-interactions.png` });

  /* ── 22. read-only below the editing minimum ──────────────────────────── */
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.waitForTimeout(400);
  const ro = await page.evaluate(() => {
    const pct = (document.querySelector('.zoom-pct') || {}).textContent;
    return {
      palette: document.querySelectorAll('.tool-palette').length,
      banner: document.querySelectorAll('.stage .ws-ro-banner').length,
      notesDisabled: (document.querySelector('.ws-notes textarea') || {}).disabled,
      pct,
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
    };
  });
  await page.click('.zoom-btn[aria-label="Zoom in"]');
  await sleep(200);
  const roPct = (await page.textContent('.zoom-pct')) || '';
  check('1000×700 → read-only: no tool pill, banner inside stage, notes disabled, no h-overflow',
    ro.palette === 0 && ro.banner === 1 && ro.notesDisabled === true && ro.sw <= ro.iw,
    `palette=${ro.palette} banner=${ro.banner} sw=${ro.sw}/${ro.iw}`);
  check('read-only canvas can still zoom', roPct !== ro.pct, `${ro.pct} → ${roPct}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  const backTools = await page.evaluate(() => document.querySelectorAll('.tool-btn').length);
  check('back above the minimum → tools return', backTools === 7, `${backTools} tools`);

  /* ── 23. cleanup — only P4b Canvas boards ─────────────────────────────── */
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  const toDelete = await page.evaluate(async () => {
    const r = await fetch('/api/studio/projects', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ projects: [] }));
    return (d.projects || []).filter((p) => p.name.startsWith('P4b Canvas')).map((p) => p.id);
  });
  for (const bid of toDelete) {
    await client.delete(`${BASE}/api/studio/projects/${bid}`, { maxRedirects: 0 }).catch(() => {});
  }
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const counts = await page.evaluate(async () => {
    const r = await fetch('/api/studio/projects', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ projects: [] }));
    const all = d.projects || [];
    return { p4b: all.filter((p) => p.name.startsWith('P4b Canvas')).length, total: all.length };
  });
  check('cleanup: zero P4b boards remain, other boards untouched',
    counts.p4b === 0 && counts.total >= 1, JSON.stringify(counts));

  await ctx.close();
  await browser.close();

  check('zero page/console/HTTP errors', errors.length === 0, errors.slice(0, 5).join(' | ') || 'clean');
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED'} (${results.length - failed.length}/${results.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(2); });
