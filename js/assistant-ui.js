// Floating AI tutor panel (hint companion + general chat). Framework-free DOM,
// matching the floating-overlay conventions in deck.js. All server safety lives
// in server/assistant.js + the routes; this file owns UX only:
//   - lab-attached hint mode (levels 1-3) and free chat mode, history kept in
//     memory per mode+lab (server re-clamps every request anyway)
//   - thinking state with elapsed timer, exponential-backoff retry across
//     flaky egress (502/504/network, 3 attempts), budget display + 429 copy
//   - replies rendered through mdToHtml (escapes first — model output is
//     untrusted input, same rule as notes)
//
// Pure helpers (buildAssistantPayload, shouldRetryAssist, assistBackoffMs) are
// exported for node:test; DOM wiring is browser-only.

import { icon } from './icons.js';
import { mdToHtml } from './markdown.js';
// NOTE: supabase.js touches `window` at import time, so it is imported lazily
// inside send() — keeping this module (and its pure helpers) unit-testable in
// Node. Same reason markdown.js guards its DOM use.

export const ASSIST_MAX_SEND_HISTORY = 10;
export const ASSIST_RETRIES = 3; // initial try + 2 retries
export const ASSIST_TIMEOUT_MS = 165000; // above the server's 150s deadline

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
    return { url: '/api/assistant/hint', body: { labId: id, level: lv, history: hist } };
  }
  return { url: '/api/assistant/chat', body: { history: hist } };
}

const THINKING_TEXT = ['thinking', 'consulting the writeup', 'drafting a nudge'];

export class AssistantPanel {
  constructor() {
    this.el = null;
    this.mode = 'hint';
    this.labId = null;
    this.level = 1;
    this.histories = new Map(); // key `${mode}:${labId||''}` -> [{role, content}]
    this.budgetLeft = null;
    this.busy = false;
    this._abort = null;
    this._thinkTimer = null;
    this._thinkStart = 0;
  }

  key() { return `${this.mode}:${this.mode === 'hint' ? (this.labId || '') : ''}`; }
  history() { return this.histories.get(this.key()) || []; }
  pushHistory(role, content) {
    const k = this.key();
    const arr = [...(this.histories.get(k) || []), { role, content }];
    this.histories.set(k, arr.slice(-ASSIST_MAX_SEND_HISTORY));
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
        <button class="fo-btn" id="asMinimize" type="button" aria-label="Minimize">—</button>
        <button class="fo-btn" id="asClose" type="button" aria-label="Close">✕</button>
      </div>
      <div class="fo-body" id="asBody">
        <div class="as-modes" role="tablist" aria-label="Tutor mode">
          <button type="button" class="as-mode active" data-mode="hint" role="tab" aria-selected="true">Hint</button>
          <button type="button" class="as-mode" data-mode="chat" role="tab" aria-selected="false">Chat</button>
          <span class="fo-spacer"></span>
          <span class="as-budget" id="asBudget" title="Hints left today"></span>
        </div>
        <div class="as-levels" id="asLevels">
          <span class="as-levels-label">Nudge level</span>
          <button type="button" class="as-level active" data-level="1">1</button>
          <button type="button" class="as-level" data-level="2">2</button>
          <button type="button" class="as-level" data-level="3">3</button>
        </div>
        <div class="as-messages" id="asMessages" aria-live="polite"></div>
        <form class="as-input-row" id="asForm">
          <input id="asInput" class="hud-input" type="text" placeholder="Ask for a nudge…" autocomplete="off" maxlength="1000" aria-label="Message the tutor">
          <button class="hud-btn accent" id="asSend" type="submit">Send</button>
        </form>
      </div>`;
    document.body.appendChild(el);
    this.el = el;

    el.querySelector('#asMinimize').addEventListener('click', () => {
      const body = el.querySelector('#asBody');
      body.hidden = !body.hidden;
    });
    el.querySelector('#asClose').addEventListener('click', () => this.hide());
    el.querySelectorAll('.as-mode').forEach((b) => b.addEventListener('click', () => this.setMode(b.dataset.mode)));
    el.querySelectorAll('.as-level').forEach((b) => b.addEventListener('click', () => this.setLevel(Number(b.dataset.level))));
    el.querySelector('#asForm').addEventListener('submit', (e) => { e.preventDefault(); this.send(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.hidden) this.hide(); });
    this.render();
  }

  toggle(labId) {
    this.mount();
    if (!this.el.hidden && labId != null && Number(labId) === this.labId) { this.hide(); return; }
    if (labId != null) { this.mode = 'hint'; this.labId = Number(labId); }
    this.show();
  }
  show() { this.mount(); this.el.hidden = false; this.render(); this.el.querySelector('#asInput')?.focus({ preventScroll: true }); }
  hide() { if (this.el) this.el.hidden = true; this.cancel(); }

  setMode(mode) {
    if (mode !== 'hint' && mode !== 'chat') return;
    this.mode = mode;
    this.render();
  }
  setLevel(level) {
    if (![1, 2, 3].includes(level)) return;
    this.level = level;
    this.render();
  }
  cancel() {
    try { this._abort?.abort(); } catch { /* ignore */ }
    this.busy = false;
    clearInterval(this._thinkTimer);
    this._thinkTimer = null;
  }

  setBudget(n) {
    if (typeof n === 'number') {
      this.budgetLeft = n;
      const b = this.el?.querySelector('#asBudget');
      if (b) b.textContent = `${n} left`;
    }
  }

  render() {
    if (!this.el) return;
    this.el.querySelectorAll('.as-mode').forEach((b) => {
      const on = b.dataset.mode === this.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    this.el.querySelectorAll('.as-level').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.level) === this.level);
    });
    this.el.querySelector('#asLevels').hidden = this.mode !== 'hint';
    const name = this.el.querySelector('#asLabName');
    name.textContent = this.mode === 'hint' && this.labId ? `LAB ${this.labId}` : '';
    const input = this.el.querySelector('#asInput');
    input.placeholder = this.mode === 'hint'
      ? (this.labId ? `Ask for a nudge on lab ${this.labId}…` : 'Open from a lab for hints…')
      : 'Ask anything…';
    this.renderMessages();
  }

  renderMessages() {
    const box = this.el?.querySelector('#asMessages');
    if (!box) return;
    const hist = this.history();
    box.innerHTML = hist.length
      ? hist.map((m) => `<div class="as-msg ${m.role}">${mdToHtml(m.content)}</div>`).join('')
      : `<div class="as-empty">Stuck? Ask for a level-1 nudge — never the answer, always the next step.</div>`;
    box.scrollTop = box.scrollHeight;
  }

  thinkingRow() {
    const box = this.el.querySelector('#asMessages');
    const row = document.createElement('div');
    row.className = 'as-msg assistant thinking';
    row.id = 'asThinking';
    box.appendChild(row);
    box.scrollTop = box.scrollHeight;
    this._thinkStart = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - this._thinkStart) / 1000);
      const label = THINKING_TEXT[Math.min(Math.floor(s / 12), THINKING_TEXT.length - 1)];
      row.innerHTML = `<span class="as-dots" aria-hidden="true"></span> ${label}… ${s}s`;
    };
    tick();
    clearInterval(this._thinkTimer);
    this._thinkTimer = setInterval(tick, 1000);
  }
  clearThinking() {
    clearInterval(this._thinkTimer);
    this._thinkTimer = null;
    this.el?.querySelector('#asThinking')?.remove();
  }

  async send() {
    if (this.busy) return;
    const input = this.el.querySelector('#asInput');
    const text = input.value.trim();
    if (!text) return;
    let route;
    try {
      route = buildAssistantPayload(this.mode, { labId: this.labId, level: this.level, history: this.history() });
    } catch (e) {
      this.pushHistory('assistant', e.error || 'Pick a lab first — open the tutor from a lab modal for hints.');
      this.renderMessages();
      return;
    }
    this.pushHistory('user', text);
    input.value = '';
    this.renderMessages();
    this.busy = true;
    this.thinkingRow();
    this._abort = new AbortController();

    let attempt = 0;
    let lastError = '';
    const { supabase } = await import('./supabase.js');
    while (attempt < ASSIST_RETRIES) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(route.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
          body: JSON.stringify({ ...route.body, history: [...route.body.history, { role: 'user', content: text }] }),
          signal: this._abort.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          this.clearThinking();
          this.pushHistory('assistant', String(data.reply || '…'));
          this.setBudget(data.requestsLeft);
          this.renderMessages();
          this.busy = false;
          return;
        }
        if (res.status === 401) return this.fail('Session expired — sign in again and retry.');
        if (res.status === 429) return this.fail('Daily tutor budget spent — back tomorrow.');
        if (!shouldRetryAssist(res.status, attempt)) return this.fail(friendlyAssistError(res.status, data));
        lastError = friendlyAssistError(res.status, data);
      } catch (e) {
        if (e?.name === 'AbortError') return; // cancelled/closed — stay silent
        if (!shouldRetryAssist(0, attempt)) return this.fail('Tutor unreachable — check your connection.');
        lastError = 'Tutor unreachable — check your connection.';
      }
      attempt += 1;
      if (attempt < ASSIST_RETRIES) {
        const row = this.el?.querySelector('#asThinking');
        if (row) row.innerHTML += ` <span class="as-retry">retrying…</span>`;
        await new Promise((r) => setTimeout(r, assistBackoffMs(attempt)));
      }
    }
    return this.fail(`${lastError} Still stuck? Try again in a minute.`);
  }

  fail(msg) {
    this.clearThinking();
    this.pushHistory('assistant', msg);
    this.renderMessages();
    this.busy = false;
  }
}

function friendlyAssistError(status, data) {
  if (status === 404) return 'Unknown lab — reopen the tutor from a lab.';
  if (status === 503) return 'Tutor is not configured right now.';
  if (data?.error && typeof data.error === 'string' && data.error.length < 120) return data.error;
  return 'Tutor is busy.';
}
