<#
.SYNOPSIS
    Mint studio-clean JARVIS reference clips from Fish Audio, ready for
    add-voice.ps1 -Resume to turn into a Voicebox/Chatterbox profile.

.DESCRIPTION
    The existing JARVIS profile is cloned from ONE Iron Man scene clip
    (audition/cand_07_t457.wav) — film audio with score, SFX and room tone,
    transcribed by Whisper. Both inputs Chatterbox aligns against are noisy.

    Fish Audio hosts community JARVIS voice models that render dry, isolated,
    studio-clean speech. Their weights are NOT downloadable, so Fish can never
    be a runtime dependency — this script uses it ONCE, offline, purely to
    produce better reference audio. Nothing in the live announcement path ever
    touches Fish.

    Two properties beat the movie clip outright:
      1. No background — nothing but voice.
      2. reference_text is exact BY CONSTRUCTION. We author the text, so there
         is no transcription step and no transcription error. Bad transcripts
         are what killed the Hebrew attempt (README "Hebrew: tested and
         rejected") — that failure mode does not exist on this path.

    Output is the exact handoff contract add-voice.ps1 pass 2 already consumes:
        audition/<name>/clips/*.wav  +  audition/<name>/clips/transcripts.json
    so profile creation needs NO new code:
        pwsh -File services/voicebox/add-voice.ps1 -Name jarvis-fish -Language en -Resume

    Voicebox upload gates enforced here so the API can't reject uploads later
    (upstream backend/utils/audio.py:286-318, routes/profiles.py:149-161):
      - clip duration 2.0-30.0 s
      - RMS >= 0.01 (-40 dBFS); upstream's normalize only ATTENUATES, so a
        quiet clip stays quiet — this is an absolute gate
      - re-encoded to 24 kHz mono WAV, what the backend converts to anyway

    Same host quirk as deploy.ps1/add-voice.ps1: ffmpeg is installed, not on PATH.

.PARAMETER Name
    Profile/working name. Clips land in audition/<name>/clips.

.PARAMETER ModelId
    Fish Audio voice model id (the reference_id sent to /v1/tts). Default is
    "Jarvis (MCU) J.A.R.V.I.S" — the most-used of the community JARVIS models.
    Other candidates worth auditioning with -BakeOff:
      612b878b113047d9a770c069c8b4fdfe  MCU J.A.R.V.I.S (default, ~85k uses)
      c231dcd3116a4c0984e3bced753c1274  J.A.R.V.I.S — calm British narration
      b841fc010afe43efa1b9fb702832988d  JARVIS 1

.PARAMETER BakeOff
    Pull ONE short test line from several models instead of the full set, into
    audition/<name>/bakeoff/. Listen, pick a winner, then re-run without it.
    Cheapest high-leverage step: the model choice matters more than the lines.

.PARAMETER ApiKey
    Fish Audio API key. Defaults to $env:FISH_API_KEY, then a gitignored
    services/voicebox/.env (FISH_API_KEY=...). Never pass this literally in a
    committed file.

.PARAMETER FishModel
    Fish TTS model header. s2.1-pro-free is free under fair use (free account,
    no credit card) through end of July 2026.

.EXAMPLE
    # step 1 — audition the candidate voices (3 files, a few seconds)
    pwsh -File services/voicebox/fish-samples.ps1 -BakeOff

.EXAMPLE
    # step 2 — pull the full set from the winner
    pwsh -File services/voicebox/fish-samples.ps1 -ModelId c231dcd3116a4c0984e3bced753c1274
#>
[CmdletBinding()]
param(
    [string]$Name      = 'jarvis-fish',
    [string]$ModelId   = '612b878b113047d9a770c069c8b4fdfe',
    [string]$LinesFile,
    [string]$ApiKey,
    [string]$FishModel = 's2.1-pro-free',
    [switch]$BakeOff,
    [switch]$NoNormalize,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

# Upstream's gates (backend/utils/audio.py), same constants as add-voice.ps1 so
# failure messages here match what the API would have said.
$MinClipSeconds = 2.0
$MaxClipSeconds = 30.0
$MinRmsDbfs     = -40.0
$SampleRate     = 24000

$FishEndpoint = 'https://api.fish.audio/v1/tts'

# Candidates for -BakeOff. Same line through each, so the only variable is the voice.
$BakeOffModels = [ordered]@{
    'mcu'     = '612b878b113047d9a770c069c8b4fdfe'
    'british' = 'c231dcd3116a4c0984e3bced753c1274'
    'jarvis1' = 'b841fc010afe43efa1b9fb702832988d'
}
$BakeOffLine = 'Good evening, sir. The house is secure, and all exterior doors are locked for the night.'

if (-not $LinesFile) { $LinesFile = Join-Path $PSScriptRoot 'jarvis-lines.txt' }

# ── API key: env, then gitignored .env. Never a literal in a tracked file. ───
if (-not $ApiKey) { $ApiKey = $env:FISH_API_KEY }
if (-not $ApiKey) {
    $envFile = Join-Path $PSScriptRoot '.env'
    if (Test-Path $envFile) {
        foreach ($line in Get-Content $envFile) {
            if ($line -match '^\s*FISH_API_KEY\s*=\s*(.+?)\s*$') { $ApiKey = $Matches[1].Trim('"', "'"); break }
        }
    }
}
if (-not $ApiKey -and -not $DryRun) {
    throw @"
No Fish API key. Set one of:
  `$env:FISH_API_KEY = '<key>'
  services/voicebox/.env  ->  FISH_API_KEY=<key>     (gitignored)
Get a free key (no credit card) at https://fish.audio/app/api-keys/
"@
}

# ── Locate ffmpeg/ffprobe — not on PATH on this host, same as docker.exe ─────
# (duplicated from add-voice.ps1 rather than bolting a third mode onto that
#  410-line script; extract a shared _audio-helpers.ps1 if a third caller shows up)
function Resolve-Tool([string]$exe) {
    $candidates = @("C:\ffmpeg\bin\$exe", "C:\ProgramData\chocolatey\bin\$exe")
    $hit = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($hit) { return $hit }
    $onPath = (Get-Command ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue).Source
    if ($onPath) { return $onPath }
    throw "$exe not found (looked in C:\ffmpeg\bin, chocolatey, and PATH)."
}
$ffmpeg  = Resolve-Tool 'ffmpeg.exe'
$ffprobe = Resolve-Tool 'ffprobe.exe'

function Get-ClipLevels([string]$path) {
    $out = & $ffmpeg -hide_banner -nostats -i $path -af volumedetect -f null - 2>&1 | Out-String
    $mean = if ($out -match 'mean_volume:\s*(-?[\d.]+) dB') { [double]$Matches[1] } else { [double]::NaN }
    $peak = if ($out -match 'max_volume:\s*(-?[\d.]+) dB')  { [double]$Matches[1] } else { [double]::NaN }
    return [pscustomobject]@{ MeanDbfs = $mean; PeakDbfs = $peak }
}

function Get-ClipSeconds([string]$path) {
    $raw = & $ffprobe -v error -show_entries format=duration -of csv=p=0 $path
    if ([string]::IsNullOrWhiteSpace($raw)) { return [double]::NaN }
    return [double]$raw
}

# ── One Fish TTS call -> raw wav on disk ────────────────────────────────────
# Response is the audio stream itself (chunked), not JSON. Invoke-WebRequest
# -OutFile keeps it byte-exact; on an error status Fish returns a JSON body
# instead, which we surface rather than writing a corrupt "wav".
function Invoke-FishTts {
    param(
        [Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][string]$OutFile
    )
    $body = @{
        text         = $Text
        reference_id = $Model
        format       = 'wav'
        normalize    = $true
    } | ConvertTo-Json -Compress

    try {
        Invoke-WebRequest -Uri $FishEndpoint -Method Post `
            -Headers @{ Authorization = "Bearer $ApiKey"; model = $FishModel } `
            -ContentType 'application/json' `
            -Body ([Text.Encoding]::UTF8.GetBytes($body)) `
            -OutFile $OutFile -TimeoutSec 120 | Out-Null
    }
    catch {
        $status = $null
        try { $status = [int]$_.Exception.Response.StatusCode } catch {}
        $hint = switch ($status) {
            401     { 'bad or missing API key — check FISH_API_KEY / rotate at fish.audio/app/api-keys/' }
            402     { "payment required — '$FishModel' may no longer be free on this account" }
            422     { 'request rejected — bad reference_id (voice model), or empty text' }
            429     { 'rate limited by fair-use policy — wait and retry' }
            default { $_.Exception.Message }
        }
        Remove-Item $OutFile -Force -ErrorAction SilentlyContinue
        throw "Fish TTS failed (HTTP $status): $hint"
    }

    if (-not (Test-Path $OutFile) -or (Get-Item $OutFile).Length -lt 1024) {
        Remove-Item $OutFile -Force -ErrorAction SilentlyContinue
        throw "Fish returned an empty/short response for: $Text"
    }
}

# ── Convert to Voicebox's upload format + enforce its gates ─────────────────
# Fish hands back 44.1 kHz; the backend re-encodes to 24 kHz mono anyway, so
# converting here avoids a second resample. Peak-normalize for the same reason
# add-voice.ps1 does: upstream only ever attenuates.
function Convert-ToSample {
    param([Parameter(Mandatory)][string]$RawPath, [Parameter(Mandatory)][string]$OutPath)

    & $ffmpeg -hide_banner -loglevel error -y -i $RawPath `
        -ac 1 -ar $SampleRate -c:a pcm_s16le $OutPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $OutPath)) { return $null }

    if (-not $NoNormalize) {
        $lv = Get-ClipLevels $OutPath
        if (-not [double]::IsNaN($lv.PeakDbfs)) {
            $gain = [math]::Round(-1.0 - $lv.PeakDbfs, 2)
            if ($gain -gt 0.1) {
                $tmp = "$OutPath.norm.wav"
                & $ffmpeg -hide_banner -loglevel error -y -i $OutPath `
                    -af "volume=$($gain)dB" -ac 1 -ar $SampleRate -c:a pcm_s16le $tmp
                if ($LASTEXITCODE -eq 0 -and (Test-Path $tmp)) { Move-Item $tmp $OutPath -Force }
                else { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
            }
        }
    }

    $dur = Get-ClipSeconds $OutPath
    $lv  = Get-ClipLevels  $OutPath
    return [pscustomobject]@{ Path = $OutPath; Seconds = $dur; Rms = $lv.MeanDbfs }
}

# ═══════════════════════════════════════════════════════════════════════════
# BAKE-OFF — same line through each candidate voice
# ═══════════════════════════════════════════════════════════════════════════
if ($BakeOff) {
    $bakeDir = Join-Path $PSScriptRoot "audition\$Name\bakeoff"
    Write-Host "Bake-off: '$BakeOffLine'" -ForegroundColor Cyan
    Write-Host "  -> $bakeDir`n"

    if ($DryRun) {
        foreach ($k in $BakeOffModels.Keys) { Write-Host ("  {0,-8} {1}" -f $k, $BakeOffModels[$k]) }
        Write-Host "`n-DryRun — nothing fetched." -ForegroundColor Yellow
        return
    }

    New-Item -ItemType Directory -Force -Path $bakeDir | Out-Null
    foreach ($k in $BakeOffModels.Keys) {
        $raw = Join-Path $bakeDir "$k.raw.wav"
        $out = Join-Path $bakeDir "$k.wav"
        try {
            Invoke-FishTts -Text $BakeOffLine -Model $BakeOffModels[$k] -OutFile $raw
            $s = Convert-ToSample -RawPath $raw -OutPath $out
            Remove-Item $raw -Force -ErrorAction SilentlyContinue
            if ($s) { Write-Host ("  {0,-8} {1:N1}s  RMS {2} dBFS" -f $k, $s.Seconds, $s.Rms) -ForegroundColor Green }
        }
        catch { Write-Warning "  $k : $_" }
    }
    Write-Host @"

NEXT — listen to all three, then pull the full set from the winner:
  pwsh -File services/voicebox/fish-samples.ps1 -ModelId <winning id>
"@ -ForegroundColor Yellow
    return
}

# ═══════════════════════════════════════════════════════════════════════════
# FULL PULL — every line in jarvis-lines.txt
# ═══════════════════════════════════════════════════════════════════════════
if (-not (Test-Path $LinesFile)) { throw "lines file not found: $LinesFile" }

$lines = Get-Content -Path $LinesFile -Encoding utf8 |
    Where-Object { $_.Trim() -and -not $_.TrimStart().StartsWith('#') } |
    ForEach-Object { $_.Trim() }
if (-not $lines) { throw "no usable lines in $LinesFile (all blank or commented)." }

$clipDir  = Join-Path $PSScriptRoot "audition\$Name\clips"
$manifest = Join-Path $clipDir 'transcripts.json'

Write-Host "Fish model : $FishModel" -ForegroundColor Cyan
Write-Host "Voice id   : $ModelId"
Write-Host "Lines      : $($lines.Count) from $LinesFile"
Write-Host "Output     : $clipDir`n"

if ($DryRun) {
    $i = 0
    foreach ($l in $lines) { Write-Host ("  [{0:d2}] {1}" -f $i, $l); $i++ }
    Write-Host "`n-DryRun — nothing fetched." -ForegroundColor Yellow
    return
}

New-Item -ItemType Directory -Force -Path $clipDir | Out-Null

$entries = @()
$idx = 0
foreach ($line in $lines) {
    $stem = 'fish_{0:d2}' -f $idx
    $raw  = Join-Path $clipDir "$stem.raw.wav"
    $out  = Join-Path $clipDir "$stem.wav"
    $idx++

    try { Invoke-FishTts -Text $line -Model $ModelId -OutFile $raw }
    catch { Write-Warning "  $stem : $_"; continue }

    $s = Convert-ToSample -RawPath $raw -OutPath $out
    Remove-Item $raw -Force -ErrorAction SilentlyContinue
    if (-not $s) { Write-Warning "  $stem : ffmpeg conversion failed, skipping."; continue }

    # Same absolute gates the API applies — fail here, with a clear reason,
    # rather than at upload time.
    if ([double]::IsNaN($s.Seconds) -or $s.Seconds -lt $MinClipSeconds -or $s.Seconds -gt $MaxClipSeconds) {
        Write-Host ("  {0}: {1:N1}s — outside the {2}-{3}s gate, discarded." -f $stem, $s.Seconds, $MinClipSeconds, $MaxClipSeconds) -ForegroundColor DarkYellow
        Remove-Item $out -Force -ErrorAction SilentlyContinue
        continue
    }
    if ([double]::IsNaN($s.Rms) -or $s.Rms -lt $MinRmsDbfs) {
        Write-Host ("  {0}: RMS {1} dBFS — below the {2} dBFS gate, discarded." -f $stem, $s.Rms, $MinRmsDbfs) -ForegroundColor DarkYellow
        Remove-Item $out -Force -ErrorAction SilentlyContinue
        continue
    }

    Write-Host ("  {0}: {1,5:N1}s  RMS {2} dBFS  {3}" -f $stem, $s.Seconds, $s.Rms, $line) -ForegroundColor Green
    $entries += [ordered]@{
        use            = $true
        file           = "$stem.wav"
        source         = "fish:$ModelId"
        duration       = [math]::Round($s.Seconds, 2)
        rms_dbfs       = $s.Rms
        reference_text = $line   # exact by construction — this IS what was spoken
    }
}

if (-not $entries) { throw "every line failed — nothing written. See the warnings above." }

$entries | ConvertTo-Json -Depth 5 | Set-Content -Path $manifest -Encoding utf8
Write-Host "`nWrote $manifest ($($entries.Count) clip(s))" -ForegroundColor Green
Write-Host @"

NEXT — review, then build the profile:
  1. LISTEN to every clip in $clipDir. Fish output is synthetic, so artifacts
     here compound through Chatterbox. Set "use": false on anything with odd
     prosody, clipping, or a rushed ending.
  2. Keep 3-5. More is not better — consistency beats quantity for a clone.
  3. reference_text is already exact; do NOT edit it unless you also re-cut audio.
  4. pwsh -File services/voicebox/add-voice.ps1 -Name $Name -Language en -Resume
"@ -ForegroundColor Yellow
