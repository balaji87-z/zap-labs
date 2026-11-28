// P7e acceptance — Bill of materials / sourcing (spec §10.12).
// Browser: the project menu opens the BOM — parts group into rows by
// type+value+footprint+MPN with quantities and natural-sorted designators,
// groups without a part number carry a chip and a count in the summary,
// distributor links + find-alternates open catalog searches with the right
// query, CSV export downloads a slugified file with a stable header, and
// "Fix missing with agent" closes the dialog, expands the agent dock and
// hands over a prompt listing only the missing groups. The Inspector's
// Sourcing section now links the same catalog searches per part.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p7e-bom-verify.js
const { open, tally, sleep } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const fs = require('fs');
const design = {
  components: [
    { id: 'r1', type: 'resistor', name: 'R?', x: 200, y: 200, value: '10k', footprint: '0603', partNumber: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
    { id: 'r2', type: 'resistor', name: 'R?', x: 200, y: 260, value: '10k', footprint: '0603', partNumber: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
    { id: 'r3', type: 'resistor', name: 'R?', x: 200, y: 320, value: '10k', footprint: '0603' },
    { id: 'd1', type: 'led', name: 'D?', x: 420, y: 200, value: 'red', footprint: '0603', partNumber: 'WP7113GD' },
    { id: 'u1', type: 'mcu', name: 'U?', x: 420, y: 320, value: 'ESP32-WROOM-32', footprint: 'MODULE' },
  ],
  nets: [],
  wires: [],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design, project: { name: 'P7e BOM harness', mode: 'manual' } });
  const { page } = h;
  const errors = h.errors;

  try {
    /* ── project menu → Bill of materials… ────────────────────────────────── */
    await page.click('button[aria-label="Project menu"]');
    await page.waitForSelector('.ovm-menu', { timeout: 4000 });
    const items = await page.locator('.ovm-menu .ovm-item').allTextContents();
    ok(items.some((t) => t.includes('Bill of materials…')), `menu carries Bill of materials… (${items.length} items)`);
    await page.locator('.ovm-menu .ovm-item', { hasText: 'Bill of materials…' }).click();
    await page.waitForSelector('.bom-panel', { timeout: 5000 });
    ok(true, 'BOM dialog opens from the project menu');

    /* ── summary + grouped table ──────────────────────────────────────────── */
    const sum = (await page.textContent('.bom-sum')) || '';
    ok(sum === '4 groups · 5 parts', `summary counts groups and parts (${sum})`);
    const miss = (await page.textContent('.bom-missing')) || '';
    ok(miss === '2 of 4 groups missing MPN', `missing-MPN chip counts groups (${miss})`);
    const head = await page.locator('.bom-table th').allTextContents();
    ok(head.join('|') === 'Qty|Refs|Part|MPN|Distributors|Alternates', `table columns (${head.join('|')})`);

    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.bom-table tbody .bom-row')].map((tr) => ({
        qty: tr.querySelector('.bom-qty')?.textContent || '',
        refs: tr.querySelector('.bom-refs')?.textContent || '',
        part: tr.querySelector('.bom-part')?.textContent || '',
        mpn: tr.querySelector('.bom-mpn')?.textContent || '',
        missing: !!tr.querySelector('.bom-mpn-missing'),
        lcsc: tr.querySelector('.bom-src a')?.getAttribute('href') || '',
        target: tr.querySelector('.bom-src a')?.getAttribute('target') || '',
        rel: tr.querySelector('.bom-src a')?.getAttribute('rel') || '',
        alt: tr.querySelector('.bom-alt a')?.getAttribute('href') || '',
      })));
    ok(rows.length === 4, `table: four groups (${rows.length})`);
    ok(rows.map((r) => r.refs).join('|') === 'D1|R1 R2|R3|U1',
      `natural designator order (${rows.map((r) => r.refs).join('|')})`);
    ok(rows[1].qty === '2' && rows[1].mpn === 'RC0603FR-0710KL' && !rows[1].missing,
      `keyed pair collapses to qty 2 with its MPN (${rows[1].qty} · ${rows[1].mpn})`);
    ok(rows[2].missing && rows[3].missing && !rows[0].missing,
      'missing-MPN chips sit on the bare resistor and MCU only');
    ok(rows[1].part.includes('resistor') && rows[1].part.includes('10k') && rows[1].part.includes('0603'),
      `part cell shows type + value + footprint (${rows[1].part})`);
    ok(rows[1].lcsc.includes('q=RC0603FR-0710KL') && rows[1].target === '_blank' && rows[1].rel.includes('noreferrer'),
      `LCSC link searches the part number (${rows[1].lcsc})`);
    ok(decodeURIComponent(rows[2].alt).includes('search/resistor 10k 0603'),
      `alternates fall back to type+value+footprint (${decodeURIComponent(rows[2].alt)})`);

    /* ── CSV export downloads a slugified, stable file ────────────────────── */
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      page.click('.bom-export'),
    ]);
    const fname = dl.suggestedFilename();
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    const lines = csv.trim().split('\n');
    ok(fname === 'p7e-bom-harness-bom.csv', `CSV filename slugifies the project (${fname})`);
    ok(lines[0] === 'Refs,Qty,Type,Value,Footprint,MPN,Manufacturer' && lines.length === 5,
      `CSV header stable, one line per group (${lines.length} lines)`);
    ok(lines.includes('R1 R2,2,resistor,10k,0603,RC0603FR-0710KL,Yageo')
      && lines.includes('D1,1,led,red,0603,WP7113GD,')
      && lines.includes('R3,1,resistor,10k,0603,,')
      && lines.includes('U1,1,mcu,ESP32-WROOM-32,MODULE,,'),
      'CSV rows carry quantities, MPNs and honest empty cells');

    /* ── Fix missing with agent hands over only the missing groups ────────── */
    ok((await page.locator('.bom-fix').isEnabled()), 'Fix with agent is enabled while groups miss MPNs');
    await page.click('.bom-fix');
    await page.waitForSelector('.bom-panel', { state: 'detached', timeout: 4000 });
    ok((await page.locator('.bom-panel').count()) === 0, 'hand-off closes the dialog');
    ok((await page.locator('.dock-left:not(.rail)').count()) === 1, 'agent dock expands');
    const promptOk = await page.waitForFunction(() => {
      const b = [...document.querySelectorAll('.agent-bubble.user')].map((e) => e.textContent || '');
      const last = b[b.length - 1] || '';
      return /missing MPN/.test(last) && last.includes('(R3)') && last.includes('(U1)') && !last.includes('(R1)');
    }, null, { timeout: 8000 }).then(() => true).catch(() => false);
    ok(promptOk, 'agent prompt lists the missing groups (R3 · U1) and spares the keyed ones');

    /* ── Inspector sourcing now links the same catalog searches ───────────── */
    await page.click('#ptab-objects');
    await page.waitForSelector('.obj-tree', { timeout: 5000 });
    await page.locator('.obj-row[data-kind="parts"]:has(.obj-name:text-is("R1"))').click();
    await sleep(250);
    if (await page.locator('.insp-wrap').isHidden()) await page.click('.panel-insp-toggle');
    const secOpen = await page.getAttribute('.insp-sec[data-sec="sourcing"] .insp-sec-head', 'aria-expanded');
    if (secOpen !== 'true') await page.locator('.insp-sec[data-sec="sourcing"] .insp-sec-head').click();
    await page.waitForSelector('.insp-sec[data-sec="sourcing"] .insp-sec-body a[href*="lcsc.com"]', { timeout: 5000 });
    const src = await page.evaluate(() => {
      const body = document.querySelector('.insp-sec[data-sec="sourcing"] .insp-sec-body');
      return {
        links: [...body.querySelectorAll('a')].map((a) => a.href),
        note: body.querySelector('.insp-note')?.textContent || '',
      };
    });
    ok(src.links.some((h) => h.includes('lcsc.com') && h.includes('RC0603FR-0710KL'))
      && src.links.some((h) => h.includes('digikey.com'))
      && src.links.some((h) => h.includes('mouser.com')),
      `sourcing section searches all three catalogs (${src.links.length} links)`);
    ok(/BOM panel/.test(src.note), `sourcing note points at the BOM panel (${src.note.slice(0, 60)}…)`);

    ok(errors.length === 0 && h.unhandled.length === 0, `no console errors, no unanswered requests (${[...errors, ...h.unhandled].join(' | ') || 'clean'})`);
  } finally {
    await h.close();
  }
  process.exit(done('P7e bill of materials') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
