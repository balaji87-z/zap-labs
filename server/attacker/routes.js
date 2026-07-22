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
  return { url: box.url, target: box.target, status: box.status, expiresAt: box.expiresAt, reused: !!box.reused };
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
    let built = false;
    try { built = await manager.imageBuilt(); } catch { /* docker down */ }
    return res.json({ ok: true, imageBuilt: built });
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
    try {
      const box = await manager.launch(userId, (req.body && req.body.target) || '');
      return res.json({ ok: true, instance: publicView(box) });
    } catch (e) {
      if (e.code === 'IMAGE_MISSING')
        return res.status(503).json({ ok: false, error: `${e.message} — run: bash attacker/build.sh` });
      if (e.code === 'CAP_GLOBAL')
        return res.status(429).json({ ok: false, error: e.message });
      return res.status(500).json({ ok: false, error: e.message || 'Launch failed' });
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

  return r;
};
