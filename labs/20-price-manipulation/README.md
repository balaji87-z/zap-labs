# ZAP-LABS · Lab 20 — Business Logic / Price Manipulation ("Cartflow")

The **capstone**. A small store with a **per-user wallet** (100 credits), **no database** and **no
victim bot** — the attacker abuses the *rules of commerce* on their own account. The premium **Vault
Pass** (`itemId: vault`, 500 credits) returns the flag in its checkout receipt; you can't afford it
honestly, so you break checkout / promo logic.

Sign in with **`demo` / `demo123`**. `/robots.txt` claims prices and the WELCOME promo are validated
server-side (they aren't, on the scored tiers).

## Endpoints
- `GET  /api/catalog` — items + prices.
- `GET  /api/wallet` — your credits, owned items, redeemed promos.
- `POST /api/redeem {code}` — single-use `WELCOME` promo (+250 credits). **The race sink.**
- `POST /api/checkout {itemId, qty, unitPrice?, discountPercent?, coupon?}` — buy. **The price sinks.**

## Tiers (`SEC_LEVEL`)
- **low** — checkout trusts a client `unitPrice` → `{"itemId":"vault","unitPrice":0}` buys it free.
- **medium** — server price + `qty >= 1` range check, but an **unbounded** client `discountPercent` →
  `{"itemId":"vault","discountPercent":100}` → total 0 (send >100 to go negative and get credited).
- **high** — price + discount fully server-authoritative (only capped server coupons apply). The
  single-use `WELCOME` promo redeems with a **check-then-act race** → fire concurrent `/api/redeem`
  to over-credit the wallet past 500, then buy the vault honestly.
- **impossible** — server-authoritative pricing + **atomic** redemption (claimed before the await) →
  no price/discount trust and exactly one redeem wins. Unsolvable reference build.

## Run
```bash
npm install && npm --prefix web install
npm run dev        # tsx server on :3000
```
The race is genuine even on single-threaded Node: the redemption `await`s a simulated persist between
the check and the commit, so concurrent requests interleave. Validate via the Docker smoke (the high
tier fires 20 parallel redeems): `labs/smoke-test.sh 20`.

State is in-memory (ephemeral container); `isolated`; DEFAULT hardened runtime (128 MB, read-only
rootfs, cap-drop ALL). The flag is injected per instance via `FLAG`.
