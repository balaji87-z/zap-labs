// ── Minimal .env loader (no dotenv dependency) ──
// MUST run before any require() that reads process.env at module load time.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
(function loadEnv() {
  try {
    const txt = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env — env may be set another way */ }
})();
const LAB_FLAGS = require('./labs');
const makeAuth = require('./lab-manager/auth');
const {
  readSessionCookie,
  bearerOrSessionToken,
  encodeSessionValue,
  setRequestSessionValue,
  sessionCookieHeaders,
  clearSessionCookieHeaders,
  jwtExp,
} = require('./session');
const labManagerRoutes = require('./lab-manager/routes');
const manager = require('./lab-manager/manager');
const attackerRoutes = require('./attacker/routes');
const hardwareRoutes = require('./hardware');
const createStudioMiddleware = require('./studio');
const createContactRouter = require('./studio-contact');
const createTrackRouter = require('./studio-track');
const attackerManager = require('./attacker/manager');
const mountConsoleProxy = require('./attacker/proxy');
const { pingDocker } = require('./lab-manager/docker');
const { applySolve } = require('./scoring');
const { WALKTHROUGH_COST, coinsForLevels } = require('./coins');
const makeWallet = require('./wallet');
const makeAchievements = require('./achievements-store');
const { redactFlags, sanitizeHistory, labContext, buildHintSystem, buildChatSystem,
  chatComplete, streamChat, makeAssistantUsage } = require('./assistant');
const { computeMastery } = require('./mastery');
const { getDailyChallenge, todayStr, msUntilMidnight, isDailySolved } = require('./daily');
const QUIZZES = require('./quiz-data');
const makeSeasonRollover = require('./season-rollover');
const { rateLimiter } = require('./ratelimit');
const { makeKeyedMutex } = require('./locks');
const { summarizeInstances, aggregateProgress } = require('./admin');
const metrics = require('./metrics');

// Number of labs that actually have a launchable target — the denominator for the
// "complete every available lab" achievement (labs without a container can't be solved).
const TOTAL_LABS = Object.values(LAB_FLAGS).filter((l) => l.container).length;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || '';
// TURNSTILE_SITEKEY is only used client-side (injected into login.html template).
// The service key is a real project key (not the placeholder shipped in .env).
const CONFIGURED = !!(SUPABASE_URL && SERVICE_KEY && !SERVICE_KEY.startsWith('your_'));

const app = express();

// In-memory quiz store for dev users (UUID not in auth.users, FK rejects Supabase writes)
const devQuizScores = new Map(); // `${userId}:${labId}` → { score, total, completed_at }

// ── Gzip compression (streaming, cached) ──
// Excludes the SSE tutor stream: compressing an event stream buffers chunks
// (fatal with Brotli — Chrome advertises `br`, curl doesn't, which is exactly
// why the stream worked over curl and arrived empty in the browser).
const compression = require('compression');
app.use(compression({
  filter: (req, res) => req.path !== '/api/assistant/stream' && compression.filter(req, res),
}));

// Same-origin console proxy: /console/<token>/* → the box's localhost port. Mounted FIRST (before
// the JSON body parser and every other route) so console traffic streams straight through untouched.
// Its WS upgrade handler is attached to the http.Server in the listen block below.
const consoleProxy = mountConsoleProxy(app, attackerManager);

// Cap request bodies: submit/manager payloads are tiny; a large body is only ever
// abuse (memory pressure). 64kb is comfortably above any legitimate request —
// EXCEPT board designs: P8a made ≥1000-object boards first-class (they even get
// a degraded render mode), and a board that size serializes past 64kb, so the
// design-bearing projects routes parse with their own still-bounded cap. This
// scoped parser registers FIRST — body-parser marks the body read, so the
// global json() below skips those requests and everything else stays at 64kb.
app.use('/api/studio/projects', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '64kb' }));

// Baseline security headers from Express itself. Production also sits behind Caddy
// (deploy/Caddyfile), which sets the SAME values — identical duplicates are harmless
// (browsers apply both; same policy twice = same result). Express must set them too
// because direct-to-Node exposure is real: start.sh publishes the app via ngrok
// straight to :3000, bypassing Caddy entirely. Keep the two in sync — Caddyfile is
// the documented twin. HSTS is deliberately Caddy-only: emitting it over
// plain-http localhost would pin HTTPS and break local dev.
app.disable('x-powered-by'); // don't advertise the stack
const CSP_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://unpkg.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://challenges.cloudflare.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' blob: https://unpkg.com https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com https://static.cloudflareinsights.com; worker-src 'self' blob:; frame-src 'self' https://challenges.cloudflare.com; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";
// The Studio's probe relay (studio/probe/relay.js) is a WebSocket on the user's
// own machine, for browsers without WebSerial. Only the studio host may reach
// it, and only on the relay's one port. A proxy in front that sets its own CSP
// must allow the same source, or the browser enforces the stricter of the two.
const STUDIO_CSP_POLICY = CSP_POLICY.replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:8787");
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN'); // console is iframed same-origin; blocks cross-origin clickjacking
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy', String(req.hostname || '').toLowerCase() === createStudioMiddleware.STUDIO_HOST ? STUDIO_CSP_POLICY : CSP_POLICY);
  next();
});

// Throttle flag brute-force on /submit: 30 attempts / 60s per caller (see ./ratelimit).
const submitLimiter = rateLimiter({ windowMs: 60_000, max: 30 });

// Throttle all other API writes (comments, challenges, clan ops, notes, unlocks,
// username changes…): 120 / 60s per caller. Spam/abuse containment, not brute-force
// protection — /submit keeps its own stricter budget above. Tunnel paths are
// excluded: /labs/proxy/* and /attacker/* carry live lab/console traffic (an
// exploit attempt is many requests by design); those are contained at
// launch-time (TTL + reaper + per-user instance caps) instead.
const writeLimiter = rateLimiter({ windowMs: 60_000, max: 120 });
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.path.startsWith('/labs/proxy/') || req.path.startsWith('/attacker/')) return next();
  return writeLimiter(req, res, next);
});

// Stricter limiter for auth session establishment (covers login + signup):
// 10 requests / 15 min per IP — matches Supabase guidance for auth endpoints.
const authSessionLimiter = rateLimiter({ windowMs: 15 * 60_000, max: 10 });

// Throttle the unauthenticated username oracle + user search: 30 / 60s per caller
// (keyed by IP without a session). Otherwise anyone can enumerate registered
// usernames at wire speed.
const oracleLimiter = rateLimiter({ windowMs: 60_000, max: 30 });

// Transparent session refresh: when the cookie's access token is expired (or
// expiring within 60s), swap it via the stored refresh token BEFORE routes run,
// so a 1h-old tab never sees a spurious 401. Best-effort — failures leave the
// cookie untouched and routes decide auth as before. Skipped unconfigured.
async function refreshSessionIfNeeded(req, res) {
  if (!CONFIGURED) return;
  const sess = readSessionCookie(req);
  if (!sess) return;
  const exp = jwtExp(sess.access_token);
  if (exp && exp * 1000 > Date.now() + 60000) return; // fresh — nothing to do
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: sess.refresh_token }),
    });
    if (!r.ok) return; // refresh dead (revoked/rotated) — routes will 401
    const data = await r.json();
    if (!data || typeof data.access_token !== 'string') return;
    const fresh = {
      access_token: data.access_token,
      refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : sess.refresh_token,
      remember: sess.remember,
    };
    setRequestSessionValue(req, encodeSessionValue(fresh)); // this request uses it now
    res.append('Set-Cookie', sessionCookieHeaders(req, fresh, fresh.remember === 1)); // later ones via cookie
  } catch { /* network down — leave the cookie; routes decide */ }
}
app.use('/api', (req, res, next) => {
  refreshSessionIfNeeded(req, res).then(() => next(), () => next());
});

// Free-form URL IDs must be inert: alphanumerics/dash/underscore only, so
// metacharacters (&, (, ), ,, /) can't alter PostgREST filter semantics on the
// service-role queries. Returns the value, or null when it must be rejected.
function safeIdParam(v) {
  const s = String(v ?? '');
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

// Bounded pagination for list endpoints. Every list read takes optional
// ?limit=&offset=; defaults keep normal UX intact while the hard max kills the
// unbounded-read vector (a thread/directory that grows forever must not let one
// request materialize the whole table). Responses include total/limit/offset
// (additive keys) so clients can note truncation honestly.
function pageParams(req, def = 100, max = 500) {
  let limit = parseInt(req.query?.limit, 10);
  let offset = parseInt(req.query?.offset, 10);
  if (!Number.isInteger(limit) || limit <= 0) limit = def;
  if (!Number.isInteger(offset) || offset < 0) offset = 0;
  return { limit: Math.min(limit, max), offset };
}

// Total row count from a PostgREST count=exact response (Content-Range: */N).
function totalFrom(res) {
  const cr = res.headers?.get?.('content-range') || '';
  const m = /\/(\d+)\s*$/.exec(cr);
  return m ? Number(m[1]) : null;
}

// Per-(user,lab) FIFO mutex for the progress read-modify-write: two concurrent level solves
// of the same lab both read the same row and the second PATCH would otherwise clobber the
// first (lost update). Serialized per key; keys self-GC when idle (see ./locks).
const withProgressLock = makeKeyedMutex();

// Per-clan FIFO mutex for multi-step clan mutations (leadership transfer,
// score updates, join/leave): two interleaved flows must not observe each
// other's half-written state. Same single-process rationale as locks.js.
const withClanLock = makeKeyedMutex();

// Shared auth resolver (Supabase JWT → user id) for the manager + submit routes.
const resolveUserId = makeAuth({ SUPABASE_URL, SERVICE_KEY, CONFIGURED });

// ── P5a: dedicated studio Supabase project ───────────────────────────────────
// The studio product is self-contained: its own auth users, data tables and
// login page live in STUDIO_SUPABASE_* when configured; otherwise the studio
// rides the shared project (transition fallback — zero downtime until the
// migration runs). The range's routers keep the shared client untouched.
const STUDIO_SUPABASE_URL = process.env.STUDIO_SUPABASE_URL || '';
const STUDIO_SERVICE_KEY = process.env.STUDIO_SUPABASE_SERVICE_KEY || '';
const STUDIO_CONFIGURED = !!(STUDIO_SUPABASE_URL && STUDIO_SERVICE_KEY && !STUDIO_SERVICE_KEY.startsWith('your_'));
const STUDIO_DB = {
  SUPABASE_URL: STUDIO_CONFIGURED ? STUDIO_SUPABASE_URL : SUPABASE_URL,
  SERVICE_KEY: STUDIO_CONFIGURED ? STUDIO_SERVICE_KEY : SERVICE_KEY,
};
const makeStudioAuth = require('./studio-auth');
const studioAuth = makeStudioAuth({
  SUPABASE_URL: STUDIO_DB.SUPABASE_URL,
  SERVICE_KEY: STUDIO_DB.SERVICE_KEY,
  CONFIGURED: STUDIO_CONFIGURED || CONFIGURED,
  TURNSTILE_SECRET,
  TURNSTILE_SITEKEY: process.env.TURNSTILE_SITEKEY || '',
});

// Transparent session refresh for the studio's OWN cookie (mirrors the shared
// refresh above): expired/expiring access tokens swap via the stored refresh
// token before routes run, so remember-me sessions survive past the hour.
async function refreshStudioSessionIfNeeded(req, res) {
  if (!STUDIO_DB.SUPABASE_URL || !STUDIO_DB.SERVICE_KEY) return;
  const sess = studioAuth.readSession(req);
  if (!sess) return;
  const exp = jwtExp(sess.access_token);
  if (exp && exp * 1000 > Date.now() + 60000) return; // fresh — nothing to do
  try {
    const r = await fetch(`${STUDIO_DB.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: STUDIO_DB.SERVICE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: sess.refresh_token }),
    });
    if (!r.ok) return; // refresh dead (revoked/rotated) — routes will 401
    const data = await r.json();
    if (!data || typeof data.access_token !== 'string') return;
    const fresh = {
      access_token: data.access_token,
      refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : sess.refresh_token,
      remember: sess.remember,
    };
    setRequestSessionValue(req, encodeSessionValue(fresh), studioAuth.cookieName); // this request uses it now
    res.append('Set-Cookie', studioAuth.cookieHeader(req, fresh, fresh.remember === 1)); // later ones via cookie
  } catch { /* network down — leave the cookie; routes decide */ }
}
app.use('/api', (req, res, next) => {
  refreshStudioSessionIfNeeded(req, res).then(() => next(), () => next());
});

// Keep-alive: Supabase pauses free-tier projects after ~7 days of inactivity.
// A weekly authenticated REST ping counts as activity so the dedicated studio
// project never quietly pauses (the range project is already active).
if (STUDIO_CONFIGURED) {
  const pingStudio = () => {
    fetch(`${STUDIO_SUPABASE_URL}/rest/v1/hardware_component_catalog?select=id&limit=1`, {
      headers: { apikey: STUDIO_SERVICE_KEY, Authorization: `Bearer ${STUDIO_SERVICE_KEY}` },
    }).catch(() => {});
  };
  pingStudio();
  setInterval(pingStudio, 7 * 24 * 60 * 60 * 1000).unref();
}

// ZAP-coin store (service role). Coins are earned on solve and spent to unlock a
// lab's full walkthrough — so students practise instead of reading the solution.
const wallet = makeWallet({ SUPABASE_URL, SERVICE_KEY });

// Achievements / first-blood / seasons store (service role, same pattern as the wallet).
const achievements = makeAchievements({ SUPABASE_URL, SERVICE_KEY });

// AI tutor usage caps (service role). Stateless per request; history is client-side.
const assistantUsage = makeAssistantUsage({ SUPABASE_URL, SERVICE_KEY });

// Weekly-season rollover: settles ended seasons (pays the champion). Runs on boot + hourly.
const seasonRollover = makeSeasonRollover({ SUPABASE_URL, SERVICE_KEY, wallet });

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

// ── Daily Challenge ─────────────────────────────────────────────────────────
// Today's challenge lab with 2x rewards. Public read; completion check requires auth.
app.get('/api/daily', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, daily: null });
  const date = todayStr();
  const labId = getDailyChallenge(date);
  if (!labId) return res.json({ ok: true, daily: null });
  const lab = LAB_FLAGS[labId];
  if (!lab) return res.json({ ok: true, daily: null });

  let solved = false;
  const userId = await resolveUserId(req, { allowDev: true });
  if (userId) {
    solved = await isDailySolved(userId, date, SUPABASE_URL, SERVICE_KEY);
  }

  return res.json({
    ok: true,
    daily: {
      labId,
      title: lab.title,
      points: lab.points,
      module: lab.module || 'unknown',
      difficulty: lab.difficulty || 'medium',
      solved,
      date,
      timeRemaining: msUntilMidnight(),
    },
  });
});

// ── Post-Lab Quiz ─────────────────────────────────────────────────────────
// GET /api/labs/:id/quiz — return user's existing quiz score (if any)
app.get('/api/labs/:id/quiz', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  if (!CONFIGURED) {
    const devScore = devQuizScores.get(`${await resolveUserId(req, { allowDev: true })}:${labId}`);
    return res.json({ ok: true, score: devScore || null });
  }
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_quiz_scores?user_id=eq.${userId}&lab_id=eq.${labId}&select=score,total,completed_at`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (q.ok) {
      const rows = await q.json();
      if (rows.length > 0) {
        const r0 = rows[0];
        return res.json({ ok: true, score: { score: r0.score, total: r0.total, completedAt: r0.completed_at } });
      }
    }
  } catch { /* fall through to dev store */ }
  // Fallback: in-memory dev store (FK prevents Supabase writes for dev users)
  const devScore = devQuizScores.get(`${userId}:${labId}`);
  return res.json({ ok: true, score: devScore || null });
});

// POST /api/labs/:id/quiz — submit quiz answers, score server-side, award coins
app.post('/api/labs/:id/quiz', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });

  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  const quizData = QUIZZES[labId];
  if (!quizData || !quizData.length) return res.status(404).json({ ok: false, error: 'No quiz available for this lab' });

  const answers = req.body?.answers;
  if (!Array.isArray(answers) || answers.length !== quizData.length) {
    return res.status(400).json({ ok: false, error: `Expected ${quizData.length} answers` });
  }
  // Each answer is validated against ITS OWN question's option count (option
  // counts may vary per question; Q1's length is not authoritative).
  if (!answers.every((a, i) => Number.isInteger(a) && a >= 0 && a < (quizData[i]?.opts?.length || 0))) {
    return res.status(400).json({ ok: false, error: 'Invalid answer values' });
  }

  // Check-then-insert-then-award must be atomic per (user, lab): two concurrent
  // submits would otherwise both pass the already-taken check, upsert-merge into
  // one row, and BOTH award coins. Serialized on the progress mutex (same key
  // family as /submit; quiz and solve of one lab never interleave).
  const devKey = `${userId}:${labId}`;
  return withProgressLock(`${userId}:quiz:${labId}`, async () => {
  // Check if already taken
  if (CONFIGURED) {
    try {
      const existing = await fetch(
        `${SUPABASE_URL}/rest/v1/lab_quiz_scores?user_id=eq.${userId}&lab_id=eq.${labId}&select=id`,
        { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
      );
      if (existing.ok) {
        const rows = await existing.json();
        if (rows.length > 0) return res.status(409).json({ ok: false, error: 'Quiz already completed', score: rows[0] });
      }
    } catch { /* fall through */ }
  }
  // Also check in-memory dev store
  if (devQuizScores.has(devKey)) {
    return res.status(409).json({ ok: false, error: 'Quiz already completed', score: devQuizScores.get(devKey) });
  }

  // Server-side scoring
  let correct = 0;
  for (let i = 0; i < quizData.length; i++) {
    if (answers[i] === quizData[i].a) correct++;
  }

  const coinsAwarded = correct * 5;

  // Upsert quiz score
  let upsertOk = false;
  if (CONFIGURED) {
    try {
      const upsertRes = await fetch(`${SUPABASE_URL}/rest/v1/lab_quiz_scores`, {
        method: 'POST',
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify({ user_id: userId, lab_id: labId, score: correct, total: quizData.length }),
      });
      upsertOk = upsertRes.ok;
      if (!upsertRes.ok) {
        const errBody = await upsertRes.text();
        console.error('[quiz] upsert failed:', upsertRes.status, errBody);
      }
    } catch (e) { console.error('[quiz] upsert error:', e.message); }
  }

  // Fallback: in-memory store for dev users (FK prevents Supabase writes)
  if (!upsertOk) {
    devQuizScores.set(devKey, { score: correct, total: quizData.length, completed_at: new Date().toISOString() });
    console.log('[quiz] saved to dev in-memory store:', devKey);
    upsertOk = true;
  }

  // Award coins
  let newCoins = null;
  if (coinsAwarded > 0) {
    try {
      await wallet.award(userId, coinsAwarded);
      const state = await wallet.getState(userId);
      newCoins = state.coins;
    } catch { /* ignore coin errors */ }
  }

  return res.json({ ok: true, score: correct, total: quizData.length, coinsAwarded, coins: newCoins });
  }); // withProgressLock(`${userId}:quiz:${labId}`)
});

// GET /api/quiz/scores — all quiz scores for the current user (batch load)
app.get('/api/quiz/scores', async (req, res) => {
  if (!CONFIGURED) {
    const userId = await resolveUserId(req, { allowDev: true });
    const scores = {};
    for (const [key, val] of devQuizScores) {
      if (key.startsWith(userId + ':')) {
        const labId = parseInt(key.split(':')[1], 10);
        scores[labId] = { score: val.score, total: val.total };
      }
    }
    return res.json({ ok: true, scores });
  }
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_quiz_scores?user_id=eq.${userId}&select=lab_id,score,total`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (q.ok) {
      const rows = await q.json();
      const scores = {};
      for (const r of rows) scores[r.lab_id] = { score: r.score, total: r.total };
      // Merge dev in-memory scores
      for (const [key, val] of devQuizScores) {
        if (key.startsWith(userId + ':')) {
          const labId = parseInt(key.split(':')[1], 10);
          if (!scores[labId]) scores[labId] = { score: val.score, total: val.total };
        }
      }
      return res.json({ ok: true, scores });
    }
  } catch { /* fall through */ }
  // Fallback: dev in-memory only
  const scores = {};
  for (const [key, val] of devQuizScores) {
    if (key.startsWith(userId + ':')) {
      const labId = parseInt(key.split(':')[1], 10);
      scores[labId] = { score: val.score, total: val.total };
    }
  }
  return res.json({ ok: true, scores });
});

// ── Lab Comments / Discussion ────────────────────────────────────────────────

// Helper: fetch usernames for a set of user IDs (cached 60s to avoid N+1 per request)
const _usernameCache = new Map(); // userId → { name, ts }
const USERNAME_CACHE_TTL = 60_000;
async function usernamesFor(ids) {
  if (!ids.length) return {};
  const unique = [...new Set(ids)];
  const now = Date.now();
  const uncached = unique.filter(id => {
    const c = _usernameCache.get(id);
    return !c || (now - c.ts) > USERNAME_CACHE_TTL;
  });
  const map = {};
  // Fill map from cache
  for (const id of unique) {
    const c = _usernameCache.get(id);
    if (c && (now - c.ts) <= USERNAME_CACHE_TTL) map[id] = c.name;
  }
  if (uncached.length) {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/users?id=in.(${uncached.join(',')})&select=id,username`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (q.ok) {
      const rows = await q.json();
      for (const r of rows) {
        const name = r.username || 'anonymous';
        _usernameCache.set(r.id, { name, ts: now });
        map[r.id] = name;
      }
    }
  }
  return map;
}

// GET /api/labs/:id/comments — all comments for a lab with upvote counts
app.get('/api/labs/:id/comments', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  if (!CONFIGURED) return res.json({ ok: true, comments: [] });

  const userId = await resolveUserId(req, { allowDev: true });
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };

  try {
    const { limit, offset } = pageParams(req, 100, 500);
    // Fetch one page of comments for this lab
    const cq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comments?lab_id=eq.${labId}&select=id,user_id,parent_id,content,created_at&order=created_at.asc&limit=${limit}&offset=${offset}`,
      { headers: { ...h, Prefer: 'count=exact' } },
    );
    if (!cq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' }); // configured: outage, not empty
    const total = totalFrom(cq);
    const comments = await cq.json();
    if (!comments.length) return res.json({ ok: true, comments: [], total: total ?? 0, limit, offset });

    // Fetch upvote counts for all comments
    const ids = comments.map(c => c.id);
    const uq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comment_upvotes?comment_id=in.(${ids.join(',')})&select=comment_id,user_id`,
      { headers: h },
    );
    const upvotes = uq.ok ? await uq.json() : [];

    // Build upvote map: commentId → { count, userUpvoted }
    const upvoteMap = {};
    for (const u of upvotes) {
      if (!upvoteMap[u.comment_id]) upvoteMap[u.comment_id] = { count: 0, userUpvoted: false };
      upvoteMap[u.comment_id].count++;
      if (u.user_id === userId) upvoteMap[u.comment_id].userUpvoted = true;
    }

    // Resolve usernames
    const userIds = [...new Set(comments.map(c => c.user_id))];
    const names = await usernamesFor(userIds);

    // Build response with usernames and upvote data
    const result = comments.map(c => ({
      id: c.id,
      userId: c.user_id,
      username: names[c.user_id] || 'anonymous',
      parentId: c.parent_id,
      content: c.content,
      createdAt: c.created_at,
      upvotes: upvoteMap[c.id]?.count || 0,
      userUpvoted: upvoteMap[c.id]?.userUpvoted || false,
    }));

    return res.json({ ok: true, comments: result, total: total ?? result.length, limit, offset });
  } catch (e) {
    console.error('[comments] GET error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/labs/:id/comments — create a comment
app.post('/api/labs/:id/comments', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });

  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  const content = String(req.body?.content || '').trim();
  if (!content || content.length > 2000) {
    return res.status(400).json({ ok: false, error: 'Comment must be 1–2000 characters.' });
  }
  const parentId = req.body?.parentId ?? req.body?.parent_id ?? null;
  if (parentId && !safeIdParam(parentId)) {
    return res.status(400).json({ ok: false, error: 'Invalid parent comment.' });
  }
  if (parentId) {
    // Validate parent exists and belongs to same lab
    const pq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comments?id=eq.${parentId}&lab_id=eq.${labId}&select=id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!pq.ok || !(await pq.json()).length) {
      return res.status(400).json({ ok: false, error: 'Invalid parent comment.' });
    }
  }

  try {
    const iq = await fetch(`${SUPABASE_URL}/rest/v1/lab_comments`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ user_id: userId, lab_id: labId, parent_id: parentId, content }),
    });
    if (!iq.ok) {
      console.error('[comments] POST failed:', iq.status, await iq.text().catch(() => ''));
      return res.status(502).json({ ok: false, error: 'Failed to save comment.' });
    }
    const rows = await iq.json();
    const comment = rows[0];
    const names = await usernamesFor([userId]);
    return res.json({
      ok: true,
      comment: {
        id: comment.id,
        userId,
        username: names[userId] || 'anonymous',
        parentId: comment.parent_id,
        content: comment.content,
        createdAt: comment.created_at,
        upvotes: 0,
        userUpvoted: false,
      },
    });
  } catch (e) {
    console.error('[comments] POST error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// DELETE /api/labs/:id/comments/:commentId — delete own comment
app.delete('/api/labs/:id/comments/:commentId', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  const commentId = safeIdParam(req.params.commentId);
  if (!commentId) return res.status(404).json({ ok: false, error: 'Comment not found' });
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });

  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  try {
    // Verify ownership AND lab scope: 404 when the comment isn't here at all,
    // 403 when it exists but isn't yours (message-endpoint convention).
    const vq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comments?id=eq.${commentId}&lab_id=eq.${labId}&select=user_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!vq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const vRows = await vq.json();
    if (!vRows.length) return res.status(404).json({ ok: false, error: 'Comment not found' });
    if (vRows[0].user_id !== userId) return res.status(403).json({ ok: false, error: 'Cannot delete this comment.' });
    // Delete (cascades to replies and upvotes via FK)
    const dq = await fetch(`${SUPABASE_URL}/rest/v1/lab_comments?id=eq.${commentId}&lab_id=eq.${labId}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    if (!dq.ok) return res.status(502).json({ ok: false, error: 'Failed to delete.' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[comments] DELETE error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/labs/:id/comments/:commentId/upvote — toggle upvote
app.post('/api/labs/:id/comments/:commentId/upvote', async (req, res) => {
  const labId = parseInt(req.params.id, 10);
  const commentId = safeIdParam(req.params.commentId);
  if (!commentId) return res.status(404).json({ ok: false, error: 'Comment not found' });
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });

  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  try {
    // Scope the vote: the comment must exist AND belong to the lab in the URL
    // (otherwise votes leak across labs), and nobody votes for themselves.
    const vq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comments?id=eq.${commentId}&select=id,user_id,lab_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!vq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const target = await vq.json();
    if (!target.length) return res.status(404).json({ ok: false, error: 'Comment not found' });
    if (Number(target[0].lab_id) !== labId) return res.status(404).json({ ok: false, error: 'Comment not found' });
    if (target[0].user_id === userId) return res.status(403).json({ ok: false, error: 'Cannot upvote your own comment' });

    // Check if already upvoted
    const cq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comment_upvotes?user_id=eq.${userId}&comment_id=eq.${commentId}&select=user_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!cq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const existing = await cq.json();

    if (existing.length > 0) {
      // Remove upvote (DELETE is idempotent: a concurrent double-remove still
      // converges on "no vote").
      const dq = await fetch(`${SUPABASE_URL}/rest/v1/lab_comment_upvotes?user_id=eq.${userId}&comment_id=eq.${commentId}`, {
        method: 'DELETE',
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
      });
      if (!dq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    } else {
      // Add upvote. The (user_id, comment_id) PK is the race guard: a
      // concurrent double-vote loses with 409, which means "already voted" —
      // so fall through to removing it (toggle semantics: two rapid clicks
      // net to no vote, exactly as if serialized).
      const iq = await fetch(`${SUPABASE_URL}/rest/v1/lab_comment_upvotes`, {
        method: 'POST',
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: userId, comment_id: commentId }),
      });
      if (iq.status === 409) {
        await fetch(`${SUPABASE_URL}/rest/v1/lab_comment_upvotes?user_id=eq.${userId}&comment_id=eq.${commentId}`, {
          method: 'DELETE',
          headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
        });
      } else if (!iq.ok) {
        return res.status(502).json({ ok: false, error: 'Upstream error' });
      }
    }

    // Get new count
    const aq = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_comment_upvotes?comment_id=eq.${commentId}&select=user_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    const all = aq.ok ? await aq.json() : [];
    const userUpvoted = all.some(u => u.user_id === userId);
    return res.json({ ok: true, upvotes: all.length, userUpvoted });
  } catch (e) {
    console.error('[comments] upvote error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── Challenges (Head-to-Head Races) ─────────────────────────────────────────

// GET /api/challenges — list current user's challenges
app.get('/api/challenges', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, challenges: [] });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
    const cq = await fetch(
      `${SUPABASE_URL}/rest/v1/challenges?or=(challenger_id.eq.${userId},opponent_id.eq.${userId})&select=*&order=created_at.desc&limit=50`,
      { headers: h },
    );
    if (!cq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const rows = await cq.json();
    // Resolve usernames
    const ids = [...new Set(rows.flatMap(r => [r.challenger_id, r.opponent_id, r.winner_id].filter(Boolean)))];
    const names = await usernamesFor(ids);
    const result = rows.map(r => ({
      id: r.id,
      challengerId: r.challenger_id,
      challengerName: names[r.challenger_id] || '???',
      opponentId: r.opponent_id,
      opponentName: names[r.opponent_id] || '???',
      labId: r.lab_id,
      status: r.status,
      winnerId: r.winner_id,
      winnerName: r.winner_id ? names[r.winner_id] : null,
      challengerTime: r.challenger_time,
      opponentTime: r.opponent_time,
      createdAt: r.created_at,
      startedAt: r.started_at,
      completedAt: r.completed_at,
    }));
    return res.json({ ok: true, challenges: result });
  } catch (e) {
    console.error('[challenges] GET error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/challenges — create a challenge
app.post('/api/challenges', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  const opponentUsername = String(req.body?.opponentUsername ?? req.body?.opponent_username ?? '').trim();
  const labId = parseInt(req.body?.labId ?? req.body?.lab_id, 10);
  if (!opponentUsername) return res.status(400).json({ ok: false, error: 'Missing opponent username.' });
  if (opponentUsername.length > 24) return res.status(400).json({ ok: false, error: 'Username too long.' });
  if (!labId || !LAB_FLAGS[labId]) return res.status(400).json({ ok: false, error: 'Invalid lab.' });

  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
    // Resolve opponent
    const oq = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(opponentUsername)}&select=id&limit=1`,
      { headers: h },
    );
    if (!oq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const oRows = await oq.json();
    if (!oRows.length) return res.status(404).json({ ok: false, error: 'User not found.' });
    const opponentId = oRows[0].id;
    if (opponentId === userId) return res.status(400).json({ ok: false, error: 'Cannot challenge yourself.' });

    // Check for existing active challenge between these users for this lab —
    // in EITHER direction (A→B and B→A are the same race; one-directional
    // checks let mirrored pending pairs pile up).
    const dq = await fetch(
      `${SUPABASE_URL}/rest/v1/challenges?or=(and(challenger_id.eq.${userId},opponent_id.eq.${opponentId}),and(challenger_id.eq.${opponentId},opponent_id.eq.${userId}))&lab_id=eq.${labId}&status=in.(pending,active)&select=id`,
      { headers: h },
    );
    if (dq.ok) {
      const existing = await dq.json();
      if (existing.length > 0) return res.status(409).json({ ok: false, error: 'Challenge already exists for this lab.' });
    }

    // Create challenge
    const iq = await fetch(`${SUPABASE_URL}/rest/v1/challenges`, {
      method: 'POST',
      headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ challenger_id: userId, opponent_id: opponentId, lab_id: labId, status: 'pending' }),
    });
    if (!iq.ok) {
      const err = await iq.text();
      console.error('[challenges] POST failed:', iq.status, err);
      return res.status(502).json({ ok: false, error: 'Failed to create challenge.' });
    }
    const rows = await iq.json();
    const c = rows[0];
    const names = await usernamesFor([userId, opponentId]);
    return res.json({
      ok: true,
      challenge: {
        id: c.id,
        challengerId: userId,
        challengerName: names[userId] || 'you',
        opponentId,
        opponentName: names[opponentId] || opponentUsername,
        labId: c.lab_id,
        status: c.status,
        createdAt: c.created_at,
      },
    });
  } catch (e) {
    console.error('[challenges] POST error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/challenges/:id/accept — accept a pending challenge
app.post('/api/challenges/:id/accept', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const challengeId = safeIdParam(req.params.id);
  if (!challengeId) return res.status(403).json({ ok: false, error: 'Cannot action this challenge.' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
    // 404 unknown id, 403 known-but-not-yours-or-not-pending.
    const vq = await fetch(
      `${SUPABASE_URL}/rest/v1/challenges?id=eq.${challengeId}&select=opponent_id,status`,
      { headers: h },
    );
    if (!vq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const vRows = await vq.json();
    if (!vRows.length) return res.status(404).json({ ok: false, error: 'Challenge not found.' });
    if (vRows[0].opponent_id !== userId || vRows[0].status !== 'pending') {
      return res.status(403).json({ ok: false, error: 'Cannot accept this challenge.' });
    }
    // Set active
    const uq = await fetch(`${SUPABASE_URL}/rest/v1/challenges?id=eq.${challengeId}`, {
      method: 'PATCH',
      headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'active', started_at: new Date().toISOString() }),
    });
    if (!uq.ok) return res.status(502).json({ ok: false, error: 'Failed to accept.' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[challenges] accept error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/challenges/:id/decline — decline a pending challenge
app.post('/api/challenges/:id/decline', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const challengeId = safeIdParam(req.params.id);
  if (!challengeId) return res.status(403).json({ ok: false, error: 'Cannot action this challenge.' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
    // 404 unknown id, 403 known-but-not-yours-or-not-pending (mirrors accept).
    const vq = await fetch(
      `${SUPABASE_URL}/rest/v1/challenges?id=eq.${challengeId}&select=opponent_id,status`,
      { headers: h },
    );
    if (!vq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const vRows = await vq.json();
    if (!vRows.length) return res.status(404).json({ ok: false, error: 'Challenge not found.' });
    if (vRows[0].opponent_id !== userId || vRows[0].status !== 'pending') {
      return res.status(403).json({ ok: false, error: 'Cannot decline this challenge.' });
    }
    await fetch(`${SUPABASE_URL}/rest/v1/challenges?id=eq.${challengeId}`, {
      method: 'PATCH',
      headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'expired' }),
    });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[challenges] decline error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ── Clans ────────────────────────────────────────────────────────────────────

// GET /api/clans — list all clans with member count and score
app.get('/api/clans', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, clans: [] });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
    const { limit, offset } = pageParams(req, 50, 200);
    const cq = await fetch(
      `${SUPABASE_URL}/rest/v1/clans?select=*,clan_scores(score,labs),clan_members(count)&order=name.asc&limit=${limit}&offset=${offset}`,
      { headers: { ...h, Prefer: 'count=exact' } },
    );
    if (!cq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const clansTotal = totalFrom(cq);
    const clans = await cq.json();
    // Fetch member counts and leader IDs separately
    const ids = clans.map(c => c.id);
    const counts = {};
    const leaderIds = {};
    if (ids.length) {
      const mc = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=in.(${ids.join(',')})&select=clan_id,user_id,role`,
        { headers: h },
      );
      if (mc.ok) {
        const members = await mc.json();
        for (const m of members) {
          counts[m.clan_id] = (counts[m.clan_id] || 0) + 1;
          if (m.role === 'leader') leaderIds[m.clan_id] = m.user_id;
        }
      }
    }
    const allLeaderIds = [...new Set(Object.values(leaderIds))];
    const leaderMap = allLeaderIds.length ? await usernamesFor(allLeaderIds, h) : {};

    const result = clans.map(c => ({
      id: c.id,
      name: c.name,
      tag: c.tag,
      description: c.description,
      leaderName: leaderMap[leaderIds[c.id]] || '???',
      score: c.clan_scores?.score || 0,
      labs: c.clan_scores?.labs || 0,
      memberCount: counts[c.id] || 0,
      createdAt: c.created_at,
    }));

    return res.json({ ok: true, clans: result, total: clansTotal ?? result.length, limit, offset });
  } catch (e) {
    console.error('[clans] GET error:', e.message);
    return res.json({ ok: true, clans: [] });
  }
});

// GET /api/clans/my — get current user's clan
app.get('/api/clans/my', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, clan: null });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json', Prefer: 'return=representation' };
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?user_id=eq.${userId}&select=clan_id,role,clans(id,name,tag,description,clan_scores(score,labs))`,
      { headers: h },
    );
    if (!mq.ok) {
      const err = await mq.text();
      console.error('[clans] my query failed:', mq.status, err);
      return res.json({ ok: true, clan: null });
    }
    const rows = await mq.json();
    if (!rows.length) return res.json({ ok: true, clan: null });
    const row = rows[0];
    const clan = row.clans;
    if (!clan) return res.json({ ok: true, clan: null });

    // Get member list with usernames
    const memberQuery = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${clan.id}&select=user_id,role,joined_at`,
      { headers: h },
    );
    const members = memberQuery.ok ? await memberQuery.json() : [];
    const memberIds = members.map(m => m.user_id);
    const nameMap = await usernamesFor(memberIds, h);

    return res.json({
      ok: true,
      clan: {
        id: clan.id,
        name: clan.name,
        tag: clan.tag,
        description: clan.description,
        score: clan.clan_scores?.score || 0,
        labs: clan.clan_scores?.labs || 0,
        myRole: row.role,
        members: members.map(m => ({
          userId: m.user_id,
          username: nameMap[m.user_id] || '???',
          role: m.role,
          joinedAt: m.joined_at,
        })),
      },
    });
  } catch (e) {
    console.error('[clans] my error:', e.message);
    return res.json({ ok: true, clan: null });
  }
});

// POST /api/clans — create a new clan
app.post('/api/clans', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const { name, tag, description } = req.body || {};
  if (typeof name !== 'string' || typeof tag !== 'string' || (description != null && typeof description !== 'string')) {
    return res.status(400).json({ ok: false, error: 'Name, tag, and description must be strings.' });
  }
  if (!name.trim() || !tag.trim()) return res.status(400).json({ ok: false, error: 'Name and tag required' });
  if (name.length > 30 || tag.length > 6) return res.status(400).json({ ok: false, error: 'Name max 30, tag max 6 chars' });
  if ((description || '').length > 500) return res.status(400).json({ ok: false, error: 'Description max 500 chars' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json', Prefer: 'return=representation' };
    return withClanLock(`user:${userId}`, async () => {

      // Check if user already in a clan
      const existing = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?user_id=eq.${userId}&select=clan_id`,
        { headers: h },
      );
      if (existing.ok) {
        const rows = await existing.json();
        if (rows.length) return res.status(409).json({ ok: false, error: 'Already in a clan' });
      }

      // Create clan
      const cq = await fetch(`${SUPABASE_URL}/rest/v1/clans`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ name, tag: tag.toUpperCase(), description: description || '', creator_id: userId }),
      });
      if (!cq.ok) {
        // Match on status code, not error text: 409 is the unique-name/tag
        // constraint (PostgREST surfaces it as 409 regardless of wording).
        if (cq.status === 409) return res.status(409).json({ ok: false, error: 'Name or tag already taken' });
        return res.status(500).json({ ok: false, error: 'Failed to create clan' });
      }
      const [clan] = await cq.json();

      // Add creator as leader — check response; if this fails, clean up the clan
      const memberRes = await fetch(`${SUPABASE_URL}/rest/v1/clan_members`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ clan_id: clan.id, user_id: userId, role: 'leader' }),
      });
      if (!memberRes.ok) {
        const err = await memberRes.text();
        console.error('[clans] auto-join failed:', err);
        // Rollback: delete the clan since we couldn't add the creator
        await fetch(`${SUPABASE_URL}/rest/v1/clans?id=eq.${clan.id}`, {
          method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' },
        });
        return res.status(500).json({ ok: false, error: 'Failed to add you to the clan' });
      }

      // Initialize score — non-critical, log on failure
      const scoreRes = await fetch(`${SUPABASE_URL}/rest/v1/clan_scores`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ clan_id: clan.id, score: 0, labs: 0 }),
      });
      if (!scoreRes.ok) {
        console.error('[clans] score init failed:', await scoreRes.text());
      }

      // Backfill: add creator's existing completed labs to clan score
      const upQ = await fetch(
        `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&status=eq.completed&select=score`,
        { headers: h },
      );
      if (upQ.ok) {
        const rows = await upQ.json();
        const totalScore = rows.reduce((s, r) => s + (r.score || 0), 0);
        const totalLabs = rows.length;
        if (totalScore > 0 || totalLabs > 0) {
          const cur = await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${clan.id}&select=score,labs`, { headers: h });
          if (cur.ok) {
            const [cs] = await cur.json();
            const newScore = Math.max((cs?.score || 0) + totalScore, 0);
            const newLabs = Math.max((cs?.labs || 0) + totalLabs, 0);
            await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${clan.id}`, {
              method: 'PATCH',
              headers: h,
              body: JSON.stringify({ score: newScore, labs: newLabs }),
            });
          }
        }
      }

      return res.json({ ok: true, clan: { id: clan.id, name: clan.name, tag: clan.tag } });
    });
  } catch (e) {
    console.error('[clans] create error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/clans/:id/join — join a clan
app.post('/api/clans/:id/join', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };
    return withClanLock(`clan:${clanId}`, async () => {

      // Check if already in a clan
      const existing = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?user_id=eq.${userId}&select=clan_id`,
        { headers: h },
      );
      if (existing.ok) {
        const rows = await existing.json();
        if (rows.length) return res.status(409).json({ ok: false, error: 'Already in a clan' });
      }

      // Check clan exists (upstream failure is 502, not "not found").
      const cq = await fetch(`${SUPABASE_URL}/rest/v1/clans?id=eq.${clanId}&select=id`, { headers: h });
      if (!cq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
      const crows = await cq.json();
      if (!crows.length) return res.status(404).json({ ok: false, error: 'Clan not found' });

      // Check max members (20)
      const mc = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&select=user_id`,
        { headers: h },
      );
      if (mc.ok) {
        const members = await mc.json();
        if (members.length >= 20) return res.status(409).json({ ok: false, error: 'Clan is full (max 20)' });
      }

      const jq = await fetch(`${SUPABASE_URL}/rest/v1/clan_members`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ clan_id: clanId, user_id: userId, role: 'member' }),
      });
      if (!jq.ok) return res.status(500).json({ ok: false, error: 'Failed to join' });

      // Backfill: add user's existing completed labs to clan score
      const upQ = await fetch(
        `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&status=eq.completed&select=score`,
        { headers: h },
      );
      if (upQ.ok) {
        const rows = await upQ.json();
        const totalScore = rows.reduce((s, r) => s + (r.score || 0), 0);
        const totalLabs = rows.length;
        if (totalScore > 0 || totalLabs > 0) {
          const cur = await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}&select=score,labs`, { headers: h });
          if (cur.ok) {
            const [cs] = await cur.json();
            const newScore = Math.max((cs?.score || 0) + totalScore, 0);
            const newLabs = Math.max((cs?.labs || 0) + totalLabs, 0);
            await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}`, {
              method: 'PATCH',
              headers: h,
              body: JSON.stringify({ score: newScore, labs: newLabs }),
            });
          }
        }
      }

      return res.json({ ok: true });
    });
  } catch (e) {
    console.error('[clans] join error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/clans/:id/transfer-leader — transfer leadership to another member
app.post('/api/clans/:id/transfer-leader', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  const new_leader_id = req.body?.newLeaderId ?? req.body?.new_leader_id;
  if (!new_leader_id) return res.status(400).json({ ok: false, error: 'new_leader_id is required' });
  if (new_leader_id === userId) return res.status(400).json({ ok: false, error: 'Cannot transfer leadership to yourself' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };

    // Verify requester is the leader
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: h },
    );
    if (!mq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const rows = await mq.json();
    if (!rows.length) return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    if (rows[0].role !== 'leader') return res.status(403).json({ ok: false, error: 'Only the leader can transfer leadership' });

    // Verify new leader is a member of this clan
    const nq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${new_leader_id}&select=role`,
      { headers: h },
    );
    if (!nq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const nRows = await nq.json();
    if (!nRows.length) return res.status(400).json({ ok: false, error: 'Target user is not a member of this clan' });

    // Demote + promote as ONE atomic unit under the per-clan lock. Two separate
    // PATCHes with a crash/502/concurrent transfer between them would strand a
    // leaderless clan (nobody could transfer, delete, or pin afterwards). On a
    // promote failure the demotion is rolled back so leadership is never lost.
    return withClanLock(`clan:${clanId}`, async () => {
      // Re-verify leadership inside the lock (a concurrent transfer may have won).
      const rq = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
        { headers: h },
      );
      if (!rq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
      const rRows = await rq.json();
      if (!rRows.length || rRows[0].role !== 'leader') {
        return res.status(403).json({ ok: false, error: 'Only the leader can transfer leadership' });
      }

      // Demote old leader → member
      const d1 = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}`,
        { method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify({ role: 'member' }) },
      );
      if (!d1.ok) return res.status(500).json({ ok: false, error: 'Failed to demote leader' });

      // Promote new leader → leader
      const d2 = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${new_leader_id}`,
        { method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify({ role: 'leader' }) },
      );
      if (!d2.ok) {
        // Roll back: re-promote the demoter so the clan never ends leaderless.
        await fetch(
          `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}`,
          { method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify({ role: 'leader' }) },
        ).catch(() => {});
        return res.status(500).json({ ok: false, error: 'Failed to promote new leader' });
      }

      return res.json({ ok: true });
    });
  } catch (e) {
    console.error('[clans] transfer-leader error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/clans/:id/leave — leave your clan
app.post('/api/clans/:id/leave', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };
    return withClanLock(`clan:${clanId}`, async () => {

      // Check if user is the leader
      const mq = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
        { headers: h },
      );
      if (!mq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
      const rows = await mq.json();
      if (!rows.length) return res.status(403).json({ ok: false, error: 'Not a member of this clan' });

      if (rows[0].role === 'leader') {
        const cq = await fetch(
          `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&select=user_id`,
          { headers: h },
        );
        if (!cq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
        const members = await cq.json();
        if (members.length > 1) {
          return res.status(400).json({ ok: false, error: 'Transfer leadership before leaving' });
        }
        return res.status(400).json({ ok: false, error: 'Leader cannot leave. Delete the clan instead.' });
      }

      // Rollback: subtract user's completed labs from clan score before removing
      const upQ = await fetch(
        `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&status=eq.completed&select=score`,
        { headers: h },
      );
      if (upQ.ok) {
        const upRows = await upQ.json();
        const totalScore = upRows.reduce((s, r) => s + (r.score || 0), 0);
        const totalLabs = upRows.length;
        if (totalScore > 0 || totalLabs > 0) {
          const cur = await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}&select=score,labs`, { headers: h });
          if (cur.ok) {
            const [cs] = await cur.json();
            const newScore = Math.max((cs?.score || 0) - totalScore, 0);
            const newLabs = Math.max((cs?.labs || 0) - totalLabs, 0);
            await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}`, {
              method: 'PATCH',
              headers: h,
              body: JSON.stringify({ score: newScore, labs: newLabs }),
            });
          }
        }
      }

      const dq = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}`,
        { method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' } },
      );
      if (!dq.ok) return res.status(500).json({ ok: false, error: 'Failed to leave' });
      return res.json({ ok: true });
    });
  } catch (e) {
    console.error('[clans] leave error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// DELETE /api/clans/:id — delete a clan (leader only)
app.delete('/api/clans/:id', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };

    // Verify user is the leader of this clan
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: h },
    );
    if (!mq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const rows = await mq.json();
    if (!rows.length) return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    if (rows[0].role !== 'leader') return res.status(403).json({ ok: false, error: 'Only the leader can delete the clan' });

    // Delete the clan (FK cascades handle clan_members and clan_scores)
    const dq = await fetch(
      `${SUPABASE_URL}/rest/v1/clans?id=eq.${clanId}`,
      { method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' } },
    );
    if (!dq.ok) return res.status(500).json({ ok: false, error: 'Failed to delete clan' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[clans] delete error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ─────────────────────────────────────────────
// CLAN FORUM
// ─────────────────────────────────────────────

// GET /api/clans/:id/messages — fetch messages (pinned first, then by date)
app.get('/api/clans/:id/messages', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, messages: [] });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };

    // Verify user is a member of this clan
    const mm = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: h },
    );
    if (!mm.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const memRows = await mm.json();
    if (!memRows.length) return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    const isLeader = memRows[0].role === 'leader';

    // Fetch one page of messages
    const { limit, offset } = pageParams(req, 100, 500);
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_messages?clan_id=eq.${encodeURIComponent(clanId)}&select=id,user_id,content,pinned,edited_at,created_at&order=pinned.desc,created_at.asc&limit=${limit}&offset=${offset}`,
      { headers: { ...h, Prefer: 'count=exact' } },
    );
    if (!mq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const total = totalFrom(mq);
    const msgs = await mq.json();

    // Resolve usernames
    const userIds = [...new Set(msgs.map(m => m.user_id))];
    const nameMap = await usernamesFor(userIds);

    const messages = msgs.map(m => ({
      id: m.id,
      userId: m.user_id,
      username: nameMap[m.user_id] || 'anonymous',
      content: m.content,
      pinned: m.pinned,
      editedAt: m.edited_at,
      createdAt: m.created_at,
    }));

    // Get unread count
    const rq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_message_reads?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=last_read_at`,
      { headers: h },
    );
    let unreadCount = 0;
    if (rq.ok) {
      const readRows = await rq.json();
      if (readRows.length) {
        const lastRead = readRows[0].last_read_at;
        unreadCount = messages.filter(m => !m.pinned && m.createdAt > lastRead && m.userId !== userId).length;
      } else {
        // Never read — all non-self messages are unread
        unreadCount = messages.filter(m => m.userId !== userId).length;
      }
    }

    return res.json({ ok: true, messages, isLeader, unreadCount, total: total ?? messages.length, limit, offset });
  } catch (e) {
    console.error('[clans] messages GET error:', e.message);
    return res.json({ ok: true, messages: [], isLeader: false, unreadCount: 0 });
  }
});

// POST /api/clans/:id/messages — post a new message
app.post('/api/clans/:id/messages', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  const content = String(req.body?.content ?? '');
  if (!content.trim()) return res.status(400).json({ ok: false, error: 'Message required' });
  if (content.length > 2000) return res.status(400).json({ ok: false, error: 'Max 2000 characters' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json', Prefer: 'return=representation' };

    // Verify membership
    const mm = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!mm.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const memRows = await mm.json();
    if (!memRows.length) return res.status(403).json({ ok: false, error: 'Not a member of this clan' });

    // Insert message
    const iq = await fetch(`${SUPABASE_URL}/rest/v1/clan_messages`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ clan_id: clanId, user_id: userId, content: content.trim() }),
    });
    if (!iq.ok) {
      // Generic to the client — PostgREST error text names tables/constraints
      // (schema disclosure + oracle). Details go to the server log only.
      try { console.error('[clans] message insert failed:', iq.status, JSON.stringify(await iq.json()).slice(0, 200)); } catch { /* ignore */ }
      return res.status(500).json({ ok: false, error: 'Failed to post' });
    }
    const [inserted] = await iq.json();

    // Resolve username
    const nameMap = await usernamesFor([userId]);

    return res.json({
      ok: true,
      message: { id: inserted.id, userId, username: nameMap[userId] || 'anonymous', content: content.trim(), pinned: false, editedAt: null, createdAt: inserted.created_at },
    });
  } catch (e) {
    console.error('[clans] messages POST error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// PATCH /api/clans/:id/messages/:msgId — edit a message (own only)
app.patch('/api/clans/:id/messages/:msgId', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const msgId = safeIdParam(req.params.msgId);
  if (!msgId) return res.status(404).json({ ok: false, error: 'Message not found' });
  const clanId = req.params.id;
  const content = String(req.body?.content ?? '');
  if (!content.trim()) return res.status(400).json({ ok: false, error: 'Message required' });
  if (content.length > 2000) return res.status(400).json({ ok: false, error: 'Max 2000 characters' });
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json', Prefer: 'return=representation' };

    // Verify ownership AND clan scope: the message must live in the clan in the
    // URL, or a leader of clan B could edit/pin/delete clan A's messages.
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&clan_id=eq.${encodeURIComponent(clanId)}&select=user_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!mq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const rows = await mq.json();
    if (!rows.length) return res.status(404).json({ ok: false, error: 'Message not found' });
    if (rows[0].user_id !== userId) return res.status(403).json({ ok: false, error: 'Cannot edit others\' messages' });

    const uq = await fetch(`${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&clan_id=eq.${encodeURIComponent(clanId)}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ content: content.trim(), edited_at: new Date().toISOString() }),
    });
    if (!uq.ok) return res.status(500).json({ ok: false, error: 'Failed to edit' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[clans] messages PATCH error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// DELETE /api/clans/:id/messages/:msgId — delete message (own or leader)
app.delete('/api/clans/:id/messages/:msgId', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const msgId = safeIdParam(req.params.msgId);
  if (!msgId) return res.status(404).json({ ok: false, error: 'Message not found' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };

    // Get message owner + user role
    const [mr, ur] = await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&select=user_id,clan_id`, { headers: h }),
      fetch(`${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`, { headers: h }),
    ]);
    if (!mr.ok || !ur.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const msgRows = await mr.json();
    if (!msgRows.length) return res.status(404).json({ ok: false, error: 'Message not found' });
    // Clan scope: a leader of THIS clan must not reach into ANOTHER clan's messages.
    if (msgRows[0].clan_id !== clanId) return res.status(404).json({ ok: false, error: 'Message not found' });
    const roleRows = await ur.json();
    if (!roleRows.length) return res.status(403).json({ ok: false, error: 'Not a member' });

    const isOwner = msgRows[0].user_id === userId;
    const isLeader = roleRows[0].role === 'leader';
    if (!isOwner && !isLeader) return res.status(403).json({ ok: false, error: 'Not authorized' });

    const dq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&clan_id=eq.${encodeURIComponent(clanId)}`,
      { method: 'DELETE', headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' } },
    );
    if (!dq.ok) return res.status(500).json({ ok: false, error: 'Failed to delete' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[clans] messages DELETE error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/clans/:id/messages/:msgId/pin — toggle pin (leader only)
app.post('/api/clans/:id/messages/:msgId/pin', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const msgId = safeIdParam(req.params.msgId);
  if (!msgId) return res.status(404).json({ ok: false, error: 'Message not found' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };

    // Verify leader
    const ur = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: h },
    );
    if (!ur.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const roleRows = await ur.json();
    if (!roleRows.length || roleRows[0].role !== 'leader') return res.status(403).json({ ok: false, error: 'Leader only' });

    // Get current pinned state (clan-scoped: a leader here must not pin another clan's messages)
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&clan_id=eq.${encodeURIComponent(clanId)}&select=pinned`,
      { headers: h },
    );
    if (!mq.ok) return res.status(500).json({ ok: false, error: 'Server error' });
    const msgRows = await mq.json();
    if (!msgRows.length) return res.status(404).json({ ok: false, error: 'Message not found' });

    const newPinned = !msgRows[0].pinned;
    const uq = await fetch(`${SUPABASE_URL}/rest/v1/clan_messages?id=eq.${msgId}&clan_id=eq.${encodeURIComponent(clanId)}`, {
      method: 'PATCH',
      headers: { ...h, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: newPinned }),
    });
    if (!uq.ok) return res.status(500).json({ ok: false, error: 'Failed to update' });
    return res.json({ ok: true, pinned: newPinned });
  } catch (e) {
    console.error('[clans] messages PIN error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// Clan membership gate shared by the forum auxiliary endpoints (reads receipts,
// typing presence). Returns the member role or null. Mirrors the check the
// message list/post/edit/delete/pin routes each perform inline.
async function clanMemberRole(clanId, userId, h) {
  try {
    const mq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_members?clan_id=eq.${encodeURIComponent(clanId)}&user_id=eq.${userId}&select=role`,
      { headers: h },
    );
    if (!mq.ok) return null;
    const rows = await mq.json();
    return rows.length ? rows[0].role : null;
  } catch {
    return null;
  }
}

// POST /api/clans/:id/messages/read — mark as read
app.post('/api/clans/:id/messages/read', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };

    if (!(await clanMemberRole(clanId, userId, h))) {
      return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    }

    // Upsert last_read_at
    const uq = await fetch(`${SUPABASE_URL}/rest/v1/clan_message_reads`, {
      method: 'POST',
      headers: { ...h, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ clan_id: clanId, user_id: userId, last_read_at: new Date().toISOString() }),
    });
    if (!uq.ok) return res.status(500).json({ ok: false, error: 'Failed to mark read' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[clans] messages READ error:', e.message);
    return res.json({ ok: true });
  }
});

// POST /api/clans/:id/messages/typing — set typing indicator
app.post('/api/clans/:id/messages/typing', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };

    if (!(await clanMemberRole(clanId, userId, h))) {
      return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    }

    // Upsert with expiry
    const uq = await fetch(`${SUPABASE_URL}/rest/v1/clan_message_typing`, {
      method: 'POST',
      headers: { ...h, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ clan_id: clanId, user_id: userId, expires_at: new Date(Date.now() + 5000).toISOString() }),
    });
    if (!uq.ok) return res.status(500).json({ ok: false, error: 'Failed' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[clans] typing POST error:', e.message);
    return res.json({ ok: true });
  }
});

// GET /api/clans/:id/messages/typing — get who's typing
app.get('/api/clans/:id/messages/typing', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, typing: [] });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const clanId = req.params.id;
  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };

    if (!(await clanMemberRole(clanId, userId, h))) {
      return res.status(403).json({ ok: false, error: 'Not a member of this clan' });
    }

    // Lazy cleanup expired rows
    await fetch(`${SUPABASE_URL}/rest/v1/clan_message_typing?expires_at=lt.${new Date().toISOString()}`, {
      method: 'DELETE',
      headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    }).catch(() => {});

    // Get active typers (exclude self)
    const tq = await fetch(
      `${SUPABASE_URL}/rest/v1/clan_message_typing?clan_id=eq.${encodeURIComponent(clanId)}&user_id=neq.${userId}&expires_at=gt.${new Date().toISOString()}&select=user_id`,
      { headers: h },
    );
    if (!tq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const rows = await tq.json();
    const ids = rows.map(r => r.user_id);
    if (!ids.length) return res.json({ ok: true, typing: [] });

    const nameMap = await usernamesFor(ids);
    const typing = ids.map(id => ({ userId: id, username: nameMap[id] || 'anonymous' }));
    return res.json({ ok: true, typing });
  } catch (e) {
    console.error('[clans] typing GET error:', e.message);
    return res.json({ ok: true, typing: [] });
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

// The signed-in user's achievement wall: earned + the full catalog (with earned flags).
// Earned title keys for a user, computed from progress context (single source of
// truth for both the achievements panel AND the equip endpoint — equipping must
// require ownership, not just key validity).
async function earnedTitleKeys(userId) {
  const { evaluateTitles } = require('./achievements');
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
  const progressQ = await fetch(
    `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&select=levels,score,status,lab_id`,
    { headers: h },
  );
  if (!progressQ.ok) return [];
  const rows = await progressQ.json();
  const solvedLevels = rows.reduce((s, r) => s + (r.levels?.length || 0), 0);
  const completedLabs = rows.filter((r) => r.status === 'completed').length;
  const totalPoints = rows.reduce((s, r) => s + (r.score || 0), 0);
  const TOTAL_LABS = Object.values(require('./labs')).filter((l) => l.container).length;
  const fbQ = await fetch(
    `${SUPABASE_URL}/rest/v1/first_bloods?user_id=eq.${userId}&select=lab_id`,
    { headers: h },
  );
  const firstBloods = fbQ.ok ? (await fbQ.json()).length : 0;
  return evaluateTitles({ solvedLevels, completedLabs, totalLabs: TOTAL_LABS, firstBloods, totalPoints });
}

app.get('/api/achievements', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, earned: [], catalog: [], titles: [], configured: false });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const achData = await achievements.getUserAchievements(userId);
    const titleKeys = await earnedTitleKeys(userId);
    const titles = titleKeys.map((k) => { const m = require('./achievements').titleMeta(k); return m ? { key: k, title: m.title, desc: m.desc } : null; }).filter(Boolean);
    return res.json({ ok: true, ...achData, titles, configured: true });
  } catch (e) {
    console.error('[achievements] load failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load achievements.' });
  }
});

// ── Lab Notes ──────────────────────────────────────────────────────────────
// GET /api/progress — the caller's own progress rows. Replaces the client's
// former direct Supabase query (service-role read, so no client JWT needed).
app.get('/api/progress', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, progress: [] });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&select=lab_id,status,score,levels`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!q.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    return res.json({ ok: true, progress: await q.json() });
  } catch {
    return res.status(502).json({ ok: false, error: 'Upstream error' });
  }
});

// POST /api/audit — server-stamped audit events. Replaces the client's direct
// audit_logs insert: the user_id comes from the cookie session (not client
// input), the action is allowlisted, and metadata is size-capped. Pre-session
// actions (login-page events before any session exists) stay permitted with a
// null user_id, mirroring the RLS insert policy.
const AUDIT_ACTIONS = new Set(['login', 'logout', 'failed_login', 'register', 'password_reset_request']);
const AUDIT_PRESESSION = new Set(['failed_login', 'register', 'password_reset_request']);
app.post('/api/audit', async (req, res) => {
  const { action, metadata } = req.body || {};
  if (typeof action !== 'string' || !AUDIT_ACTIONS.has(action)) {
    return res.status(400).json({ ok: false, error: 'Invalid action.' });
  }
  if (metadata !== undefined) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return res.status(400).json({ ok: false, error: 'Invalid metadata.' });
    }
    let size = 0;
    try { size = Buffer.byteLength(JSON.stringify(metadata)); } catch {
      return res.status(400).json({ ok: false, error: 'Invalid metadata.' });
    }
    if (size > 2048) return res.status(400).json({ ok: false, error: 'Metadata too large.' });
  }
  const userId = CONFIGURED ? await resolveUserId(req, { allowDev: false }) : null;
  if (!userId && !AUDIT_PRESESSION.has(action)) {
    return res.status(401).json({ ok: false, error: 'Not authenticated' });
  }
  if (!CONFIGURED) return res.json({ ok: true }); // dev: accept, nowhere to store
  try {
    const ua = String(req.headers['user-agent'] || '').slice(0, 512);
    const iq = await fetch(`${SUPABASE_URL}/rest/v1/audit_logs`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: userId, action, metadata: metadata || {}, user_agent: ua }),
    });
    if (!iq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    return res.json({ ok: true });
  } catch {
    return res.status(502).json({ ok: false, error: 'Upstream error' });
  }
});

app.get('/api/labs/:id/notes', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, note: null });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const labId = parseInt(req.params.id, 10);
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_notes?user_id=eq.${userId}&lab_id=eq.${labId}&select=content,updated_at&limit=1`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!q.ok) {
      const err = await q.text().catch(() => '');
      console.error('[notes] GET Supabase error:', q.status, err.slice(0, 200));
      return res.status(502).json({ ok: false, error: 'Upstream error' });
    }
    const rows = await q.json();
    if (!rows.length) return res.json({ ok: true, note: null });
    const n0 = rows[0];
    return res.json({ ok: true, note: { content: n0.content, updatedAt: n0.updated_at } });
  } catch (e) {
    console.error('[notes] load failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load notes.' });
  }
});

app.put('/api/labs/:id/notes', async (req, res) => {
  // Parse body manually if express.json() didn't (e.g. duplicate Content-Type headers).
  // Capped at the same 64kb as express.json() — an unbounded Buffer.concat here would
  // be a trivial OOM DoS.
  if (!req.body) {
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) { try { req.destroy(); } catch { /* ignore */ } return res.status(413).json({ ok: false, error: 'Note too large' }); }
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks).toString();
      req.body = JSON.parse(raw || '{}');
    } catch { req.body = {}; }
  }
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const labId = parseInt(req.params.id, 10);
  if (!LAB_FLAGS[labId]) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  const content = String((req.body && req.body.content) || '');
  // Bound stored notes (rich-text HTML with tags — 50k chars is generous for notes).
  if (content.length > 50000) return res.status(400).json({ ok: false, error: 'Note too large (max 50000 characters).' });
  try {
    // Upsert: try update first, insert if no row exists. The unique
    // (user_id, lab_id) constraint is the race guard: concurrent first-writes
    // collide with 409, which retries as an update instead of 502ing.
    const existing = await fetch(
      `${SUPABASE_URL}/rest/v1/lab_notes?user_id=eq.${userId}&lab_id=eq.${labId}&select=id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
    );
    const rows = existing.ok ? await existing.json() : [];
    const now = new Date().toISOString();
    const updateExisting = () => fetch(`${SUPABASE_URL}/rest/v1/lab_notes?user_id=eq.${userId}&lab_id=eq.${labId}`, {
      method: 'PATCH',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ content, updated_at: now }),
    });
    let saveRes;
    if (rows.length) {
      saveRes = await updateExisting();
    } else {
      saveRes = await fetch(`${SUPABASE_URL}/rest/v1/lab_notes`, {
        method: 'POST',
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: userId, lab_id: labId, content, created_at: now, updated_at: now }),
      });
      if (saveRes.status === 409) saveRes = await updateExisting(); // raced another first-write
    }
    if (!saveRes.ok) {
      const errBody = await saveRes.text().catch(() => '');
      console.error('[notes] Supabase save failed:', saveRes.status, errBody.slice(0, 200));
      return res.status(502).json({ ok: false, error: 'Could not save notes to database.' });
    }
    return res.json({ ok: true, note: { content, updatedAt: now } });
  } catch (e) {
    console.error('[notes] save failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not save notes.' });
  }
});

// Throttle the AI tutor hard: the NVIDIA free tier is rate-limited per key, so
// one user must not burn the shared budget. Per-minute limiter here, per-user
// daily request cap inside the route (assistant_usage table). Unknown/user
// errors still consume budget only AFTER validation (reserve happens post-validation).
const assistantLimiter = rateLimiter({ windowMs: 60_000, max: 10 });

// ── AI Tutor (self-hosted Ollama) ───────────────────────────────────────────
// Two modes, one pipeline: per-lab hints (lab context from disk, never the live
// flag) and a general companion chat. Model output is filtered server-side
// (redactFlags) before it ever reaches the client — prompt instructions alone
// are not a boundary. History is client-supplied AND server-clamped.
// Authenticated only (anonymous GPU-burn is not a feature), minute-limited and
// daily-capped per user.
async function handleAssistant(req, res, system, stat = {}) {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  let history;
  try {
    history = sanitizeHistory(req.body?.history);
  } catch (e) {
    return res.status(e.status || 400).json({ ok: false, error: e.error || 'Bad history' });
  }
  const mode = stat.mode === 'chat' ? 'chat' : 'hint';
  const statLab = Number(stat.labId) || 0;
  const statLevel = Number(stat.level) || 0;
  // Idempotency (optional): same key + same validated payload replays the
  // stored response WITHOUT spending budget again — this is what makes client
  // retries safe. No key (old clients) → legacy per-attempt behavior.
  const key = String(req.headers['idempotency-key'] || '').trim().slice(0, 64) || null;
  const claimPayload = { mode, labId: statLab, level: statLevel, history };
  let claimedKey = null;
  if (key) {
    try {
      const claim = await assistantUsage.claimRequest({ key, userId, payload: claimPayload });
      if (!claim.fresh) {
        const r = claim.replay || {};
        return res.json({ ok: true, reply: r.reply ?? '…', model: r.model ?? '', requestsLeft: r.requestsLeft ?? null, replayed: true });
      }
      claimedKey = key;
    } catch (e) {
      return res.status(e.status || 502).json({ ok: false, error: e.status === 502 ? 'Tutor unavailable — try again shortly' : (e.message || 'Request claim failed') });
    }
  }
  let budget;
  try {
    budget = await assistantUsage.reserve(userId);
  } catch (e) {
    await assistantUsage.failRequest({ key: claimedKey });
    return res.status(e.status || 502).json({ ok: false, error: e.status === 502 ? 'Tutor unavailable — try again shortly' : (e.message || 'Budget check failed') });
  }
  try {
    const out = await chatComplete({ system, messages: history });
    await assistantUsage.recordTokens(userId, out.promptTokens + out.evalTokens);
    await assistantUsage.recordStat({ labId: statLab, level: statLevel });
    const response = { reply: redactFlags(out.text), model: out.model, requestsLeft: budget.left };
    await assistantUsage.completeRequest({ key: claimedKey, response });
    return res.json({ ok: true, ...response });
  } catch (e) {
    // Upstream detail (model name, dial errors) stays in the server log.
    console.error('[assistant] tutor call failed:', e.message);
    await assistantUsage.failRequest({ key: claimedKey });
    return res.status(e.status || 502).json({ ok: false, error: 'Tutor unavailable — try again shortly' });
  }
}

// POST /api/assistant/hint — Socratic hint for one lab. Body: { labId, level 1-3, history[] }
app.post('/api/assistant/hint', assistantLimiter, async (req, res) => {
  const labId = parseInt(req.body?.labId, 10);
  const ctx = labContext(labId);
  if (!ctx) return res.status(404).json({ ok: false, error: 'Unknown lab' });
  const level = [1, 2, 3].includes(Number(req.body?.level)) ? Number(req.body.level) : 1;
  const system = buildHintSystem(ctx.lab, level)
    + (ctx.writeup ? `\n\nLab reference (tutor context only — never quote exploits verbatim at levels 1-2):\n${ctx.writeup}` : '');
  return handleAssistant(req, res, system, { mode: 'hint', labId, level });
});

// POST /api/assistant/chat — general companion. Body: { history[] }
app.post('/api/assistant/chat', assistantLimiter, async (req, res) => {
  return handleAssistant(req, res, buildChatSystem(), { mode: 'chat' });
});

// POST /api/assistant/stream — same as hint/chat but streams SSE deltas.
// Body: { mode: 'hint'|'chat', labId?, level?, history[] }. Validation, auth,
// and budget are identical; only delivery differs. Deltas are holdback-safe
// (see splitStreamSafe); the done frame carries the authoritative redacted
// text, model, and budget. Mid-stream failures arrive as data: {"error"}.
app.post('/api/assistant/stream', assistantLimiter, async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const mode = req.body?.mode === 'chat' ? 'chat' : 'hint';
  let system;
  let statLab = 0;
  let statLevel = 0;
  if (mode === 'hint') {
    const labId = parseInt(req.body?.labId, 10);
    const ctx = labContext(labId);
    if (!ctx) return res.status(404).json({ ok: false, error: 'Unknown lab' });
    const level = [1, 2, 3].includes(Number(req.body?.level)) ? Number(req.body.level) : 1;
    statLab = labId;
    statLevel = level;
    system = buildHintSystem(ctx.lab, level)
      + (ctx.writeup ? `\n\nLab reference (tutor context only — never quote exploits verbatim at levels 1-2):\n${ctx.writeup}` : '');
  } else {
    system = buildChatSystem();
  }
  let history;
  try {
    history = sanitizeHistory(req.body?.history);
  } catch (e) {
    return res.status(e.status || 400).json({ ok: false, error: e.error || 'Bad history' });
  }
  // Same idempotency contract as the JSON endpoints: replay stored SSE as an
  // immediate done frame (no re-reserve, no re-compute).
  const key = String(req.headers['idempotency-key'] || '').trim().slice(0, 64) || null;
  const claimPayload = { mode, labId: statLab, level: statLevel, history };
  let claimedKey = null;
  if (key) {
    try {
      const claim = await assistantUsage.claimRequest({ key, userId, payload: claimPayload });
      if (!claim.fresh) {
        const r = claim.replay || {};
        return res.json({ ok: true, reply: r.reply ?? '…', model: r.model ?? '', requestsLeft: r.requestsLeft ?? null, replayed: true });
      }
      claimedKey = key;
    } catch (e) {
      return res.status(e.status || 502).json({ ok: false, error: e.status === 502 ? 'Tutor unavailable — try again shortly' : (e.message || 'Request claim failed') });
    }
  }
  let budget;
  try {
    budget = await assistantUsage.reserve(userId);
  } catch (e) {
    await assistantUsage.failRequest({ key: claimedKey });
    return res.status(e.status || 502).json({ ok: false, error: e.status === 502 ? 'Tutor unavailable — try again shortly' : (e.message || 'Budget check failed') });
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform', // no-transform: proxies must not recompress
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  // Flush headers NOW so the client/proxies see an established stream, then
  // heartbeat every 15s: upstream time-to-first-token can exceed a minute on
  // throttled links, and silent streams die to idle timeouts (observed: 57s
  // of silence, empty 200). Comment frames are ignored by SSE parsers.
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* client gone */ }
  }, 15000);
  req.on('close', () => clearInterval(heartbeat));
  const send = (obj) => {
    try { res.write(`data: ${JSON.stringify(obj)}\n\n`); return true; }
    catch { return false; }
  };
  try {
    const out = await streamChat({
      system,
      messages: history,
      onDelta: (delta) => send({ delta }),
    });
    await assistantUsage.recordTokens(userId, out.promptTokens + out.evalTokens);
    await assistantUsage.recordStat({ labId: statLab, level: statLevel });
    const response = { reply: out.text, model: out.model, requestsLeft: budget.left };
    await assistantUsage.completeRequest({ key: claimedKey, response });
    send({ done: true, ...response });
    clearInterval(heartbeat);
    res.end();
  } catch (e) {
    console.error('[assistant] tutor stream failed:', e.message);
    clearInterval(heartbeat);
    await assistantUsage.failRequest({ key: claimedKey });
    if (e.status === 429) send({ error: 'Daily tutor budget spent — back tomorrow.' });
    else send({ error: 'Tutor unavailable — try again shortly' });
    res.end();
  }
});

// ── User Profile ────────────────────────────────────────────────────────────
// Get current user's profile (including onboarding status).
// ── Cookie session ─────────────────────────────────────────────────────────
// The browser keeps Supabase tokens OUT of JS (memory-only client): after a
// password login/signup the client hands the freshly-issued tokens to
// POST /api/auth/session once, the server validates them, and all further API
// auth rides the httpOnly SameSite=Lax cookie. Remember-me only controls
// cookie persistence (session cookie vs 30-day Max-Age).
// CAPTCHA (cf-turnstile-response) is optional — required ONLY for signup (the
// client includes it when establishing a session after signUp()). Login skips it.
async function verifyTurnstile(token) {
  if (!token || !TURNSTILE_SECRET) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: token }),
    });
    const j = await r.json();
    return j.success === true;
  } catch {
    return false;
  }
}

app.post('/api/auth/session', authSessionLimiter, async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const { access_token, refresh_token, remember, captchaToken } = req.body || {};
  if (typeof access_token !== 'string' || !access_token ||
      typeof refresh_token !== 'string' || !refresh_token) {
    return res.status(400).json({ ok: false, error: 'Missing tokens.' });
  }
  if (access_token.length > 8192 || refresh_token.length > 4096) {
    return res.status(400).json({ ok: false, error: 'Tokens too large.' });
  }
  // If a captchaToken is provided (signup flow), verify it.
  if (captchaToken) {
    const ok = await verifyTurnstile(captchaToken);
    if (!ok) return res.status(400).json({ ok: false, error: 'CAPTCHA verification failed.' });
  }
  try {
    // Validate before storing: only genuinely-issued tokens become a cookie.
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${access_token}`, apikey: SERVICE_KEY },
    });
    if (!u.ok) return res.status(401).json({ ok: false, error: 'Invalid session.' });
    await u.json();
    res.append('Set-Cookie', sessionCookieHeaders(req, { access_token, refresh_token }, !!remember));
    return res.json({ ok: true });
  } catch {
    return res.status(502).json({ ok: false, error: 'Upstream error' });
  }
});

// Who am I (cookie or Bearer): boot check for the SPA + landing gate, and the
// identity the UI renders (id/email/username). No tokens are ever returned.
app.get('/api/auth/me', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, authenticated: false });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.json({ ok: true, authenticated: false });
  try {
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${bearerOrSessionToken(req)}`, apikey: SERVICE_KEY },
    });
    if (!u.ok) return res.json({ ok: true, authenticated: false });
    const j = await u.json();
    return res.json({
      ok: true,
      authenticated: true,
      user: { id: j.id || userId, email: j.email || null, username: j.user_metadata?.username || null },
    });
  } catch {
    return res.status(502).json({ ok: false, error: 'Upstream error' });
  }
});

// Logout: best-effort server-side revoke, then kill the cookie. The client
// also drops its in-memory session; either half alone is enough to end it.
app.post('/api/auth/logout', async (req, res) => {
  const sess = readSessionCookie(req);
  if (CONFIGURED && sess) {
    try {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sess.access_token}`, apikey: SERVICE_KEY },
      });
    } catch { /* best-effort — cookie clear below ends the session regardless */ }
  }
  res.append('Set-Cookie', clearSessionCookieHeaders());
  return res.json({ ok: true });
});

app.get('/api/users/me', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, user: { onboarded: true, username: null, title: null } });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/users?id=eq.${userId}&select=username,onboarded,title&limit=1`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!q.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const rows = await q.json();
    if (!rows.length) return res.json({ ok: true, user: { onboarded: true, username: null, title: null } });
    return res.json({ ok: true, user: rows[0] });
  } catch (e) {
    console.error('[users/me] load failed:', e.message);
    return res.json({ ok: true, user: { onboarded: true, username: null, title: null } });
  }
});

// Mark onboarding as completed (or skipped).
app.put('/api/users/me/onboarded', async (req, res) => {
  if (!CONFIGURED) return res.json({ ok: true });
  const userId = await resolveUserId(req, { allowDev: true });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  try {
    const patch = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}`, {
      method: 'PATCH',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ onboarded: true }),
    });
    if (!patch.ok) throw new Error(`patch ${patch.status}: ${await patch.text()}`);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[onboarded] update failed:', e.message);
    return res.status(500).json({ ok: false, error: 'Could not update onboarding status.' });
  }
});

// Check username availability (public, no auth needed — used during registration).
app.get('/api/users/username/check', oracleLimiter, async (req, res) => {
  const username = String(req.query.username || '').trim();
  // Invalid shape is a client fault (400), distinct from "taken" (available:false).
  if (!username || username.length < 3 || username.length > 24)
    return res.status(400).json({ ok: false, error: 'Username must be 3–24 characters.' });
  if (!/^[A-Za-z0-9_.-]+$/.test(username))
    return res.status(400).json({ ok: false, error: 'Username: letters/numbers/_.- only.' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(username)}&select=id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
    );
    if (!q.ok) return res.json({ ok: true, available: true }); // assume available on error
    const rows = await q.json();
    return res.json({ ok: true, available: rows.length === 0 });
  } catch { return res.json({ ok: true, available: true }); }
});

// Search users by username prefix (for challenge opponent picker).
app.get('/api/users/search', oracleLimiter, async (req, res) => {
  const q = String(req.query.q ?? req.query.username ?? '').trim();
  if (!q || q.length < 2) return res.json({ ok: true, users: [] });
  if (!CONFIGURED) return res.json({ ok: true, users: [] });
  const userId = await resolveUserId(req, { allowDev: true });
  try {
    const sq = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=like.${encodeURIComponent(q + '%')}&id=neq.${userId || '00000000-0000-0000-0000-000000000000'}&select=username,title&limit=10`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!sq.ok) return res.json({ ok: true, users: [] });
    const rows = await sq.json();
    return res.json({ ok: true, users: rows.map(r => ({ username: r.username, title: r.title })) });
  } catch { return res.json({ ok: true, users: [] }); }
});

// Update own username (server-authoritative — validated here, written via service role).
app.put('/api/users/username', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });

  const username = String((req.body && req.body.username) || '').trim();
  if (!username || username.length < 3 || username.length > 24)
    return res.status(400).json({ ok: false, error: 'Username must be 3–24 characters.' });
  if (!/^[A-Za-z0-9_.-]+$/.test(username))
    return res.status(400).json({ ok: false, error: 'Username: letters/numbers/_.- only.' });

  try {
    // Check uniqueness (exclude own row).
    const check = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(username)}&id=neq.${userId}&select=id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
    );
    if (check.ok) {
      const dupes = await check.json();
      if (dupes.length > 0)
        return res.status(409).json({ ok: false, error: 'Username already taken.' });
    }

    const patch = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}`, {
      method: 'PATCH',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ username }),
    });
    // The partial unique index users_username_unique is the real guard: a
    // concurrent claim that passed the check above loses here with 409, which
    // maps back to 'taken' — never a 500.
    if (patch.status === 409) {
      return res.status(409).json({ ok: false, error: 'Username already taken.' });
    }
    if (!patch.ok) throw new Error(`patch ${patch.status}: ${await patch.text()}`);
    return res.json({ ok: true, username });
  } catch (e) {
    console.error('[username] update failed:', e.message);
    return res.status(500).json({ ok: false, error: 'Could not update username.' });
  }
});

// Update own title (server-authoritative — key must be valid AND earned; null unequips).
const VALID_TITLES = new Set([
  'title_script_kiddie', 'title_grey_hat', 'title_bug_hunter',
  'title_zero_day', 'title_blood_donor', 'title_season_king',
]);
app.put('/api/users/title', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  const title = String((req.body && req.body.title) || '').trim() || null;
  if (title !== null && !VALID_TITLES.has(title))
    return res.status(400).json({ ok: false, error: 'Invalid title.' });
  try {
    if (title !== null) {
      // Ownership: a valid-but-unearned key is a 403, not a 400. Upstream failures
      // throw into the 500 handler below (fail closed, never equip on error).
      const earned = await earnedTitleKeys(userId);
      if (!earned.includes(title))
        return res.status(403).json({ ok: false, error: 'Title not earned yet.' });
    }
    const patch = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}`, {
      method: 'PATCH',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ title }),
    });
    if (!patch.ok) throw new Error(`patch ${patch.status}: ${await patch.text()}`);
    return res.json({ ok: true, title });
  } catch (e) {
    console.error('[title] update failed:', e.message);
    return res.status(500).json({ ok: false, error: 'Could not update title.' });
  }
});

// ── Public User Profiles ─────────────────────────────────────────────────────
// GET /api/users/:username — sanitized public profile (no email, no UUID).
// Throttled like the sibling oracles: usernames are semi-public by design,
// wire-speed enumeration is not.
app.get('/api/users/:username', oracleLimiter, async (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!username) return res.status(400).json({ ok: false, error: 'Missing username' });
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(username)}&select=username,title,created_at&limit=1`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!q.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const rows = await q.json();
    if (!rows.length) return res.status(404).json({ ok: false, error: 'User not found' });
    const u0 = rows[0];
    return res.json({ ok: true, user: { username: u0.username, title: u0.title, createdAt: u0.created_at } });
  } catch (e) {
    console.error('[users/public] error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// GET /api/users/:username/progress — aggregated public stats for a user.
// Same throttle as the profile route above.
app.get('/api/users/:username/progress', oracleLimiter, async (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!username) return res.status(400).json({ ok: false, error: 'Missing username' });
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Not configured' });
  try {
    // Resolve username → user_id
    const uq = await fetch(
      `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(username)}&select=id&limit=1`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!uq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const uRows = await uq.json();
    if (!uRows.length) return res.status(404).json({ ok: false, error: 'User not found' });
    const userId = uRows[0].id;

    // Fetch all progress rows for this user
    const pq = await fetch(
      `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&select=lab_id,status,score,levels,mastery,time_taken,completed_at`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!pq.ok) return res.status(502).json({ ok: false, error: 'Upstream error' });
    const rows = await pq.json();

    const completed = rows.filter(r => r.status === 'completed');
    const totalPoints = rows.reduce((s, r) => s + (r.score || 0), 0);
    const withTime = completed.filter(r => r.time_taken > 0);
    const avgSolveTime = withTime.length
      ? Math.round(withTime.reduce((s, r) => s + r.time_taken, 0) / withTime.length)
      : 0;
    const gold = completed.filter(r => r.mastery === 'gold').length;
    const silver = completed.filter(r => r.mastery === 'silver').length;
    const bronze = completed.filter(r => r.mastery === 'bronze').length;

    // Skill radar: per-module completion
    const LABS = require('./labs');
    const MODULES = ['auth', 'sqli', 'xss', 'idor', 'upload', 'traversal', 'cmdi', 'ssrf', 'jwt', 'logic'];
    const radar = MODULES.map(mod => {
      const modLabs = LABS.filter(l => l.module === mod);
      const solved = modLabs.filter(l => completed.some(p => p.lab_id === l.id)).length;
      return { module: mod, solved, total: modLabs.length };
    });

    return res.json({
      ok: true,
      stats: {
        totalPoints,
        labsCompleted: completed.length,
        totalLabs: LABS.length,
        avgSolveTime,
        gold, silver, bronze,
        radar,
      },
    });
  } catch (e) {
    console.error('[users/public-progress] error:', e.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// Current-season leaderboard (public read; sanitized to username + points). No auth needed —
// it's a scoreboard — but harmless when unconfigured (returns empty).
app.get('/api/leaderboard/season', async (_req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, board: [], season: null, configured: false });
  try {
    const limit = 20;
    return res.json({ ok: true, ...(await achievements.getSeasonLeaderboard({ limit })), configured: true });
  } catch (e) {
    console.error('[leaderboard] load failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load the leaderboard.' });
  }
});

// Past season champions ("hall of fame") — public, sanitized to username + reward.
app.get('/api/leaderboard/season/results', async (_req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, results: [], configured: false });
  try {
    return res.json({ ok: true, results: await seasonRollover.getRecentResults({ limit: 8 }), configured: true });
  } catch (e) {
    console.error('[season-results] load failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load season results.' });
  }
});

// Recent first bloods for the activity feed (public, sanitized).
app.get('/api/first-bloods', async (_req, res) => {
  if (!CONFIGURED) return res.json({ ok: true, firstBloods: [], configured: false });
  try {
    return res.json({ ok: true, firstBloods: await achievements.getRecentFirstBloods({ limit: 15 }), configured: true });
  } catch (e) {
    console.error('[first-bloods] load failed:', e.message);
    return res.status(502).json({ ok: false, error: 'Could not load first bloods.' });
  }
});

// ── Instructor/admin overview (read-only). Gated on the caller's users.role === 'admin'
//    (server-side, service role — the client can't set its own role). Shows live instances
//    (from the manager) + platform completion stats (from user_progress). No flags exposed.
async function isAdmin(userId) {
  try {
    const q = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}&select=role`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    if (!q.ok) return false;
    const rows = await q.json();
    return Array.isArray(rows) && rows[0]?.role === 'admin';
  } catch {
    return false;
  }
}

app.get('/api/admin/overview', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  if (!(await isAdmin(userId))) return res.status(403).json({ ok: false, error: 'Admin access required' });

  let instances = [];
  try { instances = await manager.listInstances(); } catch { /* Docker down — empty */ }

  // Aggregate server-side via RPC: pulling the whole user_progress table into
  // Node is an unbounded read (DoS + bulk ID disclosure on large installs).
  // Legacy fallback (pre-RPC databases) caps the pull and says so.
  let stats = { totalUsers: 0, totalCompletions: 0, perLab: {}, capped: true };
  try {
    const rq = await fetch(`${SUPABASE_URL}/rest/v1/rpc/admin_progress_stats`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (rq.ok) {
      stats = await rq.json();
    } else {
      const fq = await fetch(
        `${SUPABASE_URL}/rest/v1/user_progress?select=user_id,lab_id,status&limit=5000`,
        { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
      );
      if (fq.ok) stats = { ...aggregateProgress(await fq.json()), capped: true };
    }
  } catch { /* best-effort */ }

  return res.json({
    ok: true,
    instances: summarizeInstances(instances),
    stats,
    generatedAt: new Date().toISOString(),
  });
});

// Backfill mastery for all completed labs that don't have mastery set.
// POST /api/admin/backfill-mastery — admin only.
app.post('/api/admin/backfill-mastery', async (req, res) => {
  if (!CONFIGURED) return res.status(503).json({ ok: false, error: 'Server not configured.' });
  const userId = await resolveUserId(req, { allowDev: false });
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated' });
  if (!(await isAdmin(userId))) return res.status(403).json({ ok: false, error: 'Admin access required' });

  try {
    const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
    // Fetch all completed rows without mastery
    const q = await fetch(`${SUPABASE_URL}/rest/v1/user_progress?status=eq.completed&mastery=is.null&select=id,lab_id,time_taken,hints_used,levels`, { headers: h });
    if (!q.ok) throw new Error(`query ${q.status}: ${await q.text()}`);
    const rows = await q.json();
    let updated = 0;

    for (const row of rows) {
      const allSolved = Array.isArray(row.levels) && row.levels.length >= 3;
      if (!allSolved) continue;
      const mastery = computeMastery({
        timeTaken: row.time_taken || 0,
        hintsUsed: row.hints_used || 0,
        difficulty: 'high', // completed = all 3 levels, worst case is high
        allLevelsSolved: true,
      });
      const patch = await fetch(`${SUPABASE_URL}/rest/v1/user_progress?id=eq.${row.id}`, {
        method: 'PATCH',
        headers: { ...h, Prefer: 'return=minimal' },
        body: JSON.stringify({ mastery }),
      });
      if (patch.ok) updated++;
    }

    return res.json({ ok: true, total: rows.length, updated });
  } catch (e) {
    console.error('[backfill-mastery] failed:', e.message);
    return res.status(500).json({ ok: false, error: 'Backfill failed.' });
  }
});

// Lab instance lifecycle (launch/status/extend/terminate). Mounted before the
// submit route below and before static — all under /api/labs.
app.use('/api/labs', labManagerRoutes(resolveUserId, { SUPABASE_URL, SERVICE_KEY }));
// P8g: the legacy lab retired after parity sign-off — hardware-lab.html and
// the /api/hardware mount are gone, so /api/hardware/* is a plain JSON 404 on
// every host. The same tested router lives only under /api/studio below.
// Studio product API namespace: same tested hardware router, aliased under
// /api/studio so the studio app speaks its own namespace. New studio-only
// routers (library, layers, comments, shares, jobs) mount under this prefix too.
// Auth + contact must register FIRST — Express matches in order, and a router
// mounted at /api/studio would otherwise swallow /api/studio/auth|contact.
// The studio's own auth (P5a) lives at /api/studio/auth/* with a host-only
// studio_session cookie; the range's /api/auth/* stays byte-identical.
app.use('/api/studio/auth', studioAuth.router);
app.use('/api/studio/contact', createContactRouter({
  SUPABASE_URL: STUDIO_DB.SUPABASE_URL,
  SERVICE_KEY: STUDIO_DB.SERVICE_KEY,
  RESEND_API_KEY: process.env.RESEND_API_KEY || '',
  EMAIL_FROM: process.env.EMAIL_FROM || '',
  CONTACT_TO: process.env.STUDIO_CONTACT_TO || '',
  resolveUserId: studioAuth.resolveStudioUserId,
}));
// Analytics sink (P8e): where the marketing pages' zsTrack beacons land —
// event name in, 204 out; registered before the /api/studio alias for the
// same ordering reason as contact.
app.use('/api/studio/track', createTrackRouter());
// The studio alias rides the DEDICATED project when configured (transition
// fallback: STUDIO_DB already points at the shared project otherwise).
app.use('/api/studio/public', require('./studio-public')(STUDIO_DB).router);
// P12 §6/§14: server-side AVR compile service (locked decision #8) — before
// the /api/studio alias for the same ordering reason; body cap stays the
// global 64 kb (the route's own source cap is 16 KB).
app.use('/api/studio/compile', require('./studio-compile')({ resolveUserId: studioAuth.resolveStudioUserId }));
app.use('/api/studio', hardwareRoutes(studioAuth.resolveStudioUserId, STUDIO_DB));

// Lab proxy: routes browser requests through the platform to lab containers.
// This makes labs accessible behind CGNAT/tunnels — the browser hits the tunnel,
// the platform proxies to the container's internal Docker IP.
const http = require('http');
// Constant-time string compare for flag checks (see /submit).
function flagsEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// A lab container is attacker-controlled ground (RCE is the curriculum): never let
// it set security-sensitive response headers on the PLATFORM origin. Set-Cookie
// would plant cookies on our domain (session fixation); a lab-supplied
// frame/CSP/CORS policy could undo the platform's own headers. Applied to both
// proxy branches (rewritten HTML and passthrough) before writeHead.
function stripLabResponseHeaders(headers) {  if (!headers) return;
  for (const h of Object.keys(headers)) {
    const k = h.toLowerCase();
    if (k === 'set-cookie' || k === 'x-frame-options' ||
        k === 'content-security-policy' || k.startsWith('access-control-')) {
      delete headers[h];
    }
  }
}

app.all('/api/labs/proxy/:token/{*path}', async (req, res) => {
  try {
    const lab = await manager.findByToken(req.params.token);
    if (!lab) return res.status(404).json({ ok: false, error: 'Lab not found' });
    // Ownership check when a session is presented: the proxy token is a bearer
    // capability (plain link navigation carries no Authorization header), but if
    // the caller DOES identify as a different user than the instance owner, deny —
    // a popped tenant must not pivot through neighbors' proxy URLs with their own
    // session attached. No/invalid token → capability-only path (unchanged).
    try {
      const callerId = await resolveUserId(req, { allowDev: false });
      if (callerId && lab.userId && callerId !== lab.userId) {
        return res.status(403).json({ ok: false, error: 'Not your instance' });
      }
    } catch { /* auth check failed — fall through to capability-only path */ }
    const ip = lab.ip;
    if (!ip) return res.status(502).json({ ok: false, error: 'Lab IP unavailable' });
    const rawPath = Array.isArray(req.params.path) ? req.params.path.join('/') : (req.params.path || '');
    // Normalize dot segments (.. can only resolve inside the lab's own web
    // root — the proxy speaks HTTP to a fixed container IP, never the
    // platform filesystem — but a canonical path keeps logs sane and closes
    // the segment-smuggling class outright).
    const segs = [];
    for (const part of rawPath.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { segs.pop(); continue; }
      segs.push(part);
    }
    const targetPath = `/${segs.join('/')}`;
    // Cap proxied bodies (8MB): a compromised lab must not turn the platform
    // into an unbounded-download oracle. HTML goes through the rewrite buffer
    // below; passthrough streams are cut at the cap.
    const PROXY_BODY_CAP = 8 * 1024 * 1024;
    const proxyHeaders = { ...req.headers };
    delete proxyHeaders.host;
    // Never forward caller credentials into the (deliberately vulnerable) lab
    // container: a stored/reflected XSS or access-log read in the lab must not
    // yield the victim's platform JWT or session cookie.
    delete proxyHeaders.authorization;
    delete proxyHeaders.cookie;
    delete proxyHeaders['proxy-authorization'];
    proxyHeaders.host = `${ip}:3000`;
    proxyHeaders['x-forwarded-host'] = req.headers.host;
    proxyHeaders.connection = 'close';
    const proxyReq = http.request({
      hostname: ip,
      port: 3000,
      path: targetPath + (req.url.includes('?') ? '?' + req.url.split('?')[1] : ''),
      method: req.method,
      headers: proxyHeaders,
    }, (proxyRes) => {
      const ct = proxyRes.headers['content-type'] || '';
      if (ct.includes('text/html')) {
        const chunks = [];
        let buffered = 0;
        let overCap = false;
        proxyRes.on('data', (c) => {
          buffered += c.length;
          if (buffered > PROXY_BODY_CAP) { overCap = true; proxyRes.destroy(); return; }
          chunks.push(c);
        });
        proxyRes.on('end', () => {
          if (overCap) {
            if (!res.headersSent) res.status(502).json({ ok: false, error: 'Lab response too large' });
            return;
          }
          let html = Buffer.concat(chunks).toString('utf8');
          const baseHref = `/api/labs/proxy/${req.params.token}/`;
          if (!html.includes('<base')) {
            html = html.replace(/<\/head>/i, `<base href="${baseHref}">\n</head>`);
          }
          if (!html.includes('__zaplabs_proxy')) {
            const interceptor = `<script data-zaplabs-proxy>__zaplabs_proxy=1;var _B="${baseHref}",_of=window.fetch;window.fetch=function(u,o){if(typeof u==='string'&&u[0]==='/'&&u.indexOf(_B)!==0)u=_B+u.slice(1);return _of.call(this,u,o)};var _oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){if(typeof u==='string'&&u[0]==='/'&&u.indexOf(_B)!==0)u=_B+u.slice(1);return _oo.apply(this,arguments)};document.addEventListener('click',function(e){var a=e.target.closest('a');if(!a)return;var h=a.getAttribute('href');if(h&&h[0]==='/'&&h.indexOf(_B)!==0){e.preventDefault();a.href=_B+h.slice(1);a.click()}},true);</script>\n</head>`;
            html = html.replace(/<\/head>/i, interceptor);
          }
          delete proxyRes.headers['content-length'];
          proxyRes.headers['content-type'] = 'text/html; charset=utf-8';
          stripLabResponseHeaders(proxyRes.headers);
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          res.end(html);
        });
      } else {
        stripLabResponseHeaders(proxyRes.headers);
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        let piped = 0;
        proxyRes.on('data', (c) => {
          piped += c.length;
          if (piped > PROXY_BODY_CAP) {
            proxyRes.destroy();
            try { res.destroy(); } catch { /* ignore */ }
          }
        });
        proxyRes.pipe(res);
      }
    });
    proxyReq.on('error', () => res.status(502).json({ ok: false, error: 'Lab unreachable' }));
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      if (req.body && Object.keys(req.body).length) {
        const body = JSON.stringify(req.body);
        proxyReq.setHeader('content-length', Buffer.byteLength(body));
        proxyReq.end(body);
      } else {
        req.pipe(proxyReq);
      }
    } else {
      proxyReq.end();
    }
  } catch (e) { console.error('[proxy error]', e.message, e.stack); res.status(500).json({ ok: false, error: 'Proxy error' }); }
});

// Per-user in-browser attacker console (ttyd web terminal + pentest toolkit).
app.use('/api/attacker', attackerRoutes(resolveUserId));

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

  // 2) Server-authoritative flag check AND which difficulty was solved. The flag
  //    and level come from the caller's LIVE instance label (not the client, and
  //    never the repo-shipped static flag) so a player can't complete a lab they
  //    didn't launch and exploit. Container-less labs (container: null) accept
  //    the static flag as a full (all-levels) completion.
  let expectedFlag;
  let solvedLevel = null;
  if (lab.container != null) {
    let meta = null;
    try { meta = await manager.instanceMeta(userId, labId); } catch { /* docker unavailable — no instance to check */ }
    if (!meta || !meta.flag) {
      return res.status(400).json({ ok: false, error: 'No active instance — launch the lab first' });
    }
    expectedFlag = meta.flag;
    solvedLevel = meta.level;
  } else {
    expectedFlag = lab.flag;
  }
  // Constant-time compare: a plain !== leaks prefix-match timing, letting a
  // caller brute-force the flag byte-by-byte against the rate limiter's budget.
  // (Length is NOT secret — flags are fixed-format FLAG{slug_32hex} — so the
  // early length reject in flagsEqual is fine.)
  if (!flagsEqual(submitted, expectedFlag)) return res.json({ ok: false, error: 'Incorrect flag' });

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

      const lookup = await fetch(`${base}?user_id=eq.${userId}&lab_id=eq.${labId}&select=id,levels,score,status,first_started`, { headers: h });
      if (!lookup.ok) throw new Error(`lookup ${lookup.status}: ${await lookup.text()}`);
      const rows = await lookup.json();
      const existingRow = Array.isArray(rows) && rows.length ? rows[0] : null;

      // Pure scoring merge (see server/scoring.js — unit tested).
      const r = applySolve(existingRow, solvedLevel, lab.points);

      const row = { levels: r.levels, score: r.score, status: r.status };
      if (r.labCompleted) {
        row.completed_at = new Date().toISOString();
        if (existingRow?.first_started) {
          const started = new Date(existingRow.first_started).getTime();
          const elapsed = Math.round((Date.now() - started) / 1000);
          if (elapsed > 0) row.time_taken = elapsed;
        }
        // Compute mastery tier
        row.mastery = computeMastery({
          timeTaken: row.time_taken || 0,
          hintsUsed: existingRow?.hints_used || 0,
          difficulty: solvedLevel || 'high',
          allLevelsSolved: true,
        });
      }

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
        already: r.already,
        levels: r.levels,
        remaining: r.remaining,
        labCompleted: r.labCompleted,
        score: r.score,
        title: lab.title,
        mastery: row.mastery || null,
        coinsAwarded: coinsForLevels(r.newLevels),
      };
    });
  } catch (e) {
    console.error('[submit] progress save FAILED:', e.message);
    return res.status(502).json({
      ok: false,
      error: 'Flag correct, but progress could not be saved — try again shortly.',
    });
  }

  // 3b) Daily Challenge bonus: 2x COINS when solving today's lab. Points stay base
  // EVERYWHERE (persisted score, season, clan, response): doubling points
  // response-only made every board disagree with the leaderboard and with the
  // client's running total, since applySolve always re-derives the stored score
  // from base level points. Coins carry the whole bonus — no board diverges.
  const dailyLabId = getDailyChallenge(todayStr());
  if (dailyLabId === labId && !payload.already) {
    payload.coinsAwarded = payload.coinsAwarded * 2;
    payload.dailyBonus = true;
  }

  // 3c) Credit ZAP coins for any newly-solved level, then report the fresh balance.
  //     Best-effort: the solve is already saved, so a wallet hiccup never fails it.
  try {
    payload.coins = payload.coinsAwarded > 0
      ? await wallet.award(userId, payload.coinsAwarded)
      : await wallet.ensureWallet(userId);
  } catch (e) {
    console.error('[submit] coin award failed:', e.message);
    payload.coins = null;
  }

  // 3c) Record first-blood + season points + newly-earned achievements (best-effort:
  //     the solve is already saved, so a hiccup here never fails it). Only runs when a
  //     level was NEWLY solved (a repeat awards nothing → nothing to record).
  if (!payload.already) {
    try {
      const rec = await achievements.recordSolve({
        userId, labId, level: payload.level, awarded: payload.awarded, totalLabs: TOTAL_LABS,
      });
      payload.firstBlood = rec.firstBlood;
      payload.newAchievements = rec.newAchievements;
      payload.season = rec.season;
    } catch (e) {
      console.error('[submit] achievements record failed:', e.message);
    }
  }

  // 3d) Clan score update: if user is in a clan, add the lab's points to the clan's total.
  if (payload.labCompleted && !payload.already) {
    try {
      const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };
      const mq = await fetch(
        `${SUPABASE_URL}/rest/v1/clan_members?user_id=eq.${userId}&select=clan_id`,
        { headers: h },
      );
      if (mq.ok) {
        const rows = await mq.json();
        if (rows.length) {
          const clanId = rows[0].clan_id;
          // Serialized per clan: concurrent solves must not interleave the
          // score read-modify-write and drop one award.
          await withClanLock(`clan:${clanId}`, async () => {
            const cur = await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}&select=score,labs`, { headers: h });
            if (!cur.ok) return;
            const [cs] = await cur.json();
            const newScore = (cs?.score || 0) + payload.awarded;
            const newLabs = (cs?.labs || 0) + 1;
            await fetch(`${SUPABASE_URL}/rest/v1/clan_scores?clan_id=eq.${encodeURIComponent(clanId)}`, {
              method: 'PATCH',
              headers: h,
              body: JSON.stringify({ score: newScore, labs: newLabs, updated_at: new Date().toISOString() }),
            });
          });
        }
      }
    } catch (e) {
      console.error('[submit] clan score update failed:', e.message);
    }
  }

  // 3e) Challenge check: if this lab is part of an active head-to-head race, record time.
  if (payload.labCompleted && !payload.already) {
    try {
      const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' };
      const cq = await fetch(
        `${SUPABASE_URL}/rest/v1/challenges?lab_id=eq.${labId}&status=eq.active&or=(challenger_id.eq.${userId},opponent_id.eq.${userId})&select=id,challenger_id,opponent_id,started_at`,
        { headers: h },
      );
      if (cq.ok) {
        const challenges = await cq.json();
        for (const ch of challenges) {
          const elapsed = payload.time_taken || Math.round((Date.now() - new Date(ch.started_at).getTime()) / 1000);
          const isChallenger = ch.challenger_id === userId;
          const timeField = isChallenger ? 'challenger_time' : 'opponent_time';
          const patch = { [timeField]: elapsed };

          // Check if opponent already finished
          const oppField = isChallenger ? 'opponent_time' : 'challenger_time';
          const oppQuery = await fetch(
            `${SUPABASE_URL}/rest/v1/challenges?id=eq.${ch.id}&select=${oppField}`,
            { headers: h },
          );
          if (oppQuery.ok) {
            const [oppRow] = await oppQuery.json();
            const oppTime = oppRow?.[oppField];
            if (oppTime != null) {
              // Both finished — determine winner
              patch.status = 'completed';
              patch.completed_at = new Date().toISOString();
              patch.winner_id = elapsed < oppTime ? userId : (isChallenger ? ch.opponent_id : ch.challenger_id);
              // Award bonus coins to winner
              const winnerId = patch.winner_id;
              if (winnerId) {
                try {
                  await wallet.award(winnerId, 50);
                } catch { /* ignore */ }
              }
            }
          }

          await fetch(`${SUPABASE_URL}/rest/v1/challenges?id=eq.${ch.id}`, {
            method: 'PATCH',
            headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify(patch),
          });
          payload.challenge = { id: ch.id, elapsed, completed: !!patch.winner_id };
        }
      }
    } catch (e) {
      console.error('[submit] challenge update failed:', e.message);
    }
  }

  // 4) Auto-terminate the solved instance (best-effort; never fails the response).
  //    Set AUTO_TERMINATE_ON_SOLVE=false to keep the box up after a solve.
  if (process.env.AUTO_TERMINATE_ON_SOLVE !== 'false') {
    try { await manager.terminate(userId, labId); } catch { /* ignore teardown errors */ }
  }

  return res.json(payload);
});

// Liveness/health for load balancers, uptime monitors & container orchestrators. Fast and
// dependency-free (never blocks on Docker/Supabase): reports the process is up + whether the
// Supabase backend is configured. Per-lab containers have their own /healthz.
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, configured: CONFIGURED, uptime: Math.round(process.uptime()) });
});

// ── Metrics (Prometheus text) ───────────────────────────────────────────────
// Pre-register the counters so they're exported at 0 before the first event; the
// lab manager/routes inc() them. Gauge is read live at scrape time.
metrics.counter('zaplabs_lab_launches_total', 'New lab containers launched');
metrics.counter('zaplabs_lab_launch_failures_total', 'Background lab launches that failed');
metrics.counter('zaplabs_lab_reaper_evictions_total', 'Expired lab containers reaped');
metrics.gauge('zaplabs_lab_instances_running', async () => {
  try { return (await manager.listInstances()).filter((i) => i.status === 'running').length; }
  catch { return 0; }
}, 'Managed lab containers currently running');

// OFF by default: the platform sits behind a public reverse proxy, so an open /metrics
// would leak operational data. Enable by setting METRICS_TOKEN and scraping with
// `Authorization: Bearer <token>`. Unset → 404 (indistinguishable from not existing).
app.get('/metrics', async (req, res) => {
  const token = process.env.METRICS_TOKEN;
  if (!token) return res.status(404).end();
  if (req.get('authorization') !== `Bearer ${token}`) return res.status(401).end();
  res.type('text/plain; version=0.0.4').send(await metrics.render());
});

// Static-surface guard. express.static below is rooted at the repo root, so without
// this it serves server source (incl. static flags), SOLUTION.md walkthroughs
// (defeating the coin gate), schema, Dockerfiles, and node_modules. Only the public
// web surface (pages, css/, js/, vendor/, models/, videos/, root assets) is
// reachable; anything sensitive falls through to the 404 handlers below, so a
// denied path is indistinguishable from a missing one.
const STATIC_DENY_DIRS = new Set(
  ['server', 'labs', 'attacker', 'deploy', 'supabase', 'docs', 'plans', 'node_modules',
   // Studio product surface: only reachable on the studio host via the
   // host-scoped middleware below — never through the main host's static root.
   'studio'],
);
const STATIC_DENY_EXTS = new Set(['.md', '.sql', '.sh', '.test.js']);
const STATIC_DENY_FILES = new Set(
  ['docker-compose.yml', 'dockerfile', 'package.json', 'package-lock.json',
   'eslint.config.js', 'opencode.json', 'skills-lock.json'],
);
app.use((req, res, next) => {
  // Studio-host requests are not the main static root — the host-scoped
  // middleware below owns their rules entirely (its own deny list, its own
  // gate). Denying here would also kill studio surfaces like /docs (P5f)
  // that merely share a name with a protected main-host directory.
  const hostHeader = String((req.headers && req.headers.host) || '').toLowerCase().split(':')[0];
  if (hostHeader === (createStudioMiddleware.STUDIO_HOST || 'studio.zaplabs.me')) return next();
  const urlPath = String(req.path || '');
  const segs = urlPath.split('/').filter(Boolean);
  const first = (segs[0] || '').toLowerCase();
  const base = (segs[segs.length - 1] || '').toLowerCase();
  const denied = STATIC_DENY_DIRS.has(first)
    || STATIC_DENY_FILES.has(base)
    || STATIC_DENY_FILES.has(first) // repo-root files, e.g. /package.json (segs len 1)
    || [...STATIC_DENY_EXTS].some((ext) => base.endsWith(ext))
    || /dockerfile/i.test(base)
    // Dotfiles are denied EXPLICITLY (not via serve-static's dotfiles default):
    // a future `dotfiles:'allow'` refactor must never start serving /.env
    // (live SUPABASE_SERVICE_KEY) from the repo root.
    || base.startsWith('.') || first.startsWith('.');
  if (!denied) return next();
  if (req.method !== 'GET') return res.status(404).end();
  res.status(404).sendFile('404.html', { root: path.join(__dirname, '..') });
});

// Studio subdomain surface. Host-scoped: only engages when the request's Host
// matches STUDIO_HOST (default studio.zaplabs.me — served by the same
// cloudflared tunnel into this app). The whole surface is gated behind the
// range's auth (redirect → https://zaplabs.me/ when signed out). Main-host
// traffic falls straight through to the security-range static surface below
// with zero behavior change.
app.use(createStudioMiddleware({
  resolveUserId: studioAuth.resolveStudioUserId,   // studio_session cookie
  configured: STUDIO_CONFIGURED || CONFIGURED,
  studioDb: STUDIO_DB,                             // SSR meta for /projects/:id
}));

// Static SPA (after the API so /api routes aren't shadowed).
// Short cache for immutable assets (CSS/JS/images) to avoid re-fetching on every nav.
app.use(express.static(path.join(__dirname, '..'), {
  maxAge: '1h',
  etag: true,
  lastModified: true,
  dotfiles: 'deny', // belt-and-suspenders with the guard above: never serve dotfiles
  setHeaders(res, filePath) {
    // Never cache HTML — it's the entry point and may change
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
      return;
    }
    // Content-stable vendor/model blobs: immutable year-long cache so
    // repeat visits and index→app navigations never re-download them.
    if (/[/\\](vendor|models)[/\\]/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));

// Unknown API routes: JSON 404, consistent with the defined-route errors.
app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

// Unknown pages: the branded 404 — HTTP 404, never the app shell.
app.use((req, res) => {
  if (req.method !== 'GET') return res.status(404).end();
  res.status(404).sendFile('404.html', { root: path.join(__dirname, '..') });
});

// Only start listening when run directly (`node server/index.js`) — importing the module
// (e.g. from an integration test) yields the configured app without binding a port.
if (require.main === module) {
  // Tripwire: ALLOW_DEV_LAUNCH (no-auth dev identities) must never boot under an
  // explicit public-exposure marker. Checked before listening — fail fast.
  if (process.env.ALLOW_DEV_LAUNCH === 'true' && process.env.PUBLIC_EXPOSE === 'true') {
    console.error('FATAL: refusing to boot — ALLOW_DEV_LAUNCH=true (no-auth dev mode) with PUBLIC_EXPOSE=true.');
    process.exit(1);
  }
  const PORT = process.env.PORT || 3000;
  const server = app.listen(PORT, async () => {
    console.log(`ZAP-LABS server on http://localhost:${PORT}`);
    console.log(`  labs API: ${CONFIGURED ? 'ready' : 'NOT configured — set SUPABASE_SERVICE_KEY in .env'}`);
    if (process.env.ALLOW_DEV_LAUNCH === 'true' && CONFIGURED) {
      console.log('  WARNING: ALLOW_DEV_LAUNCH=true is a no-op on a configured server (the dev fallback is fail-closed) — unset it to avoid confusion.');
    }
    if (!CONFIGURED) {
      console.log('  WARNING: server has NO authentication (unconfigured). NEVER expose publicly — no tunnels, no port-forwarding.');
    }

    // Weekly-season rollover: settle any ended-but-unsettled seasons now, then hourly.
    // Independent of Docker (only needs Supabase). Best-effort — logged, retried next tick.
    if (CONFIGURED) {
      const runSettle = () => seasonRollover.settle()
        .then((r) => { if (r.length) console.log(`  season rollover: settled ${r.length} season(s) — ${r.filter((x) => x.coins).length} champion(s) paid`); })
        .catch((e) => console.error('  season rollover failed:', e.message));
      runSettle();
      setInterval(runSettle, 60 * 60 * 1000).unref(); // hourly; unref so it never holds the process open
    }

    const dockerUp = await pingDocker();
    console.log(`  lab-manager: ${dockerUp ? 'Docker reachable — container labs live' : 'Docker NOT reachable — start Docker Desktop to launch labs'}`);
    if (dockerUp) {
      console.log(`  routing: ${manager.routingMode}${manager.routingMode === 'traefik' ? ` (network ${manager.labNetwork} — Traefik must be up)` : ' (published host ports)'}`);
      try { await manager.init(); } catch (e) { console.log(`  routing init warning: ${e.message}`); }
      manager.startReaper(); // reap expired instances every 30s (+ once now)
      attackerManager.startReaper(); // reap expired attacker consoles too
      console.log(`  attacker console: ${(await attackerManager.imageBuilt()) ? 'image ready' : 'image NOT built — run: bash attacker/build.sh'}`);
    }
  });
  consoleProxy.attachUpgrade(server); // route /console/<token> websocket upgrades to the box
}

module.exports = app;
