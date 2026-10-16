# voicebox-next — Hebrew/ivrit test instance (:17601)

Side-by-side deployment of the Voicebox **v0.5.1** snapshot at `E:\GitHub\voicebox`,
used to re-test Hebrew voice cloning without disturbing production.

Production (`voicebox`, `:17600`, built by [`../deploy.ps1`](../deploy.ps1) from a pinned
`f2cf2a7` clone) is **never modified** by anything in this directory. Different container
name, different port, different data volume; the only shared resource is the HuggingFace
model cache.

## What is actually being tested

The Hebrew delta in v0.5.1 is **STT-side, not TTS-side**. There is no new TTS engine and no
Hebrew phonemizer — `he` was already an accepted `language` value on the deployed build, and
Chatterbox Multilingual already handled it. What is new:

| Change | Where |
|---|---|
| ivrit.ai Whisper finetunes `ivrit-turbo` / `ivrit-large` | `backend/backends/__init__.py` |
| `resolve_whisper_language()` — forces `he` when language is unset, because the ivrit finetunes trade language detection for Hebrew accuracy | same |
| Long-form (>30 s) Whisper generation | `backend/requirements.txt` (`transformers>=4.39`), `pytorch_backend.py` |
| Reference-audio splitting, capture transcript editing | `routes/profiles.py`, `services/*`, `utils/audio.py` |

**Why that affects clone quality:** Chatterbox conditions on each sample's `reference_text`.
[`../add-voice.ps1`](../add-voice.ps1) produced that text via `/transcribe`, and generic Whisper
transcribed Hebrew badly — so Maayan's clone was conditioned on text that did not match her audio.
Fixing the text is the whole experiment.

**So deploying alone proves nothing.** Step 3 (re-transcription) is the actual test.

## Results (2026-07-19)

### ivrit-turbo beats stock Whisper for Hebrew — but loses to Maayan's existing text

Three-way comparison over Maayan's 6 samples (`retranscribe-report.ivrit-turbo.json`
vs `retranscribe-report.turbo.json`, both produced with `-WhatIf`):

| Sample | stock `turbo` | `ivrit-turbo` |
|---|---|---|
| 1 | `שתפתי` ✗ `מהדוחרים` ✗ `סקים` ✗ | `שטפתי` ✓ `מהדוקרים` ✓ `סכין` ✓ |
| 3 | `עכשיו…התנוך…של השחיר` ✗ | `אפשר…התנור…שלא ישחיר` ✓ |
| 5 | `מלאף גס` ✗ `פימין` ✗ `קריסטי` ✗ | `מלח גס` ✓ `טימין` ✓ `קריספי` ✓ |
| 6 | `20 נקות` ✗ `לפי הים` ✗ | `20 דקות` ✓ `לפי העין` ✓ |

**ivrit-turbo makes roughly 2–3× fewer word errors than stock Whisper and preserves
punctuation.** The Hebrew work in v0.5.1 is real and does what it claims.

**But both models lose clearly to the reference_text already on Maayan's profile**, which
is clean, correctly punctuated, hyphenated Hebrew (`לאט-לאט`, `טוב-טוב`, `הארטישוקים`,
`נחתוך`). That text is **not** machine output — compare it against what stock Whisper
actually produced during the original build, preserved in
`../audition/maayan/clips/transcripts.json`:

> `אני חזמת את הכל איילה שדיר פה` · `מהעלים הערם` · `שתפתי` (for `שטפתי`)

Maayan's profile was evidently built from different, longer samples with **hand-corrected**
text. Both ASR models also **truncate** samples 3 and 4, dropping the final sentence.

### ⛔ Do not run `retranscribe-hebrew.ps1` with `-Apply` against Maayan

It would overwrite hand-corrected text with strictly worse ASR output and **regress** the
clone. The script now dry-runs by default and requires `-Apply` to write. The value of ivrit
is for **new** voice creation, where it cuts the manual correction burden — not for redoing
an already-corrected profile.

### Hebrew TTS is non-deterministic on BOTH builds — this is the decisive result

Same profile, same sentence (`שלום שרון, הדלת של המוסך נשארה פתוחה כבר עשרים דקות.`),
same `engine=chatterbox`, repeated renders. Expected duration ≈ 5–6 s:

| Build | Durations (s) | Spread |
|---|---|---|
| old `:17600` | 14.84, 6.28, 6.80, 13.32 | 2.4× |
| new `:17601` | 1.66, 4.32, 14.40, 7.60 | **8.7×** |

A 1.66 s render means the announcement is simply **not delivered** — a functional failure,
not a quality preference.

**English control** (jarvis-fish, new build, `Sharon, the garage door has been left open for
twenty minutes.`): **3.52, 3.00, 3.20, 3.20 s — 1.17× spread.** Tight and correct.

So the instability is **Hebrew-specific**, not a regression in the new build and not a
general Chatterbox fault. The TTS generation path is in fact essentially unchanged between
the two versions — every backend diff is STT-side plus the new `split_reference_audio`
helper. The first 1.66 s reading looked like a new-build regression; repeating it showed it
was a draw from a distribution both builds share.

## Recommendation

1. **Hebrew stays on BlueTTS.** This independently re-confirms the 2026-07-18 rejection, now
   with numbers. No amount of reference-text improvement fixes an 8.7× duration spread.
2. **The new build is still worth adopting — for STT, not Hebrew TTS.** ivrit-turbo makes
   ~2–3× fewer Hebrew word errors than stock Whisper, which helps dictation/captures and
   cuts correction effort when building new voices.
3. **English JARVIS is unaffected** and stable on the new build.
4. Leave Maayan's hand-corrected `reference_text` alone.

## Run order

```powershell
pwsh -File services/voicebox/next/deploy-next.ps1         # 1. build + start :17601
pwsh -File services/voicebox/next/migrate-voices.ps1      # 2. copy Maayan/JARVIS/jarvis-fish
pwsh -File services/voicebox/next/retranscribe-hebrew.ps1 # 3. ivrit re-transcribe Maayan
pwsh -File services/voicebox/next/ab-hebrew.ps1           # 4. render old vs new for listening
```

Step 3 supports `-WhatIf` — transcribe and show the before/after diff without writing back.
Worth doing first.

## Driving it from Home Assistant

A parallel, non-production test harness lets you type text in HA and have the new
build speak it. Everything is additive and separate from production `:17600`:

| Piece | Where | Notes |
|---|---|---|
| `rest_command.voicebox_next_generate` / `_status` | live `configuration.yaml` | added after the prod pair; `rest_command.reload`ed |
| `input_text.voicebox_next_text` | HA helper | the phrase |
| `input_select.voicebox_next_voice` | HA helper | `JARVIS (en)` / `jarvis-fish (en)` / `Maayan (he)` |
| `script.voicebox_next_test` | live `scripts.yaml` | maps voice→new profile id, generate→poll→`play_announcement` on `:17601`; defaults to `media_player.office_speaker_2` |

### ⚠️ Firewall — required, one-time, needs elevation

HA (Proxmox VM 102) reaches this box over the LAN. Production `:17600` works **only**
because an explicit `Voicebox TTS 17600` inbound rule exists — the `Docker Desktop
Backend` app rule is scoped to a profile that does not cover the LAN, so **every**
published port needs its own rule. Verified 2026-07-21: with no `:17601` rule, HA's
`rest_command` to `:17601` fails with HTTP 500 and the request never reaches the
container (production `:17600`, identical call, succeeds).

**Fix:** double-click [`setup-firewall-next.cmd`](setup-firewall-next.cmd) (self-elevating,
UAC → Yes). Mirrors the existing `../setup-firewall.cmd` for the new port.

### Dashboard card (paste-in)

Edit dashboard → Add card → Manual → paste:

```yaml
type: vertical-stack
title: "Voicebox NEXT (:17601)"
cards:
  - type: entities
    entities:
      - entity: input_text.voicebox_next_text
        name: Text
      - entity: input_select.voicebox_next_voice
        name: Voice
  - type: button
    name: Speak on Office speaker
    icon: mdi:flask
    tap_action:
      action: perform-action
      perform_action: script.voicebox_next_test
```

The button calls the script with no args, so it reads the text box + voice picker.
For a different speaker, call `script.voicebox_next_test` with a `speakers:` field.

## Files

| File | Purpose |
|---|---|
| `Dockerfile.cuda` | CUDA build. Near-verbatim copy of [`../Dockerfile.cuda`](../Dockerfile.cuda) — the stock upstream `Dockerfile` is byte-identical between `f2cf2a7` and v0.5.1, so all four patches carry over. Keep the two in sync. |
| `docker-compose.next.yml` | Overlay: `container_name: voicebox-next`, port 17601, isolated data volume, NVIDIA runtime. |
| `deploy-next.ps1` | Build + start + verify. |
| `migrate-voices.ps1` | Export/import profiles from `:17600` → `:17601`. |
| `retranscribe-hebrew.ps1` | Re-transcribe a profile's samples with ivrit and update `reference_text`. |
| `ab-hebrew.ps1` | Render the same Hebrew line on both instances. |
| `voice-id-map.json` | *(generated)* old → new profile id mapping. |
| `retranscribe-report.json` | *(generated)* before/after transcript diff — the experiment's evidence. |
| `ab-output/` | *(generated)* rendered WAVs for listening. |

## Things that will bite you

- **cu126 is not optional.** The repo's own CUDA references (`justfile:50,98`,
  `backend/services/cuda.py:35`) all say **cu128, which has no sm_61 kernels**. On a 1080 Ti a
  cu128 wheel reports `torch.cuda.is_available() == True` and then dies at kernel launch with
  *"no kernel image is available for execution on the device"*. `deploy-next.ps1` runs an actual
  matmul on the GPU to catch this — `is_available()` alone does not.
- **The Whisper meta-tensor patch is load-bearing here.** `pytorch_backend.py:313` still calls
  `WhisperForConditionalGeneration.from_pretrained(model_name)` bare, which returns HTTP 500 for
  every Whisper size — including the ivrit models this deployment exists to test.
- **`engine` must be `chatterbox`.** The API default is `qwen`, which ignores the cloned profile
  and would silently render a generic voice, invalidating the A/B.
- **Import assigns new profile UUIDs.** HA's `script.voicebox_announce` hard-codes the old ones;
  see `voice-id-map.json` if this build is ever promoted.
- **VRAM.** 11 GB shared between both instances; Chatterbox alone is ~3.4 GB and ivrit adds more.
  Load models in one instance at a time. On OOM: `docker stop voicebox` while testing, restart after.
- **`E:\GitHub\voicebox` arrived as an archive with no git history.** It was `git init`ed and
  committed defensively, and pinned to LF (`core.autocrlf=false` + `.gitattributes`) because CRLF
  breaks the frontend `package.json` trailing-comma `sed` in the Docker build. There is no remote —
  uncommitted work there exists nowhere else.

## Teardown

```powershell
docker compose -p voicebox-next -f E:/GitHub/voicebox/docker-compose.yml `
  -f services/voicebox/next/docker-compose.next.yml down
docker volume rm voicebox-next_voicebox-data   # discards the migrated copies
```

Do **not** remove `upstream_huggingface-cache` — production shares it.
