# Lab 20 — Business Logic / Price Manipulation ("Cartflow") · Walkthrough

## 1. The idea (in plain words)
Most vulnerabilities are the app doing something it *shouldn't be able to* — parsing a bad string,
running a shell command. **Business-logic** bugs are different: every request is perfectly valid
HTTP, nothing is "malformed." The flaw is that the app **trusts the wrong thing** or **does the right
checks in the wrong order**. You win by using the app exactly as designed — just with values the
designer never imagined, or faster than the designer expected.

Cartflow is a shop. You have **100 store credits**. The **Vault Pass** costs **500** and hands you the
flag on purchase. You can't afford it honestly — so you break the *rules of commerce*: who decides the
price, whether a discount can exceed 100%, and whether a "use once" promo really is used once.

**Analogy:** it's like a self-checkout where (low) you type your own price on the sticker, (medium)
the "% off" field accepts 100, and (high) you can swipe a single-use coupon through two lanes at once
before the register syncs.

## 2. Key technique
Three classic business-logic bug classes, one per tier:
1. **Client-controlled price** — the server trusts a `unitPrice` you send.
2. **Missing bounds** — a `discountPercent` with no upper cap → 100% (or more) off.
3. **Race condition (TOCTOU)** — a single-use promo is *checked* then *committed* with a gap in
   between; fire many requests at once and they all pass the check before any commits.

The flag comes back in the checkout receipt the moment a Vault Pass purchase succeeds.

## 3. Setup
Sign in as **`demo` / `demo123`**. You land on the store with a **100 credits** pill. The Vault Pass is
500. Read **`/robots.txt`** — it brags that "prices and the WELCOME promo are validated server-side"
(they aren't, on the scored tiers). Two tools on the right:
- **Checkout console** — craft the raw `POST /api/checkout` body (add `unitPrice`, `discountPercent`,
  or `coupon` fields). Empty fields are omitted.
- **Promo: WELCOME** — redeem the single-use welcome credit once, or fire **×20 concurrent** redeems.

Everything below can be done in the browser with those two panels, or with `curl`.

```bash
# log in and keep the session cookie in ./j
curl -s -c j -X POST localhost:3000/api/login -H 'content-type: application/json' \
  --data '{"username":"demo","password":"demo123"}'
curl -s -b j localhost:3000/api/wallet     # {"credits":100,...}
```

## 4. LOW — the server trusts your price
No validation: if the checkout body includes a `unitPrice`, the server uses it.

**Browser way:** Checkout console → `itemId = vault`, `qty = 1`, `unitPrice = 0` → **Send checkout**.

**Terminal way:**
```bash
curl -s -b j -X POST localhost:3000/api/checkout -H 'content-type: application/json' \
  --data '{"itemId":"vault","qty":1,"unitPrice":0}'
```
**What happened:** the server computed `total = unitPrice * qty = 0`, saw `0 <= 100 credits`, charged
you 0, and returned the receipt **with the flag**. **Lesson:** the price of a product is *server data*,
never a request field. The client may send *what* and *how many*, never *how much it costs*.

## 5. MEDIUM — a discount with no ceiling
Now the server looks up the real price (your `unitPrice` is ignored) and rejects `qty < 1` — a "basic
range check." But it applies a client `discountPercent` **without capping it at 100**.

**Browser way:** Checkout console → `itemId = vault`, `qty = 1`, `discountPercent = 100` → Send.

**Terminal way:**
```bash
curl -s -b j -X POST localhost:3000/api/checkout -H 'content-type: application/json' \
  --data '{"itemId":"vault","qty":1,"discountPercent":100}'
```
**What happened:** `total = 500 * 1 * (1 - 100/100) = 0`. (Send `150` and the total goes *negative* —
the shop would *credit* you.) The developer validated one field (quantity) and forgot the other.
**Lesson:** validate **every** numeric input against a sensible range — a percentage is `0..100`,
a quantity is `>= 1`, money is never negative.

## 6. HIGH — race the single-use promo
Checkout is now honest: the price and any discount are **server-authoritative** — a `coupon` only
works if it's in the server's table (`SAVE10`/`SAVE20`) and it's capped, so the best you can do is
`SAVE20` → 400, still more than your 100. The vault is genuinely 500 and you have 100.

The weak spot moved to the **WELCOME promo** (`+250` credits, "once per account"). Its redemption is:
```
if (alreadyRedeemed) reject          // 1. CHECK
await persist()                      // 2. …a gap (a DB round-trip)…
markRedeemed(); credits += 250       // 3. ACT
```
Between the *check* and the *act* there's a window. Fire **many redeems at once** and they **all** pass
step 1 before any reaches step 3 — so the wallet is credited several times. Two successful credits
(100 + 250 + 250 = 600) already clear the 500 vault.

**Browser way:** Promo panel → **⚡ Redeem ×20 (concurrent)**. Watch the credits pill jump past 500.
Then Checkout console → `itemId = vault`, `qty = 1`, no price/discount → Send. Flag.

**Terminal way:**
```bash
# fire 20 concurrent redeems of the "single-use" promo
for i in $(seq 1 20); do
  curl -s -b j -X POST localhost:3000/api/redeem -H 'content-type: application/json' \
    --data '{"code":"WELCOME"}' >/dev/null &
done; wait
curl -s -b j localhost:3000/api/wallet            # credits now well over 500
# buy the vault at the honest price
curl -s -b j -X POST localhost:3000/api/checkout -H 'content-type: application/json' \
  --data '{"itemId":"vault","qty":1}'             # receipt contains the flag
```
Do it **sequentially** instead (redeem, wait for the reply, redeem again) and the second call is
rejected with `409 already redeemed` — you only ever get one `+250` (350 < 500). The bug is purely the
**concurrency**. In **Burp**, send the redeem request to **Intruder**, choose the **null-payload** type
with ~30 requests, and (Burp 2023.10+) set the attack to **"Send group in parallel (single packet)"** —
same effect as the loop above.

**What happened:** a check-then-act on shared state with an `await` in the middle is a **TOCTOU race**.
Even single-threaded Node interleaves requests at every `await`, so "single-use" wasn't atomic.
**Lesson:** guard limited resources with an **atomic** operation — a unique DB constraint / `INSERT …
ON CONFLICT`, a `SELECT … FOR UPDATE`, an atomic compare-and-set, or a per-key lock — so the *claim*
happens with no gap before the effect.

## 7. IMPOSSIBLE — why the secure build can't be moved
The reference build fixes all three:
- **Price + discount are server-authoritative.** Any client `unitPrice`/`discountPercent` is ignored;
  only a validated, **capped** server coupon applies. LOW and MEDIUM do nothing.
- **Redemption is atomic.** The promo is **claimed synchronously *before* the await**
  (`if (redeemed) reject; redeemed.add(code); await persist(); credit()`), so a burst of 20 sees
  exactly **one** winner — the other 19 get `409`. One `+250` leaves you at 350, short of the 500 vault.

There is no ordering of requests that buys the vault. **Lesson:** decide value on the server, validate
every field's range, and make "use once / buy once / limited stock" operations atomic.

## 8. Glossary
- **Business-logic vulnerability** — an abuse of the application's *rules* using valid requests; no
  malformed input, so input filters and WAFs don't see it.
- **Client-side trust** — believing a value the client controls (price, role, total, `isAdmin`). The
  client can send anything; only server state is trustworthy.
- **TOCTOU (time-of-check to time-of-use)** — a gap between checking a condition and acting on it, during
  which the condition can change. The heart of most **race conditions**.
- **Race condition** — a bug whose outcome depends on the timing/interleaving of concurrent operations.
  Exploited by firing requests in parallel (curl `&`, Burp Intruder single-packet, Turbo Intruder).
- **Idempotency / atomic claim** — making an operation take effect **exactly once** even under
  concurrency (unique constraints, `ON CONFLICT`, row locks, compare-and-set, mutexes).
- **Range validation** — bounding every numeric input (percent `0..100`, quantity `>= 1`, price from
  the server, totals `>= 0`) instead of trusting the client to be reasonable.
