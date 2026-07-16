# Lab 11 — Vertical Privilege Escalation ("Meridian") — Full Walkthrough

> **Flag:** `FLAG{privesc_pwned}` (your live instance uses a per-instance random flag — the value you read out of the org's admin settings is the one you submit).

---

## 1. The concept (in plain words)

Lab 10 (IDOR) let you reach *another user's data at your own level*. This lab is about
climbing **up** a level: a normal user invoking functionality reserved for **admins**. That's
**vertical privilege escalation**, and the underlying flaw is **broken function-level
authorization** — #5 on the OWASP API Security Top 10.

The app exposes admin-only *actions/endpoints* (list every user, read the org's secret
settings). The server checks *that you're logged in* but fails to properly check *what role
you have* before running the privileged function. So an ordinary member calls the admin
endpoint and it just… works.

**Analogy:** an office where the staff door opens for anyone holding *a* badge — it never
checks whether the badge is a **visitor** pass or a **manager** pass. You were issued a
visitor badge; you walk into the server room anyway.

Here the app is **Meridian**, a team operations console. You have the throwaway `demo`
**member** account. The org's admin-only **integration master key** (in `/api/admin/settings`)
is the flag. You never learn an admin's password — you gain admin **capability**, not admin
**credentials**.

---

## 2. The key technique

1. **Log in as yourself** (`demo` / `demo123`) and note your role: **member**.
2. **Find the privileged functions.** The **Admin Console** tab lists admin-only endpoints
   (`/api/admin/settings`, `/api/admin/users`). These should refuse a member.
3. **Ask anyway — and vary *how* you ask.** Call the endpoint directly; forge the role the
   app forwards; hunt for a sibling route that forgot the check. If any returns `200` with the
   secret, that's the broken authorization.

The whole lab is about *where the role check is missing or trusts the wrong source*, and how
each tier tries — and fails — to add it.

---

## 3. Setup — what you're working with

- **Sign in:** `demo` / `demo123` (shown on the login screen). Role: **member**.
- **My Projects** (`GET /api/projects`) — your own work, correctly scoped to you.
- **Admin Console** — the attack surface. It probes privileged endpoints and shows the
  **HTTP status** (200/401/403) like Burp:
  - `GET /api/admin/settings` — org secrets (**holds the flag**).
  - `GET /api/admin/users` — every user in the org.
  - `GET /api/internal/settings` — a legacy alias (matters at high).
  - An **"Act as (X-User-Role)"** selector — forwards a claimed role header (matters at medium).
- **Recon:** `GET /robots.txt` leaks the `/api/internal/` namespace.

Everything is plain HTTP + cookies, so `curl`, Burp, or DevTools all work. Set a base URL and
grab a session:

```bash
LAB=http://<your-lab-url>
curl -s -c jar -X POST "$LAB/api/login" \
  -H 'content-type: application/json' -d '{"username":"demo","password":"demo123"}'
```

---

## 4. Low — no role check at all

**The flaw:** the admin endpoints require a login but never check your **role**. A logged-in
member is (wrongly) treated as allowed to do anything.

**Browser way:** open **Admin Console**, leave the path as `/api/admin/settings`, click
**Send** → HTTP 200 and the org secrets, flag included.

**Terminal way — just ask (you already have a session in `jar`):**

```bash
curl -s -b jar "$LAB/api/admin/settings"     # → integrationMasterKey = the flag
curl -s -b jar "$LAB/api/admin/users"        # bonus: every user in the org
```

**What just happened:** the developer gated the route on *authentication* and forgot
*authorization*. Being signed in is not the same as being an admin.

**Lesson:** every privileged function needs an explicit **role/permission** check — "logged
in" is not "allowed."

---

## 5. Medium — the role check trusts a value you control

**The flaw:** a role check now exists, but it reads the role from a **request header**
(`X-User-Role`) that a front-end "gateway" forwards — and the client can set that header to
anything. So you simply *claim* to be an admin.

**Browser way:** in **Admin Console**, set **Act as (X-User-Role)** to `admin`, then **Send**
`/api/admin/settings` → HTTP 200 + flag. (Leave it on `member` and you get `403`.)

**Terminal way — forge the header:**

```bash
# member session, but claim the admin role in the header the backend trusts
curl -s -b jar -H 'X-User-Role: admin' "$LAB/api/admin/settings"   # → the flag
# without the forged header you're refused:
curl -s -b jar "$LAB/api/admin/settings"                           # → 403
```

**What just happened:** the server derived *authorization* from a **client-supplied value**.
Anything in the request (a header, a body field, a cookie the client can edit) is attacker
input — including a role.

**Lesson:** determine the role from the **trusted server session**, never from a header or
field the caller can set. Trusting `X-Forwarded-*` / `X-User-Role` from the client is a
classic escalation.

---

## 6. High — session role check… except one forgotten route

**The flaw:** the role is finally checked against your **server session**, so
`GET /api/admin/settings` returns `403` for a member and a forged header no longer helps. But
a **legacy alias**, `GET /api/internal/settings`, returns the *same* secrets and **was never
given the check**. One missed route is total escalation.

**Step 1 — confirm the front door is locked:**

```bash
curl -s -b jar "$LAB/api/admin/settings"                        # → 403
curl -s -b jar -H 'X-User-Role: admin' "$LAB/api/admin/settings" # → 403 (header ignored now)
```

**Step 2 — recon for other doors.** Check what the app hides from crawlers:

```bash
curl -s "$LAB/robots.txt"
# User-agent: *
# Disallow: /api/admin/
# Disallow: /api/internal/      <-- a whole namespace you weren't shown
```

**Step 3 — hit the forgotten legacy route:**

```bash
curl -s -b jar "$LAB/api/internal/settings"    # → 200 + the flag
```

**Browser way:** in **Admin Console**, send `/api/admin/settings` (see the `403`), then type
`/api/internal/settings` into the endpoint box and **Send** → 200 + flag. (The `/robots.txt`
tip is shown right there.)

**What just happened:** the guard was added **per route** and one route slipped through —
exactly like Lab 05's second-order SQLi (one field fixed, another forgotten) and Lab 10's
unguarded share-ref path. A denylist you must remember to extend to every endpoint *will*
eventually miss one.

**Lesson:** don't scatter the check across routes. A forgotten alias, an old `/internal/`
endpoint, a new feature shipped without the guard — any single gap is full escalation.

---

## 7. Impossible — the real fix (no bypass)

**The build:** a **single server-side RBAC pre-handler** guards **every** privileged route
(`/api/admin/*` *and* `/api/internal/*`), deriving the role from the **trusted session**.
There is no un-guarded alias and no header is trusted.

Try every technique from §4–§6: direct call → `403`; forged `X-User-Role: admin` → `403`;
legacy `/api/internal/settings` → `403`. Nothing leaks.

**Why this is the actual fix:** authorization is enforced **centrally**, **from the session**,
**on every privileged function** — not bolted onto individual routes and never derived from
request input.

**Takeaways:**
- Enforce function-level authorization **in one place** (middleware/pre-handler) that covers
  every privileged route by pattern — so a new or legacy endpoint can't be shipped without it.
- Derive the role/permission from the **server session**, never from a header, cookie value,
  or body the client can set.
- **Deny by default:** privileged routes should require an explicit allow, so *forgetting* the
  check fails closed (403), not open.

---

## 8. Glossary

- **Vertical privilege escalation:** gaining *higher* privileges than your account should have
  (member → admin), by invoking functionality above your level.
- **Horizontal privilege escalation:** reaching a *peer* user's data at your own level (Lab 10).
- **Broken function-level authorization (BFLA):** the general class; OWASP API Security #5 —
  privileged *functions/endpoints* reachable by unprivileged callers.
- **Authentication vs authorization:** *authentication* = who you are (login); *authorization*
  = what you're allowed to do. Low tier checks only the first.
- **RBAC (role-based access control):** granting access by the caller's role; here the fix is
  a central RBAC check off the session.
- **Trusting client input for identity:** deriving role/permission from a header
  (`X-User-Role`, `X-Forwarded-*`), cookie, or body the client controls — the medium-tier flaw.
- **Fail closed / deny by default:** unless an explicit allow is present, refuse — so a missing
  check errs toward `403`, not toward exposure.
- **Session:** the server-side record of who a cookie belongs to — the trustworthy source of
  "what role is asking?", unlike anything in the request itself.
