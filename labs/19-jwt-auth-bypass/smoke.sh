# Smoke test for lab 19 — JWT Authentication Bypass. Sourced by labs/smoke-test.sh.
#
# Keyhole issues a JWT (Bearer) with your role; /api/admin/flag needs role=admin. demo is a plain
# user — forge an admin token by abusing the per-tier verifier flaw. The crypto forgery is done by
# a host-side helper (forge.mjs), which prints the flag if the forged token is accepted.
SMOKE_CASES="low:flag medium:flag high:flag impossible:noflag"
# Negatives: a weaker technique at a stronger tier must be BLOCKED (no flag).
#   medium: the low technique (alg:none) is rejected (medium requires a valid HS256).
#   high:   the medium technique (crack a weak HS secret) fails (high issues RS256; HS256 is verified
#           against the PUBLIC KEY, not a wordlist secret).
SMOKE_NEG="medium high"

_flag() { grep -oE 'FLAG\{[^}]+\}' | head -1; }
# forge.mjs lives next to this file; $labdir is set by the harness before it sources us.
_forge() { node "$labdir/forge.mjs" "$1" "$2"; }   # technique base_url

smoke_solve() { # base_url level
  local B="$1" level="$2"
  case "$level" in
    low)             _forge none "$B" | _flag ;;        # alg:none accepted
    medium)          _forge crack "$B" | _flag ;;       # crack the weak HS256 secret
    high|impossible) _forge confusion "$B" | _flag ;;   # RS256/HS256 algorithm confusion
  esac
}

smoke_block() { # base_url level — a weaker technique that MUST be blocked at this tier
  local B="$1" level="$2"
  case "$level" in
    medium) _forge none "$B"  | _flag ;;   # low technique (alg:none) → rejected
    high)   _forge crack "$B" | _flag ;;   # medium technique (weak-secret HS256) → rejected
  esac
}
