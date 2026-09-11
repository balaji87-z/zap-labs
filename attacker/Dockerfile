# ZAP-LABS attacker box — a per-user, ephemeral web terminal (ttyd) preloaded with a
# pentest toolkit, so learners can exploit labs from the browser without their own Kali.
# Hardened at runtime by the attacker-manager (cap-drop ALL, no-new-privileges, mem/pids
# caps, TTL'd). Reaches lab targets over the host gateway (host.docker.internal).
FROM alpine:3.20

# Toolkit: shell + HTTP + recon + injection. Kept to what Alpine packages so the image
# stays small and reproducible (no source builds). ffuf/gobuster aren't in Alpine, so
# directory brute-forcing is covered by a bundled wordlist + curl loops (see MOTD).
RUN apk add --no-cache \
      bash ttyd dnsmasq \
      curl wget openssl netcat-openbsd bind-tools \
      nmap nmap-scripts \
      python3 py3-pip py3-requests \
      jq git nano vim less coreutils grep sed gawk ncurses \
  && pip install --no-cache-dir --break-system-packages sqlmap trzsz \
  && adduser -D -s /bin/bash hacker

# Extra distro tools matched to the labs (best-effort per package so one missing from the Alpine
# repos can't fail the whole build): hydra (cred-stuffing), john/hashcat (JWT-secret cracking),
# nikto/whatweb (recon), masscan, tmux (multi-pane sessions), socat (shell/relay for cmdi labs
# 16-17), imagemagick + exiftool (craft polyglot/malicious uploads for labs 12-13).
RUN for p in hydra john hashcat nikto whatweb masscan tmux socat imagemagick exiftool; do apk add --no-cache "$p" 2>/dev/null || echo "skip $p"; done

# Shared OS-agnostic extras (ffuf, gobuster, jwt_tool, SecLists subset) — runs after adduser.
COPY install-extras.sh /usr/local/bin/install-extras.sh
RUN chmod +x /usr/local/bin/install-extras.sh && /usr/local/bin/install-extras.sh

COPY dnsmasq-labs.conf /etc/dnsmasq.d/labs.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY motd.sh /home/hacker/.motd.sh
COPY wordlist.txt /home/hacker/wordlist.txt
RUN chmod +x /usr/local/bin/entrypoint.sh /home/hacker/.motd.sh \
  && chown -R hacker:hacker /home/hacker

USER hacker
WORKDIR /home/hacker
ENV PORT=3000 TERM=xterm-256color
EXPOSE 3000

# ttyd serves under /console/<token>/ when a token is set — probe that path (falls back to / when none).
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/${CONSOLE_TOKEN:+console/${CONSOLE_TOKEN}/}" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
