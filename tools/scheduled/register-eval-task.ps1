<#
.SYNOPSIS
    Register (or remove) the Windows Scheduled Task that runs the nightly agent
    golden-task eval (the verifier of the agent-improvement loop).

.DESCRIPTION
    Creates a DAILY scheduled task (default 03:00 local) that runs
    eval-agents.js with node, as the current user, so it inherits HASS_TOKEN /
    network access and can reach the live orchestrator on :3002. The eval is
    READ-ONLY (write=0, chain=0) — it never mutates HA or the board; it just
    replays golden-tasks.json and flags regressions in the run log + exit code.

    Requires the orchestrator to be running on the host (it auto-starts via the
    HA_Agent orchestrator task). Run this ONCE to install. Re-run with -Remove.

.PARAMETER Time
    Daily run time, HH:mm (local). Default 03:00.

.PARAMETER Remove
    Unregister the task instead of creating it.

.EXAMPLE
    pwsh -File tools/scheduled/register-eval-task.ps1
    pwsh -File tools/scheduled/register-eval-task.ps1 -Time 02:30
    pwsh -File tools/scheduled/register-eval-task.ps1 -Remove
#>
[CmdletBinding()]
param(
    [string]$Time = '03:00',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName  = 'HA_Agent - Agent Eval'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$evalJs    = Join-Path $scriptDir 'eval-agents.js'

if ($Remove) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Host "Removed scheduled task: $taskName"
    } else {
        Write-Host "No scheduled task named '$taskName' found."
    }
    return
}

if (-not (Test-Path $evalJs)) { throw "Eval script not found: $evalJs" }

$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodePath) { throw "node not found on PATH — install Node.js or adjust the task." }

$action = New-ScheduledTaskAction -Execute $nodePath `
    -Argument "`"$evalJs`"" -WorkingDirectory $scriptDir
$trigger   = New-ScheduledTaskTrigger -Daily -At $Time
# Run only when logged on, so HASS_TOKEN user env + localhost orchestrator are reachable.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 20) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Nightly 03:00 agent golden-task eval: replays read-only golden-tasks.json through the live orchestrator and flags tool-calling regressions. Exit code non-zero on any failure; results in tools/scheduled/logs/eval-agents-*.log.' `
    -Force | Out-Null

Write-Host "Registered scheduled task '$taskName' to run daily at $Time."
Write-Host "Run it now:"
Write-Host "    node `"$evalJs`""
Write-Host "Or via the scheduler:"
Write-Host "    Start-ScheduledTask -TaskName `"$taskName`""
