<#
.SYNOPSIS
    Launch the HA Agent Orchestrator (used by the scheduled task; also fine to run by hand).
.DESCRIPTION
    Runs `node launch.js` in this folder and tees stdout/stderr to logs/. Blocks for the
    lifetime of the process so Task Scheduler treats the task as "running" and can restart
    it on failure. Runs as the logged-on user, so it inherits provider API keys, reaches
    Ollama on localhost, and can talk to the local network / SQL Server.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$dir    = Split-Path -Parent $MyInvocation.MyCommand.Path
$logDir = Join-Path $dir 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$log = Join-Path $logDir ("orchestrator-{0}.log" -f (Get-Date -Format 'yyyy-MM-dd'))

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw "node not found (install Node.js or add it to PATH)" }

Set-Location $dir
("[{0}] starting orchestrator via {1}" -f (Get-Date -Format s), $node) | Add-Content $log
& $node 'launch.js' *>> $log
