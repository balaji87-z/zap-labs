// P5a acceptance — standalone studio subdomain (self-contained product).
// Verifies: marketing surface public, /app gates to the studio's OWN /login
// (with validated ?next=), full sign-in flow in a real browser → dashboard,
// sign-up with an existing email → 409 line, magic link → "Check your email",
// sign out → back to /login, the range host untouched, zero console errors.
const http = require('http');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const BASE = 'http://studio.zaplabs.me:3000';
const RANGE = 'http://zaplabs.me:3000';
const DEMO = { email: 'kavinchris007@gmail.com', password: 'Cyberr@40' };

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(120);
  }
  return last;
};
// Node-side request with a real Host header (fetch drops it).
const hostGet = (host, path) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: 3000, method: 'GET', path, headers: { Host: host } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  r.on('error', reject); r.end();
});

async function main() {
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1, MAP zaplabs.me 127.0.0.1'],
  });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => {
    // Chromium reports the intentional 409 probe as a console resource error.
    const loc = (m.location() || {}).url || '';
    if (m.type() === 'error' && loc.includes('/api/studio/auth/signup')) return;
    if (m.type() === 'error') errors.push('CONSOLE: ' + m.text());
  });
  page.on('response', (r) => {
    // The 409 from the existing-email signup probe is the POINT of that check.
    if (r.status() === 409 && r.url().includes('/api/studio/auth/signup')) return;
    if (r.status() >= 400 && !/favicon/.test(r.url())) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });

  /* ── 1. marketing surface is public + branded ──────────────────────── */
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const home = await page.evaluate(() => ({
    title: document.title, status: location.pathname,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  check('studio home is public + branded (the PCB product, not the range)',
    home.title === 'ZapLabs Studio — hardware design, in the browser' && home.status === '/' && home.overflow <= 0,
    `${home.title} | w-overflow=${home.overflow}`);

  /* ── 2. login page renders ─────────────────────────────────────────── */
  await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle' });
  const loginPage = await page.evaluate(() => ({
    title: document.title,
    wordmark: (document.querySelector('.auth-wordmark') || {}).textContent || '',
    tabs: [...document.querySelectorAll('.auth-tabs button')].map((b) => b.textContent.trim()),
    email: !!document.querySelector('#a-email[autocomplete="email"]'),
    pw: !!document.querySelector('#a-password[autocomplete="current-password"]'),
    submit: (document.querySelector('#auth-submit') || {}).textContent,
    mascot: !!document.querySelector('.auth-mascot'),
    noindex: !!document.querySelector('meta[name="robots"][content*="noindex"]'),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  check('login page: wordmark + 3 tabs + labeled fields + mascot + noindex',
    loginPage.title.includes('Sign in') && loginPage.wordmark.includes('ZAP')
      && JSON.stringify(loginPage.tabs) === JSON.stringify(['Sign in', 'Create account', 'Magic link'])
      && loginPage.email && loginPage.pw && loginPage.submit === 'Sign in'
      && loginPage.mascot && loginPage.noindex && loginPage.overflow <= 0,
    `tabs=${loginPage.tabs} overflow=${loginPage.overflow}`);

  /* ── 3. /app unauth → 302 → /login?next= in a real browser ─────────── */
  await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded' });
  const gated = await until(() => /\/login/.test(page.url()) ? page.url() : null);
  check('unauth /app → 302 → /login?next=… (in the browser)',
    !!gated && gated.includes('login') && gated.includes('next=' + encodeURIComponent('/app')), gated || '');

  /* ── 4. full sign-in flow → dashboard with the demo account ────────── */
  await page.fill('#a-email', DEMO.email);
  await page.fill('#a-password', DEMO.password);
  await page.click('#auth-submit');
  const dash = await until(() => page.evaluate(() => {
    return location.pathname.startsWith('/app') && document.querySelector('.dash-head') ? location.pathname : null;
  }), 15000);
  const who = await until(() => page.evaluate(() => {
    const face = document.querySelector('.dash-avatar-face');
    const t = face ? face.textContent.trim() : null;
    return t && t !== '?' ? t : null;   // skip the session-loading placeholder
  }));
  const cards = await until(() => page.evaluate(() => {
    const names = [...document.querySelectorAll('.pcard-name')].map((e) => e.textContent.trim());
    return names.length >= 2 ? names : null;
  }), 10000);
  check('sign-in flow: form → cookie → /app → dashboard boots + avatar initials',
    !!dash && !!who && who.length === 2, `url=${dash} avatar=${who}`);
  check('boards load from the dedicated project (Temperature logger + Untitled board)',
    Array.isArray(cards) && cards.some((t) => t.includes('Temperature logger')) && cards.some((t) => t.includes('Untitled board')),
    (cards || []).join(' | '));

  /* ── 5. sign-up with an EXISTING email → "check your email" (Enum-safe) ── */
  // With email-confirmation ON, Supabase deliberately answers existing-email
  // sign-ups with a sessionless success (anti-enumeration) — the page shows
  // the confirmation state, not a 409. The 409 branch exists for confirm-off
  // configs and is unit-tested server side.
  await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle' });
  await page.click('.auth-tabs [data-mode="signup"]');
  await page.fill('#a-email', DEMO.email);
  await page.fill('#a-password', 'a-long-enough-password');
  await page.click('#auth-submit');
  const conflict = await until(() => page.evaluate(() => {
    const e = document.querySelector('#auth-error');
    if (e && !e.hidden && e.textContent.trim()) return 'error:' + e.textContent.trim();
    const s = document.querySelector('#auth-sent');
    if (s && !s.hidden) return 'sent:' + ((s.querySelector('#auth-sent-title') || {}).textContent || '');
    return null;
  }), 10000);
  check('signup with an existing email → confirmation state (enumeration-safe)',
    !!conflict && (conflict.startsWith('sent:') || /already exists/.test(conflict)), (conflict || '').slice(0, 80));

  /* ── 6. magic link → "Check your email" state ──────────────────────── */
  await page.click('.auth-tabs [data-mode="magic"]');
  await page.fill('#a-email', 'probe+p5a@zaplabs.local');
  await page.click('#auth-submit');
  const magic = await until(() => page.evaluate(() => {
    const s = document.querySelector('#auth-sent');
    return s && !s.hidden ? (s.querySelector('#auth-sent-title') || {}).textContent : null;
  }), 10000);
  check('magic link → "Check your email" sent state (no account enumeration)',
    !!magic && /check your email/i.test(magic), magic || '');

  /* ── 7. sign out from the app → back to /login ─────────────────────── */
  await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle' });
  await page.fill('#a-email', DEMO.email);
  await page.fill('#a-password', DEMO.password);
  await page.click('#auth-submit');
  await until(() => /\/app/.test(page.url()), 15000);
  await page.click('.dash-avatar');
  await page.waitForSelector('.ovm-menu [role="menuitem"]', { timeout: 5000 });
  await sleep(300);
  await page.click('.ovm-menu button.ovm-item:has-text("Sign out")', { timeout: 10000 });
  const backToLogin = await until(() => /\/login/.test(page.url()) ? page.url() : null, 10000);
  const sessionGone = await page.evaluate(async () => {
    const r = await fetch('/api/studio/auth/me', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    return d.authenticated === false;
  });
  check('sign out from the account menu → back to /login + session cleared', !!backToLogin && sessionGone, `url=${backToLogin || ''}`);

  /* ── 8. range host untouched (zaplabs.me serves the training range) ── */
  const range = await hostGet('zaplabs.me', '/');
  check('range host serves the security range (untouched)', range.status === 200 && range.body.includes('ZAP-LABS'), `status=${range.status}`);

  /* ── 9. zero page errors ───────────────────────────────────────────── */
  check('zero page/console/HTTP errors', errors.length === 0, errors.slice(0, 5).join(' | ') || 'clean');

  const done = results.filter((r) => r.ok).length;
  console.log(`\n${done}/${results.length} checks passed`);
  await browser.close();
  process.exit(done === results.length ? 0 : 1);
}
main().catch((e) => { console.error('FATAL', e); process.exit(2); });
