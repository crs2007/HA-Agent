<#
.SYNOPSIS
    Copy voice profiles from the production Voicebox (:17600) to the "next"
    test instance (:17601) using the built-in export/import API.

.DESCRIPTION
    Voice samples live only inside the production Docker named volume
    (upstream_voicebox-data, in Docker Desktop's WSL2 VM) — there is no host
    bind mount for them. So HTTP export is not merely the tidiest path, it is
    effectively the only clean one.

    Both builds expose GET /profiles/{id}/export (a ZIP of profile metadata +
    sample WAVs) and POST /profiles/import, and their DB schemas are
    byte-identical, so this is a lossless round-trip.

    Production is only ever READ from. Nothing is written to :17600.

    Note: import assigns NEW profile UUIDs and de-duplicates names via
    _get_unique_profile_name(), so re-running this creates "Maayan (1)" rather
    than overwriting. Use -Force to delete an existing same-named profile on the
    target first. The old -> new id mapping is written to voice-id-map.json,
    which matters because HA's script.voicebox_announce hard-codes the old ids.

.PARAMETER Names
    Profile names to migrate. Defaults to the three real voices, skipping the
    JARVIS-demo-A/B and JARVIS-test smoke-test profiles.

.EXAMPLE
    pwsh -File services/voicebox/next/migrate-voices.ps1
.EXAMPLE
    pwsh -File services/voicebox/next/migrate-voices.ps1 -Names Maayan -Force
#>
[CmdletBinding()]
param(
    [string]$SourceUrl = 'http://localhost:17600',
    [string]$TargetUrl = 'http://localhost:17601',
    [string[]]$Names   = @('Maayan', 'JARVIS', 'jarvis-fish'),
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

# ── Multipart POST with explicit UTF-8 (same helper as add-voice.ps1) ────────
# Profile names/descriptions inside the ZIP are UTF-8; Invoke-RestMethod -Form
# leaves the text-part charset to the runtime, so build the body by hand.
function Invoke-MultipartPost {
    param(
        [Parameter(Mandatory)][string]$Uri,
        [Parameter(Mandatory)][byte[]]$FileBytes,
        [Parameter(Mandatory)][string]$FileName,
        [string]$ContentType = 'application/zip',
        [int]$TimeoutSeconds = 600
    )
    $client = [System.Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
    $content = [System.Net.Http.MultipartFormDataContent]::new()
    try {
        $fileContent = [System.Net.Http.ByteArrayContent]::new($FileBytes)
        $fileContent.Headers.ContentType =
            [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($ContentType)
        $content.Add($fileContent, 'file', $FileName)
        $resp = $client.PostAsync($Uri, $content).GetAwaiter().GetResult()
        $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return [pscustomobject]@{ Status = [int]$resp.StatusCode; Body = $body }
    }
    finally { $content.Dispose(); $client.Dispose() }
}

function Get-Profiles([string]$BaseUrl) {
    try {
        return Invoke-RestMethod -Uri "$BaseUrl/profiles" -TimeoutSec 30
    } catch {
        throw "cannot reach Voicebox at $BaseUrl — is the container up? ($_)"
    }
}

Write-Host "Migrating voices: $SourceUrl  ->  $TargetUrl" -ForegroundColor Cyan

$srcProfiles = Get-Profiles $SourceUrl
$dstProfiles = Get-Profiles $TargetUrl
Write-Host "  source has $($srcProfiles.Count) profile(s); target has $($dstProfiles.Count)"

$results = @()

foreach ($name in $Names) {
    $src = $srcProfiles | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if (-not $src) {
        Write-Warning "profile '$name' not found on $SourceUrl — skipping."
        continue
    }

    Write-Host "`n$name  ($($src.id))" -ForegroundColor White
    Write-Host "  lang=$($src.language)  samples=$($src.sample_count)  generations=$($src.generation_count)"

    if ($src.sample_count -lt 1) {
        # export_profile_to_zip() raises ValueError on a sample-less profile.
        Write-Warning "  '$name' has no samples — nothing to export. Skipping."
        continue
    }

    # Handle a pre-existing profile of the same name on the target.
    $existing = $dstProfiles | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if ($existing) {
        if ($Force) {
            Write-Host "  -Force: deleting existing target profile $($existing.id)" -ForegroundColor Yellow
            Invoke-RestMethod -Uri "$TargetUrl/profiles/$($existing.id)" -Method Delete -TimeoutSec 60 | Out-Null
        } else {
            Write-Warning "  '$name' already exists on target ($($existing.id)); import would create '$name (1)'. Use -Force to replace. Skipping."
            continue
        }
    }

    # ── Export (read-only against production) ────────────────────────────────
    Write-Host "  exporting ..." -NoNewline
    $tmpZip = Join-Path ([IO.Path]::GetTempPath()) "vb-$($src.id).zip"
    Invoke-WebRequest -Uri "$SourceUrl/profiles/$($src.id)/export" `
        -OutFile $tmpZip -UseBasicParsing -TimeoutSec 300
    $zipBytes = [IO.File]::ReadAllBytes($tmpZip)
    Write-Host " $([math]::Round($zipBytes.Length / 1KB)) KB"

    # ── Import ───────────────────────────────────────────────────────────────
    Write-Host "  importing ..." -NoNewline
    $resp = Invoke-MultipartPost -Uri "$TargetUrl/profiles/import" `
        -FileBytes $zipBytes -FileName "$name.zip"
    Remove-Item $tmpZip -ErrorAction SilentlyContinue

    if ($resp.Status -ne 200) {
        Write-Host ""
        throw "import of '$name' failed (HTTP $($resp.Status)): $($resp.Body)"
    }
    $new = $resp.Body | ConvertFrom-Json
    Write-Host " OK -> $($new.id)"

    # ── Verify the round-trip preserved the sample count ─────────────────────
    $check = Invoke-RestMethod -Uri "$TargetUrl/profiles/$($new.id)/samples" -TimeoutSec 60
    $got = @($check).Count
    if ($got -ne $src.sample_count) {
        throw "sample count mismatch for '$name': source has $($src.sample_count), target got $got"
    }
    Write-Host "  verified: $got/$($src.sample_count) samples" -ForegroundColor Green

    $results += [pscustomobject]@{
        name        = $name
        old_id      = $src.id
        new_id      = $new.id
        language    = $src.language
        sample_count = $got
    }
}

if (-not $results) { throw "nothing was migrated." }

# ── Persist the id mapping ───────────────────────────────────────────────────
# HA's script.voicebox_announce and input_select.jarvis_voice reference the OLD
# ids. If this build is ever promoted to :17600, those need remapping — this
# file is the record of what maps to what.
$mapPath = Join-Path $PSScriptRoot 'voice-id-map.json'
[pscustomobject]@{
    migrated_at = (Get-Date).ToString('o')
    source      = $SourceUrl
    target      = $TargetUrl
    profiles    = $results
} | ConvertTo-Json -Depth 5 | Set-Content -Path $mapPath -Encoding utf8

Write-Host "`nMigrated $($results.Count) profile(s):" -ForegroundColor Green
$results | Format-Table name, language, sample_count, old_id, new_id -AutoSize
Write-Host "Id mapping written to $mapPath" -ForegroundColor Cyan
Write-Host "Next: pwsh -File services/voicebox/next/retranscribe-hebrew.ps1" -ForegroundColor Cyan
