# Lab 02 — Session Fixation

Vulnerable target for ZAP-LABS lab id `2`. "MailBox" webmail. Design mirrors
lab 01; launched on the **isolated (no-egress) network** by the lab-manager.

An admin **bot** (POST /report) visits a link you share, then logs in. If the app
doesn't regenerate the session on login, a session token *you fixed* becomes an
authenticated admin session — read the flag from `/dashboard`.

## Run locally
```bash
docker build -t zaplabs/lab-02 .
docker run --rm -p 3000:3000 -e SEC_LEVEL=low -e FLAG='FLAG{demo}' zaplabs/lab-02
# or: npm install && npm run dev
```

## Security levels (`SEC_LEVEL`)
| Level | Behaviour |
|-------|-----------|
| `low` | Any page adopts `?SESSIONID=` from the URL; no regeneration on login. |
| `medium` | Only the overlooked `/welcome` redirect trusts a URL session id; no regeneration. |
| `high` | Session regenerated on login + HttpOnly cookie — fixation defeated. |

## Intended solve (low)
1. Pick a token, set your own cookie by visiting `/?SESSIONID=attacker123`.
2. Share the link `http://mailbox/?SESSIONID=attacker123` with the admin (report form).
3. The bot visits it (adopting your token) then logs in — your token is now an admin session.
4. Visit `/dashboard` with `SESSIONID=attacker123` → copy the `FLAG{...}`, submit in ZAP-LABS.

**medium:** use `/welcome?SESSIONID=attacker123` (the only sink that still trusts the URL).
**high:** login regenerates the session, so the fixed token never authenticates — no flag.
