'use strict';

// ── Studio subdomain surface ─────────────────────────────────────────────────
// The ZapLabs Studio product (PCB design tool) lives on its own subdomain —
// default `studio.zaplabs.me`, configurable via STUDIO_HOST. Same Express app,
// host-scoped: when the request Host matches, the static root becomes
// studio/site/ (marketing/docs) and /app/* maps to the built Vite app
// (studio/app/dist) with SPA fallback. API paths fall through so the shared
// routes (/api/auth, /api/hardware, /api/studio) keep working same-origin.
//
// AUTH GATE (default ON): the whole studio surface requires a logged-in
// zaplabs.me session — the studio shares the range's auth via the
// COOKIE_DOMAIN=.zaplabs.me parent-domain cookie. Unauthenticated page/asset
// requests redirect to the range (302 → https://zaplabs.me/) rather than
// serving anything. Set STUDIO_REQUIRE_AUTH=0 later when the public marketing
// pages (Home/Journal/Tools) should be open; the /app deep-gate stays
// desirable either way and can be split out then.
//
// Isolation rule: nothing from the repo-root static surface is ever reachable
// on the studio host — unknown studio paths die with the branded 404 here
// instead of falling through to the security range's files.
//
// TODO(P3): landing page could deep-link back to studio after range login
// (login.html next/redirect param — not yet implemented on the main site).

const path = require('path');
const express = require('express');
const { bearerOrSessionToken } = require('./session');

const STUDIO_HOST = (process.env.STUDIO_HOST || 'studio.zaplabs.me').trim().toLowerCase();
const REQUIRE_AUTH = (process.env.STUDIO_REQUIRE_AUTH ?? '1') !== '0';
const AUTH_REDIRECT = process.env.STUDIO_AUTH_REDIRECT || 'https://zaplabs.me/';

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

function createStudioMiddleware(deps = {}) {
  const resolveUserId = deps.resolveUserId || null;
  const siteStatic = express.static(SITE_ROOT, staticOpts());
  const appStatic = express.static(APP_DIST, staticOpts());

  // Session-token → userId cache so per-asset gate checks don't hit Supabase
  // on every request. 60s TTL = worst-case revocation lag for static reads.
  const AUTH_CACHE_TTL = 60_000;
  const authCache = new Map(); // token → { userId: string|null, at: number }

  async function studioUserId(req) {
    if (!resolveUserId) return null;
    const token = bearerOrSessionToken(req);
    if (!token) return null;
    const hit = authCache.get(token);
    if (hit && (Date.now() - hit.at) < AUTH_CACHE_TTL) return hit.userId;
    // allowDev:true → in an unconfigured local dev server the gate is open
    // (matches the platform's dev mode); in production CONFIGURED=true and an
    // invalid token resolves to null → redirected. Fail-closed by design.
    const userId = await resolveUserId(req, { allowDev: true });
    authCache.set(token, { userId, at: Date.now() });
    if (authCache.size > 2000) authCache.clear();
    return userId;
  }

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

    // ── Auth gate ──────────────────────────────────────────────────────────
    if (REQUIRE_AUTH) {
      const userId = await studioUserId(req).catch(() => null);
      if (!userId) {
        if (req.method === 'GET' || req.method === 'HEAD') {
          return res.redirect(302, AUTH_REDIRECT);
        }
        return res.status(401).json({ ok: false, error: 'Sign in via zaplabs.me to use ZapLabs Studio' });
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

    // Marketing/docs surface: static files from studio/site only.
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
module.exports.AUTH_REDIRECT = AUTH_REDIRECT;
