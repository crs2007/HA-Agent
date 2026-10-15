<#
.SYNOPSIS
    Register (or remove) the Windows Scheduled Task that triggers the weekly
    Housekeeper -> Tix board sweep.

.DESCRIPTION
    Creates a DAILY scheduled task (default 10:45 local) that runs housekeeper-board-sweep.ps1
    as the current user, so it inherits the HASS_TOKEN user environment variable and can
    reach the local network (homeassistant.local, SQL Server, MCP servers). The launcher
    itself gates the real action to ~weekly via a last-success marker, so the daily fire is
    just a resilient heartbeat (see housekeeper-board-sweep.ps1).

    Run this ONCE to install the task. Re-run with -Remove to delete it.

.PARAMETER Time
    Daily run time, HH:mm (local). Default 10:45.

.PARAMETER Remove
    Unregister the task instead of creating it.

.EXAMPLE
    pwsh -File tools/scheduled/register-housekeeper-board-task.ps1               # daily 10:45
    pwsh -File tools/scheduled/register-housekeeper-board-task.ps1 -Time 11:00
    pwsh -File tools/scheduled/register-housekeeper-board-task.ps1 -Remove
#>
[CmdletBinding()]
param(
    [string]$Time = '10:45',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName  = 'HA_Agent - Housekeeper Board Sweep'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sweep     = Join-Path $scriptDir 'housekeeper-board-sweep.ps1'

if ($Remove) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Host "Removed scheduled task: $taskName"
    } else {
        Write-Host "No scheduled task named '$taskName' found."
    }
    return
}

if (-not (Test-Path $sweep)) { throw "Launcher not found: $sweep" }

# Prefer pwsh (PowerShell 7+); fall back to Windows PowerShell.
$pwshPath = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwshPath) { $pwshPath = (Get-Command powershell).Source }

$action = New-ScheduledTaskAction -Execute $pwshPath `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$sweep`""
$trigger  = New-ScheduledTaskTrigger -Daily -At $Time
# Run only when the user is logged on, so HASS_TOKEN user env + network are available.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Daily 10:45 heartbeat, gated to ~weekly: Reviver (Watch) collects HA-Housekeeper findings and opens new Tix board tasks for findings not already tracked (cross-source dedup). Read-only on HA; writes only to the Tix board.' `
    -Force | Out-Null

Write-Host "Registered scheduled task '$taskName' to run daily at $Time (real action gated to ~weekly)."
Write-Host "Test now (safe, creates nothing on the board):"
Write-Host "    pwsh -File `"$sweep`" -DryRun"
Write-Host "Force one real run through the gate:"
Write-Host "    pwsh -File `"$sweep`" -Force"
Write-Host "Or fire it via the scheduler:"
Write-Host "    Start-ScheduledTask -TaskName `"$taskName`""
