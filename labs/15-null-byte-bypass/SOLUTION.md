# Lab 15 — Null Byte Bypass ("Ledgerline") · Walkthrough

## 1. The idea (in plain words)
Some apps try to "only let you open the right kind of file" by **gluing an extension onto whatever
name you give them**. Ledgerline does exactly that: you ask for a report by name, and the server
reads `reports/<name>.txt`. So if you ask for `secret`, it reads `secret.txt`.

The problem: the **flag lives in `secret.cfg`** — not a `.txt` file. The appended `.txt` is supposed
to make it unreadable (`secret.cfg` → `secret.cfg.txt`, which doesn't exist). To read it you have to
**cut the appended extension back off**. The oldest trick for that is the **null byte**.

**Analogy:** a null byte (`\0`, written `%00` in a URL) is the character C uses to mark "end of
string." Old code that hands your filename to a C library stops reading at the first null — so
`secret.cfg\0.txt` is seen as just `secret.cfg`. The `.txt` is still there, but ignored. That's a
"null-byte truncation" bypass.

## 2. Key technique
Make the server build `secret.cfg` + `.txt`, then get it to **truncate at a null byte** you slipped
in — so the extension is dropped and it reads `secret.cfg`.

## 3. Setup
Sign in as **`demo` / `demo123`**. Open a report and watch the request: the browser calls
`GET /api/read?doc=welcome` and the server reads `reports/welcome.txt`. Read **`/robots.txt`** — it
mentions `secret.cfg`, that the reader appends `.txt`, and a legacy `X-Report-Name` header.

Confirm the extension is appended: `?doc=secret.cfg` → 404, and the error shows it tried
`secret.cfg.txt`. You need to lose that `.txt`.

## 4. LOW — legacy null-byte truncation
The reader appends `.txt`, then "tidies" the name by cutting it at the first null byte.

**Browser way:** in the *doc* box type `secret.cfg%00` and Read. (The value goes into the query
string verbatim.)

**Terminal way:**
```bash
# log in, keep the cookie
curl -s -c j -X POST localhost:3000/api/login -H 'content-type: application/json' \
  --data '{"username":"demo","password":"demo123"}'
# %00 = the null byte
curl -s -b j 'localhost:3000/api/read?doc=secret.cfg%00'
```
**What happened:** the server built `secret.cfg` + `.txt` = `secret.cfg\0.txt`, then truncated at the
`\0` → `secret.cfg`. Flag returned. **Lesson:** appending an extension does not restrict what you
read if the name can still be truncated.

## 5. MEDIUM — the null byte is stripped, so double-encode it
Medium got wise and **removes raw null bytes** before use — so `%00` becomes nothing and you read
`secret.cfg.txt` (404). But there's a subtle bug: after stripping, it **decodes the input again** and
still truncates. So hide the null one encoding-layer deeper.

- `%00` is the null byte.
- `%2500` is `%00` **URL-encoded again** (the `%` became `%25`). The framework decodes the URL once,
  giving the *text* `%00` — which the null-strip doesn't recognise. Then the app decodes a second
  time, turning `%00` into a real `\0`, and truncates.

**Browser way:** *doc* = `secret.cfg%2500`, Read.

**Terminal way:**
```bash
curl -s -b j 'localhost:3000/api/read?doc=secret.cfg%2500'
```
**What happened:** strip saw the literal text `%00` (no raw null yet) and left it; the extra decode
revived the null; truncation dropped `.txt`. **Lesson:** stripping a *character* is a denylist —
attackers just deliver it in a form your filter doesn't see yet (double-encoding).

## 6. HIGH — the query is clean, but a forgotten header isn't
High fully decodes the `?doc=` value and strips nulls in a loop, so both `%00` and `%2500` are dead
there. But Ledgerline has a **legacy "export" path** that lets a report name arrive in the
`X-Report-Name` **header** — and a refactor forgot to run that input through the same sanitiser. It's
fed to the reader raw (decoded once, then truncated).

**Browser way:** tick **"Advanced: send the name via the legacy `X-Report-Name` header"**, put
`secret.cfg%00` in the *doc* box, and Read.

**Terminal way:**
```bash
curl -s -b j -H 'X-Report-Name: secret.cfg%00' 'localhost:3000/api/read'
```
**What happened:** the header sink does `decode → append .txt → truncate at null`, so `secret.cfg%00`
→ `secret.cfg\0.txt` → `secret.cfg`. **Lesson:** validation has to cover **every** way a value can
enter the code — the query, headers, body, cookies. Fixing one entry point isn't fixing the bug.
(Find the header via `/robots.txt`.)

## 7. IMPOSSIBLE — reject null bytes, force the extension, confine
The secure build:
1. **Fully decode** the input, then **reject anything containing a null byte** (400) — no matter how
   it was encoded. You can't truncate what isn't allowed in.
2. **Force** the `.txt` extension (and only serve from the reports folder), so a `.cfg` can never be
   the file that's read.
3. Reject `..` so traversal can't sidestep it.

`secret.cfg` is unreachable by any encoding. **Lesson:** don't sanitise-and-continue — **reject**
dangerous input, and prefer an **allowlist** (known report names / a fixed extension) over gluing
user input into a path.

## 8. Glossary
- **Null byte (`\0` / `%00`)** — the C "end of string" marker; makes truncation-prone code stop early.
- **Truncation bypass** — using a terminator so an appended suffix (like `.txt`) is ignored.
- **Double URL-encoding (`%2500`)** — encoding the `%` again so a single-decode filter misses the
  payload and a later decode revives it.
- **Forgotten sink** — a second input path (here a header) that skips the validation applied elsewhere.
- **Allowlist vs denylist** — allow only known-good (report names / `.txt`) instead of trying to strip
  known-bad (null bytes) — the denylist always leaks.
