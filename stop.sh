#!/bin/bash
# ZAP-LABS stop — tunnel plan: Traefik + cloudflared + Node app.
# Usage: ./stop.sh
#
# Live lab/attacker containers are intentionally LEFT running: each carries a
# TTL and the in-app reaper evicts expired instances.

set -u
cd /var/labsstorage/home/Kavinharish/zap-labs || exit 1

echo "=== ZAP-LABS Stop ==="

# 1. Tunnel
if pm2 describe tunnel >/dev/null 2>&1; then
  pm2 stop tunnel >/dev/null 2>&1
  pm2 delete tunnel >/dev/null 2>&1
  echo "[1/3] Tunnel stopped (pm2)."
else
  echo "[1/3] Tunnel not running (pm2)."
fi

# 2. Platform
if pm2 describe zaplabs >/dev/null 2>&1; then
  pm2 stop zaplabs >/dev/null 2>&1
  pm2 delete zaplabs >/dev/null 2>&1
  echo "[2/3] Platform stopped (pm2)."
else
  echo "[2/3] Platform not running (pm2)."
fi

# 3. Traefik (direct lab hostnames only; proxy path doesn't need it)
if docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^zaplabs-traefik$'; then
  docker compose down >/dev/null 2>&1 || true
  echo "[3/3] Traefik stopped."
else
  echo "[3/3] Traefik not running."
fi

echo ""
echo "All services stopped (lab containers, if any, left to TTL reaper)."
