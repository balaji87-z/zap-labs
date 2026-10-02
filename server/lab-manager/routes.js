// Instance lifecycle API (mounted under /api/labs). Per-user, ephemeral targets.
//   POST   /api/labs/:id/instances                 { level }  -> launch (or reuse)
//   GET    /api/labs/:id/instances/current                    -> status | null
//   POST   /api/labs/:id/instances/current/extend            -> bump TTL
//   DELETE /api/labs/:id/instances/current                    -> terminate
const express = require('express');
const manager = require('./manager');
const metrics = require('../metrics');
const log = require('../obs-log');
const { rateLimiter } = require('../ratelimit');

// Throttle instance-lifecycle MUTATIONS (launch/extend/terminate) so a caller can't thrash
// container churn (repeated launch→terminate). Reads (GET current) are unlimited. Keyed per
// caller (auth header / IP), same limiter used for /submit. 40/60s is generous for real use.
const lifecycleLimiter = rateLimiter({ windowMs: 60_000, max: 40 });

// Only expose client-relevant fields (never the flag / container id).
// directUrl is the Traefik-routed public hostname (traefik mode only — null
// in port mode). It embeds the same proxy token the owner already holds, so
// exposing it to the instance owner adds no new capability.
function publicView(inst) {
  if (!inst) return null;
  return {
    url: inst.url,
    directUrl: inst.host ? `https://${inst.host}/` : null,
    level: inst.level,
    status: inst.status,
    expiresAt: inst.expiresAt,
    reused: !!inst.reused,
  };
}

module.exports = function labManagerRoutes(resolveUserId, { SUPABASE_URL, SERVICE_KEY } = {}) {
  const r = express.Router();

  // Launching/terminating a lab requires a real authenticated user so instances
  // are owned by (and scoped to) that user. Set ALLOW_DEV_LAUNCH=true ONLY for
  // local testing without Supabase — never in a shared/hosted deployment. Note it
  // is a no-op on a CONFIGURED server (auth.js dev fallback is fail-closed there);
  // the live tripwire is the boot guard in index.js (ALLOW_DEV_LAUNCH + PUBLIC_EXPOSE).
  const allowDev = process.env.ALLOW_DEV_LAUNCH === 'true';
  const auth = async (req, res) => {
    const userId = await resolveUserId(req, { allowDev });
    if (!userId) { res.status(401).json({ ok: false, error: 'Sign in to launch labs' }); return null; }
    return userId;
  };

  r.post('/:id/instances', lifecycleLimiter, async (req, res) => {
    const labId = parseInt(req.params.id, 10);
    if (!manager.imageFor(labId))
      return res.status(404).json({ ok: false, error: 'No container exists for this lab yet' });
    const userId = await auth(req, res);
    if (!userId) return;
    const level = (req.body && req.body.level) || 'low';

    // Pre-flight WITHOUT creating a container: surface image/capacity errors and the
    // reuse case synchronously (fast, no host network churn).
    let pre;
    try {
      pre = await manager.precheck(userId, labId);
    } catch (e) {
      if (e.code === 'IMAGE_MISSING')
        return res.status(503).json({ ok: false, error: `${e.message} — run: docker build -t zaplabs/lab-${String(labId).padStart(2, '0')} .` });
      if (e.code === 'CAP_GLOBAL' || e.code === 'CAP_USER')
        return res.status(429).json({ ok: false, error: e.message });
      // Generic fallthrough — Docker daemon errors name host paths/drivers.
      // Coded cases above keep their actionable messages; details go to the log.
      log.error('lab.precheck_failed', { labId, error: e.message, code: e.code || null });
      return res.status(500).json({ ok: false, error: 'Launch failed' });
    }
    // Already running → reuse it now (no new container).
    if (pre.reuse) return res.json({ ok: true, instance: publicView(pre.reuse) });

    // A NEW container's create+start churns the host network (Docker veth), which
    // makes Chrome abort an in-flight POST (net::ERR_NETWORK_CHANGED). So ACK now
    // (202) and create in the background; the client polls GET /current to pick up
    // the target once it's up. launch() still runs the authoritative reuse/capacity/
    // health logic under its lock.
    res.status(202).json({ ok: true, status: 'starting' });
    manager.launch(userId, labId, level).then((inst) => {
      // launch() re-checks reuse under its lock; only count genuinely NEW containers.
      if (inst && !inst.reused) {
        metrics.inc('zaplabs_lab_launches_total');
        log.info('lab.launched', { labId, userId, secLevel: level });
        // Set first_started on user_progress for time tracking (best-effort)
        if (SUPABASE_URL && SERVICE_KEY) {
          const base = `${SUPABASE_URL}/rest/v1/user_progress`;
          const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
          fetch(`${base}?user_id=eq.${userId}&lab_id=eq.${labId}&select=id,first_started`, { headers: h })
            .then(r => r.json())
            .then(rows => {
              if (Array.isArray(rows) && rows.length && !rows[0].first_started) {
                fetch(`${base}?user_id=eq.${userId}&lab_id=eq.${labId}`, {
                  method: 'PATCH',
                  headers: { ...h, Prefer: 'return=minimal' },
                  body: JSON.stringify({ first_started: new Date().toISOString() }),
                }).catch(() => {});
              } else if (!rows || !rows.length) {
                fetch(base, {
                  method: 'POST',
                  headers: { ...h, Prefer: 'return=minimal' },
                  body: JSON.stringify({ user_id: userId, lab_id: labId, first_started: new Date().toISOString(), status: 'in_progress' }),
                }).catch(() => {});
              }
            }).catch(() => {});
        }
      }
    }).catch((e) => {
      // No open request to reject (we already 202'd) — record the reason so the client's
      // GET /current poll reports it instead of just timing out.
      manager.noteLaunchFailure(userId, labId, e);
      metrics.inc('zaplabs_lab_launch_failures_total');
      log.error('lab.launch_failed', { labId, userId, secLevel: level, error: e.message, code: e.code || null });
    });
  });

  r.get('/:id/instances/current', async (req, res) => {
    const labId = parseInt(req.params.id, 10);
    const userId = await auth(req, res);
    if (!userId) return;
    const inst = await manager.current(userId, labId);
    if (inst) {
      // It's up — clear any stale background-launch failure.
      manager.clearLaunchFailure(userId, labId);
      return res.json({ ok: true, instance: publicView(inst) });
    }
    // Not up (yet). If a background launch failed, surface WHY so the client stops
    // polling and shows the reason instead of a generic timeout.
    const failure = manager.getLaunchFailure(userId, labId);
    return res.json({ ok: true, instance: null, failure: failure ? { error: failure.error } : null });
  });

  r.post('/:id/instances/current/extend', lifecycleLimiter, async (req, res) => {
    const labId = parseInt(req.params.id, 10);
    const userId = await auth(req, res);
    if (!userId) return;
    const inst = await manager.extend(userId, labId);
    if (!inst) return res.status(404).json({ ok: false, error: 'No running instance' });
    return res.json({ ok: true, instance: publicView(inst) });
  });

  r.delete('/:id/instances/current', lifecycleLimiter, async (req, res) => {
    const labId = parseInt(req.params.id, 10);
    const userId = await auth(req, res);
    if (!userId) return;
    const ok = await manager.terminate(userId, labId);
    return res.json({ ok: true, terminated: ok });
  });

  return r;
};
