<#
.SYNOPSIS
    Headless trigger for the Reviver (Watch) health-sweep loop.

.DESCRIPTION
    Launches Claude Code in print/headless mode, acting as the Reviver agent, to run a
    read-only Watchman + Zigbee + runtime-error health audit and open draft PRs/Issues in
    the HA config repo. This is the "trigger" part of the loop (see
    _bmad/bmm/knowledge/loop-engineering.md). It never edits live HA config.

    Designed to be invoked by Windows Task Scheduler (see register-task.ps1) or run by hand.

.PARAMETER DryRun
    Audit-and-report only: forbids ALL GitHub writes (no PRs/Issues created). Use this for
    the first test run so nothing is created on the repo.

.EXAMPLE
    pwsh -File tools/scheduled/reviver-health-sweep.ps1 -DryRun
    pwsh -File tools/scheduled/reviver-health-sweep.ps1
#>
[CmdletBinding()]
param(
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

# --- Resolve paths -----------------------------------------------------------
$scriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot    = (Resolve-Path (Join-Path $scriptDir '..\..')).Path
$promptFile  = Join-Path $scriptDir 'reviver-health-prompt.md'
$logDir      = Join-Path $scriptDir 'logs'
$stamp       = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$logFile     = Join-Path $logDir "reviver-sweep_$stamp.log"

if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
if (-not (Test-Path $promptFile)) { throw "Prompt file not found: $promptFile" }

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
    $prompt += "`n`n## DRY RUN OVERRIDE`nThis is a dry run. Do the full read-only audit and print the summary, but DO NOT create, edit, or comment on any GitHub PR or Issue. Report what you WOULD have created instead."
}

# --- Run Claude headless -----------------------------------------------------
# bypassPermissions: required for an unattended run (no human to approve tool calls).
# Read-only safety is enforced by the prompt contract + the Reviver role (it never edits
# HA config). Local file edits are blocked as defense-in-depth.
$claudeArgs = @(
    '-p'
    '--model', 'sonnet'
    '--permission-mode', 'bypassPermissions'
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit'
)

Push-Location $repoRoot
try {
    "[$(Get-Date -Format o)] Reviver health sweep starting (DryRun=$($DryRun.IsPresent)) in $repoRoot" | Tee-Object -FilePath $logFile
    $prompt | & claude @claudeArgs 2>&1 | Tee-Object -FilePath $logFile -Append
    $exit = $LASTEXITCODE
    "[$(Get-Date -Format o)] Reviver health sweep finished with exit code $exit" | Tee-Object -FilePath $logFile -Append
    exit $exit
}
finally {
    Pop-Location
}
