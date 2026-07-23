#!/usr/bin/env bash
# Restrict INTERNET EGRESS from attacker-console boxes on a NATIVE LINUX Docker host.
#
# Why a host script: the boxes run with cap-drop ALL (no NET_ADMIN), so they can't firewall
# themselves, and a Docker user-defined bridge still NATs out to the internet. Real egress control
# therefore has to be applied on the host, against the attacker network's subnet. (The manager's
# dedicated `zaplabs_attacker` network only segments container↔container traffic — see manager.js.)
#
# This allows the box to reach the Docker HOST (so `host.docker.internal` → the published lab ports
# still works) and DNS, and DROPs everything else — so a popped console can't be used to pivot out to
# the internet. Idempotent-ish: re-running appends rules; flush the chain to reset.
#
# NOTE: no-op on Docker Desktop / WSL2 (the daemon runs in a VM you don't control the host firewall
# of) — this is for a production Linux deploy. Run as root AFTER the network exists (launch one
# console once, or `docker network create zaplabs_attacker`).
#
#   sudo bash attacker/egress-firewall.sh [network-name]
set -euo pipefail
NET="${1:-zaplabs_attacker}"

command -v iptables >/dev/null || { echo "iptables not found — this is a Linux-host tool"; exit 1; }

# Resolve the bridge interface + subnet Docker assigned to the network.
BRIF="br-$(docker network inspect -f '{{.Id}}' "$NET" 2>/dev/null | cut -c1-12)"
SUBNET="$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "$NET" 2>/dev/null || true)"
[ -n "$SUBNET" ] || { echo "network '$NET' not found — create it or launch a console first"; exit 1; }
HOSTGW="$(docker network inspect -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}' "$NET")"

echo "[*] network=$NET  iface=$BRIF  subnet=$SUBNET  gateway(host)=$HOSTGW"

CHAIN=ZAPLABS_ATTACKER_EGRESS
iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"
# Allow established/related return traffic and DNS.
iptables -A "$CHAIN" -m state --state ESTABLISHED,RELATED -j ACCEPT
iptables -A "$CHAIN" -p udp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -p tcp --dport 53 -j ACCEPT
# Allow reaching the Docker host (host.docker.internal → published lab ports + the platform).
iptables -A "$CHAIN" -d "$HOSTGW" -j ACCEPT
# Allow intra-network traffic (box↔box on this bridge), drop everything else (the internet).
iptables -A "$CHAIN" -d "$SUBNET" -j ACCEPT
iptables -A "$CHAIN" -j REJECT --reject-with icmp-admin-prohibited

# Send this network's forwarded traffic through the chain (insert before Docker's ACCEPT rules).
iptables -C DOCKER-USER -i "$BRIF" -j "$CHAIN" 2>/dev/null || iptables -I DOCKER-USER -i "$BRIF" -j "$CHAIN"

echo "[+] egress restricted for $NET: host + DNS + intra-network allowed, internet dropped."
echo "    undo: iptables -D DOCKER-USER -i $BRIF -j $CHAIN ; iptables -F $CHAIN ; iptables -X $CHAIN"
