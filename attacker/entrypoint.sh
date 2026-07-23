#!/bin/bash
# Attacker-box entrypoint: wire the target into the shell env + MOTD, then hand the
# user a real interactive bash over ttyd. The manager passes TARGET already rewritten
# to something reachable from inside the container (host.docker.internal:<port>).
set -e
PORT="${PORT:-3000}"
TARGET="${TARGET:-}"

# A login shell sources ~/.bash_profile — print the MOTD and export TARGET there so
# every session (and reconnect) sees it.
cat > /home/hacker/.bash_profile <<PROFILE
export TARGET="${TARGET}"
export PS1='\[\e[38;5;45m\]zap\[\e[0m\]@\[\e[38;5;213m\]attacker\[\e[0m\]:\w\$ '
alias ll='ls -la'
[ -f ~/.motd.sh ] && bash ~/.motd.sh
PROFILE

# Per-box capability: serve everything under /<token>/ so the box on a guessable host port
# still needs the secret (no token → 404). CONSOLE_TOKEN is injected by the manager.
BASE=""
[ -n "${CONSOLE_TOKEN}" ] && BASE="--base-path /console/${CONSOLE_TOKEN}"

# --writable lets the browser send keystrokes; a login bash gives the MOTD + prompt.
# Bind to all interfaces inside the container; the host only exposes the mapped port.
# Clipboard: `-t copyOnSelect=true` auto-copies a mouse selection to the host clipboard. The
# console is embedded cross-origin (SPA :3000 → box :<port>), where the browser blocks the async
# clipboard paths (right-click paste / copyOnSelect→writeText may be denied) but the SYNCHRONOUS
# keyboard paths always work: select + Ctrl+Insert to copy, Shift+Insert / Ctrl+Shift+V to paste
# (documented in the MOTD). `-t` keys are sent to the client, so an unknown one is harmless.
# NB: keep the command last and use no bogus top-level flags — an unrecognized ttyd option gets
# folded into the "start command" and every session dies with execvp failed.
# enableTrzsz turns on ttyd's trzsz support: `trz` uploads a file from your machine into the box
# and `tsz <file>` downloads one out — so you can get payloads in and loot out of the terminal.
exec ttyd --writable --port "${PORT}" --interface 0.0.0.0 ${BASE} \
  -t copyOnSelect=true -t 'rightClickSelectsWord=true' -t fontSize=14 -t enableTrzsz=true \
  /bin/bash -l
