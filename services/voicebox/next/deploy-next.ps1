<#
.SYNOPSIS
    Build and deploy the "next" Voicebox CUDA container (:17601) alongside the
    production one (:17600), to test the Hebrew/ivrit-STT snapshot.

.DESCRIPTION
    Sibling of ../deploy.ps1, with three deliberate differences:

      1. Source is a local working tree (E:\GitHub\voicebox), NOT a pinned
         shallow clone. There is no fetch/reset step — you build what is on
         disk. That tree was `git init`ed defensively (it arrived as an archive
         with no history), so its changes are at least recoverable.
      2. Compose project name `voicebox-next`, which namespaces the data volume
         to voicebox-next_voicebox-data and keeps production's untouched.
      3. Publishes 17601 and names the container voicebox-next.

    Production on :17600 is left completely alone: different container name,
    different port, different data volume. The only shared resource is the
    HuggingFace model cache (upstream_huggingface-cache), reused so multi-GB
    weights aren't downloaded twice.

    Handles the same host quirks as the other deploy scripts: docker.exe is not
    on PATH, and the build needs docker-credential-desktop (and git.exe) on PATH
    or image pulls fail with "error getting credentials".

    Model weights download on the first /generate or /transcribe call, not at
    startup — /health goes green long before the first synthesis will succeed.
    The ivrit models are a fresh multi-GB download; expect /transcribe to return
    HTTP 202 while that runs.

.PARAMETER SourceDir
    The Voicebox working tree to build. Defaults to E:\GitHub\voicebox.

.PARAMETER NoVerify
    Skip the post-deploy GPU/API verification (just build + up + health).

.EXAMPLE
    pwsh -File services/voicebox/next/deploy-next.ps1
#>
[CmdletBinding()]
param(
    [string]$SourceDir = 'E:\GitHub\voicebox',
    [switch]$NoVerify
)

$ErrorActionPreference = 'Stop'

$Project       = 'voicebox-next'
$ContainerName = 'voicebox-next'
$HostPort      = 17601

$cudaDockerfile = Join-Path $PSScriptRoot 'Dockerfile.cuda'
$overlay        = Join-Path $PSScriptRoot 'docker-compose.next.yml'
foreach ($f in @($cudaDockerfile, $overlay)) {
    if (-not (Test-Path $f)) { throw "required file not found: $f" }
}
if (-not (Test-Path $SourceDir)) { throw "source tree not found: $SourceDir" }

$baseCompose = Join-Path $SourceDir 'docker-compose.yml'
if (-not (Test-Path $baseCompose)) { throw "compose file not found in source tree: $baseCompose" }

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
if (-not $gitDir) { throw "git.exe not found." }
if (-not (Test-Path (Join-Path $dockerBin 'docker-credential-desktop.exe'))) {
    Write-Warning "docker-credential-desktop.exe not found in $dockerBin — build may fail to pull base images."
}
$env:PATH = "$dockerBin;$gitDir;$env:PATH"

Write-Host "Deploying $ContainerName (:$HostPort, CUDA) from $SourceDir ..." -ForegroundColor Cyan
Write-Host "  docker: $docker"

# ── Guard: CRLF in the source tree breaks the frontend build ─────────────────
# The Dockerfile's package.json trailing-comma fix is `sed -z 's/,\n  ]/...'`,
# which cannot match `,\r\n  ]`. Caught in-image too, but failing here is faster
# and explains itself better than a bun/vite JSON parse error 5 minutes in.
$pkgJson = Join-Path $SourceDir 'package.json'
if ((Get-Content -Raw -Path $pkgJson) -match "`r`n") {
    throw "package.json in $SourceDir has CRLF endings; the Docker build's trailing-comma sed will not match. Fix with: git -C $SourceDir config core.autocrlf false; git -C $SourceDir rm --cached -rq .; git -C $SourceDir reset --hard"
}

# ── Warn if the source tree has uncommitted work ─────────────────────────────
# This tree has no upstream remote — uncommitted changes here exist nowhere else.
if (Test-Path (Join-Path $SourceDir '.git')) {
    $dirty = (& git -C $SourceDir status --porcelain) | Where-Object { $_ }
    if ($dirty) {
        Write-Warning "$SourceDir has $($dirty.Count) uncommitted change(s). This tree has no remote — commit before building so the work is recoverable."
    }
    $head = (& git -C $SourceDir rev-parse --short HEAD 2>$null)
    Write-Host "  source HEAD: $head"
}

# ── Stage our Dockerfile into the build context ──────────────────────────────
# `dockerfile:` in the overlay resolves relative to the context (the source
# tree), so it cannot point back out to this directory. It is gitignored there.
Copy-Item $cudaDockerfile (Join-Path $SourceDir 'Dockerfile.cuda') -Force

# ── Build + (re)create + start ───────────────────────────────────────────────
# Base compose first: compose resolves relative paths in the overlay against the
# FIRST -f file's directory. -p is what keeps the volumes off production's.
& $docker compose -p $Project -f $baseCompose -f $overlay up -d --build
if ($LASTEXITCODE -ne 0) { throw "docker compose build/up failed (exit $LASTEXITCODE)." }

# ── Wait for the container's HEALTHCHECK to go healthy ───────────────────────
Write-Host "Waiting for container health ..." -ForegroundColor Cyan
$healthy = $false
foreach ($i in 1..60) {
    Start-Sleep -Seconds 2
    $state = (& $docker inspect -f '{{.State.Health.Status}}' $ContainerName 2>$null)
    if ($state -eq 'healthy') { $healthy = $true; break }
    if ($state -eq 'unhealthy') { break }
}
$status = (& $docker ps --filter "name=$ContainerName" --format '{{.Status}}' 2>$null)
Write-Host "  status: $status"
if (-not $healthy) { throw "container did not become healthy. Check: docker logs $ContainerName" }

if (-not $NoVerify) {
    # ── Verify torch actually sees the 1080 Ti, AND can run a kernel on it ────
    # is_available() alone is NOT sufficient: a cu128 wheel reports True on
    # Pascal and then fails at kernel launch with "no kernel image is available
    # for execution on the device". The matmul below is the real proof.
    Write-Host "Verifying GPU inside container ..." -ForegroundColor Cyan
    $probe = @'
import torch
print("torch", torch.__version__)
print("cuda", torch.cuda.is_available())
print("device", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "NONE")
print("capability", torch.cuda.get_device_capability(0) if torch.cuda.is_available() else "NONE")
x = (torch.randn(64, 64, device="cuda") @ torch.randn(64, 64, device="cuda")).sum().item()
print("pascal_kernel_ok", isinstance(x, float))
'@
    $out = (& $docker exec $ContainerName python -c $probe 2>&1) -join "`n"
    Write-Host $out
    if ($out -notmatch '2\.7\.1')           { throw "wrong torch in image — expected 2.7.1 (Pascal support ends at 2.7)." }
    if ($out -notmatch 'cuda True')         { throw "torch cannot see the GPU inside the container — check Docker Desktop GPU support." }
    if ($out -notmatch 'pascal_kernel_ok True') { throw "torch sees the GPU but cannot launch a kernel on it — this is the cu128/sm_61 trap. Check CUDA_VERSION=126." }
    if ($out -notmatch '1080')              { Write-Warning "expected a GTX 1080 Ti; got something else." }

    # ── Verify the ivrit STT models are registered (the point of this build) ──
    Write-Host "Verifying ivrit Hebrew STT models are present ..." -ForegroundColor Cyan
    $ivritProbe = @'
from backend.backends import WHISPER_HF_REPOS, resolve_whisper_language
assert "ivrit-turbo" in WHISPER_HF_REPOS, "ivrit-turbo missing from registry"
assert resolve_whisper_language("ivrit-turbo", None) == "he", "ivrit language forcing broken"
assert resolve_whisper_language("ivrit-turbo", "en") == "en", "explicit language should win"
print("ivrit OK:", WHISPER_HF_REPOS["ivrit-turbo"])
'@
    $ivritOut = (& $docker exec -w /app $ContainerName python -c $ivritProbe 2>&1) -join "`n"
    Write-Host "  $ivritOut"
    if ($ivritOut -notmatch 'ivrit OK') { throw "the ivrit Hebrew STT code is not in this image — wrong source tree?" }

    Write-Host "Verifying API ..." -ForegroundColor Cyan
    $health = (Invoke-WebRequest -Uri "http://localhost:$HostPort/health" -UseBasicParsing -TimeoutSec 10).Content
    Write-Host "  /health: $health"

    # ── Confirm production is still standing ─────────────────────────────────
    Write-Host "Confirming production (:17600) is unaffected ..." -ForegroundColor Cyan
    try {
        $prod = (Invoke-WebRequest -Uri 'http://localhost:17600/health' -UseBasicParsing -TimeoutSec 10).Content
        Write-Host "  :17600 /health: $prod"
    } catch {
        Write-Warning "production on :17600 did NOT respond — HA announcements may be down. Check: docker ps -a --filter name=voicebox"
    }
}

Write-Host "`nDeployed. voicebox-next is healthy on http://localhost:$HostPort" -ForegroundColor Green
Write-Host "Production remains on :17600 and was not modified." -ForegroundColor Green
Write-Host "Next: pwsh -File services/voicebox/next/migrate-voices.ps1" -ForegroundColor Cyan
Write-Host ""
Write-Host "Note: 'GPU COMPATIBILITY ... not supported' in the logs is EXPECTED and cosmetic —" -ForegroundColor Yellow
Write-Host "      upstream literal-matches sm_61 in torch's arch list; Pascal runs via sm_60" -ForegroundColor Yellow
Write-Host "      binary compatibility. The pascal_kernel_ok check above is the real test." -ForegroundColor Yellow
Write-Host "VRAM: the 1080 Ti has 11 GB and both instances share it. Load models in one at a" -ForegroundColor Yellow
Write-Host "      time; if you hit OOM, 'docker stop voicebox' while testing, then restart it." -ForegroundColor Yellow
