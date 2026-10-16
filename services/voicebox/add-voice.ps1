<#
.SYNOPSIS
    Build a Voicebox cloned-voice profile from source recordings (mp4/mov/wav/...),
    automating the manual UI procedure in README.md ("Build the JARVIS profile").

.DESCRIPTION
    Voicebox has NO bind mount for reference audio — samples live in the named
    volume `voicebox-data` and only get there over HTTP. This script does the
    whole path:

      cut candidate clips (ffmpeg) -> transcribe (Voicebox's own Whisper)
        -> [human reviews transcripts.json] -> create profile -> upload samples

    It runs in two passes on purpose. Chatterbox needs a `reference_text` per
    sample — the exact words spoken in that clip — and a wrong transcript
    degrades the clone. So pass 1 stops with a JSON file for you to read; pass 2
    (-Resume) uploads only the entries you kept.

    Constraints enforced here so the API doesn't reject uploads later
    (upstream backend/utils/audio.py:286-318, routes/profiles.py:149-161):
      - source video is not an accepted upload type -> audio is extracted first
      - clip duration must be 2.0-30.0 s
      - RMS must be >= 0.01 (-40 dBFS). Note upstream's peak-normalize only
        ATTENUATES, so a quiet clip stays quiet — this is an absolute gate.
      - uploads are re-encoded to 24 kHz mono WAV, so we cut straight to that

    Same host quirk as deploy.ps1: ffmpeg is installed but not on PATH.

.PARAMETER Name
    Profile name to create in Voicebox (e.g. "Maayan").

.PARAMETER SourceDir
    Folder holding the source recordings. Defaults to audition/<name lowercased>.
    Clips and transcripts.json are written to <SourceDir>/clips.

.PARAMETER Language
    ISO code for Whisper and for the profile's intended use ("he", "en", ...).

.PARAMETER ClipSeconds
    Length of each candidate clip. Must land inside the 2-30 s gate.

.PARAMETER ClipsPerFile
    How many evenly-spaced candidates to cut from each source file.

.PARAMETER Include
    Wildcard filter on source filenames. Use it to sample densely from the one
    recording that turned out usable instead of spreading clips across all of
    them (e.g. -Include '20200320*' -ClipsPerFile 20).

.PARAMETER WhisperModel
    base | small | medium | large | turbo. The first call for an uncached model
    returns HTTP 202 and downloads in the background — this script waits and
    retries.

    Default is `turbo` (whisper-large-v3-turbo): same large-v3 encoder, good
    Hebrew, and it actually loads here.

    ⛔ `large` is BROKEN on this stack. whisper-large-v3 ships as a SHARDED
    checkpoint, and upstream loads it with a bare
    `WhisperForConditionalGeneration.from_pretrained(...)` followed by
    `.to(device)` (backends/pytorch_backend.py:298-301). Modern transformers
    materializes sharded weights lazily on the meta device, so that `.to()`
    fails with "Cannot copy out of meta tensor; no data!" and /transcribe
    returns HTTP 500. Single-file checkpoints (turbo, medium and below) are
    unaffected. Fixing it upstream would mean passing low_cpu_mem_usage=False
    or using to_empty() — not worth patching the image for.

.PARAMETER NoNormalize
    Don't peak-normalize clips to -1 dBFS. Normalization is on by default: home
    recordings often sit near -35 dBFS, and upstream's preprocess only
    ATTENUATES hot audio (backend/utils/audio.py:255-257), so a quiet clip stays
    quiet all the way into the clone. Peak-normalizing raises level without
    touching dynamics or SNR.

.PARAMETER Resume
    Skip cutting/transcribing; read <SourceDir>/clips/transcripts.json and upload
    the entries whose "use" is true. This is the pass that creates the profile.

.PARAMETER DryRun
    Plan the clips and print them. Touches no API and writes no audio.

.EXAMPLE
    # pass 1 — cut + transcribe, then read clips/transcripts.json
    pwsh -File services/voicebox/add-voice.ps1 -Name Maayan -Language he

.EXAMPLE
    # pass 2 — create the profile and upload the clips you kept
    pwsh -File services/voicebox/add-voice.ps1 -Name Maayan -Language he -Resume
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Name,
    [string]$SourceDir,
    [string]$Language     = 'he',
    [double]$ClipSeconds  = 9,
    [int]$ClipsPerFile    = 6,
    [string]$Include      = '*',
    [ValidateSet('base', 'small', 'medium', 'large', 'turbo')]
    [string]$WhisperModel = 'turbo',
    [string]$BaseUrl      = 'http://127.0.0.1:17600',
    [switch]$NoNormalize,
    [switch]$Resume,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

# Upstream's gates (backend/utils/audio.py). Kept as constants so the failure
# messages here match what the API would have said.
$MinClipSeconds = 2.0
$MaxClipSeconds = 30.0
$MinRmsDbfs     = -40.0   # RMS 0.01 expressed in dBFS
$SampleRate     = 24000   # what the backend re-encodes to anyway

if ($ClipSeconds -lt $MinClipSeconds -or $ClipSeconds -gt $MaxClipSeconds) {
    throw "-ClipSeconds must be between $MinClipSeconds and $MaxClipSeconds (upstream rejects outside that)."
}

if (-not $SourceDir) {
    $SourceDir = Join-Path $PSScriptRoot "audition\$($Name.ToLowerInvariant())"
}
if (-not (Test-Path $SourceDir)) { throw "source folder not found: $SourceDir" }

$clipDir     = Join-Path $SourceDir 'clips'
$manifest    = Join-Path $clipDir 'transcripts.json'

# ── Locate ffmpeg/ffprobe (not on PATH on this host, same as docker.exe) ──────
function Resolve-Tool([string]$exe) {
    $candidates = @(
        "C:\ffmpeg\bin\$exe",
        "C:\ProgramData\chocolatey\bin\$exe"
    )
    $hit = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($hit) { return $hit }
    $onPath = (Get-Command ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue).Source
    if ($onPath) { return $onPath }
    throw "$exe not found (looked in C:\ffmpeg\bin, chocolatey, and PATH)."
}
$ffmpeg  = Resolve-Tool 'ffmpeg.exe'
$ffprobe = Resolve-Tool 'ffprobe.exe'

# ── Multipart POST with explicit UTF-8 ───────────────────────────────────────
# Hebrew reference_text must survive the wire. Invoke-RestMethod -Form leaves the
# text-part charset to the runtime, so build the multipart body by hand.
function Invoke-MultipartPost {
    param(
        [Parameter(Mandatory)][string]$Uri,
        [Parameter(Mandatory)][string]$FilePath,
        [hashtable]$Fields = @{},
        [int]$TimeoutSeconds = 600
    )
    $client = [System.Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
    $content = [System.Net.Http.MultipartFormDataContent]::new()
    try {
        $bytes = [IO.File]::ReadAllBytes($FilePath)
        $fileContent = [System.Net.Http.ByteArrayContent]::new($bytes)
        $fileContent.Headers.ContentType =
            [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('audio/wav')
        $content.Add($fileContent, 'file', [IO.Path]::GetFileName($FilePath))

        foreach ($k in $Fields.Keys) {
            $sc = [System.Net.Http.StringContent]::new(
                [string]$Fields[$k], [Text.Encoding]::UTF8, 'text/plain')
            # FastAPI reads Form fields by name; no filename on these parts.
            $sc.Headers.ContentDisposition =
                [System.Net.Http.Headers.ContentDispositionHeaderValue]::new('form-data')
            $sc.Headers.ContentDisposition.Name = "`"$k`""
            $content.Add($sc)
        }

        $resp = $client.PostAsync($Uri, $content).GetAwaiter().GetResult()
        $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return [pscustomobject]@{ Status = [int]$resp.StatusCode; Body = $body }
    }
    finally {
        $content.Dispose(); $client.Dispose()
    }
}

# ── Measure absolute RMS so we reject quiet clips before the API does ────────
function Get-ClipLevels([string]$path) {
    $out = & $ffmpeg -hide_banner -nostats -i $path -af volumedetect -f null - 2>&1 | Out-String
    $mean = if ($out -match 'mean_volume:\s*(-?[\d.]+) dB') { [double]$Matches[1] } else { [double]::NaN }
    $peak = if ($out -match 'max_volume:\s*(-?[\d.]+) dB')  { [double]$Matches[1] } else { [double]::NaN }
    return [pscustomobject]@{ MeanDbfs = $mean; PeakDbfs = $peak }
}

# ═══════════════════════════════════════════════════════════════════════════
# PASS 1 — cut candidates and transcribe
# ═══════════════════════════════════════════════════════════════════════════
if (-not $Resume) {
    $sources = Get-ChildItem -Path $SourceDir -File -Filter $Include |
        Where-Object { $_.Extension -match '^\.(mp4|mov|mkv|avi|m4v|webm|wav|mp3|m4a|flac)$' } |
        Sort-Object Name
    if (-not $sources) { throw "no source recordings matching '$Include' found in $SourceDir" }

    Write-Host "Planning clips from $($sources.Count) recording(s) in $SourceDir" -ForegroundColor Cyan

    # Plan evenly-spaced candidates, keeping clear of the first/last 2 s where
    # recordings usually have handling noise or a cut-off word.
    $edge = 2.0
    $plan = @()
    $idx  = 0
    foreach ($src in $sources) {
        $durRaw = & $ffprobe -v error -show_entries format=duration -of csv=p=0 $src.FullName
        $dur = [double]$durRaw
        $usable = $dur - (2 * $edge) - $ClipSeconds
        if ($usable -lt 0) {
            Write-Warning "  $($src.Name): only $([math]::Round($dur,1))s — too short for a $ClipSeconds s clip, skipping."
            continue
        }
        $n = [math]::Min($ClipsPerFile, [math]::Max(1, [int][math]::Floor($dur / ($ClipSeconds * 2))))
        for ($i = 0; $i -lt $n; $i++) {
            $start = $edge + ($usable * $i / [math]::Max(1, $n - 1))
            if ($n -eq 1) { $start = $edge }
            $plan += [pscustomobject]@{
                Index  = $idx
                Source = $src.Name
                Start  = [math]::Round($start, 2)
                Out    = ('cand_{0:d2}_t{1}.wav' -f $idx, [int]$start)
                SrcFull = $src.FullName
            }
            $idx++
        }
        Write-Host ("  {0}: {1:N1}s -> {2} candidate(s)" -f $src.Name, $dur, $n)
    }
    if (-not $plan) { throw "nothing to cut." }

    if ($DryRun) {
        Write-Host "`n-DryRun — planned clips (nothing written):" -ForegroundColor Yellow
        $plan | Format-Table Index, Source, Start, Out -AutoSize
        Write-Host "Re-run without -DryRun to cut and transcribe." -ForegroundColor Yellow
        return
    }

    New-Item -ItemType Directory -Force -Path $clipDir | Out-Null

    # ── Cut ──────────────────────────────────────────────────────────────────
    # -vn drops the video; mono 24 kHz pcm_s16le is exactly what the backend
    # re-encodes to, so nothing is resampled twice.
    Write-Host "`nCutting $($plan.Count) clip(s) ..." -ForegroundColor Cyan
    $kept = @()
    foreach ($p in $plan) {
        $outPath = Join-Path $clipDir $p.Out
        & $ffmpeg -hide_banner -loglevel error -y `
            -ss $p.Start -i $p.SrcFull -t $ClipSeconds `
            -vn -ac 1 -ar $SampleRate -c:a pcm_s16le $outPath
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $outPath)) {
            Write-Warning "  $($p.Out): ffmpeg failed, skipping."
            continue
        }
        $lv = Get-ClipLevels $outPath
        $before = $lv.MeanDbfs

        # Peak-normalize to -1 dBFS. Pure gain: dynamics and SNR are untouched,
        # it just lifts the clip clear of the API's absolute RMS gate (and gives
        # Chatterbox a reference at a sane level).
        if (-not $NoNormalize -and -not [double]::IsNaN($lv.PeakDbfs)) {
            $gain = [math]::Round(-1.0 - $lv.PeakDbfs, 2)
            if ($gain -gt 0.1) {
                $normPath = "$outPath.norm.wav"
                & $ffmpeg -hide_banner -loglevel error -y -i $outPath `
                    -af "volume=$($gain)dB" -ac 1 -ar $SampleRate -c:a pcm_s16le $normPath
                if ($LASTEXITCODE -eq 0 -and (Test-Path $normPath)) {
                    Move-Item $normPath $outPath -Force
                    $lv = Get-ClipLevels $outPath
                } else {
                    Remove-Item $normPath -Force -ErrorAction SilentlyContinue
                    Write-Warning "  $($p.Out): normalize failed, keeping original level."
                }
            }
        }

        $rms = $lv.MeanDbfs
        if ([double]::IsNaN($rms) -or $rms -lt $MinRmsDbfs) {
            Write-Host ("  {0}: RMS {1} dBFS — below the {2} dBFS gate, discarded." -f $p.Out, $rms, $MinRmsDbfs) -ForegroundColor DarkYellow
            Remove-Item $outPath -Force
            continue
        }
        $shift = if ($rms -ne $before) { ' (was {0})' -f $before } else { '' }
        Write-Host ("  {0}: RMS {1} dBFS{2}" -f $p.Out, $rms, $shift)
        $kept += [pscustomobject]@{ Plan = $p; Path = $outPath; Rms = $rms }
    }
    if (-not $kept) { throw "every clip failed the loudness gate — check the recordings." }

    # ── Transcribe via Voicebox's own Whisper ────────────────────────────────
    Write-Host "`nTranscribing $($kept.Count) clip(s) (whisper=$WhisperModel, lang=$Language) ..." -ForegroundColor Cyan
    $entries = @()
    foreach ($k in $kept) {
        $text = $null
        foreach ($attempt in 1..30) {
            $r = Invoke-MultipartPost -Uri "$BaseUrl/transcribe" -FilePath $k.Path -Fields @{
                language = $Language
                model    = $WhisperModel
            }
            if ($r.Status -eq 200) {
                $text = ($r.Body | ConvertFrom-Json).text
                break
            }
            if ($r.Status -eq 202) {
                # Model not cached yet — it downloads in the background. This is
                # GB-scale on first use; wait it out rather than failing.
                if ($attempt -eq 1) {
                    Write-Host "  whisper-$WhisperModel is downloading (first use) — waiting ..." -ForegroundColor Yellow
                }
                Start-Sleep -Seconds 20
                continue
            }
            throw "transcribe failed for $($k.Plan.Out) (HTTP $($r.Status)): $($r.Body)"
        }
        if ($null -eq $text) { throw "whisper-$WhisperModel did not become ready in time." }

        # An empty transcript means Whisper heard no speech — background noise,
        # music, or a gap. Uploading it with an empty reference_text would poison
        # the clone, so flag it off by default rather than silently keeping it.
        $text = "$text".Trim()
        $hasSpeech = -not [string]::IsNullOrWhiteSpace($text)
        if (-not $hasSpeech) {
            Write-Host ("  {0}: <no speech detected — marked use=false>" -f $k.Plan.Out) -ForegroundColor DarkYellow
        } else {
            Write-Host ("  {0}: {1}" -f $k.Plan.Out, $text)
        }
        $entries += [ordered]@{
            use            = $hasSpeech
            file           = $k.Plan.Out
            source         = $k.Plan.Source
            start_seconds  = $k.Plan.Start
            duration       = $ClipSeconds
            rms_dbfs       = $k.Rms
            reference_text = $text
        }
    }

    $entries | ConvertTo-Json -Depth 5 | Set-Content -Path $manifest -Encoding utf8
    Write-Host "`nWrote $manifest" -ForegroundColor Green
    Write-Host @"

NEXT — review before uploading:
  1. Listen to the clips in $clipDir. Keep only clean, single-speaker,
     music-free ones. 3-5 samples is plenty.
  2. Open transcripts.json and FIX any wrong reference_text. Whisper is good,
     not perfect, and a wrong transcript degrades the clone.
  3. Set "use": false on every clip you don't want.
  4. Then: pwsh -File services/voicebox/add-voice.ps1 -Name $Name -Language $Language -Resume
"@ -ForegroundColor Yellow
    return
}

# ═══════════════════════════════════════════════════════════════════════════
# PASS 2 (-Resume) — create the profile and upload the approved samples
# ═══════════════════════════════════════════════════════════════════════════
if (-not (Test-Path $manifest)) { throw "no manifest at $manifest — run without -Resume first." }

$all = Get-Content -Path $manifest -Raw -Encoding utf8 | ConvertFrom-Json
$use = @($all | Where-Object { $_.use })
if (-not $use) { throw "no entries with `"use`": true in $manifest." }

Write-Host "Uploading $($use.Count) of $($all.Count) clip(s) as profile '$Name'" -ForegroundColor Cyan
foreach ($e in $use) { Write-Host ("  {0}  {1}" -f $e.file, $e.reference_text) }

if ($DryRun) {
    Write-Host "`n-DryRun — no profile created." -ForegroundColor Yellow
    return
}

# Create the profile. Cloning requires >=1 sample, so an empty profile here is
# expected and only becomes usable after the uploads below.
# NB: not $profile — that's a PowerShell automatic variable.
$newProfile = Invoke-RestMethod -Uri "$BaseUrl/profiles" -Method Post -ContentType 'application/json; charset=utf-8' -Body (
    @{ name = $Name; description = "Cloned voice ($Language) built by add-voice.ps1" } |
        ConvertTo-Json)
$profileId = $newProfile.id
if (-not $profileId) { throw "profile creation returned no id: $($newProfile | ConvertTo-Json -Depth 4)" }
Write-Host "`nprofile_id: $profileId" -ForegroundColor Green

$uploaded = 0
foreach ($e in $use) {
    $path = Join-Path $clipDir $e.file
    if (-not (Test-Path $path)) { Write-Warning "  missing clip $($e.file), skipping."; continue }
    $r = Invoke-MultipartPost -Uri "$BaseUrl/profiles/$profileId/samples" -FilePath $path -Fields @{
        reference_text = $e.reference_text
    }
    if ($r.Status -ne 200) {
        Write-Warning "  $($e.file): HTTP $($r.Status) — $($r.Body)"
        continue
    }
    $uploaded++
    Write-Host "  uploaded $($e.file)"
}
if ($uploaded -eq 0) { throw "no samples uploaded — the profile is unusable. Check the warnings above." }

Write-Host "`n$uploaded sample(s) attached to profile $profileId" -ForegroundColor Green
Write-Host @"

Audition it (engine MUST be chatterbox — the API default 'qwen' ignores the clone):

  `$g = Invoke-RestMethod -Uri '$BaseUrl/generate' -Method Post ``
        -ContentType 'application/json; charset=utf-8' -Body (@{
          profile_id = '$profileId'
          text       = '<line to speak>'
          language   = '$Language'
          engine     = 'chatterbox'
        } | ConvertTo-Json)
  # /generate is ASYNC — poll until completed, then fetch the audio:
  Invoke-RestMethod -Uri "$BaseUrl/history/`$(`$g.id)"
  Invoke-WebRequest -Uri "$BaseUrl/audio/`$(`$g.id)" -OutFile audition.wav

First chatterbox generate downloads model weights (~3 min). Warm RTF is ~1.8.
"@ -ForegroundColor Cyan
