// P8e acceptance — analytics events (plan: primary CTAs, form submits,
// "Try this prompt") + the first-party sink.
// Browser: the stub zsTrack exists; a real in-page click on a non-navigating
// CTA lands in window.__zsEvents WITH its href and beacons to
// /api/studio/track as { event } ONLY (privacy — no href/prompt on the wire);
// the cross-page CTA beacons too; the contact form emits contact_invalid on a
// bad submit and contact_submit (with topic) on a good one, with the API
// intercepted so nothing is stored; a tool page's "Try this prompt" link fires
// BOTH tool_prompt and studio_open beacons before its hard navigation.
// HTTP: the sink answers 204 for valid events, 400 for missing ones, 404 to
// GET. Static: the CTA/prompt hooks and the form-tracking wiring are present
// in the served sources. Zero console errors throughout.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');
const BASE = 'http://studio.zaplabs.me:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
let total = 0;
const ok = (c, label) => { total++; console.log((c ? '  ✓ ' : '  ✗ ') + label); if (!c) fail++; };

const fetchText = (p, method = 'GET') => new Promise((resolve, reject) => {
  const r = http.request({
    hostname: '127.0.0.1', port: 3000, path: p, method,
    // Host must live INSIDE headers — a top-level Host option is ignored and
    // the request would silently fall through to the main zaplabs.me site.
    headers: { Host: 'studio.zaplabs.me', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
  }, (res) => {
    let b = '';
    res.on('data', (c) => { b += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  r.on('error', reject);
  if (method === 'POST') r.write(JSON.stringify({ event: 'hero' }));
  r.end();
});

(async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  // Capture every beacon; keep the contact API out of the real inbox.
  const beacons = [];
  await page.route('**/api/studio/track', async (route) => {
    try { beacons.push(JSON.parse(route.request().postData() || '{}')); } catch (e) { beacons.push({ _raw: route.request().postData() }); }
    await route.fulfill({ status: 204, contentType: 'text/plain', body: '' });
  });
  await page.route('**/api/studio/contact', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"ok":true}',
  }));

  /* ── the stub + a real click on a non-navigating CTA ───────────────────── */
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await sleep(300);
  const hasStub = await page.evaluate(() => typeof window.zsTrack === 'function');
  ok(hasStub, 'window.zsTrack is wired on the home page');

  await page.click('a[data-track="hero_how"]');       // #story — stays on page
  await sleep(350);
  const hero = await page.evaluate(() => (window.__zsEvents || []).map((e) => e.event));
  ok(hero.includes('hero_how'), `hero_how click records in __zsEvents (${hero.slice(0, 3).join(',')})`);
  const heroHref = await page.evaluate(() => {
    const e = (window.__zsEvents || []).find((x) => x.event === 'hero_how');
    return e && e.href;
  });
  ok(heroHref === '#story', `event carries its href (${heroHref})`);
  const b0 = beacons.filter((b) => b.event === 'hero_how');
  ok(b0.length === 1, `beacon sent to /api/studio/track (${beacons.length} captured)`);
  ok(b0.length === 1 && Object.keys(b0[0]).join(',') === 'event',
    `beacon payload is event-name-only — no href on the wire (${JSON.stringify(b0[0] || {})})`);

  /* ── cross-page primary CTA beacons before barba takes over ───────────── */
  await page.click('a[data-track="cta_contact"]');
  await page.waitForFunction(() => (window.__zsEvents || []).some((e) => e.event === 'cta_contact'), null, { timeout: 5000 }).catch(() => {});
  await sleep(400);
  ok(beacons.some((b) => b.event === 'cta_contact'), 'cross-page CTA (cta_contact) beacons');
  await page.waitForURL('**/contact.html', { timeout: 8000 }).catch(() => {});

  /* ── form submits: invalid then valid (API intercepted) ────────────────── */
  await page.waitForSelector('#contact-form', { timeout: 8000 });
  // Wait for the contact page module's init (site.js stamps data-page-ready)
  // so the click can't race the dynamic import. Then pre-scroll and let Lenis
  // settle: clicking cold raced the smooth scroll (rect keeps moving →
  // "not stable"), and the consent banner overlays the button's center, so a
  // forced click would dispatch onto the banner instead of the button. A
  // plain click after settling re-verifies the hit target and retries.
  await page.waitForSelector('main[data-page-ready="contact"]', { timeout: 8000 });
  const submitSel = '#contact-form button[type="submit"]';
  await page.locator(submitSel).scrollIntoViewIfNeeded();
  await sleep(400);
  await page.click(submitSel, { timeout: 10000 });
  await page.waitForFunction(
    () => (window.__zsEvents || []).some((e) => e.event === 'contact_invalid'),
    null, { timeout: 3000 },
  ).catch(() => {});
  const afterBad = await page.evaluate(() => (window.__zsEvents || []).map((e) => e.event));
  ok(afterBad.includes('contact_invalid'), `empty submit → contact_invalid (${afterBad.filter((e) => e.startsWith('contact')).join(',')})`);

  await page.fill('#c-name', 'P8e Harness');
  await page.fill('#c-email', 'p8e@example.com');
  await page.selectOption('#c-topic', 'feedback');
  await page.fill('#c-message', 'Analytics sink check from the phase harness.');
  await page.click(submitSel, { timeout: 10000 });
  await page.waitForFunction(() => {
    const f = document.querySelector('#contact-form');
    return f && f.hidden;
  }, null, { timeout: 8000 }).catch(() => {});
  const afterGood = await page.evaluate(() => (window.__zsEvents || [])
    .filter((e) => e.event === 'contact_submit').map((e) => e.topic));
  ok(afterGood.length === 1, `valid submit → contact_submit with topic (${afterGood[0] || 'none'})`);
  ok(beacons.some((b) => b.event === 'contact_submit'), 'contact_submit beacons too');

  /* ── "Try this prompt": tool_prompt + studio_open before hard nav ─────── */
  await page.goto(BASE + '/tools/trace-width.html', { waitUntil: 'load' });
  await sleep(300);
  const before = beacons.length;
  await page.click('a[data-track="tool_prompt"]');
  const t0 = Date.now();
  while (Date.now() - t0 < 4000
    && !(beacons.slice(before).some((b) => b.event === 'tool_prompt')
      && beacons.slice(before).some((b) => b.event === 'studio_open'))) await sleep(100);
  const promptBeacons = beacons.slice(before).map((b) => b.event);
  ok(promptBeacons.includes('tool_prompt'), `"Try this prompt" click beacons tool_prompt (${promptBeacons.join(',') || 'none'})`);
  ok(promptBeacons.includes('studio_open'), `studio entry reports studio_open (${promptBeacons.join(',') || 'none'})`);

  ok(errors.length === 0, 'browser: no console/page errors');
  errors.forEach((e) => console.log('    ' + e.slice(0, 160)));
  await browser.close();

  /* ── the sink over HTTP ────────────────────────────────────────────────── */
  const good = await fetchText('/api/studio/track', 'POST');
  const bad = await new Promise((resolve, reject) => {
    const r = http.request({
      hostname: '127.0.0.1', port: 3000, path: '/api/studio/track', method: 'POST',
      headers: { Host: 'studio.zaplabs.me', 'Content-Type': 'application/json' },
    }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    r.on('error', reject);
    r.end(JSON.stringify({}));
  });
  const get = await fetchText('/api/studio/track');
  ok(good.status === 204, `POST a valid event → 204 (${good.status})`);
  ok(bad.status === 400, `POST {} → 400 (${bad.status})`);
  ok(get.status === 404, `GET is not a route → 404 (${get.status})`);

  /* ── hooks + wiring present in the served sources ─────────────────────── */
  const idx = await fetchText('/');
  const idxHooks = ['data-track="hero"', 'data-track="cta_band"', 'data-track="cta_contact"']
    .filter((h) => !idx.body.includes(h));
  ok(idxHooks.length === 0, `home carries the primary CTA hooks${idxHooks.length ? ` — missing ${idxHooks.join(', ')}` : ''}`);
  const promptPages = [
    ['/docs/getting-started.html', 'data-track="docs_prompt"'],
    ['/journal/pin-accurate-schematics.html', 'data-track="journal_prompt"'],
    ['/tools/trace-width.html', 'data-track="tool_prompt"'],
  ];
  const missing = [];
  for (const [p, hook] of promptPages) {
    const r = await fetchText(p);
    if (!r.body.includes(hook)) missing.push(`${p}:${hook}`);
  }
  ok(missing.length === 0, `"Try this prompt" hooks on docs + journal + tools${missing.length ? ` — ${missing.join(', ')}` : ''}`);
  const cjs = await fetchText('/js/pages/contact.js');
  ok(cjs.body.includes("zsTrack?.('contact_submit'") && cjs.body.includes("zsTrack?.('contact_invalid'"),
    'served contact.js tracks both submit outcomes');

  console.log(fail ? `${fail} FAILED (${total - fail}/${total})` : `ALL PASS (${total}/${total})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
