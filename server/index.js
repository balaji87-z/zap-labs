const express = require('express');
const path = require('path');
const fs = require('fs');
const LAB_FLAGS = require('./labs');
const makeAuth = require('./lab-manager/auth');
const labManagerRoutes = require('./lab-manager/routes');
const manager = require('./lab-manager/manager');
const { makeLabProxy } = require('./lab-manager/proxy');
const { pingDocker } = require('./lab-manager/docker');
const { applySolve } = require('./scoring');
const { WALKTHROUGH_COST, coinsForLevels } = require('./coins');
const makeWallet = require('./wallet');

// ── Minimal .env loader (no dotenv dependency) ──
(function loadEnv() {
  try {
    const txt = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env — env may be set another way */ }
})();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
// The service key is a real project key (not the placeholder shipped in .env).
const CONFIGURED = !!(SUPABASE_URL && SERVICE_KEY && !SERVICE_KEY.startsWith('your_'));

const app = express();

// Lab reverse proxy (ROUTING_MODE=proxy). MUST be mounted before express.json so it can
// stream raw request bodies straight to the container. Only matches /i/<token>/… — inert
// in the default port/traefik modes (no instance carries a proxy token). See proxy.js.
app.use('/i/:token', makeLabProxy(manager));

// Cap request bodies: submit/manager payloads are tiny; a large body is only ever
// abuse (memory pressure). 64kb is comfortably above any legitimate request.
app.use(express.json({ limit: '64kb' }));

// Minimal in-memory sliding-window rate limiter (no dep). Keyed per caller; used to
// throttle flag brute-force on /submit. Single-process control plane, so a Map is fine.
function rateLimiter({ windowMs, max }) {
  const hits = new Map(); // key -> number[] (timestamps within window)
  return (req, res, next) => {
    const key = (req.headers.authorization || req.ip || 'anon').slice(0, 200);
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      res.setHeader('Retry-After', Math.ceil(windowMs / 1000));
      return res.status(429).json({ ok: false, error: 'Too many attempts — slow down' });
    }
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
    next();
  };
}
const submitLimiter = rateLimiter({ windowMs: 60_000, max: 30 });

// Per-(user,lab) mutex for the progress read-modify-write. Two concurrent solves of
// different levels of the same lab both read the same row and the second PATCH would
// otherwise clobber the first (lost update). Single-process control plane → an in-memory
// keyed FIFO lock serializes them. Keys self-GC when their chain drains.
const progressChains = new Map();
async function withProgressLock(key, fn) {
  const prev = progressChains.get(key) || Promise.resolve();
  let done;
  const next = new Promise((r) => { done = r; }); // never rejects — released in finally
  progressChains.set(key, next);
  try {
    await prev;
    return await fn();
  } finally {
    done();
    if (progressChains.get(key) === next) progressChains.delete(key);
  }
}

// Shared auth resolver (Supabase JWT → user id) for the manager + submit routes.
const resolveUserId = makeAuth({ SUPABASE_URL, SERVICE_KEY, CONFIGURED });

// ZAP-coin store (service role). Coins are earned on solve and spent to unlock a
// lab's full walkthrough — so students practise instead of reading the solution.
const wallet = makeWallet({ SUPABASE_URL, SERVICE_KEY });

// Public catalog: points + whether a container exists (NEVER flags). The client
// uses this as the single source for per-level points and to grey out labs with
// no target yet. Defined before the manager router so it isn't shadowed.
app.get('/api/labs/catalog', (_req, res) => {
  const labs = Object.entries(LAB_FLAGS).map(([id, l]) => ({
    id: Number(id), points: l.points, hasContainer: !!l.container,
  }));
  res.json({ ok: true, labs });
});

// Per-lab walkthrough (the lab's SOLUTION.md). Contains no real flags — the
// `FLAG{...}` in it is a placeholder; live flags are per-instance and random.
// GATED: costs WALKTHROUGH_COST coins per lab (unlock once, view forever) so students
// practise before reading the answer. The client can't bypass this by hitting the URL
// directly — the unlock is checked server-side. Defined before the manager mount so
// `/:id/solution` isn't shadowed by the instance routes.
function readSolution(labId) {
  const dir = LAB_FLAGS[labId]?.container?.dir;
  if (!dir) return null;
  try {
    return fs.readFileSync(path.join(__dirname, '..', 'labs', dir, 'SOLUTION.md'), 'utf8');
  } catch {
    return null;
  }
}

app.get('/api/labs/:id/solution', async (req, res) => {
  const labId = Number(req.params.id);
  const md = readSolution(labId);
  if (md == null) return res.status(404).json({ ok: false, error: 'No walkthrough for this lab yet.' });

  // Dev / unconfigured: no coin economy, serve freely so local dev isn't blocked.
  if (!CONFIGURED) return res.json({ ok: true, markdown: md });

  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    if (!(await wallet.isUnlocked(userId, labId))) {
      return res.status(402).json({
        ok: false, locked: true, needsUnlock: true, cost: WALKTHROUGH_COST,
        error: `Unlock this walkthrough for ${WALKTHROUGH_COST} coins first.`,
      });
    }
    return res.json({ ok: true, markdown: md });
  } catch (e) {
    console.error('[solution] unlock check failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not verify walkthrough access.' });
  }
});

// Wallet state for the HUD: balance + which lab walkthroughs are owned.
app.get('/api/wallet', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, coins: null, unlocks: [], configured: false });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const state = await wallet.getState(userId);
    return res.json({ ok: true, ...state, configured: true });
  } catch (e) {
    console.error('[wallet] state failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load your wallet.' });
  }
});

// Buy a lab's walkthrough (spend WALKTHROUGH_COST). Idempotent; server-authoritative.
app.post('/api/labs/:id/unlock', async (req, res) => {
  const labId = Number(req.params.id);
  if (!LAB_FLAGS[labId]?.container?.dir) {
    return res.status(404).json({ ok: false, error: 'No walkthrough for this lab yet.' });
  }
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured for coins.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const r = await wallet.purchaseUnlock(userId, labId, WALKTHROUGH_COST);
    if (!r.ok && r.insufficient) {
      return res.status(402).json({
        ok: false, insufficient: true, coins: r.coins, cost: WALKTHROUGH_COST,
        error: `Not enough coins — you need ${WALKTHROUGH_COST}, you have ${r.coins}.`,
      });
    }
    return res.json({ ok: true, coins: r.coins, alreadyUnlocked: !!r.alreadyUnlocked, cost: WALKTHROUGH_COST });
  } catch (e) {
    console.error('[unlock] purchase failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not complete the purchase.' });
  }
});

// Lab instance lifecycle (launch/status/extend/terminate). Mounted before the
// submit route below and before static — all under /api/labs.
app.use('/api/labs', labManagerRoutes(resolveUserId));

// ============================================================================
// CONTROL PLANE (trusted zone): validate a submitted flag SERVER-SIDE and write
// progress with the SERVICE ROLE. The client never sees flags and can't fake a
// completion — the write bypasses RLS and only happens on a correct flag.
//   POST /api/labs/:id/submit   Authorization: Bearer <supabase access token>
//                               { flag }
// ============================================================================
app.post('/api/labs/:id/submit', submitLimiter, async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  const lab = LAB_FLAGS[labId];
  const submitted = String((req.body && req.body.flag) || '').trim();
  if (!lab) return res.status(404).json({ ok: false, error: 'Unknown lab' });

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  if (!CONFIGURED) {
    return res.status(503).json({ ok: false, error: 'Server not configured — set SUPABASE_SERVICE_KEY in .env' });
  }

  // 1) Verify the caller's Supabase JWT → user id (rejects forged tokens).
  let userId;
  try {
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SERVICE_KEY },
    });
    if (!u.ok) return res.status(401).json({ ok: false, error: 'Invalid session' });
    userId = (await u.json()).id;
    if (!userId) return res.status(401).json({ ok: false, error: 'Invalid session' });
  } catch {
    return res.status(502).json({ ok: false, error: 'Auth check failed' });
  }

  // 2) Server-authoritative flag check AND which difficulty was solved. The level
  //    comes from the caller's live instance label (not the client) so a player
  //    can't claim a level they didn't launch. Labs with no container fall back to
  //    the static single flag and are treated as a full (all-levels) completion.
  let expectedFlag = lab.flag;
  let solvedLevel = null;
  try {
    const meta = await manager.instanceMeta(userId, labId);
    if (meta && meta.flag) { expectedFlag = meta.flag; solvedLevel = meta.level; }
  } catch { /* docker unavailable — fall back to static single-flag lab */ }
  if (submitted !== expectedFlag) return res.json({ ok: false, error: 'Incorrect flag' });

  // 3) Per-level scoring. Read the existing row, add the solved level, then
  //    recompute score + completion. A lab is fully "completed" only once all
  //    three levels are done (any order). low/medium = 3 pts each, high = the
  //    remainder (lab.points − 6). Every REST call is checked so a silent DB
  //    failure is never reported to the client as a successful solve.
  let payload;
  try {
    // Serialize the read-modify-write for this (user, lab) so concurrent level solves
    // can't clobber each other's merged `levels`/`score`.
    payload = await withProgressLock(`${userId}:${labId}`, async () => {
      const base = `${SUPABASE_URL}/rest/v1/user_progress`;
      const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };

      const lookup = await fetch(`${base}?user_id=eq.${userId}&lab_id=eq.${labId}&select=id,levels,score,status`, { headers: h });
      if (!lookup.ok) throw new Error(`lookup ${lookup.status}: ${await lookup.text()}`);
      const rows = await lookup.json();
      const existingRow = Array.isArray(rows) && rows.length ? rows[0] : null;

      // Pure scoring merge (see server/scoring.js — unit tested).
      const r = applySolve(existingRow, solvedLevel, lab.points);

      const row = { levels: r.levels, score: r.score, status: r.status };
      if (r.labCompleted) row.completed_at = new Date().toISOString();

      const write = existingRow
        ? await fetch(`${base}?user_id=eq.${userId}&lab_id=eq.${labId}`,
            { method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify(row) })
        : await fetch(base,
            { method: 'POST', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify({ user_id: userId, lab_id: labId, ...row }) });
      if (!write.ok) throw new Error(`write ${write.status}: ${await write.text()}`);

      return {
        ok: true,
        level: r.level,
        awarded: r.awarded,
        points: r.awarded,          // backward-compat alias
        already: r.already,
        levelsDone: r.levels,
        remaining: r.remaining,
        labCompleted: r.labCompleted,
        score: r.score,
        title: lab.title,
        coinsAwarded: coinsForLevels(r.newLevels), // coins paid for newly-solved level(s)
      };
    });
  } catch (e) {
    console.error('[submit] progress save FAILED:', e.message);
    return res.status(502).json({
      ok: false,
      error: 'Flag correct, but the server could not save your progress (database permissions). Run supabase_user_progress_grants.sql / supabase_lab_levels.sql, then retry.',
    });
  }

  // 3b) Credit ZAP coins for any newly-solved level, then report the fresh balance.
  //     Best-effort: the solve is already saved, so a wallet hiccup never fails it.
  try {
    payload.coins = payload.coinsAwarded > 0
      ? await wallet.award(userId, payload.coinsAwarded)
      : await wallet.ensureWallet(userId);
  } catch (e) {
    console.error('[submit] coin award failed:', e.message);
    payload.coins = null;
  }

  // 4) Auto-terminate the solved instance (best-effort; never fails the response).
  //    Set AUTO_TERMINATE_ON_SOLVE=false to keep the box up after a solve.
  if (process.env.AUTO_TERMINATE_ON_SOLVE !== 'false') {
    try { await manager.terminate(userId, labId); } catch { /* ignore teardown errors */ }
  }

  return res.json(payload);
});

// Static SPA (after the API so /api routes aren't shadowed).
app.use(express.static(path.join(__dirname, '..')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`ZAP-LABS server on http://localhost:${PORT}`);
  console.log(`  labs API: ${CONFIGURED ? 'ready' : 'NOT configured — set SUPABASE_SERVICE_KEY in .env'}`);
  const dockerUp = await pingDocker();
  console.log(`  lab-manager: ${dockerUp ? 'Docker reachable — container labs live' : 'Docker NOT reachable — start Docker Desktop to launch labs'}`);
  if (dockerUp) {
    console.log(`  routing: ${manager.routingMode}${manager.routingMode === 'traefik' ? ` (network ${manager.labNetwork} — Traefik must be up)` : ' (published host ports)'}`);
    try { await manager.init(); } catch (e) { console.log(`  routing init warning: ${e.message}`); }
    manager.startReaper(); // reap expired instances every 30s (+ once now)
  }
});
