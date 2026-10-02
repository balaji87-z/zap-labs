#!/bin/bash
# ZAP-LABS boot — full recovery after container recreation, one invocation.
# Usage:
#   read -rsp 'host password: ' SUDO_PASS; echo; export SUDO_PASS; ./boot.sh
#   ./boot.sh --dry-run        # report what WOULD change, touch nothing
#   BOOT_REBUILD=1 ./boot.sh  # also rebuild lab images if none are present
#
# Order: sudo daemon redo → sysbox gate → images (restore or warn) →
# delegate to ./start.sh (PM2 resurrect path included there via pm2).
# The password lives in $SUDO_PASS for this process only and is unset on exit.
set -u
cd /var/labsstorage/home/Kavinharish/zap-labs || exit 1

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

say()  { echo "boot: $*"; }
run()  { if [ "$DRY" -eq 1 ]; then echo "boot: [dry-run] would run: $*"; else eval "$*"; fi }
need() { command -v "$1" >/dev/null 2>&1 || { say "ERROR: $1 not found"; exit 1; }; }

cleanup() { unset SUDO_PASS; }
trap cleanup EXIT
export HISTFILE=/dev/null

say "mode: $([ "$DRY" -eq 1 ] && echo dry-run || echo live)"

# 0. Sudo: $SUDO_PASS first, then ~/.sudo-pass (600), then one prompt.
# Non-interactive shells never prompt — they fail with a clear message.
if [ "$DRY" -eq 0 ]; then
  if [ -z "${SUDO_PASS:-}" ] && [ -f "$HOME/.sudo-pass" ]; then
    SUDO_PASS="$(tr -d '[:space:]' < "$HOME/.sudo-pass")"
  fi
  if [ -z "${SUDO_PASS:-}" ]; then
    if [ -t 0 ]; then
      read -rsp 'boot: host password for sudo: ' SUDO_PASS; echo
      export SUDO_PASS
    else
      say "ERROR: no sudo password (set SUDO_PASS or ~/.sudo-pass)"
      exit 1
    fi
  fi
  if ! printf '%s\n' "$SUDO_PASS" | sudo -S -v 2>/dev/null; then
    say "ERROR: sudo authentication failed"
    exit 1
  fi
  # sudo -v cached the timestamp for this process tree. From here on use
  # `sudo -n`: no password read, and stdin passes through UNCHANGED to the
  # command — so `printf 'payload' | $SUDO tee file` writes the PAYLOAD.
  # (The old `printf pass | sudo -S` indirection created a 3-stage pipe that
  # discarded the payload and, with a valid timestamp, wrote the PASSWORD
  # into the target file instead. Proven: daemon.json ended up containing it.)
  SUDO="sudo -n"
else
  SUDO="sudo"
fi

# 1. Docker daemon config (wiped on recreation — re-apply every boot).
say "[1/4] Docker daemon config..."
run "$SUDO mkdir -p /etc/docker"
if [ "$DRY" -eq 0 ]; then
  printf '{\n  "data-root": "/var/labsstorage/home/Kavinharish/docker-data"\n}\n' | $SUDO tee /etc/docker/daemon.json >/dev/null
else
  echo 'boot: [dry-run] would write /etc/docker/daemon.json (data-root → shared storage)'
fi
run "$SUDO mkdir -p /etc/systemd/system/docker.service.d"
if [ "$DRY" -eq 0 ]; then
  printf '[Service]\nEnvironment="DOCKER_MIN_API_VERSION=1.24"\n' | $SUDO tee /etc/systemd/system/docker.service.d/min-api.conf >/dev/null
else
  echo 'boot: [dry-run] would write min-api.conf (Traefik docker-provider fix)'
fi
run "$SUDO systemctl daemon-reload"
run "$SUDO systemctl restart docker"
# Fail LOUD if the store isn't where it must be — everything downstream
# (images, traefik routing, lab launches) is pointless on the wrong store.
if [ "$DRY" -eq 0 ]; then
  [ -f /etc/docker/daemon.json ] || { say "ERROR: daemon.json missing after write"; exit 1; }
  ROOTDIR="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  [ "$ROOTDIR" = "/var/labsstorage/home/Kavinharish/docker-data" ] || { say "ERROR: data-root is '$ROOTDIR', expected shared storage"; exit 1; }
  say "data-root: OK ($ROOTDIR)"
  MINAPI="$(docker version --format '{{.Server.MinAPIVersion}}' 2>/dev/null || true)"
  [ "$MINAPI" = "1.24" ] || { say "ERROR: daemon MinAPI is '$MINAPI' (need 1.24 for Traefik) — min-api.conf was wiped; this boot wrote it, so a daemon restart may still be settling. Rerun ./boot.sh."; exit 1; }
  say "daemon MinAPI: OK ($MINAPI)"
fi

# 2. Sysbox health gate — nested containers must work before anything else.
say "[2/4] Sysbox gate (hello-world)..."
if [ "$DRY" -eq 1 ]; then
  echo "boot: [dry-run] would run: docker run --rm hello-world"
else
  need docker
  if docker run --rm hello-world >/dev/null 2>&1; then
    say "gate: PASS"
  else
    say "gate: FAIL — nested Docker broken (sysboxfs?). Stop/start the lab from the panel, then rerun."
    exit 1
  fi
fi

# 3. Lab images — restore from snapshots, rebuild only on explicit opt-in.
say "[3/4] Lab images..."
if [ "$DRY" -eq 1 ]; then
  echo "boot: [dry-run] would count zaplabs/* images, restore snapshots if zero"
else
  IMG_COUNT="$(docker images --format '{{.Repository}}' 2>/dev/null | grep -c '^zaplabs/' || true)"
  say "images present: ${IMG_COUNT:-0}"
  if [ "${IMG_COUNT:-0}" -eq 0 ]; then
    say "no images — ensuring zstd, then restoring from snapshots..."
    run "$SUDO apt-get install -y -qq zstd"
    bash scripts/docker-snapshot.sh restore || say "WARNING: snapshot restore reported failures (see above)"
    IMG_COUNT="$(docker images --format '{{.Repository}}' 2>/dev/null | grep -c '^zaplabs/' || true)"
    say "images present after restore: ${IMG_COUNT:-0}"
  fi
  if [ "${IMG_COUNT:-0}" -eq 0 ]; then
    if [ "${BOOT_REBUILD:-0}" = "1" ]; then
      say "rebuilding all labs (long)..."
      bash labs/build-all.sh
      bash attacker/build.sh
      bash attacker/build-desktop.sh
      bash scripts/docker-snapshot.sh save
    else
      say "WARNING: still no images. Run: BOOT_REBUILD=1 ./boot.sh  (or build manually)"
    fi
  else
    # Corruption probe: hello-world can pass on a half-corrupt store (proven).
    # Creating from a real lab image exercises the overlay layers labs use.
    say "probing container creation from a lab image..."
    PROBE_IMG="$(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep '^zaplabs/' | head -1)"
    if [ -n "$PROBE_IMG" ] && docker create --name boot-probe "$PROBE_IMG" true >/dev/null 2>&1; then
      docker rm -f boot-probe >/dev/null 2>&1 || true
      say "probe: PASS ($PROBE_IMG)"
    else
      say "probe: FAIL (RWLayer-style corruption) — wiping store and restoring..."
      run "$SUDO systemctl stop docker"
      run "$SUDO rm -rf /var/labsstorage/home/Kavinharish/docker-data"
      run "$SUDO systemctl start docker"
      sleep 5
      docker network create zaplabs_net >/dev/null 2>&1 || true
      run "$SUDO apt-get install -y -qq zstd"
      bash scripts/docker-snapshot.sh restore || { say "ERROR: restore failed after wipe"; exit 1; }
      PROBE_IMG="$(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep '^zaplabs/' | head -1)"
      if [ -n "$PROBE_IMG" ] && docker create --name boot-probe "$PROBE_IMG" true >/dev/null 2>&1; then
        docker rm -f boot-probe >/dev/null 2>&1 || true
        say "probe after wipe+restore: PASS"
      else
        say "ERROR: store still corrupt after wipe+restore — manual diagnosis needed"
        exit 1
      fi
    fi
  fi
fi

# 4. Full stack via the standard entrypoint (idempotent: resurrect/restart,
#    Traefik, app, tunnel, health checks).
say "[4/4] Delegating to ./start.sh..."
if [ "$DRY" -eq 1 ]; then
  echo "boot: [dry-run] would run: ./start.sh"
  say "dry-run complete — nothing changed."
else
  touch /tmp/.zap-booted 2>/dev/null || true # suppress repeat autostart
  exec ./start.sh
fi
