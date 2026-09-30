// Attacker-box lifecycle API (mounted at /api/attacker). One ephemeral web-terminal
// per user. Same auth + rate-limit shape as the lab-manager routes.
//   GET    /api/attacker/status            -> { imageBuilt }
//   POST   /api/attacker/instance          { target } -> launch (or reuse)
//   GET    /api/attacker/instance                     -> status | null
//   POST   /api/attacker/instance/extend              -> bump TTL
//   DELETE /api/attacker/instance                     -> terminate
const express = require('express');
const manager = require('./manager');
const labManager = require('../lab-manager/manager');
const { rateLimiter } = require('../ratelimit');

const lifecycleLimiter = rateLimiter({ windowMs: 60_000, max: 30 });

function publicView(box) {
  if (!box) return null;
  // token is the per-box capability secret — only ever returned to the authenticated owner
  // who launched the box, and used by the client to build the console URL.
  return {
    url: box.url, target: box.target, variant: box.variant || 'terminal', token: box.token || null,
    status: box.status, expiresAt: box.expiresAt, reused: !!box.reused,
    // Whether the SPA should embed via the same-origin /console/<token>/ proxy (default) or the
    // box's own origin (proxy disabled).
    proxied: (process.env.CONSOLE_SAME_ORIGIN || 'true') !== 'false',
  };
}

module.exports = function attackerRoutes(resolveUserId) {
  const r = express.Router();
  const allowDev = process.env.ALLOW_DEV_LAUNCH === 'true';
  const auth = async (req, res) => {
    const userId = await resolveUserId(req, { allowDev });
    if (!userId) { res.status(401).json({ ok: false, error: 'Sign in to open the attacker console' }); return null; }
    return userId;
  };

  r.get('/status', async (_req, res) => {
    let terminal = false, desktop = false;
    try { terminal = await manager.imageBuilt('terminal'); } catch { /* docker down */ }
    try { desktop = await manager.imageBuilt('desktop'); } catch { /* docker down */ }
    // imageBuilt kept for backward-compat (the terminal image).
    return res.json({ ok: true, imageBuilt: terminal, images: { terminal, desktop } });
  });

  // The caller's live lab targets — the console attacks these (you can't recon a lab
  // that isn't running, so the dashboard lists what IS running to point the box at).
  r.get('/targets', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    let targets = [];
    try { targets = await labManager.listForUser(userId); } catch { /* docker down → none */ }
    return res.json({ ok: true, targets });
  });

  r.post('/instance', lifecycleLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    // Bound the target label: it flows into a Docker label + env var, and a
    // multi-KB value fails obscurely at createContainer time (generic 500).
    const target = String((req.body && req.body.target) || '');
    if (target.length > 512) return res.status(400).json({ ok: false, error: 'Target too long (max 512 chars).' });
    try {
      const box = await manager.launch(userId, target, (req.body && req.body.variant) || 'terminal');
      return res.json({ ok: true, instance: publicView(box) });
    } catch (e) {
      if (e.code === 'IMAGE_MISSING') {
        const build = e.variant === 'desktop' ? 'bash attacker/build-desktop.sh' : 'bash attacker/build.sh';
        return res.status(503).json({ ok: false, error: `${e.message} — run: ${build}` });
      }
      if (e.code === 'CAP_GLOBAL')
        return res.status(429).json({ ok: false, error: e.message });
      // Generic fallthrough — daemon errors can name host paths/images.
      return res.status(500).json({ ok: false, error: 'Launch failed' });
    }
  });

  r.get('/instance', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    return res.json({ ok: true, instance: publicView(await manager.current(userId)) });
  });

  r.post('/instance/extend', lifecycleLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const box = await manager.extend(userId);
    if (!box) return res.status(404).json({ ok: false, error: 'No running console' });
    return res.json({ ok: true, instance: publicView(box) });
  });

  r.delete('/instance', lifecycleLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    return res.json({ ok: true, terminated: await manager.terminate(userId) });
  });

  // Soft-release on overlay close: shorten the TTL so an abandoned box reaps promptly.
  r.post('/instance/release', lifecycleLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    return res.json({ ok: true, released: await manager.release(userId) });
  });

  return r;
};
