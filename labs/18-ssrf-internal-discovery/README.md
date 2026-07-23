# ZAP-LABS · Lab 18 — SSRF / Internal Service Discovery ("Linkpeek")

A URL-preview / webhook tester. `POST /api/fetch {url}` fetches the URL **server-side** (Node's
global `fetch`) and returns the response — so you can make the server request things your browser
can't reach. The container runs an **internal metadata service on loopback `:8081`** (bound to
`127.0.0.1` and `::1`, **not published**), and its `/admin/keys` holds the flag. Point the fetcher
inward — that's Server-Side Request Forgery.

Sign in with **`demo` / `demo123`**. `/robots.txt` reveals the internal service on port 8081 and
`/admin/keys`.

## Tiers (`SEC_LEVEL`)
- **low** — no validation → `http://127.0.0.1:8081/admin/keys`.
- **medium** — string-blocks `127.0.0.1` / `localhost` → use another loopback form:
  `http://0.0.0.0:8081/admin/keys` (`0.0.0.0` routes to loopback on Linux).
- **high** — parses the URL and blocks IPv4 loopback/private hostnames (WHATWG normalises `127.1` /
  decimal / hex to `127.0.0.1`, so those are caught) — but **forgets IPv6 loopback**:
  `http://[::1]:8081/admin/keys`.
- **impossible** — **resolves** the hostname (`dns.lookup`) and rejects it if it points anywhere
  internal (IPv4 **and** IPv6). Nothing internal is reachable (unscored reference).

## Run
```bash
npm install && npm --prefix web install
npm run dev        # tsx server on :3000; internal service on 127.0.0.1:8081
# 0.0.0.0/[::1] → loopback behaviour is OS-specific; validate via the Docker smoke: labs/smoke-test.sh 18
```

The flag is injected per instance via `FLAG` and served by the internal service. The container is
`isolated`, so the only reachable target is the in-container internal service — which is the point.

**Note on the fix:** `impossible` resolves-then-checks; a fully rebinding-proof fix also **pins** the
connection to the resolved IP (so a hostname can't resolve to a safe IP for the check and a loopback
IP for the actual request). See `SOLUTION.md`.
