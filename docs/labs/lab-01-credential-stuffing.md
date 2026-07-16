# Lab 01 — Credential Stuffing (Docker web-app lab)

**Module:** `auth` · **Difficulty:** easy · **Points:** 10 · **Lab id:** `1`

Design for the first real containerized lab. Vulnerable target is a Node/TS +
Fastify app; the learner runs an automated login attack, captures a
per-instance flag from the victim's account, and submits it to the existing
control plane.

## Learning objective
Credential stuffing = replaying **leaked username:password pairs** from one
breach against another site, exploiting password reuse. The learner is handed a
"breach dump" combo list, automates it against the login form, finds the one
account that reused its password, logs in, and reads the flag.

## Tech
- **Node.js 20 + TypeScript + Fastify** (server-rendered HTML — the vuln is
  server-side auth, so no React needed here).
- **In-memory user store**, seeded at boot (ephemeral instance → no DB needed).
- **Session:** signed, HttpOnly cookie (`@fastify/cookie` + `@fastify/session`).
- Single image `zaplabs/lab-01`, behavior switched by `SEC_LEVEL` env.

## Pages / routes
| Route | Method | Purpose |
|-------|--------|---------|
| `/` | GET | Login form + short brief. Links to **Download the breach dump** (`/dump.txt`). |
| `/dump.txt` | GET | The provided credential-stuffing combo list (see below). |
| `/login` | POST | The vulnerable auth endpoint. Sets session cookie on success. |
| `/dashboard` | GET | Auth-gated. Shows **the flag** (with a Copy button) + a call-to-action telling the learner to submit it back in ZAP-LABS. |
| `/logout` | POST | Clears session. |
| `/healthz` | GET | Liveness for the manager/Traefik. |

## Data model — decoys + one valid reuse
Seeded at boot. The combo list (`/dump.txt`) is a realistic "other breach":
~200 `email:password` rows. **Exactly one** row's password also works on *this*
app (the victim reused it); the rest are decoys that fail here.

```
users = [
  { email: "j.reyes@corp.local",  password: <victim_pw>, victim: true  },  // flag holder
  { email: "a.chen@corp.local",   password: random,      victim: false },
  { email: "m.okafor@corp.local", password: random,      victim: false },
  ... a handful more decoy accounts ...
]
```
- `dump.txt` contains `j.reyes@corp.local:<victim_pw>` buried among ~200 wrong
  pairs (including near-misses and other users' *wrong* passwords).
- The victim password is **weak/common** (e.g. from a top-1000 list) to keep it
  "easy," but only the victim account accepts it.

## Security levels (`SEC_LEVEL` = low | medium | high)
One image, three behaviors — mirrors the `security` block already in
`js/labs-data.js` for lab 1.

| Level | Behavior | What it teaches |
|-------|----------|-----------------|
| **low** | No rate limit, no CAPTCHA. Unlimited `/login` attempts. | Baseline: fast automated stuffing just works. |
| **medium** | **Rate limit 10/min per IP** (`@fastify/rate-limit`). 11th attempt → `429`. | Must throttle / slow the attack; naive tools get blocked. |
| **high** | Rate limit **+ CAPTCHA** required after 5 failures (a simple math/token CAPTCHA field on the form, validated server-side). | Automation is broken without solving the challenge each round. |

The vulnerable core (accepting a valid leaked cred) is identical across levels —
only the **anti-automation controls** change, which is the real lesson.

## Dynamic flag
- `lab-manager` generates `FLAG{cred_stuffing_<8-hex>}` per launch and injects it
  as `-e FLAG=...`.
- The app renders `process.env.FLAG` on `/dashboard`, visible **only** to an
  authenticated session for the victim account. The dashboard presents it as a
  capture: the flag string, a **Copy** button, and a clear instruction —
  *"Head back to ZAP-LABS and paste this into the lab's Submit box to score."*
  The container never checks the flag itself; it only reveals it.
- The manager stores that flag on the instance row; the control plane validates
  submissions against it (see integration below). Static `server/labs.js` flag
  for lab 1 is retired once this ships.

## Container image
```dockerfile
# labs/01-credential-stuffing/Dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build            # tsc -> dist/

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production SEC_LEVEL=low PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
USER node                    # non-root
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node", "dist/server.js"]
```

## How `lab-manager` launches it (Dockerode)
Per-user, ephemeral, hardened, TTL-reaped:

```js
docker.createContainer({
  Image: 'zaplabs/lab-01',
  Env: [`SEC_LEVEL=${level}`, `FLAG=${flag}`],
  Labels: {
    'traefik.enable': 'true',
    [`traefik.http.routers.lab-${token}.rule`]: `Host(\`lab-1-${token}.labs.localhost\`)`,
    [`traefik.http.services.lab-${token}.loadbalancer.server.port`]: '3000',
    'zaplabs.user': userId, 'zaplabs.lab': '1', 'zaplabs.expires': expiresAt,
  },
  HostConfig: {
    NetworkMode: 'zaplabs_net',        // internal bridge, no host net
    Memory: 128 * 1024 * 1024,         // 128 MB
    NanoCpus: 5e8,                     // 0.5 vCPU
    PidsLimit: 128,
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges'],
    ReadonlyRootfs: true,
    Tmpfs: { '/tmp': '' },
    RestartPolicy: { Name: 'no' },
  },
});
```
Traefik picks up the labels and serves `lab-1-<token>.labs.localhost`. The
manager returns that URL + `expires_at` to the SPA.

## Intended solution (what the learner does)
1. Launch the lab → get instance URL, open `/`.
2. Download `/dump.txt` (the breach combo list).
3. Automate `/login` with the list — e.g.
   `ffuf`, `hydra http-post-form`, or a short Python `requests` loop.
4. **low:** runs to completion in seconds. **medium:** must add a delay / cap to
   ~10 req/min. **high:** must solve the CAPTCHA token per round (or realize
   automation is defeated and reason about the one likely reused cred).
5. One pair returns a session cookie → open `/dashboard` → read `FLAG{...}`.
6. Paste into the ZAP-LABS launch modal → submit.

## Control-plane integration
`POST /api/labs/:id/submit` in `server/index.js` changes from checking the
static `server/labs.js` table to checking the caller's **active instance flag**:
- Look up the running instance for `(userId, labId)` in the registry.
- Compare `submitted === instance.flag`.
- On match: award `lab.points` (points still come from `labs-data`/server config),
  write progress with the service role exactly as today, and mark the instance
  solved (optionally auto-terminate).

## File layout
```
labs/
  01-credential-stuffing/
    Dockerfile
    package.json
    tsconfig.json
    src/
      server.ts        # Fastify app, routes, SEC_LEVEL switch
      users.ts         # seed accounts + victim
      dump.ts          # generates dump.txt (decoys + 1 valid)
      views.ts         # login + dashboard HTML
      captcha.ts       # high-level CAPTCHA
    docker-compose.dev.yml   # run standalone while authoring
```
```
