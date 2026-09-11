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

const TTL_MS = Number(process.env.ATTACKER_TTL_MS || 30 * 60 * 1000); // 30 min
const EXTEND_MS = 15 * 60 * 1000;
const PORT_MIN = 35000;   // above the labs' 34xxx band to reduce contention
const PORT_MAX = 35999;
const CONTAINER_PORT = '3000/tcp';
const MAX_BOXES = Number(process.env.MAX_ATTACKERS || 10);
// Bind published console ports to localhost only (see lab-manager PUBLISH_IP): the box is
// reachable from the browser on the Docker host but not from the LAN. On top of the per-box
// token, this closes network exposure for a local/single-host deploy. (On Docker Desktop the
// console still reaches labs via host.docker.internal even when both are bound to 127.0.0.1 —
// verified. On a native Linux host in port mode you'd set PUBLISH_IP=0.0.0.0 or use traefik.)
const PUBLISH_IP = process.env.PUBLISH_IP || '127.0.0.1';
// Dedicated user-defined bridge for attacker boxes, so they're network-segmented from the lab
// containers (which sit on the default bridge / zaplabs_isolated) rather than sharing one flat
// network. NB: this segments container↔container traffic; it does NOT block internet egress — a
// normal bridge still NATs out, and true egress control needs host firewall rules (same caveat as
// a lab's `isolated` flag). Boxes still reach host-published lab ports via host.docker.internal.
const ATTACKER_NETWORK = process.env.ATTACKER_NETWORK || 'zaplabs_attacker';
let networkEnsured = false;
async function ensureNetwork() {
  if (networkEnsured) return;
  try {
    const nets = await docker.listNetworks({ filters: JSON.stringify({ name: [ATTACKER_NETWORK] }) });
    if (!nets.some((n) => n.Name === ATTACKER_NETWORK)) {
      await docker.createNetwork({ Name: ATTACKER_NETWORK, Driver: 'bridge', CheckDuplicate: true });
    }
    networkEnsured = true;
  } catch (e) {
    if (/already exists/i.test(e.message || '')) { networkEnsured = true; return; }
    throw e;
  }
}

// Two console flavours, both serving on container port 3000 (so routing is identical):
//   terminal — a ttyd text terminal + CLI toolkit. Light: 512 MB.
//   desktop  — a full noVNC Linux desktop (Burp CE + ZAP + Firefox + CLI). Heavy: 2 GB +
//              a bigger /dev/shm for the browser. Both need a writable fs (no readonly rootfs)
//              but keep cap-drop ALL + no-new-privileges.
const VARIANTS = {
  terminal: { image: process.env.ATTACKER_IMAGE || 'zaplabs/attacker',                 memoryMb: 512,  pidsLimit: 512,  shmMb: 64 },
  desktop:  { image: process.env.ATTACKER_DESKTOP_IMAGE || 'zaplabs/attacker-desktop',  memoryMb: 2048, pidsLimit: 1024, shmMb: 512 },
};
function normalizeVariant(v) { return VARIANTS[v] ? v : 'terminal'; }
function specForVariant(v) { return VARIANTS[normalizeVariant(v)]; }

const expiryOverride = new Map(); // containerId -> expiresAt(ms)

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
    variant: c.Labels?.['zaplabs.variant'] || 'terminal',
    token: c.Labels?.['zaplabs.token'] || null,
    imageId: c.ImageID || null, // to detect a box running a now-stale (rebuilt) image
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
// host as http://localhost:34xxx is reached via the Docker host gateway. Relative paths
// (traefik-mode proxy URLs like /api/labs/proxy/<token>/) are rewritten to an absolute
// URL via the platform on host.docker.internal so the container's browser can load them.
function reachableTarget(target) {
  if (!target) return '';
  const t = String(target);
  // Relative proxy URL (traefik mode) → absolute URL through the platform on the host gateway.
  if (t.startsWith('/')) {
    const port = process.env.PORT || 3000;
    return `http://host.docker.internal:${port}${t}`;
  }
  return t.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/i, '$1host.docker.internal');
}

// Serialize launches (capacity check + create/start are otherwise a TOCTOU window).
let chain = Promise.resolve();
function withLock(fn) {
  const prev = chain;
  let done;
  chain = new Promise((r) => { done = r; });
  return prev.then(fn).finally(done);
}

async function launch(userId, target, variant) {
  const vk = normalizeVariant(variant);
  const spec = specForVariant(vk);
  if (!(await imageExists(spec.image)))
    throw Object.assign(new Error(`Image ${spec.image} not built`), { code: 'IMAGE_MISSING', variant: vk });
  return withLock(() => launchLocked(userId, target, vk, spec));
}

async function launchLocked(userId, target, vk, spec) {
  // One box per user. Reuse a running box only when it's the SAME flavour, already points at
  // the requested target (or no new target was asked for), AND runs the CURRENT image. The
  // target is baked into the container (env/MOTD/Firefox autostart) at create time and can't
  // be changed on a live box, so a different target means replace. The image check makes a
  // rebuild auto-heal: after `build-desktop.sh`, the next launch replaces a stale box instead
  // of reusing the old one forever (the bug behind "still Java 17 / no target after a fix").
  const reqTarget = target || '';
  let currentImageId = null;
  try { currentImageId = (await docker.getImage(spec.image).inspect()).Id; } catch { /* image just checked to exist */ }
  const existing = await findForUser(userId, { runningOnly: true });
  const sameTarget = !reqTarget || (existing && existing.target === reqTarget);
  const sameImage = !currentImageId || !existing || existing.imageId === currentImageId;
  if (existing && existing.variant === vk && sameTarget && sameImage) return { ...existing, reused: true };
  if (existing) await removeBox(existing.id);

  // Clear any stale exited box for this user.
  const stale = await findForUser(userId);
  if (stale) await removeBox(stale.id);

  const running = (await listBoxes()).filter((c) => c.State === 'running');
  if (running.length >= MAX_BOXES)
    throw Object.assign(new Error(`Attacker consoles are at capacity (${MAX_BOXES}) — try again shortly`), { code: 'CAP_GLOBAL' });

  await ensureNetwork();
  const reachable = reachableTarget(target);
  const expiresAt = Date.now() + TTL_MS;
  // Per-box secret so a box on a guessable host port still needs a capability to use it:
  // the terminal serves ttyd under `/<token>/` (no token → 404); the desktop uses it as the
  // noVNC/VNC password. Only the box's owner ever receives it (in the authed launch response).
  const consoleToken = crypto.randomBytes(16).toString('hex');

  let container = null, port;
  for (let attempt = 1; ; attempt++) {
    port = await pickPort();
    try {
      // In traefik mode the target is a *.labs.localhost hostname. Add it to
      // ExtraHosts so Firefox resolves it to the Docker gateway → Traefik.
      const extraHosts = ['host.docker.internal:host-gateway'];
      if (reachable) {
        try {
          const labHost = new URL(reachable).hostname;
          if (labHost && !['localhost', '127.0.0.1', 'host.docker.internal'].includes(labHost)) {
            extraHosts.push(`${labHost}:host-gateway`);
          }
        } catch { /* not a valid URL — skip */ }
      }
      container = await docker.createContainer({
        Image: spec.image,
        Env: [`PORT=3000`, `TARGET=${reachable}`, `CONSOLE_TOKEN=${consoleToken}`],
        Labels: {
          'zaplabs.attacker': '1',
          'zaplabs.user': String(userId),
          'zaplabs.variant': vk,
          'zaplabs.url': `http://localhost:${port}`,
          'zaplabs.target': target || '',
          'zaplabs.token': consoleToken,
          'zaplabs.expires': String(expiresAt),
        },
        ExposedPorts: { [CONTAINER_PORT]: {} },
        HostConfig: {
          PortBindings: { [CONTAINER_PORT]: [{ HostIp: PUBLISH_IP, HostPort: String(port) }] },
          NetworkMode: ATTACKER_NETWORK, // segment attacker boxes from the lab network
          // Reach host-published lab ports from inside the container.
          ExtraHosts: extraHosts,
          Memory: spec.memoryMb * 1024 * 1024,
          NanoCpus: (vk === 'desktop' ? 15 : 5) * 1e8, // desktop gets 1.5 vCPU (GUI apps), terminal 0.5
          PidsLimit: spec.pidsLimit,
          ShmSize: spec.shmMb * 1024 * 1024, // browsers need a real /dev/shm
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

  // Health-gate: don't hand back a URL until the box's HEALTHCHECK reports healthy, so the SPA
  // never embeds a still-booting console (ttyd binding, or the desktop's Xvfb+XFCE+x11vnc+websockify
  // coming up). Desktop needs much longer than the terminal. Best-effort with a cap — a slow boot
  // still returns (noVNC/ttyd reconnect covers the rest) rather than blocking forever.
  await waitHealthy(container, { timeoutMs: vk === 'desktop' ? 45000 : 12000 });

  expiryOverride.set(container.id, expiresAt);
  return { id: container.id, userId: String(userId), url: `http://localhost:${port}`, target: target || null, variant: vk, token: consoleToken, status: 'running', expiresAt, reused: false };
}

// Poll the just-started container's Docker HEALTHCHECK until healthy (or the cap). If the image
// declares no healthcheck there's nothing to wait on, so return at once.
async function waitHealthy(container, { timeoutMs = 15000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let info;
    try { info = await container.inspect(); } catch { return; } // gone — nothing to wait on
    const health = info.State?.Health?.Status;
    if (!health || health === 'healthy') return; // no healthcheck, or up
    if (Date.now() >= deadline) return;           // give up waiting; return anyway
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// Resolve a per-box token → { port, variant } for the same-origin console proxy. The token is the
// box's capability secret (in the zaplabs.token label); only a running box matches.
async function boxForToken(token) {
  if (!token) return null;
  const list = await listBoxes();
  const c = list.find((x) => x.State === 'running' && x.Labels?.['zaplabs.token'] === String(token));
  if (!c) return null;
  const b = describe(c);
  const port = Number(String(b.url || '').split(':').pop());
  return Number.isFinite(port) ? { port, variant: b.variant, url: b.url } : null;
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

// Soft-release: when the user closes the console overlay (without Terminating), shorten the TTL to a
// short grace so an abandoned box is reaped promptly instead of idling the full TTL. Only ever
// shortens (a reopen within the grace reuses + re-extends). Returns true if a box was released.
const RELEASE_GRACE_MS = Number(process.env.ATTACKER_RELEASE_GRACE_MS || 2 * 60 * 1000);
async function release(userId) {
  const box = await findForUser(userId, { runningOnly: true });
  if (!box) return false;
  const next = Date.now() + RELEASE_GRACE_MS;
  if (next < box.expiresAt) expiryOverride.set(box.id, next);
  return true;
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

async function imageBuilt(variant) { return imageExists(specForVariant(variant).image); }

module.exports = {
  launch, current, terminate, extend, release, startReaper, imageBuilt, reachableTarget,
  specForVariant, normalizeVariant, boxForToken, TTL_MS,
};
