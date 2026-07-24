# Attacker consoles (the "in-browser Kali")

Per-user, ephemeral pentest boxes launched from the SPA and streamed into the browser, so learners
exploit labs without installing tooling. Two flavours, one manager (`server/attacker/manager.js`),
selected by `variant` in `POST /api/attacker/instance`.

## Images

| Image | Variant | Base | ~Size | What it is |
|-------|---------|------|-------|------------|
| `zaplabs/attacker`         | `terminal` | `alpine` | ~260 MB | ttyd web terminal + CLI toolkit |
| `zaplabs/attacker-desktop` | `desktop`  | `debian` | ~1.6 GB | noVNC XFCE desktop + Burp CE + ZAP + Firefox |

Build: `bash attacker/build.sh` · `bash attacker/build-desktop.sh`.

### Why the desktop is ~1.6 GB (and why the two can't share a base)
The desktop's weight is inherent to its purpose: **Burp CE ~650 MB + ZAP ~270 MB + Temurin 21 JRE
~160 MB + Firefox + XFCE + Debian base**. It's already trimmed — the redundant `default-jre` (Java 17)
was dropped (Burp/ZAP run on JRE 21), apt lists are cleaned, `--no-install-recommends` throughout.

The terminal is **alpine** (musl, tiny) and the desktop is **debian** (glibc — required for the GUI
browser/Java stack), so they **cannot share a base image** the way the XSS labs share
`base-chromium`. What *is* shared is the OS-agnostic tooling: `install-extras.sh` (ffuf, gobuster,
dalfox, jwt_tool, a SecLists subset — plus mitmproxy where its wheels resolve, i.e. the desktop)
runs in both, and `FlagBanner`/bot code is synced via `labs/_shared`.

## Toolkit
Both: `curl wget nmap sqlmap dalfox ffuf gobuster hydra john hashcat jwt_tool exiftool tmux socat nc
dig openssl python3 jq git` + `~/wordlists/` (a SecLists subset) — dalfox covers the XSS module
(labs 6-9), exiftool/imagemagick craft polyglot uploads (labs 12-13), socat/tmux help with the
command-injection labs (16-17). Terminal adds `trz`/`tsz` (file transfer via ttyd trzsz). Desktop
adds the GUI kit (Burp/ZAP/Firefox), `mitmproxy` (a Burp-style CLI intercepting proxy — its Rust
wheels don't build on the terminal's musl base, so it's desktop-only), and `certutil` +
`trust-proxy-ca`.

## Access & hardening
- **Localhost-bound** published ports (`PUBLISH_IP=127.0.0.1`) — reachable from the browser on the
  Docker host, not the LAN.
- **Same-origin proxy** (`server/attacker/proxy.js`): the SPA embeds each box at `/console/<token>/`
  on the platform origin (so the browser clipboard API works). Gated by `CONSOLE_SAME_ORIGIN`
  (default on); set `false` to fall back to the box's own origin.
- **Per-box token** (128-bit): ttyd serves under `/console/<token>/`; the desktop gates the noVNC
  **websocket** with the full token via websockify's TokenFile plugin (VNC-password auth alone
  truncates to ~32 bits).
- **Dedicated network** `zaplabs_attacker` segments boxes from the lab network. True internet-egress
  blocking is a host concern — see `attacker/egress-firewall.sh` (Linux deploy hosts only; boxes run
  cap-drop ALL so they can't firewall themselves).
- cap-drop ALL, no-new-privileges, mem/pids caps, TTL'd (30 min; auto-extend while open; soft-release
  on close).

## Tests
- `attacker/manager-smoke.mjs` — drives the real manager (launch/health-gate/network/boxForToken/
  reuse/release/terminate).
- `attacker/console-smoke.mjs` — real-browser (Playwright): ttyd xterm mounts + token gate; noVNC
  connects and paints a framebuffer.
- `server/attacker/manager.test.js` — pure logic (specForVariant, reachableTarget).

Both smokes run in CI's manual `smoke` job (needs Docker + a Chromium browser).
