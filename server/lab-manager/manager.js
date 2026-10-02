// Lab manager — the orchestration backbone. Turns a "launch" request into a
// per-user, hardened, TTL'd Docker container and hands back a URL. Docker itself
// is the registry: every managed container carries `zaplabs.*` labels, so state
// survives a manager restart (reconciled by listing containers). Expiry is kept
// in a small in-memory map (labels are immutable on a running container) seeded
// from the label on discovery, so it also survives restarts.
//
// Routing has two modes (env ROUTING_MODE):
//   port    (default) — publish a host port; URL = http://localhost:<port>.
//                       Zero dependencies, great for local single-host dev.
//   traefik           — no host port; container joins an internal network and
//                       carries Traefik labels; URL = http://lab-<id>-<token>.<domain>.
//                       For real deployments (one entry point + TLS + isolation).
const crypto = require('crypto');
const { docker } = require('./docker');
const metrics = require('../metrics');
const log = require('../obs-log');
// Single server-side catalog (points/flag/container infra). `container.isolated`
// puts the container on a dedicated segmented network with outbound NAT disabled
// (no internet egress on a standard Docker host; on Docker Desktop/WSL2 the
// segmentation applies but egress isn't fully blocked — full no-egress lands with
// Traefik's internal network). Use it for labs where an exploited container
// reaching the internet is a risk (SSRF, command injection, bots on localhost).
const CATALOG = require('../labs');

const TTL_MS = 30 * 60 * 1000;      // 30 min default lifetime
const EXTEND_MS = 15 * 60 * 1000;   // +15 min per extend
const PORT_MIN = 34000;
const PORT_MAX = 34999;
const CONTAINER_PORT = '3000/tcp';

const ROUTING_MODE = process.env.ROUTING_MODE === 'traefik' ? 'traefik' : 'port';
// Which host interface published lab ports bind to. Default 127.0.0.1 = local-only (the browser
// runs on the Docker host, so localhost still works; nothing on the LAN can reach the labs). For a
// real deployment where the browser is REMOTE from the Docker host, set PUBLISH_IP=0.0.0.0 (and put
// TLS/auth in front) or use ROUTING_MODE=traefik.
const PUBLISH_IP = process.env.PUBLISH_IP || '127.0.0.1';
const LAB_NETWORK = process.env.LAB_NETWORK || 'zaplabs_net';
const ISOLATED_NETWORK = process.env.LAB_ISOLATED_NETWORK || 'zaplabs_isolated';
const LAB_DOMAIN = process.env.LAB_DOMAIN || 'labs.local';
const _TRAEFIK_PORT = String(process.env.TRAEFIK_PORT || '80');
const ATTACKER_NETWORK = process.env.ATTACKER_NETWORK || 'zaplabs_attacker';

// Resource guardrails: never run more than MAX_INSTANCES containers on the host,
// nor more than MAX_PER_USER per user. Reusing an existing instance for the same
// (user, lab) never counts against these — only creating a NEW container does.
const MAX_INSTANCES = Number(process.env.MAX_INSTANCES || 20);
const MAX_PER_USER = Number(process.env.MAX_INSTANCES_PER_USER || 3);

// containerId -> expiresAt(ms). Seeded from the zaplabs.expires label on discovery.
const expiryOverride = new Map();
// Token → Docker container IP (for the proxy route). Populated on launch.
const tokenToIp = new Map();

// Background-launch failures, keyed "userId:labId" -> { error, code, at }. The launch
// route ACKs a new box with 202 and creates the container in the BACKGROUND (so the POST
// isn't held open across the veth churn that aborts it in Chrome). If that background
// create throws, there's no open request to reject — the client is polling GET /current.
// So we stash the reason here and let /current report it, turning a silent poll timeout
// into an actionable error. Entries self-expire (a later attempt supersedes an old one).
const launchFailures = new Map();
const FAILURE_TTL_MS = 2 * 60 * 1000;
const failureKey = (userId, labId) => `${userId}:${labId}`;
function noteLaunchFailure(userId, labId, err) {
  launchFailures.set(failureKey(userId, labId), {
    error: (err && err.message) || 'Launch failed',
    code: (err && err.code) || null,
    at: Date.now(),
  });
}
function getLaunchFailure(userId, labId) {
  const f = launchFailures.get(failureKey(userId, labId));
  if (!f) return null;
  if (Date.now() - f.at > FAILURE_TTL_MS) { launchFailures.delete(failureKey(userId, labId)); return null; }
  return f;
}
function clearLaunchFailure(userId, labId) {
  launchFailures.delete(failureKey(userId, labId));
}

function imageFor(labId) {
  return CATALOG[labId]?.container?.image || null;
}
function slugFor(labId) {
  return CATALOG[labId]?.container?.slug || `lab${labId}`;
}
function isolatedFor(labId) {
  return !!CATALOG[labId]?.container?.isolated;
}
// Per-lab runtime hardening, merged over the default profile. Most labs run the
// tightest profile (128MB, read-only rootfs). A lab that needs more — e.g. lab 03
// embeds a real PostgreSQL and must write PGDATA — declares an override in
// labs.js (container.runtime). CPU stays fixed at 0.5 vCPU for all.
const DEFAULT_RUNTIME = { memoryMb: 128, pidsLimit: 128, readonlyRootfs: true };
function runtimeFor(labId) {
  return { ...DEFAULT_RUNTIME, ...(CATALOG[labId]?.container?.runtime || {}) };
}
function genFlag(labId) {
  return `FLAG{${slugFor(labId)}_${crypto.randomBytes(16).toString('hex')}}`;
}
function genToken() {
  // 128-bit proxy capability: the token is the ONLY auth on the proxy route for
  // plain browser navigations (no Authorization header), so 40-bit was enumerable.
  return crypto.randomBytes(16).toString('hex');
}

async function imageExists(image) {
  try {
    await docker.getImage(image).inspect();
    return true;
  } catch {
    return false;
  }
}

// All containers this manager owns (running or not).
async function listManaged() {
  return docker.listContainers({
    all: true,
    filters: JSON.stringify({ label: ['zaplabs.managed=1'] }),
  });
}

function labelExpiry(c) {
  const override = expiryOverride.get(c.Id);
  if (override) return override;
  const fromLabel = Number(c.Labels?.['zaplabs.expires']);
  return Number.isFinite(fromLabel) ? fromLabel : 0;
}

function describe(c) {
  // Direct hostname (traefik mode): the Host() rule on the router label.
  // Router names are random per launch, so scan all router-rule labels.
  // Null in port mode (no Traefik) — the client hides the direct link then.
  let host = null;
  for (const [k, v] of Object.entries(c.Labels || {})) {
    if (!/^traefik\.http\.routers\..+\.rule$/.test(k)) continue;
    const m = String(v || '').match(/^Host\(`([^`]+)`\)$/);
    if (m) { host = m[1]; break; }
  }
  return {
    id: c.Id,
    labId: Number(c.Labels?.['zaplabs.lab']),
    userId: c.Labels?.['zaplabs.user'],
    level: c.Labels?.['zaplabs.level'] || 'low',
    url: c.Labels?.['zaplabs.url'] || null,
    host,
    status: c.State, // 'running', 'exited', ...
    expiresAt: labelExpiry(c),
  };
}

// Among duplicate matches for one (user, lab) — e.g. a fresh running box plus a leftover
// exited one — prefer a running container, then the most recently created. Prevents
// acting on a stale container's old flag/level when a live instance also exists.
function pickBest(matches) {
  return [...matches].sort((a, b) => {
    const ar = a.State === 'running' ? 1 : 0;
    const br = b.State === 'running' ? 1 : 0;
    if (ar !== br) return br - ar;
    return (b.Created || 0) - (a.Created || 0);
  })[0];
}

function matchesUserLab(c, userId, labId, runningOnly) {
  return (
    c.Labels?.['zaplabs.user'] === userId &&
    Number(c.Labels?.['zaplabs.lab']) === Number(labId) &&
    (!runningOnly || c.State === 'running')
  );
}

async function findForUserLab(userId, labId, { runningOnly = false, allContainers } = {}) {
  const list = allContainers || await listManaged();
  const match = list.filter((c) => matchesUserLab(c, userId, labId, runningOnly));
  return match.length ? describe(pickBest(match)) : null;
}

async function pickPort(allContainers) {
  const list = allContainers || await listManaged();
  const used = new Set();
  for (const c of list) for (const p of c.Ports || []) if (p.PublicPort) used.add(p.PublicPort);
  for (let i = 0; i < 50; i++) {
    const port = Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1)) + PORT_MIN;
    if (!used.has(port)) return port;
  }
  throw new Error('No free port available');
}

// Ensure a named bridge network exists. Idempotent. `opts` are driver options
// (e.g. disabling masquerade for an egress-restricted isolated network).
async function ensureBridge(name, opts = {}) {
  const nets = await docker.listNetworks({ filters: JSON.stringify({ name: [name] }) });
  if (nets.find((n) => n.Name === name)) return;
  try {
    await docker.createNetwork({ Name: name, Driver: 'bridge', Options: opts });
  } catch (e) {
    if (!/already exists/i.test(e.message || '')) throw e;
  }
}

// Ensure the internal lab network exists (traefik mode only). Idempotent.
let networkEnsured = false;
async function ensureNetwork() {
  if (ROUTING_MODE !== 'traefik' || networkEnsured) return;
  await ensureBridge(LAB_NETWORK);
  networkEnsured = true;
}

// Ensure the isolated (egress-restricted) network for `isolated: true` labs.
// masquerade off = no outbound NAT → no internet egress on a standard Docker
// host (Docker Desktop/WSL2 doesn't fully honor this, but the segmentation from
// the host + other labs still applies). Idempotent.
let isolatedEnsured = false;
async function ensureIsolatedNetwork() {
  if (isolatedEnsured) return;
  await ensureBridge(ISOLATED_NETWORK, { 'com.docker.network.bridge.enable_ip_masquerade': 'false' });
  isolatedEnsured = true;
}

// Build per-mode routing: the container's HostConfig bits, extra labels, and the
// public URL to hand back. Isolated labs (port mode) join the segmented network.
async function buildRouting(labId, allContainers) {
  if (ROUTING_MODE === 'traefik') {
    await ensureNetwork();
    const token = genToken();
    const host = `lab-${labId}-${token}.${LAB_DOMAIN}`;
    // Router name is decoupled from the proxy token: the token must appear only
    // in the proxy URL path + container label, never in routable names (Traefik
    // dashboard, Host rules, and CT logs for per-host certs all leak names).
    const router = `lab-${labId}-${crypto.randomBytes(4).toString('hex')}`;
    const _appUrl = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
    const url = `/api/labs/proxy/${token}/`;
    return {
      url,
      token,
      host,
      hostConfig: { NetworkMode: LAB_NETWORK },
      exposedPorts: { [CONTAINER_PORT]: {} },
      labels: {
        'traefik.enable': 'true',
        [`traefik.http.routers.${router}.rule`]: `Host(\`${host}\`)`,
        [`traefik.http.routers.${router}.entrypoints`]: 'web',
        [`traefik.http.services.${router}.loadbalancer.server.port`]: '3000',
      },
    };
  }
  // port mode: publish a host port; isolated labs sit on the segmented network.
  const port = await pickPort(allContainers);
  const hostConfig = { PortBindings: { [CONTAINER_PORT]: [{ HostIp: PUBLISH_IP, HostPort: String(port) }] } };
  if (isolatedFor(labId)) {
    await ensureIsolatedNetwork();
    hostConfig.NetworkMode = ISOLATED_NETWORK;
  }
  return {
    url: `http://localhost:${port}`,
    hostConfig,
    exposedPorts: { [CONTAINER_PORT]: {} },
    labels: {},
  };
}

async function removeContainer(id) {
  expiryOverride.delete(id);
  try {
    // v:true also drops the container's anonymous volumes — e.g. lab 03's base
    // postgres image declares a VOLUME we don't use; without this they'd pile up.
    await docker.getContainer(id).remove({ force: true, v: true });
  } catch { /* already gone */ }
}

// Serialize launches: the capacity check (running-count) and the container create/start
// are otherwise a TOCTOU window — two concurrent launches can both pass the cap check and
// overshoot MAX_INSTANCES / MAX_PER_USER. Single-process manager, so one in-proc lock that
// chains launches is sufficient (and container start is only ~1–2s). Also incidentally
// closes the reuse race for the same (user, lab).
let launchChain = Promise.resolve();
function withLaunchLock(fn) {
  const prev = launchChain;
  let done;
  launchChain = new Promise((r) => { done = r; }); // never rejects — released in finally
  return prev.then(fn).finally(done);
}

// Fast, container-free pre-flight for the launch route. Returns `{ reuse }` where
// `reuse` is an already-running instance (reused with NO new container — no host
// network churn) or null when a genuinely new container must be created. Throws the
// same coded errors as launch() (NO_IMAGE / IMAGE_MISSING / CAP_GLOBAL / CAP_USER) so
// the route can answer those synchronously. The authoritative, race-safe versions of
// the reuse + capacity checks still run inside launchLocked under the launch lock —
// this is only a UX gate that lets us ACK a new launch (202) BEFORE creating the
// container, so the POST isn't held open across the veth churn that aborts it in the
// browser (net::ERR_NETWORK_CHANGED).
async function precheck(userId, labId) {
  const image = imageFor(labId);
  if (!image) throw Object.assign(new Error('This lab has no container yet'), { code: 'NO_IMAGE' });
  if (!(await imageExists(image)))
    throw Object.assign(new Error(`Image ${image} not built`), { code: 'IMAGE_MISSING' });

  const reuse = await findForUserLab(userId, labId, { runningOnly: true });
  if (reuse) return { reuse: { ...reuse, reused: true } };

  const running = (await listManaged()).filter((c) => c.State === 'running');
  if (running.length >= MAX_INSTANCES)
    throw Object.assign(new Error(`Server is at capacity (${MAX_INSTANCES} labs running) — try again shortly`), { code: 'CAP_GLOBAL' });
  if (running.filter((c) => c.Labels?.['zaplabs.user'] === String(userId)).length >= MAX_PER_USER)
    throw Object.assign(new Error(`You already have ${MAX_PER_USER} labs running — terminate one first`), { code: 'CAP_USER' });

  return { reuse: null };
}

// Launch (or return the existing running instance) for (user, lab).
async function launch(userId, labId, level) {
  // A new attempt supersedes any recorded failure from a previous one.
  clearLaunchFailure(userId, labId);
  const image = imageFor(labId);
  if (!image) throw Object.assign(new Error('This lab has no container yet'), { code: 'NO_IMAGE' });
  if (!(await imageExists(image)))
    throw Object.assign(new Error(`Image ${image} not built`), { code: 'IMAGE_MISSING' });

  const { result, container } = await withLaunchLock(() => launchLocked(userId, labId, level));
  // Health-gate a freshly created box so we don't hand back a URL for a lab whose app
  // (or bundled DB) is still booting. Done OUTSIDE the launch lock so the wait doesn't
  // stall other users' launches. Reused instances are already up, so skip.
  if (container) await waitHealthy(container);
  return result;
}

// Wait until the just-started container reports healthy, using the image's Docker
// HEALTHCHECK. If the image declares none there's nothing to poll, so return at once.
// Best-effort with a cap: a slow boot still resolves (we return the still-booting box)
// rather than blocking the launch indefinitely.
async function waitHealthy(container, { timeoutMs = 15000, intervalMs = 400 } = {}) {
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

// The capacity-gated critical section; only ever runs under withLaunchLock.
async function launchLocked(userId, labId, level) {
  const image = imageFor(labId);

  // Fetch all managed containers ONCE — reused by reuse check, stale cleanup,
  // capacity check, and port selection (avoids 3 redundant Docker API calls).
  const allContainers = await listManaged();

  // One instance per (user, lab): reuse if already running.
  const existing = await findForUserLab(userId, labId, { runningOnly: true, allContainers });
  if (existing) return { result: { ...existing, reused: true }, container: null };

  // Clear any stale exited container for this pair before creating a new one.
  const stale = await findForUserLab(userId, labId, { allContainers });
  if (stale) await removeContainer(stale.id);

  // Capacity guardrails (only creating a NEW container is gated).
  const running = allContainers.filter((c) => c.State === 'running');
  if (running.length >= MAX_INSTANCES)
    throw Object.assign(new Error(`Server is at capacity (${MAX_INSTANCES} labs running) — try again shortly`), { code: 'CAP_GLOBAL' });
  if (running.filter((c) => c.Labels?.['zaplabs.user'] === String(userId)).length >= MAX_PER_USER)
    throw Object.assign(new Error(`You already have ${MAX_PER_USER} labs running — terminate one first`), { code: 'CAP_USER' });

  const lvl = ['low', 'medium', 'high', 'impossible'].includes(level) ? level : 'low';
  const flag = genFlag(labId);
  const expiresAt = Date.now() + TTL_MS;
  const rt = runtimeFor(labId);

  // pickPort() has a check-then-use gap: two concurrent launches can pick the same
  // host port and the second start() fails with "port is already allocated".
  // Rebuild routing (fresh port) and retry a few times to close that race.
  let container = null;
  let routing;
  for (let attempt = 1; ; attempt++) {
    routing = await buildRouting(labId, allContainers);
    try {
      container = await docker.createContainer({
        Image: image,
        Env: [`SEC_LEVEL=${lvl}`, `FLAG=${flag}`, 'PORT=3000'],
        Labels: {
          'zaplabs.managed': '1',
          'zaplabs.user': String(userId),
          'zaplabs.lab': String(labId),
          'zaplabs.level': lvl,
          // ACCEPTED RISK (documented): the per-instance flag lives in a container
          // label so the control plane can score without exec'ing into the box.
          // Labels are visible to anyone with Docker API access (docker inspect,
          // Traefik dashboard) — i.e. the HOST OPERATOR, never lab tenants: tenants
          // have no socket mount, no API route, and (with lab-tenants-firewall.sh
          // applied) no L2 path to another container's metadata. If the operator
          // set is ever untrusted, move flags to per-instance files fetched over
          // the container network instead.
          'zaplabs.flag': flag,
          'zaplabs.url': routing.url,
          'zaplabs.expires': String(expiresAt),
          ...(routing.token ? { 'zaplabs.token': routing.token } : {}),
          ...routing.labels,
        },
        ExposedPorts: routing.exposedPorts,
        HostConfig: {
          ...routing.hostConfig,
          Memory: rt.memoryMb * 1024 * 1024,
          MemorySwap: rt.memoryMb * 1024 * 1024, // swap cap == memory cap: no swap.
          // Without a swap cap a container can spill into host swap and evade the
          // Memory limit; without a tmpfs size it can fill host RAM via /tmp (any
          // RCE lab could DoS the host). 64m holds exploits + tooling comfortably.
          NanoCpus: 5 * 1e8, // 0.5 vCPU
          PidsLimit: rt.pidsLimit,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          ReadonlyRootfs: rt.readonlyRootfs,
          Tmpfs: { '/tmp': 'size=64m,mode=1777' },
          RestartPolicy: { Name: 'no' },
        },
      });
      await container.start();
      // In traefik mode, connect the lab to the attacker network so the attacker console
      // can reach it directly (labs are on zaplabs_net for Traefik, but the attacker box
      // sits on zaplabs_attacker — this bridge lets it reach the lab's container IP).
      if (ROUTING_MODE === 'traefik') {
        try {
          const attackerNet = docker.getNetwork(ATTACKER_NETWORK);
          await attackerNet.connect({ Container: container.id });
        } catch { /* best-effort — lab still works via Traefik if this fails */ }
      }
      break;
    } catch (e) {
      if (container) { try { await container.remove({ force: true }); } catch { /* ignore */ } container = null; }
      const portClash = /port is already allocated|address already in use|Bind for/i.test(e.message || '');
      if (portClash && attempt < 5) continue; // race — try a different port
      throw e;
    }
  }

  expiryOverride.set(container.id, expiresAt);
  // Store the container's Docker IP in memory for the proxy route (traefik mode).
  if (ROUTING_MODE === 'traefik' && routing.token) {
    try {
      const info = await container.inspect();
      const networks = info.NetworkSettings?.Networks || {};
      for (const net of Object.values(networks)) {
        if (net.IPAddress) {
          tokenToIp.set(routing.token, net.IPAddress);
          break;
        }
      }
    } catch { /* best-effort — proxy will fail gracefully */ }
  }
  return {
    result: {
      id: container.id,
      labId: Number(labId),
      userId: String(userId),
      level: lvl,
      url: routing.url,
      host: routing.host || null,
      status: 'running',
      expiresAt,
      reused: false,
    },
    container,
  };
}

async function current(userId, labId) {
  return findForUserLab(userId, labId, { runningOnly: true });
}

// All of one user's RUNNING lab instances, sanitized (no flag / container id) — the
// dashboard attacker console lists these as the targets you can attack.
async function listForUser(userId) {
  const list = await listManaged();
  return list
    .filter((c) => c.State === 'running' && c.Labels?.['zaplabs.user'] === String(userId))
    .map(describe)
    .map((d) => ({ labId: d.labId, url: d.url, level: d.level, expiresAt: d.expiresAt }));
}

// All managed instances, sanitized for an admin overview (no flags, no container ids).
async function listInstances() {
  const list = await listManaged();
  return list.map(describe).map((d) => ({
    labId: d.labId, userId: d.userId, level: d.level, status: d.status, expiresAt: d.expiresAt,
  }));
}

async function terminate(userId, labId) {
  const inst = await findForUserLab(userId, labId);
  if (!inst) return false;
  await removeContainer(inst.id);
  return true;
}

async function extend(userId, labId) {
  const inst = await findForUserLab(userId, labId, { runningOnly: true });
  if (!inst) return null;
  const next = Math.max(inst.expiresAt, Date.now()) + EXTEND_MS;
  expiryOverride.set(inst.id, next);
  return { ...inst, expiresAt: next };
}

// The flag a submission for (user, lab) must match — read from the live instance.
async function flagForUserLab(userId, labId) {
  const meta = await instanceMeta(userId, labId);
  return meta?.flag || null;
}

// The live instance's flag AND the difficulty it was launched at. The level is
// SERVER-AUTHORITATIVE for per-level scoring — it comes from the container's
// label, not the client, so a player can't claim a level they didn't launch.
async function instanceMeta(userId, labId) {
  const list = await listManaged();
  const matches = list.filter((c) => matchesUserLab(c, userId, labId, false));
  if (!matches.length) return null;
  // Prefer the live instance's flag/level over any stale leftover (see pickBest).
  const match = pickBest(matches);
  return {
    id: match.Id,
    flag: match.Labels?.['zaplabs.flag'] || null,
    level: match.Labels?.['zaplabs.level'] || 'low',
  };
}

// Reaper: remove expired containers. Runs on an interval + once at boot.
async function reap() {
  const now = Date.now();
  const list = await listManaged();
  for (const c of list) {
    const exp = labelExpiry(c);
    if (exp && exp < now) {
      await removeContainer(c.Id);
      metrics.inc('zaplabs_lab_reaper_evictions_total');
      log.info('lab.reaped', { labId: Number(c.Labels?.['zaplabs.lab']), userId: c.Labels?.['zaplabs.user'] });
    }
  }
}

function startReaper(intervalMs = 30 * 1000) {
  reap().catch(() => {});
  return setInterval(() => reap().catch(() => {}), intervalMs);
}

// Preflight: which declared lab images are NOT built locally? A missing image means
// that lab's launch fails with IMAGE_MISSING, so surface it loudly at boot with the
// fix. Returns the list of missing "image (lab N)" strings.
async function missingImages() {
  const missing = [];
  for (const [id, l] of Object.entries(CATALOG)) {
    const img = l.container?.image;
    if (img && !(await imageExists(img))) missing.push(`${img} (lab ${id})`);
  }
  return missing;
}

// One-time boot init (ensures the lab network in traefik mode; reports missing images).
async function init() {
  if (ROUTING_MODE === 'traefik') await ensureNetwork();
  try {
    const missing = await missingImages();
    if (missing.length) {
      console.warn(`[lab-manager] ${missing.length} lab image(s) not built — launches will fail for: ${missing.join(', ')}`);
      console.warn('[lab-manager] build them with:  bash labs/build-all.sh');
    }
  } catch { /* Docker may be unavailable at boot; ignore */ }
}

// Find a running container by its routing token (for the proxy route).
async function findByToken(token) {
  // Fast path: check in-memory map first.
  const ip = tokenToIp.get(token);
  if (ip) {
    const list = await listManaged();
    const c = list.find((x) => x.State === 'running' && x.Labels?.['zaplabs.token'] === token);
    if (c) return { ...describe(c), ip };
  }
  // Slow path: scan all containers (covers labs launched before this code change).
  const list = await listManaged();
  const c = list.find((x) => x.State === 'running' && x.Labels?.['zaplabs.token'] === token);
  if (!c) return null;
  // Extract IP from Docker inspect.
  let containerIp = ip || null;
  if (!containerIp) {
    try {
      const info = await docker.getContainer(c.Id).inspect();
      const networks = info.NetworkSettings?.Networks || {};
      for (const net of Object.values(networks)) {
        if (net.IPAddress) { containerIp = net.IPAddress; break; }
      }
      if (containerIp) tokenToIp.set(token, containerIp);
    } catch { /* best-effort */ }
  }
  return { ...describe(c), ip: containerIp };
}

module.exports = {
  imageFor, precheck, launch, current, listForUser, terminate, extend, flagForUserLab, instanceMeta,
  listInstances, startReaper, init, missingImages, TTL_MS,
  noteLaunchFailure, getLaunchFailure, clearLaunchFailure,
  routingMode: ROUTING_MODE, labNetwork: LAB_NETWORK, attackerNetwork: ATTACKER_NETWORK,
  pickBest, // exported for unit testing (instance selection among duplicates)
  genToken, // exported for unit testing (proxy token entropy)
  docker, findByToken, // exported for the proxy route
};
