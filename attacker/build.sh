#!/usr/bin/env bash
# Build the ZAP-LABS attacker-box image. Run from anywhere; uses this dir as context.
# On Windows, invoke via Git Bash with the Docker bin on PATH (see labs/build-all.sh).
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${ATTACKER_IMAGE:-zaplabs/attacker}"
echo "[attacker] building ${IMAGE} …"
docker build -t "${IMAGE}" "${DIR}"
echo "[attacker] done → ${IMAGE}"
