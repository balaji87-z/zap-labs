// Vanilla port of React Bits' PromptBar (no React, no motion/hugeicons deps).
// Framework-free DOM + CSS transitions + canvas, same interaction contract:
// textarea autogrow, @//model/effort menus, send/stop morph, typing sparks.
// Props map 1:1 where meaningful; attach/dictate/sources/commands are supported
// but UNUSED by the tutor (no upload/transcription backend) — pass empty lists.
//
//   const bar = createPromptBar(el, {
//     placeholder, efforts: ['Nudge','Guided','Deep dive'], defaultEffort: 'Nudge',
//     onEffortChange: (label) => ..., onSend: (text, { effort }) => ...,
//     onStop: () => ..., theme: { background, color, menuBackground, sparkColor },
//     width, radius, maxRows,
//   });
//   bar.setBusy(true/false); bar.setText(t); bar.focus(); bar.destroy();

const ARROW_UP = [12, 4.5, 18.5, 11, 14.25, 11, 14.25, 19.5, 9.75, 19.5, 9.75, 11, 5.5, 11];
const SQUARE = [12, 6, 18, 6, 18, 12, 18, 18, 6, 18, 6, 12, 6, 6];
const LINE = 22;
const EDGE = 11;

const mix = (a, b, t) => a + (b - a) * t;
const pathAt = (a, b, t) => {
  let d = '';
  for (let i = 0; i < a.length; i += 2) {
    d += `${i ? 'L' : 'M'}${mix(a[i], b[i], t).toFixed(2)} ${mix(a[i + 1], b[i + 1], t).toFixed(2)}`;
  }
  return `${d}Z`;
};

// Trailing @token or /token in the draft (menu trigger). Pure — unit-tested.
export function parseToken(draft) {
  const m = /(^|\s)([@/])([\w-]*)$/.exec(draft);
  if (!m) return null;
  return { kind: m[2] === '@' ? 'at' : 'slash', query: m[3].toLowerCase(), start: m.index + m[1].length };
}

const SVG_OPEN = '<svg class="pb-icon" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const PLUS_SVG = `${SVG_OPEN}<path d="M12 5v14M5 12h14"/></svg>`;
const ARROW_DOWN_SVG = `${SVG_OPEN}<path d="m6 9 6 6 6-6"/></svg>`;
const SPARK_SVG = `${SVG_OPEN}<path d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z"/></svg>`;
const HELP_SVG = `${SVG_OPEN}<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.7-2.4 2-2.4 3.3"/><path d="M12 17h.01"/></svg>`;

export function createPromptBar(mount, opts = {}) {
  const {
    placeholder = 'Ask anything',
    sources = [],
    commands = [],
    models = [],
    defaultModel = '',
    efforts = [],
    defaultEffort = '',
    busy: busyProp = false,
    onDictate,
    theme = {},
    width = 400,
    radius = 16,
    maxRows = 5,
    morphDuration = 240,
    squash = 0.12,
    tilt = 8,
    pressScale = 0.96,
  } = opts;

  const st = {
    draft: '',
    attachments: [],
    modelKey: defaultModel,
    plusOpen: false,
    modelOpen: false,
    effortOpen: false,
    effortIndex: (() => {
      const i = efforts.indexOf(defaultEffort);
      return i >= 0 ? i : Math.max(0, Math.floor((efforts.length - 1) / 2));
    })(),
    dismissed: false,
    active: 0,
    listening: false,
    pressed: false,
    busy: busyProp,
    energy: 0,
    strokes: 0,
    dictSeq: 0,
  };
  const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const root = document.createElement('div');
  root.className = 'prompt-bar';
  root.style.setProperty('--pb-bg', theme.background || '#27272a');
  root.style.setProperty('--pb-ink', theme.color || '#f5f5f5');
  root.style.setProperty('--pb-menu', theme.menuBackground || '#323236');
  root.style.setProperty('--pb-spark', theme.sparkColor || '#b39dff');
  root.style.setProperty('--pb-w', `${width}px`);
  root.style.setProperty('--pb-radius', `${radius}px`);
  root.style.setProperty('--pb-press', pressScale);
  mount.appendChild(root);

  const model = () => st.models?.find((m) => m.key === st.modelKey) ?? st.models?.[0];
  st.models = models;
  const level = () => efforts[st.effortIndex] ?? '';
  const maxed = () => efforts.length > 1 && st.effortIndex === efforts.length - 1;

  function token() {
    if (st.dismissed) return null;
    return parseToken(st.draft);
  }
  function openKind() {
    if (st.plusOpen) return 'at';
    const t = token();
    if (t) return t.kind;
    if (st.modelOpen) return 'model';
    if (st.effortOpen) return 'effort';
    return null;
  }
  function menuList() {
    const open = openKind();
    const q = st.plusOpen ? '' : (token()?.query ?? '');
    if (open === 'at') return sources.filter((s) => s.name.toLowerCase().includes(q));
    if (open === 'slash') {
      return commands.filter((c) => c.name.replace(/^\//, '').toLowerCase().startsWith(q));
    }
    if (open === 'model') return models;
    return [];
  }

  // ---- DOM ----
  root.innerHTML = `
    <div class="prompt-bar__menu" hidden>
      <div class="prompt-bar__effort" hidden>
        <div class="prompt-bar__effort-head">
          <span class="prompt-bar__effort-title">Effort</span>
          <span class="prompt-bar__effort-level"></span>
          <span class="prompt-bar__effort-help" title="Higher effort thinks longer before answering">${HELP_SVG}</span>
        </div>
        <div class="prompt-bar__effort-ends"><span>Faster</span><span>Smarter</span></div>
        <div class="prompt-bar__effort-track" role="slider" tabindex="0" aria-label="Effort">
          <span class="prompt-bar__effort-fill"></span>
        </div>
      </div>
      <div class="prompt-bar__rows" role="listbox"></div>
    </div>
    <div class="prompt-bar__field">
      <canvas class="prompt-bar__sparks" aria-hidden="true"></canvas>
      <textarea class="prompt-bar__input" rows="1" aria-label="Prompt"></textarea>
      <div class="prompt-bar__bar">
        <button type="button" class="prompt-bar__tool pb-plus" aria-label="Add files and sources" aria-expanded="false">${PLUS_SVG}</button>
        <button type="button" class="prompt-bar__pick pb-model" aria-label="Choose model" hidden></button>
        <button type="button" class="prompt-bar__pick pb-effort" aria-label="Choose effort" hidden></button>
        <span class="prompt-bar__spacer"></span>
        <button type="button" class="prompt-bar__tool pb-mic" aria-label="Dictate" hidden></button>
        <button type="button" class="prompt-bar__send" aria-label="Send" disabled>
          <svg class="prompt-bar__glyph" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="${pathAt(ARROW_UP, SQUARE, 0)}"></path></svg>
        </button>
      </div>
    </div>`;

  const menuEl = root.querySelector('.prompt-bar__menu');
  const rowsEl = root.querySelector('.prompt-bar__rows');
  const effortEl = root.querySelector('.prompt-bar__effort');
  const fieldEl = root.querySelector('.prompt-bar__field');
  const inputEl = root.querySelector('.prompt-bar__input');
  const sendBtn = root.querySelector('.prompt-bar__send');
  const sendPath = sendBtn.querySelector('path');
  const plusBtn = root.querySelector('.pb-plus');
  const modelBtn = root.querySelector('.pb-model');
  const effortBtn = root.querySelector('.pb-effort');
  const micBtn = root.querySelector('.pb-mic');
  const sparkCanvas = root.querySelector('.prompt-bar__sparks');
  inputEl.placeholder = placeholder;

  // ---- send glyph morph (rAF tween; instant under reduced motion) ----
  let morphRaf = 0;
  let morphT = st.busy ? 1 : 0;
  function paintGlyph(t) {
    sendPath.setAttribute('d', pathAt(ARROW_UP, SQUARE, t));
    const goo = Math.sin(t * Math.PI);
    sendBtn.querySelector('.prompt-bar__glyph').style.transform =
      goo && !reduceMotion() ? `rotate(${(st.busy ? 1 : -1) * tilt * goo}deg) scale(${1 - squash * goo}, ${1 / (1 - squash * goo)})` : '';
  }
  function morphTo(target) {
    cancelAnimationFrame(morphRaf);
    if (reduceMotion()) { morphT = target; paintGlyph(target); return; }
    const from = morphT;
    const start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / morphDuration);
      morphT = from + (target - from) * (k < 0.5 ? 4 * k * k * k : 1 - ((-2 * k + 2) ** 3) / 2);
      paintGlyph(morphT);
      if (k < 1) morphRaf = requestAnimationFrame(step);
    };
    morphRaf = requestAnimationFrame(step);
  }
  paintGlyph(morphT);

  // ---- sparks (typing energy at max effort) ----
  let sparkRaf = 0;
  function sparks(on) {
    cancelAnimationFrame(sparkRaf);
    const ctx = sparkCanvas.getContext('2d');
    if (!on || !ctx || reduceMotion()) { ctx?.clearRect(0, 0, sparkCanvas.width, sparkCanvas.height); return; }
    const sparkColor = getComputedStyle(root).getPropertyValue('--pb-spark').trim() || '#b39dff';
    let w = 0; let h = 0; let last = performance.now(); let due = 0; let speed = 1; let pulse = 0;
    const parts = [];
    const resize = () => {
      const rect = sparkCanvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width; h = rect.height;
      sparkCanvas.width = Math.round(w * dpr);
      sparkCanvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const spawn = (burst) => {
      parts.push({
        x: Math.random() * w, y: burst ? h * (0.2 + Math.random() * 0.8) : h + 3,
        r: 0.9 + Math.random() * 1.1, vy: -(7 + Math.random() * 9),
        sway: (Math.random() - 0.5) * 10, phase: Math.random() * Math.PI * 2,
        life: burst ? Math.random() * 1.2 : 0, span: 2.4 + Math.random() * 2.4,
      });
    };
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      st.energy *= Math.exp(-dt / 0.8);
      pulse *= Math.exp(-dt / 0.16);
      if (st.strokes > 0) { st.strokes = 0; pulse = 1; }
      const energy = st.energy;
      speed += (1 + energy * 6 - speed) * (1 - Math.exp(-dt / 0.15));
      due += dt;
      while (due > 0.14) { due -= 0.14; if (parts.length < 30) spawn(false); }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = sparkColor;
      ctx.shadowColor = sparkColor;
      ctx.shadowBlur = 6 + energy * 10 + pulse * 6;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life += dt;
        if (p.life > p.span) { parts.splice(i, 1); continue; }
        const k = p.life / p.span;
        const twinkle = 0.7 + 0.3 * Math.sin((now / 160) * (1 + energy) + p.phase);
        p.y += p.vy * dt * speed;
        if (p.y < -4) { p.y = h + 3; p.x = Math.random() * w; }
        const edge = Math.min(1, Math.max(0, p.y / 14), Math.max(0, (h - p.y) / 14));
        ctx.globalAlpha = Math.min(1, Math.sin(k * Math.PI) * (0.9 + energy * 0.25) * twinkle) * edge;
        ctx.beginPath();
        ctx.arc(p.x + Math.sin((now / 900) * (1 + energy * 0.8) + p.phase) * p.sway, p.y, p.r * twinkle * (1 + energy * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
      sparkRaf = requestAnimationFrame(tick);
    };
    resize();
    for (let i = 0; i < 26; i += 1) spawn(true);
    sparkRaf = requestAnimationFrame(tick);
  }

  // ---- render ----
  function renderMenu() {
    const open = openKind();
    const list = menuList();
    menuEl.hidden = !open;
    effortEl.hidden = open !== 'effort';
    if (open === 'effort') {
      rowsEl.innerHTML = '';
      effortEl.querySelector('.prompt-bar__effort-level').textContent = level();
      const track = effortEl.querySelector('.prompt-bar__effort-track');
      track.setAttribute('aria-valuenow', st.effortIndex);
      track.setAttribute('aria-valuetext', level());
      const n = efforts.length;
      const x = (i) => `calc(${EDGE}px + (100% - ${EDGE * 2}px) * ${i / Math.max(1, n - 1)})`;
      track.style.setProperty('--pb-effort-x', x(st.effortIndex));
      track.style.setProperty('--pb-effort-fill', st.effortIndex === n - 1 ? '100%' : `calc(${x(st.effortIndex)} + 7px)`);
      let dots = track.querySelectorAll('.prompt-bar__effort-dot');
      if (!dots.length && n) {
        track.insertAdjacentHTML('beforeend', efforts.map((label, i) => `<i class="prompt-bar__effort-dot" style="left:${x(i)}"></i>`).join(''));
        track.insertAdjacentHTML('beforeend', '<span class="prompt-bar__effort-thumb"></span>');
      }
      return;
    }
    rowsEl.innerHTML = list.length
      ? list.map((row, i) => `
        <button type="button" role="option" aria-selected="${i === cursor()}" class="prompt-bar__row" data-i="${i}">
          <span class="prompt-bar__row-name">${escapeHtml(row.name)}</span>
          ${row.description ? `<span class="prompt-bar__row-desc">${escapeHtml(row.description)}</span>` : ''}
          ${open === 'model' ? `<span class="prompt-bar__row-tag">${escapeHtml(row.tag || '')}</span>` : ''}
        </button>`).join('')
      : `<div class="prompt-bar__empty">No matches</div>`;
    rowsEl.querySelectorAll('.prompt-bar__row').forEach((b) => {
      b.addEventListener('pointerenter', () => { st.active = Number(b.dataset.i); paintRows(); });
      b.addEventListener('click', () => pick(list[Number(b.dataset.i)]));
    });
    paintRows();
  }
  function cursor() { const l = menuList(); return Math.min(st.active, Math.max(0, l.length - 1)); }
  function paintRows() {
    const c = cursor();
    rowsEl.querySelectorAll('.prompt-bar__row').forEach((b, i) => b.setAttribute('aria-selected', i === c ? 'true' : 'false'));
  }
  function renderBar() {
    const canSend = st.draft.trim().length > 0 || st.attachments.length > 0;
    const armed = st.busy || canSend;
    sendBtn.disabled = !armed;
    sendBtn.toggleAttribute('data-armed', armed);
    sendBtn.setAttribute('aria-label', st.busy ? 'Stop' : 'Send');
    plusBtn.toggleAttribute('data-on', st.plusOpen);
    plusBtn.setAttribute('aria-expanded', String(st.plusOpen));
    if (models.length) {
      modelBtn.hidden = false;
      const m = model();
      modelBtn.innerHTML = `<span>${escapeHtml(m?.name || '')}</span>${ARROW_DOWN_SVG}`;
      modelBtn.toggleAttribute('data-on', st.modelOpen);
    }
    if (efforts.length) {
      effortBtn.hidden = false;
      effortBtn.innerHTML = `${SPARK_SVG}<span>${escapeHtml(level())}</span>`;
      effortBtn.toggleAttribute('data-on', st.effortOpen);
      effortBtn.toggleAttribute('data-max', maxed());
    }
    if (onDictate) {
      micBtn.hidden = false;
      micBtn.innerHTML = '<svg class="pb-icon" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
      micBtn.setAttribute('aria-pressed', String(st.listening));
      micBtn.toggleAttribute('data-on', st.listening);
    }
    root.toggleAttribute('data-busy', st.busy);
    root.toggleAttribute('data-max', maxed());
    fieldEl.toggleAttribute('data-max', maxed());
    sparks(maxed());
  }
  function autogrow() {
    inputEl.style.height = '0px';
    const max = LINE * maxRows;
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, max)}px`;
    inputEl.style.overflowY = inputEl.scrollHeight > max ? 'auto' : 'hidden';
  }
  function render() { renderMenu(); renderBar(); autogrow(); }

  function closeMenus() { st.plusOpen = st.modelOpen = st.effortOpen = false; render(); }
  function focusInput() { inputEl.focus({ preventScroll: true }); }

  function setEffort(i) {
    const next = Math.max(0, Math.min(efforts.length - 1, i));
    if (next === st.effortIndex) return;
    st.effortIndex = next;
    opts.onEffortChange?.(efforts[next]);
    render();
  }

  function pick(row) {
    if (!row) return;
    const open = openKind();
    if (open === 'model') { st.modelKey = row.key; closeMenus(); focusInput(); return; }
    const t = token();
    const head = t ? st.draft.slice(0, t.start) : st.draft;
    if (row.attach) {
      st.draft = head;
      inputEl.value = head;
      Promise.resolve(opts.onAttach?.()).then((files) => {
        if (!files) return;
        st.attachments.push(...(Array.isArray(files) ? files : [files]));
        render();
      });
    } else {
      st.draft = `${head}${open === 'at' ? `@${row.name}` : row.name} `;
      inputEl.value = st.draft;
    }
    st.plusOpen = false;
    st.dismissed = false;
    render();
    focusInput();
  }

  function send() {
    if ((!st.draft.trim() && !st.attachments.length) || st.busy) return;
    opts.onSend?.(st.draft.trim(), { attachments: [...st.attachments], model: model(), effort: level() });
    st.draft = '';
    inputEl.value = ''; // state reset alone doesn't clear the element — do it explicitly
    st.attachments = [];
    st.dismissed = false;
    render();
    focusInput();
  }

  function toggleListen() {
    if (st.listening) { st.dictSeq += 1; st.listening = false; render(); return; }
    const seq = ++st.dictSeq;
    st.listening = true;
    render();
    Promise.resolve(opts.onDictate?.()).then(
      (text) => {
        if (seq !== st.dictSeq) return;
        st.listening = false;
        if (text) st.draft = st.draft.trim() ? `${st.draft.trimEnd()} ${text}` : text;
        render();
        focusInput();
      },
      () => { if (seq === st.dictSeq) { st.listening = false; render(); } },
    );
  }

  // ---- events ----
  inputEl.placeholder = placeholder;
  inputEl.addEventListener('input', () => {
    st.draft = inputEl.value;
    st.energy = Math.min(1.6, st.energy + 0.22);
    st.strokes = Math.min(4, st.strokes + 1);
    st.dismissed = false;
    closeMenus();
    st.active = 0;
    render();
  });
  inputEl.addEventListener('focus', () => {
    // Button handlers focus back after opening a menu; that programmatic focus
    // must not instantly close what was just opened (notably keyboard Enter on
    // a menu button, where focus genuinely moves). Mouse clicks keep focus put
    // via the mousedown guards below, so this only fires for real moves.
    if (st.justOpened) { st.justOpened = false; return; }
    closeMenus();
  });
  inputEl.addEventListener('keydown', (e) => {
    const open = openKind();
    const list = menuList();
    if (open && list.length && open !== 'effort') {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        st.active = (cursor() + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length;
        paintRows();
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(list[cursor()]);
        return;
      }
    }
    if (e.key === 'Escape') {
      if (open) { e.preventDefault(); st.dismissed = true; closeMenus(); }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  fieldEl.addEventListener('pointerdown', (e) => {
    if (e.target === fieldEl || e.target === inputEl) { st.plusOpen = st.modelOpen = st.effortOpen = false; render(); }
  });
  fieldEl.addEventListener('click', (e) => { if (e.target === fieldEl) focusInput(); });
  plusBtn.addEventListener('mousedown', (e) => e.preventDefault());
  plusBtn.addEventListener('click', () => {
    st.modelOpen = st.effortOpen = false;
    st.active = 0;
    st.plusOpen = !st.plusOpen;
    st.justOpened = true;
    render();
    focusInput();
  });
  modelBtn.addEventListener('mousedown', (e) => e.preventDefault());
  modelBtn.addEventListener('click', () => {
    st.plusOpen = st.effortOpen = false;
    st.active = Math.max(0, models.indexOf(model()));
    st.modelOpen = !st.modelOpen;
    st.justOpened = true;
    render();
    focusInput();
  });
  effortBtn.addEventListener('mousedown', (e) => e.preventDefault());
  effortBtn.addEventListener('click', () => {
    st.plusOpen = st.modelOpen = false;
    st.effortOpen = !st.effortOpen;
    st.justOpened = true;
    render();
    focusInput();
  });
  effortEl.querySelector('.prompt-bar__effort-track').addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !efforts.length) return;
    const track = e.currentTarget;
    const move = (ev) => {
      const rect = track.getBoundingClientRect();
      const k = (ev.clientX - rect.left - EDGE) / Math.max(1, rect.width - 2 * EDGE);
      setEffort(Math.round(k * (efforts.length - 1)));
    };
    move(e);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  effortEl.querySelector('.prompt-bar__effort-track').addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (step) { e.preventDefault(); setEffort(st.effortIndex + step); }
    else if (e.key === 'Home') { e.preventDefault(); setEffort(0); }
    else if (e.key === 'End') { e.preventDefault(); setEffort(efforts.length - 1); }
    else if (e.key === 'Escape') { st.effortOpen = false; render(); focusInput(); }
  });
  micBtn.addEventListener('mousedown', (e) => e.preventDefault());
  micBtn.addEventListener('click', () => { if (onDictate) toggleListen(); });
  sendBtn.addEventListener('pointerdown', (e) => { if (e.button === 0 && (st.busy || st.draft.trim() || st.attachments.length)) sendBtn.toggleAttribute('data-pressed', true); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => sendBtn.addEventListener(ev, () => sendBtn.toggleAttribute('data-pressed', false)));
  sendBtn.addEventListener('click', () => {
    if (st.busy) opts.onStop?.();
    else send();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!root.contains(e.target) && (st.plusOpen || st.modelOpen || st.effortOpen)) closeMenus();
  });

  render();

  return {
    setBusy(b) { st.busy = !!b; morphTo(st.busy ? 1 : 0); render(); },
    setText(t) { st.draft = String(t ?? ''); inputEl.value = st.draft; render(); focusInput(); },
    setEffortLabel(label) { setEffort(efforts.indexOf(label)); },
    focus: focusInput,
    destroy() { cancelAnimationFrame(morphRaf); sparks(false); root.remove(); },
  };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
