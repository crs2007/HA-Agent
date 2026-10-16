# Voicebox TTS — JARVIS voice for Home Assistant

Local, GPU-accelerated neural TTS with **voice cloning**, wrapping
[jamiepine/voicebox](https://github.com/jamiepine/voicebox) (MIT). Gives HA a
cloned **JARVIS** voice for English announcements, alongside the existing
Google/Alexa/BlueTTS paths. Additive and reversible — gated behind
`input_boolean.use_voicebox_jarvis`.

**Runs on:** this Windows workstation (`192.168.68.246`), in Docker, using the
**GTX 1080 Ti**. Chosen because it is the only NVIDIA GPU on the network — the
Proxmox node (HOME-LAB) has none, and Chatterbox cloning on CPU is too slow
(~15-40 s/phrase) for announcements.

## Why a custom CUDA image

Upstream ships only `cpu` and `rocm` build variants — there is **no NVIDIA
overlay**, and its `requirements.txt` leaves `torch` unpinned. Two problems for
a 1080 Ti (Pascal / compute capability 6.1):

1. **PyTorch dropped Pascal (sm_61) in 2.8.** An unpinned build installs torch
   ≥2.8, which refuses the GPU. We pin **`torch==2.7.1+cu126`** — the last
   release supporting Pascal. It also lands inside `hume-tada`'s `torch>=2.7,<2.8`
   pin, so nothing else breaks.
2. **No CUDA build path existed.** `Dockerfile.cuda` adds a `cuda` branch to the
   `PYTORCH_VARIANT` arg (mirroring the ROCm branch), makes the cu126 wheel index
   primary, and enforces the torch pin with a pip constraints file so no later
   `pip install` can drag torch forward.

torch 2.7.1's arch list is `sm_50..sm_90` — it has no sm_61 cubin, but the GPU
runs via CUDA's forward minor-version binary compatibility (an sm_60 cubin runs
on a 6.1 device). Verified: 3.4 GB VRAM, real-time factor ~1.8 (a 3 s line
synthesises in ~5 s). Short announcements only — latency scales with length.

### The "[UNSUPPORTED]" log line is cosmetic

Upstream's `check_cuda_compatibility()` does a literal `"sm_61" in arch_list`
test, so it may log `GPU COMPATIBILITY ... not supported` and tag the health
label `[UNSUPPORTED - see logs]`. Ignore it: device selection (`get_device()`)
keys off `torch.cuda.is_available()` alone, so CUDA is still used. In practice
`/health` has reported `gpu_compatibility_warning: null` on this box anyway.

## Three upstream build bugs we work around (at pin f2cf2a7)

All patched in `deploy.ps1` / `Dockerfile.cuda`, not upstream:

1. **`.dockerignore` excludes `scripts/`** but the Dockerfile `COPY`s
   `scripts/rocm-entrypoint.sh` — so the stock image fails to build for anyone.
   We inline the entrypoint (a one-line `gosu` drop; the ROCm device-group loop
   is a no-op on NVIDIA).
2. **CRLF checkout.** This host has `core.autocrlf=true`; upstream's
   `package.json` trailing-comma `sed` fix can't match `,\r\n`, killing the
   frontend build. `deploy.ps1` forces an LF checkout of the clone.
3. **`/transcribe` is broken for every Whisper size.**
   `backends/pytorch_backend.py:298-301` calls
   `WhisperForConditionalGeneration.from_pretrained(model_name)` and then
   `.to(self.device)`. Under transformers 4.57 + accelerate, `from_pretrained`
   materializes weights lazily on the **meta** device, and a plain `.to()`
   cannot move meta tensors. Loading raises *"Cannot copy out of meta tensor;
   no data!"*; if a half-loaded model is cached, later calls raise *"Tensor on
   device meta is not on the expected device cuda:0!"* — both as HTTP 500.
   `Dockerfile.cuda` seds in `low_cpu_mem_usage=False`, which is what the
   following `.to(device)` already assumes. Guarded by a `grep -q` so the build
   fails loudly if upstream reformats that call.

## Files

| File | Purpose |
|------|---------|
| `Dockerfile.cuda` | 3-stage build with the added `cuda` variant + torch pin + build-time assert |
| `docker-compose.cuda.yml` | NVIDIA overlay — GPU reservation, fp32 env, LAN port bind |
| `deploy.ps1` | Clone-at-pin → LF-normalize → stage Dockerfile → build → health + GPU verify |
| `ha-config/rest_command.voicebox.yaml` | `rest_command.voicebox_generate` + `voicebox_status` (paste into live HA) |
| `ha-config/input_boolean.voicebox.yaml` | `input_boolean.use_voicebox_jarvis` A/B toggle |
| `upstream/` | Shallow clone at the pinned commit (gitignored, created by deploy.ps1) |

## Deploy / rebuild

```powershell
pwsh -File services/voicebox/deploy.ps1
```

Locates `docker.exe`, puts `docker-credential-desktop` + `git.exe` on PATH
(same host quirks as `services/ha-task-server`), refreshes the clone to the
pinned commit with LF endings, builds the CUDA image, waits for health, and
verifies torch sees the 1080 Ti inside the container. `-SkipPull` builds the
on-disk clone as-is; `-NoVerify` skips the GPU/API probe.

With `restart: unless-stopped`, the container auto-starts when Docker Desktop
launches. **This PC must be awake for JARVIS to speak** — see Availability below.

## Availability — the host gate

Unlike BlueTTS (Proxmox LXC 100, always up), Voicebox dies with this workstation.
HA therefore gates every call on the PC being powered on, using the HASS.Agent
sensor **`sensor.officews_audio_default_device_state`**, which tracks this box
cleanly: `ACTIVE` while it's on, `unavailable` while it's off.

Two layers, both required:

1. **`script.smart_announcement_universal_notifier`** — the JARVIS `choose`
   branch requires `is_state('sensor.officews_audio_default_device_state',
   'ACTIVE')`. This is the one that matters: when false the `choose` falls to its
   `default:`, which sends `universal_notifier.send` with **`all_targets`**
   (voice + mobile + Telegram), so the announcement still lands, immediately.
2. **`script.voicebox_announce`** — a `not`/`state` guard as the first step,
   logging and stopping if the host is off. This only protects *direct* callers
   (dashboard button, dev tools). It is **not** a substitute for layer 1: the
   notifier calls this script with `continue_on_error: true` and never re-checks
   the result, so aborting here alone would silently drop the voice announcement.

The check is deliberately `is_state(..., 'ACTIVE')` rather than
`!= 'unavailable'` so it fails closed — any unexpected state (`unknown`, or a
Windows MMDevice value like `DISABLED`/`NOTPRESENT`) skips JARVIS and uses
Google TTS. Worst case is a missed JARVIS voice, never a missed announcement.

Measured: JARVIS path ~14 s (synthesis + poll); gated fallback ~0.6 s.

⚠️ `sensor.officews_audio_default_device_state` is **also** consumed by
`automation.office_light_activation` and `script.office_turn_on_2` — don't force
its state for testing, you'll switch the office lights. Test the fallback by
toggling `input_boolean.use_voicebox_jarvis` off instead; it exercises the same
`default:` branch.

## API (verified against source, not the stale `docs/openapi.json`)

`GenerationRequest` @ `backend/models.py:79`. Key fields:

- `POST /generate` → `{profile_id, text, language, engine, ...}` →
  `{"id","audio_path","duration",...}` (JSON, not audio bytes). **Asynchronous** —
  returns immediately with an empty `audio_path`.
- `GET /history/{id}` → poll `status`: `generating | loading_model | completed |
  failed`. This is the polling endpoint the HA scripts use.
- `GET /audio/{id}` → the wav/mp3 bytes (persisted; no TTL, unlike BlueTTS)
- `engine` **must be `chatterbox`** for cloning — the API default is `qwen`,
  which ignores the cloned profile. Languages: `en he ar de fr es ... tr`.
- `GET /health`, `GET /profiles`, `GET /models/status`

## Hebrew: tested and rejected (2026-07-18)

We tried cloning a **Hebrew** family voice (Maayan) to carry Hebrew
announcements, from three home videos. **Result: unintelligible — Hebrew stays
on BlueTTS/Google.** No HA config was changed.

Tested **twice**, the second time seriously:

1. Auto-transcribed reference text → bad.
2. **Hand-corrected** Hebrew `reference_text`, 6 samples, profile built in the
   UI → still bad. Played through `music_assistant.play_announcement` on
   `media_player.office_speaker_2` and judged by ear: **"sounds like gibberish."**

So the failure is **not** just bad transcripts — correcting them improved the
metrics measurably (see below) without making the output usable. Chatterbox
multilingual simply does not do Hebrew well enough for announcements on this
setup. Don't retry this without a fundamentally different engine.

What we learned, so this isn't retried blind:

- **Source audio matters more than anything else.** Two of the three recordings
  (2014) had no usable speech at all — Whisper returned only `תודה רבה`, its
  classic hallucination on silence/noise. Only a 2020 cooking video had real
  speech, and its kitchen background noise still degraded everything downstream.
- **Whisper's Hebrew is weak on noisy home audio.** It garbled Maayan's *actual*
  words (`נעוקן`, `השערות`) and fell into repetition loops. Since Chatterbox
  aligns a clone against `reference_text`, wrong transcripts degrade the clone
  independently of synthesis quality — two stacked failure sources.
- **Objective check without ears:** synthesize a line, then feed the output back
  through `/transcribe` and compare. Round-tripping `הטמפרטורה בסלון היא 24 מעלות`
  returned `את מה? את מעלה שריש, עשרים בעיש, כמובן ומעלה` — the number
  hallucinated outright. Note this *overstates* the damage, since Whisper's own
  Hebrew is part of the loss; treat it as a smoke test, not a verdict.
- A longer input line rendered *shorter* (4.8 s) than a short one (5.8 s) —
  content was being dropped.

**Hand-corrected transcripts did help — just not enough.** Against the
auto-transcribed profile: content-dropping stopped (a long line no longer
rendered *shorter* than a short one), and word structure survived the round-trip
(`בוקר טוב … גשם … השרון … מטרייה` all recognizable, vs mush before). It was a
real improvement on a still-unusable baseline.

Two behaviours worth remembering if any cloned voice is used for announcements:

- **Digits break it.** `24 מעלות` produced rambling (9.8 s for a short sentence).
  Spelled out as `עשרים וארבע מעלות` it was pronounced correctly — the
  round-trip read it back *as* `24`. Any future TTS branch should convert
  numbers to words before synthesis.
- **Very short lines are the worst case, not the best.** `הכביסה מוכנה` (two
  words) took 5.6 s and came back as `אחבא מורום מה`. Chatterbox pads and
  rambles when given little text; full sentences do better than terse ones.

Also corrected: the missing `Voicebox TTS 17600` firewall rule turned out **not**
to be a blocker — HA reaches `192.168.68.246:17600` fine (verified by
`rest_command.voicebox_status` returning HTTP 200 from the Proxmox VM). Something
else already permits the port. Don't assume it's blocked; test it.

Hebrew alternatives that actually work: **BlueTTS/Google** (current path), or
`tts.google_ai_tts` (Gemini) as a no-GPU option.

## Firewall

HA runs on the Proxmox VM, so the container port must be reachable on the LAN.
One-time inbound rule (created by the deploy notes, needs admin):

```powershell
New-NetFirewallRule -DisplayName "Voicebox TTS 17600" -Direction Inbound `
  -Action Allow -Protocol TCP -LocalPort 17600 `
  -Profile Private,Domain -RemoteAddress 192.168.68.0/24
```

## Build a voice profile

Use `add-voice.ps1` rather than clicking through the UI. It cuts clips with
ffmpeg, transcribes them with Voicebox's own Whisper (`POST /transcribe`),
stops for you to check the transcripts, then creates the profile and uploads
the samples.

```powershell
# pass 1 — cut + transcribe into audition/<name>/clips/transcripts.json
pwsh -File services/voicebox/add-voice.ps1 -Name Maayan -Language he

# ...review clips/transcripts.json: fix reference_text, set "use": false on rejects...

# pass 2 — create the profile and upload the kept clips
pwsh -File services/voicebox/add-voice.ps1 -Name Maayan -Language he -Resume
```

Put source recordings (mp4/mov/wav/...) in `audition/<name lowercased>/`. That
tree is gitignored — **keep family recordings out of git**. Voicebox has no bind
mount for reference audio; samples only reach it over HTTP and live in the
`voicebox-data` volume under `/app/data/profiles/<profile_id>/`.

Useful flags: `-DryRun` (plan clips, touch nothing), `-Include '20200320*'`
(sample densely from one recording), `-ClipsPerFile`, `-ClipSeconds`,
`-NoNormalize`.

Notes worth knowing:
- **Video is not an accepted upload type** (`routes/profiles.py:161`), so audio
  is extracted to 24 kHz mono WAV — what the backend re-encodes to anyway.
- Clips must be **2-30 s** with **RMS ≥ 0.01 (-40 dBFS)**. Upstream's
  preprocessing only *attenuates* hot audio and never boosts quiet audio, so the
  script peak-normalizes to -1 dBFS by default. Home video often sits near
  -35 dBFS and would otherwise carry that level into the clone.
- `-WhisperModel` defaults to `turbo`. **`large` does not work** — whisper-large-v3
  is a sharded checkpoint and trips the meta-tensor bug above even after the fix.
- Whisper writes `use: false` automatically when it detects no speech. A repeated
  phrase or a bare `תודה רבה` / `Thank you` is Whisper hallucinating on silence —
  reject those clips.
- Reference samples should be **clean, music-free, single-speaker**. Film mixes
  are scored — dry lines only, or the clone inherits the soundtrack.
  Personal/home use; see upstream `RESPONSIBLE_USE.md`.

## Fish-sourced reference audio (2026-07-18)

The original JARVIS profile was cloned from **one** Iron Man scene clip
(`cand_07_t457.wav`, `sample_count: 1`) — film audio carrying score, SFX and
room tone, with a Whisper-guessed `reference_text`. Both inputs Chatterbox
aligns against were noisy, and that was the quality ceiling.

`fish-samples.ps1` replaces the source, not the engine. It renders authored
lines through a community JARVIS voice on **Fish Audio**, giving dry,
isolated, studio-clean speech — then hands the clips to `add-voice.ps1 -Resume`
unchanged. Two properties beat a film rip outright:

1. **No background.** Nothing in the clip but voice.
2. **`reference_text` is exact by construction.** We author the text, so there
   is no transcription step and no transcription error. Bad transcripts are what
   killed the Hebrew attempt above — that failure mode does not exist here.

```powershell
$env:FISH_API_KEY = '<key>'          # or gitignored services/voicebox/.env
pwsh -File services/voicebox/fish-samples.ps1 -BakeOff          # audition 3 voices
pwsh -File services/voicebox/fish-samples.ps1 -ModelId <winner> # pull the full set
pwsh -File services/voicebox/add-voice.ps1 -Name jarvis-fish -Language en -Resume
```

⛔ **Fish is not a runtime dependency.** It is used once, offline, to mint
reference audio. Nothing in the live announcement path calls it, and no home
state ever leaves the network. Free tier is personal-use only and JARVIS is a
copyrighted character voice — private home announcer only, don't publish.

**Results.** Voice `b841fc010afe43efa1b9fb702832988d` ("JARVIS 1") won the
bake-off. 8 lines pulled, all 7.4-11.0 s at -16 to -18 dBFS, all scoring **100%
word recall** on the transcribe-back check. 5 kept → profile
`477cb61b-e7c2-43c9-bda9-5ebaf149e68c`.

A/B against the movie clone on text neither was trained on:

| | duration | rate | recall |
|---|---|---|---|
| short, movie | 4.2 s | 2.4 w/s | **80%** — dropped "Sir" |
| short, fish | 3.6 s | 2.8 w/s | 100% |
| long, movie | 8.8 s | 2.3 w/s | 100% |
| long, fish | 5.3 s | 3.8 w/s | 100% |

Two things to know from that table:
- The movie clone **drops words** (it swallowed "Sir" entirely). The Fish clone
  did not, on either line.
- **Chatterbox inherits speaking rate from the reference audio.** Fish renders
  ~7 w/s, so the clone runs faster (3.8 w/s) than the movie clone's measured
  2.3 w/s. If it ever reads as rushed, re-mint the samples slower — Fish's
  `/v1/tts` takes a `prosody.speed` in 0.5-2.0; add it to the body in
  `Invoke-FishTts` and re-run. Judged acceptable on 2026-07-18.

Line selection matters more than clip count. See the header of
`jarvis-lines.txt`: aim for 8-15 s (**~55-90 words at Fish's pace, not the ~30
you would guess** — a first draft came back at only 4.6 s), calm and
declarative, domain-matched to real announcements. Keep 3-5; consistency beats
quantity.

## HA wiring

**Which clone speaks** is chosen by `input_select.jarvis_voice`
(`movie` | `fish`), read by `script.voicebox_announce`. An explicitly passed
`profile_id` still wins — the `| default(...)` only fires when it is unset — so
direct callers and dashboard buttons are unaffected. `input_boolean.use_voicebox_jarvis`
still gates JARVIS on/off; the select only picks the voice.

Paste `ha-config/*.yaml` into the live HA `configuration.yaml` (there is only
one top-level `rest_command:` / `input_boolean:` key each — merge, don't
duplicate; `bluetts_say` / `use_bluetts` already live there), reload, then the
`use_voicebox_jarvis` branch in `script.smart_announcement_universal_notifier`
routes English announcements through JARVIS. Mirrors the existing BlueTTS branch.

⛔ **The live scripts are the source of truth, not these snippets.** Both
`script.smart_announcement_universal_notifier` and `script.voicebox_announce` are
UI/storage scripts — pull them with `ha_config_get_script` and edit from that.
The snippets here are kept in sync as documentation, but have drifted before.

## Reach / limits

- **Kitchen + bathroom only.** JARVIS plays on Music Assistant speakers via
  `music_assistant.play_announcement` (ducks + resumes whatever was playing).
  The Echo fleet is driven by `notify.alexa_media`
  announce, which always uses Alexa's own voice and can't reliably play a URL —
  same ceiling the existing `room_bluetts_speaker_map` already hits.
- **English (JARVIS) only.** Hebrew stays on BlueTTS/Google — see below.
- **Fallback.** If this PC is off, the host gate above skips JARVIS up front and
  the notifier's `default:` branch delivers via `universal_notifier`
  (Google/Alexa) with no delay. If the PC is *on* but the container is down, the
  gate can't tell — synthesis fails, `voicebox_announce` logs a warning, and the
  voice announcement is lost for that call (mobile/Telegram still go out). A
  container-level health check would close that remaining gap.
  `tts.google_ai_tts` (Gemini) is also available as a no-GPU JARVIS-*style*
  voice if you ever retire this stack.
