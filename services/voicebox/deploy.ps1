<#
.SYNOPSIS
    Build and deploy the Voicebox CUDA container (:17600) on this workstation
    (192.168.68.246), so Chatterbox voice cloning runs on the GTX 1080 Ti.

.DESCRIPTION
    Voicebox upstream ships only `cpu` and `rocm` build variants. This stack adds
    the missing NVIDIA one via Dockerfile.cuda + docker-compose.cuda.yml, pinning
    torch 2.7.1+cu126 — the last release supporting Pascal/sm_61 (PyTorch dropped
    it in 2.8, so an unpinned build silently refuses the 1080 Ti).

    Upstream is a shallow clone under ./upstream (gitignored, not vendored). The
    Docker build context is that tree, and `dockerfile:` must resolve inside the
    context, so this script stages Dockerfile.cuda into upstream/ before building.

    Handles the same two host quirks as services/ha-task-server/deploy.ps1:
    docker.exe is not on PATH, and the build needs docker-credential-desktop
    (and git.exe) on PATH or image pulls fail with "error getting credentials".

    First boot downloads Chatterbox model weights on the first /generate call
    (GB-scale), not at startup — /health goes green well before the first
    synthesis will succeed. Expect the first generate to take minutes.

.PARAMETER SkipPull
    Don't `git fetch`/reset the upstream clone; build whatever is on disk.

.PARAMETER NoVerify
    Skip the post-deploy GPU/API verification (just build + up + health).

.EXAMPLE
    pwsh -File services/voicebox/deploy.ps1
#>
[CmdletBinding()]
param(
    [switch]$SkipPull,
    [switch]$NoVerify
)

$ErrorActionPreference = 'Stop'

# Pinned upstream commit. Dockerfile.cuda is derived from this tree's Dockerfile —
# re-diff it against upstream before bumping.
$UpstreamRepo = 'https://github.com/jamiepine/voicebox.git'
$UpstreamRef  = 'f2cf2a729d733acd7c759d85c6ace2d602f50d6e'

$upstreamDir  = Join-Path $PSScriptRoot 'upstream'
$cudaDockerfile = Join-Path $PSScriptRoot 'Dockerfile.cuda'
$overlay      = Join-Path $PSScriptRoot 'docker-compose.cuda.yml'
foreach ($f in @($cudaDockerfile, $overlay)) {
    if (-not (Test-Path $f)) { throw "required file not found: $f" }
}

# ── Locate docker.exe (not on PATH on this host) ─────────────────────────────
$dockerBin = 'C:\Program Files\Docker\Docker\resources\bin'
$docker = Join-Path $dockerBin 'docker.exe'
if (-not (Test-Path $docker)) {
    $docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
    if (-not $docker) { throw "docker.exe not found (looked in $dockerBin and PATH)." }
    $dockerBin = Split-Path -Parent $docker
}

# ── PATH for the build: docker-credential-desktop + git.exe ──────────────────
$gitDir = @('C:\Program Files\Git\cmd', 'C:\Program Files\Git\bin') |
    Where-Object { Test-Path (Join-Path $_ 'git.exe') } | Select-Object -First 1
if (-not $gitDir) { throw "git.exe not found — needed to clone upstream." }
if (-not (Test-Path (Join-Path $dockerBin 'docker-credential-desktop.exe'))) {
    Write-Warning "docker-credential-desktop.exe not found in $dockerBin — build may fail to pull base images."
}
$env:PATH = "$dockerBin;$gitDir;$env:PATH"

Write-Host "Deploying voicebox (:17600, CUDA) ..." -ForegroundColor Cyan
Write-Host "  docker: $docker"

# ── Fetch/refresh the upstream clone at the pinned commit ────────────────────
# This host has core.autocrlf=true globally, which checks the tree out with CRLF.
# That silently breaks the Linux build: upstream's package.json trailing-comma
# fix is `sed -z 's/,\n  ]/...'`, which cannot match `,\r\n  ]`, so the frontend
# build dies on "JSON does not support trailing commas". Force LF for this tree.
if (-not (Test-Path $upstreamDir)) {
    Write-Host "Cloning upstream ..." -ForegroundColor Cyan
    git -c core.autocrlf=false -c core.eol=lf clone $UpstreamRepo $upstreamDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
}
git -C $upstreamDir config core.autocrlf false
git -C $upstreamDir config core.eol lf

if (-not $SkipPull) {
    Write-Host "Pinning upstream to $($UpstreamRef.Substring(0,7)) ..." -ForegroundColor Cyan
    git -C $upstreamDir fetch --depth 1 origin $UpstreamRef
    if ($LASTEXITCODE -ne 0) { throw "git fetch failed." }
    git -C $upstreamDir checkout --force FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw "git checkout failed." }
}

# Renormalize: a clone made before the config above still has CRLF on disk, and
# `checkout --force` alone won't rewrite files whose index entry is unchanged.
# Dropping the index and hard-resetting re-materializes every file with LF.
git -C $upstreamDir rm --cached -rq .
git -C $upstreamDir reset --hard --quiet
if ($LASTEXITCODE -ne 0) { throw "git renormalize failed." }

# ── Stage our Dockerfile into the build context ──────────────────────────────
# `dockerfile:` in the overlay is resolved relative to the context (upstream/),
# so it cannot point back out to this directory.
Copy-Item $cudaDockerfile (Join-Path $upstreamDir 'Dockerfile.cuda') -Force

$baseCompose = Join-Path $upstreamDir 'docker-compose.yml'
if (-not (Test-Path $baseCompose)) { throw "upstream compose file not found: $baseCompose" }

# ── Build + (re)create + start ───────────────────────────────────────────────
# The base compose file comes first: compose resolves every relative path in the
# overlay against the first -f file's directory.
& $docker compose -f $baseCompose -f $overlay up -d --build
if ($LASTEXITCODE -ne 0) { throw "docker compose build/up failed (exit $LASTEXITCODE)." }

# ── Wait for the container's HEALTHCHECK to go healthy ───────────────────────
Write-Host "Waiting for container health ..." -ForegroundColor Cyan
$healthy = $false
foreach ($i in 1..60) {
    Start-Sleep -Seconds 2
    $state = (& $docker inspect -f '{{.State.Health.Status}}' voicebox 2>$null)
    if ($state -eq 'healthy') { $healthy = $true; break }
    if ($state -eq 'unhealthy') { break }
}
$status = (& $docker ps --filter 'name=voicebox' --format '{{.Status}}' 2>$null)
Write-Host "  status: $status"
if (-not $healthy) { throw "container did not become healthy. Check: docker logs voicebox" }

# ── Verify torch actually sees the 1080 Ti inside the container ──────────────
if (-not $NoVerify) {
    Write-Host "Verifying GPU inside container ..." -ForegroundColor Cyan
    $probe = @'
import torch
print("torch", torch.__version__)
print("cuda", torch.cuda.is_available())
print("device", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "NONE")
print("capability", torch.cuda.get_device_capability(0) if torch.cuda.is_available() else "NONE")
'@
    $out = (& $docker exec voicebox python -c $probe 2>&1) -join "`n"
    Write-Host $out
    if ($out -notmatch '2\.7\.1')      { throw "wrong torch in image — expected 2.7.1 (Pascal support ends at 2.7)." }
    if ($out -notmatch 'cuda True')    { throw "torch cannot see the GPU inside the container — check Docker Desktop GPU support." }
    if ($out -notmatch '1080')         { Write-Warning "expected a GTX 1080 Ti; got something else." }

    Write-Host "Verifying API on the LAN ..." -ForegroundColor Cyan
    $health = (Invoke-WebRequest -Uri 'http://localhost:17600/health' -UseBasicParsing -TimeoutSec 10).Content
    Write-Host "  /health: $health"
}

Write-Host "`nDeployed. Voicebox is healthy on http://192.168.68.246:17600" -ForegroundColor Green
Write-Host "Note: 'GPU COMPATIBILITY ... not supported' in the logs is EXPECTED and cosmetic —" -ForegroundColor Yellow
Write-Host "      upstream literal-matches sm_61 in torch's arch list; Pascal runs via sm_60" -ForegroundColor Yellow
Write-Host "      binary compatibility. Device selection only checks torch.cuda.is_available()." -ForegroundColor Yellow
Write-Host "Reminder: HA reaches this over the LAN — the firewall rule for TCP 17600 must exist" -ForegroundColor Yellow
Write-Host "      (see README.md); and this box must be awake for JARVIS to speak." -ForegroundColor Yellow
