# Hosting ZAP-LABS for free with Cloudflare Tunnel

Run the platform on your own PC (Docker Desktop, images already built) and expose it to the
internet over Cloudflare's free edge — **no credit card, no server bill**. Two options:

| | Account | Domain | URL | Best for |
|---|---|---|---|---|
| **Quick tunnel** | none | none | random `*.trycloudflare.com` (changes each run) | demos, showing people, your own use — *start here* |
| **Named tunnel** | free CF account | a domain in Cloudflare | stable `labs.yourdomain.com` | a persistent address |

Both run `cloudflared` on your PC pointing at the control plane on `localhost:3000`. Keep the
lab-manager in **port mode** (the default; Traefik isn't verified on the Windows preview Docker build).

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

## ⚠️ Launched labs aren't reachable through a single :3000 tunnel

The tunnel exposes the **app UI** on `:3000` — people can browse, sign in, and see the labs. But
launching a lab starts a container on a **per-instance port in 34000–34999**, and a single tunnel
to `:3000` does not route to those ports, so an external user can't open the launched lab.

For **your own** use it's fine (everything is on `localhost` on your PC). To let **other people
launch and reach labs**, one of:

1. **Single-port reverse proxy (recommended for the PC+tunnel case).** Have the control plane
   proxy each instance through `:3000` (e.g. `/i/<instance>/…` → `localhost:34xxx`) so one tunnel
   serves the UI *and* every lab — no domain, no Traefik. (Ask to have this added; it's a
   control-plane change, not done yet.)
2. **Named tunnel + wildcard + Traefik.** Put labs behind Traefik on a real domain
   (`*.labs.yourdomain.com`) and tunnel Traefik's entrypoint. Cleanest, but needs a domain and a
   Docker host where Traefik works (a Linux box, not the Windows preview build).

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

The same per-lab-port caveat applies until the reverse proxy (option 1 above) or a
wildcard+Traefik setup (option 2) is in place.

---

## Reality check

- **Your PC must be on** while people use it, and it serves on your home upload bandwidth.
- You're exposing **deliberately vulnerable containers** — keep launches behind login (already the
  case) and containers ephemeral + reaped (already the case). Treat the box as disposable; don't
  co-locate anything sensitive.
- Demo/small-class grade, not 24/7 production.
