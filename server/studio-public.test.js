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

test('public: with no database the gallery is an empty list, and nothing is fetched', async () => {
  for (const cfg of [{}, { SUPABASE_URL: '', SERVICE_KEY: '' }, { SUPABASE_URL: 'https://stub.supabase.co' }, { SERVICE_KEY: 'service-key' }]) {
    const bare = makePublic(cfg);
    const f = withFetch(() => { assert.fail('must not call Supabase when none is configured'); });
    const res = fakeRes();
    await drive(bare.router, fakeReq('/projects', { query: { q: 'led', tags: 'esp32', offset: '5', limit: '999' } }), res);
    f.restore();
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, projects: [], total: 0, offset: 5, limit: 48, hasMore: false, tags: [] });
    assert.equal(res.headers['Cache-Control'], undefined, 'an empty answer from an unconfigured server is not cached');
  }
});

// ── public detail endpoint (P5c viewer) ─────────────────────────────────────

const U1 = '11111111-1111-4111-8111-111111111111';
const U9 = '99999999-9999-4999-8999-999999999999';

test('detail: with no database a board is not found, and a malformed id is still refused', async () => {
  const bare = makePublic({ SUPABASE_URL: '', SERVICE_KEY: '' });
  const f = withFetch(() => { assert.fail('must not call Supabase when none is configured'); });
  const missing = fakeRes();
  await drive(bare.router, fakeReq('/projects/' + U1), missing);
  const bad = fakeRes();
  await drive(bare.router, fakeReq('/projects/not-a-uuid'), bad);
  f.restore();
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.body, { ok: false, error: 'Board not found' });
  assert.equal(bad.statusCode, 400);
});

test('detail: public board returns full viewer design, comments stripped', async () => {
  const f = withFetch((url) => {
    assert.ok(url.includes('id=eq.' + U1) && url.includes('visibility=eq.public'), url);
    return { ok: true, json: async () => [ROWS[0]] };
  });
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects/' + U1), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  const p = res.body.project;
  assert.equal(p.id, 'pub-1');
  assert.equal(p.design.components.length, 3);
  assert.equal(p.design.components[0].type, 'esp32');
  assert.equal(p.design.nets[0].name, 'VCC');
  assert.deepEqual(p.design.nets[0].connections[0], { componentId: 'c1', pinId: 'VCC' });
  const json = JSON.stringify(p);
  // Texts + wires are board content → public in the viewer; notes/comments/
  // owner identity never are.
  for (const secret of ['OWNER-SECRET', 'SECRET-TODO', 'private note']) {
    assert.ok(!json.includes(secret), 'leaked: ' + secret);
  }
  // Board-only payload: comments never serialized.
  assert.equal(p.design.comments, undefined);
  assert.deepEqual(p.tags, ['battery', 'climate', 'esp32', 'i2c', 'led', 'sensor', 'wifi']);
});

test('detail: private or missing board → 404 (no existence oracle)', async () => {
  const f = withFetch(() => ({ ok: true, json: async () => [] }));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects/' + U1), res);
  f.restore();
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.ok, false);
});

test('detail: malformed id → 400 without touching Supabase', async () => {
  const f = withFetch(() => { assert.fail('must not fetch'); });
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects/..%2Fetc'), res);
  f.restore();
  assert.equal(res.statusCode, 400);
});

test('detail: array caps bound hostile designs', async () => {
  const big = {
    ...ROWS[0], id: 'pub-9',
    design: {
      components: Array.from({ length: 500 }, (_, i) => ({ id: `c${i}`, type: 'led', x: i, y: i })),
      nets: Array.from({ length: 500 }, (_, i) => ({ id: `n${i}`, name: `N${i}`, connections: [{ componentId: 'c0', pinId: 'A' }] })),
      wires: Array.from({ length: 500 }, (_, i) => ({ id: `w${i}`, points: Array.from({ length: 900 }, (_, k) => k) })),
      texts: Array.from({ length: 400 }, (_, i) => ({ text: 'x'.repeat(400), x: i, y: i })),
    },
  };
  const f = withFetch(() => ({ ok: true, json: async () => [big] }));
  const res = fakeRes();
  await drive(pub.router, fakeReq('/projects/' + U9), res);
  f.restore();
  const d = res.body.project.design;
  assert.equal(d.components.length, 300);
  assert.equal(d.nets.length, 300);
  assert.equal(d.wires.length, 300);
  assert.equal(d.wires[0].points.length, 400);
  assert.equal(d.texts.length, 200);
  assert.equal(d.texts[0].text.length, 120);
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

// ── design checks, dry run (the agent's verify step) ────────────────────────

const PREVIEW_DESIGN = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1' },
    { id: 'c2', type: 'led', name: 'LED1' },
  ],
  nets: [
    { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c2', pinId: 'Anode' }] },
    { id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c2', pinId: 'Cathode' }] },
  ],
};

test('POST /projects/:id/checks/preview — checks the supplied design, touches no database', async () => {
  const f = withFetch(() => { assert.fail('a dry run must not call Supabase'); });
  const res = fakeRes();
  await drive(hw, fakeReq('/projects/p1/checks/preview', { method: 'POST', body: { design: PREVIEW_DESIGN } }), res);
  f.restore();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  const rows = res.body.validations;
  const led = rows.find((v) => v.category === 'protection');
  assert.ok(led, JSON.stringify(rows));
  assert.match(led.message, /LED on net "DATA" has no series resistor/);
  assert.deepEqual(led.component_ids, ['c2']);
  assert.deepEqual(led.net_ids, ['n1']);
  assert.ok(rows.every((v) => typeof v.id === 'string' && v.id), 'rows carry ids like stored ones');
});

test('POST /projects/:id/checks/preview — refuses a missing or malformed design', async () => {
  const f = withFetch(() => { assert.fail('must not call Supabase on invalid input'); });
  const none = fakeRes();
  await drive(hw, fakeReq('/projects/p1/checks/preview', { method: 'POST', body: {} }), none);
  const bad = fakeRes();
  await drive(hw, fakeReq('/projects/p1/checks/preview', { method: 'POST', body: { design: [1, 2] } }), bad);
  f.restore();
  assert.equal(none.statusCode, 400);
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error, /design must be an object/);
});

test('checks: the LED-resistor rule reads signal nets only — rails are not a drive', () => {
  const rows = hardwareRoutes.computeValidations(PREVIEW_DESIGN);
  const leds = rows.filter((v) => v.category === 'protection');
  assert.equal(leds.length, 1, 'DATA is flagged; the shared GND rail is not');
  // In series, the same LED is clean on every net.
  const fixed = {
    components: [...PREVIEW_DESIGN.components, { id: 'c3', type: 'resistor', name: 'R1' }],
    nets: [
      { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c3', pinId: 'Pin1' }] },
      { id: 'n3', name: 'R1-to-LED1', connections: [{ componentId: 'c3', pinId: 'Pin2' }, { componentId: 'c2', pinId: 'Anode' }] },
      PREVIEW_DESIGN.nets[1],
    ],
  };
  assert.equal(hardwareRoutes.computeValidations(fixed).filter((v) => v.category === 'protection').length, 0);
});
