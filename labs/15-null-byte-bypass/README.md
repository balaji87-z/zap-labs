# ZAP-LABS · Lab 15 — Null Byte Bypass ("Ledgerline")

A report viewer with **no database** and **no victim bot**. `GET /api/read?doc=<name>` **appends a
fixed `.txt` extension** and reads `reports/<name>.txt`, so a non-report file (`secret.cfg`, holding
the flag) is meant to be unreadable. Defeat the appended extension — the classic null-byte
truncation bug and its variants — to read it. Traversal (`..`) is rejected everywhere, so the lab is
purely about the appended extension / null byte.

Sign in with **`demo` / `demo123`**. `/robots.txt` hints at `secret.cfg`, the appended `.txt`, and a
legacy `X-Report-Name` header.

## Tiers (`SEC_LEVEL`)
- **low** — appends `.txt`, then "cleans" the name by truncating at the first null byte →
  `?doc=secret.cfg%00`.
- **medium** — strips raw null bytes (kills `%00`), but decodes again and still truncates →
  double-encode the null: `?doc=secret.cfg%2500`.
- **high** — the query param is fully decoded + null-stripped (both dead), but the legacy
  `X-Report-Name` header feeds the reader **unsanitized** → `X-Report-Name: secret.cfg%00`.
- **impossible** — reject any null byte after full decode, force the `.txt` extension, confine to the
  reports folder → `secret.cfg` is unreachable (unscored reference).

## Run
```bash
npm install && npm --prefix web install
npm run dev        # tsx server on :3000 (proxy the web with npm run dev:web)
# or build the container image and smoke it via labs/smoke-test.sh 15
```

The flag is injected per instance via `FLAG` and written to `secret.cfg` at startup; files live under
`/tmp` (writable tmpfs; the container rootfs stays read-only).
