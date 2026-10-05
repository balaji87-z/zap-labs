// Resolve a request to a stable user id from the Supabase access token. Used by
// both the lab-manager (launch/terminate) and the submit control plane so the
// same user maps to the same container labels.
//
// When Supabase isn't configured, `allowDev` yields a stable per-token dev id so
// the platform still works locally. Submit passes allowDev:false — real auth is
// required there because it awards points.
//
// Fail-closed rule: the dev fallback ONLY applies when unconfigured. In a
// configured (production) server an invalid token is simply unauthenticated —
// allowDev must never rescue it, or every allowDev:true route becomes anonymous.
const crypto = require('crypto');
const { bearerOrSessionToken } = require('../session');

module.exports = function makeAuth({ SUPABASE_URL, SERVICE_KEY, CONFIGURED, bearerToken = bearerOrSessionToken }) {
  return async function resolveUserId(req, { allowDev = false } = {}) {
    // Bearer header first, httpOnly session cookie second (see server/session.js).
    // `bearerToken` is injectable so the studio subdomain resolves its OWN
    // cookie (studio_session) without touching the range's shared one.
    const token = bearerToken(req);

    if (CONFIGURED && token) {
      try {
        const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
          headers: { Authorization: `Bearer ${token}`, apikey: SERVICE_KEY },
        });
        if (u.ok) {
          const id = (await u.json()).id;
          if (id) return id;
        }
      } catch { /* fall through */ }
      // Configured but token invalid → unauthenticated. The dev fallback below
      // is unreachable here on purpose (see fail-closed rule above).
    }

    if (allowDev && !CONFIGURED) {
      const hash = token
        ? crypto.createHash('sha256').update(token).digest('hex')
        : crypto.createHash('sha256').update('local-dev').digest('hex');
      // Deterministic UUID v4 from token hash (valid UUID for PostgREST)
      return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-${((parseInt(hash[16],16)&3)|8).toString(16)}${hash.slice(17,20)}-${hash.slice(20,32)}`;
    }
    return null;
  };
};
