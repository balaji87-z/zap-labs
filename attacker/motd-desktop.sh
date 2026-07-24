#!/bin/bash
# Shown in the desktop box's terminal.
C=$'\e[38;5;45m'; M=$'\e[38;5;213m'; D=$'\e[38;5;245m'; R=$'\e[0m'; B=$'\e[1m'
echo "${C}${B}"
cat <<'BANNER'
  ______ _____ _____       ____  _____ ____  _  _______ ___  ____
 |___  //\   |  __ \     |  _ \| ____/ ___|| |/ /_   _/ _ \|  _ \
    / //  \  | |__) |____| | | |  _| \___ \| ' /  | || | | | |_) |
   / // /\ \ |  ___/_____| |_| | |___ ___) | . \  | || |_| |  __/
  / // ____ \| |         |____/|_____|____/|_|\_\ |_| \___/|_|
 /_//_/    \_\_|              GUI attacker console (noVNC)
BANNER
echo "${R}"
if [ -n "${TARGET}" ]; then
  echo -e " ${B}TARGET${R}  \$TARGET = ${M}${TARGET}${R}   (Firefox opened here already)"
else
  echo -e " ${D}No lab target attached — launch a lab first, then reopen the console.${R}"
fi
cat <<TIP

 ${B}GUI tools${R}: open the ${M}Applications menu${R} (top-left) → Burp Suite CE / OWASP ZAP /
   Firefox, or from this terminal: ${M}burp${R}  ${M}zap${R}  ${M}firefox-esr${R} "\$TARGET"
 ${B}Proxy workflow${R}: start ${M}Burp${R} or ${M}ZAP${R} → open the ${M}"Firefox (Burp proxy)"${R}
   launcher (preset to 127.0.0.1:8080). The CA is imported automatically once the proxy is up
   (or run ${M}trust-proxy-ca${R} by hand).
 ${B}CLI${R}: curl nmap sqlmap dalfox mitmproxy ffuf gobuster hydra john hashcat jwt_tool
      exiftool tmux socat nikto  ·  ~/wordlists/

 ${B}Clipboard${R}: inside the desktop, copy/paste normally (xfce4-terminal = Ctrl+Shift+C /
   Ctrl+Shift+V). To paste FROM your host: expand the noVNC bar (tab on the left edge) →
   ${M}Clipboard${R} → paste there → it becomes the desktop clipboard (Ctrl+V / middle-click).

 ${D}This desktop is yours, ephemeral, and expires automatically. Capture the
 FLAG{...} and submit it back in ZAP-LABS to score.${R}
TIP
