#!/bin/sh
# Shared by BOTH attacker images (terminal=alpine, desktop=debian): install the OS-agnostic extras
# that the labs actually call for but aren't (reliably) in the distro repos — the Go single-binary
# web fuzzers (ffuf, gobuster), jwt_tool (JWT attacks, lab 19), and a curated SecLists subset. Run
# as root AFTER the `hacker` user exists. Best-effort on the wordlists (a mirror hiccup shouldn't
# fail the whole image build).
set -eu
FFUF_VER=2.1.0
GOBUSTER_VER=3.6.0
DALFOX_VER=2.9.2
BIN=/usr/local/bin
WL=/home/hacker/wordlists
mkdir -p "$WL"

dl() { # url outfile  — curl if present, else wget
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1" -o "$2"; else wget -qO "$2" "$1"; fi
}

# ffuf — web content/parameter fuzzer (static linux/amd64 binary).
dl "https://github.com/ffuf/ffuf/releases/download/v${FFUF_VER}/ffuf_${FFUF_VER}_linux_amd64.tar.gz" /tmp/ffuf.tgz
tar xzf /tmp/ffuf.tgz -C "$BIN" ffuf && chmod +x "$BIN/ffuf" && rm -f /tmp/ffuf.tgz

# gobuster — directory/DNS/vhost brute-forcer (static linux/amd64 binary).
dl "https://github.com/OJ/gobuster/releases/download/v${GOBUSTER_VER}/gobuster_Linux_x86_64.tar.gz" /tmp/gob.tgz
tar xzf /tmp/gob.tgz -C "$BIN" gobuster && chmod +x "$BIN/gobuster" && rm -f /tmp/gob.tgz

# dalfox — parameter XSS scanner (the XSS module, labs 6-9). Static linux/amd64 binary.
dl "https://github.com/hahwul/dalfox/releases/download/v${DALFOX_VER}/dalfox_${DALFOX_VER}_linux_amd64.tar.gz" /tmp/dalfox.tgz
tar xzf /tmp/dalfox.tgz -C "$BIN" dalfox && chmod +x "$BIN/dalfox" && rm -f /tmp/dalfox.tgz

# mitmproxy — interactive intercepting proxy (mitmproxy / mitmweb / mitmdump). Best-effort: its
# mitmproxy-rs/aioquic deps ship only glibc (manylinux) wheels, so this lands on the DESKTOP
# (debian) box and is SKIPPED on the terminal's musl/alpine base (no Rust toolchain to build them).
# The skip must not fail the build.
pip3 install --no-cache-dir --break-system-packages mitmproxy 2>/dev/null \
  || pip3 install --no-cache-dir mitmproxy 2>/dev/null || echo "skip mitmproxy"

# jwt_tool — forge/crack JWTs (lab 19). Python; pull its declared deps.
git clone --depth 1 https://github.com/ticarpi/jwt_tool /opt/jwt_tool
pip3 install --no-cache-dir --break-system-packages -r /opt/jwt_tool/requirements.txt 2>/dev/null \
  || pip3 install --no-cache-dir -r /opt/jwt_tool/requirements.txt 2>/dev/null || true
printf '#!/bin/sh\nexec python3 /opt/jwt_tool/jwt_tool.py "$@"\n' > "$BIN/jwt_tool" && chmod +x "$BIN/jwt_tool"

# Curated SecLists subset (the full repo is >1 GB; these cover the labs' recon/brute needs).
SL=https://raw.githubusercontent.com/danielmiessler/SecLists/master
dl "$SL/Discovery/Web-Content/common.txt"                                     "$WL/web-common.txt"        || true
dl "$SL/Discovery/Web-Content/raft-small-words.txt"                           "$WL/raft-small-words.txt"  || true
dl "$SL/Usernames/top-usernames-shortlist.txt"                                "$WL/usernames-short.txt"   || true
dl "$SL/Passwords/Common-Credentials/10k-most-common.txt"                     "$WL/passwords-top10k.txt"  || true

chown -R hacker:hacker "$WL" /opt/jwt_tool 2>/dev/null || true
