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
[ -n "${CONSOLE_TOKEN}" ] && BASE="--base-path /${CONSOLE_TOKEN}"

# --writable lets the browser send keystrokes; a login bash gives the MOTD + prompt.
# Bind to all interfaces inside the container; the host only exposes the mapped port.
# NB: keep the command last and use no bogus flags — an unrecognized ttyd option gets
# folded into the "start command" and every session dies with execvp failed.
exec ttyd --writable --port "${PORT}" --interface 0.0.0.0 ${BASE} /bin/bash -l
