#!/bin/bash
# Desktop attacker box: a headless X (Xvfb) running a full XFCE session (panel, app menu, window
# decorations, right-click desktop menu, settings), autostarting a terminal + Firefox (at $TARGET).
# Clipboard is bridged with autocutsel so copy-paste works inside the desktop and to/from the noVNC
# clipboard panel. The whole display is streamed to the browser via x11vnc + noVNC/websockify on
# $PORT. Burp/ZAP are in the app menu (or `burp`/`zap` in a terminal) so boot RAM stays low.
set -e
export DISPLAY=:1
PORT="${PORT:-3000}"
TARGET="${TARGET:-}"
export TARGET

# In traefik mode, labs get *.labs.local hostnames. Parse the TARGET hostname and
# add it to /etc/hosts pointing at host.docker.internal (the Docker gateway → Traefik).
# *.localhost is special-cased by glibc to 127.0.0.1 (bypassing /etc/hosts), so we use
# a non-localhost domain.
if [ -n "$TARGET" ]; then
  LAB_HOST=$(echo "$TARGET" | sed -E 's|^https?://||; s|[:/].*||')
  if [ -n "$LAB_HOST" ] && [ "$LAB_HOST" != "localhost" ] && [ "$LAB_HOST" != "127.0.0.1" ]; then
    su root -c "grep -q '$LAB_HOST' /etc/hosts || echo 'host.docker.internal $LAB_HOST' >> /etc/hosts" 2>/dev/null || true
  fi
fi

# MOTD + prompt for every interactive shell (xfce4-terminal runs an interactive shell → .bashrc).
cat > "$HOME/.bashrc" <<PROFILE
export TARGET="${TARGET}"
export PS1='\[\e[38;5;45m\]zap\[\e[0m\]@\[\e[38;5;213m\]desktop\[\e[0m\]:\w\$ '
alias ll='ls -la'
case \$- in *i*) [ -f ~/.motd.sh ] && bash ~/.motd.sh ;; esac
PROFILE
cp "$HOME/.bashrc" "$HOME/.bash_profile"

# Firefox profiles: 'default' browses direct (autostarts at the target so the box is usable at
# once); 'burp' routes through Burp/ZAP on 127.0.0.1:8080 and trusts the user cert store — start
# Burp, run `trust-burp-ca`, then open the "Firefox (Burp proxy)" launcher. Prefs are seeded here
# (as the hacker user) so there are no build-time permission quirks.
FF="$HOME/.mozilla/firefox"
mkdir -p "$FF/default.profile" "$FF/burp.profile"
cat > "$FF/profiles.ini" <<INI
[Profile0]
Name=default
IsRelative=1
Path=default.profile
Default=1

[Profile1]
Name=burp
IsRelative=1
Path=burp.profile
INI
cat > "$FF/burp.profile/user.js" <<'JS'
user_pref("network.proxy.type", 1);
user_pref("network.proxy.http", "127.0.0.1");
user_pref("network.proxy.http_port", 8080);
user_pref("network.proxy.ssl", "127.0.0.1");
user_pref("network.proxy.ssl_port", 8080);
user_pref("network.proxy.share_proxy_settings", true);
user_pref("network.proxy.allow_hijacking_localhost", true);
user_pref("security.enterprise_roots.enabled", true);
user_pref("browser.aboutConfig.showWarning", false);
user_pref("browser.shell.checkDefaultBrowser", false);
JS

# XFCE autostart: a terminal (shows the MOTD) and — if a target is attached — Firefox at it.
mkdir -p "$HOME/.config/autostart"
cat > "$HOME/.config/autostart/zap-terminal.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Terminal
Exec=xfce4-terminal --geometry=132x36 --title=ZAP-LABS
X-GNOME-Autostart-enabled=true
EOF
if [ -n "$TARGET" ]; then
  cat > "$HOME/.config/autostart/zap-firefox.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Firefox
Exec=firefox-esr -P default --no-remote $TARGET
X-GNOME-Autostart-enabled=true
EOF
fi

# /tmp is a fresh tmpfs (manager-mounted) → recreate the X socket dir.
mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix 2>/dev/null || true
rm -f /tmp/.X1-lock 2>/dev/null || true

# Per-box capability, layer 1: a VNC password from CONSOLE_TOKEN (noVNC passes ?password=). Classic
# VNC auth uses only the first 8 chars (~32 bits) — the websockify TokenFile gate below is the strong
# (full-128-bit) layer. vncpasswd -f reads the plaintext from stdin and writes the obfuscated file.
VNCSEC="-SecurityTypes None"
if [ -n "${CONSOLE_TOKEN}" ] && printf '%s\n' "${CONSOLE_TOKEN}" | vncpasswd -f > /tmp/vncpass 2>/dev/null; then
  VNCSEC="-SecurityTypes VncAuth -PasswordFile /tmp/vncpass"
fi

# TigerVNC's Xvnc IS the X server + VNC server, and it supports client-driven resize
# (SetDesktopSize), so noVNC resize=remote resizes the desktop to exactly FILL the browser modal
# (crisp, no letterbox) — unlike Xvfb+x11vnc, whose RandR can't produce arbitrary client resolutions.
# AcceptSetDesktopSize enables it. Desktop runs on :1; websockify bridges rfbport 5900 to the browser.
XVNC="$(command -v Xtigervnc || command -v Xvnc)"
"$XVNC" :1 -geometry 1920x1080 -depth 24 -rfbport 5900 ${VNCSEC} \
  -AcceptSetDesktopSize=1 -AlwaysShared -desktop ZAPLABS >/tmp/xvnc.log 2>&1 &
for i in $(seq 1 50); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.2; done

# Clipboard bridge: keep the X PRIMARY and CLIPBOARD selections in sync so a selection or a
# Ctrl+C in any app lands in the clipboard x11vnc forwards to noVNC — and text pasted via the
# noVNC clipboard panel becomes available to Ctrl+V / middle-click in the desktop. Background
# them explicitly (`&`) — autocutsel's own `-fork` does not reliably detach here and would block
# the rest of this script (Xvfb + one autocutsel would be the only things that ever start).
autocutsel -selection CLIPBOARD >/tmp/autocutsel-clipboard.log 2>&1 &
autocutsel -selection PRIMARY   >/tmp/autocutsel-primary.log   2>&1 &

# Full XFCE session (WM + panel + desktop + settings) on a private session bus.
dbus-launch --exit-with-session startxfce4 >/tmp/xfce.log 2>&1 &

# Force X key auto-repeat ON so holding a key (e.g. backspace) repeats — noVNC filters the browser's
# key-repeat events, so the repeat has to come from the server side.
( sleep 3; DISPLAY=:1 xset r on 2>/dev/null || true ) &

# Layer 2 (the strong gate): require the FULL 128-bit CONSOLE_TOKEN on the WEBSOCKET via websockify's
# TokenFile plugin — the token maps to the VNC target, so a wrong/absent token gets no route and the
# connection is refused (full entropy, unlike the truncated VNC password). noVNC sends it as
# `?path=websockify?token=<token>`. Without a token (dev), fall back to a plain single-target bridge.
if [ -n "${CONSOLE_TOKEN}" ]; then
  mkdir -p /tmp/wstokens
  printf '%s: localhost:5900\n' "${CONSOLE_TOKEN}" > /tmp/wstokens/console
  exec websockify --web=/usr/share/novnc \
    --token-plugin websockify.token_plugins.TokenFile --token-source /tmp/wstokens "${PORT}"
fi
exec websockify --web=/usr/share/novnc "${PORT}" localhost:5900
