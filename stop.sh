#!/bin/bash
# ZAP-LABS stop script — kills ngrok, platform, and Traefik
# Usage: ./stop.sh

echo "=== ZAP-LABS Stop ==="

# 1. Stop ngrok
if pgrep -f "ngrok http" > /dev/null 2>&1; then
  pkill ngrok
  echo "[1/3] ngrok stopped."
else
  echo "[1/3] ngrok not running."
fi

# 2. Stop platform
if pgrep -f "node server/index.js" > /dev/null 2>&1; then
  pkill -f "node server/index.js"
  echo "[2/3] Platform stopped."
else
  echo "[2/3] Platform not running."
fi

# 3. Stop Traefik
if docker ps --format '{{.Names}}' | grep -q zaplabs-traefik; then
  docker compose down
  echo "[3/3] Traefik stopped."
else
  echo "[3/3] Traefik not running."
fi

echo ""
echo "All services stopped."
