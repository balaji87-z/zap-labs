'use strict';
// ── ZapLabs Studio — first-party analytics sink (P8e) ────────────────────────
// POST /api/studio/track: where window.zsTrack() beacons land when the
// optional Cloudflare beacon isn't present. Deliberately minimal — accept ONE
// fact (the event name), log it for the operator, answer 204. Nothing is
// stored and no detail crosses the wire: the client sends { event } only, so
// hrefs and prompts stay in the in-page buffer (window.__zsEvents) for tests
// and the console. Rate-limited generously because a marketing page beacons
// once per click; mounted BEFORE the /api/studio hardware alias, same as
// contact — Express matches in registration order.

const express = require('express');
const { rateLimiter } = require('./ratelimit');

function createTrackRouter(deps = {}) {
  const {
    rate = { windowMs: 60_000, max: 90 },
    jsonLimit = '16kb',
    log = console,
  } = deps;

  const router = express.Router();
  const limiter = rateLimiter(rate);

  router.post('/', limiter, express.json({ limit: jsonLimit }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const event = typeof body.event === 'string' ? body.event.trim() : '';
    if (!event) return res.status(400).json({ ok: false, error: 'event is required.' });
    if (event.length > 64) return res.status(400).json({ ok: false, error: 'event name too long.' });
    // Event name only — analytics must never carry user content.
    log.log(`[zs-track] ${event}`);
    return res.status(204).end();
  });

  return router;
}

module.exports = createTrackRouter;
