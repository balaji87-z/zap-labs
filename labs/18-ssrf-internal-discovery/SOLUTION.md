# Lab 18 — SSRF / Internal Service Discovery ("Linkpeek") · Walkthrough

## 1. The idea (in plain words)
Linkpeek previews a link for you: you paste a URL, and **the server** fetches it and shows you the
response. The catch — the *server* makes the request, not your browser. So you can point it at things
**only the server can reach**: services on `localhost`, other machines on the internal network, or a
cloud "metadata" endpoint. That's **SSRF** — Server-Side Request Forgery.

Here, the box runs a hidden **internal service on `127.0.0.1:8081`** that isn't exposed to you. Its
`/admin/keys` endpoint holds the flag. You can't open `http://127.0.0.1:8081` in your browser (that's
*your* localhost, not the server's) — but you can make Linkpeek fetch it *for* you.

## 2. Key technique
Give the fetcher a URL that points **inward** — at the server's own loopback interface — and read the
internal service's response.

## 3. Setup
Sign in as **`demo` / `demo123`**. Preview `https://example.com` to see how it echoes a fetched page.
Read **`/robots.txt`**: it says previews are fetched server-side and there's an internal metadata
service on **port 8081** with a sensitive **`/admin/keys`**.

## 4. LOW — point it straight at loopback
No validation at all.

**Browser way:** in the *url* box, enter `http://127.0.0.1:8081/admin/keys` and Preview. First try
`http://127.0.0.1:8081/` — the internal registry lists its endpoints (and notes it also binds IPv6).

**Terminal way:**
```bash
curl -s -c j -X POST localhost:3000/api/login -H 'content-type: application/json' \
  --data '{"username":"demo","password":"demo123"}'
curl -s -b j -X POST localhost:3000/api/fetch -H 'content-type: application/json' \
  --data '{"url":"http://127.0.0.1:8081/admin/keys"}'
```
**What happened:** the server connected to *its own* `127.0.0.1:8081` and handed you the internal
service's response — including the flag. **Lesson:** "internal only" means nothing if a user can make
the server do the request.

## 5. MEDIUM — `127.0.0.1`/`localhost` are string-blocked, use another form
Medium rejects any URL whose text contains `127.0.0.1` or `localhost`. But loopback has many spellings.
`0.0.0.0` routes to loopback on Linux and isn't on the blacklist:
```
http://0.0.0.0:8081/admin/keys
```
(Others that dodge a *text* filter: `http://127.1:8081/…`, `http://2130706433:8081/…` (decimal),
`http://0x7f000001:8081/…` (hex) — all resolve to `127.0.0.1`.) **Lesson:** blacklisting a couple of
spellings of an address is hopeless; an IP has dozens of representations.

## 6. HIGH — it parses the host, so use IPv6 loopback
High is smarter: it parses the URL and blocks the *hostname* if it's an IPv4 loopback/private address.
The URL parser even normalises `127.1`, decimal, and hex back to `127.0.0.1`, so those are caught now.
But it only thought about **IPv4** — it forgot that `::1` is loopback too:
```
http://[::1]:8081/admin/keys
```
**Terminal:**
```bash
curl -s -b j -X POST localhost:3000/api/fetch -H 'content-type: application/json' \
  --data '{"url":"http://[::1]:8081/admin/keys"}'
```
**What happened:** `[::1]` is the IPv6 loopback; the internal service also listens there, and the
IPv4-only filter let it through. **Lesson:** SSRF filters must cover IPv6, `0.0.0.0`, link-local
(`169.254.*` / `fe80::`), and every private range — not just `127.0.0.1`.

## 7. IMPOSSIBLE — resolve the host and block internal IPs
The secure build doesn't guess from the text. It **resolves the hostname to an IP** and rejects the
request if that IP is loopback or private — for **both** IPv4 and IPv6. `127.0.0.1`, `0.0.0.0`,
`[::1]`, `10.x`, `192.168.x`, `169.254.x`, `fe80::…` all resolve to internal addresses and are blocked.

**The complete fix** goes one step further: after resolving, **pin the connection to that exact IP**,
so a hostname can't return a safe IP for the *check* and a loopback IP for the *actual request* (DNS
rebinding). And prefer an **allowlist** of destinations the feature is actually meant to reach.

**Lesson:** validate the *resolved address*, not the string; deny by default (allowlist); block all
internal ranges (IPv4 **and** IPv6); and pin the resolved IP to defeat rebinding.

## 8. Glossary
- **SSRF** — making a server send HTTP requests to targets the attacker chooses, reaching things the
  attacker can't reach directly.
- **Loopback / internal ranges** — `127.0.0.0/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`,
  `169.254/16` (link-local, incl. cloud metadata `169.254.169.254`), `fe80::/10`.
- **Address representations** — the same IP as dotted, short (`127.1`), decimal (`2130706433`), hex
  (`0x7f000001`), IPv4-mapped IPv6, etc.
- **DNS rebinding** — a hostname that resolves to a safe IP when validated and a dangerous one when
  fetched; defeated by pinning the connection to the checked IP.
