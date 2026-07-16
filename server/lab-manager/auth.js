// Resolve a request to a stable user id from the Supabase access token. Used by
// both the lab-manager (launch/terminate) and the submit control plane so the
// same user maps to the same container labels.
//
// When Supabase isn't configured, `allowDev` yields a stable per-token dev id so
// the platform still works locally. Submit passes allowDev:false — real auth is
// required there because it awards points.
const crypto = require('crypto');

module.exports = function makeAuth({ SUPABASE_URL, SERVICE_KEY, CONFIGURED }) {
  return async function resolveUserId(req, { allowDev = false } = {}) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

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
      // Configured but token invalid → only dev fallback may rescue it.
    }

    if (allowDev) {
      return token
        ? 'dev-' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)
        : 'local-dev';
    }
    return null;
  };
};
