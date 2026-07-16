# Lab 10 — IDOR / Horizontal Privilege Escalation ("Vaultly") — Full Walkthrough

> **Flag:** `FLAG{idor_pwned}` (your live instance uses a per-instance random flag — the value you read out of the executive's document is the one you submit).

---

## 1. The concept (in plain words)

Most bugs so far let you *inject* something (a script, some SQL). This one is different: you
send a perfectly ordinary, well-formed request — the app just **fails to check that the
thing you asked for is yours to see**.

That flaw is **IDOR** — an *Insecure Direct Object Reference* — a specific kind of **broken
object-level authorization** (it's #1 on the OWASP API Security Top 10). An app exposes
objects (files, orders, messages, users) by a *direct reference* like `/api/documents/1007`.
If the server returns object `1007` without verifying that **the logged-in user owns it**,
then changing the number lets you read other people's data.

**Horizontal** privilege escalation means reaching data belonging to *another user at your
own privilege level* (a peer), as opposed to *vertical* escalation (becoming an admin).

**Analogy:** a coat-check where the tickets are numbered 1, 2, 3… and the attendant hands
you whatever coat matches the number you say — without checking the number matches *your*
ticket stub. Say "1007" and you walk out with someone else's coat.

Here the app is **Vaultly**, a document vault. You have the throwaway `demo` account. An
executive (`a.moreau`) has a confidential document — **id 1007** — containing the flag. You
never learn her password; you reach her *document*.

---

## 2. The key technique

1. **Log in as yourself** (`demo` / `demo123`) and look at **My Vault** — your own files and,
   crucially, **how they're addressed**: a numeric `id` and a share `reference`.
2. **Notice the pattern.** Your ids are small integers (1001, 1003). Objects you *don't* own
   sit at the ids in between. The share `ref` is just an encoding of the id.
3. **Change the reference.** Ask for an id/ref that isn't yours. If the server hands it over,
   that's the IDOR. Enumerate ids (a tool like Burp Intruder sweeps 1000–1100 in seconds) to
   find the interesting ones.

The whole lab is about *what check the server is missing* and how each tier tries — and fails
— to add it.

---

## 3. Setup — what you're working with

- **Sign in:** `demo` / `demo123` (shown on the login screen). That's the only account you're
  given.
- **My Vault** (`GET /api/documents`) — your own documents, always correctly scoped to you.
- **Open Document** — the attack surface:
  - `GET /api/documents/<id>` — fetch by numeric id.
  - `GET /api/documents/ref/<ref>` — fetch by share reference.
  The UI shows the **HTTP status** (200/401/403/404) of each attempt, like Burp.
- **The target:** the executive's document **id 1007** holds the flag.

Everything is plain HTTP + cookies, so `curl`, Burp, or the browser's DevTools all work. Set
a base URL:

```bash
LAB=http://<your-lab-url>
```

---

## 4. Low — no authentication at all

**The flaw:** `GET /api/documents/<id>` requires **no login whatsoever** and never checks
ownership. Anyone can read any document by number.

**Browser way:** open **Open Document**, type `1007` into *Open by document id*, click **Open**
→ HTTP 200 and the executive's recovery codes, flag included.

**Terminal way — just ask for it (and enumerate to find it):**

```bash
curl -s "$LAB/api/documents/1007"          # straight to the flag
# discover interesting ids by sweeping the range:
for i in $(seq 1001 1010); do echo "== $i =="; curl -s "$LAB/api/documents/$i"; echo; done
```

**What just happened:** a direct object reference with **no access control at all** — the
purest IDOR. No session, no ownership, nothing.

**Lesson:** object endpoints must require authentication *and* authorization; "nobody will
guess the number" is not a control.

---

## 5. Medium — logged in, but authentication ≠ authorization

**The flaw:** the endpoint now demands a **valid session** (no cookie → `401`), but it *still*
never checks that the requested document belongs to you. Any authenticated user reads any id.
And you have an account: `demo`.

**Browser way:** you're already signed in as `demo`. Open **Open Document**, request `1007` →
HTTP 200, flag revealed. (Signing out and retrying returns `401` — auth is required now.)

**Terminal way — log in, keep the cookie, then read someone else's file:**

```bash
# 1) authenticate as the throwaway account, saving the session cookie
curl -s -c jar -X POST "$LAB/api/login" \
  -H 'content-type: application/json' -d '{"username":"demo","password":"demo123"}'
# 2) request the exec's document with your own valid session
curl -s -b jar "$LAB/api/documents/1007"   # → the flag
```

**What just happened:** the developer added **authentication** and assumed the job was done.
But *authentication* (who are you?) is not *authorization* (are you allowed this object?). A
valid login for **any** account is enough.

**Lesson:** "must be logged in" is not access control. Every object read must be checked
against **the caller's identity**, not merely *that* they have one.

---

## 6. High — ownership is checked… except on the "unguessable" share link

**The flaw:** the direct path finally verifies ownership — `GET /api/documents/1007` now returns
`403` for you. But documents are *also* reachable by a **share reference**
`GET /api/documents/ref/<ref>`, and **that path was never given the ownership check** — it treats
*possession of the ref* as permission. Worse, the ref is generated predictably: it's just the
**base64url of the numeric id**. So you can forge any document's ref.

**Step 1 — learn the scheme from your OWN document.** In **My Vault**, your file id `1001` shows
ref `MTAwMQ`. Decode it:

```bash
echo -n 'MTAwMQ' | base64 -d ; echo      # -> 1001   (the ref is just base64url of the id)
```

**Step 2 — forge the victim's ref** for id `1007`:

```bash
echo -n '1007' | basenc --base64url        # -> MTAwNw   (GNU coreutils)
# or: printf '1007' | openssl base64 | tr '+/' '-_' | tr -d '='
```

**Step 3 — fetch it through the unguarded ref path** (still logged in as `demo`):

```bash
curl -s -c jar -X POST "$LAB/api/login" -H 'content-type: application/json' \
  -d '{"username":"demo","password":"demo123"}'
curl -s -b jar "$LAB/api/documents/ref/MTAwNw"   # → the flag
```

**Browser way:** *Open Document* → *Open by share reference* → paste `MTAwNw` → **Open** → 200 + flag.
(Try *Open by document id* `1007` first to see the `403` — that path is fixed; the ref path isn't.)

**What just happened:** the fix was applied to **one** code path and forgotten on a parallel one
(exactly like Lab 05's second-order SQLi, where one field was fixed and another wasn't). And the
"unguessable" reference was **security by obscurity** — a reversible encoding of the id, not a
random secret.

**Lesson:** authorize **every** path that returns an object, and never treat an *opaque-looking*
identifier as an access token. Enumerable or reversible references are not access control.

---

## 7. Impossible — the real fix (no bypass)

**The build:** **every** object path — `/:id` *and* `/ref/:ref` — checks that the document's owner
matches the **server-side session** before returning it. Forge any id or ref you like; if it isn't
yours you get `403`.

Try every technique from §4–§6: unauthenticated → `401`; authenticated but not the owner → `403`;
forged ref → `403`. Nothing leaks.

**Why this is the actual fix:** authorization is enforced **at the object, against the authenticated
principal, on every access path** — not bolted onto one route, and never delegated to the secrecy of
an identifier.

**Takeaways:**
- Check ownership/permission on **every** endpoint that returns an object, using the **server
  session** as the source of "who's asking" — never a value from the request (id, ref, header, or a
  hidden field).
- Don't rely on **unguessable/opaque ids** for access control. Random UUIDs raise the bar against
  blind enumeration but are **not** authorization — one leak (a log, a referrer, a shared link) and
  the door is open.
- Apply the check **consistently** across every route, export, and "share" path — parallel paths are
  where IDOR hides.

---

## 8. Glossary

- **IDOR (Insecure Direct Object Reference):** exposing objects by a reference (id/ref) without
  verifying the caller is authorized for that specific object.
- **Broken object-level authorization (BOLA):** the general class; OWASP API Security #1. IDOR is the
  common name for it.
- **Horizontal privilege escalation:** accessing a *peer* user's data (same privilege level).
- **Vertical privilege escalation:** gaining *higher* privileges (e.g., user → admin) — the next lab.
- **Authentication vs authorization:** *authentication* = who you are (login); *authorization* = what
  you're allowed to do/see. Medium tier confuses the two.
- **Enumeration:** sweeping sequential/guessable ids (e.g., Burp Intruder) to discover objects.
- **Security by obscurity:** relying on a value being hard to guess (an "unguessable" ref) instead of
  a real access check. The high tier's downfall.
- **Session:** the server-side record of who a cookie belongs to — the trustworthy answer to "who is
  asking?", unlike anything in the request body/params.
