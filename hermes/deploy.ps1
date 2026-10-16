<#
.SYNOPSIS
    Deploy the souls, profile configs and MCP wiring in hermes/ into the running
    hermes container.

.DESCRIPTION
    Skills are NOT deployed: hermes/skills/ is read in place off the read-only
    /opt/repo mount via skills.external_dirs, so editing a skill in git and
    starting a new session is the whole loop.

    Profiles are different — Hermes owns /opt/data/profiles/<name>/ — so for each
    profile this script creates it if missing, copies SOUL.md in, and deep-merges
    our config over the profile's existing config.yaml (see build-profile-config.py).

    The `house` profile deploys onto Hermes' `default` profile, which owns the
    Telegram bot token. That keeps exactly one gateway process and avoids
    gateway.multiplex_profiles entirely.

    Like services/ha-task-server/deploy.ps1, this works around docker not being
    on PATH on this host, and it verifies the result rather than trusting the
    commands.

.PARAMETER Profiles
    Restrict the deploy to these profiles. Defaults to all of them.

.PARAMETER NoRestart
    Skip the gateway restart. Config changes will not reach the running gateway
    until it is restarted, but new one-shot `hermes -p <name> chat` runs pick
    them up immediately.

.EXAMPLE
    pwsh -File hermes/deploy.ps1
    pwsh -File hermes/deploy.ps1 -Profiles dev,quinn
#>
[CmdletBinding()]
param(
    [string[]]$Profiles = @('house', 'noa', 'dev', 'watch', 'quinn', 'tix', 'orchestrator'),
    [switch]$NoRestart
)

$ErrorActionPreference = 'Stop'
$container = 'hermes'

# --- locate docker (not on PATH on this host) --------------------------------
$docker = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
if (-not (Test-Path $docker)) {
    $found = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $found) { throw "docker.exe not found at '$docker' and not on PATH. Is Docker Desktop installed?" }
    $docker = $found.Source
}

function Invoke-Hermes {
    param([Parameter(Mandatory)][string]$Command)
    # Locally relax the preference: with 2>&1 on a native command, PowerShell 7
    # turns stderr into ErrorRecords, and $ErrorActionPreference='Stop' would
    # make any stray warning from the container a terminating error. Callers
    # check $LASTEXITCODE instead.
    $ErrorActionPreference = 'Continue'
    & $docker exec $container sh -lc $Command 2>&1
}

# --- preflight ---------------------------------------------------------------
Write-Host "`n=== Preflight ===" -ForegroundColor Cyan

$state = (& $docker inspect -f '{{.State.Status}}' $container 2>&1)
if ($LASTEXITCODE -ne 0) { throw "Container '$container' not found. Start it: docker compose -f E:\GitHub\Hermes\docker-compose.yml up -d" }
if ($state.Trim() -ne 'running') { throw "Container '$container' is '$($state.Trim())', not running." }
Write-Host "  container   running" -ForegroundColor Green

# The read-only repo mount is what makes skills and the mssql MCP server work.
$mounted = Invoke-Hermes 'test -f /opt/repo/hermes/build-profile-config.py && echo yes || echo no'
if ($mounted.Trim() -ne 'yes') {
    throw @"
/opt/repo is not mounted in the container.

Add this to the hermes service in E:\GitHub\Hermes\docker-compose.yml, then
recreate the container (docker compose up -d):

    volumes:
      - hermes_data:/opt/data
      - E:/GitHub/HA_Agent:/opt/repo:ro
"@
}
Write-Host "  /opt/repo   mounted" -ForegroundColor Green

# Secrets live in the volume, never in git. Without them every ${env:...} in
# mcp-servers.yaml stays an unresolved literal and the servers fail to connect.
$envFile = Invoke-Hermes 'test -f /opt/data/.env && echo yes || echo no'
if ($envFile.Trim() -ne 'yes') {
    Write-Warning @"
/opt/data/.env is missing. MCP servers will fail to authenticate.
Create it inside the container with these keys (values are in .mcp.json):
    HASS_TOKEN, HA_MCP_PATH_TOKEN, GITHUB_TOKEN, MSSQL_PASSWORD,
    TAVILY_API_KEY, CONTEXT7_API_KEY
"@
} else {
    $missing = Invoke-Hermes 'for v in HASS_TOKEN HA_MCP_PATH_TOKEN GITHUB_TOKEN MSSQL_PASSWORD TAVILY_API_KEY CONTEXT7_API_KEY; do grep -q "^$v=" /opt/data/.env || printf "%s " "$v"; done'
    if ($missing.Trim()) { Write-Warning "/opt/data/.env is missing keys: $($missing.Trim())" }
    else { Write-Host "  /opt/data/.env  all keys present" -ForegroundColor Green }
}

# --- deploy each profile ------------------------------------------------------
Write-Host "`n=== Profiles ===" -ForegroundColor Cyan

$existing = (Invoke-Hermes 'hermes profile list 2>/dev/null') -join "`n"
$descriptions = @{
    house        = 'Everyday household assistant for the family over Telegram. Controls devices; never edits configuration.'
    noa          = 'Designs and maintains Home Assistant Lovelace dashboards, cards and Hebrew RTL layouts.'
    dev          = 'Builds and fixes Home Assistant automations, scripts and YAML configuration.'
    watch        = 'Read-only health auditor. Runs Watchman sweeps and reports broken entities and references.'
    quinn        = 'Read-only reviewer. Validates config changes and PRs against the conventions and checklists.'
    tix          = 'Manages the task board: triage, routing, tracking and pipeline health reporting.'
    orchestrator = 'Decomposes goals into well-specified tasks and routes them to the right agent. Never implements.'
}

foreach ($p in $Profiles) {
    $srcDir = Join-Path $PSScriptRoot "profiles\$p"
    if (-not (Test-Path $srcDir)) { Write-Warning "no hermes/profiles/$p — skipping"; continue }

    # `house` is the persona deployed onto Hermes' own `default` profile.
    $target = if ($p -eq 'house') { 'default' } else { $p }
    $phome  = if ($target -eq 'default') { '/opt/data' } else { "/opt/data/profiles/$target" }

    if ($target -ne 'default' -and $existing -notmatch "(?m)^\s*[^\w]*$target\b") {
        Write-Host "  creating profile '$target'..." -ForegroundColor Yellow
        $desc = $descriptions[$p]
        $out = Invoke-Hermes "hermes profile create $target --description '$desc'"
        if ($LASTEXITCODE -ne 0) { throw "hermes profile create $target failed:`n$out" }
    }

    # SOUL.md is seeded read-only (0444) by Hermes, so force the overwrite.
    $soul = Invoke-Hermes "rm -f $phome/SOUL.md && cp /opt/repo/hermes/profiles/$p/SOUL.md $phome/SOUL.md && chmod 0644 $phome/SOUL.md && echo ok"
    if ($soul.Trim() -notmatch 'ok') { throw "failed to install SOUL.md for '$target':`n$soul" }

    $merge = Invoke-Hermes "python3 /opt/repo/hermes/build-profile-config.py $p $phome/config.yaml"
    if ($LASTEXITCODE -ne 0) { throw "config merge failed for '$target':`n$merge" }
    Write-Host ("  {0,-13} -> {1,-13} {2}" -f $p, $target, (($merge -join ' ').Trim())) -ForegroundColor DarkGray
}

# --- restart the gateway ------------------------------------------------------
if (-not $NoRestart) {
    Write-Host "`n=== Gateway ===" -ForegroundColor Cyan
    $r = Invoke-Hermes 'hermes gateway restart'
    Write-Host "  $($r -join ' ')" -ForegroundColor DarkGray
}

# --- verify -------------------------------------------------------------------
# Confirm the deploy actually took, rather than trusting that the commands ran.
Write-Host "`n=== Verify ===" -ForegroundColor Cyan
$fail = $false

foreach ($p in $Profiles) {
    $target = if ($p -eq 'house') { 'default' } else { $p }
    $phome  = if ($target -eq 'default') { '/opt/data' } else { "/opt/data/profiles/$target" }

    # Compare the deployed SOUL.md against the repo copy byte-for-byte, so a
    # partial or stale copy is caught rather than a mere "file exists".
    $want = (Get-FileHash (Join-Path $PSScriptRoot "profiles\$p\SOUL.md") -Algorithm SHA256).Hash.ToLower()
    $got  = (Invoke-Hermes "sha256sum $phome/SOUL.md 2>/dev/null | cut -d' ' -f1").Trim()
    $cfg  = Invoke-Hermes "python3 /opt/repo/hermes/show-profile-config.py $phome/config.yaml"
    $cfgOk = ($LASTEXITCODE -eq 0)

    if ($got -ne $want) {
        Write-Host ("  {0,-13} SOUL.md mismatch (want {1}, got {2})" -f $target, $want.Substring(0, 8), ($got + '        ').Substring(0, 8)) -ForegroundColor Red
        $fail = $true
    } elseif (-not $cfgOk) {
        Write-Host ("  {0,-13} config problem: {1}" -f $target, ($cfg -join ' ')) -ForegroundColor Red
        $fail = $true
    } else {
        Write-Host ("  {0,-13} soul ok  {1}" -f $target, ($cfg -join ' ')) -ForegroundColor Green
    }
}

Write-Host ''
if ($fail) { throw 'Deploy verification failed — see the red lines above.' }
Write-Host 'Deploy verified.' -ForegroundColor Green
Write-Host 'Smoke test:  docker exec hermes hermes -p dev chat -q "list 3 unavailable entities via ha-mcp"' -ForegroundColor DarkGray
