#!/bin/bash
# Import the RUNNING intercepting-proxy's CA (Burp OR ZAP) into the Firefox 'burp' profile so
# intercepted HTTPS is trusted (no "insecure connection" wall). Both proxies generate their CA at
# runtime, so this can only run once the proxy is up — the `burp`/`zap` wrappers call it automatically
# in the background; you can also run it by hand. Uses certutil into the user's own NSS profile — no
# root needed. Tries Burp's cert endpoint, then ZAP's.
set -e
PROXY="${1:-127.0.0.1:8080}"
PROF="$HOME/.mozilla/firefox/burp.profile"
DER=/tmp/proxy-ca.der PEM=/tmp/proxy-ca.pem

fetch_ca() {
  # Burp serves its CA at http://burp/cert (DER) when you go THROUGH the proxy.
  if curl -fsS -x "http://${PROXY}" http://burp/cert -o "$DER" 2>/dev/null && [ -s "$DER" ]; then
    echo "burp"; return 0
  fi
  # ZAP serves its root CA (PEM) at this path through the proxy.
  if curl -fsS -x "http://${PROXY}" "http://zap/OTHER/core/other/rootcert/" -o "$PEM" 2>/dev/null && [ -s "$PEM" ]; then
    echo "zap"; return 0
  fi
  return 1
}

echo "[*] fetching the proxy CA via ${PROXY} …"
KIND="$(fetch_ca)" || { echo "[!] no CA at ${PROXY} — is Burp or ZAP running and listening there?"; exit 1; }
if [ "$KIND" = "burp" ]; then openssl x509 -inform DER -in "$DER" -out "$PEM"; fi   # ZAP already gives PEM

mkdir -p "$PROF"
certutil -A -n "Intercepting proxy CA (${KIND})" -t "CT,C,C" -i "$PEM" -d "sql:$PROF"
echo "[+] imported ${KIND}'s CA into the Firefox 'burp' profile. Open (or restart) 'Firefox (Burp proxy)'."
