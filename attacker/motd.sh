#!/bin/bash
# Printed at the top of every attacker-box session.
# ANSI-C quoting → real ESC bytes, so both `echo` and the `cat` heredoc below render color.
C=$'\e[38;5;45m'; M=$'\e[38;5;213m'; D=$'\e[38;5;245m'; R=$'\e[0m'; B=$'\e[1m'
echo "${C}${B}"
cat <<'BANNER'
  ______ _____ _____       __      _____  _____
 |___  //\   |  __ \      |  |    /\    _ \/ ____|
    / //  \  | |__) |_____|  |   /  \  |_) | (___
   / // /\ \ |  ___/______|  |  / /\ \ |  _ \\___ \
  / // ____ \| |          |  |_/ ____ \| |_) |___) |
 /_//_/    \_\_|          |____/_/    \_\____/_____/
BANNER
echo -e "${R}${D}          in-browser attacker console — real tools, real targets${R}\n"
if [ -n "${TARGET}" ]; then
  echo -e " ${B}TARGET${R}  \$TARGET = ${M}${TARGET}${R}"
else
  echo -e " ${D}No lab target attached — launch a lab first, then reopen the console.${R}"
fi
cat <<TIP

 ${B}Toolkit${R}: curl wget nmap sqlmap dalfox mitmproxy ffuf gobuster hydra john hashcat jwt_tool
          exiftool tmux socat nikto nc dig
 ${B}Wordlists${R}: ~/wordlists/ (web-common, raft-small-words, usernames-short, passwords-top10k)
 ${B}Try${R}:
   curl -i "\$TARGET/"                         # fingerprint the app
   curl -s "\$TARGET/robots.txt"               # recon leaked paths
   sqlmap -u "\$TARGET/api/search?q=1" --batch  # automated SQLi
   dalfox url "\$TARGET/search?q=test"          # hunt XSS in a parameter (labs 6-9)
   ffuf -u "\$TARGET/FUZZ" -w ~/wordlists/web-common.txt -mc 200,301,302  # content discovery
   mitmproxy --mode reverse:\$TARGET            # intercept/replay requests, Burp-style (TUI)
   exiftool -Comment='payload' shell.png       # craft a polyglot upload (labs 12-13)

 ${B}Clipboard${R}: select text to copy it · ${M}right-click${R} or ${M}Ctrl+Shift+V${R} to paste
 (Ctrl+C/Ctrl+V stay terminal signals). The console is same-origin, so copy-paste just works.
 ${B}Files${R}: ${M}trz${R} uploads a file from your machine into the box · ${M}tsz <file>${R} downloads one out.

 ${D}This box is yours, ephemeral, and expires automatically. Capture the FLAG{...}
 then submit it back in ZAP-LABS to score.${R}
TIP
