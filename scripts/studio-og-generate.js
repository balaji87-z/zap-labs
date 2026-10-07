// P8d — per-page Open Graph images (1200×630) for the studio site.
// Renders a warm-branded card (zap mark + wordmark + section eyebrow + the
// page's own og:title/description, DM Sans/Fraunces/JetBrains Mono as the
// site itself) and screenshots one PNG per canonical public page to
// studio/site/img/og/<slug>.jpg — the images og:image/twitter:image point at.
//
// Usage: node scripts/studio-og-generate.js   (studio server must be up)
// Regenerate after copy changes; studio-p8d-seo-verify.js pins the result.
const fs = require('fs');
const path = require('path');
const { chromium } = require('/var/labsstorage/home/Kavinharish/zap-labs/node_modules/playwright');

const SITE = path.join(__dirname, '..', 'studio', 'site');
const OUT = path.join(SITE, 'img', 'og');
const TMP = path.join(SITE, 'og-build.html');   // same-origin host for the webfonts
const BASE = 'http://studio.zaplabs.me:3000';

const EYEBROW = {
  '': 'AI-ASSISTED PCB DESIGN',
  docs: 'DOCS',
  journal: 'JOURNAL',
  tools: 'TOOLS',
  projects: 'GALLERY',
  contact: 'CONTACT',
  login: 'SIGN IN',
  privacy: 'PRIVACY',
  terms: 'TERMS',
  'styleguide.html': 'STYLE GUIDE',
};

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'vendor' || e.name === 'node_modules' || e.name === 'img' || e.name === 'fonts') return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : (e.name.endsWith('.html') ? [p] : []);
  });
}

function meta(html, prop, name) {
  const re = prop
    ? new RegExp(`<meta property="${prop}" content="([^"]*)"`)
    : new RegExp(`<meta name="${name}" content="([^"]*)"`);
  const m = html.match(re);
  return m ? m[1] : '';
}

function pages() {
  return walk(SITE)
    .filter((f) => {
      const rel = path.relative(SITE, f);
      return rel !== '404.html' && rel !== 'project.html';   // noindex + dynamic
    })
    .map((f) => {
      const rel = path.relative(SITE, f).replace(/\\/g, '/');
      const html = fs.readFileSync(f, 'utf8');
      const canon = (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1] || '';
      const top = rel.includes('/') ? rel.split('/')[0] : rel;
      const slug = rel.replace(/\.html$/, '') === 'index' ? 'home' : rel.replace(/\.html$/, '').replace(/\//g, '-');
      return {
        rel,
        slug,
        eyebrow: EYEBROW[top] || EYEBROW[rel] || top.toUpperCase(),
        title: meta(html, 'og:title') || (html.match(/<title>([^<]*)</) || [])[1] || rel,
        desc: meta(html, 'og:description') || (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '',
        canonical: canon,
      };
    })
    .filter((p) => p.canonical);
}

function card(p) {
  const title = p.title.length > 96 ? p.title.slice(0, 93).trimEnd() + '…' : p.title;
  const desc = p.desc.length > 150 ? p.desc.slice(0, 147).trimEnd() + '…' : p.desc;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: 'DM Sans'; src: url('/fonts/dm-sans-roman-latin.woff2') format('woff2'); font-weight: 100 1000; }
  @font-face { font-family: 'Fraunces'; src: url('/fonts/fraunces-roman-latin.woff2') format('woff2'); font-weight: 100 1000; }
  @font-face { font-family: 'JetBrains Mono'; src: url('/fonts/jetbrains-mono-roman-latin.woff2') format('woff2'); font-weight: 100 1000; }
  * { margin: 0; box-sizing: border-box; }
  body { width: 1200px; height: 630px; overflow: hidden; position: relative;
    background:
      radial-gradient(900px 420px at 88% -10%, rgba(194, 65, 12, .10), transparent 60%),
      linear-gradient(160deg, #FDF9F3 0%, #F7EFE4 100%);
    color: #2B2420; font-family: 'DM Sans', system-ui, sans-serif; padding: 64px 72px;
    display: flex; flex-direction: column; }
  .top { display: flex; align-items: center; gap: 20px; }
  .mark { width: 76px; height: 76px; border-radius: 18px; background: #C2410C;
    display: grid; place-items: center; }
  .wordmark { font: 600 34px/1 'Fraunces', Georgia, serif; letter-spacing: -.01em; }
  .eyebrow { margin-top: 54px; font: 600 21px/1 'DM Sans'; letter-spacing: .22em; color: #C2410C; }
  h1 { margin-top: 22px; font: 500 64px/1.08 'Fraunces', Georgia, serif; letter-spacing: -.015em;
    max-width: 950px; }
  .desc { margin-top: 24px; font: 400 27px/1.45 'DM Sans'; color: #5C5149; max-width: 900px; }
  .foot { margin-top: auto; display: flex; align-items: center; justify-content: space-between; }
  .url { font: 500 24px/1 'JetBrains Mono', monospace; color: #7A6E65; }
  .chips { display: flex; gap: 10px; }
  .chip { font: 500 19px/1 'JetBrains Mono', monospace; color: #C2410C;
    border: 1.5px solid rgba(194, 65, 12, .35); border-radius: 999px; padding: 9px 16px; }
  .traces { position: absolute; right: -40px; top: -30px; opacity: .5; pointer-events: none; }
  </style></head><body>
  <svg class="traces" width="440" height="440" viewBox="0 0 440 440" fill="none" aria-hidden="true">
    <path d="M40 80 H180 Q200 80 200 100 V180 Q200 200 220 200 H400" stroke="#C2410C" stroke-width="3" opacity=".45"/>
    <path d="M80 300 H140 Q160 300 160 280 V160" stroke="#C2410C" stroke-width="3" opacity=".3"/>
    <path d="M320 40 V140 Q320 160 340 160 H420" stroke="#C2410C" stroke-width="3" opacity=".38"/>
    <path d="M60 380 H260 Q280 380 280 360 V300" stroke="#C2410C" stroke-width="3" opacity=".25"/>
    <g fill="#C2410C" opacity=".5">
      <circle cx="40" cy="80" r="7"/><circle cx="400" cy="200" r="7"/><circle cx="80" cy="300" r="7"/>
      <circle cx="420" cy="160" r="7"/><circle cx="320" cy="40" r="7"/><circle cx="60" cy="380" r="7"/>
      <rect x="152" y="372" width="16" height="16" rx="3"/><rect x="312" y="332" width="16" height="16" rx="3"/>
    </g>
  </svg>
  <div class="top">
    <div class="mark"><svg width="46" height="46" viewBox="0 0 100 100"><path d="M30 30 h40 l-26 40 h26" fill="none" stroke="#FBF7F2" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div class="wordmark">ZapLabs Studio</div>
  </div>
  <div class="eyebrow">${p.eyebrow}</div>
  <h1>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</h1>
  <div class="desc">${desc.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>
  <div class="foot">
    <div class="url">studio.zaplabs.me</div>
    <div class="chips"><span class="chip">schematic</span><span class="chip">board</span><span class="chip">checks</span></div>
  </div>
  </body></html>`;
}

(async () => {
  const list = pages();
  if (!list.length) { console.error('no canonical pages found'); process.exit(1); }
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP studio.zaplabs.me 127.0.0.1', '--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  let bytes = 0;
  try {
    for (const p of list) {
      fs.writeFileSync(TMP, card(p));
      await page.goto(`${BASE}/og-build.html`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(OUT, `${p.slug}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 86, clip: { x: 0, y: 0, width: 1200, height: 630 } });
      const size = fs.statSync(file).size;
      bytes += size;
      console.log(`  ✓ ${p.rel} → img/og/${p.slug}.jpg (${(size / 1024).toFixed(0)} kB)`);
    }
  } finally {
    fs.rmSync(TMP, { force: true });
    await browser.close();
  }
  console.log(`${list.length} cards · ${(bytes / 1024 / 1024).toFixed(2)} MB total`);
})().catch((e) => { console.error(e); process.exit(1); });
