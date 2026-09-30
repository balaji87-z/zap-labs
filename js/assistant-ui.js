// Floating AI tutor panel (hint companion + general chat). Framework-free DOM.
// Input is the vanilla PromptBar port; the thinking state is the vanilla
// LatticeLoader port. All server safety lives in server/assistant.js + routes.
//
//   - lab-attached hint mode (effort slider Nudge/Guided/Deep dive = levels
//     1-3) and free chat mode; history in memory + localStorage per mode+lab
//     (server re-clamps every request anyway)
//   - streaming replies (SSE) with elapsed timer + retry-with-backoff on
//     transient failures; replies render through mdToHtml (escape-first)
//   - budget display from responses; 429 copy; stop button wired to cancel
//
// Pure helpers (effortToLevel, buildAssistantPayload, shouldRetryAssist,
// assistBackoffMs) are exported for node:test; DOM wiring is browser-only.

import { icon } from './icons.js';
import { mdToHtml } from './markdown.js';
import { createPromptBar } from './prompt-bar.js';
import { createLatticeLoader } from './lattice-loader.js';
// NOTE: supabase.js touches `window` at import time, so it is imported lazily
// inside send() — keeping this module unit-testable in Node.

export const ASSIST_MAX_SEND_HISTORY = 10;
export const ASSIST_RETRIES = 3; // initial try + 2 retries
export const ASSIST_TIMEOUT_MS = 165000; // above the server's 150s deadline
export const ASSIST_STORE_CAP = 20; // persisted messages per thread
export const EFFORT_LEVELS = ['Nudge', 'Guided', 'Deep dive'];

// Effort slider labels -> server hint levels. Pure — unit-tested.
export function effortToLevel(label) {
  const i = EFFORT_LEVELS.indexOf(label);
  return i >= 0 ? i + 1 : 1;
}

// Backoff between attempts (throttled links need real gaps, not hammering).
export function assistBackoffMs(attempt) {
  return [0, 3000, 10000][Math.min(attempt, 2)];
}

// Retryable: upstream 502/504 (provider/egress trouble) or no response at all.
// Never retry auth/budget/validation — those are final.
export function shouldRetryAssist(status, attempt) {
  if (attempt >= ASSIST_RETRIES) return false;
  return status === 0 || status === 502 || status === 504;
}

// Shape the request body; throws {status:400} on bad client input (mirrors server).
export function buildAssistantPayload(mode, { labId, level, history }) {
  const hist = Array.isArray(history) ? history.slice(-ASSIST_MAX_SEND_HISTORY) : [];
  for (const m of hist) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || !String(m.content ?? '').trim()) {
      throw { status: 400, error: 'Bad history' };
    }
  }
  if (mode === 'hint') {
    const id = Number(labId);
    if (!Number.isInteger(id) || id <= 0) throw { status: 400, error: 'Pick a lab first' };
    const lv = [1, 2, 3].includes(Number(level)) ? Number(level) : 1;
    return { url: '/api/assistant/hint', streamUrl: '/api/assistant/stream', body: { mode: 'hint', labId: id, level: lv, history: hist } };
  }
  return { url: '/api/assistant/chat', streamUrl: '/api/assistant/stream', body: { mode: 'chat', history: hist } };
}

const HINT_STARTERS = ['Where do I start?', 'Explain the last step', 'What tool should I use?'];
const CHAT_STARTERS = ['What should I learn next?', 'Explain a concept', 'Review my approach'];

export class AssistantPanel {
  constructor() {
    this.el = null;
    this.bar = null;
    this.loader = null;
    this.mode = 'hint';
    this.labId = null;
    this.level = 1;
    this.histories = new Map(); // key `${mode}:${labId||''}` -> [{role, content}]
    this.budgetLeft = null;
    this.lastModel = '';
    this.busy = false;
    this._abort = null;
    this._launcher = null;
  }

  key() { return `${this.mode}:${this.mode === 'hint' ? (this.labId || '') : ''}`; }
  storeKey() { return `as-hist:v1:${this.key()}`; } // single-browser assumption, noted
  history() { return this.histories.get(this.key()) || []; }

  loadPersisted() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(this.storeKey());
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        this.histories.set(this.key(), arr
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-ASSIST_STORE_CAP));
      }
    } catch { /* corrupt or unavailable storage — start fresh */ }
  }
  persist() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.storeKey(), JSON.stringify(this.history().slice(-ASSIST_STORE_CAP)));
    } catch { /* quota/private mode — memory still works */ }
  }
  pushHistory(role, content) {
    const k = this.key();
    const arr = [...(this.histories.get(k) || []), { role, content }];
    this.histories.set(k, arr.slice(-ASSIST_MAX_SEND_HISTORY));
    this.persist();
  }

  mount() {
    if (document.getElementById('assistantPanel')) return;
    const el = document.createElement('div');
    el.id = 'assistantPanel';
    el.className = 'assistant-panel';
    el.hidden = true;
    el.innerHTML = `
      <div class="fo-drag-handle" data-drag="assistantPanel">
        <span class="fo-title">${icon('zap')} TUTOR</span>
        <span class="fo-lab-name" id="asLabName"></span>
        <span class="fo-spacer"></span>
        <span class="as-model" id="asModel" title="Serving model chain"></span>
        <button class="fo-btn" id="asClear" type="button" title="Clear conversation" aria-label="Clear conversation">⌫</button>
        <button class="fo-btn" id="asClose" type="button" aria-label="Close">✕</button>
      </div>
      <div class="fo-body" id="asBody">
        <div class="as-modes">
          <span class="as-mode-label" id="asModeLabel">Chat</span>
          <span class="fo-spacer"></span>
          <span class="as-budget" id="asBudget" title="Hints left today"></span>
        </div>
        <div class="as-messages" id="asMessages" aria-live="polite"></div>
        <div class="as-prompt" id="asPrompt"></div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;

    this.bar = createPromptBar(el.querySelector('#asPrompt'), {
      placeholder: 'Ask for a nudge…',
      sources: [],
      commands: [],
      models: [],
      efforts: EFFORT_LEVELS,
      defaultEffort: EFFORT_LEVELS[this.level - 1],
      onEffortChange: (label) => { this.level = effortToLevel(label); },
      onSend: (text) => this.send(text),
      onStop: () => this.cancel(),
      theme: { background: 'rgba(255,255,255,0.04)', color: 'var(--text)', menuBackground: 'rgba(20,26,34,1)', sparkColor: '#39ff88' },
      width: 400,
      radius: 14,
      maxRows: 5,
    });

    el.querySelector('#asClear').addEventListener('click', () => this.clearCurrent());
    el.querySelector('#asClose').addEventListener('click', () => this.hide());
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.hidden) this.hide(); });
    this.render();
  }

  bindLauncher(btn, getLabId) {
    this._launcher = btn || null;
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const labId = typeof getLabId === 'function' ? getLabId() : null;
      this.toggle(labId);
    });
  }

  // Entry points decide the mode: the FAQ launcher is always free chat;
  // hints open only from inside a lab (lab modal Tutor button).
  toggle(labId) {
    this.mount();
    if (!this.el.hidden && (labId == null || Number(labId) === this.labId)) { this.hide(); return; }
    if (labId != null) { this.mode = 'hint'; this.labId = Number(labId); }
    else this.mode = 'chat';
    this.show();
  }
  show() {
    this.mount();
    this.el.hidden = false;
    if (this._launcher) this._launcher.setAttribute('aria-expanded', 'true');
    this.loadPersisted();
    this.render();
    this.bar?.focus();
  }
  hide() {
    if (this.el) this.el.hidden = true;
    if (this._launcher) {
      this._launcher.setAttribute('aria-expanded', 'false');
      this._launcher.focus({ preventScroll: true });
    }
    this.cancel();
  }
  // Drop the current thread (memory + storage) and show starters again.
  // No confirm: thread history is ephemeral working context, and the server
  // never stores it.
  clearCurrent() {
    this.cancel();
    this.histories.delete(this.key());
    this.persist();
    this.renderMessages();
  }
  cancel() {
    try { this._abort?.abort(); } catch { /* ignore */ }
    this.busy = false;
    this.bar?.setBusy(false);
    this.loader?.destroy();
    this.loader = null;
    this.el?.querySelector('#asThinking')?.remove();
  }

  setBudget(n) {
    if (typeof n === 'number') {
      this.budgetLeft = n;
      const b = this.el?.querySelector('#asBudget');
      if (b) b.textContent = `${n} left`;
      const dot = document.getElementById('assistantLauncherDot');
      if (dot) dot.hidden = n > 5;
    }
  }
  setModel(name) {
    if (!name) return;
    this.lastModel = name;
    const m = this.el?.querySelector('#asModel');
    if (m) { m.textContent = String(name).split('/').pop(); m.title = `Serving model: ${name}`; }
  }

  render() {
    if (!this.el) return;
    const modeLabel = this.el.querySelector('#asModeLabel');
    if (modeLabel) modeLabel.textContent = this.mode === 'hint' ? 'Hint' : 'Chat';
    const name = this.el.querySelector('#asLabName');
    name.textContent = this.mode === 'hint' && this.labId ? `LAB ${this.labId}` : '';
    this.bar?.setEffortLabel?.(EFFORT_LEVELS[this.level - 1]);
    this.renderMessages();
  }

  starters() { return this.mode === 'hint' ? HINT_STARTERS : CHAT_STARTERS; }

  renderMessages() {
    const box = this.el?.querySelector('#asMessages');
    if (!box) return;
    const hist = this.history();
    if (!hist.length) {
      box.innerHTML = `
        <div class="as-empty">Stuck? Ask for a nudge — never the answer, always the next step.</div>
        <div class="as-starters">${this.starters().map((s) => `<button type="button" class="as-starter" data-q="${escapeAttr(s)}">${escapeHtml(s)}</button>`).join('')}</div>`;
      box.querySelectorAll('.as-starter').forEach((b) => {
        b.addEventListener('click', () => this.send(b.dataset.q));
      });
    } else {
      box.innerHTML = hist.map((m) => `<div class="as-msg ${m.role}">${mdToHtml(m.content)}</div>`).join('');
    }
    box.scrollTop = box.scrollHeight;
  }

  thinkingRow() {
    const box = this.el.querySelector('#asMessages');
    box.querySelector('#asThinking')?.remove();
    const row = document.createElement('div');
    row.className = 'as-msg assistant';
    row.id = 'asThinking';
    box.appendChild(row);
    box.scrollTop = box.scrollHeight;
    this.loader?.destroy();
    this.loader = createLatticeLoader(row, { label: 'Thinking', glow: true, glowColor: '#39ff88', color: '#39ff88' });
  }
  clearThinking(status) {
    try { this.loader?.setStatus(status || 'done'); } catch { /* ignore */ }
    const row = this.el?.querySelector('#asThinking');
    if (row && status && status !== 'working') {
      setTimeout(() => row.remove(), status === 'done' ? 450 : 900);
    } else row?.remove();
    if (!status || status === 'working') { this.loader?.destroy(); this.loader = null; }
    else this.loader = null;
  }

  async send(text) {
    const draft = String(text ?? '').trim();
    if (this.busy || !draft) return;
    // One UUID per SEND (not per attempt): retries and the JSON fallback reuse
    // it, so the server replays instead of double-spending. A new send (even
    // identical text) mints a new key — distinct user intents stay distinct.
    // Double-clicks can't double-spend anyway: busy blocks re-entry above.
    const idemKey = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `k-${Date.now().toString(36)}-${Math.floor(Math.random() * 2 ** 32).toString(36)}`;
    let route;
    try {
      route = buildAssistantPayload(this.mode, { labId: this.labId, level: this.level, history: this.history() });
    } catch (e) {
      this.pushHistory('assistant', e.error || 'Pick a lab first — open the tutor from a lab modal for hints.');
      this.renderMessages();
      return;
    }
    this.pushHistory('user', draft);
    this.renderMessages();
    this.busy = true;
    this.bar?.setBusy(true);
    this.thinkingRow();
    this._abort = new AbortController();

    let attempt = 0;
    let lastError = '';
    while (attempt < ASSIST_RETRIES) {
      try {
        const { supabase } = await import('./supabase.js');
        const { data: { session } } = await supabase.auth.getSession();
        const reply = await this.streamReply(route, session?.access_token || '', draft, idemKey);
        this.clearThinking('done');
        this.pushHistory('assistant', reply.text);
        this.setBudget(reply.requestsLeft);
        this.setModel(reply.model);
        this.renderMessages();
        this.busy = false;
        this.bar?.setBusy(false);
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return; // cancelled/closed — stay silent
        const status = typeof e?.status === 'number' ? e.status : 0;
        if (status === 401) return this.fail('Session expired — sign in again and retry.');
        if (status === 429) return this.fail('Daily tutor budget spent — back tomorrow.');
        if (!shouldRetryAssist(status, attempt)) {
          return this.fail(e?.error || friendlyAssistError(status, e?.data));
        }
        lastError = e?.error || 'Tutor is busy.';
      }
      attempt += 1;
      if (attempt < ASSIST_RETRIES) {
        await new Promise((r) => setTimeout(r, assistBackoffMs(attempt)));
      }
    }
    // SSE never yielded data (proxies may buffer event streams despite
    // no-transform): fall back to the plain JSON endpoint once. Costs a second
    // budget reserve — acceptable for a rare path, and still rate-limited.
    if (route.url) {
      try {
        const { supabase } = await import('./supabase.js');
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(route.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}`, 'Idempotency-Key': idemKey },
          body: JSON.stringify({ ...route.body, history: [...route.body.history, { role: 'user', content: text }] }),
          signal: AbortSignal.timeout(ASSIST_TIMEOUT_MS),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          this.clearThinking('done');
          this.pushHistory('assistant', String(data.reply || '…'));
          this.setBudget(data.requestsLeft);
          this.setModel(data.model);
          this.renderMessages();
          this.busy = false;
          this.bar?.setBusy(false);
          return;
        }
      } catch { /* fall through to the failure message */ }
    }
    return this.fail(`${lastError} Still stuck? Try again in a minute.`);
  }

  // Streaming POST: renders deltas live, final authoritative text on done.
  // Throws {status} like the server contract (401/429/400) or Error('...') .
  // key is the per-send idempotency UUID, shared by retries + JSON fallback.
  async streamReply(route, token, text, key) {
    const res = await fetch(route.streamUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}`, ...(key ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify({ ...route.body, history: [...route.body.history, { role: 'user', content: text }] }),
      signal: AbortSignal.timeout(ASSIST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) throw { status: 401 };
      if (res.status === 429) throw { status: 429 };
      throw { status: res.status, error: friendlyAssistError(res.status, data), data };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let shown = '';
    const box = this.el.querySelector('#asMessages');
    const live = document.createElement('div');
    live.className = 'as-msg assistant as-live';
    const think = this.el.querySelector('#asThinking');
    think?.after(live);
    const renderLive = () => {
      live.innerHTML = mdToHtml(shown || '…');
      box.scrollTop = box.scrollHeight;
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const line = part.trim().split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let msg;
        try { msg = JSON.parse(payload); } catch { continue; }
        // A server error frame carries the specific cause (upstream failure
        // after streaming started). Surface it directly: status -1 skips the
        // retry loop (retrying a dead stream rarely helps) and fail() shows it.
        if (msg && typeof msg.error === 'string' && msg.error) {
          throw { status: -1, error: msg.error };
        }
        if (typeof msg.delta === 'string' && msg.delta) {
          shown += msg.delta;
          renderLive();
        }
        if (msg.done) {
          live.remove();
          return { text: String(msg.reply || shown), model: msg.model || '', requestsLeft: msg.requestsLeft };
        }
      }
    }
    live.remove();
    throw { status: 0, error: 'Tutor unreachable — check your connection.' };
  }

  fail(msg) {
    this.clearThinking('error');
    this.pushHistory('assistant', msg);
    this.renderMessages();
    this.busy = false;
    this.bar?.setBusy(false);
  }
}

function friendlyAssistError(status, data) {
  if (status === 404) return 'Unknown lab — reopen the tutor from a lab.';
  if (status === 503) return 'Tutor is not configured right now.';
  if (data?.error && typeof data.error === 'string' && data.error.length < 120) return data.error;
  return 'Tutor is busy.';
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeAttr(s) { return escapeHtml(s); }
