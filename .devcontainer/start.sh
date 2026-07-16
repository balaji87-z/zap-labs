#!/usr/bin/env bash
# ZAP-LABS Codespace — start (or restart) the control plane on :3000, detached.
# Runs on every Codespace start (postStartCommand); must return promptly, so the server
# is launched in the background with nohup and logs to a file.
set -uo pipefail
cd "$(dirname "$0")/.."

# dockerd may still be coming up on a fresh start — give it a moment.
for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 2; done

# Stop any control plane from a previous start so :3000 is free.
pkill -f "node server/index.js" 2>/dev/null || true
sleep 1

LOG=/tmp/zaplabs-server.log
nohup node server/index.js > "$LOG" 2>&1 &
echo "ZAP-LABS control plane starting on http://localhost:3000  (logs: $LOG)"
echo "  Supabase-backed features (login/progress/coins) need the SUPABASE_URL,"
echo "  SUPABASE_SERVICE_KEY and RESEND_API_KEY Codespaces secrets — see .devcontainer/README.md."
