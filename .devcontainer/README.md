# Running ZAP-LABS in GitHub Codespaces

This `.devcontainer/` lets you run the **whole platform** — the Node/Express control plane
*and* the per-user Docker lab containers — in a free GitHub Codespace, with no credit card.

## What it sets up

- **Node 20** + **Docker-in-Docker** (its own `dockerd`, so the lab-manager can build images
  and spawn/teardown lab containers just like it does on your PC).
- A **high-spec machine**: 8 cores / 32 GB RAM / 128 GB storage (see *Machine size & cost*).
- **On create** (`post-create.sh`): `npm ci`, wait for Docker, then `labs/build-all.sh` builds
  all 11 lab images incl. the shared Chromium base. First build downloads Chromium — expect it
  to take a while.
- **On every start** (`start.sh`): the control plane launches detached on **port 3000**
  (logs at `/tmp/zaplabs-server.log`) and the port is auto-forwarded (a preview opens).

## Quick start

1. On GitHub → **Code ▸ Codespaces ▸ Create codespace on `main`**.
2. Wait for setup to finish (the image build is the slow part; watch the terminal).
3. Open the forwarded **port 3000** (Ports panel → globe icon, or the preview that opens).
4. To share it, set port 3000's **Visibility → Public** in the Ports panel.

## Secrets (for login / progress / coins)

The app runs without Supabase (labs still launch), but flag-submit, progress, and ZAP-coins
need Supabase. Add these as **Codespaces secrets** (GitHub ▸ Settings ▸ Codespaces ▸ Secrets,
scoped to this repo) — the server reads them straight from the environment:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_KEY`
- `RESEND_API_KEY` (optional; email)

Never commit these — `.env`/`.env.json` stay gitignored.

## Launched-lab URLs (important caveat)

The control plane on **:3000** forwards cleanly. When you launch a lab it publishes an extra
host port in **34000–34999**; Codespaces auto-forwards each as it opens, but you must set that
individual port **Public** to reach it from outside the Codespace. This is fine for solo use
(everything's on `localhost` inside the Codespace) but clunky as a multi-user public host — for
smooth per-lab links, a Linux VM with Traefik (or your PC + a tunnel) is better.

## Machine size & cost

`hostRequirements` in `devcontainer.json` requests **8 cores / 32 GB / 128 GB**. Free personal
Codespaces include **~60 core-hours/month + 15 GB-month storage**; an 8-core machine spends
core-hours 8× wall-clock, so it burns the free budget in ~7.5 hours — **stop the Codespace when
idle** (it also auto-stops after inactivity). Adjust to taste:

- Smaller/cheaper: `"cpus": 4, "memory": "16gb", "storage": "64gb"`.
- Bigger: `"cpus": 16, "memory": "64gb"` (if your account offers it).

If creation ever fails on machine availability, lower `storage` first.

## Manual commands (inside the Codespace)

```bash
npm start                    # (re)start the control plane on :3000
bash labs/build-all.sh       # rebuild all lab images
bash labs/build-all.sh 11    # rebuild only lab 11
bash labs/smoke-test.sh      # full exploit smoke (expect 65/65)
tail -f /tmp/zaplabs-server.log
```
