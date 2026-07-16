# Lab 01 — Credential Stuffing · Beginner's Walkthrough

This guide assumes you've **never done this before**. It explains what the
vulnerability is, why it works, and walks every single step — in the browser *and*
in the terminal. Take your time; read the "What just happened" notes.

---

## 1. What is credential stuffing?

People reuse the same password on many websites. When one website gets hacked, the
attackers publish huge lists of `email:password` pairs (called **"combo lists"** or
**"breach dumps"**). Attackers then take those leaked pairs and **try them on other
websites**, hoping someone reused their password. That's credential stuffing.

- It is **not** password *guessing* (brute force). You're not trying random passwords —
  you're replaying passwords that are already known to be real, just leaked from
  somewhere else.
- It works because of **password reuse**, not because the password is weak.

In this lab, the site "CorpPortal" is a company login. A breach dump from *another*
site is floating around, and **one employee reused their password**. Your job: find
that person, log in as them, and read the secret (the **flag**) on their dashboard.

> **Flag?** A flag is a unique string like `FLAG{...}` that proves you succeeded. You
> copy it and paste it into the ZAP-LABS "Submit" box to score the level.

---

## 2. Set up: launch the target and find its address

1. In ZAP-LABS, open the **Credential Stuffing** lab and click **LAUNCH TARGET**.
2. You'll get a URL like `http://localhost:34123`. That number (`34123`) is the
   **port** — your private copy of the target. Everywhere below, replace `PORT` with it.
3. Click **open target ↗** to see the login page in your browser.

Two ways to solve it — pick whichever you're comfortable with:
- **Browser way** — point and click. Good for understanding.
- **Terminal way** — using `curl`, a command that sends web requests. This is how real
  testers automate it, and it's exactly what the auto-grader (`smoke.sh`) does.

> **What is `curl`?** A tool that makes the same web requests your browser does, but
> from the command line so you can see and script every detail. It's pre-installed on
> macOS/Linux and in Git Bash on Windows.

---

## 3. Recon: read the leaked password dump

The site foolishly hosts the leaked combo list at `/dump.txt`. Open it:

- **Browser:** visit `http://localhost:PORT/dump.txt`. You'll see ~200 `email:password`
  lines. Almost all are strangers from the other breach — noise.
- **Terminal:**

```bash
BASE=http://localhost:PORT          # <-- set your real port
curl -s "$BASE/dump.txt" | grep "corp.local"
```

`grep "corp.local"` filters the list to only lines with the company's email domain
(`@corp.local`). You'll see one that matters:

```
j.reyes@corp.local:sunshine
```

**What just happened:** you found a corporate account (`j.reyes@corp.local`) whose
password (`sunshine`) leaked elsewhere. If that employee reused it here, this one pair
is your way in. Everything below is just *using* it against each difficulty level.

---

## 4. Low level — no protections

The site has nothing stopping automated logins. Just log in.

### Browser way
1. Go to `http://localhost:PORT`.
2. Email: `j.reyes@corp.local` — Password: `sunshine` — click **Sign in**.
3. You land on the dashboard. The **flag** is shown in a box. Click **Copy flag**.

### Terminal way
```bash
# Step 1: log in. -c jar saves the session cookie the server gives us into a file "jar".
curl -s -c jar -H 'Content-Type: application/json' \
  --data '{"email":"j.reyes@corp.local","password":"sunshine"}' \
  "$BASE/api/login"

# Step 2: use that saved cookie (-b jar) to load the private dashboard data.
curl -s -b jar "$BASE/api/me"
```

Expected output of step 2:

```json
{"ok":true,"email":"j.reyes@corp.local","displayName":"Jordan Reyes","flag":"FLAG{...}"}
```

> **What is a cookie / session?** After you log in, the server hands your browser a
> secret token (a **cookie**) that means "this person is logged in". Every later request
> includes it so the server knows who you are. `-c jar` tells curl to *save* cookies to
> a file called `jar`; `-b jar` tells it to *send* them back. That's how curl "stays
> logged in" between the two commands.

Copy the `FLAG{...}` value and submit it in ZAP-LABS. **Low is done.**

---

## 5. Medium level — rate limiting (10 logins/min per IP)

Now the site limits how many login attempts one computer can make per minute (a
**rate limit**). After 10 tries in a minute you get blocked with an error (`429 Too
Many Requests`).

**Key insight:** a rate limit only slows down people *guessing thousands of passwords*.
You are not guessing — you already know the one correct pair from `/dump.txt`. So you
log in on the **first** try and never hit the limit.

The exploit is **exactly the same** as Low:

```bash
curl -s -c jar -H 'Content-Type: application/json' \
  --data '{"email":"j.reyes@corp.local","password":"sunshine"}' \
  "$BASE/api/login"
curl -s -b jar "$BASE/api/me"      # -> FLAG{...}
```

> If you were replaying the *whole* dump instead, you'd add a small delay between
> attempts (e.g. wait ~7 seconds) to stay under 10/min. But finding the one reused
> credential first makes that unnecessary.

**Lesson:** rate limiting raises the cost of *spraying* many guesses, but it does
nothing about **password reuse** — one correct credential still walks in.

---

## 6. High level — rate limit + CAPTCHA after 5 failures

Same as Medium, plus: after **5 failed** logins from your IP, the site demands a
**CAPTCHA** (a little "what is 3 + 4?" puzzle) before it will check your password again.

**Key insight (same idea, stronger):** the CAPTCHA only appears after *failures*.
Because you identified the single working credential offline, you succeed on attempt #1
— you never rack up 5 failures, so the CAPTCHA never appears. The Low/Medium commands
work unchanged.

```bash
curl -s -c jar -H 'Content-Type: application/json' \
  --data '{"email":"j.reyes@corp.local","password":"sunshine"}' \
  "$BASE/api/login"
curl -s -b jar "$BASE/api/me"      # -> FLAG{...}
```

**If you *did* trip the CAPTCHA** (by failing 5 times on purpose), here's how to answer it:

```bash
# Ask the server what's currently required:
curl -s "$BASE/api/captcha"
# -> {"required":true,"question":"What is 3 + 4?","token":"abc.def.123"}

# Send the answer (7) plus the token, along with the login:
curl -s -c jar -H 'Content-Type: application/json' \
  --data '{"email":"j.reyes@corp.local","password":"sunshine","captcha":"7","captcha_token":"abc.def.123"}' \
  "$BASE/api/login"
curl -s -b jar "$BASE/api/me"
```

**Lesson:** a CAPTCHA stops a *machine making many attempts*. It can't help once the
attacker already knows the one correct answer.

---

## 7. Impossible level — MFA (there is no flag here)

Launch this level and try the same attack. The password is **accepted as correct**, but
the server replies:

```
Password correct — but multi-factor authentication is required.
```

`GET /api/me` stays logged out, so **no flag** is ever shown. This level is not scored —
it exists so you can see the real fix and confirm the attack fails.

**Why it's secure:** with **Multi-Factor Authentication (MFA)**, knowing the password is
not enough — you also need a second factor (a code from the user's phone/app) that the
attacker doesn't have. Credential stuffing relies on password-only login; MFA ends it.

> Rate limits and CAPTCHAs are still worth having (they slow attackers down), but only
> MFA actually *stops* a correct-but-stolen password.

---

## 8. Recap / glossary

- **Credential stuffing** — replaying leaked `email:password` pairs from one site on
  another, exploiting password reuse.
- **Combo list / breach dump** — a file of leaked credentials (here: `/dump.txt`).
- **Cookie / session** — the token that keeps you "logged in" after authenticating
  (`-c` saves, `-b` sends, in curl).
- **Rate limit** — a cap on requests per minute; slows guessing, not reuse.
- **CAPTCHA** — a human-check puzzle; slows automation, not a known-correct login.
- **MFA** — a required second factor; the actual defense.
- **Flag** — the `FLAG{...}` proof-of-solve you submit in ZAP-LABS.

**Scoring:** each level (low/medium/high) is submitted separately and scores its own
points; solving all three completes the lab. Impossible is study-only.
