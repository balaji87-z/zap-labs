# ZAP-LABS — Rebuild in under 10 minutes (tunnel plan)

> **Shortcut:** `./boot.sh` does everything below unattended (one password
> prompt). Use `--dry-run` to preview, `BOOT_REBUILD=1` to also rebuild
> images when none are present. This file is the manual fallback.

Target: one machine, no inbound ports. Traffic: browser → Cloudflare →
cloudflared (outbound tunnel) → Node `:3000`. Labs spawn as local Docker
containers, served same-origin via `/api/labs/proxy/<token>/`, plus direct
`lab-<id>-<token>.labs.zaplabs.me` hostnames via Traefik `:80`.

## What survives a container recreation vs what doesn't

`$HOME` **is** shared storage (`/home/Kavinharish` ≡ `/var/labsstorage/home/Kavinharish`,
same device+inode — verified). So this persists:

| Survives (shared storage) | Wiped (re-apply below) |
|---|---|
| repo + `.env` + this file | `/etc/docker/daemon.json` (data-root) |
| Node/pm2 via `~/.nvm` | `/etc/systemd/.../min-api.conf` (Traefik fix) |
| PM2 dump (`~/.pm2`) → `pm2 resurrect` works | `/usr/local/bin/cloudflared` |
| tunnel token (`~/bootstrap/`) | `zstd`, any apt packages |
| Docker images (data-root moved) + snapshots | running containers (recreated by start.sh) |

## Reinstall order

1. **PM2 processes** (fast path — dump survives):
   ```bash
   pm2 resurrect   # restores zaplabs + tunnel from ~/.pm2/dump.pm2
   ```
   If resurrect fails, fall through to `./start.sh`.
2. **Docker daemon config** (wiped — redo every recreation):
   ```bash
   sudo mkdir -p /etc/docker
   printf '{\n  "data-root": "/var/labsstorage/home/Kavinharish/docker-data"\n}\n' \
     | sudo tee /etc/docker/daemon.json
   sudo mkdir -p /etc/systemd/system/docker.service.d
   printf '[Service]\nEnvironment="DOCKER_MIN_API_VERSION=1.24"\n' \
     | sudo tee /etc/systemd/system/docker.service.d/min-api.conf
   sudo systemctl daemon-reload && sudo systemctl restart docker
   docker run --rm hello-world   # sysbox gate — must pass before anything else
   ```
3. **cloudflared** (amd64, wiped — reinstall):
   ```bash
   curl -fsSL -o /tmp/cloudflared.deb \
     https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
   sudo dpkg -i /tmp/cloudflared.deb
   ```
4. **Images** — check first, restore or rebuild only if missing:
   ```bash
   docker images | grep -c '^zaplabs/'   # expect 20+ labs + attacker(s)
   scripts/docker-snapshot.sh restore    # fast path (minutes)
   bash labs/build-all.sh                # slow path (up to ~1h)
   bash attacker/build.sh                # terminal console
   bash attacker/build-desktop.sh        # desktop console (large, slowest)
   scripts/docker-snapshot.sh save       # re-snapshot after any rebuild
   ```
5. **Token** — `~/bootstrap/.tunnel-token` (600) survives; only recreate if
   rotated (dashboard → tunnel → Rotate token). Dashboard → tunnel → Public
   Hostnames must list: `zaplabs.me → http://localhost:3000` and
   `*.labs → http://localhost:80`.
6. **Start**
   ```bash
   ./start.sh
   ```

## Verify

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/   # expect 200
pm2 logs tunnel --lines 30      # expect "Registered tunnel connection"
# browser: https://zaplabs.me loads over TLS
# in-app: launch a lab → proxy URL works immediately;
#         direct lab-*.labs.zaplabs.me works once the wildcard route propagates
```

## Teardown

```bash
./stop.sh
```
