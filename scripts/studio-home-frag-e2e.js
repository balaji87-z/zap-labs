// Live fragment landing proof (P5a): a magic link that resolves to the Site
// URL (studio home) with the session in the fragment must self-heal into the
// app (chrome.js). Real tokens via a server-side password grant. Self-cleaning.
const crypto = require('crypto');
const { chromium } = require('playwright');
const { setting, BASE } = require('./harness-auth');

const U = setting('STUDIO_SUPABASE_URL');
const K = setting('STUDIO_SUPABASE_SERVICE_KEY');
const H = { 'Content-Type': 'application/json', apikey: K, Authorization: 'Bearer ' + K };
const EMAIL = 'magic-e2e@zaplabs.local';
// The probe user lives for one run, so its password is made up each time.
const PW = crypto.randomBytes(18).toString('base64url') + 'aA1!';

(async () => {
  let user = null;
  let ok = false, me = null;
  try {
    let list = await fetch(U + '/auth/v1/admin/users?per_page=100', { headers: H }).then((r) => r.json());
    user = (list.users || []).find((x) => x.email === EMAIL);
    if (!user) {
      const cu = await fetch(U + '/auth/v1/admin/users', { method: 'POST', headers: H, body: JSON.stringify({ email: EMAIL, password: PW, email_confirm: true }) });
      if (!cu.ok) throw new Error('create failed: ' + (await cu.text()));
      user = await cu.json();
    } else {
      // Left over from an interrupted run: give it this run's password.
      await fetch(U + '/auth/v1/admin/users/' + user.id, { method: 'PUT', headers: H, body: JSON.stringify({ password: PW }) });
    }
    const grant = await fetch(U + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: K }, body: JSON.stringify({ email: EMAIL, password: PW }) });
    const g = await grant.json();
    if (!g.access_token) throw new Error('grant failed: ' + grant.status);
    const frag = '#access_token=' + encodeURIComponent(g.access_token) + '&refresh_token=' + encodeURIComponent(g.refresh_token) + '&token_type=bearer';

    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1'] });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    // hit the studio home with the fragment — the exact landing of an
    // allowlist-mismatched (Site URL fallback) magic link
    await page.goto(BASE + '/' + frag, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      // Navigation (fragment self-heal → /app) can destroy the context mid-poll.
      try {
        ok = await page.evaluate(() => location.pathname.startsWith('/app') && !!document.querySelector('.dash-head'));
      } catch { ok = false; }
      if (ok) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    me = await page.evaluate(async () => {
      const r = await fetch('/api/studio/auth/me', { credentials: 'same-origin' });
      const d = await r.json().catch(() => ({}));
      return d.user && d.user.email;
    });
    await browser.close();
  } finally {
    if (user) await fetch(U + '/auth/v1/admin/users/' + user.id, { method: 'DELETE', headers: H }).catch(() => {});
  }
  console.log('home#fragment → signed-in /app dashboard:', ok ? 'PASS' : 'FAIL', '| me=' + me);
  process.exit(ok && me === EMAIL ? 0 : 1);
})().catch((e) => { console.error('FATAL', e.message); process.exit(2); });
