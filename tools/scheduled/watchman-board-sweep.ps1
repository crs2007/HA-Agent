<#
.SYNOPSIS
    Headless trigger for the weekly "Watchman -> Tix board" loop (Reviver/Watch agent).

.DESCRIPTION
    Launches Claude Code in print/headless mode, acting as the Reviver agent, to run a
    Watchman report and open NEW tasks on the Tix board (the mssql server) for findings
    that aren't already tracked. Read-only on Home Assistant; the only writes are board
    task_create calls. This is the "trigger" part of the loop (see
    _bmad/bmm/knowledge/loop-engineering.md).

    The Windows Scheduled Task fires this DAILY at 10:00 as a heartbeat, but the real
    Watchman action only runs once the interval has elapsed (default 7 days) — tracked by a
    last-success marker. So if the PC is off on the due day, the next morning catches up,
    without firing more than ~weekly.

.PARAMETER DryRun
    Audit-and-report only: do the full read-only audit + dedup, but create NOTHING on the
    board. Use this for the first test run. Does not update the last-success marker.

.PARAMETER Force
    Bypass the weekly gate and run now regardless of when the last run was (for testing).

.PARAMETER IntervalDays
    Minimum days between real runs. Default 7 (weekly).

.PARAMETER Model
    Claude model for the headless run. Default 'sonnet'.

.EXAMPLE
    pwsh -File tools/scheduled/watchman-board-sweep.ps1 -DryRun
    pwsh -File tools/scheduled/watchman-board-sweep.ps1 -Force
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Force,
    [int]$IntervalDays = 7,
    [string]$Model = 'sonnet'
)

$ErrorActionPreference = 'Stop'

# --- Resolve paths -----------------------------------------------------------
$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot    = (Resolve-Path (Join-Path $scriptDir '..\..')).Path
$promptFile  = Join-Path $scriptDir 'watchman-board-prompt.md'
$logDir      = Join-Path $scriptDir 'logs'
$markerFile  = Join-Path $logDir 'watchman-board.last-success'   # in logs/ -> gitignored
$stamp       = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$logFile     = Join-Path $logDir "watchman-board_$stamp.log"

if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
if (-not (Test-Path $promptFile)) { throw "Prompt file not found: $promptFile" }

function Log($msg) { "[$(Get-Date -Format o)] $msg" | Tee-Object -FilePath $logFile -Append }

# --- Weekly gate (daily heartbeat -> ~weekly action) -------------------------
# 12h of slack so a fixed 10:00 fire time doesn't drift a day later each week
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
if (-not $env:HASS_TOKEN) {
    throw "HASS_TOKEN is not set in this environment. The scheduled task must run as a user whose environment defines HASS_TOKEN (the same one Claude Code uses)."
}
$claude = (Get-Command claude -ErrorAction SilentlyContinue)
if (-not $claude) {
    throw "The 'claude' CLI was not found on PATH. Install Claude Code or fix the task's PATH."
}

# --- Build the prompt --------------------------------------------------------
$prompt = Get-Content -Path $promptFile -Raw
if ($DryRun) {
    $prompt += "`n`n## DRY RUN OVERRIDE`nThis is a dry run. Do the full read-only audit and dedup against the board, but DO NOT call task_create or otherwise write to the board. Report which tasks you WOULD have created (title + severity) instead."
}

# --- Run Claude headless -----------------------------------------------------
# bypassPermissions: required for an unattended run (no human to approve tool calls).
# HA read-only + board-only writes are enforced by the prompt contract + the Reviver role.
# Local file edits are blocked as defense-in-depth (board writes go through the mssql MCP
# tool, which is not a local Edit/Write).
$claudeArgs = @(
    '-p'
    '--model', $Model
    '--permission-mode', 'bypassPermissions'
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit'
)

Push-Location $repoRoot
try {
    Log "Watchman->board sweep starting (DryRun=$($DryRun.IsPresent), Force=$($Force.IsPresent), Interval=${IntervalDays}d) in $repoRoot"
    $prompt | & claude @claudeArgs 2>&1 | Tee-Object -FilePath $logFile -Append
    $exit = $LASTEXITCODE
    Log "Watchman->board sweep finished with exit code $exit"
    if ($exit -eq 0 -and -not $DryRun) {
        (Get-Date).ToString('o') | Set-Content -Path $markerFile -Encoding ascii
        Log "Updated last-success marker -> $markerFile"
    }
    exit $exit
}
finally {
    Pop-Location
}
