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

Xvfb :1 -screen 0 1600x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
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

# Let the WM claim the root window before VNC attaches.
sleep 3

# Per-box capability: a VNC password from the manager's CONSOLE_TOKEN (noVNC passes ?password=).
# (Classic VNC auth uses the first 8 chars; both sides truncate the same way, so it matches.)
# The storepasswd call goes in the `if` CONDITION so a non-zero exit can't trip `set -e`.
VNCAUTH="-nopw"
if [ -n "${CONSOLE_TOKEN}" ] && x11vnc -storepasswd "${CONSOLE_TOKEN}" /tmp/vncpass >/dev/null 2>&1; then
  VNCAUTH="-rfbauth /tmp/vncpass"
fi

# Stream the display: x11vnc (backgrounds itself) then websockify serving noVNC on $PORT.
x11vnc -display :1 -forever -shared ${VNCAUTH} -rfbport 5900 -noxdamage -bg -quiet -o /tmp/x11vnc.log
exec websockify --web=/usr/share/novnc "${PORT}" localhost:5900
