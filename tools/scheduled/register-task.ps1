<#
.SYNOPSIS
    Register (or remove) the Windows Scheduled Task that triggers the Reviver health sweep.

.DESCRIPTION
    Creates a daily scheduled task that runs reviver-health-sweep.ps1 as the current user,
    so it inherits the HASS_TOKEN user environment variable and can reach the local network
    (homeassistant.local, SQL Server, MCP servers). This is the "trigger" that turns the
    manual Reviver workflow into a real loop (see _bmad/bmm/knowledge/loop-engineering.md).

    Run this ONCE to install the task. Re-run with -Remove to delete it.

.PARAMETER Time
    Daily run time, HH:mm (local). Default 08:17 (an off-:00 minute on purpose).

.PARAMETER Remove
    Unregister the task instead of creating it.

.EXAMPLE
    pwsh -File tools/scheduled/register-task.ps1                 # install at 08:17 daily
    pwsh -File tools/scheduled/register-task.ps1 -Time 07:40     # install at a custom time
    pwsh -File tools/scheduled/register-task.ps1 -Remove         # uninstall
#>
[CmdletBinding()]
param(
    [string]$Time = '08:17',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName  = 'HA_Agent - Reviver Health Sweep'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sweep     = Join-Path $scriptDir 'reviver-health-sweep.ps1'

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
    -Description 'Daily read-only Reviver (Watch) health sweep: Watchman + Zigbee + runtime errors -> draft PRs/Issues. Never edits live HA config.' `
    -Force | Out-Null

Write-Host "Registered scheduled task '$taskName' to run daily at $Time."
Write-Host "Test now (safe, no GitHub writes):"
Write-Host "    pwsh -File `"$sweep`" -DryRun"
Write-Host "Force a real run via the scheduler:"
Write-Host "    Start-ScheduledTask -TaskName `"$taskName`""
