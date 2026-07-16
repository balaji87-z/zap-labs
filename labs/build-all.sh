#!/usr/bin/env bash
# Build every lab image declared in server/labs.js — the single source of truth for
# which labs have a container (`container.dir` + `container.image`). A lab can't be
# launched until its image exists locally, so run this after cloning / on deploy.
#
#   bash labs/build-all.sh          # build all
#   bash labs/build-all.sh 03       # only labs whose dir matches "03"
set -u

# On Windows the Docker CLI + its credential helper live here but often aren't on PATH.
[ -d "/c/Program Files/Docker/Docker/resources/bin" ] && export PATH="$PATH:/c/Program Files/Docker/Docker/resources/bin"
DOCKER="$(command -v docker || echo docker)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FILTER="${1:-}"

# "dir image" pairs straight from the catalog (no second list to keep in sync).
mapfile -t ENTRIES < <(node -e '
  const c = require(process.argv[1]);
  for (const [id, l] of Object.entries(c)) {
    if (l.container && l.container.dir && l.container.image) console.log(l.container.dir + " " + l.container.image);
  }
' "$ROOT/server/labs.js")

if [ "${#ENTRIES[@]}" -eq 0 ]; then echo "No lab images declared in server/labs.js"; exit 0; fi

# Build the shared Chromium base image (labs/_base-chromium) first if any lab about to
# build depends on it (`FROM zaplabs/base-chromium`) and it isn't present yet.
ensure_base_image() {
  local need=0 dir tag
  for e in "${ENTRIES[@]}"; do
    dir="${e%% *}"
    [ -n "$FILTER" ] && [[ "$dir" != *"$FILTER"* ]] && continue
    if [ -f "$ROOT/labs/$dir/Dockerfile" ] && grep -q '^FROM zaplabs/base-chromium' "$ROOT/labs/$dir/Dockerfile"; then need=1; fi
  done
  [ "$need" -eq 1 ] || return 0
  if ! "$DOCKER" image inspect zaplabs/base-chromium >/dev/null 2>&1; then
    echo "== building shared base image zaplabs/base-chromium (Chromium — first build only) =="
    "$DOCKER" build -t zaplabs/base-chromium "$ROOT/labs/_base-chromium" || { echo "  BASE BUILD FAILED"; exit 1; }
  fi
}
ensure_base_image

built=0; failed=0
for e in "${ENTRIES[@]}"; do
  dir="${e%% *}"; tag="${e##* }"
  [ -n "$FILTER" ] && [[ "$dir" != *"$FILTER"* ]] && continue
  echo "== building $tag  ($dir) =="
  if "$DOCKER" build -t "$tag" "$ROOT/labs/$dir"; then
    built=$((built + 1))
  else
    echo "  BUILD FAILED: $tag"; failed=$((failed + 1))
  fi
done

echo "== built $built, failed $failed =="
[ "$failed" -eq 0 ]
