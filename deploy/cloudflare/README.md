# Hosting ZAP-LABS for free with Cloudflare Tunnel

Run the platform on your own PC (Docker Desktop, images already built) and expose it to the
internet over Cloudflare's free edge — **no credit card, no server bill**. Two options:

| | Account | Domain | URL | Best for |
|---|---|---|---|---|
| **Quick tunnel** | none | none | random `*.trycloudflare.com` (changes each run) | demos, showing people, your own use — *start here* |
| **Named tunnel** | free CF account | a domain in Cloudflare | stable `labs.yourdomain.com` | a persistent address |

Both run `cloudflared` on your PC pointing at the control plane on `localhost:3000`, which runs in
**`ROUTING_MODE=proxy`** so it reverse-proxies every launched lab under the same origin
(`/i/<token>/`). That means **one tunnel serves the UI *and* every lab** — no wildcard domain, no
Traefik. `quick-tunnel.ps1` sets this for you.

---

## Quick tunnel (fastest, zero setup)

Prereqs: **Docker Desktop running** (the lab images are built) and Node installed.

```powershell
# from the repo root
pwsh -File deploy\cloudflare\quick-tunnel.ps1
```

The script installs `cloudflared` (via winget) if needed, starts the control plane on `:3000`
if it isn't already up, then opens the tunnel and prints a public
`https://<random>.trycloudflare.com` URL. Share that URL. Ctrl+C stops the tunnel (the URL is
one-shot — a new one is minted each run).

Manual equivalent, if you prefer:

```powershell
Start-Process node -ArgumentList "server/index.js" -WorkingDirectory (Get-Location) -WindowStyle Hidden
cloudflared tunnel --url http://localhost:3000
```

---

## How launched labs stay reachable (the single-origin reverse proxy)

`ROUTING_MODE=proxy` makes the control plane hand back a **relative** URL `/i/<token>/` for each
launched lab and reverse-proxy it to that lab's container. So the tunnel to `:3000` covers
everything — the UI *and* every launched lab — with no wildcard domain and no Traefik.

To make the labs' absolute paths work under the `/i/<token>/` prefix, the proxy injects a `<base>`
tag plus a tiny shim that rewrites absolute `fetch`/`XHR`/`sendBeacon` URLs to include the prefix
(so even the XSS labs' exfil keeps working through the tunnel). On the `impossible` tiers it adds
the shim's nonce to the lab's CSP so the shim runs while the lab's own script-blocking stays intact.
See `server/lab-manager/proxy.js`.

This is opt-in: without `ROUTING_MODE=proxy` the app is unchanged (default `port` mode, direct
`http://localhost:<port>` lab URLs). On a real Linux host you'd instead use `ROUTING_MODE=traefik`
with a wildcard domain.

---

## Named tunnel (stable hostname — needs a free CF account + a domain)

1. Add your domain to Cloudflare (free plan) and point its nameservers there.
2. `cloudflared tunnel login` → authorizes on your account.
3. `cloudflared tunnel create zaplabs` → creates a persistent tunnel + credentials file.
4. Route DNS: `cloudflared tunnel route dns zaplabs labs.yourdomain.com`.
5. Create an ingress config (`~/.cloudflared/config.yml`):
   ```yaml
   tunnel: zaplabs
   credentials-file: C:\Users\<you>\.cloudflared\<TUNNEL-ID>.json
   ingress:
     - hostname: labs.yourdomain.com
       service: http://localhost:3000
     - service: http_status:404
   ```
6. Run it: `cloudflared tunnel run zaplabs` (install as a Windows service with
   `cloudflared service install` to keep it up across reboots).

Keep `ROUTING_MODE=proxy` set for the named tunnel too, so launched labs are served under the
same hostname (`labs.yourdomain.com/i/<token>/`).

---

## Reality check

- **Your PC must be on** while people use it, and it serves on your home upload bandwidth.
- You're exposing **deliberately vulnerable containers** — keep launches behind login (already the
  case) and containers ephemeral + reaped (already the case). Treat the box as disposable; don't
  co-locate anything sensitive.
- Demo/small-class grade, not 24/7 production.
