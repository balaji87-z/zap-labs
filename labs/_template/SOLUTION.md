# Lab NN — <Title> · Beginner's Walkthrough

Write this for someone who has **never done this before**. Explain the concept in plain
words (an analogy helps), then teach every step — in the **browser** *and* the
**terminal** — with "what just happened" notes and expected output. Match the exploit in
`smoke.sh`. Follow the structure below (see labs 01–03 for finished examples).

---

## 1. What is <this vulnerability>?

Plain-English explanation of the vulnerability class and *why* it happens. Use an
everyday analogy. State the goal: what the player captures (the flag) and from where.

> **Flag** = the `FLAG{...}` string submitted in ZAP-LABS to score.

## 2. Key technique / concept

Teach the one core idea the exploit relies on (e.g. UNION, cookies, the sink). Break the
payload/steps into labelled parts and explain each.

## 3. Set up

- Launch the lab, find the `PORT`, click **open target ↗**.
- Note the endpoints the exploit touches and what each does.
- Mention any beginner tools (`curl`, DevTools) and link back to an earlier lab's guide.

---

## 4. Low — <what makes it easy>

**The plan:** 1-2 lines. Then:

### Browser way
Step-by-step point-and-click.

### Terminal way
```bash
BASE=http://localhost:PORT
# commented steps that end in FLAG{...}, with expected output shown
```
**What just happened:** explain the mechanism in one short paragraph.

## 5. Medium — <the control + how it's bypassed>

Explain the defense, the flaw in it, and the bypass. Browser + terminal.
**Lesson:** why this control isn't a real fix.

## 6. High — <the residual / forgotten flaw>

Explain discovery + exploitation (and a real-tool version, e.g. sqlmap/hydra/Burp, if it
applies). Browser + terminal.
**Lesson:** what defenders miss here.

---

## 7. Impossible — the real fix (no flag)

Explain why every bypass fails and teach the correct, complete mitigation. Not scored.

## 8. Recap / glossary

Bullet-list the key terms a beginner just learned. End with the scoring note:

**Scoring:** submit each level's `FLAG{...}` in ZAP-LABS; low + medium + high complete
the lab. Impossible is study-only.
