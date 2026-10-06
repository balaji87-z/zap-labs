// Journal article generator (P5d). Emits static article pages from
// studio/site/js/pages/journal-data.mjs so prose lives in one place and SEO
// (Article + FAQPage schema, OG tags) is baked into the HTML — no runtime
// rendering for crawlers. Run: node scripts/gen-journal.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSTS, postBySlug, relatedFor, motifSVG, dateLabel } from '../studio/site/js/pages/journal-data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(__dirname, '..', 'studio', 'site');
const OUT = path.join(SITE, 'journal');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function blockHtml(b) {
  switch (b.t) {
    case 'p': return `<p>${b.text}</p>`;
    case 'list': return `<ul class="art-list">${b.items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
    case 'code': return `<figure class="code-block"><pre><code>${esc(b.text)}</code></pre><button class="code-copy" type="button" data-copy aria-label="Copy code">Copy</button></figure>`;
    case 'formula': return `<div class="formula mono">${esc(b.text)}</div>`;
    case 'callout': return `<aside class="callout"><strong>${b.title}</strong><p>${b.text}</p></aside>`;
    case 'quote': return `<blockquote class="art-quote"><p>${b.text}</p><cite>${b.by}</cite></blockquote>`;
    default: return '';
  }
}

function articleHtml(post) {
  const url = `https://studio.zaplabs.me/journal/${post.slug}.html`;
  const catSlug = post.category.toLowerCase();
  const toc = post.sections.map((s) => `<li><a href="#${s.id}" data-toc="${s.id}">${s.title}</a></li>`).join('');
  const body = post.sections.map((s) => `<section class="art-sec" id="${s.id}">
        <h2>${s.title}</h2>
        ${s.blocks.map(blockHtml).join('\n        ')}
      </section>`).join('\n      ');
  const related = relatedFor(post).map((r) => (r ? `<a class="rel-card" href="/journal/${r.slug}.html">
          <span class="rel-thumb">${motifSVG(r)}</span>
          <span class="rel-cat mono">${r.category}</span>
          <span class="rel-title">${r.title}</span>
        </a>` : `<a class="rel-card rel-promo" href="/projects.html">
          <span class="rel-thumb rel-thumb-promo" aria-hidden="true">#</span>
          <span class="rel-cat mono">Gallery</span>
          <span class="rel-title">Browse boards people actually built</span>
        </a>`)).join('\n        ');
  const faqHtml = post.faq.map((f) => `<div class="accordion-item">
            <button class="accordion-trigger" type="button" aria-expanded="false"><span>${f.q}</span><span class="chev-plus" aria-hidden="true"></span></button>
            <div class="accordion-panel"><div><p>${f.a}</p></div></div>
          </div>`).join('\n          ');
  const jsonLd = [
    {
      '@context': 'https://schema.org', '@type': 'Article',
      headline: post.title, description: post.excerpt, url,
      datePublished: post.date, dateModified: post.date,
      author: { '@type': 'Person', name: 'Kavin Harish' },
      publisher: { '@type': 'Organization', name: 'ZapLabs Studio', url: 'https://studio.zaplabs.me/' },
      about: post.category,
    },
    {
      '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: post.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    },
  ].map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('\n  ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#FBF7F2">
  <script>(function(){try{var t=localStorage.getItem('zs-theme');if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?'night':'day';document.documentElement.dataset.theme=t;var m=document.querySelector('meta[name=theme-color]');if(m)m.content=t==='night'?'#1C1815':'#FBF7F2';}catch(e){}})();</script>
  <meta name="color-scheme" content="light dark">
  <title>${esc(post.title)} · ZapLabs Studio Journal</title>
  <meta name="description" content="${esc(post.excerpt)}">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="ZapLabs Studio">
  <meta property="og:title" content="${esc(post.title)}">
  <meta property="og:description" content="${esc(post.excerpt)}">
  <meta property="og:url" content="${url}">
  <meta property="article:published_time" content="${post.date}">
  <meta property="article:section" content="${post.category}">
  <meta name="twitter:card" content="summary">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="preload" href="/fonts/fraunces-roman-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/dm-sans-roman-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/css/tokens.css">
  <link rel="stylesheet" href="/css/base.css">
  <link rel="stylesheet" href="/css/components.css">
  <link rel="stylesheet" href="/css/chrome.css">
  <link rel="stylesheet" href="/css/pages.css">
  <script type="importmap">{ "imports": { "lenis": "/vendor/lenis.mjs", "@barba/core": "/vendor/barba-core.mjs", "@barba/prefetch": "/vendor/barba-prefetch.mjs", "split-type": "/vendor/split-type.mjs", "motion/mini": "/vendor/motion-mini.mjs" } }</script>
  <script src="/vendor/gsap.min.js"></script>
  <script src="/vendor/Flip.min.js" defer></script>
  <script src="/js/chrome.js" defer></script>
  <script type="module" src="/js/site.js"></script>
  ${jsonLd}
</head>
<body data-nav="journal">
  <a class="skip-link" href="#main">Skip to content</a>
  <div class="progress-ribbon" id="progress-ribbon" aria-hidden="true"></div>

  <div data-chrome="top"></div>

  <div data-barba="wrapper">
    <main id="main" tabindex="-1" data-barba="container" data-barba-namespace="article" data-page="article">

      <div class="wrap art-head">
        <nav class="pv-crumbs" aria-label="Breadcrumb">
          <a href="/journal.html">Journal</a>
          <span aria-hidden="true">/</span>
          <a href="/journal.html?cat=${catSlug}">${post.category}</a>
        </nav>
        <h1>${post.title}</h1>
        <p class="body-l art-excerpt">${post.excerpt}</p>
        <div class="art-byline">
          <span class="art-ava" aria-hidden="true">KH</span>
          <span class="art-byline-text">
            <strong>Kavin Harish</strong>
            <span class="mono">${dateLabel(post.date)} · ${post.readMin} min read · #${catSlug}</span>
          </span>
        </div>
      </div>

      <div class="wrap art-grid">
        <aside class="art-toc" aria-label="On this page">
          <p class="art-toc-label mono">On this page</p>
          <ol>${toc}</ol>
        </aside>
        <article class="art-col">
          <figure class="art-hero" aria-hidden="true">${motifSVG(post, 720, 260)}</figure>
          ${body}

          <aside class="prompt-cta">
            <p class="mono prompt-cta-label">Try this prompt</p>
            <p class="prompt-cta-text">“${post.prompt}”</p>
            <a class="btn btn-primary" href="/app/new?prompt=${encodeURIComponent(post.prompt)}" data-studio-link data-barba-prevent data-track="journal_prompt">
              Open it in the studio →
            </a>
          </aside>

          <section class="art-sec art-faq" id="faq">
            <h2>Questions, answered</h2>
            <div class="accordion">
          ${faqHtml}
            </div>
          </section>

          <div class="share-row" aria-label="Share this article">
            <span class="mono share-label">Share</span>
            <button class="btn btn-ghost btn-s" type="button" data-share="copy">Copy link</button>
            <a class="btn btn-ghost btn-s" href="https://x.com/intent/post?text=${encodeURIComponent(post.title)}&url=${encodeURIComponent(url)}" target="_blank" rel="noopener">Post on X</a>
            <a class="btn btn-ghost btn-s" href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}" target="_blank" rel="noopener">LinkedIn</a>
            <span class="share-status mono" data-share-status role="status" aria-live="polite"></span>
          </div>

          <section class="art-sec art-related" aria-label="Related reading">
            <h2>Keep reading</h2>
            <div class="rel-grid">
        ${related}
            </div>
          </section>
        </article>
      </div>

    </main>
  </div>

  <div data-chrome="bottom"></div>
</body>
</html>
`;
}

await mkdir(OUT, { recursive: true });
for (const post of POSTS) {
  await writeFile(path.join(OUT, `${post.slug}.html`), articleHtml(post), 'utf8');
  console.log(`journal/${post.slug}.html`);
}
console.log(`${POSTS.length} article(s) generated from ${postBySlug(POSTS[0].slug) ? 'journal-data.mjs' : '?'}.`);
