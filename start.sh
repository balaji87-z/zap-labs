#!/bin/bash
# ZAP-LABS startup script — Traefik + Platform + ngrok tunnel
# Usage: ./start.sh
# The permanent tunnel URL is printed at the end.

set +e
cd /var/labsstorage/home/Kavinharish/zap-labs || exit 1

echo "=== ZAP-LABS Start ==="

# 1. Start Traefik (if not running)
if ! docker ps --format '{{.Names}}' | grep -q zaplabs-traefik; then
  echo "[1/3] Starting Traefik..."
  docker compose up -d
else
  echo "[1/3] Traefik already running."
fi

# 2. Start platform
if ! pgrep -f "node server/index.js" > /dev/null 2>&1; then
  echo "[2/3] Starting platform..."
  ROUTING_MODE=traefik node server/index.js > /tmp/zaplabs.log 2>&1 &
  sleep 3
  if curl -s -o /dev/null -w '' http://localhost:3000/ 2>/dev/null; then
    echo "       Platform: OK (port 3000)"
  else
    echo "       Platform: FAILED — check /tmp/zaplabs.log"
    exit 1
  fi
else
  echo "[2/3] Platform already running."
fi

# 3. Start ngrok tunnel (kill stale instances first)
pkill -f "ngrok http" 2>/dev/null || true
sleep 1
echo "[3/3] Starting ngrok tunnel..."
ngrok http 3000 --log=stdout > /tmp/ngrok.log 2>&1 &

# Wait for ngrok to establish tunnel (poll API + log, up to 60s)
URL=""
for i in $(seq 1 30); do
  # Try the API first (longer timeout since DNS can be slow)
  URL=$(curl -s --connect-timeout 5 http://127.0.0.1:4040/api/tunnels 2>/dev/null | grep -o '"public_url":"[^"]*"' | cut -d'"' -f4)
  [ -n "$URL" ] && break
  # Fallback: grep the log for the URL
  URL=$(grep -o 'url=https://[^ ]*\.ngrok[^ ]*' /tmp/ngrok.log 2>/dev/null | head -1 | sed 's/url=//')
  [ -n "$URL" ] && break
  sleep 2
done

if [ -n "$URL" ]; then
  echo ""
  echo "=== Tunnel URL ==="
  echo "  $URL"
  echo ""
  echo "Open in browser (click through warning page)."
else
  echo "WARNING: Could not retrieve tunnel URL."
  echo "  Manual check: curl -s http://127.0.0.1:4040/api/tunnels"
  echo "  Logs:         tail -50 /tmp/ngrok.log"
fi
