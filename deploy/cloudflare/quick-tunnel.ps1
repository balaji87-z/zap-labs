# ZAP-LABS — expose the local control plane to the internet via a free Cloudflare
# "quick tunnel" (no Cloudflare account, no domain, no credit card).
#
#   Right-click ▸ Run with PowerShell, or:  pwsh -File deploy\cloudflare\quick-tunnel.ps1
#
# It (1) makes sure cloudflared is installed, (2) starts the ZAP-LABS control plane on
# :3000 if it isn't already running, and (3) opens a tunnel and prints the public URL.
# Stop it with Ctrl+C (that closes the tunnel; the random *.trycloudflare.com URL is
# one-shot — a fresh URL is minted each run).
#
# NOTE: this exposes the app UI on :3000. Launched labs use per-instance ports
# (34000-34999) that a single :3000 tunnel does NOT route to — see deploy/cloudflare/README.md.

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$AppUrl   = 'http://localhost:3000'

Write-Host '== ZAP-LABS Cloudflare quick tunnel ==' -ForegroundColor Cyan

# 1) Ensure cloudflared is available (install via winget if missing).
$cf = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cf) {
  Write-Host 'cloudflared not found — installing via winget...' -ForegroundColor Yellow
  winget install --id Cloudflare.cloudflared --silent --accept-source-agreements --accept-package-agreements
  $cf = Get-Command cloudflared -ErrorAction SilentlyContinue
  if (-not $cf) {
    throw 'cloudflared install failed. Install it manually: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/'
  }
}

# 2) Start the control plane if nothing is answering on :3000.
$up = $false
try { $up = (Invoke-WebRequest "$AppUrl/api/labs/catalog" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $up = $false }
if (-not $up) {
  Write-Host 'Starting ZAP-LABS control plane (node server/index.js)...' -ForegroundColor Yellow
  Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory $RepoRoot -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    try { if ((Invoke-WebRequest "$AppUrl/api/labs/catalog" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { $up = $true; break } } catch {}
  }
  if (-not $up) { throw "Control plane did not come up on $AppUrl. Check Docker Desktop is running, then retry." }
}
Write-Host "Control plane is up on $AppUrl" -ForegroundColor Green

# 3) Open the tunnel. cloudflared prints the public https://<random>.trycloudflare.com URL.
Write-Host ''
Write-Host 'Opening tunnel — your public URL appears below (look for *.trycloudflare.com).' -ForegroundColor Cyan
Write-Host 'Keep this window open; Ctrl+C stops the tunnel.' -ForegroundColor DarkGray
Write-Host ''
& cloudflared tunnel --url $AppUrl
