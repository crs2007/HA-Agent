<#
.SYNOPSIS
    Deploy / re-deploy the Homer dashboard into LXC 107 via the Proxmox host.

.DESCRIPTION
    Copies services/homer to the Proxmox host (scp), pushes the files into LXC 107 (pct push)
    and runs bootstrap.sh inside it. Re-run after editing config.yml or nginx.conf.
    No secrets are involved. You will be prompted for the Proxmox root password twice (scp, then ssh).

.PARAMETER ProxmoxHost
    Proxmox host (default 192.168.68.180).

.PARAMETER Vmid
    LXC ID (default 107).

.EXAMPLE
    pwsh -File services/homer/deploy.ps1
#>
param(
    [string]$ProxmoxHost = '192.168.68.180',
    [int]$Vmid = 107
)
$ErrorActionPreference = 'Stop'

$srcDir = $PSScriptRoot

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

$stage = Join-Path ([IO.Path]::GetTempPath()) "homer-deploy-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    $files = 'config.yml', 'nginx.conf', 'bootstrap.sh'
    foreach ($f in $files) {
        # normalize to LF - these run on Linux; keep UTF-8 (config.yml has Hebrew) without BOM
        $text = [IO.File]::ReadAllText((Join-Path $srcDir $f)) -replace "`r`n", "`n"
        [IO.File]::WriteAllText((Join-Path $stage $f), $text, (New-Object Text.UTF8Encoding $false))
    }

    # Unique remote dir: scp -r creates it fresh; the remote trap removes it
    $remoteDir = "/root/homer-src-$([guid]::NewGuid().ToString('N').Substring(0, 8))"

    Write-Host "==> [1/2] Copying files to $ProxmoxHost (enter Proxmox root password)" -ForegroundColor Cyan
    & $scp -r $stage "root@${ProxmoxHost}:$remoteDir"
    if ($LASTEXITCODE) { throw "scp failed ($LASTEXITCODE)" }

    Write-Host "==> [2/2] Pushing into LXC $Vmid and running bootstrap.sh (enter password again)" -ForegroundColor Cyan
    $pushList = $files -join ' '
    $remote = "trap 'rm -rf $remoteDir' EXIT; set -e; " +
              "pct exec $Vmid -- mkdir -p /root/homer; " +
              "for f in $pushList; do pct push $Vmid $remoteDir/`$f /root/homer/`$f --perms 644; done; " +
              "pct exec $Vmid -- bash /root/homer/bootstrap.sh"
    & $ssh -t "root@$ProxmoxHost" $remote
    if ($LASTEXITCODE) { throw "bootstrap failed ($LASTEXITCODE) - see output above" }

    Write-Host "==> Done. Homer: http://192.168.68.40/" -ForegroundColor Green
}
finally {
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}
