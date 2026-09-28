// Server-side ZAP-coin store — all coin reads/writes use the SERVICE ROLE (bypasses
// RLS) so the client can never mint or spend coins. Mirrors the REST pattern the
// submit control plane uses for user_progress.
//
// Concurrency: every coin MUTATION is serialized per user through a process-wide
// keyed mutex. Without it, two concurrent solves/unlocks interleave read-modify-write
// (lost update → free coins or negative balances). Single-process control plane, so an
// in-memory mutex is correct (same rationale as server/locks.js); it lives at module
// scope — NOT per makeWallet instance — because some routes mint a fresh instance per
// request, which must not bypass the serialization.
const { STARTING_COINS } = require('./coins');
const { makeKeyedMutex } = require('./locks');

const coinMutex = makeKeyedMutex();

module.exports = function makeWallet({ SUPABASE_URL, SERVICE_KEY }) {
  const base = `${SUPABASE_URL}/rest/v1`;
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };

  // Return the user's balance, lazily creating the wallet with the starting grant
  // the first time we see them (covers users who registered before coins existed).
  async function ensureWallet(userId) {
    const q = await fetch(`${base}/user_wallet?user_id=eq.${userId}&select=coins`, { headers: h });
    if (!q.ok) throw new Error(`wallet lookup ${q.status}: ${await q.text()}`);
    const rows = await q.json();
    if (Array.isArray(rows) && rows.length) return rows[0].coins;

    const ins = await fetch(`${base}/user_wallet`, {
      method: 'POST',
      headers: { ...h, Prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: userId, coins: STARTING_COINS }),
    });
    if (ins.ok) return STARTING_COINS;
    if (ins.status === 409) { // created concurrently — re-read
      const q2 = await fetch(`${base}/user_wallet?user_id=eq.${userId}&select=coins`, { headers: h });
      const r2 = await q2.json();
      if (Array.isArray(r2) && r2.length) return r2[0].coins;
    }
    throw new Error(`wallet create ${ins.status}: ${await ins.text()}`);
  }

  // Add (or subtract, with a negative delta) coins; returns the new balance.
  // Serialized per user — concurrent solves/quiz awards must not lose updates.
  async function award(userId, delta) {
    return coinMutex(userId, () => awardLocked(userId, delta));
  }

  // The unlocked inner step (caller already holds the per-user mutex).
  async function awardLocked(userId, delta) {
    const coins = await ensureWallet(userId);
    const next = coins + delta;
    const w = await fetch(`${base}/user_wallet?user_id=eq.${userId}`, {
      method: 'PATCH',
      headers: { ...h, Prefer: 'return=minimal' },
      body: JSON.stringify({ coins: next, updated_at: new Date().toISOString() }),
    });
    if (!w.ok) throw new Error(`wallet update ${w.status}: ${await w.text()}`);
    return next;
  }

  async function listUnlocks(userId) {
    const q = await fetch(`${base}/user_unlocks?user_id=eq.${userId}&select=lab_id`, { headers: h });
    if (!q.ok) throw new Error(`unlocks lookup ${q.status}: ${await q.text()}`);
    const rows = await q.json();
    return Array.isArray(rows) ? rows.map((r) => r.lab_id) : [];
  }

  async function isUnlocked(userId, labId) {
    const q = await fetch(`${base}/user_unlocks?user_id=eq.${userId}&lab_id=eq.${labId}&select=lab_id`, { headers: h });
    if (!q.ok) throw new Error(`unlock lookup ${q.status}: ${await q.text()}`);
    const rows = await q.json();
    return Array.isArray(rows) && rows.length > 0;
  }

  // Balance + owned walkthroughs, for the HUD.
  async function getState(userId) {
    const [coins, unlocks] = await Promise.all([ensureWallet(userId), listUnlocks(userId)]);
    return { coins, unlocks };
  }

  // Buy a lab's walkthrough. Idempotent (already-owned never charges again) and
  // guarded against negative balance. Serialized per user: two concurrent unlocks
  // of DIFFERENT labs can't both pass the balance check on the same funds (the
  // unlock row's PK only guards double-purchases of the SAME lab).
  // The unlock row's PK makes a same-lab double-click safe: only the insert that
  // actually creates the row charges the coins.
  async function purchaseUnlock(userId, labId, cost) {
    return coinMutex(userId, async () => {
      if (await isUnlocked(userId, labId)) {
        return { ok: true, alreadyUnlocked: true, coins: await ensureWallet(userId) };
      }
      const coins = await ensureWallet(userId);
      if (coins < cost) return { ok: false, insufficient: true, coins };

      const ins = await fetch(`${base}/user_unlocks`, {
        method: 'POST',
        headers: { ...h, Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: userId, lab_id: labId }),
      });
      if (ins.status === 409) { // raced another purchase — already owned, don't charge
        return { ok: true, alreadyUnlocked: true, coins };
      }
      if (!ins.ok) throw new Error(`unlock insert ${ins.status}: ${await ins.text()}`);

      const next = await awardLocked(userId, -cost);
      return { ok: true, alreadyUnlocked: false, coins: next };
    });
  }

  return { ensureWallet, award, listUnlocks, isUnlocked, getState, purchaseUnlock };
};
