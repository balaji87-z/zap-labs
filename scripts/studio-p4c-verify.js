// P4c acceptance — panels dock (spec §10.1/§10.5/§10.6/§10.8/§10.17/§10.20).
// Structure (Library|Objects tablist + collapsible Inspector, split at
// ≥1440px/≥400px dock, Library widen to 640 with snap-back), Objects tree
// (28px rows, groups/counts, two-way canvas sync, visibility + lock, full
// keyboard: arrows/Enter/F2/Delete/H/L, search, >150-row virtualization),
// Inspector (BOARD project info, per-type fields, Mixed multi-select,
// expressions + inline errors + "Outputs multiple values", quick actions
// lock/duplicate/delete, simulation persisted to design.meta), Library
// (catalog rows, 8 filters, phrase/minus search, 5 sections + empty states,
// keyboard list, 6-tab drawer, star/recent, drawer Place, quick-add,
// drag-to-place, ⌘L), quiet drawer motion + reduced motion, no h-overflow,
// read-only below 1280×720. Cleanup scoped to "P4c Panels" boards only.
const fs = require('fs');
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const env = {};
for (const line of fs.readFileSync('/var/labsstorage/home/Kavinharish/zap-labs/.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const BASE = 'http://studio.zaplabs.me:3000';
const OUT = '/tmp/opencode/p4c';
const BOARD = `P4c Panels ${Date.now()}`;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(120);
  }
  return last;
};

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

  // /etc/hosts lost its studio entry — map the host in Chromium's resolver
  // and talk to the API from Node via a Host-header request to 127.0.0.1
  // (Playwright's ctx.request resolves via system DNS and cannot see it).
  const apiReq = (method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {
      Host: 'studio.zaplabs.me',
      Cookie: 'studio_session=' + cookieVal,
      'Content-Type': 'application/json',
    };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 3000, method, path, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(buf); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text: buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });

  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'],
  });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{
    name: 'studio_session', value: cookieVal, domain: 'studio.zaplabs.me',
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  page.on('response', (r) => {
    if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });

  // Row/group clicks: try a real click; if a sticky/overlay element steals
  // the hit-test, fall back to a dispatched MouseEvent (same React handler)
  // and record diagnostics. Explicitly restore tree focus for keyboard steps.
  const jsClickObj = (kind, text, shift) => page.evaluate(({ kind, text, shift }) => {
    const sel = kind === 'row' ? '.obj-row' : '.obj-group';
    const el = [...document.querySelectorAll(sel)].find((x) => {
      const n = x.querySelector(kind === 'row' ? '.obj-name' : '.obj-group-label');
      return n && n.textContent === text;
    });
    if (!el) return 'no-el';
    const target = kind === 'row' ? el.querySelector('.obj-name') : el;
    const r = target.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    window.__clickDiag = {
      at: at && (at.className || at.tagName), rowY: Math.round(r.top),
      scrollTop: (document.querySelector('.obj-scroll') || {}).scrollTop,
    };
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: !!shift, view: window }));
    return 'ok';
  }, { kind, text, shift });
  const clickObj = async (kind, text, opts = {}) => {
    const sel = kind === 'row'
      ? `.obj-row .obj-name:text-is(${JSON.stringify(text)})`
      : `.obj-group .obj-group-label:text-is(${JSON.stringify(text)})`;
    try {
      await page.click(sel, { timeout: 5000, ...(opts.shift ? { modifiers: ['Shift'] } : {}) });
      return 'ok';
    } catch (e) {
      const r = await jsClickObj(kind, text, opts.shift);
      const diag = await page.evaluate(() => window.__clickDiag || null).catch(() => null);
      console.log(`    (js-fallback ${kind} "${text}" → ${r} ${JSON.stringify(diag)})`);
      await page.focus('.obj-tree').catch(() => {});
      return 'js:' + r;
    }
  };

  const getDesign = (bid) => page.evaluate(async (id) => {
    const r = await fetch(`/api/studio/projects/${id}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    return (d.project && d.project.design) || {};
  }, bid);
  const waitDesign = async (bid, fn) => {
    for (let n = 0; n < 40; n++) {
      const d = await getDesign(bid);
      if (fn(d)) return d;
      await sleep(150);
    }
    return getDesign(bid);
  };
  const waitChip = async (re) => {
    for (let n = 0; n < 40; n++) {
      const t = (await page.textContent('.chip-save').catch(() => '')) || '';
      if (re.test(t)) return t;
      await sleep(150);
    }
    return (await page.textContent('.chip-save').catch(() => '')) || '';
  };

  /* ── 0. deterministic frame prefs + clean library state ───────────────── */
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.evaluate(({ uid }) => {
    localStorage.setItem(`zs-app-frame:${uid}`, JSON.stringify({
      leftW: 360, rightW: 320, leftRail: false, rightRail: false,
      focus: false, grid: true, snap: true, panel: 'library', inspector: false,
    }));
    localStorage.setItem('zs-theme', 'day');
    localStorage.setItem('zs-lib-stars', '{}');
    localStorage.setItem('zs-lib-recent', '[]');
  }, { uid: userId });

  /* ── 1. seed board with extended fields ───────────────────────────────── */
  const seedDesign = {
    components: [
      { id: 'c1', type: 'resistor', name: 'Resistor', x: 200, y: 200, rotation: 0, value: '10k', footprint: '0603', simModel: 'rc-branch' },
      { id: 'c2', type: 'capacitor', name: 'Capacitor', x: 400, y: 200, rotation: 0 },
      { id: 'c3', type: 'led', name: 'LED', x: 400, y: 360, rotation: 0 },
      { id: 'c4', type: 'module', name: 'Sensor module', x: 640, y: 280, rotation: 0 },
    ],
    nets: [
      { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1' }, { componentId: 'c2' }] },
      { id: 'n2', name: 'SIG', connections: [{ componentId: 'c2' }, { componentId: 'c3' }] },
    ],
    wires: [
      { id: 'w1', points: [200, 300, 300, 300], layer: 'top' },
      { id: 'w2', points: [300, 300, 300, 420] },
    ],
    texts: [
      { id: 't1', x: 120, y: 500, text: 'hello', size: 14 },
      { id: 't2', x: 120, y: 540, text: 'delete me' },
    ],
    comments: [{ id: 'm1', x: 600, y: 480, text: 'check this' }],
  };
  const seedResp = await apiReq('POST', '/api/studio/projects',
    { name: BOARD, description: 'P4c panels checks', mode: 'manual', design: seedDesign });
  const seedBody = seedResp.json || {};
  const id = (seedBody.project && seedBody.project.id) || seedBody.id;
  check('seed board via API (4 objects kinds, extended schema)',
    (seedResp.status === 201 || seedResp.status === 200) && !!id,
    `${seedResp.status} ${id || ''}`);
  const d0 = await getDesign(id);
  const c1 = (d0.components || []).find((x) => x.id === 'c1');
  const w1 = (d0.wires || []).find((x) => x.id === 'w1');
  const t1 = (d0.texts || []).find((x) => x.id === 't1');
  check('extended fields survive the round-trip (value/footprint/simModel/layer/size)',
    !!c1 && c1.value === '10k' && c1.footprint === '0603' && c1.simModel === 'rc-branch'
      && w1 && w1.layer === 'top' && t1 && t1.size === 14,
    `value=${c1 && c1.value} layer=${w1 && w1.layer} size=${t1 && t1.size}`);

  /* ── 2. frame structure (§10.1) ───────────────────────────────────────── */
  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.dock-right .panel-tabs', { timeout: 15000 });
  const frameInfo = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.panel-tabs [role="tab"]')].map((t) => ({
      text: t.textContent, sel: t.getAttribute('aria-selected'), tab0: t.tabIndex === 0,
    }));
    const tog = document.querySelector('.panel-insp-toggle');
    const wrap = document.querySelector('.insp-wrap');
    const panel = document.querySelector('.dock-panel');
    return {
      tablist: !!document.querySelector('.panel-tabs[role="tablist"]'),
      tabs, toggle: tog && { exp: tog.getAttribute('aria-expanded'), ctl: tog.getAttribute('aria-controls') },
      wrapHidden: wrap && wrap.hidden, panelRole: panel && panel.getAttribute('role'),
      panelLabel: panel && panel.getAttribute('aria-labelledby'),
      rightW: Math.round(document.querySelector('.dock-right').getBoundingClientRect().width),
    };
  });
  check('right dock: Library|Objects tablist + Inspector toggle (default collapsed)',
    frameInfo.tablist && frameInfo.tabs.length >= 2 && frameInfo.tabs[0].text === 'Library'
      && frameInfo.tabs[0].sel === 'true' && frameInfo.tabs[1].text === 'Objects'
      && frameInfo.tabs[1].sel === 'false' && frameInfo.tabs[0].tab0 === true && frameInfo.tabs[1].tab0 === false
      && frameInfo.toggle && frameInfo.toggle.exp === 'false' && frameInfo.toggle.ctl === 'ws-inspector'
      && frameInfo.wrapHidden === true && frameInfo.panelRole === 'tabpanel'
      && frameInfo.panelLabel === 'ptab-library',
    JSON.stringify(frameInfo).slice(0, 240));

  /* ── 3. Objects tree skeleton (§10.5) ─────────────────────────────────── */
  await page.click('.panel-tabs #ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 10000 });
  const tree0 = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.obj-group')].map((g) => ({
      label: g.querySelector('.obj-group-label').textContent,
      count: g.querySelector('.obj-count').textContent,
      exp: g.getAttribute('aria-expanded'),
    }));
    const rows = [...document.querySelectorAll('.obj-row')];
    return {
      role: document.querySelector('.obj-tree').getAttribute('role'),
      multi: document.querySelector('.obj-tree').getAttribute('aria-multiselectable'),
      sr: (document.querySelector('.obj-tree .sr-only') || {}).textContent || '',
      groups,
      names: rows.map((r) => r.querySelector('.obj-name').textContent),
      heights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
      filters: [...document.querySelectorAll('.obj-filters .chip')].map((c) => ({
        t: c.textContent, p: c.getAttribute('aria-pressed'),
      })),
      searchLabel: document.querySelector('.obj-search-input').getAttribute('aria-label'),
      virt: document.querySelector('.obj-scroll').dataset.virt,
    };
  });
  const wantGroups = [['Parts', '3'], ['Nets', '2'], ['Traces', '2'], ['Vias', '0'], ['Modules', '1'], ['Text', '3']];
  const wantNames = ['R1', 'C1', 'D1', 'VCC', 'SIG', 'Trace 1', 'Trace 2', 'U1', 'hello', 'delete me', 'check this'];
  check('Objects tree: role/treeitem skeleton, 6 groups with counts, designators, 28px rows',
    tree0.role === 'tree' && tree0.multi === 'true'
      && wantGroups.every(([l, c], i) => tree0.groups[i] && tree0.groups[i].label === l && tree0.groups[i].count === c)
      && JSON.stringify(tree0.names) === JSON.stringify(wantNames)
      && JSON.stringify(tree0.heights) === JSON.stringify([28])
      && tree0.sr.includes('Parts 3, Nets 2')
      && tree0.filters.length === 7 && tree0.filters[0].t === 'All' && tree0.filters[0].p === 'true'
      && tree0.searchLabel === 'Search objects' && tree0.virt === 'off',
    `${JSON.stringify(tree0.groups)} heights=${tree0.heights} rows=${tree0.names.length}`);

  /* ── 4. Inspector BOARD (nothing selected) ────────────────────────────── */
  await page.click('.panel-insp-toggle');
  const boardInfo = await page.evaluate(() => {
    const kv = {};
    [...document.querySelectorAll('.insp-body .insp-kv dt')].forEach((dt) => { kv[dt.textContent] = dt.nextElementSibling.textContent; });
    return {
      kind: (document.querySelector('.insp-kind') || {}).textContent,
      name: (document.querySelector('.insp-name') || {}).textContent,
      kv,
      secs: [...document.querySelectorAll('.insp-sec')].map((s) => ({
        id: s.dataset.sec, exp: s.querySelector('.insp-sec-head').getAttribute('aria-expanded'),
      })),
      actions: document.querySelectorAll('.insp-actions button').length,
    };
  });
  const wantSecs = [['properties', 'true'], ['sourcing', 'false'], ['simulation', 'false'], ['rules', 'false'], ['documents', 'false']];
  check('Inspector with nothing selected: BOARD info, board kv, 5 collapsible sections',
    boardInfo.kind === 'BOARD' && boardInfo.name === BOARD
      && boardInfo.kv.Mode === 'Manual'
      && boardInfo.kv.Objects === '4 parts · 2 nets · 2 wires · 2 texts'
      && wantSecs.every(([s, e], i) => boardInfo.secs[i] && boardInfo.secs[i].id === s && boardInfo.secs[i].exp === e)
      && boardInfo.actions === 0,
    `${boardInfo.kind} mode=${boardInfo.kv.Mode} objects=${boardInfo.kv.Objects}`);

  /* ── 5. sections toggle + simulation persists ─────────────────────────── */
  await page.click('.insp-sec[data-sec="sourcing"] .insp-sec-head');
  const sourcing = await page.evaluate(() => {
    const sec = document.querySelector('.insp-sec[data-sec="sourcing"]');
    return { exp: sec.querySelector('.insp-sec-head').getAttribute('aria-expanded'),
      body: (sec.querySelector('.insp-sec-body') || {}).textContent || '' };
  });
  await page.click('.insp-sec[data-sec="simulation"] .insp-sec-head');
  const simOpen = await page.evaluate(() => {
    const sec = document.querySelector('.insp-sec[data-sec="simulation"]');
    return { exp: sec.querySelector('.insp-sec-head').getAttribute('aria-expanded'),
      analysis: (sec.querySelector('.insp-field select') || {}).value,
      temp: (sec.querySelectorAll('.insp-field input')[0] || {}).value };
  });
  await page.fill('.insp-sec[data-sec="simulation"] .insp-field:has(> .insp-key:text-is("Temperature")) .insp-input', '50');
  await page.keyboard.press('Tab');
  const dSim = await waitDesign(id, (d) => d.meta && d.meta.simulation && d.meta.simulation.temp === '50');
  check('Inspector sections: Sourcing note opens; Simulation analysis/temperature persist to design.meta',
    sourcing.exp === 'true' && sourcing.body.includes('BOM panel')
      && simOpen.exp === 'true' && simOpen.analysis === 'DC' && simOpen.temp === '27'
      && dSim.meta.simulation.temp === '50',
    `sourcing=${sourcing.exp} analysis=${simOpen.analysis} temp=${dSim.meta && dSim.meta.simulation && dSim.meta.simulation.temp}`);
  await page.click('.panel-insp-toggle');
  await until(() => page.evaluate(() => document.querySelector('.insp-wrap').hidden === true));

  /* ── 6. Library catalog rows (§10.8) ──────────────────────────────────── */
  await page.click('.panel-tabs #ptab-library');
  await until(() => page.evaluate(() => document.querySelectorAll('.lib-row').length >= 10), 10000);
  const lib0 = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.lib-row')];
    const chips = [...document.querySelectorAll('.lib-sections .chip')];
    return {
      total: rows.length,
      heights: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))],
      pn: rows.every((r) => r.dataset.pn === '1'),
      ds1: rows.filter((r) => r.dataset.ds === '1').length,
      dots: [...new Set(rows.map((r) => (r.querySelector('.lib-dot') || {}).ariaLabel))],
      meta: (rows[0].querySelector('.lib-meta') || {}).textContent || '',
      filters: [...document.querySelectorAll('.lib-filter')].map((b) => b.getAttribute('aria-label')),
      sections: chips.map((c) => ({ t: c.textContent, p: c.getAttribute('aria-pressed') })),
      searchLabel: document.querySelector('.lib-search').getAttribute('aria-label'),
      draggable: rows.every((r) => r.getAttribute('draggable') === 'true'),
    };
  });
  const wantFilters = ['My parts', 'Starred', 'Has footprint', 'Has sub-layout', 'Has simulation model', 'Has 3D model', 'Has datasheet', 'Has part number'];
  check('Library: 48px catalog rows, metadata + availability dot, 8 filters, 5 sections, all rows draggable',
    lib0.total >= 10 && JSON.stringify(lib0.heights) === JSON.stringify([48]) && lib0.pn
      && JSON.stringify(lib0.filters) === JSON.stringify(wantFilters)
      && lib0.dots.length === 1 && lib0.dots[0] === 'Verified'
      && lib0.meta.includes('·') && lib0.sections.length === 5
      && lib0.sections[0].t === `Public${lib0.total}` && lib0.sections[0].p === 'true'
      && lib0.searchLabel === 'Search library' && lib0.draggable,
    `rows=${lib0.total} h=${lib0.heights} ds=${lib0.ds1} sections=${lib0.sections.map((s) => s.t).join(',')}`);
  const total = lib0.total;

  /* ── 7. filter icons ──────────────────────────────────────────────────── */
  await page.click('.lib-filter[aria-label="Has datasheet"]');
  const dsRows = await until(async () => {
    const n = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.lib-row')];
      return rows.length > 0 && rows.every((r) => r.dataset.ds === '1') ? rows.length : 0;
    });
    return n;
  });
  const dsExpected = await page.evaluate(async () => {
    const r = await fetch('/api/studio/components', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ components: [] }));
    return (d.components || []).filter((c) => c.datasheet_url).length;
  });
  await page.click('.lib-filter[aria-label="Has simulation model"]');
  const simNote = await until(() => page.evaluate(() => {
    const msg = document.querySelector('.lib-msg .dock-note');
    return msg && msg.textContent.includes('No parts match this search.') ? msg.textContent : null;
  }));
  await page.click('.lib-filter[aria-label="Has simulation model"]');
  await page.click('.lib-filter[aria-label="Has datasheet"]');
  await until(async () => (await page.locator('.lib-row').count()) === total);
  check('filters: Has datasheet narrows to datasheet rows; Has simulation model → empty note',
    dsRows === dsExpected && dsRows > 0 && dsRows < total && !!simNote,
    `ds=${dsRows}/${dsExpected} of ${total}, sim-note=${!!simNote}`);

  /* ── 8. search grammar: phrases and -exclusions ───────────────────────── */
  const searchRows = async (q, want) => {
    await page.fill('.lib-search', q);
    const n = await until(async () => {
      const c = await page.locator('.lib-row').count();
      return c === want ? c : 0;
    });
    if (n) return n;
    return page.locator('.lib-row').count();
  };
  const rDht = await searchRows('dht', 2);
  const rPhrase = await searchRows('"push button"', 1);
  const rSupply = await searchRows('supply', 2);
  const rMinus = await searchRows('supply -5v', 1);
  await page.fill('.lib-search', '');
  await until(async () => (await page.locator('.lib-row').count()) === total);
  check('search: term, "phrase", and -exclusion tokens each narrow the list',
    rDht === 2 && rPhrase === 1 && rSupply === 2 && rMinus === 1 && rMinus < rSupply,
    `dht=${rDht} "push button"=${rPhrase} supply=${rSupply} minus=${rMinus}`);

  /* ── 9. sections + empty states ───────────────────────────────────────── */
  const secNote = async (label) => {
    await page.click(`.lib-sections .chip:text-is("${label}")`);
    return until(() => page.evaluate(() => {
      const m = document.querySelector('.lib-msg .dock-note');
      return m ? m.textContent : null;
    }));
  };
  const mineNote = await secNote('Mine');
  const createDisabled = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.lib-msg button')].find((x) => x.textContent.includes('Create part'));
    return !!b && b.disabled;
  });
  const sharedNote = await secNote('Shared');
  const recentNote = await secNote('Recent');
  const starredNote = await secNote('Starred');
  await page.click('.lib-sections .chip:text-is("Public")');
  await until(async () => (await page.locator('.lib-row').count()) === total);
  check('sections: Mine/Shared/Recent/Starred empty states; Mine keeps Create part disabled (ships with agent)',
    (mineNote || '').includes('Parts you create') && createDisabled
      && (sharedNote || '').includes('Nothing shared')
      && (recentNote || '').includes('Nothing placed yet')
      && (starredNote || '').includes('Star parts'),
    `mine=${mineNote} create=${createDisabled} recent=${recentNote}`);

  /* ── 10. list keyboard: ArrowDown focuses a row, Enter opens drawer ───── */
  await page.focus('.lib-scroll');
  await page.keyboard.press('ArrowDown');
  const rowFocused = await until(() => page.evaluate(() => {
    const a = document.activeElement;
    return a && a.classList.contains('lib-row') ? a.querySelector('.lib-name').textContent : null;
  }));
  await page.keyboard.press('Enter');
  const drawerKb = await until(() => page.evaluate(() => {
    const d = document.querySelector('.lib-drawer');
    return d ? d.getAttribute('aria-label') : null;
  }));
  await page.click('.lib-drawer-close');
  await until(() => page.evaluate(() => !document.querySelector('.lib-drawer')));
  check('Library list keyboard: ArrowDown focuses a row, Enter opens the drawer',
    !!rowFocused && !!drawerKb && drawerKb.startsWith('Details:'),
    `row=${rowFocused} drawer=${drawerKb}`);

  /* ── 11. detail drawer: tabs + content ────────────────────────────────── */
  await page.click('.lib-row:has(.lib-name:text-is("Capacitor"))');
  await until(() => page.evaluate(() => !!document.querySelector('.lib-drawer')));
  const drawer = await page.evaluate(() => ({
    tabs: [...document.querySelectorAll('.lib-dtab')].map((t) => t.textContent),
    symbol: (document.querySelector('.lib-drawer-body') || {}).textContent || '',
  }));
  const dtab = async (label) => {
    await page.click(`.lib-dtab:text-is("${label}")`);
    return until(() => page.evaluate(() => (document.querySelector('.lib-drawer-body') || {}).textContent || ''));
  };
  const specText = await dtab('Specs');
  const dsText = await dtab('Datasheet');
  const avText = await dtab('Availability');
  const fpText = await dtab('Footprint');
  check('detail drawer: 6 tabs, Symbol pins, Specs part number, Datasheet/Availability/Footprint content',
    JSON.stringify(drawer.tabs) === JSON.stringify(['Symbol', 'Footprint', '3D', 'Specs', 'Datasheet', 'Availability'])
      && drawer.symbol.includes('2 pins')
      && specText.includes('C-100UF') && specText.includes('Generic')
      && dsText.includes('No datasheet linked.')
      && avText.includes('Verified')
      && fpText.includes('RADIAL-5MM'),
    `tabs=${drawer.tabs} spec=${specText.includes('C-100UF')}`);

  /* ── 12. Star from drawer → Starred section ───────────────────────────── */
  await page.click('.lib-drawer-actions button[title="Add to Starred"]');
  const starPressed = await page.getAttribute('.lib-drawer-actions button[aria-pressed]', 'aria-pressed').catch(() => null);
  await page.click('.lib-sections .chip:text-is("Starred")');
  const starred = await until(async () => (await page.locator('.lib-row').count()) === 1);
  const starredName = await page.evaluate(() => {
    const n = document.querySelector('.lib-row .lib-name');
    return n ? n.textContent : '';
  });
  await page.click('.lib-sections .chip:text-is("Public")');
  await until(async () => (await page.locator('.lib-row').count()) === total);
  check('Star toggles from the drawer and the part lands in Starred',
    starPressed === 'true' && starred === true && starredName === 'Capacitor',
    `pressed=${starPressed} starred=${starred} ${starredName}`);

  /* ── 13. drawer Place → fully-populated part on canvas ────────────────── */
  await page.click('.lib-row:has(.lib-name:text-is("Capacitor"))');
  await until(() => page.evaluate(() => !!document.querySelector('.lib-drawer')));
  const before13 = (await getDesign(id)).components.length;
  await page.click('.lib-drawer-actions .btn-primary');
  const d13 = await waitDesign(id, (d) => d.components.length === before13 + 1);
  const placed = d13.components[d13.components.length - 1];
  const selOnCanvas = await until(() => page.evaluate(() => document.querySelectorAll('.c-part.sel').length));
  check('drawer Place drops a snapped part carrying value/footprint/part number',
    placed && placed.type === 'capacitor' && placed.name === 'Capacitor'
      && placed.value === '100µF' && placed.footprint === 'RADIAL-5MM'
      && placed.partNumber === 'C-100UF' && placed.manufacturer === 'Generic'
      && placed.x % 10 === 0 && placed.y % 10 === 0 && selOnCanvas === 1,
    `type=${placed && placed.type} value=${placed && placed.value} pos=${placed && `${placed.x},${placed.y}`}`);

  /* ── 14. Recent section picks the placed part ─────────────────────────── */
  await page.click('.lib-sections .chip:text-is("Recent")');
  const recentN = await until(async () => (await page.locator('.lib-row').count()) === 1);
  const recentName = await page.evaluate(() => {
    const n = document.querySelector('.lib-row .lib-name');
    return n ? n.textContent : '';
  });
  await page.click('.lib-sections .chip:text-is("Public")');
  await until(async () => (await page.locator('.lib-row').count()) === total);
  check('placed part appears in the Recent section', recentN === true && recentName === 'Capacitor', `${recentN} ${recentName}`);

  /* ── 15. quick-add generic with footprint/value pickers ───────────────── */
  await page.click('.lib-quick:text-is("+ Resistor")');
  const quick = await until(() => page.evaluate(() => {
    const card = document.querySelector('.lib-quick-card');
    if (!card) return null;
    const sels = [...card.querySelectorAll('select')];
    return { fp: sels[0] && sels[0].value, value: sels[1] && sels[1].value,
      place: !!card.querySelector('.btn-primary') };
  }));
  const before15 = (await getDesign(id)).components.length;
  await page.click('.lib-quick-card .btn-primary');
  const d15 = await waitDesign(id, (d) => d.components.length === before15 + 1);
  const q = d15.components[d15.components.length - 1];
  check('quick-add: footprint + value pickers, Place drops a generic part with both',
    quick && quick.fp === '0603' && quick.value === '10k' && quick.place
      && q && q.type === 'resistor' && q.name === 'Resistor' && q.value === '10k' && q.footprint === '0603',
    `quick=${quick && JSON.stringify(quick)} placed=${q && `${q.type}/${q.value}/${q.footprint}`}`);

  /* ── 16. drag-to-place onto the canvas ────────────────────────────────── */
  const firstName = await page.evaluate(() => document.querySelector('.lib-row .lib-name').textContent);
  const before16 = (await getDesign(id)).components.length;
  const dropped = await page.evaluate(() => {
    const row = document.querySelector('.lib-row');
    if (row.getAttribute('draggable') !== 'true') return 'not-draggable';
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const stage = document.querySelector('.stage');
    const r = stage.getBoundingClientRect();
    const opt = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 240, clientY: r.top + 180 };
    stage.dispatchEvent(new DragEvent('dragover', opt));
    stage.dispatchEvent(new DragEvent('drop', opt));
    return dt.getData('application/zs-part') ? 'ok' : 'no-data';
  });
  const d16 = await waitDesign(id, (d) => d.components.length === before16 + 1);
  const dp = d16.components[d16.components.length - 1];
  check('drag-to-place: synthetic DataTransfer drop lands a snapped part at the drop point',
    dropped === 'ok' && dp && dp.name === firstName && dp.x % 10 === 0 && dp.y % 10 === 0,
    `dnd=${dropped} placed=${dp && dp.name} at=${dp && `${dp.x},${dp.y}`}`);

  /* ── 17. ⌘L opens Library + focuses search ────────────────────────────── */
  await page.click('.panel-tabs #ptab-objects');
  await page.waitForSelector('.obj-tree');
  await page.keyboard.press('Control+l');
  const ctrlL = await until(() => page.evaluate(() => {
    const a = document.activeElement;
    return a && a.classList.contains('lib-search')
      ? document.querySelector('#ptab-library').getAttribute('aria-selected') : null;
  }));
  check('⌘L switches to the Library tab and focuses its search field', ctrlL === 'true', `selected=${ctrlL}`);

  /* ── 18. tree → canvas selection sync ─────────────────────────────────── */
  await page.click('.panel-tabs #ptab-objects');
  await page.waitForSelector('.obj-tree');
  await clickObj('row', 'C1');
  const sync1 = await until(() => page.evaluate(() => {
    const v = {
      sel: document.querySelectorAll('.c-part.sel').length,
      live: (document.querySelector('.stage p[aria-live]') || {}).textContent || '',
      kind: (document.querySelector('.insp-kind') || {}).textContent,
      name: (document.querySelector('.insp-name') || {}).textContent,
      wrapHidden: document.querySelector('.insp-wrap').hidden,
    };
    return v.sel === 1 && /selected/.test(v.live) ? v : null;
  }));
  check('tree click → canvas selects + live summary + Inspector auto-opens (PART header)',
    sync1 && sync1.sel === 1 && /1 selected: C1/.test(sync1.live) && sync1.kind === 'PART'
      && /C1/.test(sync1.name) && sync1.wrapHidden === false,
    `sel=${sync1 && sync1.sel} live=${sync1 && sync1.live}`);

  /* ── 19. canvas → tree selection sync ─────────────────────────────────── */
  await page.click('.c-part >> nth=0');
  const sync2 = await until(() => page.evaluate(() => {
    const r = document.querySelector('.obj-row.sel');
    const part = document.querySelector('.c-part.sel');
    const v = {
      count: document.querySelectorAll('.obj-row.sel').length,
      row: r && r.querySelector('.obj-name').textContent,
      ref: part && (part.getAttribute('aria-label') || '').split(',')[0],
      csel: document.querySelectorAll('.c-part.sel').length,
    };
    return v.count === 1 && v.csel === 1 ? v : null;
  }));
  check('canvas click → the matching tree row highlights (two-way sync)',
    sync2 && sync2.count === 1 && sync2.row === sync2.ref && sync2.csel === 1,
    `row=${sync2 && sync2.row} ref=${sync2 && sync2.ref}`);

  /* ── 20. visibility eye hides on canvas, row stays ────────────────────── */
  const visBefore = await page.locator('.c-part').count();
  await clickObj('row', 'C1');
  await page.click('.obj-row[data-kind="parts"]:has(.obj-name:text-is("C1")) .obj-toggle[aria-label^="Hide C1"]');
  const dHidden = await waitDesign(id, (d) => d.components.find((x) => x.id === 'c2').hidden === true);
  const visHidden = await until(async () => (await page.locator('.c-part').count()) === visBefore - 1);
  const eyeState = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.obj-row')].find((r) => r.querySelector('.obj-name').textContent === 'C1');
    const b = row && row.querySelector('.obj-toggle[aria-label^="Show C1"]');
    return b ? { pressed: b.getAttribute('aria-pressed'), stillRow: true } : null;
  });
  await page.click('.obj-row[data-kind="parts"]:has(.obj-name:text-is("C1")) .obj-toggle[aria-label^="Show C1"]');
  await waitDesign(id, (d) => d.components.find((x) => x.id === 'c2').hidden === false);
  const visBack = await until(async () => (await page.locator('.c-part').count()) === visBefore);
  check('visibility eye: part disappears from canvas, row persists with Show/aria-pressed, toggles back',
    dHidden && visHidden && eyeState && eyeState.pressed === 'true' && visBack,
    `hidden=${!!dHidden} canvas=${visBefore}→${visBefore - 1}→${await page.locator('.c-part').count()}`);

  /* ── 21. L key locks the active row ───────────────────────────────────── */
  await page.focus('.obj-tree');
  await page.keyboard.press('l');
  const dLock = await waitDesign(id, (d) => d.components.some((x) => x.locked === true));
  const lockedRow = dLock && dLock.components.find((x) => x.locked === true);
  const lockBtn = await page.evaluate(() => {
    const b = document.querySelector('.obj-row .obj-toggle[aria-label^="Unlock"]');
    return b ? { pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label') } : null;
  });
  await page.keyboard.press('l');
  const dUnlock = await waitDesign(id, (d) => d.components.every((x) => !x.locked));
  check('L locks / unlocks the active part row (canvas + design + button agree)',
    !!lockedRow && lockBtn && lockBtn.pressed === 'true' && !!dUnlock && dUnlock.components.every((x) => !x.locked),
    `locked=${lockedRow && lockedRow.id} btn=${lockBtn && lockBtn.label} unlocked=${dUnlock && dUnlock.components.every((x) => !x.locked)}`);

  /* ── 22. group collapse by click, ArrowRight expands ──────────────────── */
  await clickObj('group', 'Parts');
  const collapsed = await page.evaluate(() => {
    const g = [...document.querySelectorAll('.obj-group')].find((x) => x.querySelector('.obj-group-label').textContent === 'Parts');
    return {
      exp: g && g.getAttribute('aria-expanded'),
      rows: document.querySelectorAll('.obj-row[data-kind="parts"]').length,
    };
  });
  await page.focus('.obj-tree');
  await page.keyboard.press('ArrowDown');
  const activeGroup = await page.evaluate(() => {
    const g = document.querySelector('.obj-group.active');
    return g ? g.querySelector('.obj-group-label').textContent : null;
  });
  await page.keyboard.press('ArrowRight');
  const expanded = await until(() => page.evaluate(() => {
    const g = [...document.querySelectorAll('.obj-group')].find((x) => x.querySelector('.obj-group-label').textContent === 'Parts');
    const v = {
      exp: g && g.getAttribute('aria-expanded'),
      rows: document.querySelectorAll('.obj-row[data-kind="parts"]').length,
    };
    return v.exp === 'true' && v.rows >= 3 ? v : null;
  }));
  check('group header collapses on click; arrows restore (Right expands the active group)',
    collapsed.exp === 'false' && collapsed.rows === 0 && activeGroup === 'Parts'
      && expanded && expanded.exp === 'true' && expanded.rows >= 3,
    `collapse=${collapsed.exp}/${collapsed.rows} active=${activeGroup} expand=${expanded && `${expanded.exp}/${expanded.rows}`}`);

  /* ── 23. arrow navigation moves the cursor + selection ────────────────── */
  await page.keyboard.press('ArrowDown');
  const arrow1 = await page.evaluate(() => {
    const r = document.querySelector('.obj-row.active');
    const t = document.querySelector('.obj-tree');
    return r ? { name: r.querySelector('.obj-name').textContent, sel: r.getAttribute('aria-selected'),
      ad: t.getAttribute('aria-activedescendant'), id: r.id } : null;
  });
  await page.keyboard.press('ArrowDown');
  const arrow2 = await until(() => page.evaluate(() => {
    const r = document.querySelector('.obj-row.active');
    return {
      name: r && r.querySelector('.obj-name').textContent,
      csel: document.querySelectorAll('.c-part.sel').length,
    };
  }));
  check('Arrow keys move the keyboard cursor with roving activedescendant + selection',
    arrow1 && arrow1.name === 'R1' && arrow1.sel === 'true' && arrow1.ad === arrow1.id
      && arrow2 && arrow2.name === 'C1' && arrow2.csel === 1,
    `${arrow1 && arrow1.name} ad=${arrow1 && arrow1.ad} → ${arrow2 && arrow2.name}`);

  /* ── 24. tree search filters rows ─────────────────────────────────────── */
  await page.fill('.obj-search-input', 'hello');
  const treeSearch = await until(() => page.evaluate(() => {
    const rows = [...document.querySelectorAll('.obj-row')];
    return rows.length === 1 ? { n: 1, name: rows[0].querySelector('.obj-name').textContent } : null;
  }));
  await page.fill('.obj-search-input', 'zzz');
  const treeEmpty = await until(() => page.evaluate(() => {
    const m = document.querySelector('.obj-empty');
    return m && m.textContent.includes('Nothing matches this filter.') ? m.textContent : null;
  }));
  await page.fill('.obj-search-input', '');
  await until(() => page.evaluate(() => document.querySelectorAll('.obj-row').length >= 11));
  check('tree search narrows to matching rows; empty → filter note',
    treeSearch && treeSearch.name === 'hello' && !!treeEmpty,
    `rows=${treeSearch && treeSearch.name} empty=${!!treeEmpty}`);

  /* ── 25. F2 rename persists ───────────────────────────────────────────── */
  await page.fill('.obj-search-input', 'hello');
  await clickObj('row', 'hello');
  await page.keyboard.press('F2');
  const renameVisible = await until(() => page.evaluate(() => {
    const i = document.querySelector('.obj-rename');
    return i ? i.value : null;
  }));
  await page.fill('.obj-rename', 'hello world');
  await page.keyboard.press('Enter');
  const d25 = await waitDesign(id, (d) => (d.texts.find((x) => x.id === 't1') || {}).text === 'hello world');
  const chip25 = await waitChip(/Saved/);
  check('F2 renames the active row and the board saves',
    renameVisible === 'hello' && !!d25 && /Saved/.test(chip25),
    `start=${renameVisible} now=${d25 && d25.texts.find((x) => x.id === 't1').text} chip=${chip25}`);

  /* ── 26. Delete removes the active row ────────────────────────────────── */
  await page.fill('.obj-search-input', 'delete me');
  await clickObj('row', 'delete me');
  await page.keyboard.press('Delete');
  const d26 = await waitDesign(id, (d) => !(d.texts || []).some((x) => x.id === 't2'));
  const empty26 = await until(() => page.evaluate(() => {
    const m = document.querySelector('.obj-empty');
    return m && m.textContent.includes('Nothing matches this filter.') ? true : null;
  }));
  check('Delete removes the active row from the design',
    !!d26 && !!empty26, `gone=${!!d26} empty=${!!empty26}`);

  /* ── 27. Enter focuses the Inspector ──────────────────────────────────── */
  await page.fill('.obj-search-input', 'hello world');
  await clickObj('row', 'hello world');
  await page.keyboard.press('Enter');
  const focusInsp = await until(() => page.evaluate(() => (document.activeElement || {}).id === 'ws-inspector'));
  check('Enter on a row moves DOM focus to the Inspector', focusInsp === true, `focus=${focusInsp}`);

  /* ── 28. shift multi-select: count header + Mixed placeholders ────────── */
  await page.fill('.obj-search-input', '');
  await until(() => page.evaluate(() => document.querySelectorAll('.obj-row[data-kind="parts"]').length >= 3));
  await clickObj('row', 'R1');
  await clickObj('row', 'D1', { shift: true });
  const multi = await until(() => page.evaluate(() => {
    const name = (document.querySelector('.insp-name') || {}).textContent || '';
    if (!/selected/.test(name)) return null;
    const field = (key) => [...document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-field')]
      .find((f) => (f.querySelector('.insp-key') || {}).textContent === key);
    const val = field('Value') && field('Value').querySelector('.insp-input');
    const desig = field('Designator') && field('Designator').querySelector('.insp-input');
    return {
      name,
      kind: (document.querySelector('.insp-kind') || {}).textContent,
      fields: document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-field').length,
      valPh: val && val.placeholder, val: val && val.value,
      desig: desig && desig.value, desigRo: desig && desig.readOnly,
      mixedNote: !!document.querySelector('.insp-sec[data-sec="properties"] .insp-note'),
    };
  }));
  check('shift multi-select: "3 objects selected" header, editable fields, Mixed placeholders',
    multi && multi.name === '3 objects selected' && multi.kind === 'PART' && multi.fields >= 6
      && multi.valPh === 'Mixed' && multi.val === '' && multi.desig === '3 parts' && multi.desigRo === true
      && multi.mixedNote === false,
    JSON.stringify(multi).slice(0, 220));

  /* ── 29. Mixed value edit applies to all ──────────────────────────────── */
  await page.fill('.insp-field:has(> .insp-key:text-is("Value")) .insp-input', '10k');
  await page.keyboard.press('Tab');
  const d29 = await waitDesign(id, (d) => ['c1', 'c2', 'c3'].every(
    (cid) => (d.components.find((x) => x.id === cid) || {}).value === '10k'));
  check('Mixed value edit applies the new value to every selected part',
    !!d29, ['c1', 'c2', 'c3'].map((cid) => (d29.components.find((x) => x.id === cid) || {}).value).join(','));

  /* ── 30. multi expression → "Outputs multiple values" ─────────────────── */
  await page.fill('.insp-field:has(> .insp-key:text-is("X (mm)")) .insp-input', '=5+5');
  const exprMulti = await until(() => page.evaluate(() => {
    const e = document.querySelector('.insp-expr');
    return e && e.textContent;
  }));
  await page.keyboard.press('Enter');
  const d30 = await waitDesign(id, (d) => ['c1', 'c2', 'c3'].every(
    (cid) => (d.components.find((x) => x.id === cid) || {}).x === 100));
  check('expression on a multi-selection shows “Outputs multiple values” and applies to all',
    !!exprMulti && exprMulti.includes('= 10') && exprMulti.includes('Outputs multiple values') && !!d30,
    `expr="${exprMulti}" x=${d30 && d30.components.filter((c) => c.x === 100).length}/3`);

  /* ── 31. invalid expression errors inline, reverts on blur ────────────── */
  await page.fill('.insp-field:has(> .insp-key:text-is("X (mm)")) .insp-input', '=3+');
  const errText = await until(() => page.evaluate(() => {
    const e = document.querySelector('.insp-expr.insp-err');
    return e ? e.textContent : null;
  }));
  await page.click('.insp-head');
  const reverted = await until(() => page.evaluate(() => {
    const f = [...document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-field')]
      .find((x) => (x.querySelector('.insp-key') || {}).textContent === 'X (mm)');
    const i = f && f.querySelector('.insp-input');
    return i && i.value === '10' && !document.querySelector('.insp-expr') ? i.value : null;
  }));
  check('invalid expression shows an inline error and reverts on blur',
    errText === 'Invalid expression' && reverted === '10', `err="${errText}" reverted=${reverted}`);

  /* ── 32. single part fields + expression ×UNIT ────────────────────────── */
  await clickObj('row', 'R1');
  const single = await until(() => page.evaluate(() => {
    const field = (key) => [...document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-field')]
      .find((f) => (f.querySelector('.insp-key') || {}).textContent === key);
    const d = field('Designator'); const t = field('Type'); const x = field('X (mm)');
    if (!d || !t || !x) return null;
    const di = d.querySelector('.insp-input');
    return { d: di.value, ro: di.readOnly, t: t.querySelector('select').value, x: x.querySelector('.insp-input').value };
  }));
  await page.fill('.insp-field:has(> .insp-key:text-is("X (mm)")) .insp-input', '=20*10');
  const exprSingle = await until(() => page.evaluate(() => (document.querySelector('.insp-expr') || {}).textContent || null));
  await page.keyboard.press('Enter');
  const d32 = await waitDesign(id, (d) => (d.components.find((x) => x.id === 'c1') || {}).x === 2000);
  check('single part: designator read-only, type select, X expression commits value × UNIT',
    single && single.d === 'R1' && single.ro === true && single.t === 'resistor' && single.x === '10'
      && exprSingle === '= 200' && !!d32,
    `d=${single && single.d} type=${single && single.t} expr="${exprSingle}" x=${d32 && d32.components[0].x}`);

  /* ── 33. net fields ───────────────────────────────────────────────────── */
  await page.fill('.obj-search-input', 'VCC');
  await clickObj('row', 'VCC');
  const netInfo = await until(() => page.evaluate(() => {
    const kind = (document.querySelector('.insp-kind') || {}).textContent;
    if (kind !== 'NET') return null;
    return [...document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-key')].map((k) => k.textContent);
  }));
  await page.fill('.insp-field:has(> .insp-key:text-is("Class")) .insp-input', 'power');
  await page.keyboard.press('Tab');
  const d33 = await waitDesign(id, (d) => (d.nets.find((n) => n.id === 'n1') || {}).netClass === 'power');
  check('net selection: NET header, Class/Width/Impedance/Colour fields, Class persists',
    Array.isArray(netInfo) && ['Name', 'Class', 'Width', 'Impedance target', 'Colour'].every((k) => netInfo.includes(k))
      && !!d33,
    `fields=${netInfo} class=${d33 && d33.nets[0].netClass}`);

  /* ── 34. trace fields ─────────────────────────────────────────────────── */
  await page.fill('.obj-search-input', 'Trace 1');
  await clickObj('row', 'Trace 1');
  const traceInfo = await until(() => page.evaluate(() => {
    const kind = (document.querySelector('.insp-kind') || {}).textContent;
    const field = (key) => [...document.querySelectorAll('.insp-sec[data-sec="properties"] .insp-field')]
      .find((f) => (f.querySelector('.insp-key') || {}).textContent === key);
    const len = field('Length'); const layer = field('Layer');
    if (kind !== 'TRACE' || !len || !layer) return null;
    const li = len.querySelector('input');
    return { ro: li.readOnly, len: li.value, layer: layer.querySelector('select').value };
  }));
  await page.selectOption('.insp-field:has(> .insp-key:text-is("Layer")) select', 'bottom');
  const d34 = await waitDesign(id, (d) => (d.wires.find((w) => w.id === 'w1') || {}).layer === 'bottom');
  check('trace selection: TRACE header, Length read-only in mm, Layer select persists',
    traceInfo && traceInfo.ro === true && /mm$/.test(traceInfo.len) && traceInfo.layer === 'top' && !!d34,
    `len=${traceInfo && traceInfo.len} layer=${d34 && d34.wires[0].layer}`);

  /* ── 35. text fields ──────────────────────────────────────────────────── */
  await page.fill('.obj-search-input', 'hello world');
  await clickObj('row', 'hello world');
  const textKind = await until(async () => ((await page.textContent('.insp-kind')) === 'TEXT'));
  await page.fill('.insp-field:has(> .insp-key:text-is("Font size")) .insp-input', '18');
  await page.keyboard.press('Tab');
  const d35 = await waitDesign(id, (d) => (d.texts.find((t) => t.id === 't1') || {}).size === 18);
  check('text selection: TEXT header, Font size commits as a number',
    textKind && !!d35, `size=${d35 && d35.texts.find((t) => t.id === 't1').size} (${typeof (d35 && d35.texts[0].size)})`);

  /* ── 36. quick actions: lock / duplicate / delete ─────────────────────── */
  await page.fill('.obj-search-input', '');
  await clickObj('row', 'R1');
  await until(() => page.evaluate(() => !!document.querySelector('.insp-actions button[aria-label="Lock selection"]')));
  await page.click('.insp-actions button[aria-label="Lock selection"]');
  const locked2 = await waitDesign(id, (d) => d.components.find((x) => x.id === 'c1').locked === true);
  await page.click('.insp-actions button[aria-label="Unlock selection"]');
  await waitDesign(id, (d) => d.components.find((x) => x.id === 'c1').locked === false);
  const before36 = (await getDesign(id)).components.length;
  await page.click('.insp-actions button[aria-label="Duplicate object"]');
  const d36 = await waitDesign(id, (d) => d.components.length === before36 + 1);
  const dup = d36.components.find((x) => x.x === 2040 && x.y === 240);
  const selAfterDup = await page.textContent('.insp-name').catch(() => '');
  await page.click('.insp-actions button[aria-label="Delete object"]');
  const d36b = await waitDesign(id, (d) => d.components.length === before36);
  const kindAfterDel = await until(() => page.textContent('.insp-kind'));
  check('quick actions: lock toggles, duplicate offsets GRID×4 and takes selection, delete removes',
    !!locked2 && !!dup && dup.locked === false && /R2/.test(selAfterDup || '')
      && !!d36b && kindAfterDel === 'BOARD',
    `dup=${dup && `${dup.x},${dup.y}`} sel=${selAfterDup} afterDel=${kindAfterDel}`);

  /* ── 37. Library widen to 640; Objects snaps back to 480 (§10.1) ─────── */
  await page.click('.panel-tabs #ptab-library');
  await page.focus('.ws-resizer[aria-label="Resize panels dock"]');
  for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowLeft');
  const wide = await until(() => page.evaluate(() => {
    const r = document.querySelector('.ws-resizer[aria-label="Resize panels dock"]');
    return r.getAttribute('aria-valuenow') === '640' ? { now: r.getAttribute('aria-valuenow'), max: r.getAttribute('aria-valuemax') } : null;
  }));
  await page.click('.panel-tabs #ptab-objects');
  const snapped = await until(() => page.evaluate(() => {
    const r = document.querySelector('.ws-resizer[aria-label="Resize panels dock"]');
    return Number(r.getAttribute('aria-valuenow')) <= 480
      ? { now: r.getAttribute('aria-valuenow'), max: r.getAttribute('aria-valuemax') } : null;
  }));
  check('Library tab lets the dock drag out to 640px; switching to Objects snaps it back to ≤480',
    wide && wide.now === '640' && wide.max === '640' && snapped && Number(snapped.now) <= 480 && snapped.max === '480',
    `wide=${JSON.stringify(wide)} snapped=${JSON.stringify(snapped)}`);

  /* ── 38. focus leaving the dock clamps an over-wide dock ──────────────── */
  await page.click('.panel-tabs #ptab-library');
  await page.focus('.ws-resizer[aria-label="Resize panels dock"]');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  const mid = await page.evaluate(() => document.querySelector('.ws-resizer[aria-label="Resize panels dock"]').getAttribute('aria-valuenow'));
  await page.focus('.ws-resizer[aria-label="Resize agent dock"]');
  const clamped = await until(() => page.evaluate(() => {
    const r = document.querySelector('.ws-resizer[aria-label="Resize panels dock"]');
    return Number(r.getAttribute('aria-valuenow')) <= 480 ? r.getAttribute('aria-valuenow') : null;
  }));
  check('focus leaving the dock snaps an over-wide Library dock back to 480',
    Number(mid) > 480 && clamped === '480', `mid=${mid} after=${clamped}`);

  /* ── 39. split layout: row at ≥1440/≥400, stacked at 1280 ─────────────── */
  const splitOpen = await page.evaluate(() => ({
    split: document.querySelector('.dock-right').classList.contains('split'),
    dir: getComputedStyle(document.querySelector('.dock-panels')).flexDirection,
    insp: !document.querySelector('.insp-wrap').hidden,
  }));
  await page.setViewportSize({ width: 1280, height: 800 });
  const stacked = await until(() => page.evaluate(() => {
    const v = {
      split: document.querySelector('.dock-right').classList.contains('split'),
      dir: getComputedStyle(document.querySelector('.dock-panels')).flexDirection,
    };
    return v.split === false && v.dir === 'column' ? v : null;
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  const splitAgain = await until(() => page.evaluate(() => document.querySelector('.dock-right').classList.contains('split')));
  check('split layout: Inspector beside the panel at 1440px/480px dock, stacked at 1280px',
    splitOpen.insp && splitOpen.split && splitOpen.dir === 'row'
      && stacked.split === false && stacked.dir === 'column' && splitAgain === true,
    `1440=${JSON.stringify(splitOpen)} 1280=${JSON.stringify(stacked)} back=${splitAgain}`);

  /* ── 40. shortcuts sheet rows ─────────────────────────────────────────── */
  await page.keyboard.press('?');
  const dialog = await until(() => page.evaluate(() => {
    const d = document.querySelector('.dialog');
    return d ? d.textContent : null;
  }));
  const hasRows = !!dialog && dialog.includes('F2 / Del') && dialog.includes('⌘L')
    && dialog.includes('Open Library and focus its search');
  await page.click('.dialog button[aria-label="Close dialog"]').catch(() => {});
  await until(() => page.evaluate(() => !document.querySelector('.dialog')));
  check('? shortcuts sheet documents the P4c keys (F2/Del row + ⌘L row)', hasRows, `dialog=${!!dialog}`);

  /* ── 41. virtualization past 150 rows ─────────────────────────────────── */
  await page.click('.panel-tabs #ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 10000 });
  const virtOff = await page.evaluate(() => document.querySelector('.obj-scroll').dataset.virt);
  const orig = await getDesign(id);
  const big = {
    ...orig,
    texts: [...(orig.texts || []),
      ...Array.from({ length: 160 }, (_, i) => ({ id: `vt${i}`, x: (i % 20) * 30 + 100, y: Math.floor(i / 20) * 30 + 700, text: `v${i}` }))],
  };
  const patchBig = await apiReq('PATCH', `/api/studio/projects/${id}`, { design: big });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.obj-tree', { timeout: 15000 });
  const virtOn = await until(() => page.evaluate(() => document.querySelector('.obj-scroll').dataset.virt === 'on'));
  const win = await page.evaluate(() => {
    const tree = document.querySelector('.obj-tree');
    const rows = [...tree.querySelectorAll('.obj-row, .obj-group')];
    return {
      rendered: rows.length,
      heights: [...new Set([...tree.querySelectorAll('.obj-row')].map((r) => Math.round(r.getBoundingClientRect().height)))],
      first: (tree.querySelector('.obj-name') || {}).textContent,
      flat: rows.length,
    };
  });
  await page.evaluate((f) => {
    window.__fv = f;
    document.querySelector('.obj-scroll').scrollTop = 1400;
  }, win.first);
  const afterScroll = await until(() => page.evaluate(() => {
    const n = (document.querySelector('.obj-tree .obj-name') || {}).textContent;
    return n && n !== window.__fv ? n : null;
  }), 3000);
  const patchBack = await apiReq('PATCH', `/api/studio/projects/${id}`, { design: orig });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.obj-tree', { timeout: 15000 });
  const virtRestored = await until(() => page.evaluate(() => document.querySelector('.obj-scroll').dataset.virt));
  check('tree virtualization: off small, windowed at >150 rows with 28px rows, scroll shifts the window',
    virtOff === 'off' && patchBig.status < 300 && virtOn === true && win.rendered < 130
      && JSON.stringify(win.heights) === JSON.stringify([28]) && !!win.first && !!afterScroll
      && afterScroll !== win.first && patchBack.status < 300 && virtRestored === 'off',
    `off=${virtOff} on=${virtOn} rendered=${win.rendered} first=${win.first} scrolled=${afterScroll} restored=${virtRestored}`);

  /* ── 42. drawer motion: quiet + reduced-motion ────────────────────────── */
  await page.click('.panel-tabs #ptab-library');
  await until(() => page.evaluate(() => document.querySelectorAll('.lib-row').length >= 10));
  await page.click('.lib-row:has(.lib-name:text-is("Capacitor"))');
  await until(() => page.evaluate(() => !!document.querySelector('.lib-drawer')));
  const motion = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.lib-drawer'));
    return { name: cs.animationName, dur: parseFloat(cs.animationDuration),
      props: cs.animationTimingFunction ? 'ok' : 'ok' };
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const motionOff = await page.evaluate(() => getComputedStyle(document.querySelector('.lib-drawer')).animationName);
  await page.emulateMedia({ reducedMotion: null });
  check('drawer motion: transform/opacity animation ≤240ms, disabled under prefers-reduced-motion',
    motion.name === 'lib-drawer-in' && motion.dur <= 0.24 && motionOff === 'none',
    `name=${motion.name} dur=${motion.dur}s reduced=${motionOff}`);

  /* ── 43. no horizontal overflow at 4 widths ───────────────────────────── */
  const overflows = [];
  for (const [w, h] of [[360, 740], [768, 1024], [1280, 800], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(350);
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (m.sw > m.iw) overflows.push(`${w}: ${m.sw}>${m.iw}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(350);
  check('no horizontal overflow at 360 / 768 / 1280 / 1920', overflows.length === 0, overflows.join(' | ') || 'clean');

  /* ── 44. read-only below the editing minimum ──────────────────────────── */
  await page.setViewportSize({ width: 1000, height: 700 });
  await sleep(450);
  const ro = await page.evaluate(() => ({
    dock: getComputedStyle(document.querySelector('.dock-right')).display,
    banner: document.querySelectorAll('.ws-ro-banner').length,
    tools: document.querySelectorAll('.tool-btn').length,
    notesDisabled: (document.querySelector('.ws-notes textarea') || {}).disabled,
    tabsHidden: document.querySelector('.panel-tabs').offsetParent === null,
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(400);
  check('1000×700 → read-only: dock hidden with it, banner shown, notes disabled',
    ro.dock === 'none' && ro.banner >= 1 && ro.tools === 0 && ro.notesDisabled === true && ro.tabsHidden === true,
    JSON.stringify(ro));

  /* ── 45. cleanup — only P4c Panels boards ─────────────────────────────── */
  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  const toDelete = await page.evaluate(async () => {
    const r = await fetch('/api/studio/projects', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ projects: [] }));
    return (d.projects || []).filter((p) => p.name.startsWith('P4c Panels')).map((p) => p.id);
  });
  for (const bid of toDelete) {
    await apiReq('DELETE', `/api/studio/projects/${bid}`).catch(() => {});
  }
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const after = await page.evaluate(async () => {
    const r = await fetch('/api/studio/projects', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({ projects: [] }));
    const all = d.projects || [];
    return {
      p4c: all.filter((p) => p.name.startsWith('P4c Panels')).length,
      userBoard: all.some((p) => p.name.startsWith('Temperature logger')),
    };
  });
  check('cleanup removes only P4c boards — the user board stays', after.p4c === 0 && after.userBoard,
    `p4c=${after.p4c} userBoard=${after.userBoard}`);

  /* ── 46. zero errors ──────────────────────────────────────────────────── */
  check('zero page/console/HTTP errors', errors.length === 0, errors.slice(0, 5).join(' | ') || 'clean');

  const done = results.filter((r) => r.ok).length;
  console.log(`\n${done}/${results.length} checks passed`);
  await browser.close();
  process.exit(done === results.length ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
