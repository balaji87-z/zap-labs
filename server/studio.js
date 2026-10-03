'use strict';

// ── Studio subdomain surface ─────────────────────────────────────────────────
// The ZapLabs Studio product (PCB design tool) lives on its own subdomain —
// default `studio.zaplabs.me`, configurable via STUDIO_HOST. Same Express app,
// host-scoped: when the request Host matches, the static root becomes
// studio/site/ (marketing/docs) and /app/* maps to the built Vite app
// (studio/app/dist) with SPA fallback. API paths fall through so the shared
// routes (/api/auth, /api/hardware, /api/studio) keep working same-origin.
//
// Isolation rule: nothing from the repo-root static surface is ever reachable
// on the studio host — unknown studio paths die with the branded 404 here
// instead of falling through to the security range's files.
//
// TODO(P2): give the studio surface its own Warm Studio branded 404 page
// instead of borrowing the range's 404.html.

const path = require('path');
const express = require('express');

const STUDIO_HOST = (process.env.STUDIO_HOST || 'studio.zaplabs.me').trim().toLowerCase();

const SITE_ROOT = path.join(__dirname, '..', 'studio', 'site');
const APP_DIST = path.join(__dirname, '..', 'studio', 'app', 'dist');
const REPO_ROOT = path.join(__dirname, '..');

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

function createStudioMiddleware() {
  const siteStatic = express.static(SITE_ROOT, staticOpts());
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

  return function studioHost(req, res, next) {
    const host = String(req.hostname || '').trim().toLowerCase();
    if (host !== STUDIO_HOST) return next();
    const p = String(req.path || '/');

    // Same-origin APIs are shared across both hosts (auth, hardware/studio,
    // healthz, …). Defined API routes are registered earlier in the stack and
    // have already answered; unknown /api paths continue to the API JSON 404.
    if (p === '/api' || p.startsWith('/api/')) return next();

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
        sendAppIndex(res, next);
      });
    }

    // Marketing/docs surface: static files from studio/site only.
    return siteStatic(req, res, (err) => {
      if (err) return next(err);
      if (req.method !== 'GET') return res.status(404).end();
      res.status(404).sendFile('404.html', { root: REPO_ROOT });
    });
  };
}

module.exports = createStudioMiddleware;
module.exports.STUDIO_HOST = STUDIO_HOST;
