// P8d acceptance — SEO (plan §14: canonicals, OG/Twitter per-page images,
// Article/FAQ/SoftwareApplication schema, sitemap.xml).
// Serves as ground truth over HTTP: every canonical public page carries an
// exact absolute canonical, the full og:* set including a UNIQUE per-page
// og:image (1200×630 JPEG that really serves image/jpeg), twitter:card
// summary_large_image + twitter:image; the schema types the plan names are
// present on the pages that own them; sitemap.xml's <loc> set equals the
// canonical set (minus the utility login page) with no404/dynamic leakage;
// robots.txt points at the sitemap; the404 stays noindex and out of the
// sitemap; styleguide is no longer the bare page. Expectations are derived
// from the committed files, so drift between files and sitemap fails loudly.
//
// No database and no credentials: the pages are served by the real server,
// started here on a free port (scripts/studio-site-harness.js).
//   node scripts/studio-p8d-seo-verify.js
const fs = require('fs');
const path = require('path');
const { tally } = require('./studio-offline-harness');
const { serve } = require('./studio-site-harness');

const SITE = path.join(__dirname, '..', 'studio', 'site');
const { ok, done } = tally();

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['vendor', 'node_modules', 'img', 'fonts'].includes(e.name)) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : (e.name.endsWith('.html') ? [p] : []);
  });
}

(async () => {
  const site = await serve();
  const fetch_ = async (p) => { const r = await site.req('GET', p); return { status: r.status, headers: r.headers, body: r.bytes }; };
  try {
    // Expected canonical set, straight from the committed files.
    const pages = walk(SITE)
      .filter((f) => path.relative(SITE, f).replace(/\\/g, '/') !== '404.html')
      .filter((f) => path.relative(SITE, f).replace(/\\/g, '/') !== 'project.html')
      .map((f) => {
        const rel = path.relative(SITE, f).replace(/\\/g, '/');
        const html = fs.readFileSync(f, 'utf8');
        return { rel, canonical: (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1] || '' };
      })
      .filter((p) => p.canonical);
    ok(pages.length >= 21, `file set: ${pages.length} canonical pages (+styleguide)`);

    /* ── sitemap.xml ↔ canonical set ───────────────────────────────────────── */
    const sm = await fetch_('/sitemap.xml');
    const smBody = sm.body.toString();
    const locs = [...smBody.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    ok(sm.status === 200 && smBody.startsWith('<?xml') && smBody.includes('<urlset'),
      `sitemap.xml serves XML (${sm.status})`);
    const want = pages.map((p) => p.canonical).filter((u) => !u.endsWith('/login.html')).sort();
    const have = [...locs].sort();
    const missing = want.filter((u) => !have.includes(u));
    const extra = have.filter((u) => !want.includes(u));
    ok(missing.length === 0 && extra.length === 0,
      `sitemap locs == canonical set minus login (${have.length} urls)`
      + (missing.length ? ` — missing: ${missing.slice(0, 3).join(', ')}` : '')
      + (extra.length ? ` — extra: ${extra.slice(0, 3).join(', ')}` : ''));
    ok(locs.every((u) => u.startsWith('https://studio.zaplabs.me/')), 'every loc is an absolute studio URL');
    ok(!locs.some((u) => u.includes('404') || u.includes('/projects/000')), 'no404/dynamic urls in the sitemap');

    /* ── robots.txt points at the sitemap ─────────────────────────────────── */
    const rb = await fetch_('/robots.txt');
    ok(rb.status === 200 && rb.body.toString().includes('Sitemap: https://studio.zaplabs.me/sitemap.xml'),
      `robots.txt serves + references the sitemap (${rb.status})`);

    /* ── per-page head: canonical + og + twitter + unique og:image ────────── */
    const images = new Set();
    const misses = [];
    for (const p of pages) {
      const r = await fetch_('/' + p.rel);
      const body = r.body.toString();
      const head = body.slice(0, body.indexOf('</head>') + 7);
      const checks = {
        canonical: head.includes(`<link rel="canonical" href="${p.canonical}">`),
        'og:title': /property="og:title" content="[^"]+"/.test(head),
        'og:description': /property="og:description" content="[^"]+"/.test(head),
        'og:url': /property="og:url" content="https:\/\/studio\.zaplabs\.me\//.test(head),
        'og:image': /property="og:image" content="https:\/\/studio\.zaplabs\.me\/img\/og\/[^"]+\.jpg"/.test(head),
        'og:image:width': head.includes('property="og:image:width" content="1200"'),
        'og:image:alt': /property="og:image:alt" content="[^"]+"/.test(head),
        'twitter:card': head.includes('name="twitter:card" content="summary_large_image"'),
        'twitter:image': /name="twitter:image" content="https:\/\/studio\.zaplabs\.me\/img\/og\/[^"]+\.jpg"/.test(head),
      };
      const bad = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
      if (r.status !== 200 || bad.length) misses.push(`${p.rel}${r.status !== 200 ? ` →${r.status}` : ''}: ${bad.join(',') || 'status'}`);
      const img = (head.match(/property="og:image" content="([^"]+)"/) || [])[1];
      if (img) images.add(img);
    }
    ok(misses.length === 0, `all ${pages.length} pages: canonical + full og/twitter set`
      + (misses.length ? ` — ${misses.slice(0, 4).join(' | ')}` : ''));
    ok(images.size === pages.length, `og:image is unique per page (${images.size}/${pages.length})`);

    /* ── the images really serve as PNGs ──────────────────────────────────── */
    const badImgs = [];
    for (const u of [...images].sort()) {
      const p = u.replace('https://studio.zaplabs.me', '');
      const r = await fetch_(p);
      const jpg = r.body[0] === 0xff && r.body[1] === 0xd8 && r.body[2] === 0xff;
      if (r.status !== 200 || !jpg || r.headers['content-type'] !== 'image/jpeg' || r.body.length < 4000) {
        badImgs.push(`${p}: ${r.status} ${r.headers['content-type']} ${(r.body.length / 1024).toFixed(0)}kB jpg=${jpg}`);
      }
    }
    ok(badImgs.length === 0, `every og:image serves image/jpeg ≥4kB (${images.size} checked)`
      + (badImgs.length ? ` — ${badImgs.slice(0, 3).join(' | ')}` : ''));

    /* ── schema: the types the plan names, on the pages that own them ─────── */
    const typeOf = async (p) => ((await fetch_(p)).body.toString());
    const idx = await typeOf('/');
    ok(idx.includes('"@type":"SoftwareApplication"') && idx.includes('"@type":"FAQPage"'),
      'home carries SoftwareApplication + FAQPage schema');
    const art = await typeOf('/journal/pin-accurate-schematics.html');
    ok(art.includes('"@type":"Article"'), 'journal article carries Article schema');
    const doc = await typeOf('/docs/getting-started.html');
    ok(doc.includes('"@type":"TechArticle"'), 'docs guide carries TechArticle schema');
    const hub = await typeOf('/journal.html');
    ok(hub.includes('"@type":"Blog"'), 'journal hub carries Blog schema');
    const proj = await typeOf('/projects.html');
    ok(proj.includes('"@type":"CollectionPage"'), 'projects hub carries CollectionPage schema');

    /* ── 404 stays noindex + out of the sitemap; styleguide joined the set ── */
    const nf = await fetch_('/404.html');
    const nfBody = nf.body.toString();
    ok(nfBody.includes('name="robots" content="noindex"') && !locs.some((u) => u.includes('404')),
      '404.html stays noindex and out of the sitemap');
    const sg = await fetch_('/styleguide.html');
    const sgHead = sg.body.toString().slice(0, sg.body.toString().indexOf('</head>'));
    ok(sgHead.includes('rel="canonical"') && sgHead.includes('og:image'),
      'styleguide now has canonical + og set');

  } finally {
    await site.close();
  }
  process.exit(done('P8d SEO') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
