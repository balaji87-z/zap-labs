# ZAP-LABS · Lab 19 — JWT Authentication Bypass ("Keyhole")

An admin console with **no database** and **no victim bot**. Login issues a **JWT** (`Authorization:
Bearer`) carrying your `role`; `GET /api/admin/flag` returns the flag only for `role=admin`. The
`demo` account is a plain user — forge an admin token by abusing how the server **verifies** the JWT.
JWTs are signed/verified by hand with `node:crypto` (no library) so each tier shows a specific flaw.

Sign in with **`demo` / `demo123`**. `/robots.txt` points at `/api/admin/flag`; the RS256 public key
is at **`/api/pubkey`**.

## Tiers (`SEC_LEVEL`)
- **low** — accepts **`alg:none`**: strip the signature and set `role:admin`.
- **medium** — HS256 with a **weak secret**: crack it from your own token (a small wordlist), then sign
  a `{role:admin}` token with it.
- **high** — **RS256/HS256 algorithm confusion**: the verifier trusts the token's `alg`, and for HS256
  it HMACs with the RSA **public key**. Fetch `/api/pubkey` and sign an HS256 `{role:admin}` token
  using that PEM as the secret.
- **impossible** — pins RS256, verifies with the public key, rejects `none`/HS*, checks `exp`. No
  forgery works (unscored reference).

## Run
```bash
npm install && npm --prefix web install
npm run dev        # tsx server on :3000
# The smoke's crypto forgery lives in forge.mjs (host-side, not shipped in the image).
# Validate via the Docker smoke: labs/smoke-test.sh 19
```

The flag is injected per instance via `FLAG`. In the SPA you can paste a forged token to test it, or
forge with jwt.io / a script / the attacker console. The container is `isolated`, no DB, no bot.
