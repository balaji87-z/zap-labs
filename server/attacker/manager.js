// Attacker-box manager — the "in-browser Kali". Launches a per-user, ephemeral ttyd
// web-terminal container (image zaplabs/attacker) preloaded with a pentest toolkit, so
// learners exploit labs from the browser instead of installing their own tooling.
//
// Separate from the lab manager (different label namespace `zaplabs.attacker=1`, own
// reaper) so the two lifecycles don't entangle — but it mirrors the same hardening
// (cap-drop ALL, no-new-privileges, mem/pids caps, TTL) and the same port-mode routing
// (publish a host port; URL = http://localhost:<port>). One box per user.
const crypto = require('crypto');
const { docker } = require('../lab-manager/docker');

const IMAGE = process.env.ATTACKER_IMAGE || 'zaplabs/attacker';
const TTL_MS = Number(process.env.ATTACKER_TTL_MS || 30 * 60 * 1000); // 30 min
const EXTEND_MS = 15 * 60 * 1000;
const PORT_MIN = 35000;   // above the labs' 34xxx band to reduce contention
const PORT_MAX = 35999;
const CONTAINER_PORT = '3000/tcp';
const MAX_BOXES = Number(process.env.MAX_ATTACKERS || 10);

// Attacker boxes need a writable fs (tool scratch, sqlmap output, ~/.bash_history) and
// more headroom than a lab; still no extra Linux caps and no privilege escalation.
const RUNTIME = { memoryMb: 512, pidsLimit: 512 };

const expiryOverride = new Map(); // containerId -> expiresAt(ms)

function genToken() { return crypto.randomBytes(5).toString('hex'); }

async function imageExists(image) {
  try { await docker.getImage(image).inspect(); return true; } catch { return false; }
}

// All attacker boxes this manager owns (running or not).
async function listBoxes() {
  return docker.listContainers({ all: true, filters: JSON.stringify({ label: ['zaplabs.attacker=1'] }) });
}

function labelExpiry(c) {
  const o = expiryOverride.get(c.Id);
  if (o) return o;
  const fromLabel = Number(c.Labels?.['zaplabs.expires']);
  return Number.isFinite(fromLabel) ? fromLabel : 0;
}

function describe(c) {
  return {
    id: c.Id,
    userId: c.Labels?.['zaplabs.user'],
    url: c.Labels?.['zaplabs.url'] || null,
    target: c.Labels?.['zaplabs.target'] || null,
    status: c.State,
    expiresAt: labelExpiry(c),
  };
}

async function findForUser(userId, { runningOnly = false } = {}) {
  const list = await listBoxes();
  const match = list.filter((c) =>
    c.Labels?.['zaplabs.user'] === String(userId) && (!runningOnly || c.State === 'running'));
  if (!match.length) return null;
  // Prefer a running box, else the most recently created.
  match.sort((a, b) => {
    const ar = a.State === 'running' ? 1 : 0, br = b.State === 'running' ? 1 : 0;
    return ar !== br ? br - ar : (b.Created || 0) - (a.Created || 0);
  });
  return describe(match[0]);
}

// Pick a free host port across ALL containers (not just ours) so we never clash with a lab.
async function pickPort() {
  const list = await docker.listContainers({ all: true });
  const used = new Set();
  for (const c of list) for (const p of c.Ports || []) if (p.PublicPort) used.add(p.PublicPort);
  for (let i = 0; i < 60; i++) {
    const port = Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1)) + PORT_MIN;
    if (!used.has(port)) return port;
  }
  throw new Error('No free port available');
}

async function removeBox(id) {
  expiryOverride.delete(id);
  try { await docker.getContainer(id).remove({ force: true, v: true }); } catch { /* already gone */ }
}

// Make a lab URL reachable from INSIDE the attacker container: a lab published on the
// host as http://localhost:34xxx is reached via the Docker host gateway. Leaves any
// non-localhost target (e.g. a traefik hostname) untouched.
function reachableTarget(target) {
  if (!target) return '';
  return String(target).replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/i, '$1host.docker.internal');
}

// Serialize launches (capacity check + create/start are otherwise a TOCTOU window).
let chain = Promise.resolve();
function withLock(fn) {
  const prev = chain;
  let done;
  chain = new Promise((r) => { done = r; });
  return prev.then(fn).finally(done);
}

async function launch(userId, target) {
  if (!(await imageExists(IMAGE)))
    throw Object.assign(new Error(`Image ${IMAGE} not built`), { code: 'IMAGE_MISSING' });
  return withLock(() => launchLocked(userId, target));
}

async function launchLocked(userId, target) {
  // One box per user: reuse a running one.
  const existing = await findForUser(userId, { runningOnly: true });
  if (existing) return { ...existing, reused: true };

  // Clear any stale exited box for this user.
  const stale = await findForUser(userId);
  if (stale) await removeBox(stale.id);

  const running = (await listBoxes()).filter((c) => c.State === 'running');
  if (running.length >= MAX_BOXES)
    throw Object.assign(new Error(`Attacker consoles are at capacity (${MAX_BOXES}) — try again shortly`), { code: 'CAP_GLOBAL' });

  const reachable = reachableTarget(target);
  const expiresAt = Date.now() + TTL_MS;

  let container = null, port;
  for (let attempt = 1; ; attempt++) {
    port = await pickPort();
    try {
      container = await docker.createContainer({
        Image: IMAGE,
        Env: [`PORT=3000`, `TARGET=${reachable}`],
        Labels: {
          'zaplabs.attacker': '1',
          'zaplabs.user': String(userId),
          'zaplabs.url': `http://localhost:${port}`,
          'zaplabs.target': target || '',
          'zaplabs.expires': String(expiresAt),
        },
        ExposedPorts: { [CONTAINER_PORT]: {} },
        HostConfig: {
          PortBindings: { [CONTAINER_PORT]: [{ HostPort: String(port) }] },
          // Reach host-published lab ports from inside the container.
          ExtraHosts: ['host.docker.internal:host-gateway'],
          Memory: RUNTIME.memoryMb * 1024 * 1024,
          NanoCpus: 5 * 1e8, // 0.5 vCPU
          PidsLimit: RUNTIME.pidsLimit,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          Tmpfs: { '/tmp': '' },
          RestartPolicy: { Name: 'no' },
        },
      });
      await container.start();
      break;
    } catch (e) {
      if (container) { try { await container.remove({ force: true }); } catch { /* ignore */ } container = null; }
      const portClash = /port is already allocated|address already in use|Bind for/i.test(e.message || '');
      if (portClash && attempt < 6) continue;
      throw e;
    }
  }

  expiryOverride.set(container.id, expiresAt);
  return { id: container.id, userId: String(userId), url: `http://localhost:${port}`, target: target || null, status: 'running', expiresAt, reused: false };
}

async function current(userId) { return findForUser(userId, { runningOnly: true }); }

async function terminate(userId) {
  const box = await findForUser(userId);
  if (!box) return false;
  await removeBox(box.id);
  return true;
}

async function extend(userId) {
  const box = await findForUser(userId, { runningOnly: true });
  if (!box) return null;
  const next = Math.max(box.expiresAt, Date.now()) + EXTEND_MS;
  expiryOverride.set(box.id, next);
  return { ...box, expiresAt: next };
}

async function reap() {
  const now = Date.now();
  for (const c of await listBoxes()) {
    const exp = labelExpiry(c);
    if (exp && exp < now) await removeBox(c.Id);
  }
}

function startReaper(intervalMs = 30 * 1000) {
  reap().catch(() => {});
  return setInterval(() => reap().catch(() => {}), intervalMs);
}

async function imageBuilt() { return imageExists(IMAGE); }

module.exports = {
  launch, current, terminate, extend, startReaper, imageBuilt, reachableTarget,
  IMAGE, TTL_MS,
};
