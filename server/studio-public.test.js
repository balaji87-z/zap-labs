// P5b public gallery API tests: visibility filtering, search/tag semantics,
// pagination, privacy trimming (no owner PII, no full design), and the
// hardware PATCH visibility toggle. Supabase stubbed via global.fetch.
// Run: node --test server/studio-public.test.js
const test = require('node:test');
const assert = require('node:assert');
const makePublic = require('./studio-public');
const hardwareRoutes = require('./hardware');

function fakeRes() {
  const r = { statusCode: 200, headers: {}, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; return r; };
  r.end = () => r;
  return r;
}
function fakeReq(pathname, { method = 'GET', query = {}, body = {} } = {}) {
  return {
    method, path: pathname, url: pathname, headers: { host: 'studio.zaplabs.me' },
    query, body, ip: '10.0.0.1', socket: { remoteAddress: '10.0.0.1' },
    hostname: 'studio.zaplabs.me',
  };
}
function withFetch(fn) {
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, init) => { calls.push({ url: String(url), init: init || {} }); return fn(String(url), init || {}); };
  return { calls, restore: () => { global.fetch = prev; } };
}
const drive = (router, req, res) => new Promise((resolve) => {
  const ok = () => resolve();
  const j = res.json.bind(res); res.json = (b) => { const out = j(b); ok(); return out; };
  router.handle(req, res, ok);
});

const ROWS = [
  {
    id: 'pub-1', user_id: 'OWNER-SECRET', name: 'IoT greenhouse node', description: 'Waters plants when dry.',
    mode: 'ai_assisted', target_platform: 'esp32', power_source: 'battery', revision: 3,
    created_at: '2026-09-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', visibility: 'public',
    design: {
      components: [
        { id: 'c1', type: 'esp32', name: 'U1', x: 100, y: 100, rotation: 0, notes: 'SECRET-TODO' },
        { id: 'c2', type: 'dht22', name: 'DHT', x: 300, y: 100, rotation: 90 },
        { id: 'c3', type: 'led', name: 'LED1', x: 200, y: 300, rotation: 0 },
      ],
      nets: [
        { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1', pinId: 'VCC' }, { componentId: 'c2', pinId: 'VCC' }] },
        { id: 'n2', name: 'SDA', connections: [{ componentId: 'c1', pinId: 'GPIO21' }] },
      ],
      wires: [{ from: 'c1', to: 'c2' }], texts: [{ text: 'PRIVATE scribble' }], comments: [{ body: 'private note' }],
    },
  },
  {
    id: 'pub-2', user_id: 'OWNER-SECRET', name: 'Blink badge', description: 'Conference badge with LEDs.',
    mode: 'manual', target_platform: 'arduino', power_source: 'usb', revision: 1,
    created_at: '2026-08-01T00:00:00Z', updated_at: '2026-09-15T00:00:00Z', visibility: 'public',
    design: { components: [{ id: 'c9', type: 'led', name: 'L', x: 0, y: 0, rotation: 0 }], nets: [] },
  },
  {
    id: 'priv-1', user_id: 'OWNER-SECRET', name: 'Secret project', description: 'Not published.',
    mode: 'manual', target_platform: 'generic', power_source: 'usb', revision: 1,
    created_at: '2026-09-01T00:00:00Z', updated_at: '2026-10-02T00:00:00Z', visibility: 'private',
    design: {},
  },
];

const pub = makePublic({ SUPABASE_URL: 'https://stub.supabase.co', SERVICE_KEY: 'service-key' });
const queryThen = (rows) => (url, init) => {
  assert.ok(url.includes('visibility=eq.public'), 'must query only public rows: ' + url);
  assert.equal(init.method, undefined, 'public list is a read (no body)');
  // Honor the PostgREST filter the real query carries.
  return { ok: true, json: async () => rows.filter((r) => r.visibility === 'public') };
};

test('public: lists only visibility=public rows, newest-first, with cards', async () => {
  const f = withFetch(queryThen(ROWS));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects'), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.projects.map((p) => p.id), ['pub-1', 'pub-2']); // priv-1 never in query result
  assert.equal(res.body.total, 2);
  assert.equal(res.body.hasMore, false);
});

test('public: card is privacy-trimmed (no owner id, no notes/texts/wires/comments)', async () => {
  const f = withFetch(queryThen(ROWS));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects'), res);
  f.restore();
  const p1 = res.body.projects[0];
  assert.equal(p1.user_id, undefined);
  const json = JSON.stringify(p1);
  for (const secret of ['OWNER-SECRET', 'SECRET-TODO', 'PRIVATE scribble', 'private note', 'wires']) {
    assert.ok(!json.includes(secret), 'leaked: ' + secret);
  }
  assert.deepEqual(Object.keys(p1.thumb), ['components', 'nets']);
  assert.deepEqual(Object.keys(p1.thumb.components[0]).sort(), ['id', 'rotation', 'type', 'x', 'y']);
  assert.deepEqual(p1.stats, { parts: 3, nets: 2 });
});

test('public: derived tags are conservative and sorted', async () => {
  const f = withFetch(queryThen(ROWS));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects'), res);
  f.restore();
  const [p1, p2] = res.body.projects;
  assert.deepEqual(p1.tags, ['battery', 'climate', 'esp32', 'i2c', 'led', 'sensor', 'wifi']);
  assert.deepEqual(p2.tags, ['arduino', 'led']);
  const popular = res.body.tags.map((t) => t.tag);
  assert.deepEqual(popular.slice(0, 1), ['led'], 'most common first');
  assert.ok(popular.includes('esp32') && popular.includes('arduino'));
});

test('public: q filters name/description/tags case-insensitively', async () => {
  const f = withFetch(queryThen(ROWS));
  let res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { q: 'GREENHOUSE' } }), res);
  assert.deepEqual(res.body.projects.map((p) => p.id), ['pub-1']);
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { q: 'badge' } }), res);
  assert.deepEqual(res.body.projects.map((p) => p.id), ['pub-2']);
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { q: 'nothing-matches-this' } }), res);
  assert.equal(res.body.total, 0);
  assert.deepEqual(res.body.projects, []);
  f.restore();
});

test('public: tags filter is AND semantics and strips invalid input', async () => {
  const f = withFetch(queryThen(ROWS));
  let res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { tags: 'led,sensor' } }), res);
  assert.deepEqual(res.body.projects.map((p) => p.id), ['pub-1'], 'only boards with BOTH tags');
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { tags: 'led' } }), res);
  assert.equal(res.body.total, 2);
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { tags: 'led,inje;<ct>' } }), res);
  assert.equal(res.body.total, 2, 'malformed tags are dropped');
  f.restore();
});

test('public: pagination slices with hasMore; limit is capped', async () => {
  const big = Array.from({ length: 30 }, (_, i) => ({
    ...ROWS[1], id: `p-${i}`, name: `Board ${i}`, updated_at: `2026-09-${String(30 - i).padStart(2, '0')}T00:00:00Z`,
  }));
  const f = withFetch(queryThen(big));
  let res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { limit: '10' } }), res);
  assert.equal(res.body.projects.length, 10);
  assert.equal(res.body.total, 30);
  assert.equal(res.body.hasMore, true);
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { limit: '10', offset: '25' } }), res);
  assert.equal(res.body.projects.length, 5);
  assert.equal(res.body.hasMore, false);
  res = fakeRes();
  await drive(pub.router, fakeReq('/projects', { query: { limit: '999' } }), res);
  assert.equal(res.body.limit, 48, 'capped at MAX_LIMIT');
  f.restore();
});

test('public: supabase error surfaces as ok:false (never an empty 200)', async () => {
  const f = withFetch(() => ({ ok: false, status: 502, json: async () => ({ error: 'down' }) }));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects'), res);
  f.restore();
  assert.notEqual(res.statusCode, 200);
  assert.equal(res.body.ok, false);
});

// ── hardware PATCH visibility (publish toggle) ──────────────────────────────

const hw = hardwareRoutes(async () => 'user-1', { SUPABASE_URL: 'https://stub.supabase.co', SERVICE_KEY: 'service-key' });

test('PATCH /projects/:id — visibility: public round-trips through Supabase', async () => {
  const f = withFetch((url, init) => {
    if (init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      assert.equal(body.visibility, 'public');
      assert.ok(body.updated_at);
      return { ok: true, json: async () => [{ id: 'p1', name: 'B', description: '', mode: 'manual', target_platform: 'esp32', power_source: 'usb', design: {}, revision: 4, visibility: 'public', created_at: 'x', updated_at: 'y' }] };
    }
    return { ok: true, json: async () => [] };
  });
  const res = fakeRes();
  await drive(hw, fakeReq('/projects/p1', { method: 'PATCH', body: { visibility: 'public' } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.project.visibility, 'public');
});

test('PATCH /projects/:id — invalid visibility rejected (400)', async () => {
  const f = withFetch(() => { assert.fail('must not call Supabase on invalid input'); });
  const res = fakeRes();
  await drive(hw, fakeReq('/projects/p1', { method: 'PATCH', body: { visibility: 'friends' } }), res);
  f.restore();
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /visibility/);
});
