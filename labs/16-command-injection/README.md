# ZAP-LABS · Lab 16 — Basic OS Command Injection ("Netcheck")

A host-diagnostics tool with **no database** and **no victim bot**. `GET /api/check?host=<host>` runs
`nslookup <host>` by **shelling out** (`child_process.exec` → `/bin/sh -c`) and returns the output.
Because the host is concatenated into a shell command, shell metacharacters run arbitrary commands in
the container. The flag is in `/tmp/flag.txt` — read it back through the command output.

Sign in with **`demo` / `demo123`**. `/robots.txt` notes the shell-out and the flag file.

## Tiers (`SEC_LEVEL`)
- **low** — no filtering → chain with `;`: `?host=127.0.0.1;cat /tmp/flag.txt`
- **medium** — strips `;` and `&` → use a pipe (a `cat` with a file arg ignores stdin and prints the
  file): `?host=127.0.0.1|cat /tmp/flag.txt`
- **high** — strips `;`, `&` **and** `|` → use a **newline**, which the blacklist forgot:
  `?host=127.0.0.1` + newline + `cat /tmp/flag.txt`
- **impossible** — no shell: `execFile('nslookup', [host])` passes the host as one argv element, so
  metacharacters are literal data — injection is impossible (unscored reference).

> The metacharacters are percent-encoded on the wire so they survive the URL query parser (`;` = `%3B`,
> newline = `%0A`, space = `%20`). The SPA does this for you via `encodeURIComponent`.

## Run
```bash
npm install && npm --prefix web install
npm run dev        # tsx server on :3000
# NOTE: shell semantics differ by OS — `;`/newline only chain under /bin/sh (Linux/container),
# not Windows cmd.exe. Validate via the Docker smoke: labs/smoke-test.sh 16
```

The flag is injected per instance via `FLAG` and written to `/tmp/flag.txt` at startup; files live
under `/tmp` (writable tmpfs; the container rootfs stays read-only). The container is `isolated`, so
an injected command has no internet egress.
