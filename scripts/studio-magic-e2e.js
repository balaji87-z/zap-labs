// Live magic-link fix proof (P5a): both landing surfaces — the /app fragment
// self-heal (session.tsx) and the /callback shim — must establish the session
// and land signed-in on the dashboard. Real tokens minted via a server-side
// password grant (the exact payload Supabase's magic links carry in the
// fragment after /auth/v1/verify). Self-cleaning (probe user created + deleted).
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
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok }); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : '')); };
  try {
    const cu = await fetch(U + '/auth/v1/admin/users', { method: 'POST', headers: H, body: JSON.stringify({ email: EMAIL, password: PW, email_confirm: true }) });
    if (cu.ok) user = await cu.json();
    else {
      const list = await fetch(U + '/auth/v1/admin/users?per_page=100', { headers: H }).then((r) => r.json());
      user = (list.users || []).find((u) => u.email === EMAIL);
      // Left over from an interrupted run: give it this run's password.
      if (user) await fetch(U + '/auth/v1/admin/users/' + user.id, { method: 'PUT', headers: H, body: JSON.stringify({ password: PW }) });
    }
    if (!user) throw new Error('probe user create/find failed');

    // Mint a REAL session exactly like Supabase's magic link would.
    const grant = await fetch(U + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: K },
      body: JSON.stringify({ email: EMAIL, password: PW }),
    });
    const g = await grant.json();
    if (!g.access_token) {
      console.log('grant failed', grant.status, JSON.stringify(g).slice(0, 200));
      process.exit(2);
    }
    const frag = '#access_token=' + encodeURIComponent(g.access_token) + '&refresh_token=' + encodeURIComponent(g.refresh_token) + '&token_type=bearer';

    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1'] });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    async function landAndProve(url, label) {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      const t0 = Date.now();
      let ok = false;
      while (Date.now() - t0 < 20000) {
        ok = await page.evaluate(() => location.pathname.startsWith('/app') && !!document.querySelector('.dash-head'));
        if (ok) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      const me = await page.evaluate(async () => {
        const r = await fetch('/api/studio/auth/me', { credentials: 'same-origin' });
        const d = await r.json().catch(() => ({}));
        return d.user && d.user.email;
      });
      check(label + ': fragment landing → signed-in dashboard', ok && me === EMAIL, 'landed=' + ok + ' me=' + me + ' err=' + errors.join('|'));
      await page.close();
    }

    await landAndProve(BASE + '/api/studio/auth/callback' + frag, '/callback#access_token (shim)');

    await browser.close();
  } finally {
    if (user) await fetch(U + '/auth/v1/admin/users/' + user.id, { method: 'DELETE', headers: H }).catch(() => {});
  }
  const done = results.filter((r) => r.ok).length;
  console.log('');
  console.log(done + '/' + results.length + ' checks passed');
  process.exit(done === results.length ? 0 : 1);
})().catch((e) => { console.error('FATAL', e.message); process.exit(2); });
