#!/bin/bash
# ZAP-LABS startup — tunnel plan: Traefik + Node app + cloudflared (PM2).
# Usage: ./start.sh
#
# Traffic: browser ─HTTPS─▶ Cloudflare ─tunnel─▶ cloudflared ─▶ localhost:3000
# Labs: click → manager spawns container on zaplabs_net.
#   - Same-origin /api/labs/proxy/<token>/ always works (needs nothing else).
#   - Direct lab-<id>-<token>.labs.zaplabs.me needs Traefik (:80) + the
#     dashboard wildcard route *.labs → http://localhost:80.
#
# Tunnel token resolution: shared-storage copy first, then $HOME copy,
# then CF_TUNNEL_TOKEN from .env. Without a token the app still starts
# (local only) and the script warns.

set -u
cd /var/labsstorage/home/Kavinharish/zap-labs || exit 1

echo "=== ZAP-LABS Start (tunnel plan) ==="

command -v pm2 >/dev/null 2>&1 || { echo "ERROR: pm2 not found (npm i -g pm2)"; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "ERROR: docker not found"; exit 1; }

# 0. Docker data-root must live on shared storage or images wipe on recreation.
ROOTDIR="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
if [ "$ROOTDIR" != "/var/labsstorage/home/Kavinharish/docker-data" ]; then
  echo "WARNING: Docker data-root is '$ROOTDIR' (expected /var/labsstorage/home/Kavinharish/docker-data)."
  echo "         Images will NOT survive recreation. See REBUILD.md (daemon.json)."
fi

# 0b. Traefik edge for direct lab hostnames (no-op if already running).
docker network inspect zaplabs_net >/dev/null 2>&1 || docker network create zaplabs_net >/dev/null 2>&1 || true
if docker ps --format '{{.Names}}' | grep -q '^zaplabs-traefik$'; then
  echo "[0/3] Traefik already running."
else
  echo "[0/3] Starting Traefik..."
  if docker compose up -d >/dev/null 2>&1; then
    :
  else
    # Stale-container guard: after a docker-data wipe (host recreation), the old
    # zaplabs-traefik container's RWLayer is nil and `compose up` dies with
    # "RWLayer of container ... unexpectedly nil". Drop the stale container —
    # compose recreates it from the local traefik:v3.5 image — and retry once.
    docker rm -f zaplabs-traefik >/dev/null 2>&1 || true
    docker compose up -d >/dev/null 2>&1 \
      || echo "       Traefik: FAILED to start — direct lab URLs unavailable (proxy path still works)."
  fi
fi

# 0c. Lab images present? Warn-only (never auto-pull/build here).
IMG_COUNT="$(docker images --format '{{.Repository}}' 2>/dev/null | grep -c '^zaplabs/' || true)"
if [ "${IMG_COUNT:-0}" -eq 0 ]; then
  echo "WARNING: no zaplabs/* images locally — lab launches will fail."
  echo "         Restore: scripts/docker-snapshot.sh restore  |  or rebuild: bash labs/build-all.sh"
else
  echo "[0/3] Lab images present: $IMG_COUNT."
fi

# 1. Platform
if pm2 describe zaplabs >/dev/null 2>&1; then
  echo "[1/3] Restarting platform (pm2)..."
  pm2 restart zaplabs --update-env >/dev/null 2>&1 || exit 1
else
  echo "[1/3] Starting platform (pm2)..."
  pm2 start server/index.js --name zaplabs >/dev/null 2>&1 || exit 1
fi

OK=""
for _ in $(seq 1 15); do
  if curl -s -o /dev/null --max-time 3 http://127.0.0.1:3000/ 2>/dev/null; then
    OK=1
    break
  fi
  sleep 2
done
if [ -n "$OK" ]; then
  echo "       Platform: OK (127.0.0.1:3000)"
else
  echo "       Platform: FAILED — check: pm2 logs zaplabs --lines 50"
  exit 1
fi

# 2. Tunnel (needs token; app works locally without it)
TOKEN=""
for f in /var/labsstorage/home/Kavinharish/bootstrap/.tunnel-token "$HOME/bootstrap/.tunnel-token"; do
  if [ -f "$f" ]; then TOKEN="$(tr -d '[:space:]' < "$f")"; fi
  [ -n "$TOKEN" ] && break
done
if [ -z "$TOKEN" ] && [ -f .env ]; then
  TOKEN="$(grep -E '^CF_TUNNEL_TOKEN=' .env 2>/dev/null | cut -d= -f2- | tr -d '[:space:]')"
fi

if [ -z "$TOKEN" ]; then
  echo "[2/3] Tunnel: SKIPPED — no token (shared ~/bootstrap/.tunnel-token or CF_TUNNEL_TOKEN)."
  echo "       App is local-only until a token is configured. See REBUILD.md."
else
  command -v cloudflared >/dev/null 2>&1 || { echo "[2/3] Tunnel: FAILED — cloudflared not installed (see REBUILD.md)"; exit 1; }
  if pm2 describe tunnel >/dev/null 2>&1; then
    echo "[2/3] Restarting tunnel (pm2)..."
    pm2 restart tunnel --update-env >/dev/null 2>&1 || exit 1
  else
    echo "[2/3] Starting tunnel (pm2)..."
    pm2 start cloudflared --name tunnel -- tunnel run --token "$TOKEN" >/dev/null 2>&1 || exit 1
  fi
  sleep 5
  if pm2 logs tunnel --lines 30 --nostream 2>/dev/null | grep -q 'Registered tunnel connection'; then
    echo "       Tunnel: OK (registered with Cloudflare)"
  else
    echo "       Tunnel: STARTED but not registered yet — check: pm2 logs tunnel --lines 30"
  fi
fi

pm2 save --force >/dev/null 2>&1 || true

echo ""
echo "=== Live ==="
echo "  https://zaplabs.me (once tunnel registered + dashboard route exists)"
echo ""
echo "Logs: pm2 logs zaplabs --lines 50 | pm2 logs tunnel --lines 30"
