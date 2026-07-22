#!/usr/bin/env bash
# Build the ZAP-LABS attacker DESKTOP image (noVNC + Burp CE + ZAP + Firefox). Big (~3–4 GB)
# and downloads Burp/ZAP at build time, so it takes a few minutes. Run via Git Bash with the
# Docker bin on PATH on Windows.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${ATTACKER_DESKTOP_IMAGE:-zaplabs/attacker-desktop}"
echo "[attacker-desktop] building ${IMAGE} …"
docker build -f "${DIR}/Dockerfile.desktop" -t "${IMAGE}" "${DIR}"
echo "[attacker-desktop] done → ${IMAGE}"
