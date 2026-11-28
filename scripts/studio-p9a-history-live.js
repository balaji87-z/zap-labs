// P9a acceptance — Version history §9.5 + Export §9.6 (plan §P9).
// API: every design save snapshots (existing); the NEW routes — snapshot
// detail for preview, server-side restore (design := snapshot, revision bump,
// "Restored revision N" row) — with 400/404 shapes and the 401 self-gate.
// UI: Version history… lists rows (newest-first, "current" chip), Preview
// swaps the snapshot into the canvas behind the read-only banner, Restore
// confirms then announces with the confirm banner, and Export… gates on the
// derived checklist (empty board blocked), downloads a real design JSON /
// netlist / BOM CSV (bytes parse), offers the fabrication files (P18; their
// contents are checked by scripts/studio-p18-*) and lists IPC-2581 disabled
// with its reason. Harness boards are prefix-scoped and always deleted.
//
// Live: needs a running server and an account (scripts/harness-auth.js). The
// two dialogs alone also run offline, in studio-p9a-history-export-verify.js;
// this file is what proves the revision routes.
const fs = require('fs');
const http = require('http');
const { chromium } = require('playwright');

const { account, BASE, STUDIO, PORT } = require('./harness-auth');

const { email: EMAIL, password: PASSWORD } = account();
const COOKIE = 'studio_session';
const PREFIX = `p9a-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({
    hostname: '127.0.0.1', port: PORT, path: p, method,
    headers: { 'Content-Type': 'application/json', Host: STUDIO, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
  }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b, json: () => { try { return JSON.parse(b); } catch { return null; } } })); });
  r.on('error', reject);
  if (data) r.write(data);
  r.end();
});

// d1: R1 with an MPN. d2: + C1 (no MPN) + one net joining R1.1 and C1.1.
const R1 = { id: 'r1', type: 'resistor', name: 'R1', x: 100, y: 100, value: '10k', partNumber: 'RC0603FR-0710KL' };
const C1 = { id: 'c1', type: 'capacitor', name: 'C1', x: 220, y: 100, value: '100n' };
const d1 = { components: [R1], nets: [], wires: [], texts: [] };
const d2 = {
  components: [R1, C1],
  nets: [{ id: 'vcc', name: 'VCC', connections: [{ componentId: 'r1', pinId: '1' }, { componentId: 'c1', pinId: '1' }] }],
  wires: [], texts: [],
};

(async () => {
  /* ── session ─────────────────────────────────────────────────────────── */
  const signin = await req('POST', '/api/studio/auth/signin', { email: EMAIL, password: PASSWORD });
  const token = (((signin.headers['set-cookie'] || []).join(';')).match(new RegExp(COOKIE + '=([^;]+)')) || [])[1];
  ok(!!token, `session (${signin.status})`);
  if (!token) process.exit(1);
  const cookie = `${COOKIE}=${token}`;

  /* ── seed: a board with two saved designs (two restore points) ───────── */
  const created = await req('POST', '/api/studio/projects', { name: `${PREFIX} board`, mode: 'manual', design: { components: [], nets: [], wires: [], texts: [] } }, cookie);
  const boardId = created.json()?.project?.id;
  ok(created.status === 200 && !!boardId, `board created (${(boardId || '').slice(0, 8)}…, ${created.status})`);
  if (!boardId) process.exit(1);

  try {
    const s1 = await req('PATCH', `/api/studio/projects/${boardId}`, { design: d1 }, cookie);
    const s2 = await req('PATCH', `/api/studio/projects/${boardId}`, { design: d2 }, cookie);
    const r1 = s1.json()?.project?.revision;
    const r2 = s2.json()?.project?.revision;
    ok(s1.status === 200 && s2.status === 200 && r2 === r1 + 1, `two design saves → revisions ${r1},${r2}`);

    /* ── API: list + detail + restore (§9.5) ──────────────────────────── */
    const list1 = await req('GET', `/api/studio/projects/${boardId}/revisions`, null, cookie);
    const rows1 = list1.json()?.revisions || [];
    ok(list1.status === 200 && rows1.length === 2 && rows1[0].revisionNumber === r2 && rows1[1].revisionNumber === r1,
      `revisions list newest-first (${rows1.map((x) => x.revisionNumber).join(',')})`);
    ok(rows1.every((x) => x.id && x.changeSummary && x.createdAt && x.design === undefined),
      'list rows carry id/summary/time but NOT the snapshot itself');

    const det = await req('GET', `/api/studio/projects/${boardId}/revisions/${r1}`, null, cookie);
    const detJson = det.json()?.revision || {};
    ok(det.status === 200 && detJson.revisionNumber === r1 && (detJson.design?.components || []).length === 1,
      `snapshot detail returns the exact saved design (${(detJson.design?.components || []).length} part)`);

    const bad = await req('GET', `/api/studio/projects/${boardId}/revisions/abc`, null, cookie);
    ok(bad.status === 400 && bad.json()?.ok === false, `non-numeric revision → 400 JSON (${bad.status})`);
    const miss = await req('GET', `/api/studio/projects/${boardId}/revisions/99999`, null, cookie);
    ok(miss.status === 404 && /not found/i.test(miss.json()?.error || ''), `unknown revision → 404 JSON (${miss.status})`);
    const rstMiss = await req('POST', `/api/studio/projects/${boardId}/revisions/99999/restore`, {}, cookie);
    ok(rstMiss.status === 404, `restoring an unknown revision → 404 (${rstMiss.status})`);

    const rst = await req('POST', `/api/studio/projects/${boardId}/revisions/${r1}/restore`, {}, cookie);
    const rp = rst.json()?.project || {};
    ok(rst.status === 200 && rp.revision === r2 + 1 && (rp.design?.components || []).length === 1,
      `restore re-applies the snapshot and bumps the revision (${rp.revision})`);
    const list2 = (await req('GET', `/api/studio/projects/${boardId}/revisions`, null, cookie)).json()?.revisions || [];
    ok(list2[0]?.revisionNumber === rp.revision && list2[0]?.changeSummary === `Restored revision ${r1}`,
      `restore writes its own "Restored revision N" row (${list2[0]?.changeSummary || '?'})`);

    /* ── take the board back to d2 so the browser can preview a DIFFERENT state ── */
    const s3 = await req('PATCH', `/api/studio/projects/${boardId}`, { design: d2 }, cookie);
    ok(s3.status === 200 && s3.json()?.project?.revision === rp.revision + 1, 're-save restores d2 as current for the browser pass');

    const out1 = await req('GET', `/api/studio/projects/${boardId}/revisions`, null);
    const out2 = await req('GET', `/api/studio/projects/${boardId}/revisions/${r1}`, null);
    const out3 = await req('POST', `/api/studio/projects/${boardId}/revisions/${r1}/restore`, {});
    ok(out1.status === 401 && out2.status === 401 && out3.status === 401,
      `history routes self-gate signed out (list/detail/restore → ${out1.status}/${out2.status}/${out3.status})`);

    /* ── empty board checklist gate (browser pass needs the id) ────────── */
    const empty = await req('POST', '/api/studio/projects', { name: `${PREFIX} empty`, mode: 'manual', design: { components: [], nets: [], wires: [], texts: [] } }, cookie);
    const emptyId = empty.json()?.project?.id;
    ok(empty.status === 200 && !!emptyId, `empty board created for the checklist gate (${empty.status})`);

    /* ── browser: menu → history → preview → restore + export ──────────── */
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1', '--no-sandbox'] });
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ctx.addCookies([{ name: COOKIE, value: token, domain: '.zaplabs.me', path: '/' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    await page.goto(`${BASE}/app/p/${boardId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-proj-menu', { timeout: 20000 });
    await page.waitForFunction(() => /\d+ parts?/.test(document.querySelector('.ws-stats')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    ok((await page.locator('.ws-stats').innerText()).includes('2 parts'), 'footer reflects the saved board (2 parts)');

    // menu exposes both §9.5 and §9.6 entries, enabled
    await page.click('.ws-proj-menu');
    const menu = page.locator('.ovm-menu');
    ok(await menu.locator('.ovm-item:has-text("Version history")').first().isVisible(), 'menu: Version history… is enabled');
    ok(await menu.locator('.ovm-item:has-text("Version history") .ovm-hint').innerText() === '§9.5', 'menu: history hint reads §9.5');
    ok((await menu.locator('.ovm-item:has-text("Export") .ovm-hint').innerText()) === '§9.6', 'menu: export hint reads §9.6');

    // history dialog — list shape, current chip
    await menu.locator('.ovm-item:has-text("Version history")').click();
    await page.waitForSelector('.dialog[aria-label="Version history"]', { timeout: 10000 });
    await page.waitForSelector('.hist-row', { timeout: 10000 });
    const rowCount = await page.locator('.hist-row').count();
    ok(rowCount >= 4, `history lists ${rowCount} restore points`);
    ok(await page.locator('.hist-row .hist-current-chip').count() === 1, 'exactly one row is marked current');
    ok((await page.locator('.hist-list').innerText()).includes('Restored revision'), 'the API restore row is listed');

    // preview the r1 snapshot (R1 only) → banner + footer swap
    const r1row = page.locator('.hist-row', { hasText: 'Schematic saved' }).last(); // oldest = r1-safe (see note)
    await r1row.locator('.hist-preview').click();
    await page.waitForSelector('.ws-banner-preview', { timeout: 10000 });
    await sleep(120);
    ok((await page.locator('.ws-banner-preview').innerText()).includes('read-only'), 'preview banner announces read-only state');

    // footer shows the SNAPSHOT's counts while previewing (2 parts → 1 part)
    ok((await page.locator('.ws-stats').innerText()).includes('1 part'), 'canvas follows the previewed snapshot (1 part)');

    // exit preview → current design back
    await page.click('.ws-banner-exit');
    await page.waitForSelector('.ws-banner-preview', { state: 'detached', timeout: 8000 });
    await sleep(80);
    ok((await page.locator('.ws-stats').innerText()).includes('2 parts'), 'exit preview restores the current board (2 parts)');

    // restore from the dialog: confirm inline, then the confirm banner
    await page.click('.ws-proj-menu');
    await page.locator('.ovm-item:has-text("Version history")').click();
    await page.waitForSelector('.hist-row', { timeout: 10000 });
    const targetRow = page.locator('.hist-row').nth(1);   // second-newest = the d1 snapshot (newest is "Schematic saved" r after re-save)
    await targetRow.locator('.hist-restore').click();
    await page.waitForSelector('.hist-confirm', { timeout: 8000 });
    await page.click('.hist-confirm-yes');
    await page.waitForSelector('.ws-banner-restored', { timeout: 12000 });
    const bannerTxt = await page.locator('.ws-banner-restored').innerText();
    ok(/restored/i.test(bannerTxt) && /revision \d+/.test(bannerTxt), `restore confirm banner announces the restore ("${bannerTxt.trim().slice(0, 72)}…")`);
    await sleep(150);
    ok((await page.locator('.ws-stats').innerText()).includes('1 part'), 'the canvas now renders the restored snapshot (1 part)');
    const after = await req('GET', `/api/studio/projects/${boardId}`, null, cookie);
    ok(after.json()?.project?.design?.components?.length === 1, 'restore persisted server-side (GET shows 1 part)');
    const list3 = (await req('GET', `/api/studio/projects/${boardId}/revisions`, null, cookie)).json()?.revisions || [];
    ok(list3[0]?.revisionNumber === after.json()?.project?.revision && /Restored revision/.test(list3[0]?.changeSummary || ''),
      'history records the restore as the newest row');
    await page.click('.ws-banner-dismiss');
    await page.waitForSelector('.ws-banner-restored', { state: 'detached', timeout: 8000 });
    ok(true, 'the confirm banner dismisses');

    // export dialog on the restored (R1-only) board — downloads parse
    await page.click('.ws-proj-menu');
    await page.locator('.ovm-item:has-text("Export")').click();
    await page.waitForSelector('.dialog[aria-label="Export"]', { timeout: 10000 });
    const checkTxt = await page.locator('.exp-check-list').innerText();
    ok(checkTxt.includes('1 component on the board') && /Every BOM row has an MPN/.test(checkTxt),
      'checklist derives component/MPN state (1 part, MPN present)');
    ok(/No nets yet/.test(checkTxt), 'checklist warns there are no nets (d1 snapshot has none)');

    const readDownload = async (sel) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click(sel)]);
      const p = await dl.path();
      return { name: dl.suggestedFilename(), text: fs.readFileSync(p, 'utf8') };
    };
    const j = await readDownload('.exp-json');
    const parsed = JSON.parse(j.text);
    ok(parsed.format === 'zaplabs-design' && parsed.version === 1 && parsed.design?.components?.length === 1
      && parsed.name === `${PREFIX} board` && parsed.revision === after.json()?.project?.revision,
      `design JSON parses — format/version/name/revision/design (${j.name})`);
    const nl = await readDownload('.exp-netlist');
    ok(nl.text.includes('comp R1') && nl.text.includes('1 part') && !nl.text.includes('comp C1'),
      `netlist text matches the restored design (${nl.name})`);
    const bomCsv = await readDownload('.exp-bom');
    ok(bomCsv.text.split('\n')[0] === 'Refs,Qty,Type,Value,Footprint,MPN,Manufacturer' && bomCsv.text.includes('RC0603FR-0710KL'),
      `BOM CSV header + MPN row (${bomCsv.name})`);

    // fabrication files are offered once the board is routed; IPC-2581 stays off with its reason
    await page.waitForFunction(() => !document.querySelector('[data-check=pending]'), null, { timeout: 15000 });
    for (const f of ['gerber', 'pnp', 'step', 'stl']) {
      const b = page.locator(`.exp-${f}`);
      ok(await b.count() === 1 && await b.isEnabled(), `fab format offered: ${f}`);
    }
    const ipc = page.locator('.exp-ipc2581');
    ok(await ipc.count() === 1 && await ipc.isDisabled() && /Not offered/.test((await ipc.getAttribute('title')) || ''),
      'IPC-2581 disabled with its reason');
    await page.keyboard.press('Escape');

    // empty board: the checklist hard-gates the downloads
    await page.goto(`${BASE}/app/p/${emptyId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ws-proj-menu', { timeout: 20000 });
    await page.click('.ws-proj-menu');
    await page.locator('.ovm-item:has-text("Export")').click();
    await page.waitForSelector('.dialog[aria-label="Export"]', { timeout: 10000 });
    await page.waitForSelector('.exp-blocked', { timeout: 10000 });
    ok(true, 'empty board: checklist blocks with a visible reason');
    await page.waitForSelector('.exp-dl', { timeout: 10000 });
    const dls = await page.locator('.exp-dl').all();
    const anyEnabled = (await Promise.all(dls.map((b) => b.isEnabled()))).some(Boolean);
    ok(dls.length >= 3 && !anyEnabled, `empty board: all ${dls.length} native download buttons disabled`);
    await page.keyboard.press('Escape');

    ok(errors.length === 0, 'browser: zero console/page errors across history + export flows');
    errors.slice(0, 6).forEach((e) => console.log('    ' + e.slice(0, 160)));
    await browser.close();
  } finally {
    /* ── scoped cleanup ────────────────────────────────────────────────── */
    const list = (await req('GET', '/api/studio/projects', null, cookie)).json()?.projects || [];
    const mine = list.filter((p) => p.name.startsWith(PREFIX));
    let dropped = 0;
    for (const p of mine) { const d = await req('DELETE', `/api/studio/projects/${p.id}`, null, cookie); if (d.status === 200) dropped++; }
    ok(dropped === mine.length, `cleanup: ${dropped}/${mine.length} P9a harness boards deleted`);
  }

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
