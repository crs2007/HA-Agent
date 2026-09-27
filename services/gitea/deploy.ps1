<#
.SYNOPSIS
    Deploy / re-deploy Gitea into LXC 106 via the Proxmox host.

.DESCRIPTION
    Copies services/gitea to the Proxmox host (scp), pushes the files into LXC 106 (pct push)
    and runs bootstrap.sh inside it. The admin password for 'sharon' comes from GITEA_PASSWORD
    in the repo-root .env; it travels as a temporary 0600 file that bootstrap.sh deletes on read.
    You will be prompted for the Proxmox root password twice (scp, then ssh).

.PARAMETER ProxmoxHost
    Proxmox host (default 192.168.68.180).

.PARAMETER Vmid
    LXC ID (default 106).

.EXAMPLE
    pwsh -File services/gitea/deploy.ps1
#>
param(
    [string]$ProxmoxHost = '192.168.68.180',
    [int]$Vmid = 106
)
$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$srcDir   = $PSScriptRoot

# scp/ssh are often not on PATH - prefer Windows OpenSSH, fall back to Git's copies
function Find-Exe($name) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($dir in "$env:WINDIR\System32\OpenSSH", "$env:ProgramFiles\Git\usr\bin") {
        $p = Join-Path $dir "$name.exe"
        if (Test-Path $p) { return $p }
    }
    throw "$name.exe not found (install the Windows OpenSSH client or Git for Windows)"
}
$scp = Find-Exe 'scp'
$ssh = Find-Exe 'ssh'

# Admin password from repo .env
$envFile = Join-Path $repoRoot '.env'
$pwLine  = Get-Content $envFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^GITEA_PASSWORD=' } | Select-Object -First 1
if (-not $pwLine) { throw "GITEA_PASSWORD not found in $envFile" }
$password = ($pwLine -replace '^GITEA_PASSWORD=', '').Trim().Trim('"').Trim("'")

$stage = Join-Path ([IO.Path]::GetTempPath()) "gitea-deploy-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    $files = 'docker-compose.yml', 'env.example', 'runner-config.yaml', 'bootstrap.sh'
    foreach ($f in $files) {
        # normalize to LF - these run on Linux
        $text = [IO.File]::ReadAllText((Join-Path $srcDir $f)) -replace "`r`n", "`n"
        [IO.File]::WriteAllText((Join-Path $stage $f), $text)
    }
    [IO.File]::WriteAllText((Join-Path $stage 'admin-password'), $password)

    # Unique remote dir: scp -r creates it fresh; the remote trap removes it (password file included)
    $remoteDir = "/root/gitea-src-$([guid]::NewGuid().ToString('N').Substring(0, 8))"

    Write-Host "==> [1/2] Copying files to $ProxmoxHost (enter Proxmox root password)" -ForegroundColor Cyan
    & $scp -r $stage "root@${ProxmoxHost}:$remoteDir"
    if ($LASTEXITCODE) { throw "scp failed ($LASTEXITCODE)" }

    Write-Host "==> [2/2] Pushing into LXC $Vmid and running bootstrap.sh (enter password again)" -ForegroundColor Cyan
    $pushList = ($files + 'admin-password') -join ' '
    $remote = "trap 'rm -rf $remoteDir' EXIT; set -e; chmod -R go-rwx $remoteDir; " +
              "pct exec $Vmid -- mkdir -p /root/gitea; " +
              "for f in $pushList; do pct push $Vmid $remoteDir/`$f /root/gitea/`$f --perms 600; done; " +
              "pct exec $Vmid -- bash /root/gitea/bootstrap.sh"
    & $ssh -t "root@$ProxmoxHost" $remote
    if ($LASTEXITCODE) { throw "bootstrap failed ($LASTEXITCODE) - see output above" }

    Write-Host "==> Done. Web: http://192.168.68.11:3000  (user: sharon, password: GITEA_PASSWORD from .env)" -ForegroundColor Green
}
finally {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}
