// P7d acceptance — Design rules panel/dialog (spec §10.7).
// Browser: the project menu opens Design rules — fabricator templates set
// the global minimums, selector rules buffer locally (live match counts,
// !important, precedence reordering) and save as ONE undoable design write;
// invalid selectors block the save with an inline syntax hint. Saved rules
// feed the Checks panel (under-min traces, undercut rows, empty selectors —
// all category `rules`), update the DRC chip, undo/redo with ⌘Z, and the
// Inspector's Layout-rules section shows the cascade with superseded values
// struck through. Harness boards are prefix-scoped and always deleted.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');
const BASE = 'http://studio.zaplabs.me:3000';
const EMAIL = 'kavinchris007@gmail.com';
const PASSWORD = 'Cyberr@40';
const COOKIE = 'studio_session';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, path, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path, method,
    headers: { 'Content-Type': 'application/json', Host: 'studio.zaplabs.me', ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

(async () => {
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  // Seed: one net, a plain trace and a thin (0.05 mm) trace on SIG — the
  // thin one is what the under-minimum rule check should surface.
  const seed = await req('POST', '/api/studio/projects', {
    name: 'P7d rules harness',
    description: 'design rules',
    mode: 'manual',
    design: {
      components: [
        { id: 'c1', type: 'mcu', name: 'MCU', x: 200, y: 200, rotation: 0 },
        { id: 'c2', type: 'led', name: 'LED', x: 420, y: 320, rotation: 0 },
      ],
      nets: [{ id: 'n1', name: 'SIG', connections: [{ componentId: 'c1', pinId: 'Pin1' }, { componentId: 'c2', pinId: 'Pin1' }], netClass: 'HV' }],
      wires: [
        { id: 'w1', points: [300, 500, 560, 500] },
        { id: 'w2', points: [300, 560, 560, 560], net: 'SIG', width: '0.05' },
      ],
    },
  }, cookie);
  const seedBody = JSON.parse(seed.text || '{}');
  const id = seedBody.project && seedBody.project.id;
  ok(!!id, `board seeded (${seed.status})`);
  if (!id) process.exit(1);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(`${BASE}/app/p/${id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.topbar', { timeout: 15000 });
  await sleep(800);

  const getDesign = () => page.evaluate(async () => {
    const r = await fetch('/api/studio/projects/' + location.pathname.split('/').pop(), { headers: { Accept: 'application/json' } });
    const j = await r.json();
    return j.project ? j.project.design : j;
  });
  const until = async (probe, ms = 5000) => {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < ms) {
      last = await getDesign();
      if (probe(last)) return last;
      await sleep(300);
    }
    return last;
  };
  const ruleRows = () => page.locator('.checkspanel-row').filter({ has: page.locator('.checkspanel-cat:text-is("rules")') }).count();
  const ruleMsgs = () => page.evaluate(() =>
    [...document.querySelectorAll('.checkspanel-row')]
      .filter((li) => li.querySelector('.checkspanel-cat')?.textContent === 'rules')
      .map((li) => li.querySelector('.checkspanel-msg')?.textContent || ''));

  /* ── project menu → Design rules… ─────────────────────────────────────── */
  await page.click('button[aria-label="Project menu"]');
  await page.waitForSelector('.ovm-menu', { timeout: 4000 });
  const items = await page.locator('.ovm-menu .ovm-item').allTextContents();
  ok(items.some((t) => t.includes('Design rules…')), `menu carries Design rules… (${items.length} items)`);
  await page.locator('.ovm-menu .ovm-item', { hasText: 'Design rules…' }).click();
  await page.waitForSelector('.rules-panel', { timeout: 5000 });
  ok(true, 'rules dialog opens from the project menu');
  const emptyNote = await page.locator('.rules-sec').nth(1).textContent();
  ok(/No selector rules yet/.test(emptyNote || ''), 'empty state explains the global-only default');

  /* ── fabricator template drives the global minimums ───────────────────── */
  await page.locator('.rules-templates .chip', { hasText: 'JLCPCB standard' }).click();
  const gTrack = await page.inputValue('input[aria-label="Minimum track width in millimetres"]');
  const gClr = await page.inputValue('input[aria-label="Minimum clearance in millimetres"]');
  const gDrill = await page.inputValue('input[aria-label="Minimum drill in millimetres"]');
  const fabNow = await page.textContent('.rules-custom');
  ok(gTrack === '0.127' && gClr === '0.127' && gDrill === '0.3' && fabNow === 'JLCPCB standard',
    `template fills 0.127/0.127/0.3 (${gTrack}/${gClr}/${gDrill} · ${fabNow})`);

  /* ── three selector rows: real, empty, undercut ───────────────────────── */
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  ok((await page.locator('.rules-row').count()) === 3, 'rows: three selector rules added');

  await page.fill('input[aria-label="Selector 1"]', 'net == "SIG"');
  await page.fill('input[aria-label="Value in millimetres for rule 1"]', '0.5');
  ok((await page.locator('.rules-row').nth(0).locator('.rules-match').textContent()) === '2 matches',
    'row 1 counts 2 matches (net + its trace)');
  await page.fill('input[aria-label="Selector 2"]', 'net == "NOPE"');
  await page.fill('input[aria-label="Value in millimetres for rule 2"]', '0.4');
  ok((await page.locator('.rules-row').nth(1).locator('.rules-match').textContent()) === '0 matches',
    'row 2 counts 0 matches for a dead selector');
  await page.click('button[aria-label="Rule 2 important"]');
  ok((await page.getAttribute('button[aria-label="Rule 2 important"]', 'aria-pressed')) === 'true',
    'row 2 toggles !important');
  await page.fill('input[aria-label="Selector 3"]', 'net == "SIG"');
  await page.selectOption('select[aria-label="Property 3"]', 'clearance');
  await page.fill('input[aria-label="Value in millimetres for rule 3"]', '0.1');
  const prev0 = await page.locator('.rules-row').nth(0).locator('.rules-prev').textContent();
  ok(/0\.127/.test(prev0 || '') && /0\.5/.test(prev0 || ''), `row 1 shows the superseded value struck (${(prev0 || '').replace(/\s+/g, ' ')})`);

  /* ── invalid selector blocks the save ─────────────────────────────────── */
  await page.fill('input[aria-label="Selector 1"]', 'net = SIG');
  await page.getByRole('button', { name: 'Save rules' }).click();
  await sleep(200);
  ok(await page.locator('.rules-panel').isVisible(), 'invalid selector: save blocked, dialog stays open');
  ok((await page.locator('.rules-err').count()) >= 1, 'invalid selector: inline syntax hint shown');
  let d = await getDesign();
  ok(!(d && d.meta && d.meta.rules), 'invalid selector: nothing reached the API');

  /* ── fix and save — one undoable write ────────────────────────────────── */
  await page.fill('input[aria-label="Selector 1"]', 'net == "SIG"');
  await page.getByRole('button', { name: 'Save rules' }).click();
  const toastTxt = await page.waitForSelector('.toast:has-text("Rules saved")', { timeout: 4000 })
    .then((h) => h.textContent()).catch(() => '');
  ok(/Rules saved/.test(toastTxt || ''), 'save closes with a confirmation toast');
  d = await until((x) => x && x.meta && x.meta.rules && (x.meta.rules.rules || []).length === 3);
  const rm = d && d.meta && d.meta.rules;
  ok(!!rm && rm.fab === 'JLCPCB standard' && rm.minTraceMm === 0.127 && rm.minClearanceMm === 0.127 && rm.minDrillMm === 0.3,
    'API: template minimums persisted');
  ok(!!rm && rm.rules.length === 3
    && rm.rules[0].sel === 'net == "SIG"' && rm.rules[0].prop === 'width' && rm.rules[0].mm === 0.5
    && rm.rules[1].important === true
    && rm.rules[2].prop === 'clearance' && rm.rules[2].mm === 0.1,
    'API: three rows persisted (width 0.5 · !important · clearance 0.1)');

  /* ── DRC chip reflects rule findings ──────────────────────────────────── */
  await sleep(400);
  const drc = await page.evaluate(() => {
    const b = document.querySelector('button[aria-label^="Design check status"]');
    return (b && b.textContent || '').trim();
  });
  ok(/^DRC · [1-9]/.test(drc), `DRC chip counts rule findings (${drc})`);

  /* ── Checks panel merges category `rules` rows ────────────────────────── */
  await page.click('#ptab-checks');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.checkspanel-row')]
      .some((li) => li.querySelector('.checkspanel-cat')?.textContent === 'rules'), null, { timeout: 8000 });
  const msgs = await ruleMsgs();
  ok(msgs.length === 3, `checks: 3 local rule rows merged (${msgs.length})`);
  ok(msgs.some((m) => /^Trace on SIG is 0\.05 mm — under the 0\.127 mm minimum \(JLCPCB standard\)$/.test(m)),
    'checks: under-min trace flagged at its effective width');
  ok(msgs.some((m) => m.includes('net == "NOPE"') && m.includes('matches nothing')),
    'checks: dead selector reported as matching nothing');
  ok(msgs.some((m) => m.includes('clearance 0.1 mm is under the 0.127 mm minimum')),
    'checks: rule undercutting its own floor flagged');
  ok((await ruleRows()) === 3, 'checks: all three rows carry category rules');

  /* ── undo removes the rules; redo restores them ───────────────────────── */
  await page.keyboard.press('Control+z');
  d = await until((x) => !(x && x.meta && x.meta.rules));
  ok(!(d && d.meta && d.meta.rules), 'undo: rules revert out of the design');
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.checkspanel-row')]
      .filter((li) => li.querySelector('.checkspanel-cat')?.textContent === 'rules');
    return rows.length === 1 && /under the 0\.2 mm minimum/.test(rows[0].textContent || '');
  }, null, { timeout: 8000 });
  ok((await ruleRows()) === 1, 'undo: only the default-floor thin-trace row remains (no fab rules)');
  await page.keyboard.press('Control+Shift+z');
  d = await until((x) => x && x.meta && x.meta.rules && (x.meta.rules.rules || []).length === 3);
  ok(!!(d && d.meta && d.meta.rules), 'redo: rules return');
  ok((await ruleRows()) === 3, 'redo: rule rows return with them');

  /* ── Inspector cascade: superseded values struck through ──────────────── */
  // Traces select through the Objects tree — the canvas keeps wire selection
  // in its own state (P4c split) — and the tree echoes onto the bus.
  await page.click('#ptab-objects');
  await page.waitForSelector('.obj-tree', { timeout: 5000 });
  await page.locator('.obj-row[data-kind="traces"]:has(.obj-name:text-is("Trace 2"))').click();
  await sleep(250);
  ok((await page.locator('.obj-row.sel').count()) === 1, 'objects tree: SIG trace selected');
  if (await page.locator('.insp-wrap').isHidden()) await page.click('.panel-insp-toggle');
  const secOpen = await page.getAttribute('.insp-sec[data-sec="rules"] .insp-sec-head', 'aria-expanded');
  if (secOpen !== 'true') await page.locator('.insp-sec[data-sec="rules"] .insp-sec-head').click();
  await page.waitForSelector('.rules-chain', { timeout: 5000 });
  const beaten = await page.locator('.rules-chain .chain-step.beaten').count();
  const active = (await page.locator('.rules-chain .chain-step.active').first().textContent()) || '';
  ok(beaten === 2, `cascade: global + rule struck through (beaten=${beaten})`);
  ok(/0\.05/.test(active), `cascade: the trace's own 0.05 mm wins (${active.replace(/\s+/g, ' ')})`);
  ok((await page.locator('.insp-sec[data-sec="rules"] button', { hasText: 'Edit rules…' }).count()) === 1,
    'inspector: Edit rules… affordance present');

  /* ── reopen: everything round-trips ───────────────────────────────────── */
  await page.locator('.insp-sec[data-sec="rules"] button', { hasText: 'Edit rules…' }).click();
  await page.waitForSelector('.rules-panel', { timeout: 5000 });
  ok((await page.locator('.rules-row').count()) === 3, 'reopen: rows restored');
  ok((await page.inputValue('input[aria-label="Selector 1"]')) === 'net == "SIG"', 'reopen: selector text restored');
  ok((await page.textContent('.rules-templates .chip[aria-pressed="true"]')) === 'JLCPCB standard'
    && (await page.textContent('.rules-custom')) === 'JLCPCB standard', 'reopen: template state restored');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForSelector('.rules-panel', { state: 'detached', timeout: 4000 }).catch(() => {});
  ok((await page.locator('.rules-panel').count()) === 0, 'cancel closes without changes');

  ok(errors.length === 0, 'no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));

  await browser.close();

  /* ── cleanup ──────────────────────────────────────────────────────────── */
  const del = await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
  const gone = await req('GET', `/api/studio/projects/${id}`, null, cookie);
  const cleaned = del.status < 300 && gone.status >= 400;
  ok(cleaned, `cleanup: harness board deleted (${del.status}/${gone.status})`);
  if (!cleaned) {
    await req('DELETE', `/api/studio/projects/${id}`, null, cookie);
    const again = await req('GET', `/api/studio/projects/${id}`, null, cookie);
    if (again.status >= 400) console.log('  · cleanup retry succeeded');
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
