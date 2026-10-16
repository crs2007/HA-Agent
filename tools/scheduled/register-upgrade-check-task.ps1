<#
.SYNOPSIS
    Register (or remove) the Windows Scheduled Task that triggers the weekly
    stack upgrade check.

.DESCRIPTION
    Creates a DAILY scheduled task (default 11:30 local) that runs upgrade-check-sweep.ps1
    as the current user, so it inherits user environment variables and can reach the local
    network (homeassistant.local, Proxmox, Immich, Pi-hole, SQL Server, MCP servers). The
    launcher itself gates the real action to ~weekly via a last-success marker, so the daily
    fire is just a resilient heartbeat (see upgrade-check-sweep.ps1).

    11:30 is deliberately clear of the other HA_Agent jobs (03:00 eval, 08:17 reviver
    health, 10:00 watchman board) so two headless Claude runs never contend for the same
    MCP servers.

    Run this ONCE to install the task. Re-run with -Remove to delete it.

.PARAMETER Time
    Daily run time, HH:mm (local). Default 11:30.

.PARAMETER Remove
    Unregister the task instead of creating it.

.EXAMPLE
    pwsh -File tools/scheduled/register-upgrade-check-task.ps1               # daily 11:30
    pwsh -File tools/scheduled/register-upgrade-check-task.ps1 -Time 12:00
    pwsh -File tools/scheduled/register-upgrade-check-task.ps1 -Remove
#>
[CmdletBinding()]
param(
    [string]$Time = '11:30',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
# The 'HA_Agent - ' prefix is load-bearing: the orchestrator console lists
# scheduled jobs by filtering Get-ScheduledTask on TaskName -like 'HA_Agent*'.
$taskName  = 'HA_Agent - Upgrade Check'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sweep     = Join-Path $scriptDir 'upgrade-check-sweep.ps1'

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
# Run only when the user is logged on, so user env + local network are available.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
# StartWhenAvailable: Windows runs a missed daily trigger once the machine wakes.
# 45min limit (vs 30 for the watchman sweep): this run researches release notes
# for ~25 components, so it legitimately takes longer.
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 45) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Daily 11:30 heartbeat, gated to ~weekly: surveys Proxmox, HA Core/OS/add-ons, Frigate, Immich and Pi-hole for available upgrades and opens Tix board tasks with a researched upgrade plan. Read-only on all systems; writes only to the Tix board.' `
    -Force | Out-Null

Write-Host "Registered scheduled task '$taskName' to run daily at $Time (real action gated to ~weekly)."
Write-Host "Test now (safe, creates nothing on the board):"
Write-Host "    pwsh -File `"$sweep`" -DryRun"
Write-Host "Force one real run through the gate:"
Write-Host "    pwsh -File `"$sweep`" -Force"
Write-Host "Or fire it via the scheduler:"
Write-Host "    Start-ScheduledTask -TaskName `"$taskName`""
