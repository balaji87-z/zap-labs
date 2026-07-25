# Deploying ZAP-LABS over HTTPS

A single-Linux-host recipe that puts the platform **and the in-browser attacker consoles** behind
automatic TLS. It leans on a key property: the consoles are served **same-origin** through the
platform at `/console/<token>/`, so one TLS front (Caddy) covers the SPA, the API, **and** the
console websockets (ttyd `/ws`, noVNC `/websockify`) with no per-box config — they run over `wss`.

```
learner ──HTTPS/wss──▶ Caddy :443 ──▶ platform 127.0.0.1:3000 ──▶ Docker: lab + console containers
                        (auto-TLS)      (node server/index.js)        (localhost-published ports)
```

> Status: this is a **tested-config recipe**, not something the dev environment here can fully
> exercise (no public domain / TLS). Run it on a real host and verify the steps below.

## Prerequisites
- A Linux host with **Docker** + **Node 20+**, your user in the `docker` group.
- A **domain** whose DNS A/AAAA record points at the host; inbound **80 + 443** open.
- The repo checked out (e.g. `/opt/zap-labs`), `.env` filled in (Supabase + Resend — see the main README).

## 1. Build the images
```bash
npm ci
bash labs/build-all.sh          # the 20 lab images
bash attacker/build.sh          # terminal console
bash attacker/build-desktop.sh  # desktop console (large)
```

## 2. Run the platform (bound to loopback)
Caddy terminates TLS and proxies to the platform, so the platform only needs to listen on localhost,
and lab/console ports stay localhost-bound (`PUBLISH_IP=127.0.0.1`, the default).
```bash
PORT=3000 PUBLISH_IP=127.0.0.1 NODE_ENV=production node server/index.js
```
Or install the systemd unit for a managed service:
```bash
sudo cp deploy/zaplabs.service /etc/systemd/system/   # edit User / WorkingDirectory first
sudo systemctl daemon-reload && sudo systemctl enable --now zaplabs
```

## 3. Bring up the TLS front
```bash
cd deploy
cp .env.example .env      # set ZAPLABS_DOMAIN=labs.example.com
docker compose up -d      # Caddy issues a cert and starts proxying
```
Visit `https://labs.example.com` — the SPA loads, and launching an attacker console connects over
`wss` through the same origin (clipboard works because it's same-origin).

## 4. Lock it down
- Keep **`PUBLISH_IP=127.0.0.1`** (default): lab/console ports are reachable only via the platform +
  Caddy, never the LAN.
- Per-box **tokens** already gate every console (ttyd base-path + noVNC websockify TokenFile).
- **Restrict console egress — REQUIRED for any shared/hosted deploy.** Without it a learner who
  pops a lab (SSRF, command injection) can pivot from the attacker box straight to the internet.
  Run this on the host before opening the platform to users:
  ```bash
  sudo bash attacker/egress-firewall.sh   # allows the host + DNS, drops the rest
  ```
- Consider a lower **`MAX_ATTACKERS`** / desktop cap for your RAM budget (a desktop box is ~2 GB).

## 5. Security headers
`deploy/Caddyfile` already sets HSTS, `X-Frame-Options: SAMEORIGIN` (the attacker console is iframed
same-origin, so not `DENY`), a Content-Security-Policy, `Permissions-Policy`, and suppresses the
`Server` header. The CSP allow-list is pinned to the CDNs the pages actually load (unpkg / cdnjs /
jsdelivr / Google Fonts) plus your Supabase project — if you add a script/style origin to the HTML,
add it there too or the browser will block it. `'unsafe-inline'` is required (the pages carry inline
`<script>`/handlers and there's no nonce pipeline), so this is defense-in-depth, not full XSS
containment.

## 6. Metrics (optional)
`GET /metrics` is **off by default** (returns 404) — the platform is behind a public proxy, so an
open metrics endpoint would leak operational data. To enable it, set `METRICS_TOKEN` on the platform
and scrape with `Authorization: Bearer <token>`:
```bash
METRICS_TOKEN=$(openssl rand -hex 16) ... node server/index.js
curl -H "Authorization: Bearer $METRICS_TOKEN" https://labs.example.com/metrics
```
Exports lab launches / launch-failures / reaper-evictions counters and a live running-instances
gauge (Prometheus text format). Lifecycle events are also emitted as JSONL on stdout for `grep`/log
shipping (`{"event":"lab.launched",...}`); set `LOG_STRUCTURED=off` to silence them.

## Scale ceiling (single-node)
The platform is **single-process**: the lab manager's state (instance expiry, per-user launch
failures), the rate limiter, and the metrics counters all live in memory. That's correct and fine on
one host, but it does **not** scale horizontally as-is — two platform replicas would each keep their
own counts and rate-limit windows. Multi-node would need shared state (e.g. Redis) for those pieces;
until then, run one platform process and scale vertically (`MAX_INSTANCES` / `MAX_ATTACKERS` +
host RAM/CPU).

## Labs: remote access
Two ways a remote learner reaches a lab:
1. **From the attacker console (primary):** the in-browser Kali reaches labs internally via
   `host.docker.internal:<port>`, so the whole exploit flow (curl/sqlmap/ffuf/Burp/ZAP → the lab)
   works over HTTPS **without** exposing lab ports to the learner's browser. This is the intended path.
2. **Direct browser access to a lab's own web UI** (to click around the vulnerable app manually) is
   the remaining piece: lab ports are localhost-bound, so the learner's browser can't hit them
   directly. Use **`ROUTING_MODE=traefik`** (see the repo-root `docker-compose.yml`, which gives each
   lab a hostname) for that, or extend the same-origin proxy pattern to labs (a follow-up). Until
   then, manual in-browser lab testing is done from the desktop console's Firefox.

### Traefik on a modern Docker daemon (Engine 25+/29)
`ROUTING_MODE=traefik` is verified working on Linux Docker Engine 29, but modern daemons need a
one-time host tweak. Engine 29 defaults to **MinAPIVersion 1.40**, while Traefik 3.5's docker
provider negotiates the old **1.24** floor — you'll see repeating `client version 1.24 is too old`
in `docker logs zaplabs-traefik` and no routes appear. The `DOCKER_API_VERSION` env in the compose
is a **no-op** (Traefik ignores it). Fix it **daemon-side** by letting dockerd keep serving the old
API:
```bash
sudo mkdir -p /etc/systemd/system/docker.service.d
printf '[Service]\nEnvironment="DOCKER_MIN_API_VERSION=1.24"\n' \
  | sudo tee /etc/systemd/system/docker.service.d/min-api.conf
sudo systemctl daemon-reload && sudo systemctl restart docker
```
Verify with `docker version --format '{{.Server.MinAPIVersion}}'` → `1.24`. Then
`docker compose up -d` (repo root) and a labelled container gets an auto-route (dashboard on
`:8080` in dev). Confirmed end-to-end: a `traefik/whoami` container with a `Host()` rule was
reachable through Traefik's `:80`.

## Notes
- Caddy persists issued certs in the `caddy_data` volume — don't delete it, or you'll re-issue on
  every restart (and risk Let's Encrypt rate limits).
- HTTP/3 is enabled (`443/udp`). Drop that port mapping if your firewall doesn't allow UDP.
- To disable the same-origin console proxy (fall back to direct box ports), set
  `CONSOLE_SAME_ORIGIN=false` on the platform — but then the consoles aren't behind Caddy/TLS.
