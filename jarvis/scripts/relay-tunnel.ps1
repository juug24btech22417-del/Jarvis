<#
.SYNOPSIS
  Starts a Cloudflare Tunnel for JARVIS Relay (port 3311) with auto-reconnect.
.DESCRIPTION
  - Named Tunnel (persistent HTTPS + WSS hostname, recommended):
      Set $env:JARVIS_CLOUDFLARE_TUNNEL = "jarvis-relay" (or pass -TunnelName)
      with %USERPROFILE%\.cloudflared\config.yml configured.
  - Quick Tunnel (temporary random trycloudflare.com URL, testing only):
      Pass -Quick when no Named Tunnel is configured yet.
  All broker routes remain authenticated via paired bearer tokens and WS tickets.
#>
param(
  [string]$TunnelName = $env:JARVIS_CLOUDFLARE_TUNNEL,
  [int]$Port = $(if ($env:JARVIS_REMOTE_PORT) { [int]$env:JARVIS_REMOTE_PORT } else { 3311 }),
  [switch]$Quick
)

if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  Write-Error "cloudflared is not installed. Install with: winget install Cloudflare.cloudflared"
  exit 1
}

if (-not $Quick -and -not $TunnelName) {
  Write-Host "No Named Tunnel specified." -ForegroundColor Yellow
  Write-Host "Set `$env:JARVIS_CLOUDFLARE_TUNNEL = 'jarvis-relay' for a persistent HTTPS hostname,"
  Write-Host "or run with -Quick for a temporary trycloudflare.com URL."
  exit 1
}

while ($true) {
  if ($Quick) {
    Write-Host "[RelayTunnel] Starting temporary Quick Tunnel -> http://127.0.0.1:$Port" -ForegroundColor Cyan
    cloudflared tunnel --url "http://127.0.0.1:$Port" --no-autoupdate
  } else {
    Write-Host "[RelayTunnel] Starting persistent Named Tunnel '$TunnelName' -> http://127.0.0.1:$Port" -ForegroundColor Green
    cloudflared tunnel --no-autoupdate run $TunnelName
  }
  Write-Host "[RelayTunnel] Tunnel exited (code $LASTEXITCODE). Reconnecting in 5s..." -ForegroundColor Yellow
  Start-Sleep -Seconds 5
}
