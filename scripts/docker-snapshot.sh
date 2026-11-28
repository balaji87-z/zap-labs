#!/bin/bash
# ZAP-LABS image snapshots — tarball backup/restore for lab + attacker images.
# The Docker data-root already lives on shared storage, so this is a second
# layer of defense (corrupt data-root, accidental prune, fresh daemon).
#
# Usage:
#   scripts/docker-snapshot.sh save      # save all zaplabs/* images → SNAP_DIR
#   scripts/docker-snapshot.sh restore   # load every tarball in SNAP_DIR
#   scripts/docker-snapshot.sh list      # show what's in the snapshot dir
set -u
cd "$(dirname "$0")/.." || exit 1

# Beside the checkout unless SNAP_DIR says otherwise.
SNAP_DIR="${SNAP_DIR:-$(cd .. && pwd)/docker-snapshots}"
CMD="${1:-list}"

case "$CMD" in
  save)
    mkdir -p "$SNAP_DIR"
    mapfile -t IMGS < <(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep '^zaplabs/' || true)
    if [ "${#IMGS[@]}" -eq 0 ]; then
      echo "No zaplabs/* images to snapshot."
      exit 0
    fi
    for img in "${IMGS[@]}"; do
      safe="$(echo "$img" | tr '/:' '__')"
      echo "[save] $img → $SNAP_DIR/$safe.tar.zst"
      docker save "$img" 2>/dev/null | zstd -T0 -o "$SNAP_DIR/$safe.tar.zst" || {
        echo "  zstd missing, storing uncompressed"; docker save "$img" -o "$SNAP_DIR/$safe.tar";
      }
    done
    echo "Saved ${#IMGS[@]} images to $SNAP_DIR"
    ;;
  restore)
    if [ ! -d "$SNAP_DIR" ]; then
      echo "restore: FAIL — snapshot dir missing: $SNAP_DIR" >&2
      exit 1
    fi
    if ls "$SNAP_DIR"/*.tar.zst >/dev/null 2>&1 && ! command -v zstd >/dev/null 2>&1; then
      echo "restore: FAIL — snapshots are zstd-compressed but zstd is not installed (run: sudo apt-get install -y zstd)" >&2
      exit 1
    fi
    count=0
    failed=0
    for f in "$SNAP_DIR"/*.tar.zst "$SNAP_DIR"/*.tar; do
      [ -e "$f" ] || continue
      echo "[load] $f"
      ok=1
      case "$f" in
        *.zst) zstd -d -c "$f" 2>/dev/null | docker load -q >/dev/null 2>&1 || ok=0 ;;
        *) docker load -q -i "$f" >/dev/null 2>&1 || ok=0 ;;
      esac
      if [ "$ok" -eq 1 ]; then count=$((count + 1)); else echo "[load] FAIL: $f" >&2; failed=$((failed + 1)); fi
    done
    have="$(docker images --format '{{.Repository}}' 2>/dev/null | grep -c '^zaplabs/' || true)"
    echo "Restored $count tarballs ($failed failed). zaplabs/* images now present: ${have:-0}."
    [ "$failed" -eq 0 ] || exit 1
    ;;
  list)
    ls -lh "${SNAP_DIR}" 2>/dev/null || echo "No snapshots yet ($SNAP_DIR)."
    ;;
  *)
    echo "Usage: $0 {save|restore|list}"
    exit 1
    ;;
esac
