<#
.SYNOPSIS
    Headless trigger for the weekly "stack upgrade check -> Tix board" loop.

.DESCRIPTION
    Launches Claude Code in print/headless mode, acting as the Developer agent, to survey
    the self-hosted stack (Proxmox, HA Core/OS/Supervisor, add-ons, Frigate server, Immich,
    Pi-hole) for available upgrades and open NEW tasks on the Tix board — each carrying a
    researched upgrade plan — for anything not already tracked.

    Strictly detect-and-plan: READ-ONLY on every system, and the only writes are board
    task_create calls. Nothing is upgraded, restarted or snapshotted by this run.

    The Windows Scheduled Task fires this DAILY at 11:30 as a heartbeat, but the real
    action only runs once the interval has elapsed (default 7 days) — tracked by a
    last-success marker. So if the PC is off on the due day, the next morning catches up,
    without firing more than ~weekly.

.PARAMETER DryRun
    Audit-and-report only: do the full read-only survey + dedup, but create NOTHING on the
    board. Use this for the first test run. Does not update the last-success marker.

.PARAMETER Force
    Bypass the weekly gate and run now regardless of when the last run was (for testing).

.PARAMETER IntervalDays
    Minimum days between real runs. Default 7 (weekly).

.PARAMETER Model
    Claude model for the headless run. Default 'sonnet'.

.EXAMPLE
    pwsh -File tools/scheduled/upgrade-check-sweep.ps1 -DryRun
    pwsh -File tools/scheduled/upgrade-check-sweep.ps1 -Force
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Force,
    [int]$IntervalDays = 7,
    [string]$Model = 'claude-sonnet-5-5'
)

$ErrorActionPreference = 'Stop'

# --- Resolve paths -----------------------------------------------------------
$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot    = (Resolve-Path (Join-Path $scriptDir '..\..')).Path
$promptFile  = Join-Path $scriptDir 'upgrade-check-prompt.md'
$logDir      = Join-Path $scriptDir 'logs'
$markerFile  = Join-Path $logDir 'upgrade-check.last-success'   # in logs/ -> gitignored
$stamp       = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$logFile     = Join-Path $logDir "upgrade-check_$stamp.log"

if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
if (-not (Test-Path $promptFile)) { throw "Prompt file not found: $promptFile" }

function Log($msg) { "[$(Get-Date -Format o)] $msg" | Tee-Object -FilePath $logFile -Append }

# --- Weekly gate (daily heartbeat -> ~weekly action) -------------------------
# 12h of slack so a fixed 11:30 fire time doesn't drift a day later each week
# (6d23h59m would otherwise read as "< 7 days" and push the run to the next day).
if (-not $Force -and -not $DryRun -and (Test-Path $markerFile)) {
    try {
        $last = [datetime]::Parse((Get-Content -Path $markerFile -Raw).Trim())
        $elapsedH = ((Get-Date) - $last).TotalHours
        if ($elapsedH -lt ($IntervalDays * 24 - 12)) {
            Log "Heartbeat: last successful run $($last.ToString('o')) ($([math]::Round($elapsedH/24,1))d ago); interval ${IntervalDays}d not yet elapsed — skipping."
            exit 0
        }
    } catch {
        Log "Marker unreadable ($($_.Exception.Message)) — treating as due and running."
    }
}

# --- Preconditions: surface failures cleanly (don't hang) --------------------
# This project's ha-mcp authenticates via a secret URL in .mcp.json (its env is
# empty), so HASS_TOKEN is NOT required here — note it but don't block on it.
if (-not $env:HASS_TOKEN) {
    Log "Note: HASS_TOKEN not set; relying on .mcp.json MCP auth (ha-mcp uses a secret URL, not an env token)."
}
# The collector's credentials live in tools/scheduled/.env (gitignored). Without
# it, Proxmox/Immich/Pi-hole report errors and only the HA-side components are
# checked — a degraded but still useful run, so warn rather than block.
if (-not (Test-Path (Join-Path $scriptDir '.env'))) {
    Log "Note: tools/scheduled/.env not found — Proxmox/Immich/Pi-hole will report as unavailable. See tools/scheduled/README.md."
}
# Resolve the claude CLI: PATH first, then known install locations. Task
# Scheduler sessions often have a trimmed PATH that omits ~/.local/bin.
$claudeCmd = (Get-Command claude -ErrorAction SilentlyContinue).Source
if (-not $claudeCmd) {
    foreach ($cand in @(
        (Join-Path $env:USERPROFILE '.local\bin\claude.exe'),
        (Join-Path $env:APPDATA 'npm\claude.cmd'),
        (Join-Path $env:LOCALAPPDATA 'Programs\claude\claude.exe')
    )) { if (Test-Path $cand) { $claudeCmd = $cand; break } }
}
if (-not $claudeCmd) {
    Log "FAILED: 'claude' CLI not found on PATH or in known locations (~/.local/bin, %APPDATA%\npm). Install Claude Code or set its path."
    throw "The 'claude' CLI was not found."
}
Log "Using claude: $claudeCmd"

# --- Build the prompt --------------------------------------------------------
$prompt = Get-Content -Path $promptFile -Raw
if ($DryRun) {
    $prompt += "`n`n## DRY RUN OVERRIDE`nThis is a dry run. Do the full read-only survey, research and dedup, but DO NOT call task_create or otherwise write to the board. Report which tasks you WOULD have created (title + severity) instead, and include the upgrade plan you would have attached for the highest-severity finding so it can be spot-checked."
}

# --- Run Claude headless -----------------------------------------------------
# bypassPermissions: required for an unattended run (no human to approve tool calls).
# Read-only behavior across HA/Proxmox/Immich/Pi-hole is enforced by the prompt contract;
# local file edits are blocked as defense-in-depth (board writes go through the mssql MCP
# tool, which is not a local Edit/Write). Bash stays ALLOWED — the run needs it to execute
# tools/scheduled/stack-versions.js.
# Cost discipline (loop-engineering.md): routine sweep = medium effort + hard $ cap per run.
# The upgrade sweep researches release notes, so it gets a larger default cap.
$maxBudget = if ($env:SWEEP_MAX_BUDGET_USD) { $env:SWEEP_MAX_BUDGET_USD } else { '6' }
$claudeArgs = @(
    '-p'
    '--model', $Model
    '--effort', 'medium'
    '--max-budget-usd', $maxBudget
    '--permission-mode', 'bypassPermissions'
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit'
)

Push-Location $repoRoot
try {
    Log "Upgrade check sweep starting (DryRun=$($DryRun.IsPresent), Force=$($Force.IsPresent), Interval=${IntervalDays}d) in $repoRoot"
    $prompt | & $claudeCmd @claudeArgs 2>&1 | Tee-Object -FilePath $logFile -Append
    $exit = $LASTEXITCODE
    Log "Upgrade check sweep finished with exit code $exit"
    if ($exit -eq 0 -and -not $DryRun) {
        (Get-Date).ToString('o') | Set-Content -Path $markerFile -Encoding ascii
        Log "Updated last-success marker -> $markerFile"
    }
    exit $exit
}
finally {
    Pop-Location
}
