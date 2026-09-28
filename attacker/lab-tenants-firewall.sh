#!/usr/bin/env bash
# Block LAB↔LAB traffic on the shared lab bridge + deny cloud metadata, while
# keeping the platform/Traefik path working. Run as root on a NATIVE LINUX
# Docker host AFTER the lab network exists (launch one lab once, or
# `docker network create zaplabs_net`).
#
# Why: in ROUTING_MODE=traefik every tenant container shares `zaplabs_net` (a
# plain NAT bridge). RCE is the curriculum, so a popped tenant can otherwise
# reach neighbor containers' ports directly and steal flags outright. Docker
# user-defined bridges also NAT to the internet, so SSRF/RCE labs can reach
# the cloud metadata endpoint (169.254.169.254) and steal host IAM credentials.
#
# What this installs (chain ZAPLABS_LAB_ISOLATION, jumped from DOCKER-USER):
#   1. ACCEPT established/related (return traffic, incl. Traefik→lab replies).
#   2. DROP packets to 169.254.169.254 (cloud metadata, all tenants/tiers).
#   3. ACCEPT Traefik→lab and lab→Traefik (Traefik routes the public lab URLs).
#   4. DROP lab-bridge↔lab-bridge (tenant↔tenant dead, both directions).
#   5. Anything else (lab→internet, DNS, host) is left alone — training labs
#      legitimately fetch packages/tools, and the host platform reaches
#      containers via locally-originated (OUTPUT-path) traffic this chain
#      never sees.
#
# Idempotent: re-running flushes and rebuilds the chain. To remove:
#   iptables -D DOCKER-USER -j ZAPLABS_LAB_ISOLATION; iptables -F ZAPLABS_LAB_ISOLATION; iptables -X ZAPLABS_LAB_ISOLATION
#
# NOTE: no-op on Docker Desktop / WSL2 (daemon runs in a VM whose host firewall
# you don't control) — production Linux only.
#
#   sudo bash attacker/lab-tenants-firewall.sh [lab-network] [traefik-container]
set -euo pipefail
NET="${1:-zaplabs_net}"
TRAEFIK_C="${2:-zaplabs-traefik}"

command -v iptables >/dev/null || { echo "iptables not found — this is a Linux-host tool"; exit 1; }
command -v docker >/dev/null || { echo "docker CLI not found"; exit 1; }

BRIF="br-$(docker network inspect -f '{{.Id}}' "$NET" 2>/dev/null | cut -c1-12)"
[ -n "$BRIF" ] && [ "$BRIF" != "br-" ] || { echo "network '$NET' not found — create it or launch a lab first"; exit 1; }
TRAEFIK_IP="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$TRAEFIK_C" 2>/dev/null || true)"
[ -n "$TRAEFIK_IP" ] || { echo "traefik container '$TRAEFIK_C' not on '$NET' — start it first (docker compose up -d)"; exit 1; }

echo "[*] network=$NET  iface=$BRIF  traefik=$TRAEFIK_IP"

CHAIN=ZAPLABS_LAB_ISOLATION
iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"
iptables -C DOCKER-USER -j "$CHAIN" 2>/dev/null || iptables -I DOCKER-USER -j "$CHAIN"

# 1. Return traffic first (Traefik→lab replies, lab→internet replies).
iptables -A "$CHAIN" -m state --state ESTABLISHED,RELATED -j ACCEPT
# 2. Cloud metadata is never a legitimate lab target.
iptables -A "$CHAIN" -d 169.254.169.254/32 -j DROP
# 3. Traefik is the only container allowed to talk to labs and back.
iptables -A "$CHAIN" -i "$BRIF" -o "$BRIF" -s "$TRAEFIK_IP" -j ACCEPT
iptables -A "$CHAIN" -i "$BRIF" -o "$BRIF" -d "$TRAEFIK_IP" -j ACCEPT
# 4. Everything else forwarded between lab-bridge interfaces dies here.
iptables -A "$CHAIN" -i "$BRIF" -o "$BRIF" -j DROP

echo "[+] isolation active on $NET (traefik=$TRAEFIK_IP). Verify: pop lab A, try reaching lab B's IP — must time out; lab URL via Traefik must still load."
