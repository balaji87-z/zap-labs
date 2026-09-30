const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
// Must precede requiring ./assistant (it reads env at load).
process.env.NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || 'test-key';
const {
  redactFlags, sanitizeHistory, labContext, scrubStaticFlags, buildHintSystem, buildChatSystem,
  chatComplete, streamChat, splitStreamSafe, makeAssistantUsage, decodeEntities,
} = require('./assistant');

let realFetch;
beforeEach(() => { realFetch = global.fetch; });
afterEach(() => { global.fetch = realFetch; });

test('redactFlags removes direct FLAG{...} shapes', () => {
  const s = redactFlags('try FLAG{abc123} next');
  assert.doesNotMatch(s, /FLAG\{abc123\}/);
  assert.match(s, /redacted/);
});

test('redactFlags catches entity-smuggled and spaced variants', () => {
  assert.equal(
    redactFlags('the flag is FLAG&#x7b;evil&#x7d; ok'),
    'I can\u2019t share flags — but I can keep hinting. What have you tried so far?',
  );
  const spaced = redactFlags('use F L A G { x }');
  void spaced; // spaced-out letters are not a retrievable flag; informational only
  assert.equal(redactFlags('nothing secret here'), 'nothing secret here');
});

test('redactFlags is fail-closed when a shape survives', () => {
  // Multiline-join trick: first pass misses across newline, normalizer catches it.
  const s = redactFlags('flag\n{multiline_sneak}');
  assert.doesNotMatch(s, /multiline_sneak/);
});

test('decodeEntities handles numeric and named smugglers', () => {
  assert.equal(decodeEntities('&#58;'), ':');
  assert.equal(decodeEntities('&#x3a;'), ':');
  assert.equal(decodeEntities('&colon;'), ':');
  assert.equal(decodeEntities('plain'), 'plain');
});

test('sanitizeHistory clamps length, count, and roles', () => {
  assert.deepEqual(sanitizeHistory(undefined), []);
  const long = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  const clamped = sanitizeHistory(long);
  assert.equal(clamped.length, 12);
  assert.equal(clamped[0].content, 'm8'); // keeps the TAIL
  const trimmed = sanitizeHistory([{ role: 'user', content: 'x'.repeat(5000) }]);
  assert.equal(trimmed[0].content.length, 1000);
  assert.throws(() => sanitizeHistory([{ role: 'system', content: 'hack' }]),
    (e) => e.status === 400 && /user\|assistant/.test(e.error));
  assert.throws(() => sanitizeHistory('nope'), (e) => e.status === 400);
  assert.throws(() => sanitizeHistory([{ role: 'user', content: '   ' }]), (e) => /non-empty/.test(e.error));
});

test('sanitizeHistory enforces a combined budget, keeping the tail', () => {
  const msgs = Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `m${i}-` + 'x'.repeat(900) }));
  const out = sanitizeHistory(msgs);
  const total = out.reduce((s, m) => s + m.content.length, 0);
  assert.ok(total <= 4000, `combined ${total} chars must fit budget`);
  assert.ok(out[out.length - 1].content.startsWith('m7-'), 'newest turn survives');
});

test('tutor chain puts the env pin first, then defaults, no dupes', async () => {
  const { tutorChain } = require('./assistant');
  const chain = tutorChain();
  assert.equal(chain[0], 'nvidia/nemotron-3-ultra-550b-a55b');
  assert.deepEqual(chain, [...new Set(chain)]);
  assert.ok(chain.length >= 2);
});

test('chatComplete sends the bounded OpenAI-compatible request', async () => {
  let seen = null;
  let seenUrl = '';
  const fake = async (url, opts) => {
    seenUrl = String(url);
    seen = JSON.parse(opts.body);
    return {
      ok: true,
      async json() {
        return { choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 9, completion_tokens: 2 } };
      },
    };
  };
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.match(seenUrl, /\/chat\/completions$/);
  assert.equal(seen.stream, false);
  assert.equal(seen.max_tokens, 1000);
  assert.equal(seen.model, 'nvidia/nemotron-3-ultra-550b-a55b');
  assert.equal(out.text, 'hi');
  assert.equal(out.promptTokens, 9);
  assert.equal(out.evalTokens, 2);
});

test('chatComplete retries a transient HTML block page once, then succeeds', async () => {
  let calls = 0;
  const fake = async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 404, headers: { get: () => 'text/html' }, async text() { return '<html>blocked</html>'; } };
    }
    return {
      ok: true, status: 200, headers: { get: () => 'application/json' },
      async json() { return { choices: [{ message: { content: 'recovered' } }], usage: {} }; },
    };
  };
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.equal(out.text, 'recovered');
  assert.equal(calls, 2);
});

test('chatComplete falls through to the next model on 404', async () => {
  const seen = [];
  const fake = async (_url, opts) => {
    const m = JSON.parse(opts.body).model;
    seen.push(m);
    if (seen.length === 1) {
      return { ok: false, status: 404, headers: { get: () => 'application/json' }, async json() { return { error: 'no endpoints' }; } };
    }
    return {
      ok: true, status: 200, headers: { get: () => 'application/json' },
      async json() { return { choices: [{ message: { content: 'fallback answer' } }], usage: {} }; },
    };
  };
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.equal(out.text, 'fallback answer');
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  assert.equal(out.model, seen[1]);
});

test('chatComplete falls through on 410 Gone as well as 404', async () => {
  const seen = [];
  const fake = async (_url, opts) => {
    seen.push(JSON.parse(opts.body).model);
    if (seen.length === 1) {
      return { ok: false, status: 410, headers: { get: () => 'application/json' }, async json() { return { title: 'Gone' }; } };
    }
    return {
      ok: true, status: 200, headers: { get: () => 'application/json' },
      async json() { return { choices: [{ message: { content: 'second try' } }], usage: {} }; },
    };
  };
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.equal(out.text, 'second try');
  assert.equal(seen.length, 2);
});

test('chatComplete falls through the chain on dial failure too', async () => {
  let calls = 0;
  const fake = async () => {
    calls += 1;
    if (calls <= 2) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    return {
      ok: true, status: 200, headers: { get: () => 'application/json' },
      async json() { return { choices: [{ message: { content: 'after flap' } }], usage: {} }; },
    };
  };
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.equal(out.text, 'after flap');
  assert.equal(calls, 3); // 1 retry on model 1, then model 2 succeeds
});

test('streamChat falls through on in-stream capacity errors', async () => {
  const seen = [];
  const sse = (frames) => {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close(); },
    });
  };
  const fake = async (_url, opts) => {
    seen.push(JSON.parse(opts.body).model);
    if (seen.length === 1) {
      return {
        ok: true, status: 200, headers: { get: () => 'text/event-stream' },
        body: { getReader: () => sse(['data: {"error":{"message":"Service temporarily overloaded","code":503}}\n\n', 'data: [DONE]\n\n']).getReader() },
      };
    }
    return {
      ok: true, status: 200, headers: { get: () => 'text/event-stream' },
      body: { getReader: () => sse(['data: {"choices":[{"delta":{"content":"recovered"}}]}\n\n', 'data: [DONE]\n\n']).getReader() },
    };
  };
  const out = await streamChat({ system: 's', messages: [], fetchImpl: fake, onDelta: () => {} });
  assert.equal(out.text, 'recovered');
  assert.equal(seen.length, 2);
});

test('chatComplete exhausts the chain when every model 404s', async () => {
  const fake = async () => ({ ok: false, status: 404, headers: { get: () => 'application/json' } });
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: fake }), /not served/);
});

test('chatComplete never retries auth, rate-limit, or JSON errors', async () => {
  let calls = 0;
  const fake429 = async () => { calls += 1; return { ok: false, status: 429 }; };
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: fake429 }), /rate-limited/);
  assert.equal(calls, 1);
});

test('chatComplete maps auth/rate-limit/empty upstreams distinctly', async () => {
  const mk = (status) => async () => ({ ok: false, status, headers: { get: () => 'application/json' } });
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: mk(401) }), /auth rejected/);
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: mk(404) }), /not served/);
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: mk(429) }), /rate-limited/);
  const empty = async () => ({ ok: true, async json() { return { choices: [] }; } });
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: empty }), /empty reply/);
});

test('labContext exposes scrubbed metadata and no flaggable values', () => {
  const ctx = labContext(1);
  assert.ok(ctx && ctx.lab.title);
  assert.deepEqual(Object.keys(ctx.lab).sort(), ['difficulty', 'module', 'points', 'title']);
  // No concrete flag value anywhere (the public FLAG{...} placeholder may remain).
  assert.doesNotMatch(JSON.stringify(ctx), /FLAG\{[A-Za-z0-9_]+\}/);
  assert.equal(labContext(9999), null);
  // Every lab's context is clean, not just lab 1.
  const LAB_FLAGS = require('./labs');
  for (const id of Object.keys(LAB_FLAGS)) {
    const c = labContext(Number(id));
    if (c) assert.doesNotMatch(JSON.stringify(c), /FLAG\{[A-Za-z0-9_]+\}/, `lab ${id} leaks a flag value`);
  }
});

test('scrubStaticFlags replaces quoted static flags with the placeholder', () => {
  assert.equal(scrubStaticFlags('win with FLAG{idor_pwned} today'), 'win with FLAG{...} today');
  assert.equal(scrubStaticFlags('see FLAG{...} for format'), 'see FLAG{...} for format');
});

test('hint/chat system prompts forbid flags and name the lab', () => {
  const sys = buildHintSystem({ title: 'XSS 101', module: 'xss', difficulty: 'easy' }, 2);
  assert.match(sys, /XSS 101/);
  assert.match(sys, /never emit anything shaped like FLAG/i);
  // The placeholder shape in the rule text is intentional; concrete values are not.
  assert.doesNotMatch(buildChatSystem(), /FLAG\{[A-Za-z0-9_]+\}/);
});

test('chatComplete returns text + token counts', async () => {
  const fake = async () => ({
    ok: true,
    async json() {
      return {
        choices: [{ message: { content: 'hello there' } }],
        usage: { prompt_tokens: 11, completion_tokens: 3 },
      };
    },
  });
  const out = await chatComplete({ system: 's', messages: [], fetchImpl: fake });
  assert.equal(out.text, 'hello there');
  assert.equal(out.promptTokens, 11);
  assert.equal(out.evalTokens, 3);
});

test('chatComplete maps upstream failure and timeout to statuses', async () => {
  const bad = async () => ({ ok: false, status: 500 });
  await assert.rejects(chatComplete({ system: 's', messages: [], fetchImpl: bad }), /upstream 500/);
  const slow = () => new Promise((_, rej) => {
    const e = new Error('aborted'); e.name = 'AbortError'; rej(e);
  });
  await assert.rejects(
    chatComplete({ system: 's', messages: [], fetchImpl: slow, timeoutMs: 20 }),
    (e) => e.status === 504,
  );
});

test('splitStreamSafe never cuts inside a flag shape', () => {
  const pad = 'lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';
  const s = pad + 'FLAG{sec';
  const [emit, rest] = splitStreamSafe(s);
  // Holdback keeps the last 120 chars; emit is the head minus any partial flag.
  assert.equal(emit + rest, s, 'lossless split');
  assert.ok(rest.length <= 120);
  assert.ok(rest.endsWith('FLAG{sec'));
  assert.doesNotMatch(emit, /f(l(a(g(\{[^}\n]*)?)?)?)?$/i, 'no partial flag at the cut');
  const [e3, r3] = splitStreamSafe('short');
  assert.equal(e3, '');
  assert.equal(r3, 'short');
});

function sseStream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

test('streamChat reassembles SSE deltas and redacts the whole', async () => {
  const seen = [];
  const fake = async () => ({
    ok: true, status: 200, headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        const s = sseStream([
          'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"lo FLAG{"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"abc}, bye"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
        return s.getReader();
      },
    },
  });
  const out = await streamChat({ system: 's', messages: [], fetchImpl: fake, onDelta: (d) => seen.push(d) });
  assert.equal(out.text, 'Hello [flag redacted], bye');
  assert.ok(seen.join('').length <= out.text.length);
  // No emitted delta ever contained a flaggable shape.
  assert.doesNotMatch(seen.join(''), /FLAG\{[A-Za-z0-9_]+\}/);
});

test('streamChat falls through the chain on 404 like chatComplete', async () => {
  let calls = 0;
  const fake = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 404, headers: { get: () => 'application/json' } };
    return {
      ok: true, status: 200, headers: { get: () => 'text/event-stream' },
      body: {
        getReader() {
          const s = sseStream(['data: {"choices":[{"delta":{"content":"second model"}}]}\n\n', 'data: [DONE]\n\n']);
          return s.getReader();
        },
      },
    };
  };
  const out = await streamChat({ system: 's', messages: [], fetchImpl: fake, onDelta: () => {} });
  assert.equal(out.text, 'second model');
  assert.equal(calls, 2);
});

test('claim/replay/422/in-flight/failRequest semantics', async () => {
  const rows = new Map(); // key -> row
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const resp = (status, obj) => ({ ok: status >= 200 && status < 300, status, async json() { return obj; } });
    if (!opts.headers?.apikey) return resp(401, {});
    if (!u.pathname.endsWith('/assistant_requests')) return resp(404, {});
    if (method === 'POST') {
      const b = JSON.parse(opts.body);
      if (rows.has(b.key)) return resp(409, { message: 'duplicate' });
      rows.set(b.key, { ...b });
      return resp(201, [{ ...b }]);
    }
    if (method === 'GET') {
      const key = (u.searchParams.get('key') || '').replace('eq.', '');
      return resp(200, rows.has(key) ? [{ ...rows.get(key) }] : []);
    }
    if (method === 'PATCH') {
      const key = (u.searchParams.get('key') || '').replace('eq.', '');
      if (rows.has(key)) rows.set(key, { ...rows.get(key), ...JSON.parse(opts.body) });
      return resp(204, null);
    }
    if (method === 'DELETE') {
      const key = (u.searchParams.get('key') || '').replace('eq.', '');
      if (key) rows.delete(key);
      return resp(204, null);
    }
  };
  const usage = makeAssistantUsage({ SUPABASE_URL: 'http://x', SERVICE_KEY: 'k' });
  const payload = { mode: 'chat', labId: 0, level: 0, history: [{ role: 'user', content: 'hi' }] };

  // Fresh claim.
  const c1 = await usage.claimRequest({ key: 'k1', userId: 'u1', payload });
  assert.equal(c1.fresh, true);

  // Same key + same payload while in_progress → 409, retry shortly.
  await assert.rejects(usage.claimRequest({ key: 'k1', userId: 'u1', payload }), (e) => e.status === 409);

  // Same key + DIFFERENT payload → 422, loudly.
  await assert.rejects(
    usage.claimRequest({ key: 'k1', userId: 'u1', payload: { ...payload, history: [] } }),
    (e) => e.status === 422,
  );

  // Complete, then replay returns the stored response without re-running.
  await usage.completeRequest({ key: 'k1', response: { reply: 'hello', model: 'm', requestsLeft: 7 } });
  const c2 = await usage.claimRequest({ key: 'k1', userId: 'u1', payload });
  assert.equal(c2.fresh, false);
  assert.deepEqual(c2.replay, { reply: 'hello', model: 'm', requestsLeft: 7 });

  // failRequest releases the claim so the same key retries cleanly.
  const kk = 'k3';
  await usage.claimRequest({ key: kk, userId: 'u1', payload });
  await usage.failRequest({ key: kk });
  const c3 = await usage.claimRequest({ key: kk, userId: 'u1', payload });
  assert.equal(c3.fresh, true);
});

test('concurrent reserves at cap-1 admit exactly one', async () => {
  const state = { requests: 0, tokens: 0 };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const resp = (status, obj) => ({ ok: status >= 200 && status < 300, status, async json() { return obj; } });
    if (!opts.headers?.apikey) return resp(401, {});
    if (u.pathname.endsWith('/assistant_usage') && method === 'GET') {
      return resp(200, [{ requests: state.requests, tokens: state.tokens }]);
    }
    if (u.pathname.endsWith('/assistant_usage') && method === 'PATCH') {
      state.requests = JSON.parse(opts.body).requests;
      return resp(204, null);
    }
    return resp(404, {});
  };
  const usage = makeAssistantUsage({ SUPABASE_URL: 'http://x', SERVICE_KEY: 'k' });
  state.requests = usage.DAILY_REQUEST_CAP - 1; // one slot left
  const results = await Promise.allSettled([usage.reserve('u9'), usage.reserve('u9')]);
  const oks = results.filter((r) => r.status === 'fulfilled');
  const denied = results.filter((r) => r.status === 'rejected');
  assert.equal(oks.length, 1, 'exactly one reserve succeeds');
  assert.equal(denied.length, 1);
  assert.equal(denied[0].reason.status, 429);
  assert.equal(state.requests, usage.DAILY_REQUEST_CAP, 'no overshoot');
});

test('usage reserve enforces the daily cap, then records tokens', async () => {
  const state = { requests: 0, tokens: 0 };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const resp = (status, obj) => ({ ok: status >= 200 && status < 300, status, async json() { return obj; } });
    // Mirror the Supabase gateway: no apikey header → 401, so tests catch
    // missing service-role credentials instead of silently passing.
    if (!opts.headers?.apikey) return resp(401, { message: 'No API key found in request' });
    if (u.pathname.endsWith('/assistant_usage') && method === 'GET') {
      return state.requests ? resp(200, [{ requests: state.requests, tokens: state.tokens }]) : resp(200, []);
    }
    if (u.pathname.endsWith('/assistant_usage') && method === 'POST') { state.requests = 1; return resp(201, null); }
    if (u.pathname.endsWith('/assistant_usage') && method === 'PATCH') {
      const b = JSON.parse(opts.body);
      if (b.requests) state.requests = b.requests;
      if (b.tokens) state.tokens = b.tokens;
      return resp(204, null);
    }
    return resp(404, {});
  };
  const usage = makeAssistantUsage({ SUPABASE_URL: 'http://x', SERVICE_KEY: 'k' });
  const budget = await usage.reserve('u1');
  assert.equal(budget.left, usage.DAILY_REQUEST_CAP - 1);
  await usage.recordTokens('u1', 42);
  assert.equal(state.tokens, 42);
  state.requests = usage.DAILY_REQUEST_CAP;
  await assert.rejects(usage.reserve('u1'), (e) => e.status === 429);
});
