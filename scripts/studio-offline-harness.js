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
//   open({ project, boards, history, start, waitFor })
//     project  fields to set on the board (name, mode, targetPlatform, …)
//     boards   more boards for the dashboard: [{ name, design, … }]
//     history  true: every design save leaves a restore point, and the
//              revision routes answer the way server/hardware.js does
//     catalog  true: the component catalog holds the parts the schema seeds
//              (server/hardware-schema.sql); otherwise it is empty
//     start    the path to open (default: the board); waitFor: the selector
//              that says the page is up (default: the canvas; null: do not wait)
//   The handle also carries context, origin, projects (id → board) and
//   api(method, path, body) → { status, body } to seed the stand-in from Node.
//   Seed with it; never assert on what it returns: that would test the stand-in.
//
// For what depends on the browser and on how the page was served (P13-12):
//   open({ browser, serve, csp, launch, permissions })
//     browser  'chromium' (default), 'firefox' or 'webkit'
//     serve    'http' or 'https': the same answers from a real server on
//              127.0.0.1 instead of an intercepted made-up origin, so the page
//              has a real address and, for https, a real (throwaway) certificate.
//              Every response then carries a Content-Security-Policy: the
//              studio host's (studioPolicies().studio) unless `csp` gives another
//     launch   (served) => more launch options, called once the address is
//              known: served is { origin, host, port } (null without `serve`)
//     permissions  browser permissions to grant the page
//   browserReady(name) → { ready, version } or { ready: false, installed, why }
//
// Needs a build first: npm run studio:build   (and: npx playwright install chromium)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawnSync } = require('child_process');
const playwright = require('playwright');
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

// The component catalog as the schema seeds it (server/hardware-schema.sql),
// in the order the server asks the database for: category, then name.
function seededCatalog() {
  const sql = fs.readFileSync(path.join(ROOT, 'server', 'hardware-schema.sql'), 'utf8');
  const head = /insert into public\.hardware_component_catalog \(([^)]*)\)\s*values/i.exec(sql);
  if (!head) throw new Error('server/hardware-schema.sql no longer seeds hardware_component_catalog');
  const cols = head[1].split(',').map((c) => c.trim());
  const body = sql.slice(head.index + head[0].length, sql.indexOf('on conflict', head.index));
  // One value: a quoted string ('' is a quote) with an optional ::jsonb cast, or null.
  const value = /'((?:[^']|'')*)'(::jsonb)?|\bnull\b/gi;
  const flat = [];
  for (let m = value.exec(body); m; m = value.exec(body)) {
    if (m[1] === undefined) flat.push(null);
    else flat.push(m[2] ? JSON.parse(m[1].replace(/''/g, "'")) : m[1].replace(/''/g, "'"));
  }
  if (!flat.length || flat.length % cols.length) throw new Error('could not read the catalog seed in server/hardware-schema.sql');
  const rows = [];
  for (let i = 0; i < flat.length; i += cols.length) rows.push(Object.fromEntries(cols.map((c, k) => [c, flat[i + k]])));
  const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((a, b) => by(a.category, b.category) || by(a.name, b.name));
}

const checkRows = (design) => computeValidations(design || {}).map((v, i) => ({
  id: `row-${i}`, severity: v.severity, category: v.category, message: v.message,
  component_ids: v.componentIds || [], net_ids: v.netIds || [],
}));

/** The two Content-Security-Policy values server/index.js sends: `site` for every host, `studio` for the studio host. */
function studioPolicies() {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  const site = /const CSP_POLICY = "([^"]+)";/.exec(src);
  const studio = /const STUDIO_CSP_POLICY = CSP_POLICY\.replace\("([^"]+)", "([^"]+)"\);/.exec(src);
  if (!site || !studio || !site[1].includes(studio[1])) throw new Error('server/index.js no longer states its Content-Security-Policy the way this harness reads it');
  return { site: site[1], studio: site[1].replace(studio[1], studio[2]) };
}

/** A self-signed certificate made now and kept nowhere, or null when this machine has no openssl. */
function throwawayCertificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-harness-tls-'));
  try {
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
    if (made.error || made.status !== 0) return null;
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether Playwright can start this browser here. Not installed and installed-but-will-not-start are told apart. */
async function browserReady(name) {
  try {
    const browser = await playwright[name].launch({ timeout: 20000 });
    const version = browser.version();
    await browser.close();
    return { ready: true, version };
  } catch (e) {
    const text = String(e && e.message ? e.message : e);
    const installed = !/Executable doesn't exist/.test(text);
    return { ready: false, installed, why: installed ? `installed, but it did not start here (${text.split('\n')[0].replace(/^browserType\.launch: /, '')})` : `not installed (npx playwright install ${name})` };
  }
}

const STATUS = Symbol('status');
const reply = (status, body) => ({ [STATUS]: status, body });
const notFound = (what) => reply(404, { ok: false, error: `${what} not found` });

async function open({
  design, viewport = { width: 1440, height: 900 }, init, launchArgs = [],
  project: fields, boards = [], history = false, catalog = false, start, waitFor = '.stage-svg',
  browser: browserName = 'chromium', serve = null, csp, launch, permissions,
} = {}) {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error('studio/app/dist is missing — run: npm run studio:build');
  }
  const now = new Date().toISOString();
  const project = {
    id: PROJECT_ID, name: 'Offline harness board', description: '', mode: 'hybrid',
    targetPlatform: 'esp32', powerSource: 'usb', design: design || {}, revision: 1,
    visibility: 'private', createdAt: now, updatedAt: now, ...(fields || {}),
  };
  const saves = [];          // every design the page PATCHed, in order
  const unhandled = [];      // API calls the stand-in had no answer for
  const errors = [];         // console errors + page errors
  let changeSeq = 0;
  let boardSeq = 0;
  const parts = catalog ? seededCatalog() : [];
  const projects = new Map([[project.id, project]]);
  const snapshots = new Map();   // board id → restore points, oldest first (history only)
  const newBoard = (body, seeded = {}) => {
    boardSeq += 1;
    const at = new Date().toISOString();
    const made = {
      id: `00000000-0000-4000-8000-${String(100000000000 + boardSeq)}`, name: String(body.name).trim(),
      description: body.description || '', mode: body.mode || 'manual', targetPlatform: body.targetPlatform || 'esp32',
      powerSource: body.powerSource || 'usb', design: body.design !== undefined ? body.design : {}, revision: 1,
      visibility: 'private', createdAt: at, updatedAt: at, ...seeded,
    };
    projects.set(made.id, made);
    return made;
  };
  for (const b of boards) newBoard({ name: 'Board', ...b }, b);
  const snapshot = (p, summary, snap) => {
    if (!history) return;
    const rows = snapshots.get(p.id) || [];
    rows.push({ id: `rev-${p.id.slice(-4)}-${p.revision}`, revisionNumber: p.revision, changeSummary: summary, createdAt: p.updatedAt, design: snap });
    snapshots.set(p.id, rows);
  };

  // What the board routes answer; the shapes are server/hardware.js's.
  const board = async (method, p, rest, body) => {
    if (rest === '' && method === 'GET') return { ok: true, project: p };
    if (rest === '' && method === 'PATCH') {
      if (body && body.design !== undefined) { p.design = body.design; saves.push(body.design); }
      for (const k of ['name', 'description', 'visibility']) if (body && body[k] !== undefined) p[k] = body[k];
      p.revision += 1;
      p.updatedAt = new Date().toISOString();
      if (body && body.design !== undefined) snapshot(p, 'Schematic saved', body.design);
      return { ok: true, project: p };
    }
    if (rest === '' && method === 'DELETE') { projects.delete(p.id); return { ok: true }; }
    if (rest === '/validate' || rest === '/validation') return { ok: true, validations: checkRows(p.design) };
    if (rest === '/checks/preview') return { ok: true, validations: checkRows(body && body.design) };
    if (rest === '/ai/propose') {
      changeSeq += 1;
      const change_set = await propose(String((body && body.prompt) || ''), { targetPlatform: p.targetPlatform, design: p.design });
      return { ok: true, proposal: { id: `chg-${changeSeq}`, project_id: p.id, status: 'pending', change_set } };
    }
    if (rest === '/ai/apply') return { ok: true, change: { id: body && body.changeId, status: 'applied' } };
    if (rest === '/revisions' && method === 'GET') {
      const rows = (snapshots.get(p.id) || []).slice().reverse().slice(0, 50);
      return { ok: true, revisions: rows.map((r) => ({ id: r.id, revisionNumber: r.revisionNumber, changeSummary: r.changeSummary, createdAt: r.createdAt })) };
    }
    const rev = /^\/revisions\/([^/]+)(\/restore)?$/.exec(rest);
    if (rev && history && ((!rev[2] && method === 'GET') || (rev[2] && method === 'POST'))) {
      const n = Number(rev[1]);
      if (!Number.isInteger(n) || n < 1) return reply(400, { ok: false, error: 'Invalid revision number' });
      const row = (snapshots.get(p.id) || []).find((r) => r.revisionNumber === n);
      if (!row) return notFound('Revision');
      if (!rev[2]) return { ok: true, revision: { revisionNumber: row.revisionNumber, changeSummary: row.changeSummary, createdAt: row.createdAt, design: row.design } };
      p.design = row.design;
      p.revision += 1;
      p.updatedAt = new Date().toISOString();
      snapshot(p, `Restored revision ${n}`, row.design);
      return { ok: true, project: p };
    }
    if (rest === '/activity') return { ok: true, events: [] };
    return null;
  };

  const api = async (method, p, body) => {
    if (p === '/api/studio/auth/me') return { authenticated: true, user: { id: 'u-offline', email: 'harness@offline.test', username: 'harness' } };
    if (p === '/api/studio/projects' && method === 'GET') {
      return { ok: true, projects: [...projects.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)) };
    }
    if (p === '/api/studio/projects' && method === 'POST') {
      if (!body || typeof body.name !== 'string' || !body.name.trim()) return reply(400, { ok: false, error: 'Name is required' });
      return { ok: true, project: newBoard(body) };
    }
    const m = /^\/api\/studio\/projects\/([^/]+)(\/.*)?$/.exec(p);
    if (m) {
      const target = projects.get(m[1]);
      if (!target) return notFound('Project');
      return board(method, target, m[2] || '', body);
    }
    if (p === '/api/studio/components') return { ok: true, components: parts };
    if (p === '/api/studio/compile') return { ok: true, hex: D13_HIGH_HEX, stderr: '', flashBytes: 6, fitsTarget: true };
    if (p.startsWith('/api/studio/track')) return {};
    return null;
  };
  const answer = async (method, p, body) => {
    const out = await api(method, p, body);
    if (out === null) return null;
    return out[STATUS] ? { status: out[STATUS], body: out.body } : { status: 200, body: out };
  };

  // What one request gets, whoever carries it: the interception below, or the real server of `serve`.
  const respond = async (method, pathname, readBody) => {
    const p = decodeURIComponent(pathname);
    if (p.startsWith('/api/')) {
      const out = await answer(method, p, await readBody());
      if (out === null) {
        unhandled.push(`${method} ${p}`);
        return { status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Not found' }) };
      }
      return { status: out.status, contentType: 'application/json', body: JSON.stringify(out.body) };
    }
    // /app/assets + /app/blockly-media from the build; any other /app/* is the SPA shell.
    let file;
    if (p === '/app' || p.startsWith('/app/')) {
      file = path.join(DIST, p.slice('/app/'.length));
      if (!file.startsWith(DIST) || !fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(DIST, 'index.html');
    } else {
      file = path.join(SITE, p);   // the design system the shell links: /css, /fonts, /favicon.svg
      if (!file.startsWith(SITE) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return { status: 404, body: '' };
    }
    return { status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) };
  };

  let origin = ORIGIN;
  let server = null;
  let served = null;
  if (serve) {
    const policy = csp !== undefined ? csp : studioPolicies().studio;
    const handler = (req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const readBody = async () => { try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; } };
        const out = await respond(req.method, new URL(req.url, 'http://x').pathname, readBody);
        const headers = { 'Content-Type': out.contentType || 'text/plain' };
        if (policy) headers['Content-Security-Policy'] = policy;
        res.writeHead(out.status, headers);
        res.end(out.body);
      });
    };
    if (serve === 'https') {
      const tls = throwawayCertificate();
      if (!tls) throw new Error('openssl is needed to serve the app over https');
      server = https.createServer(tls, handler);
    } else {
      server = http.createServer(handler);
    }
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    origin = `${serve}://127.0.0.1:${port}`;
    served = { origin, host: '127.0.0.1', port };
  }

  const more = launch ? launch(served) || {} : {};
  let browser;
  try {
    browser = await playwright[browserName].launch({ ...more, args: [...launchArgs, ...(more.args || [])] });
  } catch (e) {
    if (server) server.close();
    throw e;
  }
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: serve === 'https' });
  if (permissions && permissions.length) await context.grantPermissions(permissions);
  if (init) await context.addInitScript(init);   // runs in the page before the app does
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e && e.message ? e.message : e)));
  // STUDIO_E2E_SLOW=6 runs the page on a sixth of the processor: a check that only passes by
  // reading the page before it has settled fails here before it fails on a slower machine.
  const slow = Number(process.env.STUDIO_E2E_SLOW || 0);
  if (slow > 1 && browserName === 'chromium') {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
  }

  if (server) {
    // the page's own requests reach the server untouched; nothing else leaves the machine
    await context.route((url) => url.origin !== origin, (route) => route.abort());
  } else {
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== ORIGIN) return route.abort();
      const out = await respond(req.method(), url.pathname, async () => { try { return req.postDataJSON(); } catch { return null; } });
      return route.fulfill(out);
    });
  }

  const close = async () => {
    await browser.close();
    if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  };
  try {
    await page.goto(`${origin}${start || `/app/p/${PROJECT_ID}`}`);
    if (waitFor) await page.waitForSelector(waitFor, { timeout: 15000 });
  } catch (e) {
    await close();
    throw e;
  }
  return { page, context, browser, project, projects, saves, unhandled, errors, origin, api: answer, close };
}

/** A tiny check counter in the house style of the other harnesses.
 *  skip(label) prints a "-" line: something the harness does not cover, and why. */
function tally() {
  let total = 0;
  let fail = 0;
  const ok = (cond, label) => { total += 1; if (!cond) fail += 1; console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };
  const skip = (label) => { console.log('  - ' + label); };
  const done = (name) => {
    console.log(`\n${name}: ${total - fail}/${total}`);
    return fail === 0;
  };
  return { ok, skip, done };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll until cond() is truthy; false when it never is. */
async function until(cond, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await sleep(100); }
  return false;
}

/** One of the Studio's own modules (TypeScript, loaded by Node's type stripping):
 *  what the app's model says the page must show. */
const studio = (file) => import(path.join(ROOT, 'studio', 'app', file));

module.exports = { open, tally, sleep, until, studio, studioPolicies, throwawayCertificate, browserReady, PROJECT_ID, ORIGIN, checkRows };
