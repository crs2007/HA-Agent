<#
.SYNOPSIS
    Rebuild and redeploy the ha-task-server container (the :3001 board + agent
    console). Run this after changing tools/task-server.js or the baked-in assets
    (_bmad/bmm/tasks/ha-agents.html, ha-tasks.html, ha-changelog.html, footer.js)
    / config.yaml.

.DESCRIPTION
    The console HTML is COPYed into the image at build time, so UI changes only
    reach :3001 after an image rebuild — this script does that one step.

    It handles the two environment quirks this host has (see CLAUDE.md "Container
    deploy" notes): docker is not on PATH, and `docker compose build` needs
    `docker-credential-desktop` (Docker's bin dir) and `git.exe` on PATH or the
    metadata fetch fails with "error getting credentials". The script locates
    docker.exe, prepends those dirs to PATH for the build, runs compose
    build+up, waits for the container to report healthy, and (unless -NoVerify)
    confirms the new markers are actually served.

    The host-side orchestrator on :3002 is NOT containerized — restart it
    separately (node launch.js); this script only touches the :3001 container.

.PARAMETER Markers
    Substrings expected in the served /agents HTML, used to confirm the rebuild
    took. Defaults to the run-outcome + handoff console markers.

.PARAMETER NoVerify
    Skip the post-deploy HTML verification (just build + up + health).

.EXAMPLE
    pwsh -File services/ha-task-server/deploy.ps1
#>
[CmdletBinding()]
param(
    [string[]]$Markers = @('r-chain', 'Auto-chain handoffs', 'renderRunFoot', '&chain=', '/footer.js'),
    [switch]$NoVerify
)

$ErrorActionPreference = 'Stop'
$composeFile = Join-Path $PSScriptRoot 'docker-compose.yml'
if (-not (Test-Path $composeFile)) { throw "compose file not found: $composeFile" }

# ── Locate docker.exe (not on PATH on this host) ─────────────────────────────
$dockerBin = 'C:\Program Files\Docker\Docker\resources\bin'
$docker = Join-Path $dockerBin 'docker.exe'
if (-not (Test-Path $docker)) {
    $docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
    if (-not $docker) { throw "docker.exe not found (looked in $dockerBin and PATH)." }
    $dockerBin = Split-Path -Parent $docker
}

# ── PATH for the build: docker-credential-desktop + git.exe ──────────────────
# Without the credential helper, `load metadata for node:20-alpine` fails with
# "error getting credentials". git is only for build commit metadata (a warning
# if missing) but we add it when present to keep the build output clean.
$gitDir = @('C:\Program Files\Git\cmd', 'C:\Program Files\Git\bin') |
    Where-Object { Test-Path (Join-Path $_ 'git.exe') } | Select-Object -First 1
if (-not (Test-Path (Join-Path $dockerBin 'docker-credential-desktop.exe'))) {
    Write-Warning "docker-credential-desktop.exe not found in $dockerBin — build may fail to pull the base image."
}
$env:PATH = "$dockerBin;$gitDir;$env:PATH"

Write-Host "Deploying ha-task-server (:3001) ..." -ForegroundColor Cyan
Write-Host "  docker: $docker"

# ── Build + (re)create + start ───────────────────────────────────────────────
& $docker compose -f $composeFile up -d --build
if ($LASTEXITCODE -ne 0) { throw "docker compose build/up failed (exit $LASTEXITCODE)." }

# ── Wait for the container's HEALTHCHECK to go healthy ───────────────────────
Write-Host "Waiting for container health ..." -ForegroundColor Cyan
$healthy = $false
foreach ($i in 1..30) {
    Start-Sleep -Seconds 2
    $state = (& $docker inspect -f '{{.State.Health.Status}}' ha-task-server 2>$null)
    if ($state -eq 'healthy') { $healthy = $true; break }
    if ($state -eq 'unhealthy') { break }
}
$status = (& $docker ps --filter 'name=ha-task-server' --format '{{.Status}}' 2>$null)
Write-Host "  status: $status"
if (-not $healthy) { throw "container did not become healthy. Check: docker logs ha-task-server" }

# ── Verify the new UI is actually served ─────────────────────────────────────
if (-not $NoVerify) {
    Write-Host "Verifying served console at :3001/agents ..." -ForegroundColor Cyan
    $html = (Invoke-WebRequest -Uri 'http://localhost:3001/agents' -UseBasicParsing -TimeoutSec 10).Content
    $missing = $Markers | Where-Object { $html -notmatch [regex]::Escape($_) }
    foreach ($m in $Markers) {
        $ok = $html -match [regex]::Escape($m)
        Write-Host ("  {0}  {1}" -f ($(if ($ok) { 'PASS' } else { 'MISS' }), $m))
    }
    if ($missing) { throw "served HTML is missing markers: $($missing -join ', ') — image may be stale." }
}

Write-Host "`nDeployed. ha-task-server is healthy and serving the current console." -ForegroundColor Green
Write-Host "Reminder: the host orchestrator (:3002, node launch.js) is separate — restart it for backend changes." -ForegroundColor Yellow
