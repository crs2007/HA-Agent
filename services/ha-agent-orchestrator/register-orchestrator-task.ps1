<#
.SYNOPSIS
    Register (or remove) the Windows Scheduled Task that auto-starts the HA Agent Orchestrator.

.DESCRIPTION
    Creates a task that launches start-orchestrator.ps1 at user logon and keeps it running
    (no time limit, auto-restart on failure). Runs as the current user so it inherits provider
    API keys, reaches Ollama on localhost, and can talk to the local network / SQL Server.
    This replaces the manual `npm start`, mirroring the Reviver-sweep trigger pattern.

    Run ONCE to install. Re-run with -Remove to uninstall.

.EXAMPLE
    pwsh -File services/ha-agent-orchestrator/register-orchestrator-task.ps1
    pwsh -File services/ha-agent-orchestrator/register-orchestrator-task.ps1 -Remove
#>
[CmdletBinding()]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$taskName  = 'HA_Agent - Agent Orchestrator'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$launcher  = Join-Path $scriptDir 'start-orchestrator.ps1'

if ($Remove) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Host "Removed scheduled task: $taskName"
    } else {
        Write-Host "No scheduled task named '$taskName' found."
    }
    return
}

if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }

# Prefer pwsh (PowerShell 7+); fall back to Windows PowerShell.
$pwshPath = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwshPath) { $pwshPath = (Get-Command powershell).Source }

$action = New-ScheduledTaskAction -Execute $pwshPath `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`""
# At logon so the user env (provider keys) + localhost Ollama + network are available.
$trigger   = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
# Long-running service: no execution time limit, restart on failure, single instance.
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Auto-start the HA Agent Orchestrator (port 3002) at logon for the Agent Console Run panel. Keeps running; restarts on failure.' `
    -Force | Out-Null

Write-Host "Registered scheduled task '$taskName' (starts at logon)."
Write-Host "Start it now without logging out:"
Write-Host "    Start-ScheduledTask -TaskName `"$taskName`""
Write-Host "Logs: $((Join-Path $scriptDir 'logs'))"
