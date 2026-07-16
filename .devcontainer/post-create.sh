#!/usr/bin/env bash
# ZAP-LABS Codespace — one-time setup (runs once at Codespace creation).
#   1) install the control-plane deps
#   2) wait for the Docker-in-Docker daemon
#   3) build every lab image (incl. the shared Chromium base) — heavy the first time
set -uo pipefail
cd "$(dirname "$0")/.."

echo "== [1/3] installing control-plane deps =="
npm ci || npm install

echo "== [2/3] waiting for the Docker daemon (docker-in-docker) =="
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 2; done
if ! docker info >/dev/null 2>&1; then
  echo "  ERROR: Docker daemon not available — the labs can't be built." >&2
  exit 1
fi
docker version --format '  docker: {{.Server.Version}}' || true

echo "== [3/3] building all lab images (first build downloads Chromium — this takes a while) =="
# build-all.sh derives dir/image pairs from server/labs.js and builds the shared
# zaplabs/base-chromium base on demand. A failed image is reported but won't abort setup.
bash labs/build-all.sh || echo "  WARNING: one or more images failed to build — rerun 'bash labs/build-all.sh'."

echo "== post-create complete. The control plane auto-starts on :3000 (see post-start). =="
