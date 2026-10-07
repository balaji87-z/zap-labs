// End-to-end control-plane test: boots the REAL Express app and drives it over HTTP, so the
// wiring that unit tests can't see is covered — /submit (auth → per-instance flag → scoring →
// coin award → response), the admin gate, /wallet, the catalog (no flag leak), /healthz, and the
// submit rate limit. Supabase is faked in-memory via a delegating global.fetch (calls to the fake
// backend are stubbed; calls to our own server pass through to the real fetch); the Docker manager
// is stubbed so no containers are needed.

// Must be set BEFORE requiring index.js (loadEnv won't override an already-set var); a non-
// placeholder service key makes the app treat itself as CONFIGURED.
process.env.SUPABASE_URL = 'http://sb.test';
process.env.SUPABASE_SERVICE_KEY = 'svc-test-key';
process.env.AUTO_TERMINATE_ON_SOLVE = 'false';
process.env.NVIDIA_API_KEY = 'test-key'; // assistant routes require a configured key

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const LAB_FLAGS = require('./labs');

// ── Fake Supabase (auth + PostgREST) over in-memory state; delegates non-backend URLs. ──
function makeDelegatingFetch(realFetch) {
  const wallets = new Map();
  const roles = { 'user-1': 'student', 'admin-1': 'admin' };
  const tokenToUser = { 'good-token': 'user-1', 'admin-token': 'admin-1', 'idem-token': 'user-9' };
  // Clan forum fixture: user-1 leads clan-B; m1 belongs to clan-A (owner user-2),
  // m2 belongs to clan-A (owner user-1). Reset by the clan-scope test.
  const clanState = {
    members: new Map([['B:user-1', 'leader']]),
    messages: new Map([
      ['m1', { user_id: 'user-2', clan_id: 'A', content: 'a-secret', pinned: false }],
      ['m2', { user_id: 'user-1', clan_id: 'A', content: 'mine', pinned: false }],
    ]),
  };
  global.__clanState = clanState; // resettable fixture for the clan-scope test
  // Comments fixture: c1 (lab 1, user-2), c2 (lab 2, user-2), c3 (lab 1, user-1).
  const commentState = {
    comments: new Map([
      ['c1', { user_id: 'user-2', lab_id: 1 }],
      ['c2', { user_id: 'user-2', lab_id: 2 }],
      ['c3', { user_id: 'user-1', lab_id: 1 }],
    ]),
    upvotes: new Set(),
  };
  global.__commentState = commentState;
  const usageState = new Map(); // `${userId}:${day}` -> { requests, tokens }
  global.__usageState = usageState;
  const idempotencyState = new Map(); // key -> claim row
  global.__idempotencyState = idempotencyState;
  const challengeState = []; // challenge rows {id, challenger_id, opponent_id, lab_id, status}
  global.__challengeState = challengeState;
  const clanDirectory = new Map([['B', { id: 'B', name: 'Beta', tag: 'B' }]]);
  const clanScores = new Map(); // clanId -> { score, labs }
  global.__clanScores = clanScores;
  const progressState = new Map(); // userId -> [{ score }] completed rows
  global.__progressState = progressState;
  global.__auditRows = []; // captured audit_logs inserts
  const resp = (status, obj) => ({
    ok: status >= 200 && status < 300, status,
    async json() { return obj; }, async text() { return JSON.stringify(obj); },
  });
  return async (url, opts = {}) => {
    url = String(url);
    if (!url.startsWith('http://sb.test')) return realFetch(url, opts);
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const auth = String(opts.headers?.Authorization || opts.headers?.authorization || '');
    const eq = (k) => (u.searchParams.get(k) || '').replace('eq.', '');

    if (u.pathname === '/auth/v1/user') {
      const uid = tokenToUser[auth.replace('Bearer ', '')];
      if (!uid) return resp(401, {});
      // /api/auth/me reads identity fields; other callers only need id.
      return resp(200, { id: uid, email: `${uid}@x.test`, user_metadata: { username: uid } });
    }
    // Token refresh (cookie-session middleware): valid refresh mints good-token.
    if (u.pathname === '/auth/v1/token' && method === 'POST') {
      let refresh = '';
      try { refresh = JSON.parse(opts.body)?.refresh_token; } catch { /* ignore */ }
      if (refresh === 'good-refresh') {
        return resp(200, { access_token: 'good-token', refresh_token: 'good-refresh' });
      }
      return resp(400, { error: 'invalid refresh' });
    }
    if (u.pathname === '/auth/v1/logout' && method === 'POST') return resp(204, null);
    const table = u.pathname.split('/').pop();
    const uid = eq('user_id');
    const idParam = eq('id');
    if (table === 'users') {
      if (method === 'PATCH' && global.__usersPatch409) return resp(409, { message: 'duplicate' });
      // Opponent-by-username lookup resolves to user-2, except fresh-name
      // (used by the username-race test to pass the uniqueness check).
      if (u.searchParams.has('username')) {
        return resp(200, eq('username') === 'fresh-name' ? [] : [{ id: 'user-2' }]);
      }
      return resp(200, [{ role: roles[idParam] || 'student' }]);
    }
    if (table === 'user_progress') {
      if (method === 'GET' && eq('status') === 'completed') {
        return resp(200, (progressState.get(uid) || []).map((r) => ({ score: r.score })));
      }
      // Seeded full-shape rows for the GET /api/progress test.
      if (method === 'GET' && global.__progressRows) return resp(200, global.__progressRows);
      return method === 'GET' ? resp(200, []) : resp(204, null);
    }
    // Server-stamped audit writes (POST /api/audit): capture for assertions.
    if (table === 'audit_logs') {
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        global.__auditRows.push(b);
        return resp(201, null);
      }
      return resp(200, []);
    }
    if (table === 'clans' && method === 'GET') {
      const id = eq('id');
      const rows = [...clanDirectory.values()].filter((c) => !id || c.id === id);
      return resp(200, rows);
    }
    if (table === 'clan_scores') {
      if (global.__clanRaceDelay) await new Promise((r) => setTimeout(r, 10));
      const cid = eq('clan_id');
      if (method === 'GET') return resp(200, clanScores.has(cid) ? [{ ...clanScores.get(cid) }] : []);
      if (method === 'PATCH') {
        const cur = clanScores.get(cid) || { score: 0, labs: 0 };
        clanScores.set(cid, { ...cur, ...JSON.parse(opts.body) });
        return resp(204, null);
      }
      return resp(404, {});
    }
    if (u.pathname.endsWith('/rpc/admin_progress_stats')) {
      return resp(200, { totalUsers: 3, totalCompletions: 5, perLab: { 1: { completed: 2, inProgress: 1 } } });
    }
    // PostgREST-style paging: limit/offset slice + content-range total.
    const paged = (rows) => {
      const lim = parseInt(u.searchParams.get('limit'), 10);
      const off = parseInt(u.searchParams.get('offset'), 10) || 0;
      const out = Number.isInteger(lim) ? rows.slice(off, off + lim) : rows.slice(off);
      const r = resp(200, out);
      r.headers = { get: (k) => (String(k).toLowerCase() === 'content-range' ? `*/${rows.length}` : null) };
      return r;
    };
    // Clan forum state, honoring PostgREST eq filters (incl. clan_id scope).
    if (table === 'clan_message_typing') {
      if (method === 'DELETE') return resp(204, null);
      return resp(200, []);
    }
    if (table === 'clan_message_reads') {
      if (method === 'POST') return resp(201, null);
      return resp(200, []);
    }
    if (table === 'clan_members') {
      // __clanRaceDelay forces true I/O overlap between concurrent requests
      // (without it, this harness serializes requests fully and races never
      // manifest — verified empirically).
      if (global.__clanRaceDelay) await new Promise((r) => setTimeout(r, 10));
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        const key = `${b.clan_id}:${b.user_id}`;
        if (clanState.members.has(key)) return resp(409, { message: 'duplicate' });
        clanState.members.set(key, b.role || 'member');
        return resp(201, null);
      }
      if (method === 'DELETE') {
        for (const [k] of [...clanState.members]) {
          if ((!eq('clan_id') || k.startsWith(`${eq('clan_id')}:`)) && (!uid || k.endsWith(`:${uid}`))) {
            clanState.members.delete(k);
          }
        }
        return resp(204, null);
      }
      if (method === 'PATCH') {
        // failPatchNumber: fail exactly the Nth PATCH (demote=#1, promote=#2,
        // rollback=#3), so a test can break the promote while the demote and
        // the rollback both succeed.
        clanState.patchCount = (clanState.patchCount || 0) + 1;
        if (clanState.failPatchNumber != null && clanState.patchCount === clanState.failPatchNumber) {
          return resp(500, {});
        }
        const b = JSON.parse(opts.body);
        for (const [k, role] of [...clanState.members]) {
          if ((!eq('clan_id') || k.startsWith(`${eq('clan_id')}:`)) && (!uid || k.endsWith(`:${uid}`))) {
            clanState.members.set(k, b.role ?? role);
          }
        }
        return resp(204, null);
      }
      const rows = [...clanState.members]
        .filter(([k]) => (!eq('clan_id') || k.startsWith(`${eq('clan_id')}:`)) && (!uid || k.endsWith(`:${uid}`)))
        .map(([, role]) => ({ role }));
      return resp(200, rows);
    }
    if (table === 'clan_messages') {
      const byId = eq('id'), byClan = eq('clan_id');
      const match = ([id, m]) => (!byId || id === byId) && (!byClan || m.clan_id === byClan);
      if (method === 'GET') {
        return paged([...clanState.messages].filter(match).map(([id, m]) => ({ id, ...m })));
      }
      if (method === 'PATCH') {
        const b = JSON.parse(opts.body);
        for (const [id, m] of [...clanState.messages].filter(match)) clanState.messages.set(id, { ...m, ...b });
        return resp(200, []);
      }
      if (method === 'DELETE') {
        for (const [id] of [...clanState.messages].filter(match)) clanState.messages.delete(id);
        return resp(204, null);
      }
    }
    if (table === 'user_wallet') {
      if (method === 'GET') return wallets.has(uid) ? resp(200, [{ coins: wallets.get(uid) }]) : resp(200, []);
      if (method === 'POST') { const b = JSON.parse(opts.body); wallets.set(b.user_id, b.coins); return resp(201, null); }
      if (method === 'PATCH') { const b = JSON.parse(opts.body); wallets.set(uid, b.coins); return resp(204, null); }
    }
    if (table === 'user_unlocks') return method === 'GET' ? resp(200, []) : resp(201, null);
    if (table === 'lab_notes') {
      if (method === 'GET') return resp(200, []);
      if (global.__notesForce409) { global.__notesForce409 = false; return resp(409, { message: 'duplicate' }); }
      return resp(201, null);
    }
    // Challenges table with bidirectional pending/active lookup.
    if (table === 'challenges') {
      if (method === 'GET') {
        const orParam = u.searchParams.get('or') || '';
        const byId = eq('id');
        const labF = eq('lab_id');
        const stRaw = u.searchParams.get('status') || '';
        const stF = stRaw.replace(/^in\./, '').replace(/[()]/g, '').split(',');
        const rows = [...challengeState].filter((c) => {
          if (byId && c.id !== byId) return false;
          if (labF && String(c.lab_id) !== labF) return false;
          if (stRaw && !stF.includes(c.status)) return false;
          if (orParam) {
            const terms = [...orParam.matchAll(/and\(challenger_id\.eq\.([^,]+),opponent_id\.eq\.([^)]+)\)/g)]
              .map((m) => [m[1], m[2]]);
            // Fall back to single-direction params when no `or` present.
            if (!terms.length) return true;
            return terms.some(([a, b]) => c.challenger_id === a && c.opponent_id === b);
          }
          // No `or`: honor the plain challenger/opponent filters (pre-fix
          // one-directional query shape must NOT see the mirrored row).
          const ca = u.searchParams.get('challenger_id') || '';
          const oa = u.searchParams.get('opponent_id') || '';
          const cId = ca.replace(/^eq\./, '');
          const oId = oa.replace(/^eq\./, '');
          if (ca && c.challenger_id !== cId) return false;
          if (oa && c.opponent_id !== oId) return false;
          return true;
        });
        return resp(200, rows);
      }
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        const row = { id: `ch${challengeState.length + 1}`, ...b };
        challengeState.push(row);
        return resp(201, [row]);
      }
      if (method === 'PATCH') {
        const id = eq('id');
        const b = JSON.parse(opts.body);
        const row = challengeState.find((c) => !id || c.id === id);
        if (row) Object.assign(row, b);
        return resp(204, null);
      }
      return resp(404, {});
    }
    if (table === 'clans' && method === 'POST') {
      const b = JSON.parse(opts.body);
      if (b.name === 'Dup' || b.tag === 'DUP') return resp(409, { message: 'duplicate key' });
      const row = { id: 'C9', ...b };
      clanDirectory.set('C9', row);
      return resp(201, [row]);
    }
    // AI tutor daily budget, honoring eq filters. Mirrors the Supabase gateway:
    // no apikey header → 401 (catches missing service-role credentials in tests).
    if (table === 'assistant_usage') {      if (!opts.headers?.apikey) return resp(401, { message: 'No API key found in request' });
      const day = eq('day');
      const key = `${uid}:${day}`;
      if (method === 'GET') {
        return usageState.has(key) ? resp(200, [usageState.get(key)]) : resp(200, []);
      }
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        usageState.set(`${b.user_id}:${b.day}`, { requests: b.requests, tokens: b.tokens });
        return resp(201, null);
      }
      if (method === 'PATCH') {
        const cur = usageState.get(key) || { requests: 0, tokens: 0 };
        usageState.set(key, { ...cur, ...JSON.parse(opts.body) });
        return resp(204, null);
      }
    }
    // AI tutor analytics (aggregate counters; always accepted with a key).
    if (table === 'assistant_stats') {
      if (!opts.headers?.apikey) return resp(401, { message: 'No API key found in request' });
      if (method === 'GET') return resp(200, []);
      return resp(201, null);
    }
    // AI tutor idempotency claims: PK insert wins, 409 on duplicates.
    if (table === 'assistant_requests') {
      if (!opts.headers?.apikey) return resp(401, { message: 'No API key found in request' });
      if (method === 'POST') {
        const b = JSON.parse(opts.body);
        if (idempotencyState.has(b.key)) return resp(409, { message: 'duplicate key value' });
        idempotencyState.set(b.key, { ...b });
        return resp(201, null);
      }
      if (method === 'GET') {
        const key = eq('key');
        return resp(200, idempotencyState.has(key) ? [{ ...idempotencyState.get(key) }] : []);
      }
      if (method === 'PATCH') {
        const key = eq('key');
        if (idempotencyState.has(key)) idempotencyState.set(key, { ...idempotencyState.get(key), ...JSON.parse(opts.body) });
        return resp(204, null);
      }
      if (method === 'DELETE') {
        const key = eq('key');
        if (key) idempotencyState.delete(key);
        return resp(204, null);
      }
    }
    // Lab comments + upvotes, honoring eq filters.
    if (table === 'lab_comments') {
      if (global.__commentsFail) return resp(500, {});
      if (method === 'DELETE') {
        const id = eq('id');
        const existed = commentState.comments.delete(id);
        for (const [cid, c] of [...commentState.comments]) {
          if (c.parent_id === id) commentState.comments.delete(cid);
        }
        return existed ? resp(204, null) : resp(204, null);
      }
      const rows = [...commentState.comments]
        .filter(([id, c]) => (!eq('id') || id === eq('id')) && (!eq('lab_id') || String(c.lab_id) === eq('lab_id')))
        .map(([id, c]) => ({ id, ...c }));
      return method === 'GET' && (u.searchParams.has('limit') || u.searchParams.has('offset'))
        ? paged(rows)
        : resp(200, rows);
    }
    if (table === 'lab_comment_upvotes') {
      if (method === 'GET') {
        const rows = [...commentState.upvotes]
          .filter((k) => (!eq('comment_id') || k.endsWith(`:${eq('comment_id')}`)) && (!uid || k.startsWith(`${uid}:`)))
          .map((k) => { const [u, c] = k.split(':'); return { user_id: u, comment_id: c }; });
        return resp(200, rows);
      }
      if (method === 'POST') {
        if (global.__upvoteForce409) return resp(409, { message: 'duplicate' });
        const b = JSON.parse(opts.body);
        commentState.upvotes.add(`${b.user_id}:${b.comment_id}`);
        return resp(201, null);
      }
      if (method === 'DELETE') {
        global.__upvoteDeletes = (global.__upvoteDeletes || 0) + 1;
        for (const k of [...commentState.upvotes]) {
          if ((!eq('comment_id') || k.endsWith(`:${eq('comment_id')}`)) && (!uid || k.startsWith(`${uid}:`))) {
            commentState.upvotes.delete(k);
          }
        }
        return resp(204, null);
      }
    }
    return resp(404, {});
  };
}

let server, base, realFetch, manager;
const http = (path, opts) => realFetch(`${base}${path}`, opts);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const jsonPost = (t, body) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...(t ? bearer(t) : {}) }, body: JSON.stringify(body) });
const jsonPut = (t, body) => ({ method: 'PUT', headers: { 'content-type': 'application/json', ...(t ? bearer(t) : {}) }, body: JSON.stringify(body) });

before(async () => {
  realFetch = global.fetch;
  global.fetch = makeDelegatingFetch(realFetch);
  manager = require('./lab-manager/manager');
  // Live instance holding each lab's static flag (simulates launched containers;
  // per the fail-closed submit rule, container labs REQUIRE a live instance —
  // static flags alone must NOT score). Individual tests override this to null
  // to assert the rejection path.
  manager.instanceMeta = async (_userId, labId) => ({ flag: LAB_FLAGS[labId]?.flag, level: 'low' });
  manager.terminate = async () => true;
  manager.listInstances = async () => [{ labId: 1, userId: 'user-1', level: 'low', status: 'running', expiresAt: Date.now() + 60000 }];
  const app = require('./index');
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server?.close(); global.fetch = realFetch; });

test('GET /healthz reports up + configured', async () => {
  const r = await http('/healthz');
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(b.configured, true);
});

test('GET /api/labs/catalog returns labs and never leaks a flag', async () => {
  const r = await http('/api/labs/catalog');
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.ok(Array.isArray(b.labs) && b.labs.length > 0);
  assert.ok(b.labs.every((l) => !('flag' in l)));
  assert.doesNotMatch(JSON.stringify(b), /FLAG\{/);
});

test('POST /submit without a token is 401', async () => {
  const r = await http('/api/labs/1/submit', jsonPost(null, { flag: 'x' }));
  assert.equal(r.status, 401);
});

test('POST /submit with an invalid token is 401', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('bad-token', { flag: 'x' }));
  assert.equal(r.status, 401);
});

test('POST /submit with a wrong flag returns ok:false', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('good-token', { flag: 'FLAG{nope}' }));
  const b = await r.json();
  assert.equal(b.ok, false);
  assert.match(b.error, /incorrect/i);
});

test('daily bonus doubles coins but leaves points base everywhere', async () => {
  const { getDailyChallenge, todayStr } = require('./daily');
  const { coinsForLevels } = require('./coins');
  const dailyLab = getDailyChallenge(todayStr());
  assert.ok(dailyLab, 'there is a daily lab today');
  const r = await http(`/api/labs/${dailyLab}/submit`, jsonPost('good-token', { flag: LAB_FLAGS[dailyLab].flag }));
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(b.dailyBonus, true);
  // One low level solved: base award is the lab's low-level points — NOT doubled.
  assert.equal(b.awarded, 3, 'points stay base (leaderboard/season/clan agree)');
  assert.equal(b.coinsAwarded, coinsForLevels(['low']) * 2, 'coins carry the 2x bonus');
});

test('POST /submit with the correct flag scores points and awards coins', async () => {
  const r = await http('/api/labs/1/submit', jsonPost('good-token', { flag: LAB_FLAGS[1].flag }));
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.ok(b.awarded > 0, 'awards points');
  assert.equal(typeof b.coins, 'number');
  assert.equal(b.title, LAB_FLAGS[1].title);
});

test('POST /submit with no live instance rejects even the static flag', async () => {
  const live = manager.instanceMeta;
  manager.instanceMeta = async () => null; // never launched → no instance
  try {
    const r = await http('/api/labs/1/submit', jsonPost('good-token', { flag: LAB_FLAGS[1].flag }));
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.equal(b.ok, false);
    assert.match(b.error, /launch/i);
  } finally {
    manager.instanceMeta = live;
  }
});

test('allowDev routes are fail-closed when configured: bad token is 401', async () => {
  // POST /api/labs/:id/comments uses allowDev:true for local dev, but with
  // SUPABASE_SERVICE_KEY set (CONFIGURED=true, as in this suite) an invalid
  // token must NOT yield a dev identity — otherwise every allowDev route is
  // effectively anonymous. Pre-fix this returned 400/201 (dev user); now 401.
  const r = await http('/api/labs/1/comments', jsonPost('bad-token', { content: 'hi' }));
  assert.equal(r.status, 401);
});

test('GET /api/admin/overview: 401 unauth, 403 non-admin, 200 admin', async () => {
  assert.equal((await http('/api/admin/overview')).status, 401);
  assert.equal((await http('/api/admin/overview', { headers: bearer('good-token') })).status, 403);
  const ok = await http('/api/admin/overview', { headers: bearer('admin-token') });
  assert.equal(ok.status, 200);
  const b = await ok.json();
  assert.equal(b.instances.total, 1);
  assert.equal(typeof b.stats.totalUsers, 'number');
});

test('GET /api/wallet returns the balance for an authed user', async () => {
  const r = await http('/api/wallet', { headers: bearer('good-token') });
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(typeof b.coins, 'number');
});

test('GET /no-such-page serves the branded 404 page', async () => {
  const r = await http('/no-such-page');
  assert.equal(r.status, 404);
  assert.match(r.headers.get('content-type') || '', /text\/html/);
  const body = await r.text();
  assert.match(body, /data-404="zap-labs"/);
  assert.match(body, /ENTER ZAP-LABS/);
});

test('GET /api/no-such-route is a JSON 404', async () => {
  const r = await http('/api/no-such-route');
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { ok: false, error: 'Not found' });
});

test('sensitive repo paths are not served statically (indistinguishable 404s)', async () => {
  const denied = [
    '/server/labs.js',
    '/server/index.js',
    '/labs/01-credential-stuffing/SOLUTION.md',
    '/supabase_setup.sql',
    '/package.json',
    '/package-lock.json',
    '/docker-compose.yml',
    '/start.sh',
    '/README.md',
    '/node_modules/express/package.json',
  ];
  for (const p of denied) {
    const r = await http(p);
    assert.equal(r.status, 404, `expected 404 for ${p}`);
    assert.doesNotMatch(await r.text(), /FLAG\{/, `no flag leak via ${p}`);
  }
  // Dotfiles are denied explicitly (never the static default alone).
  const env = await http('/.env');
  assert.equal(env.status, 404);
  assert.doesNotMatch(await env.text(), /SUPABASE_SERVICE_KEY/);
});

test('public web surface is still served', async () => {
  for (const p of ['/index.html', '/app.html', '/css/tokens.css', '/js/app-spa.js', '/favicon.svg']) {
    const r = await http(p);
    assert.equal(r.status, 200, `expected 200 for ${p}`);
  }
});

test('platform responses carry baseline security headers', async () => {
  const r = await http('/index.html');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/);
  assert.match(r.headers.get('content-security-policy') || '', /object-src 'none'/);
  assert.match(r.headers.get('content-security-policy') || '', /worker-src 'self' blob:/);
  assert.match(r.headers.get('content-security-policy') || '', /wasm-unsafe-eval/);
  assert.equal(r.headers.get('x-powered-by'), null);
  const api = await http('/api/no-such-route');
  assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(api.headers.get('x-powered-by'), null);
});

test('lab proxy strips caller credentials and enforces ownership', async () => {
  // Stub http.request (the proxy's upstream call) to capture what would reach
  // the lab container — no sockets needed, deterministic in any environment.
  const httpMod = require('http');
  const { Readable } = require('stream');
  const realRequest = httpMod.request;
  let captured = null;
  httpMod.request = (opts, cb) => {
    captured = opts;
    const res = new Readable({ read() {} });
    res.statusCode = 200;
    // Hostile lab: tries to plant a cookie on the platform origin and rewrite framing.
    res.headers = {
      'content-type': 'text/plain',
      'set-cookie': ['evil=1; Path=/'],
      'x-frame-options': 'ALLOWALL',
      'access-control-allow-origin': '*',
    };
    process.nextTick(() => { cb(res); res.push('lab-ok'); res.push(null); });
    return { on() {}, setHeader() {}, end() {} };
  };
  const realFind = manager.findByToken;
  manager.findByToken = async () => ({ userId: 'user-1', labId: 1, ip: '10.9.9.9' });
  try {
    // Owner's session: proxied, but Authorization + Cookie never reach the lab.
    captured = null;
    let r = await realFetch(`${base}/api/labs/proxy/TOK123/`, {
      headers: { Authorization: 'Bearer good-token', Cookie: 'sess=abc' },
    });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'lab-ok');
    assert.ok(captured, 'upstream request must be issued');
    assert.ok(!('authorization' in captured.headers), 'Authorization must not reach the lab');
    assert.ok(!('cookie' in captured.headers), 'Cookie must not reach the lab');
    // …and the lab's hostile response headers never land on the platform origin.
    assert.equal(r.headers.get('set-cookie'), null, 'lab must not plant platform cookies');
    assert.ok(!(r.headers.get('access-control-allow-origin') || '').includes('*'));
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', 'platform framing policy wins');

    // Capability path (plain link navigation, no session): still proxied.
    captured = null;
    r = await realFetch(`${base}/api/labs/proxy/TOK123/`);
    assert.equal(r.status, 200);
    assert.ok(captured, 'capability path must still proxy');

    // A DIFFERENT authenticated user: denied without touching the lab.
    captured = null;
    r = await realFetch(`${base}/api/labs/proxy/TOK123/`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(r.status, 403);
    assert.equal(captured, null);

    // Unknown token: 404.
    manager.findByToken = async () => null;
    r = await realFetch(`${base}/api/labs/proxy/NOPE/`);
    assert.equal(r.status, 404);
  } finally {
    manager.findByToken = realFind;
    httpMod.request = realRequest;
  }
});

test('clan message ops are clan-scoped (no cross-clan leader reach)', async () => {
  const reset = () => {
    global.__clanState.members = new Map([['B:user-1', 'leader']]);
    global.__clanState.messages = new Map([
      ['m1', { user_id: 'user-2', clan_id: 'A', content: 'a-secret', pinned: false }],
      ['m2', { user_id: 'user-1', clan_id: 'A', content: 'mine', pinned: false }],
    ]);
  };
  // Leader of clan-B cannot DELETE clan-A's message through clan-B's URL.
  reset();
  let r = await http('/api/clans/B/messages/m1', { method: 'DELETE', headers: bearer('good-token') });
  assert.equal(r.status, 404);
  assert.ok(global.__clanState.messages.has('m1'), 'cross-clan delete must not remove the message');

  // Leader of clan-B cannot PIN clan-A's message through clan-B's URL.
  reset();
  r = await http('/api/clans/B/messages/m1/pin', { method: 'POST', headers: bearer('good-token') });
  assert.equal(r.status, 404);
  assert.equal(global.__clanState.messages.get('m1').pinned, false);

  // Owner cannot EDIT their message through the WRONG clan's URL…
  reset();
  r = await http('/api/clans/B/messages/m2', {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ content: 'hijacked' }),
  });
  assert.equal(r.status, 404);
  assert.equal(global.__clanState.messages.get('m2').content, 'mine');

  // …but CAN through the right one.
  r = await http('/api/clans/A/messages/m2', {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ content: 'edited' }),
  });
  assert.equal(r.status, 200);
  assert.equal(global.__clanState.messages.get('m2').content, 'edited');
});

test('API writes are rate-limited (429 after the window cap)', async () => {
  const key = 'rl-write-probe'; // its own bucket → independent of the other tests
  let first = null, sawLimit = false;
  for (let i = 0; i < 130; i++) {
    const r = await http('/api/clans/B/messages/read', { method: 'POST', headers: bearer(key) });
    if (i === 0) first = r.status;
    if (r.status === 429) { sawLimit = true; break; }
  }
  assert.equal(first, 401, 'pre-budget requests still reach the handler (bad token → 401)');
  assert.equal(sawLimit, true);
});

test('title equip requires ownership (valid-but-unearned is 403)', async () => {
  const put = (body) => http('/api/users/title', jsonPut('good-token', body));
  // Unknown key: 400.
  assert.equal((await put({ title: 'title_hax' })).status, 400);
  // Valid key, nothing earned (fake progress is empty): 403.
  let r = await put({ title: 'title_zero_day' });
  assert.equal(r.status, 403);
  // Unequip (null) always works.
  r = await put({ title: null });
  assert.equal(r.status, 200);
});

test('clan leadership transfer swaps roles atomically, rolls back on failure', async () => {
  const reset = () => {
    global.__clanState.members = new Map([['B:user-1', 'leader'], ['B:user-2', 'member']]);
    global.__clanState.patchCount = 0;
    global.__clanState.failPatchNumber = null;
  };
  const put = (body) => http('/api/clans/B/transfer-leader', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify(body),
  });

  // Happy path: leader -> member, member -> leader.
  reset();
  let r = await put({ new_leader_id: 'user-2' });
  assert.equal(r.status, 200);
  assert.equal(global.__clanState.members.get('B:user-1'), 'member');
  assert.equal(global.__clanState.members.get('B:user-2'), 'leader');

  // Promote fails (PATCH #2): demotion is rolled back, leadership never lost.
  reset();
  global.__clanState.failPatchNumber = 2;
  r = await put({ new_leader_id: 'user-2' });
  assert.equal(r.status, 500);
  assert.equal(global.__clanState.members.get('B:user-1'), 'leader', 'demoter re-promoted');
  assert.equal(global.__clanState.members.get('B:user-2'), 'member');

  // Non-leader cannot transfer (re-checked inside the lock).
  reset();
  global.__clanState.members.set('B:user-1', 'member');
  r = await put({ new_leader_id: 'user-2' });
  assert.equal(r.status, 403);
});

test('list reads are paged with totals, not unbounded', async () => {
  // Seed threads bigger than one page.
  for (let i = 0; i < 8; i++) {
    global.__commentState.comments.set(`cx${i}`, { user_id: 'user-2', lab_id: 1 });
    global.__clanState.messages.set(`mx${i}`, { user_id: 'user-2', clan_id: 'A', content: `m${i}`, pinned: false });
  }
  global.__clanState.members.set('A:user-1', 'member'); // reader must belong to clan A
  // Comments default page carries limit/offset/total.
  let r = await http('/api/labs/1/comments', { headers: bearer('good-token') });
  let b = await r.json();
  assert.ok(b.comments.length <= 100);
  assert.equal(typeof b.total, 'number');
  assert.ok(b.total >= b.comments.length);

  // Explicit small page slices deterministically.
  r = await http('/api/labs/1/comments?limit=3&offset=1', { headers: bearer('good-token') });
  b = await r.json();
  assert.equal(b.comments.length, 3);
  assert.equal(b.limit, 3);
  assert.equal(b.offset, 1);

  // Absurd limit is clamped server-side (never unbounded).
  r = await http('/api/labs/1/comments?limit=999999', { headers: bearer('good-token') });
  b = await r.json();
  assert.ok(b.comments.length <= 500);

  // Clan messages page the same way.
  r = await http('/api/clans/A/messages?limit=4', { headers: bearer('good-token') });
  b = await r.json();
  assert.equal(b.messages.length, 4);
  assert.ok(b.total >= 4);
});

test('admin overview aggregates via RPC instead of a full pull', async () => {
  const r = await http('/api/admin/overview', { headers: bearer('admin-token') });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.stats.totalUsers, 3);
  assert.equal(b.stats.totalCompletions, 5);
  assert.deepEqual(b.stats.perLab, { 1: { completed: 2, inProgress: 1 } });
  assert.equal(b.stats.capped, undefined, 'RPC path carries no capped flag');
});

test('clan read-receipts and typing require membership', async () => {
  global.__clanState.members = new Map([['B:user-1', 'leader']]);
  const as = (token) => ({ headers: bearer(token) });
  // Non-member (admin-1 belongs to no clan): all three refuse.
  for (const [method, path] of [
    ['POST', '/api/clans/B/messages/read'],
    ['POST', '/api/clans/B/messages/typing'],
    ['GET', '/api/clans/B/messages/typing'],
  ]) {
    const r = await http(path, { method, ...as('admin-token') });
    assert.equal(r.status, 403, `${method} ${path} must require membership`);
  }
  // Member passes (typing GET returns a list shape).
  const r = await http('/api/clans/B/messages/typing', { method: 'GET', ...as('good-token') });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray((await r.json()).typing));
});

test('concurrent joins respect the 20-member cap exactly once', async () => {
  // 19 members in clan B; two different outsiders race to join.
  const members = new Map(global.__clanState.members);
  for (const [k] of [...members]) global.__clanState.members.delete(k);
  for (let i = 0; i < 19; i++) global.__clanState.members.set(`B:m${i}`, 'member');
  global.__clanScores.set('B', { score: 0, labs: 0 });
  global.__clanRaceDelay = true;
  try {
    const join = (t) => http('/api/clans/B/join', { method: 'POST', headers: bearer(t) });
    const [a, b] = await Promise.all([join('good-token'), join('admin-token')]);
    const codes = [a.status, b.status].sort();
    assert.deepEqual(codes, [200, 409], 'one join succeeds, one hits the cap');
    const count = [...global.__clanState.members].filter(([k]) => k.startsWith('B:')).length;
    assert.equal(count, 20, 'cap never exceeded');
  } finally {
    global.__clanRaceDelay = false;
  }
});

test('double leave subtracts the score only once', async () => {
  global.__clanState.members = new Map([['B:admin-1', 'member']]);
  global.__progressState.set('admin-1', [{ score: 10 }]);
  global.__clanScores.set('B', { score: 30, labs: 3 });
  global.__clanRaceDelay = true;
  try {
    const leave = () => http('/api/clans/B/leave', { method: 'POST', headers: bearer('admin-token') });
    const [a, b] = await Promise.all([leave(), leave()]);
    const codes = [a.status, b.status].sort();
    assert.deepEqual(codes, [200, 403], 'second leave finds no membership');
    assert.deepEqual(global.__clanScores.get('B'), { score: 20, labs: 2 }, 'single subtract, no double debit');
    assert.equal(global.__clanState.members.has('B:admin-1'), false);
  } finally {
    global.__clanRaceDelay = false;
  }
});

test('username race maps constraint 409 to taken, not 500', async () => {
  global.__usersPatch409 = true;
  try {
    // 'fresh-name' passes the uniqueness check, then loses the race at PATCH.
    const r = await http('/api/users/username', jsonPut('good-token', { username: 'fresh-name' }));
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /taken/i);
  } finally {
    global.__usersPatch409 = false;
  }
});

test('notes reject unknown labs; concurrent first-write converges via 409', async () => {
  let r = await http('/api/labs/999/notes', jsonPut('good-token', { content: 'x' }));
  assert.equal(r.status, 404);
  global.__notesForce409 = true;
  r = await http('/api/labs/1/notes', jsonPut('good-token', { content: 'saved-via-retry' }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
});

test('clan create validates types and maps duplicate names by status', async () => {
  let r = await http('/api/clans', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ name: 123, tag: 'AB' }),
  });
  assert.equal(r.status, 400);
  r = await http('/api/clans', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ name: 'New Clan', tag: 'AB', description: 'x'.repeat(501) }),
  });
  assert.equal(r.status, 400);
  r = await http('/api/clans', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ name: 'Dup', tag: 'DUP' }),
  });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /taken/i);
});

test('challenge creation rejects mirrored pending pairs', async () => {
  global.__challengeState.length = 0;
  global.__challengeState.push({ id: 'ch0', challenger_id: 'user-2', opponent_id: 'user-1', lab_id: 1, status: 'pending' });
  // user-1 challenging user-2 for lab 1 must see the mirrored pair.
  const r = await http('/api/challenges', {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer('good-token') },
    body: JSON.stringify({ opponent_username: 'someone', lab_id: 1 }),
  });
  assert.equal(r.status, 409);
  global.__challengeState.length = 0;
});

test('upvote insert-409 converges to toggle-off instead of 500', async () => {
  global.__upvoteForce409 = true;
  global.__upvoteDeletes = 0;
  try {
    const r = await http('/api/labs/1/comments/c1/upvote', { method: 'POST', headers: bearer('good-token') });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.userUpvoted, false, 'lost race resolves to no vote');
    assert.equal(global.__upvoteDeletes, 1, '409 falls through to the toggle-off DELETE');
  } finally {
    global.__upvoteForce409 = false;
  }
});

test('challenge accept splits 404 unknown from 403 forbidden', async () => {
  global.__challengeState.length = 0;
  const post = (id, t) => http(`/api/challenges/${id}/accept`, { method: 'POST', headers: bearer(t) });
  // Unknown id → 404.
  assert.equal((await post('nope', 'good-token')).status, 404);
  // Exists but belongs to others → 403.
  global.__challengeState.push({ id: 'chf', challenger_id: 'user-2', opponent_id: 'admin-1', lab_id: 1, status: 'pending' });
  assert.equal((await post('chf', 'good-token')).status, 403);
  // Own pending challenge → 200 and activated.
  global.__challengeState.push({ id: 'chm', challenger_id: 'user-2', opponent_id: 'user-1', lab_id: 1, status: 'pending' });
  assert.equal((await post('chm', 'good-token')).status, 200);
  assert.equal(global.__challengeState.find((c) => c.id === 'chm').status, 'active');
  global.__challengeState.length = 0;
});

test('quiz GET requires auth; username check rejects invalid input', async () => {
  const r = await http('/api/labs/1/quiz');
  assert.equal(r.status, 401);
  const bad = await http('/api/users/username/check?username=%3Cscript%3E');
  assert.equal(bad.status, 400);
});

test('configured upstream failure surfaces as 502, not empty success', async () => {
  global.__commentsFail = true;
  try {
    const r = await http('/api/labs/1/comments', { headers: bearer('good-token') });
    assert.equal(r.status, 502);
  } finally {
    global.__commentsFail = false;
  }
});

test('comment delete splits 404 unknown from 403 forbidden', async () => {
  // c1 belongs to user-2 in lab 1: another user's delete is 403, not 404.
  let r = await http('/api/labs/1/comments/c1', { method: 'DELETE', headers: bearer('good-token') });
  assert.equal(r.status, 403);
  r = await http('/api/labs/1/comments/nope', { method: 'DELETE', headers: bearer('good-token') });
  assert.equal(r.status, 404);
  // Own comment deletes cleanly (dedicated fixture so later tests keep c3).
  global.__commentState.comments.set('c9', { user_id: 'user-1', lab_id: 1 });
  r = await http('/api/labs/1/comments/c9', { method: 'DELETE', headers: bearer('good-token') });
  assert.equal(r.status, 200);
  assert.equal(global.__commentState.comments.has('c9'), false);
});

test('comment upvotes are lab-scoped and exclude self-votes', async () => {
  global.__commentState.upvotes = new Set();

  // Legit vote: another user's comment in the right lab.
  let r = await http('/api/labs/1/comments/c1/upvote', { method: 'POST', headers: bearer('good-token') });
  assert.equal(r.status, 200);
  let b = await r.json();
  assert.equal(b.userUpvoted, true);
  assert.equal(b.upvotes, 1);

  // Toggling off works.
  r = await http('/api/labs/1/comments/c1/upvote', { method: 'POST', headers: bearer('good-token') });
  assert.equal((await r.json()).upvotes, 0);

  // Wrong lab in the URL: not found, no vote recorded.
  r = await http('/api/labs/2/comments/c1/upvote', { method: 'POST', headers: bearer('good-token') });
  assert.equal(r.status, 404);
  assert.equal(global.__commentState.upvotes.size, 0);

  // Own comment: refused.
  r = await http('/api/labs/1/comments/c3/upvote', { method: 'POST', headers: bearer('good-token') });
  assert.equal(r.status, 403);

  // Nonexistent comment: not found.
  r = await http('/api/labs/1/comments/nope/upvote', { method: 'POST', headers: bearer('good-token') });
  assert.equal(r.status, 404);
});

test('AI tutor hint: auth, validation, redaction, and daily cap', async () => {
  const TUTOR_HOST = 'integrate.api.nvidia.com';
  const today = new Date().toISOString().slice(0, 10);
  const tutorCalls = [];
  let tutorReply = 'Look at how the input is reflected.';
  const prevFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes(TUTOR_HOST)) {
      tutorCalls.push(JSON.parse(opts.body));
      return {
        ok: true, status: 200,
        async json() {
          return {
            choices: [{ message: { content: tutorReply } }],
            usage: { prompt_tokens: 50, completion_tokens: 12 },
          };
        },
      };
    }
    return prevFetch(url, opts);
  };
  try {
    global.__usageState.clear();

    // Unauthenticated: 401, tutor never called.
    let r = await http('/api/assistant/hint', jsonPost(null, { labId: 1 }));
    assert.equal(r.status, 401);
    assert.equal(tutorCalls.length, 0);

    // Unknown lab: 404.
    r = await http('/api/assistant/hint', jsonPost('good-token', { labId: 9999 }));
    assert.equal(r.status, 404);

    // Bad history: 400, budget untouched.
    r = await http('/api/assistant/hint', jsonPost('good-token', { labId: 1, history: 'nope' }));
    assert.equal(r.status, 400);

    // Happy path: reply + budget accounting; system prompt names the lab and
    // carries no flaggable value.
    tutorCalls.length = 0;
    r = await http('/api/assistant/hint', jsonPost('good-token', {
      labId: 1, level: 2, history: [{ role: 'user', content: 'stuck on low' }],
    }));
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.ok, true);
    assert.equal(b.reply, 'Look at how the input is reflected.');
    assert.equal(typeof b.requestsLeft, 'number');
    const sys = tutorCalls[0].messages[0];
    assert.equal(sys.role, 'system');
    assert.match(sys.content, /Credential Stuffing/);
    assert.doesNotMatch(sys.content, /FLAG\{[A-Za-z0-9_]+\}/);

    // Model blurts a flag: response is redacted, never passed through.
    tutorReply = 'just use FLAG{cred_stuffing_pwned} lol';
    r = await http('/api/assistant/hint', jsonPost('good-token', { labId: 1 }));
    assert.equal(r.status, 200);
    assert.doesNotMatch((await r.json()).reply, /FLAG\{cred_stuffing_pwned\}/);

    // Daily cap spent: 429 without calling the tutor.
    tutorCalls.length = 0;
    global.__usageState.set(`user-1:${today}`, { requests: 30, tokens: 0 });
    r = await http('/api/assistant/hint', jsonPost('good-token', { labId: 1 }));
    assert.equal(r.status, 429);
    assert.equal(tutorCalls.length, 0);

    // Companion chat shares the pipeline.
    global.__usageState.clear();
    tutorReply = 'Try the XSS labs next.';
    r = await http('/api/assistant/chat', jsonPost('good-token', { history: [] }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).reply, 'Try the XSS labs next.');
  } finally {
    global.fetch = prevFetch;
  }
});

test('AI tutor stream: SSE deltas, done frame, and validation', async () => {
  const TUTOR_HOST = 'integrate.api.nvidia.com';
  const prevFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes(TUTOR_HOST)) {
      const enc = new TextEncoder();
      const longPad = 'Streaming is live and working as expected across the tutor pipeline today. ';
      const s = new ReadableStream({
        start(c) {
          c.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(longPad + longPad)}}}]}\n\n`));
          c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"tail."}}]}\n\n'));
          c.enqueue(enc.encode('data: [DONE]\n\n'));
          c.close();
        },
      });
      return { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => s.getReader() } };
    }
    return prevFetch(url, opts);
  };
  try {
    global.__usageState.clear();
    // Unauthenticated: JSON 401, never SSE.
    let r = await http('/api/assistant/stream', jsonPost(null, { mode: 'chat', history: [] }));
    assert.equal(r.status, 401);
    // Happy path: SSE deltas then a done frame with reply + budget.
    // accept-encoding: br — the stream must NEVER be compressed (compression
    // buffers SSE into an empty body in browsers; curl without br masked this).
    r = await http('/api/assistant/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer('good-token'), 'accept-encoding': 'br, gzip' },
      body: JSON.stringify({ mode: 'chat', history: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /text\/event-stream/);
    assert.equal(r.headers.get('content-encoding'), null);
    assert.match(r.headers.get('cache-control') || '', /no-transform/);
    const text = await r.text();
    assert.match(text, /"delta":/);
    const doneLine = text.split('\n').find((l) => l.includes('"done":true'));
    assert.ok(doneLine, 'done frame present');
    const done = JSON.parse(doneLine.slice(5));
    assert.match(done.reply, /Streaming is live/);
    assert.match(done.reply, /tail\./);
    assert.equal(typeof done.requestsLeft, 'number');
    // Unknown lab in hint mode: JSON 404.
    r = await http('/api/assistant/stream', jsonPost('good-token', { mode: 'hint', labId: 9999, history: [] }));
    assert.equal(r.status, 404);
  } finally {
    global.fetch = prevFetch;
  }
});

test('AI tutor stream sends an error frame when upstream fails mid-stream', async () => {
  const TUTOR_HOST = 'integrate.api.nvidia.com';
  const prevFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes(TUTOR_HOST)) {
      return { ok: false, status: 500, headers: { get: () => 'application/json' } };
    }
    return prevFetch(url, opts);
  };
  try {
    global.__usageState.clear();
    const r = await http('/api/assistant/stream', jsonPost('good-token', { mode: 'chat', history: [{ role: 'user', content: 'hi' }] }));
    assert.equal(r.status, 200);
    const text = await r.text();
    const errLine = text.split('\n').find((l) => l.includes('"error"'));
    assert.ok(errLine, 'error frame present');
    assert.match(JSON.parse(errLine.slice(5)).error, /unavailable/i);
  } finally {
    global.fetch = prevFetch;
  }
});

test('AI tutor idempotency: duplicate key replays without re-spending', async () => {
  const TUTOR_HOST = 'integrate.api.nvidia.com';
  let tutorCalls = 0;
  const prevFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes(TUTOR_HOST)) {
      tutorCalls += 1;
      return { ok: true, status: 200, async json() { return { choices: [{ message: { content: 'fresh answer' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }; } };
    }
    return prevFetch(url, opts);
  };
  const withKey = (body) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer('idem-token'), 'idempotency-key': 'idem-1' },
    body: JSON.stringify(body),
  });
  try {
    global.__usageState.clear();
    global.__idempotencyState.clear();

    // First send: runs the tutor, spends one budget unit.
    let r = await http('/api/assistant/chat', withKey({ history: [{ role: 'user', content: 'hi' }] }));
    assert.equal(r.status, 200);
    let b = await r.json();
    assert.equal(b.ok, true);
    assert.equal(b.replayed, undefined);
    assert.equal(tutorCalls, 1);
    assert.equal(global.__usageState.get(`user-9:${new Date().toISOString().slice(0, 10)}`).requests, 1);

    // Identical retry with the same key: replayed, tutor untouched, budget untouched.
    r = await http('/api/assistant/chat', withKey({ history: [{ role: 'user', content: 'hi' }] }));
    assert.equal(r.status, 200);
    b = await r.json();
    assert.equal(b.ok, true);
    assert.equal(b.replayed, true);
    assert.equal(b.reply, 'fresh answer');
    assert.equal(tutorCalls, 1, 'no second model call');
    assert.equal(global.__usageState.get(`user-9:${new Date().toISOString().slice(0, 10)}`).requests, 1, 'no second reserve');

    // Same key, different body: loud 422.
    r = await http('/api/assistant/chat', withKey({ history: [{ role: 'user', content: 'different' }] }));
    assert.equal(r.status, 422);

    // In-flight duplicate: same key + same payload, still processing → 409.
    // Seed the row with the true server-computed hash for this exact body.
    const crypto = require('crypto');
    const inflightBody = { history: [{ role: 'user', content: 'hi' }] };
    const inflightHash = crypto.createHash('sha256')
      .update(JSON.stringify({ mode: 'chat', labId: 0, level: 0, history: inflightBody.history }))
      .digest('hex');
    global.__idempotencyState.set('idem-2', { key: 'idem-2', user_id: 'user-9', req_hash: inflightHash, status: 'in_progress', response: {} });
    const withKey2 = (body) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer('idem-token'), 'idempotency-key': 'idem-2' },
      body: JSON.stringify(body),
    });
    r = await http('/api/assistant/chat', withKey2(inflightBody));
    assert.equal(r.status, 409);
  } finally {
    global.fetch = prevFetch;
  }
});

test('notes are size-bounded (oversized content rejected)', async () => {
  const big = 'x'.repeat(50001);
  const r = await http('/api/labs/1/notes', jsonPut('good-token', { content: big }));
  assert.equal(r.status, 400);
  const ok = await http('/api/labs/1/notes', jsonPut('good-token', { content: '<b>hello</b>' }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
});

test('username oracle is rate-limited (429 after the window cap)', async () => {
  let sawLimit = false;
  for (let i = 0; i < 35; i++) {
    const r = await http('/api/users/username/check?username=probeuser');
    if (r.status === 429) { sawLimit = true; break; }
  }
  assert.equal(sawLimit, true);
});

test('public profile routes share the oracle throttle', async () => {
  // Same limiter bucket as the check/search oracles (keyed by IP here): a
  // burst across profile + progress trips the same 429.
  let sawLimit = false;
  for (let i = 0; i < 35; i++) {
    const a = await http('/api/users/someone');
    const b = await http('/api/users/someone/progress');
    if (a.status === 429 || b.status === 429) { sawLimit = true; break; }
  }
  assert.equal(sawLimit, true);
});

test('POST /submit is rate-limited (429 after the window cap)', async () => {
  const key = 'rl-probe'; // its own bucket → independent of the other tests
  let sawLimit = false;
  for (let i = 0; i < 32; i++) {
    const r = await http('/api/labs/1/submit', jsonPost(key, { flag: 'x' }));
    if (r.status === 429) { sawLimit = true; break; }
  }
  assert.equal(sawLimit, true);
});

test('cookie session: establish, authenticate, refresh, logout', async () => {
  const cookieFor = (access, refresh = 'good-refresh', remember = 0) =>
    `zaplabs_session=${Buffer.from(JSON.stringify({ access_token: access, refresh_token: refresh, remember })).toString('base64url')}`;
  const withCookie = (c, extra = {}) => ({ headers: { Cookie: c, ...extra } });
  const expiredAccess = (() => {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'none' })}.${enc({ exp: Math.floor(Date.now() / 1000) - 3600 })}.x`;
  })();

  // Establish with valid tokens sets a hardened cookie.
  let r = await http('/api/auth/session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ access_token: 'good-token', refresh_token: 'good-refresh', remember: true }),
  });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie') || '';
  assert.match(setCookie, /zaplabs_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Max-Age=2592000/);

  // Cookie authenticates without any Bearer header.
  global.__progressRows = [{ lab_id: 1, status: 'completed', score: 100, levels: ['a'] }];
  try {
    r = await http('/api/progress', withCookie(cookieFor('good-token')));
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).progress, global.__progressRows);
  } finally {
    global.__progressRows = null;
  }

  // No cookie, no Bearer → 401.
  r = await http('/api/progress');
  assert.equal(r.status, 401);

  // /api/auth/me reports identity from the cookie.
  r = await http('/api/auth/me', withCookie(cookieFor('good-token')));
  const me = await r.json();
  assert.equal(me.authenticated, true);
  assert.equal(me.user.id, 'user-1');
  assert.equal(me.user.username, 'user-1');

  // Non-empty Bearer still wins over the cookie.
  r = await http('/api/auth/me', withCookie(cookieFor('good-token'), { Authorization: 'Bearer admin-token' }));
  assert.equal((await r.json()).user.id, 'admin-1');

  // Establish rejects bogus tokens.
  r = await http('/api/auth/session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ access_token: 'bogus', refresh_token: 'bogus' }),
  });
  assert.equal(r.status, 401);

  // Expired access token is refreshed transparently (new cookie + authed).
  r = await http('/api/auth/me', withCookie(cookieFor(expiredAccess)));
  const refreshed = await r.json();
  assert.equal(refreshed.authenticated, true, 'expired cookie refreshed via refresh token');
  assert.equal(refreshed.user.id, 'user-1');
  assert.match(r.headers.get('set-cookie') || '', /zaplabs_session=/);

  // Dead refresh token stays unauthenticated (no crash, no cookie).
  r = await http('/api/auth/me', withCookie(cookieFor(expiredAccess, 'dead-refresh')));
  assert.equal((await r.json()).authenticated, false);

  // Logout clears the cookie.
  r = await http('/api/auth/logout', { method: 'POST', ...withCookie(cookieFor('good-token')) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie') || '', /Max-Age=0/);
});

test('POST /api/audit stamps the session user, allowlists actions', async () => {
  global.__auditRows.length = 0;
  const post = (body, headers = {}) => http('/api/audit', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  // Pre-session action without auth is accepted (login-page trail).
  let r = await post({ action: 'failed_login', metadata: { email: 'a@b.co' } });
  assert.equal(r.status, 200);
  // Unknown action rejected.
  r = await post({ action: 'drop table users' });
  assert.equal(r.status, 400);
  // Authed-only action without session rejected.
  r = await post({ action: 'login' });
  assert.equal(r.status, 401);
  // Oversized metadata rejected.
  r = await post({ action: 'login', metadata: { blob: 'x'.repeat(3000) } }, bearer('good-token'));
  assert.equal(r.status, 400);
  // Valid authed event: user_id comes from the session, not the body.
  r = await post({ action: 'login', metadata: {}, user_id: 'attacker-chosen' }, bearer('good-token'));
  assert.equal(r.status, 200);
  assert.equal(global.__auditRows.length, 2);
  assert.equal(global.__auditRows[1].user_id, 'user-1');
  assert.equal(global.__auditRows[1].action, 'login');
});

// ── P8f body-cap policy: large boards save, everything else stays capped ────
// A degraded-sized board (P8a made ≥1000-object boards first-class — they even
// get a degraded render mode) serializes past the 64kb global cap, so
// /api/studio/projects parses with its own still-bounded (2mb) parser
// registered BEFORE the global one. These requests are unauthenticated on
// purpose: what's under test is exactly the parse gate — over-cap on projects
// moves from 413 to the route's own 401, over-cap elsewhere stays 413, and
// the projects cap itself still rejects at 2mb.
const overCapBody = () => JSON.stringify({
  name: 'P8f body-cap',
  description: 'x'.repeat(60_000),
  design: { components: [], nets: [], wires: [], texts: [] },
  _pad: 'x'.repeat(40_000),
});   // ≈97kb — over the 64kb global cap, comfortably under the 2mb projects cap

test('POST /api/studio/projects parses bodies over the 64kb global cap', async () => {
  const r = await http('/api/studio/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: overCapBody(),
  });
  assert.equal(r.status, 401);   // parsed → the auth gate answers, not the body parser
});

test('every other route still rejects bodies over 64kb', async () => {
  const r = await http('/api/studio/track', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: overCapBody(),
  });
  assert.equal(r.status, 413);
});

test('the projects cap stays bounded — over 2mb still 413', async () => {
  const r = await http('/api/studio/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'P8f oversize', _pad: 'x'.repeat(2_200_000) }),
  });
  assert.equal(r.status, 413);
});

// ── P8g: lab retirement — hardware-lab.html and the /api/hardware mount ─────
// Parity sign-off: the legacy hardware lab is gone. These run against the
// REAL app (static + router stack), so they fail if either artifact ever
// comes back or the mount is re-mounted in front of the JSON 404.
test('the legacy /api/hardware mount is retired — JSON 404 (P8g)', async () => {
  const r = await http('/api/hardware/projects');
  assert.equal(r.status, 404);
  const b = await r.json();
  assert.equal(b.ok, false);
});

test('hardware-lab.html is retired — 404 (P8g)', async () => {
  const r = await http('/hardware-lab.html');
  assert.equal(r.status, 404);
});

// ── P9a: version history — revision detail + restore routes ────────────────
// Auth gate ordering mirrors the revisions list: without a session cookie the
// routes answer 401 before any id/revision validation or Supabase work, so
// these stay deterministic offline. 400/404 shape checks live in the P9a
// harness, which carries a real session.
test('revision detail self-gates signed out — 401 (P9a)', async () => {
  const r = await http('/api/studio/projects/anyid/revisions/2');
  assert.equal(r.status, 401);
  const b = await r.json();
  assert.equal(b.ok, false);
});

test('revision restore self-gates signed out — 401 (P9a)', async () => {
  const r = await http('/api/studio/projects/anyid/revisions/2/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(r.status, 401);
});

test('restore is write-only — GET on the restore path has no route (P9a)', async () => {
  const r = await http('/api/studio/projects/anyid/revisions/2/restore');
  assert.equal(r.status, 404);   // only POST mounts; the API fallback answers
});
