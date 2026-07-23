#!/bin/bash
# Import the RUNNING Burp/ZAP proxy's CA into the Firefox 'burp' profile so intercepted HTTPS is
# trusted (no "insecure connection" wall). Burp generates its CA on first launch, so this can only
# run once the proxy is up — start Burp (or ZAP) first, then run `trust-burp-ca`, then (re)open the
# "Firefox (Burp proxy)" launcher. Uses certutil into the user's own NSS profile — no root needed.
set -e
PROXY="${1:-127.0.0.1:8080}"
PROF="$HOME/.mozilla/firefox/burp.profile"
DER=/tmp/burp-ca.der PEM=/tmp/burp-ca.pem

echo "[*] fetching the proxy CA via ${PROXY} …"
# Burp serves its CA at http://burp/cert when you go THROUGH the proxy.
curl -fsS -x "http://${PROXY}" http://burp/cert -o "$DER" \
  || { echo "[!] could not reach the proxy CA — is Burp/ZAP running and listening on ${PROXY}?"; exit 1; }
openssl x509 -inform DER -in "$DER" -out "$PEM"

mkdir -p "$PROF"
certutil -A -n "PortSwigger Burp CA" -t "CT,C,C" -i "$PEM" -d "sql:$PROF"
echo "[+] imported into the Firefox 'burp' profile. Open (or restart) 'Firefox (Burp proxy)'."
