#!/bin/bash
# Desktop attacker box: bring up a headless X (Xvfb) + window manager (fluxbox), autostart a
# terminal + Firefox (pointed at $TARGET), then stream the whole desktop to the browser via
# x11vnc + noVNC/websockify on $PORT. Burp/ZAP are launched by the user from the terminal
# (`burp`, `zap`) so boot RAM stays low.
set -e
export DISPLAY=:1
PORT="${PORT:-3000}"
TARGET="${TARGET:-}"
export TARGET

# Login shells (the xterm) source this → MOTD + $TARGET in every terminal.
cat > "$HOME/.bash_profile" <<PROFILE
export TARGET="${TARGET}"
export PS1='\[\e[38;5;45m\]zap\[\e[0m\]@\[\e[38;5;213m\]desktop\[\e[0m\]:\w\$ '
alias ll='ls -la'
[ -f ~/.motd.sh ] && bash ~/.motd.sh
PROFILE

# /tmp is a fresh tmpfs (manager-mounted) → recreate the X socket dir.
mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix 2>/dev/null || true
rm -f /tmp/.X1-lock 2>/dev/null || true

Xvfb :1 -screen 0 1600x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
for i in $(seq 1 40); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.2; done
fluxbox >/tmp/fluxbox.log 2>&1 &
sleep 1

# Autostart a terminal (shows the MOTD) and — if a target is attached — Firefox at it.
xterm -geometry 128x34+24+24 -fa 'DejaVu Sans Mono' -fs 11 -bg '#0a0e14' -fg '#c9d6e3' -e bash -l >/tmp/xterm.log 2>&1 &
if [ -n "$TARGET" ]; then (sleep 2; firefox-esr --no-remote "$TARGET" >/tmp/firefox.log 2>&1 &) ; fi

# Per-box capability: require a VNC password (from the manager's CONSOLE_TOKEN) so the box on
# a guessable host port can't be driven without the secret. noVNC passes it via ?password=.
# (Classic VNC auth uses the first 8 chars; both sides truncate the same way, so it matches.)
VNCAUTH="-nopw"
if [ -n "${CONSOLE_TOKEN}" ]; then
  x11vnc -storepasswd "${CONSOLE_TOKEN}" /tmp/vncpass >/dev/null 2>&1 && VNCAUTH="-rfbauth /tmp/vncpass"
fi

# Stream the display: x11vnc (backgrounds itself) then websockify serving noVNC on $PORT.
x11vnc -display :1 -forever -shared ${VNCAUTH} -rfbport 5900 -noxdamage -bg -quiet -o /tmp/x11vnc.log
exec websockify --web=/usr/share/novnc "${PORT}" localhost:5900
