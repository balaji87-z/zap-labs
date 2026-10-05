'use strict';

// ── Studio subdomain surface ─────────────────────────────────────────────────
// The ZapLabs Studio product (PCB design tool) lives on its own subdomain —
// default `studio.zaplabs.me`, configurable via STUDIO_HOST. Same Express app,
// host-scoped: when the request Host matches, the static root becomes
// studio/site/ (marketing/docs) and /app/* maps to the built Vite app
// (studio/app/dist) with SPA fallback. API paths fall through so the shared
// routes (/api/auth, /api/hardware, /api/studio) keep working same-origin.
//
// AUTH (P5a): the studio is a self-contained product. The marketing/docs
// surface is PUBLIC (Home/Journal/Tools/Docs/legal — indexable, no auth);
// the editor at /app is gated behind the studio's OWN sign-in — an
// unauthenticated shell request 302s to /login?next=… (validated same-origin),
// never to the range. Hashed build assets stay public (client code, no
// secrets). The studio's auth rides its dedicated Supabase project and the
// host-only studio_session cookie (see server/studio-auth.js); the range's
// zaplabs_session + /api/auth/* are untouched.
//
// Isolation rule: nothing from the repo-root static surface is ever reachable
// on the studio host — unknown studio paths die with the branded 404 here
// instead of falling through to the security range's files.

const path = require('path');
const express = require('express');

const STUDIO_HOST = (process.env.STUDIO_HOST || 'studio.zaplabs.me').trim().toLowerCase();
const REQUIRE_AUTH = (process.env.STUDIO_REQUIRE_AUTH ?? '1') !== '0';

const SITE_ROOT = path.join(__dirname, '..', 'studio', 'site');
const APP_DIST = path.join(__dirname, '..', 'studio', 'app', 'dist');

// Mirror the main express.static behavior: no-cache HTML (entry points may
// change), 1h generic assets, year-long immutable for hashed build assets,
// dotfiles always denied.
const staticOpts = () => ({
  maxAge: '1h',
  etag: true,
  lastModified: true,
  dotfiles: 'deny',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
      return;
    }
    // Vite emits content-hashed files under /assets — safe to cache forever.
    if (/[/\\]assets[/\\]/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
});

// `next` param safety: same-origin path only. Rejects protocol-relative (//),
// absolute URLs, backslashes and anything with a scheme, so the redirect can
// never bounce a visitor off-host (open-redirect defense).
function safeNext(raw) {
  const v = String(raw || '');
  if (!v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\') || v.includes('\\')) return '/app';
  if (/^[a-z][a-z0-9+.-]*:/i.test(v.slice(1))) return '/app';
  return v;
}

function createStudioMiddleware(deps = {}) {
  // STUDIO resolver (reads the host-only studio_session cookie) + whether the
  // studio auth can actually resolve (configured keys). When unconfigured the
  // gate is open — matches the platform's dev mode (fail-open only here, the
  // API routes stay fail-closed).
  const resolveUserId = deps.resolveUserId || null;
  const configured = deps.configured !== false;
  const siteStatic = express.static(SITE_ROOT, { ...staticOpts(), extensions: ['html'] });  // /login → login.html, etc.
  const appStatic = express.static(APP_DIST, staticOpts());

  const sendAppIndex = (res, next) => {
    res.sendFile(path.join(APP_DIST, 'index.html'), (err) => {
      if (!err) return;
      if (res.headersSent) return next(err);
      // Dist missing → friendly notice, never a stack or a leaked path.
      res.status(503).type('text/plain; charset=utf-8')
        .send('ZapLabs Studio app is not built yet on this host. Run: npm run studio:build');
    });
  };

  return async function studioHost(req, res, next) {
    const host = String(req.hostname || '').trim().toLowerCase();
    if (host !== STUDIO_HOST) return next();
    const p = String(req.path || '/');

    // Same-origin APIs are shared across both hosts (auth, hardware/studio,
    // healthz, …). Defined API routes are registered earlier in the stack and
    // have already answered; unknown /api paths continue to the API JSON 404.
    if (p === '/api' || p.startsWith('/api/')) return next();

    // ── The editor: gated behind the studio's OWN sign-in ────────────────────
    // Shell paths (the SPA entry and its client-side routes) require a studio
    // session; hashed /app/assets are public. Unauthenticated → 302 to the
    // studio's own /login carrying a validated next param.
    const isAppShell = (p === '/app' || p === '/app/')
      || (p.startsWith('/app/') && !/^\/app\/assets\//.test(p));
    if (REQUIRE_AUTH && configured && resolveUserId && isAppShell) {
      const userId = await resolveUserId(req, { allowDev: false }).catch(() => null);
      if (!userId) {
        if (req.method === 'GET' || req.method === 'HEAD') {
          return res.redirect(302, `/login?next=${encodeURIComponent(safeNext(p))}`);
        }
        return res.status(401).json({ ok: false, error: 'Sign in to use ZapLabs Studio' });
      }
    }

    // The app/editor: Vite build over at /app with client-side routing —
    // any non-asset path under it falls back to the built index.html.
    if (p === '/app' || p === '/app/') return sendAppIndex(res, next);
    if (p.startsWith('/app/')) {
      // express.static resolves against req.url; strip the /app prefix so
      // /app/assets/x.js → dist/assets/x.js. Restore before the SPA fallback.
      const originalUrl = req.url;
      req.url = originalUrl.replace(/^\/app(?=\/|$)/, '') || '/';
      return appStatic(req, res, (err) => {
        req.url = originalUrl;
        if (err) return next(err);
        // A missed hashed asset means a stale/broken build — answer plainly
        // instead of masking it with the SPA HTML (which would 200-as-HTML).
        if (p.startsWith('/app/assets/')) return res.status(404).end();
        sendAppIndex(res, next);
      });
    }

    // Marketing/docs surface (public): static files from studio/site only.
    return siteStatic(req, res, (err) => {
      if (err) return next(err);
      if (req.method !== 'GET') return res.status(404).end();
      res.status(404).sendFile('404.html', { root: SITE_ROOT }, (err) => {
        // Never let a missing page file turn into a 500 (or leak a stack).
        if (err && !res.headersSent) res.type('text/plain; charset=utf-8').send('Not found — ZapLabs Studio');
      });
    });
  };
}

module.exports = createStudioMiddleware;
module.exports.STUDIO_HOST = STUDIO_HOST;
module.exports.REQUIRE_AUTH = REQUIRE_AUTH;
