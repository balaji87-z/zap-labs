// ZAP-LABS landing journey: scroll-driven camera, hover dossiers fed by
// the REAL labs-data.js MODULES/LABS (counts computed live, never
// hardcoded), boot sequence, terminal typing, telemetry feed.
import { createRangeScene } from './scene.js';
import { MODULES, LABS, getTotalPoints, getDifficultyColor } from '../labs-data.js';

const reduceMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const coarseSmall = () =>
  window.matchMedia?.('(pointer: coarse)').matches && Math.min(window.innerWidth, window.innerHeight) < 500;

const reduced = reduceMotion();
const coarse = coarseSmall();
const isMobile = window.innerWidth < 700 || (navigator.hardwareConcurrency || 8) <= 4;

const range = createRangeScene(document.getElementById('rangeCanvas'), {
  mobile: isMobile,
  // No new deps: the fixed canvas + document progress is already a
  // scrub timeline, so GSAP was dropped (see plan). Post runs everywhere
  // except low-power, where CSS grain/vignette cover for it.
  post: !isMobile,
  // Live data for the 3D set dressing (holo tags, monolith screens) —
  // computed here, never hardcoded in the scene.
  stats: { labs: LABS.length, modules: MODULES.length, points: getTotalPoints() },
  modules: MODULES.map((m) => m.name.toUpperCase()),
});
range.setQuality(isMobile || coarse ? 'low' : 'high');
if (reduced || coarse) range.setFrozen(true);
document.body.classList.toggle('post-on', !isMobile);

// ---- adaptive quality: if the GPU can't hold ~30fps with the full
// post chain, drop to the cheap path (direct render + CSS grain).
// Skipped on reduced-motion/frozen and low-power (already low).
if (!reduced && !coarse && !isMobile) {
  let frames = 0;
  let t0 = 0;
  const sample = (now) => {
    if (document.body.classList.contains('quality-low')) return;
    if (!t0) t0 = now;
    frames += 1;
    if (now - t0 >= 3000) {
      const fps = (frames * 1000) / (now - t0);
      if (fps < 30) {
        range.setQuality('low');
        document.body.classList.remove('post-on');
        document.body.classList.add('quality-low');
      }
      return;
    }
    requestAnimationFrame(sample);
  };
  const start = () => requestAnimationFrame(sample);
  if (document.body.classList.contains('boot-done')) setTimeout(start, 500);
  else window.addEventListener('range:ready', () => setTimeout(start, 500), { once: true });
}

const hudStatus = document.getElementById('rangeHudStatus');
const hudChapter = document.getElementById('rangeHudChapter');
const hudBar = document.getElementById('rangeHudBar');
const sections = [...document.querySelectorAll('.range-section')];
let activeScene = 0;

// ---- camera journey: continuous scroll scrub across all sections ----
function docProgress() {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (max <= 0) return 0;
  return Math.min(1, Math.max(0, window.scrollY / max));
}

function driveCamera() {
  const p = docProgress();
  const f = p * (sections.length - 1);
  range.setJourney(f);
  range.setBootLevel(Math.min(1, 0.25 + f * 0.35));
  range.setChainLit(f < 4 ? 0 : Math.min(1, (f - 4) / 1.2));
  if (hudStatus) {
    hudStatus.textContent =
      f < 2 ? 'SYSTEM BOOT' : f < 4 ? 'RANGE ONLINE' : f < 7 ? 'MISSION ACTIVE' : f < 9 ? 'DEFENSE WATCH' : 'READY';
  }
  if (hudChapter) {
    hudChapter.textContent = `${String(Math.min(activeScene + 1, sections.length)).padStart(2, '0')} / ${String(sections.length).padStart(2, '0')}`;
  }
  if (hudBar) hudBar.style.transform = `scaleX(${p})`;
}

let ticking = false;
function onScroll() {
  // Reduced motion is safe here: the frozen scene snaps instead of gliding,
  // so this only ever updates targets + HUD, never animates.
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => { driveCamera(); ticking = false; });
}
window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('resize', () => driveCamera());

const sectionObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const next = Number(e.target.dataset.scene || 0);
    if (next !== activeScene) {
      activeScene = next;
      if (!reduced) range.kickFov();
    }
    document.querySelectorAll('.chain-steps li').forEach((li) => {
      li.classList.toggle('lit', activeScene === 4 && Number(li.dataset.stage) <= 5);
    });
    document.querySelectorAll('#socPipeline li').forEach((li) => {
      const on = activeScene === 7;
      li.classList.toggle('lit', on);
      li.classList.toggle('critical', on && Number(li.dataset.stage) >= 2);
    });
    driveCamera();
  }
}, { threshold: 0.35 });
sections.forEach((s) => sectionObserver.observe(s));

// Reveals run on their own low threshold: a tall section (the 20-card
// work grid is ~3800px on mobile) can never satisfy 0.35 visibility,
// which used to leave it stuck at opacity 0 forever.
const revealObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) e.target.classList.add('inview');
  }
}, { threshold: 0.05 });
sections.forEach((s) => revealObserver.observe(s));

// ---- boot status readout (starts once the preloader hands off) ----
const bootLines = [
  ['network', 'ONLINE'], ['targets', 'READY'], ['labs', 'READY'], ['env', 'ACTIVE'],
];
function startBootLines() {
  bootLines.forEach(([key, word], i) => {
    setTimeout(() => {
      const li = document.querySelector(`#bootStatus [data-boot="${key}"]`);
      if (!li) return;
      li.classList.add('done');
      li.querySelector('b').textContent = word;
      range.setBootLevel(0.5 + ((i + 1) / bootLines.length) * 0.5);
    }, reduced ? 0 : 700 + i * 650);
  });
}
{
  let started = false;
  const go = () => { if (!started) { started = true; startBootLines(); } };
  // gate.js top-level await can delay this module past the preloader, so
  // also start immediately if the handoff already happened.
  if (document.body.classList.contains('boot-done')) go();
  else {
    window.addEventListener('range:ready', go, { once: true });
    setTimeout(go, 4000); // fallback if the preloader fails to load
  }
}
// Preloader progress wakes the reactor from 0.05 → 0.25, matching the
// journey base level so there is no pop when scrolling takes over.
window.addEventListener('range:boot', (e) => {
  range.setBootLevel(0.05 + (e.detail?.p ?? 0) * 0.2);
});

// ---- attack-surface node dossier (raycast hover, mouse only) ----
const nodePanel = {
  name: document.getElementById('nodeName'),
  status: document.getElementById('nodeStatus'),
  service: document.getElementById('nodeService'),
  ports: document.getElementById('nodePorts'),
  risk: document.getElementById('nodeRisk'),
};
let hoverRaf = 0;
if (!coarseSmall()) {
  document.getElementById('rangeCanvas').addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || reduced) return;
    cancelAnimationFrame(hoverRaf);
    hoverRaf = requestAnimationFrame(() => {
      const hit = range.pick(e.clientX, e.clientY);
      const d = hit?.userData;
      if (d && (d.kind === 'net' || (d.kind === 'stage' && d.name))) {
        nodePanel.name.textContent = d.name || d.id || '—';
        nodePanel.status.textContent = d.status || 'ACTIVE';
        nodePanel.service.textContent = d.service || 'MISSION STAGE';
        nodePanel.ports.textContent = d.ports || '—';
        nodePanel.risk.textContent = d.risk || (d.kind === 'stage' ? 'STAGE ' + (d.index + 1) : '—');
      } else if (d?.kind === 'lab') {
        const mod = MODULES[d.index];
        const items = mod ? LABS.filter((l) => l.module === mod.id) : [];
        nodePanel.name.textContent = mod ? mod.name.toUpperCase() : '—';
        nodePanel.status.textContent = items.length + ' LABS';
        nodePanel.service.textContent = 'TRAINING MODULE';
        nodePanel.ports.textContent = '—';
        nodePanel.risk.textContent = 'SANDBOXED';
      }
    });
  });
}

// ---- trailer stats from REAL data (counts computed live, never hardcoded) ----
function countUp(el, target) {
  if (!el) return;
  if (reduced) { el.textContent = target; return; }
  const t0 = performance.now();
  const dur = 1200;
  const frame = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
const statBand = document.getElementById('statBand');
if (statBand) {
  const statObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting || statObserver._done) continue;
      statObserver._done = true;
      countUp(document.getElementById('statLabs'), LABS.length);
      countUp(document.getElementById('statModules'), MODULES.length);
      countUp(document.getElementById('statPoints'), getTotalPoints());
    }
  }, { threshold: 0.4 });
  statObserver.observe(statBand);
}

// ---- work grid + dossier from REAL data ----
const workFilters = document.getElementById('workFilters');
const workGrid = document.getElementById('workGrid');
const dossierName = document.getElementById('dossierName');
const dossierMeta = document.getElementById('dossierMeta');
let moduleFilter = 'all';
let diffFilter = 'all';
const DIFFS = ['easy', 'medium', 'hard'];

function showDossier(i) {
  const mod = MODULES[i];
  if (!mod) return;
  const items = LABS.filter((l) => l.module === mod.id);
  const diffs = [...new Set(items.map((l) => String(l.difficulty || '').toUpperCase()))].filter(Boolean);
  if (dossierName) dossierName.textContent = mod.name.toUpperCase();
  if (dossierMeta) dossierMeta.textContent = `${items.length} LABS · ${diffs.length ? diffs.join(' → ') : 'MIXED'}`;
  range.setLabGlow(i, true);
  clearTimeout(showDossier._t);
  showDossier._t = setTimeout(() => range.setLabGlow(i, false), 1600);
}

function moduleIndex(id) {
  return MODULES.findIndex((m) => m.id === id);
}

function renderWork() {
  if (!workGrid) return;
  workGrid.textContent = '';
  const items = LABS.filter((l) =>
    (moduleFilter === 'all' || l.module === moduleFilter) &&
    (diffFilter === 'all' || l.difficulty === diffFilter));
  for (const lab of items) {
    const mod = MODULES[moduleIndex(lab.module)];
    const card = document.createElement('article');
    card.className = 'work-card';
    card.tabIndex = 0;
    card.setAttribute('aria-label', `${lab.title} — ${lab.difficulty}, ${lab.points} points`);
    const diffColor = getDifficultyColor(lab.difficulty);
    card.innerHTML = (
      `<div class="work-card-top"><span class="work-num">${String(lab.id).padStart(2, '0')}</span>` +
      `<span class="work-diff" style="--diff:${diffColor}">${String(lab.difficulty || '').toUpperCase()}</span></div>` +
      `<h3></h3><p class="work-scenario"></p>` +
      `<div class="work-card-foot"><span class="work-mod"></span><span class="work-pts">${lab.points} PTS</span></div>`
    );
    card.querySelector('h3').textContent = lab.title;
    card.querySelector('.work-scenario').textContent = lab.scenario;
    card.querySelector('.work-mod').textContent = mod ? mod.name.toUpperCase() : '';
    const foot = card.querySelector('.work-card-foot');
    const link = document.createElement('a');
    link.href = 'login.html';
    link.dataset.appHref = `app.html#/labs/${lab.module}`;
    link.textContent = 'OPEN →';
    link.setAttribute('aria-label', `Open ${lab.title}`);
    foot.appendChild(link);
    const glow = () => { const i = moduleIndex(lab.module); if (i >= 0) showDossier(i); };
    card.addEventListener('pointerenter', glow);
    card.addEventListener('focus', glow);
    const focus = (e) => {
      if (e.target.closest('a')) return;
      const i = moduleIndex(lab.module);
      if (i >= 0) range.focusLab(i);
    };
    card.addEventListener('click', focus);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') focus(e); });
    workGrid.appendChild(card);
  }
}

if (workFilters) {
  const mkChip = (label, attrs) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lab-chip';
    b.textContent = label;
    for (const [k, v] of Object.entries(attrs)) b.dataset[k] = v;
    return b;
  };
  const all = mkChip('ALL', { module: 'all' });
  all.classList.add('lit');
  all.setAttribute('aria-pressed', 'true');
  workFilters.appendChild(all);
  MODULES.forEach((mod) => {
    const c = mkChip(mod.name.toUpperCase(), { module: mod.id });
    c.setAttribute('aria-pressed', 'false');
    workFilters.appendChild(c);
  });
  const sel = document.createElement('select');
  sel.className = 'work-diff-select';
  sel.setAttribute('aria-label', 'Filter by difficulty');
  for (const d of ['all', ...DIFFS]) {
    const o = document.createElement('option');
    o.value = d;
    o.textContent = d === 'all' ? 'ALL LEVELS' : d.toUpperCase();
    sel.appendChild(o);
  }
  workFilters.appendChild(sel);
  workFilters.addEventListener('click', (e) => {
    const c = e.target.closest('[data-module]');
    if (!c) return;
    moduleFilter = c.dataset.module;
    workFilters.querySelectorAll('[data-module]').forEach((x) => {
      const on = x === c;
      x.classList.toggle('lit', on);
      x.setAttribute('aria-pressed', String(on));
    });
    renderWork();
  });
  sel.addEventListener('change', () => { diffFilter = sel.value; renderWork(); });
}
renderWork();

// ---- terminal typing ----
const termLines = [
  ['prompt', '$ zap init'],
  ['ok', '[+] Connecting to range...'],
  ['ok', '[+] Loading targets...'],
  ['ok', '[+] Preparing environment...'],
  ['ok', '[+] Security labs ready.'],
  ['ready', 'MISSION STATUS: READY'],
];
const termBody = document.getElementById('termBody');
const termObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting || termObserver._done) continue;
    termObserver._done = true;
    let i = 0;
    const typeLine = () => {
      if (i >= termLines.length) {
        const caret = document.createElement('div');
        caret.innerHTML = '<span class="tk-prompt">$ </span><span class="term-caret"></span>';
        termBody.appendChild(caret);
        return;
      }
      const [cls, text] = termLines[i++];
      const div = document.createElement('div');
      if (cls === 'prompt') div.innerHTML = `<span class="tk-prompt">${text}</span>`;
      else if (cls === 'ready') { div.className = 'tk-ready'; div.textContent = text; }
      else div.innerHTML = `<span class="tk-${cls}">${text}</span>`;
      termBody.appendChild(div);
      setTimeout(typeLine, reduced ? 0 : 420);
    };
    typeLine();
  }
}, { threshold: 0.4 });
if (termBody) termObserver.observe(termBody.parentElement);

// ---- defense telemetry feed ----
const telemetry = document.getElementById('telemetry');
const TELEMETRY_TPL = [
  ['t-ok', 'ingest :: 12.4k eps · normalized'],
  ['t-ok', 'waf :: request scored 0.02 · pass'],
  ['', 'auth :: login velocity nominal'],
  ['t-warn', 'ids :: signature match ET-20241 · watch'],
  ['t-ok', 'edr :: process tree clean'],
  ['t-bad', 'anomaly :: egress spike 14x baseline'],
  ['t-warn', 'ioc :: 185.220.×.× seen in threat feed'],
  ['t-bad', 'alert :: possible exfiltration · case opened'],
  ['t-ok', 'siem :: rule updated · monitoring'],
];
let teleTimer = 0;
const teleObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting && !teleTimer && !reduced) {
      let i = 0;
      teleTimer = setInterval(() => {
        if (!telemetry) { clearInterval(teleTimer); return; }
        const [cls, text] = TELEMETRY_TPL[i++ % TELEMETRY_TPL.length];
        const div = document.createElement('div');
        if (cls) div.className = cls;
        const ts = new Date().toISOString().slice(11, 19);
        div.textContent = `${ts}  ${text}`;
        telemetry.appendChild(div);
        while (telemetry.children.length > 7) telemetry.firstChild.remove();
      }, 1400);
    } else if (!e.isIntersecting && teleTimer) {
      clearInterval(teleTimer);
      teleTimer = 0;
    }
  }
}, { threshold: 0.25 });
if (telemetry) teleObserver.observe(telemetry);

driveCamera();

// Tuning hook: `?debug` exposes the scene API (draw calls, journey jumps).
if (new URLSearchParams(location.search).has('debug')) {
  window.__range = range;
  window.__scene = range.debugScene;
}

// Staged copy reveals ride on the same observer (CSS does the work;
// body.js-reveal gates hiding so no-JS still shows everything).
document.body.classList.add('js-reveal');
