<#
.SYNOPSIS
    Re-transcribe a Hebrew voice profile's samples with the ivrit.ai Whisper
    finetune and update each sample's reference_text.

.DESCRIPTION
    This is the step that actually exercises the Hebrew work in the v0.5.1
    snapshot. The new code is STT-side, not TTS-side: there is no new TTS engine
    and no Hebrew phonemizer, and `he` was already an accepted language on the
    old build. What is new is ivrit-ai/whisper-large-v3(-turbo), plus
    resolve_whisper_language(), which forces Hebrew when no language is given
    (the ivrit finetunes trade language detection for Hebrew accuracy).

    Why that changes clone quality: Chatterbox conditions on each sample's
    reference_text. add-voice.ps1 produced that text via /transcribe, and
    generic Whisper transcribed Hebrew badly — so the clone was conditioned on
    text that did not match the audio. Fixing the text is the experiment.

    For each sample this script:
      1. reads the current reference_text (recorded as the "before")
      2. downloads the sample WAV from GET /samples/{id}
      3. POSTs it to /transcribe with model=ivrit-turbo and NO language field,
         so resolve_whisper_language() forces "he"
      4. PUTs the new text back via PUT /profiles/samples/{id}

    The first call returns HTTP 202 while the multi-GB ivrit model downloads;
    the script polls until it is ready (same pattern as add-voice.ps1).

    A before/after report is written to retranscribe-report.json — that diff is
    the evidence for whether ivrit actually helped.

    Runs against :17601 only. Production on :17600 is never written to.

    ⛔ MEASURED RESULT (2026-07-19): on Maayan, ivrit-turbo output was WORSE than
    the reference_text already stored on her profile. That stored text is
    hand-corrected, not machine-generated — compare it against what stock Whisper
    actually produced in ../audition/maayan/clips/transcripts.json. ivrit does
    beat stock Whisper (~2-3x fewer word errors), but both lose to the human text,
    and both truncate the tail of samples 3 and 4.

    So this script now DRY RUNS by default; -Apply is required to write. Its real
    value is building NEW Hebrew voices, where it cuts manual correction work —
    not redoing an already-corrected profile. See README.md "Results".

.PARAMETER Apply
    Actually write the new reference_text back. Without it, the script only
    reports the before/after diff. Read the warning above first.

.PARAMETER WhatIf
    Legacy no-op — dry run is the default now. Kept so old invocations still work.

.EXAMPLE
    # Dry run against Maayan with ivrit (safe, the default)
    pwsh -File services/voicebox/next/retranscribe-hebrew.ps1
.EXAMPLE
    # Baseline the same samples through stock Whisper for comparison
    pwsh -File services/voicebox/next/retranscribe-hebrew.ps1 -Model turbo
#>
[CmdletBinding()]
param(
    [string]$TargetUrl   = 'http://localhost:17601',
    [string]$ProfileName = 'Maayan',
    # ivrit-turbo is the sane default. ivrit-large is more accurate but is a
    # sharded checkpoint, which is the shape that historically broke Whisper
    # loading on this image — try turbo first.
    #
    # The generic 'turbo'/'large' entries exist so you can run the SAME samples
    # through stock Whisper as a baseline. Without that baseline an ivrit run
    # only tells you "ASR differs from the stored text", which is uninformative
    # when the stored text was hand-corrected rather than machine-generated.
    # Use them with -WhatIf; there is no reason to write stock output back.
    [ValidateSet('ivrit-turbo', 'ivrit-large', 'turbo', 'large')]
    [string]$Model       = 'ivrit-turbo',
    # Dry run is the DEFAULT and -Apply is required to write, because the
    # 2026-07-19 run showed ivrit output is worse than the hand-corrected text
    # already on Maayan's profile — writing back would regress the clone.
    # See the Results section in README.md before passing -Apply.
    [switch]$Apply,
    # Retained so existing invocations keep working; dry run is now the default.
    [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'

# PowerShell's default output encoding will mangle Hebrew in the console.
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Invoke-TranscribePost {
    param(
        [Parameter(Mandatory)][string]$Uri,
        [Parameter(Mandatory)][string]$FilePath,
        [Parameter(Mandatory)][string]$ModelSize,
        [int]$TimeoutSeconds = 900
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

        # `model` only. `language` is deliberately OMITTED so the server's
        # resolve_whisper_language() resolves it to "he" for ivrit-* models —
        # that forcing rule is precisely what we are testing. Sending
        # language=he explicitly would bypass it and prove nothing.
        $sc = [System.Net.Http.StringContent]::new($ModelSize, [Text.Encoding]::UTF8, 'text/plain')
        $sc.Headers.ContentDisposition =
            [System.Net.Http.Headers.ContentDispositionHeaderValue]::new('form-data')
        $sc.Headers.ContentDisposition.Name = '"model"'
        $content.Add($sc)

        $resp = $client.PostAsync($Uri, $content).GetAwaiter().GetResult()
        $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return [pscustomobject]@{ Status = [int]$resp.StatusCode; Body = $body }
    }
    finally { $content.Dispose(); $client.Dispose() }
}

# ── Make sure the STT model is fully loaded BEFORE any real transcribe ───────
#
# Do NOT poll by retrying /transcribe. Upstream has a race there: the route's
# `already_loaded` check is `is_loaded() and model_size == requested`, but
# _load_model_sync assigns self.model BEFORE .to(device) and sets
# self.model_size LAST. So mid-load the check is False while _is_model_cached()
# has just flipped True — the route skips its 202 and calls transcribe(), whose
# load_model_async guard also sees a mismatch and kicks off a SECOND concurrent
# _load_model_sync on the same object. Nothing is locked, so one thread moves
# the model to CUDA while the other replaces it, and generate() then dies with
#   "Tensor on device meta is not on the expected device cuda:0!"
# Observed here on the very first ivrit-turbo run.
#
# /models/status reports downloaded/downloading/loaded per model, so wait on
# that instead and only transcribe once the model is genuinely loaded — at
# which point load_model_async's guard returns early and nothing races.
function Wait-ModelReady {
    param([int]$MaxWaitMinutes = 30)

    $modelKey = "whisper-$Model"

    function Get-ModelRow {
        $s = Invoke-RestMethod -Uri "$TargetUrl/models/status" -TimeoutSec 60
        return $s.models | Where-Object { $_.model_name -eq $modelKey } | Select-Object -First 1
    }

    $row = Get-ModelRow
    if (-not $row) { throw "model '$modelKey' is not in the registry on $TargetUrl." }
    if ($row.loaded) { Write-Host "  model '$modelKey' already loaded" -ForegroundColor DarkGray; return }

    if ($row.downloaded) {
        # Cached but not resident. The route only spawns a background
        # download+load task when the model is NOT cached; when it IS cached it
        # loads synchronously inside the request. So there is nothing to wait
        # for here, and nothing to race with — return and let the first real
        # transcribe do the load inline (it just takes ~60s longer).
        #
        # Waiting in this state would hang forever: no background task will
        # ever flip `loaded`, because only a /transcribe call can trigger it.
        Write-Host "  model '$modelKey' is cached; the first transcribe will load it inline" -ForegroundColor DarkGray
        return
    }

    Write-Host "  model '$modelKey' not downloaded — triggering fetch (multi-GB, first use only)" -ForegroundColor Yellow
    # One throwaway call to kick off the background download; 202 expected.
    # From here the background task both downloads AND loads, so polling until
    # `loaded` is correct — and is what keeps us from racing it.
    $probe = Join-Path ([IO.Path]::GetTempPath()) 'vb-warm.wav'
    Invoke-WebRequest -Uri "$TargetUrl/samples/$($samples[0].id)" -OutFile $probe -UseBasicParsing -TimeoutSec 120
    Invoke-TranscribePost -Uri "$TargetUrl/transcribe" -FilePath $probe -ModelSize $Model | Out-Null
    Remove-Item $probe -ErrorAction SilentlyContinue

    $deadline = (Get-Date).AddMinutes($MaxWaitMinutes)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 15
        $row = Get-ModelRow
        if ($row.loaded) {
            Write-Host "  model '$modelKey' loaded" -ForegroundColor Green
            return
        }
        $state = if ($row.downloading) { 'downloading' } elseif ($row.downloaded) { 'downloaded, loading' } else { 'waiting' }
        Write-Host "    $modelKey : $state ..." -ForegroundColor DarkGray
    }
    throw "model '$modelKey' was not ready within $MaxWaitMinutes minutes."
}

function Get-Transcript {
    param([string]$FilePath)

    $r = Invoke-TranscribePost -Uri "$TargetUrl/transcribe" -FilePath $FilePath -ModelSize $Model

    if ($r.Status -eq 200) { return ($r.Body | ConvertFrom-Json).text }

    if ($r.Status -eq 202) {
        throw "/transcribe returned 202 after Wait-ModelReady said the model was loaded — the model was probably evicted mid-run. Re-run the script."
    }
    if ($r.Status -eq 500 -and $r.Body -match 'meta') {
        throw "HTTP 500 'meta tensor' from /transcribe. Either the Dockerfile.cuda low_cpu_mem_usage patch did not apply, or two model loads raced. Restart the container (docker restart voicebox-next) and re-run. Body: $($r.Body)"
    }
    throw "/transcribe failed (HTTP $($r.Status)): $($r.Body)"
}

# ── Locate the profile ───────────────────────────────────────────────────────
$profiles = Invoke-RestMethod -Uri "$TargetUrl/profiles" -TimeoutSec 30
$vbProfile  = $profiles | Where-Object { $_.name -eq $ProfileName } | Select-Object -First 1
if (-not $vbProfile) {
    throw "profile '$ProfileName' not found on $TargetUrl. Run migrate-voices.ps1 first."
}

Write-Host "Re-transcribing '$ProfileName' with $Model" -ForegroundColor Cyan
Write-Host "  profile: $($vbProfile.id)  lang=$($vbProfile.language)"
# Dry run unless -Apply. -WhatIf is honoured too, but is now redundant.
$dryRun = (-not $Apply) -or $WhatIf
if ($dryRun) {
    Write-Host "  DRY RUN: nothing will be written back (pass -Apply to write)" -ForegroundColor Yellow
} else {
    Write-Host "  -Apply: reference_text WILL be overwritten on $TargetUrl" -ForegroundColor Red
    Write-Host "  Measured 2026-07-19: ivrit output was WORSE than the hand-corrected" -ForegroundColor Red
    Write-Host "  text already on Maayan — see README.md Results before continuing." -ForegroundColor Red
}

# Assign first, THEN wrap in @(). Invoke-RestMethod writes a JSON array to the
# pipeline as one un-enumerated object, so the inline form `@(Invoke-RestMethod ...)`
# yields a 1-element array holding the whole list — and member access on that
# ($s.id) silently returns every id concatenated rather than failing.
$samplesRaw = Invoke-RestMethod -Uri "$TargetUrl/profiles/$($vbProfile.id)/samples" -TimeoutSec 60
$samples = @($samplesRaw)
Write-Host "  samples: $($samples.Count)`n"
if ($samples.Count -ne $vbProfile.sample_count) {
    Write-Warning "expected $($vbProfile.sample_count) samples but enumerated $($samples.Count) — check the response shape."
}

# Load the STT model to completion before the loop, so no transcribe call ever
# overlaps a load (see Wait-ModelReady for why that matters).
Wait-ModelReady
Write-Host ""

$report  = @()
$changed = 0
$i = 0

foreach ($s in $samples) {
    $i++
    Write-Host "[$i/$($samples.Count)] sample $($s.id)" -ForegroundColor White
    $before = $s.reference_text
    Write-Host "  before: $before"

    # Pull the sample audio back out of the container.
    $tmpWav = Join-Path ([IO.Path]::GetTempPath()) "vb-sample-$($s.id).wav"
    Invoke-WebRequest -Uri "$TargetUrl/samples/$($s.id)" -OutFile $tmpWav `
        -UseBasicParsing -TimeoutSec 120

    try {
        $after = (Get-Transcript -FilePath $tmpWav).Trim()
    } finally {
        Remove-Item $tmpWav -ErrorAction SilentlyContinue
    }

    Write-Host "  after : $after" -ForegroundColor Green

    $same = ($before -eq $after)
    if ($same) {
        Write-Host "  (unchanged)" -ForegroundColor DarkGray
    }

    # ProfileSampleUpdate enforces 1..1000 chars server-side; check here so a
    # long transcript fails with a clear message instead of a 422.
    if ($after.Length -lt 1) {
        Write-Warning "  empty transcript — leaving this sample alone."
    }
    elseif ($after.Length -gt 1000) {
        Write-Warning "  transcript is $($after.Length) chars, over the 1000 limit — leaving this sample alone."
    }
    elseif (-not $dryRun -and -not $same) {
        # Send UTF-8 explicitly; the default encoding mangles Hebrew on the wire.
        $bodyJson = @{ reference_text = $after } | ConvertTo-Json -Compress
        $bodyBytes = [Text.Encoding]::UTF8.GetBytes($bodyJson)
        Invoke-RestMethod -Uri "$TargetUrl/profiles/samples/$($s.id)" -Method Put `
            -Body $bodyBytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 60 | Out-Null
        Write-Host "  updated" -ForegroundColor Green
        $changed++
    }

    $report += [pscustomobject]@{
        sample_id = $s.id
        before    = $before
        after     = $after
        changed   = (-not $same)
    }
    Write-Host ""
}

# ── Persist the before/after diff — this is the experiment's evidence ────────
$reportPath = Join-Path $PSScriptRoot 'retranscribe-report.json'
[pscustomobject]@{
    run_at       = (Get-Date).ToString('o')
    target       = $TargetUrl
    profile_name = $ProfileName
    profile_id   = $vbProfile.id
    stt_model    = $Model
    dry_run      = [bool]$dryRun
    samples      = $report
} | ConvertTo-Json -Depth 5 | Set-Content -Path $reportPath -Encoding utf8

$diffCount = ($report | Where-Object { $_.changed }).Count
Write-Host "Done. $diffCount/$($report.Count) transcript(s) differ from the originals." -ForegroundColor Green
if (-not $dryRun) { Write-Host "$changed sample(s) updated on $TargetUrl." -ForegroundColor Green }
Write-Host "Report: $reportPath" -ForegroundColor Cyan
if ($diffCount -eq 0) {
    Write-Host "No transcripts changed — ivrit produced the same text as the original run." -ForegroundColor Yellow
    Write-Host "That means reference_text was NOT the limiting factor for Hebrew quality." -ForegroundColor Yellow
}
