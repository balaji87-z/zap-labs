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

 ${B}GUI tools${R} (launch from here):
   ${M}burp${R}       # Burp Suite Community — proxy on 127.0.0.1:8080
   ${M}zap${R}        # OWASP ZAP
   ${M}firefox-esr${R} "\$TARGET"
 ${B}Proxy tip${R}: point Firefox at 127.0.0.1:8080, then browse \$TARGET through Burp/ZAP.
 ${B}CLI${R}: curl  nmap  sqlmap  nc  dig  openssl  python3  jq  git

 ${D}This desktop is yours, ephemeral, and expires automatically. Capture the
 FLAG{...} and submit it back in ZAP-LABS to score.${R}
TIP
