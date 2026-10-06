// P5d acceptance — Journal §7.3–7.4: index (featured/list/search/chips/sort/
// empty-state/cursor-follow thumbnails) + generated articles (TOC scroll-spy,
// code copy, share, prompt CTA, FAQ accordion, related, Article/FAQ schema).
// Public pages — no session needed. Zero seeding, zero cleanup.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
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
const hostGet = (host, path) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: 3000, method: 'GET', path, headers: { Host: host } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  r.on('error', reject); r.end();
});

async function main() {
  // Server-side: pages public on the studio host, isolated from the range.
  const idx = await hostGet('studio.zaplabs.me', '/journal.html');
  const pretty = await hostGet('studio.zaplabs.me', '/journal');
  const art = await hostGet('studio.zaplabs.me', '/journal/agent-drafts-you-steer.html');
  const range = await hostGet('zaplabs.me', '/journal.html');
  check('server: journal.html + pretty /journal + article all 200',
    idx.status === 200 && pretty.status === 200 && art.status === 200,
    `${idx.status}/${pretty.status}/${art.status}`);
  check('server: article carries Article + FAQPage schema',
    art.body.includes('"@type":"Article"') && art.body.includes('"@type":"FAQPage"'));
  check('server: range host → 404 (isolation)', range.status === 404, `${range.status}`);

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'] });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  // The local harness origin is http (production is https), so
  // navigator.clipboard is unavailable. Shim it deterministically — the
  // module's copy paths are exactly what this harness verifies.
  await ctx.addInitScript(() => {
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      const store = [];
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: (t) => { store.push(String(t)); window.__zsCopied = store; return Promise.resolve(); } },
        configurable: true,
      });
    }
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  pg.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  pg.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`); });

  try {
    /* ── index ── */
    await pg.goto(`${BASE}/journal`, { waitUntil: 'networkidle' });
    const indexState = await until(() => pg.evaluate(() => {
      const feat = document.querySelector('.jn-feat-card');
      if (!feat) return null;
      return {
        feat: (document.querySelector('.jn-feat-title') || {}).textContent,
        rows: document.querySelectorAll('.jn-row').length,
        chips: [...document.querySelectorAll('#jn-chips .chip-filter')].map((c) => c.textContent.trim()),
        motif: document.querySelectorAll('.jn-feat-thumb .motif').length,
        nav: !!document.querySelector('.site-nav a[data-nav="journal"][aria-current="page"]'),
      };
    }));
    check('index: featured + list + category chips + motif + nav scoped',
      !!indexState && indexState.rows === 2 && indexState.chips.length === 3 && indexState.motif === 1 && indexState.nav,
      indexState ? `feat="${String(indexState.feat).slice(0, 34)}…" rows=${indexState.rows}` : 'never rendered');

    // chips filter → Checks → featured becomes the ERC post
    await pg.evaluate(() => [...document.querySelectorAll('#jn-chips .chip-filter')].find((c) => c.textContent.trim() === 'Checks').click());
    const chipFiltered = await until(() => pg.evaluate(() => {
      const t = (document.querySelector('.jn-feat-title') || {}).textContent || '';
      return t.includes('ERC') ? t : null;
    }));
    check('index: category chip filters (Checks → ERC post)', !!chipFiltered, String(chipFiltered || '').slice(0, 40));
    await pg.evaluate(() => [...document.querySelectorAll('#jn-chips .chip-filter')].find((c) => c.textContent.trim() === 'Checks').click());

    // search → no match → empty state + reset
    await pg.fill('#jn-q', 'zzzz-nothing-matches');
    const emptyState = await until(() => pg.evaluate(() => !document.querySelector('#jn-empty').hidden));
    await pg.click('#jn-empty-reset');
    const recovered = await until(() => pg.evaluate(() => document.querySelectorAll('.jn-row').length === 2));
    check('index: search empty state + Clear filters recovers', !!emptyState && !!recovered);

    // sort: Oldest → featured becomes the ERC post (2026-09-28)
    await pg.evaluate(() => document.querySelector('[data-sort="old"]').click());
    const sorted = await until(() => pg.evaluate(() => {
      const t = (document.querySelector('.jn-feat-title') || {}).textContent || '';
      return t.includes('ERC') ? t : null;
    }));
    await pg.evaluate(() => document.querySelector('[data-sort="new"]').click());
    check('index: sort Oldest re-orders the featured post', !!sorted);

    // cursor-follow thumbnail
    const row = await pg.$('.jn-row');
    const b = await row.boundingBox();
    await pg.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await sleep(700);
    const follow = await pg.evaluate(() => {
      const f = document.querySelector('#jn-float');
      return { visible: !f.hidden, svg: !!f.querySelector('svg'), moved: /translate\(/.test(f.style.transform) };
    });
    check('index: cursor-follow thumbnail appears with motif + transform', follow.visible && follow.svg && follow.moved, JSON.stringify(follow));

    /* ── article ── */
    await pg.goto(`${BASE}/journal/agent-drafts-you-steer`, { waitUntil: 'networkidle' });
    const artState = await until(() => pg.evaluate(() => {
      const h1 = document.querySelector('h1');
      if (!h1) return null;
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent).join(' ');
      return {
        title: h1.textContent,
        byline: !!document.querySelector('.art-byline'),
        toc: document.querySelectorAll('.art-toc a[data-toc]').length,
        code: document.querySelectorAll('.code-block').length,
        formula: document.querySelectorAll('.formula').length,
        callout: document.querySelectorAll('.callout').length,
        quote: document.querySelectorAll('.art-quote').length,
        prompt: (document.querySelector('.prompt-cta a') || {}).getAttribute ? document.querySelector('.prompt-cta a').getAttribute('href') : '',
        faq: document.querySelectorAll('.art-faq .accordion-item').length,
        related: document.querySelectorAll('.rel-card').length,
        articleLd: ld.includes('"@type":"Article"') && ld.includes('"@type":"FAQPage"'),
      };
    }), 15000);
    check('article: byline + TOC + code/callout blocks',
      !!artState && artState.byline && artState.toc >= 3 && artState.code >= 2 && artState.callout >= 1,
      artState ? `toc=${artState.toc} code=${artState.code} callout=${artState.callout}` : 'never rendered');
    check('article: prompt CTA deep-links to /app/new?prompt=…',
      !!artState && artState.prompt.startsWith('/app/new?prompt=') && decodeURIComponent(artState.prompt).includes('DHT22'),
      String(artState && artState.prompt).slice(0, 64));
    check('article: FAQ (3) + related (3) + Article/FAQ schema', !!artState && artState.faq === 3 && artState.related === 3 && artState.articleLd);

    // TOC scroll-spy follows an anchor jump
    await pg.evaluate(() => document.querySelector('.art-toc a[data-toc="diff"]').click());
    const spy = await until(() => pg.evaluate(() => {
      const cur = document.querySelector('.art-toc a[aria-current="true"]');
      return cur && cur.dataset.toc === 'diff' ? cur.dataset.toc : null;
    }), 8000);
    check('article: TOC scroll-spy marks the section reached', !!spy, String(spy));

    // code copy button
    await pg.evaluate(() => document.querySelector('[data-copy]').scrollIntoView({ block: 'center' }));
    await sleep(400);
    await pg.evaluate(() => document.querySelector('[data-copy]').click());
    const copied = await until(() => pg.evaluate(() => document.querySelector('[data-copy]').textContent === 'Copied'
      && (window.__zsCopied || []).some((t) => t.includes('you ›'))));
    check('article: code block copy works (content recorded)', !!copied);

    // share copy link
    await pg.evaluate(() => document.querySelector('[data-share="copy"]').scrollIntoView({ block: 'center' }));
    await sleep(400);
    await pg.evaluate(() => document.querySelector('[data-share="copy"]').click());
    const shared = await until(() => pg.evaluate(() => (document.querySelector('[data-share-status]') || {}).textContent === 'Link copied'
      && (window.__zsCopied || []).some((t) => t.includes('/journal/agent-drafts-you-steer'))));
    check('article: share row copies the link with status feedback', !!shared);

    // FAQ accordion opens
    await pg.evaluate(() => document.querySelector('.art-faq .accordion-trigger').scrollIntoView({ block: 'center' }));
    await sleep(400);
    await pg.evaluate(() => document.querySelector('.art-faq .accordion-trigger').click());
    const faqOpen = await pg.evaluate(() => document.querySelector('.art-faq .accordion-trigger').getAttribute('aria-expanded') === 'true');
    check('article: FAQ accordion opens', faqOpen);

    // barba visit from home keeps the module contracts
    await pg.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pg.evaluate(() => document.querySelector('.site-nav a[data-nav="journal"]').click());
    await pg.waitForURL('**/journal.html', { timeout: 15000 });
    const viaBarba = await until(() => pg.evaluate(() => {
      const c = document.querySelector('[data-page="journal"]');
      return c && c.dataset.jnMounted === '1' && document.querySelectorAll('.jn-row').length === 2;
    }), 12000);
    check('barba: home → Journal visit boots the module', !!viaBarba);

    // night + overflow sweeps
    await pg.evaluate(() => { localStorage.setItem('zs-theme', 'night'); });
    await pg.reload({ waitUntil: 'networkidle' });
    const nightBg = await pg.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const over = async (w) => {
      await pg.setViewportSize({ width: w, height: 900 });
      await sleep(220);
      return pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    };
    const o360 = await over(360); const o768 = await over(768); const o1280 = await over(1280); const o1920 = await over(1920);
    check('night + no h-overflow at 360/768/1280/1920', /rgb\((2\d|3\d)/.test(nightBg) && o360 <= 0 && o768 <= 0 && o1280 <= 0 && o1920 <= 0,
      `${nightBg} | ${o360}/${o768}/${o1280}/${o1920}`);

    check('journal: zero page/console/HTTP errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('harness completed without throwing', false, String(e && e.message).slice(0, 120));
  } finally {
    await ctx.close();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.filter((r) => r.ok).length}/${results.length})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
