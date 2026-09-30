// AI tutor backend (NVIDIA Build API, OpenAI-compatible chat).
// Two modes share one pipeline: per-lab hints and a general companion chat.
// History lives client-side; the server is stateless per request. The API key
// lives in server env only (NVIDIA_API_KEY) and never reaches the client.
//
// Security posture (mirrors the review findings this repo was hardened under):
// - Model output is UNTRUSTED input: FLAG{...} can never leave this module —
//   redactFlags() is a code filter, not a prompt wish. If anything flag-shaped
//   survives redaction, the whole reply is replaced, never trimmed.
// - The assistant has NO tools: no DB, no exec, no browsing. It can only talk.
// - Replies render client-side through sanitizeRichHtml, never raw innerHTML.
// - Authenticated only, per-minute limiter + per-user daily request cap so one
//   user can't burn the shared free-tier budget (per-request serving varies by model).

const LAB_FLAGS = require('./labs');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeKeyedMutex } = require('./locks');

// Process-wide per-user serialization for budget reserve. Without it, two
// concurrent reserves interleave read-then-write and both pass on the same
// remaining budget (same lost-update class as the wallet — see wallet.js).
// Single-process control plane, so an in-memory mutex is correct; it lives at
// module scope (NOT per makeAssistantUsage instance) because routes mint fresh
// instances that must not bypass the serialization.
const usageMutex = makeKeyedMutex();

const NVIDIA_API_URL = (process.env.NVIDIA_API_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || '';
const ASSISTANT_MAX_TOKENS = Number(process.env.ASSISTANT_MAX_TOKENS || 1000);
const DAILY_REQUEST_CAP = Number(process.env.ASSISTANT_DAILY_REQUESTS || 30);
const MAX_HISTORY_MESSAGES = 12; // 6 turns max from the client
const MAX_MESSAGE_CHARS = 1000;
const MAX_HISTORY_CHARS = 4000; // combined history budget
const WRITEUP_CHARS = 6000; // SOLUTION.md context budget for the hint prompt
const LLM_TIMEOUT_MS = 150000; // throttled egress: single attempts take 8-30s, and a
// 3-model chain must fit inside one deadline. The UI (next slice) will show
// progress + retry instead of blocking silently this long.

function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d+);?/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : _; })
    .replace(/&#x([\da-f]+);?/gi, (_, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : _; })
    .replace(/&(colon|lbrace|rbrace|newline|tab);/gi, (m, n) => (
      { colon: ':', lbrace: '{', rbrace: '}', newline: '\n', tab: '\t' }[n.toLowerCase()] || m
    ));
}

// Server-side flag filter. Detects direct AND entity/whitespace-smuggled shapes
// (the browser decodes entities before acting, so `java&#58;`-style tricks that
// beat naive prefix tests are caught here). Fail-closed: anything surviving the
// first pass replaces the ENTIRE reply with a safe nudge.
function redactFlags(text) {
  const norm = (s) => decodeEntities(s).replace(/\s+/g, '');
  let s = String(text ?? '');
  s = s.replace(/flag\s*\{[^}\r\n]{0,300}\}/gi, '[flag redacted]');
  if (/flag\{[^}\r\n]{0,300}\}/i.test(norm(s))) {
    return 'I can\u2019t share flags — but I can keep hinting. What have you tried so far?';
  }
  return s;
}

// Validate + clamp client-supplied history. Throws {status, error} for the route.
function sanitizeHistory(history) {
  if (history === undefined) return [];
  if (!Array.isArray(history)) throw { status: 400, error: 'history must be an array' };
  let msgs = history.slice(-MAX_HISTORY_MESSAGES).map((m) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) throw { status: 400, error: 'history roles must be user|assistant' };
    const content = String(m.content ?? '').slice(0, MAX_MESSAGE_CHARS);
    if (!content.trim()) throw { status: 400, error: 'history messages must be non-empty' };
    return { role: m.role, content };
  });
  // Combined budget: drop oldest turns until the tail fits (small ctx windows).
  let total = msgs.reduce((s, m) => s + m.content.length, 0);
  while (msgs.length > 1 && total > MAX_HISTORY_CHARS) {
    total -= msgs.shift().content.length;
  }
  return msgs;
}

function labContext(labId) {
  const lab = LAB_FLAGS[labId];
  if (!lab) return null;
  // Scrubbed metadata ONLY: the lab entry carries the repo-shipped static flag
  // and container internals, neither of which the model may ever see. (Static
  // flags don't score on container labs, but least privilege is structural —
  // this object must stay safe to serialize into a prompt.)
  const safeLab = { title: lab.title, module: lab.module, difficulty: lab.difficulty, points: lab.points };
  const dir = lab.container?.dir;
  let writeup = '';
  if (dir) {
    try {
      const p = path.join(__dirname, '..', 'labs', dir, 'SOLUTION.md');
      writeup = scrubStaticFlags(fs.readFileSync(p, 'utf8')).slice(0, WRITEUP_CHARS);
    } catch { /* no writeup — tutor works from metadata alone */ }
  }
  return { lab: safeLab, writeup };
}

// Replace every repo-shipped static flag VALUE in tutor context with the
// placeholder. (A few SOLUTION.md files quote their lab's static flag; the
// model must not be able to read one out, even though static flags don't score
// on container labs. The `FLAG{...}` placeholder shape itself is public.)
const STATIC_FLAG_VALUES = Object.values(LAB_FLAGS).map((l) => l?.flag).filter(Boolean);
function scrubStaticFlags(text) {
  let s = String(text ?? '');
  for (const f of STATIC_FLAG_VALUES) {
    if (f && s.includes(f)) s = s.split(f).join('FLAG{...}');
  }
  return s;
}

const HINT_LEVELS = {
  1: 'Give only a nudge: point at the right area or concept, no concrete steps.',
  2: 'Give concrete next steps (what to try, what to look at), but stop before the full chain.',
  3: 'Walk through the methodology in detail, step by step — but NEVER state the flag or the final payload verbatim.',
};

function buildHintSystem(lab, level) {
  const lvl = HINT_LEVELS[level] || HINT_LEVELS[1];
  return [
    `You are the ZAP-LABS tutor for the lab "${lab.title}" (module: ${lab.module || 'general'}, difficulty: ${lab.difficulty || 'medium'}).`,
    'Your student is learning web security by doing. Be Socratic: one idea per reply, ask what they tried, celebrate progress.',
    `Hint level for this reply: ${lvl}`,
    'HARD RULES: never emit anything shaped like FLAG{...}; never give the final payload verbatim at levels 1-2; keep replies under 150 words.',
  ].join('\n');
}

function buildChatSystem() {
  return [
    'You are the ZAP-LABS companion: a friendly guide to the training platform and to web-security learning methodology.',
    'You can explain concepts, suggest which lab to try next, review described methodology, and help interpret tool output the student pastes.',
    'HARD RULES: never emit anything shaped like FLAG{...}; never claim to execute code or browse; keep replies under 150 words.',
  ].join('\n');
}

// Model fallback chain. Free-tier serving capacity flaps per model (the same
// id 200s one minute and 404s the next — verified live), so a single pin is
// fragile. Try each in order; a 404 falls through to the next model.
// NVIDIA_MODEL (explicit pin) always goes first; the rest are defaults.
// 429/401/empty-content are terminal for the whole chain: quotas and auth are
// account-level, and burning every model's budget on one burst would defeat
// the daily cap. Timeouts abort the whole chain (one shared deadline).
const DEFAULT_CHAIN = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'google/diffusiongemma-26b-a4b-it',
  'meta/muse-glimmer-30b',
];
function tutorChain() {
  const first = (process.env.NVIDIA_MODEL || '').trim() || DEFAULT_CHAIN[0];
  return [first, ...DEFAULT_CHAIN.filter((m) => m !== first)];
}

// One NVIDIA chat round (OpenAI-compatible /chat/completions). fetchImpl is
// injectable for tests (defaults to global fetch).
//
// Retry policy: throttled/sandboxed egress intermittently returns non-JSON
// block pages (HTML with 4xx/5xx) INSTEAD of the API response. OpenRouter
// itself always answers JSON, so a non-JSON error body is by definition
// transient middlebox noise — retry once after a short wait. Auth (401/403),
// rate limits (429), and JSON error bodies are authoritative: never retried.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function chatComplete({ system, messages, fetchImpl = fetch, timeoutMs = LLM_TIMEOUT_MS }) {
  if (!NVIDIA_API_KEY) throw Object.assign(new Error('tutor not configured — set NVIDIA_API_KEY'), { status: 503 });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const basePrompt = [
      { role: 'system', content: system },
      ...messages,
    ];
    let lastErr = null;
    modelLoop:
    for (const model of tutorChain()) {
      if (process.env.ASSISTANT_DEBUG === 'true') {
        console.error(`[assistant-debug] POST ${NVIDIA_API_URL}/chat/completions model=${model} keyTail=${String(NVIDIA_API_KEY || '').slice(-8)}`);
      }
      const payload = JSON.stringify({
        model,
        messages: basePrompt,
        temperature: 0.7,
        max_tokens: ASSISTANT_MAX_TOKENS,
        stream: false,
      });
      let r;
      let attempts = 0;
      for (;;) {
        attempts += 1;
        try {
          r = await fetchImpl(`${NVIDIA_API_URL}/chat/completions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              Authorization: `Bearer ${NVIDIA_API_KEY}`,
              'X-Title': 'ZAP-LABS tutor',
              // 'connection: close' defeats keep-alive pool-pinning: sandbox DNS
              // flaps between the true answer and a hijacked block-page IP, and
              // a pooled connection reuses whichever was resolved first —
              // pinning a bad route for the life of the process. A fresh
              // connection per attempt means fresh DNS per attempt, so the
              // chain+retry below roll independent dice, not one bad draw.
              connection: 'close',
            },
            body: payload,
            signal: ctrl.signal,
          });
        } catch (e) {
          if (e.name === 'AbortError') throw e; // real timeout — never blind-retry
          if (attempts === 1) { await sleep(1500); continue; } // transient dial failure
          // Dial/egress failure on a flapping sandbox link: fall through to the
          // next model (fresh DNS + fresh connection = another dice roll) rather
          // than failing terminally. The shared deadline still bounds everything.
          lastErr = Object.assign(new Error(`tutor unreachable via ${model}: ${e.message || e}`), { status: 502 });
          continue modelLoop;
        }
        if (r.ok) break;
        const ct = (typeof r.headers?.get === 'function' ? r.headers.get('content-type') : '') || '';
        const transientBlock = !ct.includes('json');
        if (attempts === 1 && transientBlock && r.status !== 401 && r.status !== 403 && r.status !== 429) {
          await sleep(1500);
          continue;
        }
        break;
      }
      if (r.status === 401 || r.status === 403) {
        throw Object.assign(new Error('tutor auth rejected — check NVIDIA_API_KEY'), { status: 502 });
      }
      if (r.status === 429) {
        throw Object.assign(new Error('tutor rate-limited by upstream'), { status: 502 });
      }
      if (r.status === 404 || r.status === 410) {
        // 404 = not served/entitled for this key; 410 = end-of-life model.
        // Both fall through to the next model in the chain (see loop below).
        let detail = '';
        try { detail = `: ${(await r.clone().text()).slice(0, 120)}`; } catch { /* ignore */ }
        lastErr = Object.assign(new Error(`tutor model not served: ${model}${detail}`), { status: 502 });
        continue; // next model in the chain
      }
      if (!r.ok) {
        let detail = '';
        try { detail = `: ${(await r.clone().text()).slice(0, 120)}`; } catch { /* ignore */ }
        throw Object.assign(new Error(`tutor upstream ${r.status}${detail}`), { status: 502 });
      }
      const body = await r.json();
      const text = body?.choices?.[0]?.message?.content;
      // Name the failure mode in the server log (finish_reason distinguishes a
      // filtered/empty answer from a truncated one); the client stays generic.
      if (typeof text !== 'string' || !text.trim()) {
        throw Object.assign(
          new Error(`tutor empty reply from ${model} (finish=${body?.choices?.[0]?.finish_reason ?? '?'}, usage=${JSON.stringify(body?.usage ?? null)})`),
          { status: 502 },
        );
      }
      return {
        text,
        model,
        promptTokens: Number(body?.usage?.prompt_tokens || 0),
        evalTokens: Number(body?.usage?.completion_tokens || 0),
      };
    }
    throw lastErr || Object.assign(new Error('tutor has no serving model right now'), { status: 502 });
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error('tutor timed out'), { status: 504 });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Split outbound text so a FLAG{...} shape can never straddle an emit boundary:
// everything from a potential flag-start stays in the held-back tail. The tail
// (<= HOLDBACK) is small enough that the final full-text redactFlags() pass is
// authoritative. Pure — unit-tested.
const STREAM_HOLDBACK = 120;
function splitStreamSafe(buf) {
  const cut = buf.length - STREAM_HOLDBACK;
  if (cut <= 0) return ['', buf];
  const m = /f(l(a(g(\{[^}\n]*)?)?)?)?$/i.exec(buf.slice(0, cut));
  const safe = m ? cut - m[0].length : cut;
  return [buf.slice(0, safe), buf.slice(safe)];
}

// Streaming chat round: forwards upstream SSE deltas to onDelta as they arrive,
// holding back the tail so a flag split across chunks can never leak, then
// returns the fully-redacted text. Same model chain, retry, and timeout rules
// as chatComplete. fetchImpl injectable for tests.
async function streamChat({ system, messages, onDelta, fetchImpl = fetch, timeoutMs = LLM_TIMEOUT_MS }) {
  if (!NVIDIA_API_KEY) throw Object.assign(new Error('tutor not configured — set NVIDIA_API_KEY'), { status: 503 });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const basePrompt = [
      { role: 'system', content: system },
      ...messages,
    ];
    let lastErr = null;
    modelLoop:
    for (const model of tutorChain()) {
      if (process.env.ASSISTANT_DEBUG === 'true') {
        console.error(`[assistant-debug] STREAM ${NVIDIA_API_URL}/chat/completions model=${model}`);
      }
      const payload = JSON.stringify({
        model,
        messages: basePrompt,
        temperature: 0.7,
        max_tokens: ASSISTANT_MAX_TOKENS,
        stream: true,
      });
      let r;
      let attempts = 0;
      for (;;) {
        attempts += 1;
        try {
          r = await fetchImpl(`${NVIDIA_API_URL}/chat/completions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              Authorization: `Bearer ${NVIDIA_API_KEY}`,
              'X-Title': 'ZAP-LABS tutor',
              connection: 'close',
            },
            body: payload,
            signal: ctrl.signal,
          });
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          if (attempts === 1) { await sleep(1500); continue; }
          lastErr = Object.assign(new Error(`tutor unreachable via ${model}: ${e.message || e}`), { status: 502 });
          continue modelLoop;
        }
        if (r.ok) break;
        const ct = (typeof r.headers?.get === 'function' ? r.headers.get('content-type') : '') || '';
        const transientBlock = !ct.includes('json') && !ct.includes('event-stream');
        if (attempts === 1 && transientBlock && r.status !== 401 && r.status !== 403 && r.status !== 429) {
          await sleep(1500);
          continue;
        }
        break;
      }
      if (r.status === 401 || r.status === 403) {
        throw Object.assign(new Error('tutor auth rejected — check NVIDIA_API_KEY'), { status: 502 });
      }
      if (r.status === 429) {
        throw Object.assign(new Error('tutor rate-limited by upstream'), { status: 502 });
      }
      if (r.status === 404 || r.status === 410) {
        let detail = '';
        try { detail = `: ${(await r.clone().text()).slice(0, 120)}`; } catch { /* ignore */ }
        lastErr = Object.assign(new Error(`tutor model not served: ${model}${detail}`), { status: 502 });
        continue;
      }
      if (!r.ok) {
        let detail = '';
        try { detail = `: ${(await r.clone().text()).slice(0, 120)}`; } catch { /* ignore */ }
        throw Object.assign(new Error(`tutor upstream ${r.status}${detail}`), { status: 502 });
      }
      // Consume the upstream SSE stream, emitting redacted-safe prefixes.
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let full = '';
      let emitted = 0;
      let promptTokens = 0;
      let evalTokens = 0;
      let streamFailed = false;
      for (;;) {
        if (streamFailed) break; // error frame seen — stop consuming this stream
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const part of parts) {
          const line = part.trim().split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          const payloadText = line.slice(5).trim();
          if (!payloadText || payloadText === '[DONE]') continue;
          let msg;
          try { msg = JSON.parse(payloadText); } catch { continue; }
          // Upstream error INSIDE a 200 stream (e.g. capacity 503): capacity
          // problems are often model-specific, so fall through to the next
          // model; anything else is terminal.
          if (msg?.error) {
            const code = msg.error.code;
            const text = String(msg.error.message || code || 'unknown');
            lastErr = Object.assign(new Error(`tutor upstream error: ${text.slice(0, 120)}`), { status: 502 });
            streamFailed = /overload|capacity|temporarily|busy|unavailable/i.test(text) || code === 503 ? 'fallthrough' : 'terminal';
            break;
          }
          const delta = msg?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            full += delta;
            const [emit] = splitStreamSafe(full.slice(emitted));
            if (emit) {
              emitted += emit.length;
              try { await onDelta(redactFlags(emit)); } catch { /* client gone */ }
            }
          }
          if (msg?.usage) {
            promptTokens = Number(msg.usage.prompt_tokens || promptTokens);
            evalTokens = Number(msg.usage.completion_tokens || evalTokens);
          }
        }
      }
      const text = redactFlags(full);
      if (streamFailed === 'fallthrough') {
        try { await reader.cancel(); } catch { /* ignore */ }
        continue; // next model in the chain
      }
      if (streamFailed) throw lastErr;
      if (!text.trim()) {
        throw Object.assign(new Error(`tutor empty reply from ${model}`), { status: 502 });
      }
      return { text, model, promptTokens, evalTokens };
    }
    throw lastErr || Object.assign(new Error('tutor has no serving model right now'), { status: 502 });
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error('tutor timed out'), { status: 504 });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
// Daily request cap, enforced in Supabase via service role (same pattern as the
// wallet). Reserve-before-call so concurrent requests can't overshoot the cap;
// token counts are recorded after for observability. Throws {status:429} when spent.
function makeAssistantUsage({ SUPABASE_URL, SERVICE_KEY }) {
  const base = `${SUPABASE_URL}/rest/v1`;
  const h = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const today = () => new Date().toISOString().slice(0, 10);

  // Serialized per user (see usageMutex): check-then-increment must be atomic.
  //
  // BUDGET SEMANTICS (explicit): the daily budget is per-ATTEMPT, not
  // per-intent. Every HTTP request that passes validation reserves one unit —
  // including retries of the same send, which is exactly why clients send
  // Idempotency-Keys: same key + same payload replays WITHOUT reserving
  // again (see claimRequest). 30/day absorbs stray duplicates; the key
  // mechanism absorbs systematic ones (retry storms, double SUBMITs).
  async function reserve(userId) {
    return usageMutex(userId, async () => {
      const day = today();
      const q = await fetch(`${base}/assistant_usage?user_id=eq.${userId}&day=eq.${day}&select=requests`, { headers: h });
      if (!q.ok) throw Object.assign(new Error(`usage lookup ${q.status}`), { status: 502 });
      const rows = await q.json();
      const used = Array.isArray(rows) && rows.length ? rows[0].requests : 0;
      if (used >= DAILY_REQUEST_CAP) {
        throw Object.assign(new Error('Daily tutor budget spent — back tomorrow'), { status: 429 });
      }
      if (!rows.length) {
        await fetch(`${base}/assistant_usage`, {
          method: 'POST', headers: { ...h, Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({ user_id: userId, day, requests: 1, tokens: 0 }),
        });
      } else {
        await fetch(`${base}/assistant_usage?user_id=eq.${userId}&day=eq.${day}`, {
          method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' },
          body: JSON.stringify({ requests: used + 1 }),
        });
      }
      return { used, left: DAILY_REQUEST_CAP - used - 1 };
    });
  }

  async function recordTokens(userId, tokens) {
    if (!tokens) return;
    const day = today();
    try {
      // Read-modify-write is fine here: exact token counts are observability, and
      // the REQUEST cap (the binding constraint) is reserved strictly above.
      const q = await fetch(`${base}/assistant_usage?user_id=eq.${userId}&day=eq.${day}&select=tokens`, { headers: h });
      if (!q.ok) return;
      const rows = await q.json();
      const cur = Array.isArray(rows) && rows.length ? rows[0].tokens : 0;
      await fetch(`${base}/assistant_usage?user_id=eq.${userId}&day=eq.${day}`, {
        method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' },
        body: JSON.stringify({ tokens: cur + tokens }),
      });
    } catch { /* observability only — never fail a reply over it */ }
  }

  // Per-day usage analytics: how often each lab/level (or bare chat) gets a
  // successful reply. Approximate under concurrency (read-modify-write), which
  // is fine for content analytics. labId 0 / level 0 = free chat. Best-effort:
  // never fail a reply over observability.
  async function recordStat({ labId = 0, level = 0 } = {}) {
    const day = today();
    try {
      const q = await fetch(`${base}/assistant_stats?day=eq.${day}&lab_id=eq.${labId}&level=eq.${level}&select=count`, { headers: h });
      if (!q.ok) return;
      const rows = await q.json();
      if (Array.isArray(rows) && rows.length) {
        await fetch(`${base}/assistant_stats?day=eq.${day}&lab_id=eq.${labId}&level=eq.${level}`, {
          method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' },
          body: JSON.stringify({ count: rows[0].count + 1 }),
        });
      } else {
        await fetch(`${base}/assistant_stats`, {
          method: 'POST', headers: { ...h, Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({ day, lab_id: labId, level, count: 1 }),
        });
      }
    } catch { /* observability only */ }
  }

  // Idempotency keys (per-send UUIDs from the client, `Idempotency-Key` header).
  // Claimed ATOMICALLY via the PK: INSERT wins, 409-conflict reads the winner.
  // Never check-then-insert — the unique constraint IS the mechanism. Outcomes:
  //   - insert ok      → fresh intent; caller proceeds (reserve, call, complete)
  //   - 409 + same hash + complete → replay stored response (free: no re-reserve)
  //   - 409 + same hash + in_progress → 409 'already processing' (client waits)
  //   - 409 + different hash → 422 (client bug: key reused for another intent)
  // The request hash is computed SERVER-side from the validated payload — never
  // trusted from the client. Retention: rows older than 7 days are swept
  // opportunistically (retry chains last seconds; 7d comfortably outlives them).
  function reqHash(payload) {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }
  async function claimRequest({ key, userId, payload }) {
    const day = today();
    if (Math.random() < 0.05) {
      try {
        const old = new Date(Date.now() - 7 * 86400000).toISOString();
        await fetch(`${base}/assistant_requests?created_at=lt.${encodeURIComponent(old)}`, {
          method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' },
        });
        // Crash orphans (in_progress far beyond any real request lifetime):
        // active requests finish inside the 150s server deadline.
        const stale = new Date(Date.now() - 15 * 60000).toISOString();
        await fetch(`${base}/assistant_requests?status=eq.in_progress&created_at=lt.${encodeURIComponent(stale)}`, {
          method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' },
        });
      } catch { /* best-effort janitor */ }
    }
    const hash = reqHash(payload);
    const ins = await fetch(`${base}/assistant_requests`, {
      method: 'POST', headers: { ...h, Prefer: 'return=representation' },
      body: JSON.stringify({ key, user_id: userId, day, req_hash: hash, status: 'in_progress', response: {} }),
    });
    if (ins.ok) return { fresh: true };
    if (ins.status !== 409) throw Object.assign(new Error(`claim ${ins.status}`), { status: 502 });
    const g = await fetch(`${base}/assistant_requests?key=eq.${encodeURIComponent(key)}&select=req_hash,status,response`, { headers: h });
    if (!g.ok) throw Object.assign(new Error(`claim lookup ${g.status}`), { status: 502 });
    const rows = await g.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) throw Object.assign(new Error('claim lost'), { status: 502 });
    if (row.req_hash !== hash) {
      throw Object.assign(new Error('Idempotency key reused with a different payload'), { status: 422 });
    }
    if (row.status === 'complete') return { fresh: false, replay: row.response || {} };
    throw Object.assign(new Error('Request already processing — retry shortly'), { status: 409 });
  }
  async function completeRequest({ key, response }) {
    if (!key) return; // no idempotency key on this request — nothing to finalize
    try {
      await fetch(`${base}/assistant_requests?key=eq.${encodeURIComponent(key)}`, {
        method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'complete', response }),
      });
    } catch { /* replay degrades to re-execution, never a failure */ }
  }
  // Release a claim so the same key may retry cleanly after any failure.
  // (Budget stays spent — budget is per-attempt by design, see reserve.)
  async function failRequest({ key }) {
    if (!key) return;
    try {
      await fetch(`${base}/assistant_requests?key=eq.${encodeURIComponent(key)}`, {
        method: 'DELETE', headers: { ...h, Prefer: 'return=minimal' },
      });
    } catch { /* best-effort */ }
  }

  return { reserve, recordTokens, recordStat, claimRequest, completeRequest, failRequest, DAILY_REQUEST_CAP };
}

module.exports = {
  redactFlags, sanitizeHistory, labContext, scrubStaticFlags, buildHintSystem, buildChatSystem,
  chatComplete, streamChat, splitStreamSafe, makeAssistantUsage, decodeEntities,
  tutorChain, ASSISTANT_MAX_TOKENS, DAILY_REQUEST_CAP, MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS,
};
