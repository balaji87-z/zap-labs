#!/usr/bin/env bash
# ZAP-LABS lab smoke test. For every lab: build the image, then for each declared
# case run the container at that SEC_LEVEL with a known FLAG, run the lab's own
# exploit, and assert the outcome — a "flag" case must capture the injected flag,
# a "noflag" case must capture nothing (the level's defense held). Tears down
# after each run. Exits non-zero if anything fails, so it can gate CI / a commit.
#
#   bash labs/smoke-test.sh          # all labs
#   bash labs/smoke-test.sh 2        # only labs matching "2"
#
# Each lab dir provides a smoke.sh that defines:
#   SMOKE_CASES="low:flag medium:flag high:noflag"   # level:expected pairs
#   smoke_solve <base_url> <level>   # runs the exploit, echoes the captured flag (or nothing)
set -u

# On Windows the Docker CLI + its credential helper live here but often aren't on
# PATH; adding the dir makes both `docker` and `docker-credential-desktop` resolve.
[ -d "/c/Program Files/Docker/Docker/resources/bin" ] && export PATH="$PATH:/c/Program Files/Docker/Docker/resources/bin"
DOCKER="$(command -v docker || echo docker)"
ROOT="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FILTER="${1:-}"

# lab dir : image tag  (add a line per new lab)
LABS=(
  "01-credential-stuffing:zaplabs/lab-01"
  "02-session-fixation:zaplabs/lab-02"
  "03-sql-injection:zaplabs/lab-03"
  "04-blind-sql-injection:zaplabs/lab-04"
  "05-second-order-injection:zaplabs/lab-05"
  "06-reflected-xss:zaplabs/lab-06"
  "07-stored-xss:zaplabs/lab-07"
  "08-dom-xss:zaplabs/lab-08"
  "09-filter-bypass-xss:zaplabs/lab-09"
  "10-idor:zaplabs/lab-10"
  "11-vertical-privesc:zaplabs/lab-11"
  "12-unrestricted-upload:zaplabs/lab-12"
  "13-content-type-bypass:zaplabs/lab-13"
  "14-directory-traversal:zaplabs/lab-14"
  "15-null-byte-bypass:zaplabs/lab-15"
  "16-command-injection:zaplabs/lab-16"
  "17-blind-command-injection:zaplabs/lab-17"
  "18-ssrf-internal-discovery:zaplabs/lab-18"
  "19-jwt-auth-bypass:zaplabs/lab-19"
  "20-price-manipulation:zaplabs/lab-20"
)

port=39000
pass=0; fail=0

# Build the shared Chromium base image (labs/_base-chromium) if any lab about to build
# depends on it (its Dockerfile does `FROM zaplabs/base-chromium`) and it isn't present.
# Built once, then shared across the XSS labs' runtime layers.
ensure_base_image() {
  local need=0 d
  for entry in "${LABS[@]}"; do
    d="${entry%%:*}"
    [ -n "$FILTER" ] && [[ "$d" != *"$FILTER"* ]] && continue
    if [ -f "$ROOT/$d/Dockerfile" ] && grep -q '^FROM zaplabs/base-chromium' "$ROOT/$d/Dockerfile"; then need=1; fi
  done
  [ "$need" -eq 1 ] || return 0
  if ! "$DOCKER" image inspect zaplabs/base-chromium >/dev/null 2>&1; then
    echo "== building shared base image zaplabs/base-chromium (Chromium — first build only) =="
    "$DOCKER" build -t zaplabs/base-chromium "$ROOT/_base-chromium" >/dev/null || { echo "  BASE BUILD FAILED"; exit 1; }
  fi
}
ensure_base_image

wait_healthy() { # base_url
  # Up to 60s: some labs boot a real DB (initdb + start) before the app is ready.
  for _ in $(seq 1 120); do curl -sf -o /dev/null "$1/healthz" && return 0; sleep 0.5; done
  return 1
}

for entry in "${LABS[@]}"; do
  dir="${entry%%:*}"; image="${entry##*:}"
  [ -n "$FILTER" ] && [[ "$dir" != *"$FILTER"* ]] && continue
  labdir="$ROOT/$dir"
  echo "== $dir =="

  if ! "$DOCKER" build -q -t "$image" "$labdir" >/dev/null; then
    echo "  BUILD FAILED"; fail=$((fail + 1)); continue
  fi

  SMOKE_CASES=""; SMOKE_NEG=""; unset -f smoke_solve smoke_block 2>/dev/null
  # shellcheck disable=SC1090
  source "$labdir/smoke.sh"

  for c in $SMOKE_CASES; do
    level="${c%%:*}"; expect="${c##*:}"
    flag="FLAG{smoke_$(date +%s)_${RANDOM}}"
    p=$((port++)); base="http://localhost:$p"; name="smoke_${dir}_${level}"

    "$DOCKER" rm -f -v "$name" >/dev/null 2>&1
    "$DOCKER" run -d --name "$name" -e "SEC_LEVEL=$level" -e "FLAG=$flag" -p "$p:3000" "$image" >/dev/null

    if ! wait_healthy "$base"; then
      echo "  [$level] FAIL — container never became healthy"; fail=$((fail + 1))
      "$DOCKER" rm -f -v "$name" >/dev/null 2>&1; continue
    fi

    captured="$(smoke_solve "$base" "$level")"
    "$DOCKER" rm -f -v "$name" >/dev/null 2>&1

    if [ "$expect" = "flag" ]; then
      if [ "$captured" = "$flag" ]; then echo "  [$level] PASS — exploit captured the injected flag"; pass=$((pass + 1))
      else echo "  [$level] FAIL — expected $flag, got '${captured:-<none>}'"; fail=$((fail + 1)); fi
    else
      if [ -z "$captured" ]; then echo "  [$level] PASS — defense held (no flag leaked)"; pass=$((pass + 1))
      else echo "  [$level] FAIL — defense bypassed, leaked '$captured'"; fail=$((fail + 1)); fi
    fi
  done

  # Optional negative checks: run a WEAKER / cross-tier payload at a level and assert
  # it is blocked (captures nothing). This proves the level's defense actually holds —
  # e.g. medium blocks the low trick, high's primary sink is truly safe. A lab opts in
  # via SMOKE_NEG="<levels>" + a smoke_block() function in its smoke.sh.
  if [ -n "$SMOKE_NEG" ] && declare -f smoke_block >/dev/null 2>&1; then
    for level in $SMOKE_NEG; do
      flag="FLAG{smoke_$(date +%s)_${RANDOM}}"
      p=$((port++)); base="http://localhost:$p"; name="smokeneg_${dir}_${level}"

      "$DOCKER" rm -f -v "$name" >/dev/null 2>&1
      "$DOCKER" run -d --name "$name" -e "SEC_LEVEL=$level" -e "FLAG=$flag" -p "$p:3000" "$image" >/dev/null

      if ! wait_healthy "$base"; then
        echo "  [$level neg] FAIL — container never became healthy"; fail=$((fail + 1))
        "$DOCKER" rm -f -v "$name" >/dev/null 2>&1; continue
      fi

      captured="$(smoke_block "$base" "$level")"
      "$DOCKER" rm -f -v "$name" >/dev/null 2>&1

      if [ -z "$captured" ]; then echo "  [$level neg] PASS — weaker payload correctly blocked"; pass=$((pass + 1))
      else echo "  [$level neg] FAIL — weaker payload leaked '$captured'"; fail=$((fail + 1)); fi
    done
  fi
done

echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
