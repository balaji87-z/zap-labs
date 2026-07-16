# Smoke test for lab NN. Sourced by labs/smoke-test.sh.
# low/medium/high must capture the injected flag; impossible must capture nothing.
SMOKE_CASES="low:flag medium:flag high:flag impossible:noflag"

smoke_solve() { # base_url level
  local B="$1" level="$2"
  # TODO: run the real exploit for this level against $B and echo the captured flag
  # (echo nothing for a defended/impossible level). Example:
  #   curl -s "$B/api/whatever" | grep -oE 'FLAG\{[^}]+\}' | head -1
  echo ""
}
