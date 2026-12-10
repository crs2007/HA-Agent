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

function Log($msg) { "[$(Get-Date -Format o)] $msg" | Tee-Object -FilePath $logFile -Append }

# --- Preconditions: surface failures cleanly (don't hang) --------------------
# This project's ha-mcp authenticates via a secret URL in .mcp.json (its env is
# empty), so HASS_TOKEN is NOT required here — note it but don't block on it.
if (-not $env:HASS_TOKEN) {
    Log "Note: HASS_TOKEN not set; relying on .mcp.json MCP auth (ha-mcp uses a secret URL, not an env token)."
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
    $prompt += "`n`n## DRY RUN OVERRIDE`nThis is a dry run. Do the full read-only audit and print the summary, but DO NOT create, edit, or comment on any GitHub PR or Issue. Report what you WOULD have created instead."
}

# --- Run Claude headless -----------------------------------------------------
# bypassPermissions: required for an unattended run (no human to approve tool calls).
# Read-only safety is enforced by the prompt contract + the Reviver role (it never edits
# HA config). Local file edits are blocked as defense-in-depth.
# Cost discipline (loop-engineering.md): routine sweep = medium effort + hard $ cap per run.
$maxBudget = if ($env:SWEEP_MAX_BUDGET_USD) { $env:SWEEP_MAX_BUDGET_USD } else { '4' }
$claudeArgs = @(
    '-p'
    '--model', 'claude-sonnet-5-5'   # full id: the standalone CLI maps the 'sonnet' alias to 4.6
    '--effort', 'medium'
    '--max-budget-usd', $maxBudget
    '--permission-mode', 'bypassPermissions'
    '--disallowedTools', 'Edit', 'Write', 'NotebookEdit'
)

Push-Location $repoRoot
try {
    Log "Reviver health sweep starting (DryRun=$($DryRun.IsPresent)) in $repoRoot"
    $prompt | & $claudeCmd @claudeArgs 2>&1 | Tee-Object -FilePath $logFile -Append
    $exit = $LASTEXITCODE
    Log "Reviver health sweep finished with exit code $exit"
    exit $exit
}
finally {
    Pop-Location
}
