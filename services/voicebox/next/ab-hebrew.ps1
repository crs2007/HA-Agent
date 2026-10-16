<#
.SYNOPSIS
    Generate the same Hebrew sentence on the old (:17600) and new (:17601)
    Voicebox instances so they can be listened to back to back.

.DESCRIPTION
    The decision this supports: on 2026-07-18 Hebrew voice cloning was tested
    and rejected — Hebrew stayed on BlueTTS. The v0.5.1 snapshot adds ivrit.ai
    Hebrew STT, which (after retranscribe-hebrew.ps1) gives the clone accurate
    reference_text. This script re-runs that comparison.

    Renders into ./ab-output/:
      old_<slug>.wav   production Maayan, pre-ivrit reference text  (:17600)
      new_<slug>.wav   migrated Maayan, post-ivrit reference text   (:17601)

    BlueTTS is the third leg of the comparison but is not scripted here — it
    runs through HA's own pipeline, so trigger it there and compare by ear.

    VRAM: the 1080 Ti has 11 GB and both instances share it. This script
    generates strictly sequentially for that reason. If you still hit CUDA OOM,
    run with -SkipOld (the old rendering rarely changes) or stop the production
    container while testing.

.PARAMETER Text
    The Hebrew sentence to synthesize. Defaults to a typical HA announcement.

.EXAMPLE
    pwsh -File services/voicebox/next/ab-hebrew.ps1
.EXAMPLE
    pwsh -File services/voicebox/next/ab-hebrew.ps1 -Text 'שלום, הדלת נשארה פתוחה' -SkipOld
#>
[CmdletBinding()]
param(
    [string]$Text     = 'שלום שרון, הדלת של המוסך נשארה פתוחה כבר עשרים דקות.',
    [string]$OldUrl   = 'http://localhost:17600',
    [string]$NewUrl   = 'http://localhost:17601',
    [string]$ProfileName = 'Maayan',
    [switch]$SkipOld
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$outDir = Join-Path $PSScriptRoot 'ab-output'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

function Invoke-Generate {
    param([string]$BaseUrl, [string]$ProfileId, [string]$Body, [int]$MaxPolls = 90)

    # engine MUST be set explicitly: the API default is "qwen", which ignores
    # the cloned profile entirely and would render a generic voice — silently
    # invalidating the comparison.
    $payload = @{
        profile_id = $ProfileId
        text       = $Body
        language   = 'he'
        engine     = 'chatterbox'
        normalize  = $true
    } | ConvertTo-Json -Compress

    $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
    $gen = Invoke-RestMethod -Uri "$BaseUrl/generate" -Method Post `
        -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 60

    Write-Host "    queued: $($gen.id)" -ForegroundColor DarkGray

    # /generate is async — poll /history/{id} (present on both builds).
    foreach ($i in 1..$MaxPolls) {
        Start-Sleep -Seconds 2
        $h = Invoke-RestMethod -Uri "$BaseUrl/history/$($gen.id)" -TimeoutSec 30
        switch ($h.status) {
            'completed' { Write-Host "    completed in ~$($i * 2)s" -ForegroundColor DarkGray; return $gen.id }
            'failed'    { throw "generation failed on $BaseUrl : $($h.error_message)" }
            'loading_model' {
                if ($i % 15 -eq 0) { Write-Host "    still loading model ... $($i * 2)s" -ForegroundColor DarkGray }
            }
            default {
                if ($i % 15 -eq 0) { Write-Host "    status=$($h.status) ... $($i * 2)s" -ForegroundColor DarkGray }
            }
        }
    }
    throw "generation on $BaseUrl did not complete within $($MaxPolls * 2)s (first call also downloads model weights — retry)."
}

function Get-ProfileId([string]$BaseUrl) {
    $p = (Invoke-RestMethod -Uri "$BaseUrl/profiles" -TimeoutSec 30) |
        Where-Object { $_.name -eq $ProfileName } | Select-Object -First 1
    if (-not $p) { throw "profile '$ProfileName' not found on $BaseUrl." }
    return $p.id
}

$slug = ((Get-Date -Format 'HHmmss'))
Write-Host "Hebrew A/B — profile '$ProfileName'" -ForegroundColor Cyan
Write-Host "  text: $Text`n"

$rendered = @()

if (-not $SkipOld) {
    Write-Host "OLD  $OldUrl (pre-ivrit reference text)" -ForegroundColor White
    $oldId  = Get-ProfileId $OldUrl
    $oldGen = Invoke-Generate -BaseUrl $OldUrl -ProfileId $oldId -Body $Text
    $oldWav = Join-Path $outDir "old_$slug.wav"
    Invoke-WebRequest -Uri "$OldUrl/audio/$oldGen" -OutFile $oldWav -UseBasicParsing -TimeoutSec 120
    Write-Host "  -> $oldWav" -ForegroundColor Green
    $rendered += $oldWav
}

Write-Host "`nNEW  $NewUrl (post-ivrit reference text)" -ForegroundColor White
$newId  = Get-ProfileId $NewUrl
$newGen = Invoke-Generate -BaseUrl $NewUrl -ProfileId $newId -Body $Text
$newWav = Join-Path $outDir "new_$slug.wav"
Invoke-WebRequest -Uri "$NewUrl/audio/$newGen" -OutFile $newWav -UseBasicParsing -TimeoutSec 120
Write-Host "  -> $newWav" -ForegroundColor Green
$rendered += $newWav

Write-Host "`nRendered $($rendered.Count) file(s) in $outDir" -ForegroundColor Green
Write-Host "Listen to both, then compare against BlueTTS via HA's own pipeline." -ForegroundColor Cyan
Write-Host "If new-Maayan still loses to BlueTTS, the 2026-07-18 conclusion holds:" -ForegroundColor Yellow
Write-Host "  Hebrew stays on BlueTTS, and voicebox keeps English JARVIS only." -ForegroundColor Yellow
