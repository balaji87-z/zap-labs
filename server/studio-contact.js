'use strict';
// ── ZapLabs Studio — contact form delivery (P2, spec §7.7) ─────────────────────
// POST /api/studio/contact: rate-limited + honeypotted marketing inbox.
// Delivery is BOTH (user decision, 2026-10-03):
//   1. Supabase store → public.studio_contact_messages (service-role insert;
//      schema in studio-contact-schema.sql — paste into the SQL editor once)
//   2. Resend email   → STUDIO_CONTACT_TO (skipped when RESEND_API_KEY or
//      STUDIO_CONTACT_TO is unset)
// The message counts as delivered when EITHER path lands; both failing → 502.
// The honeypot field is invisible to humans: bots that fill it get a fake
// success and nothing is stored or emailed.
//
// This router mounts at /api/studio/contact BEFORE the /api/studio hardware
// alias (same router, different path wins by registration order) and stays
// outside the studio host auth gate — the form must work signed-out once the
// marketing pages open up. Spam control is the rate limit + honeypot.

const crypto = require('crypto');
const express = require('express');
const { rateLimiter } = require('./ratelimit');

const TOPICS = ['general', 'feedback', 'bug', 'press', 'partnership', 'education', 'other'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bad(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function validate(body) {
  const name = str(body.name);
  const email = str(body.email);
  const message = str(body.message);
  const topic = str(body.topic) || 'general';
  if (!name) throw bad('Name is required.');
  if (name.length > 120) throw bad('Name is too long (120 characters max).');
  if (!email) throw bad('Email is required.');
  if (email.length > 254 || !EMAIL_RE.test(email)) throw bad('That email address does not look right.');
  if (!TOPICS.includes(topic)) throw bad('Pick a topic from the list.');
  if (!message) throw bad('Say something first — the message is empty.');
  if (message.length > 4000) throw bad('Message is too long (4000 characters max).');
  return { name, email, topic, message };
}

function createContactRouter(deps = {}) {
  const {
    SUPABASE_URL = '',
    SERVICE_KEY = '',
    RESEND_API_KEY = '',
    EMAIL_FROM = '',
    CONTACT_TO = '',
    resolveUserId = null,
    rate = { windowMs: 15 * 60_000, max: 8 },
    fetchImpl = (...a) => fetch(...a),
  } = deps;

  const router = express.Router();
  const limiter = rateLimiter(rate);

  // Privacy: no raw IPs at rest — sha256(ip) truncated is enough to spot floods.
  const hashIp = (ip) => crypto.createHash('sha256').update(String(ip || '')).digest('hex').slice(0, 32);

  async function storeMessage(row) {
    const r = await fetchImpl(`${SUPABASE_URL}/rest/v1/studio_contact_messages`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error(`store HTTP ${r.status} ${detail.slice(0, 200)}`);
    }
    return true;
  }

  async function notifyByEmail({ name, email, topic, message, userId }) {
    const subject = `[ZapLabs Studio] ${topic} — ${name}`.slice(0, 200);
    const text = [
      `New studio contact message (${topic}).`,
      '',
      `From: ${name} <${email}>`,
      `Signed-in user: ${userId || 'anonymous'}`,
      '',
      message,
    ].join('\n');
    const r = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [CONTACT_TO],
        reply_to: email,
        subject,
        text,
      }),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error(`resend HTTP ${r.status} ${detail.slice(0, 200)}`);
    }
    return true;
  }

  async function deliver(req, res, value) {
    const attemptStore = Boolean(SUPABASE_URL && SERVICE_KEY);
    const attemptMail = Boolean(RESEND_API_KEY && CONTACT_TO);
    if (!attemptStore && !attemptMail) {
      console.error('[studio-contact] no delivery configured (need Supabase or RESEND_API_KEY + STUDIO_CONTACT_TO)');
      return res.status(502).json({ ok: false, error: 'Contact delivery is not configured — please try again later.' });
    }

    let userId = null;
    if (resolveUserId) {
      userId = await Promise.resolve(resolveUserId(req, { allowDev: true })).catch(() => null);
    }

    const ipHash = hashIp(req.ip || (req.socket && req.socket.remoteAddress));
    const userAgent = String((req.headers && req.headers['user-agent']) || '').slice(0, 300);

    const [stored, emailed] = await Promise.all([
      attemptStore
        ? storeMessage({ ...value, user_id: userId, ip_hash: ipHash, user_agent: userAgent })
            .catch((e) => { console.error('[studio-contact] store failed:', e.message); return false; })
        : Promise.resolve(false),
      attemptMail
        ? notifyByEmail({ ...value, userId })
            .catch((e) => { console.error('[studio-contact] email failed:', e.message); return false; })
        : Promise.resolve(false),
    ]);

    if (!stored && !emailed) {
      return res.status(502).json({ ok: false, error: 'We could not deliver your message — please try again in a minute.' });
    }
    return res.json({ ok: true, stored, emailed });
  }

  router.post('/', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    // Honeypot: the `website` input is visually hidden (no tabindex, no label
    // humans see). Bots that fill it get the success shape and zero delivery.
    if (str(body.website) !== '') {
      return res.json({ ok: true, stored: false, emailed: false });
    }

    let value;
    try {
      value = validate(body);
    } catch (e) {
      return res.status(e.status || 400).json({ ok: false, error: e.message });
    }

    // Rate limit AFTER validation so junk payloads can't burn a real user's
    // quota — only deliverable messages count against the window.
    return limiter(req, res, () => deliver(req, res, value));
  });

  return router;
}

module.exports = createContactRouter;
module.exports.TOPICS = TOPICS;
module.exports.validateContact = validate;
