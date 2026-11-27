// Offline browser harness support: the built studio app (studio/app/dist) in a
// real Chromium with NO server, NO database and NO credentials. Every request
// is answered from disk or by an in-memory stand-in for /api/studio that keeps
// one project and runs the REAL scripted agent (server/hardware-ai.js) and the
// REAL check rules (server/hardware.js) — so what the page sees is what the
// server would say, minus Supabase.
//
//   const { open } = require('./studio-offline-harness');
//   const h = await open({ design });        // → { page, project, saves, close }
//   open({ design, init, launchArgs })       // init: a function to run in the page first; launchArgs: Chromium flags
//
// Needs a build first: npm run studio:build   (and: npx playwright install chromium)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { propose } = require('../server/hardware-ai');
const { computeValidations } = require('../server/hardware');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'studio', 'app', 'dist');
const SITE = path.join(ROOT, 'studio', 'site');
const ORIGIN = 'http://studio.offline.test';
const PROJECT_ID = '00000000-0000-4000-8000-000000000015';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.cur': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp3': 'audio/mpeg', '.json': 'application/json',
};

// The smallest program that proves the MCU path: drive D13 HIGH and hold.
//   sbi DDRB,5 · sbi PORTB,5 · rjmp .-2      (0x9A25 0x9A2D 0xCFFF)
// Hand-assembled so the harness needs no avr-gcc.
const D13_HIGH_HEX = ':06000000259A2D9AFFCFA6\n:00000001FF\n';

const checkRows = (design) => computeValidations(design || {}).map((v, i) => ({
  id: `row-${i}`, severity: v.severity, category: v.category, message: v.message,
  component_ids: v.componentIds || [], net_ids: v.netIds || [],
}));

async function open({ design, viewport = { width: 1440, height: 900 }, init, launchArgs = [] } = {}) {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error('studio/app/dist is missing — run: npm run studio:build');
  }
  const now = new Date().toISOString();
  const project = {
    id: PROJECT_ID, name: 'Offline harness board', description: '', mode: 'hybrid',
    targetPlatform: 'esp32', powerSource: 'usb', design: design || {}, revision: 1,
    visibility: 'private', createdAt: now, updatedAt: now,
  };
  const saves = [];          // every design the page PATCHed, in order
  const unhandled = [];      // API calls the stand-in had no answer for
  const errors = [];         // console errors + page errors
  let changeSeq = 0;

  const api = async (method, p, body) => {
    const proj = `/api/studio/projects/${PROJECT_ID}`;
    if (p === '/api/studio/auth/me') return { authenticated: true, user: { id: 'u-offline', email: 'harness@offline.test', username: 'harness' } };
    if (p === '/api/studio/projects' && method === 'GET') return { ok: true, projects: [project] };
    if (p === proj && method === 'GET') return { ok: true, project };
    if (p === proj && method === 'PATCH') {
      if (body && body.design !== undefined) { project.design = body.design; saves.push(body.design); }
      for (const k of ['name', 'description', 'visibility']) if (body && body[k] !== undefined) project[k] = body[k];
      project.revision += 1;
      project.updatedAt = new Date().toISOString();
      return { ok: true, project };
    }
    if (p === `${proj}/validate` || p === `${proj}/validation`) return { ok: true, validations: checkRows(project.design) };
    if (p === `${proj}/checks/preview`) return { ok: true, validations: checkRows(body && body.design) };
    if (p === `${proj}/ai/propose`) {
      changeSeq += 1;
      const change_set = await propose(String((body && body.prompt) || ''), { targetPlatform: project.targetPlatform, design: project.design });
      return { ok: true, proposal: { id: `chg-${changeSeq}`, project_id: PROJECT_ID, status: 'pending', change_set } };
    }
    if (p === `${proj}/ai/apply`) return { ok: true, change: { id: body && body.changeId, status: 'applied' } };
    if (p === `${proj}/revisions`) return { ok: true, revisions: [] };
    if (p === `${proj}/activity`) return { ok: true, events: [] };
    if (p === '/api/studio/components') return { ok: true, components: [] };
    if (p === '/api/studio/compile') return { ok: true, hex: D13_HIGH_HEX, stderr: '', flashBytes: 6, fitsTarget: true };
    if (p.startsWith('/api/studio/track')) return {};
    return null;
  };

  const browser = await chromium.launch({ args: launchArgs });
  const context = await browser.newContext({ viewport });
  if (init) await context.addInitScript(init);   // runs in the page before the app does
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e && e.message ? e.message : e)));

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== ORIGIN) return route.abort();
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) {
      let body = null;
      try { body = req.postDataJSON(); } catch { /* no body */ }
      const out = await api(req.method(), p, body);
      if (out === null) {
        unhandled.push(`${req.method()} ${p}`);
        return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Not found' }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out) });
    }
    // /app/assets + /app/blockly-media from the build; any other /app/* is the SPA shell.
    let file;
    if (p.startsWith('/app/')) {
      file = path.join(DIST, p.slice('/app/'.length));
      if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(DIST, 'index.html');
    } else {
      file = path.join(SITE, p);   // the design system the shell links: /css, /fonts, /favicon.svg
      if (!file.startsWith(SITE) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });

  await page.goto(`${ORIGIN}/app/p/${PROJECT_ID}`);
  await page.waitForSelector('.stage-svg', { timeout: 15000 });
  return { page, project, saves, unhandled, errors, close: () => browser.close() };
}

/** A tiny check counter in the house style of the other harnesses. */
function tally() {
  let total = 0;
  let fail = 0;
  const ok = (cond, label) => { total += 1; if (!cond) fail += 1; console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };
  const done = (name) => {
    console.log(`\n${name}: ${total - fail}/${total}`);
    return fail === 0;
  };
  return { ok, done };
}

module.exports = { open, tally, PROJECT_ID, checkRows };
