# Handoff — Office Knob look & feel redesign (K718-style options on the K518)

**Purpose:** context for a fresh Claude thread to redesign the UI/UX of Sharon's round knob
display so it offers K718-repo-style screens/options, adapted to her actual (different) board.
Design inspiration = https://github.com/MichalZaniewicz/esphome-guition-jc3636k718c-va
(that repo is for a *different* board — its code is NOT directly portable; emulate the look, not the YAML).

---

## 1. The hardware (read first — it constrains everything)

- Board: **Guition JC3636K518C-I-YR1** = a **Waveshare ESP32-S3-Knob-Touch-LCD-1.8 clone**.
  It is **NOT** the JC3636K718C the inspiration repo targets (different pinout entirely).
- **Dual-MCU board:**
  - **ESP32-S3** (8MB PSRAM, USB-Serial/JTAG) = display + touch + knob + mic. **This is what we flash with ESPHome.**
  - **ESP32-U4WDH** (4MB, classic BT; factory firmware `TAIJI_KNOB_32`) = **audio/speaker**, a separate chip on the same board.
- **Consequence:** there is **NO local audio/TTS from the S3**. A "music player" screen can show
  metadata + control an HA `media_player` (sound plays on the real speaker elsewhere), but the
  device itself can't be a voice assistant or play sound. Do not plan speaker/wake-word features.
- Display: 1.8" round **360×360, ST77916**, `invert_colors: true`. Touch **CST816**. Knob = rotary
  encoder. Backlight on GPIO47.
- **Pinout (validated):** display `mipi_spi` cs=14 rst=21; QSPI clk=13 data=[15,16,17,18];
  touch i2c sda=11 scl=12 int=9 rst=10; encoder pins A=8 B=7; backlight ledc GPIO47.
- **LED ring:** NOT present in the KrX3D config (only the monochromatic backlight). Before planning
  K718-style LED-ring reactions, verify the hardware has an addressable ring and find its pin in the
  schematic at `esphome/k518-krx3d-src/ESP32-S3-Knob-Touch-LCD-1.8-schematic/` or the Waveshare wiki.

## 2. Current firmware state (v4 "Neon Glass" — flashed OTA 2026-07-11, this is now the baseline)

- Config: **`e:\GitHub\HA_Agent\esphome\guition-office-knob\office-knob.yaml`**
- Uses **core ESPHome `mipi_spi`** with model **`JC3636W518V2`** (no external mipi_spi PR). External
  components: KrX3D repo for `rotary_encoder_custom`, **`github://RAR/esphome-drv2605`** for haptics.
- Device online as **`guition-office-knob` @ 192.168.68.21** / `guition-office-knob.local`, adopted in HA.
- **v4 design = "Neon Glass" full redesign** (decisions confirmed with Sharon):
  - **Architecture:** **5 real LVGL `pages:`** (`pg_home/media/sensors/weather/controls`) with
    **slide transitions** (`lvgl.page.next/previous` OVER_LEFT/RIGHT 250ms) over a **deep-blue→black
    vertical gradient** (`bg_grad_color/bg_grad_dir` — the old 66ms orbiting-blob interval is GONE).
    A persistent **`top_layer:`** carries title + 5 page-dots + presence glyph + a transient knob HUD.
    Each page `on_load:` sets `page_idx` + `update_overlay`.
  - **Contextual knob** — switched from absolute `on_value` to relative **`on_clockwise`/`on_anticlockwise`**
    → `knob_turn(dir)` script dispatches by `page_idx`: Home=brightness, Media=active-player volume,
    Sensors=cycle, Controls=move focus. Every turn fires `haptic_tick` + shows the transient HUD arc.
  - **MDI icons everywhere** (transport, tiles, weather, sensors) via a **locally-vendored** TTF
    `fonts/materialdesignicons-webfont.ttf` (three sizes: `font_icon_lg/md/xl`).
  - **Media = "Auto"** — follows whichever of Arylic/Echo/TV is `playing`/`paused` (`media_state` script
    sets global `active_mp`); album art via **`online_image`** (RGB565, resize 190×190, url swapped by
    `set_album` → `online_image.set_url` + `component.update`); rim **progress arc** interpolated in the
    1s interval; transport + volume routed to `active_mp` by templated `entity_id`. Kept the audio-receiver
    **power pill** (`rcv_on`, `turn_on/off_office_audio_reciver`).
  - **Controls** = 2×2 **round glass tiles** (fan/lightbulb/fan/tv-ambient icons) colored by live state.
  - **Screensaver** = `screentime` restart-script dims backlight to 2% after 45s; touch/knob wake it.
- **Verified after flash:** `esphome config` clean, compiled clean (~1419s full rebuild — new components
  invalidated the cache), OTA successful, **boots cleanly ("Boot seems successful; resetting boot loop
  counter")**, API back up, reconnected to HA. On-screen appearance + haptics NOT yet eyeballed by a human.
- **⚠️ Still to eyeball (ask Sharon / fresh boot log):** (1) does the i2c scan show **`0x5A`** = is the
  DRV2605 haptic motor actually present? (if not, the tick is a silent no-op — delete the `drv2605:` +
  `external_components` haptic entries). (2) album art renders for a playing Echo/Arylic (proxy image is
  JPEG; if a source returns PNG the download fails gracefully to the placeholder note — may need format
  tweak). (3) two-tone clock legibility, icon glyphs (no tofu), slide-anim smoothness, screensaver wake.
- **Glyph-coverage gotcha (bit us once, fixed):** a widget's `text_font` must contain **every** glyph it
  will ever show. `font_xl` had `glyphs: "0123456789:"` → the weather `°` rendered as a tofu box; and each
  icon font must list the icons used at THAT size (sensor icons live in `font_icon_md`/`_xl`, `volume-high`
  in `_md`). An explicit `glyphs:` list OVERRIDES the gfonts default set, so remember to re-add `°`/`%`.
- **ESPHome gotchas found THIS round (2026.6.4):** `${substitution}` inside a YAML **flow mapping** `{...}`
  must be **quoted** (`{ action: "${x}" }`) — `{`/`}` are flow indicators. `online_image` has **no**
  `.update` action → use `component.update: <id>`; `set_url` only stores the URL (call `component.update`
  after). LVGL page trigger is **`on_load`**, not `on_show`. Remote font URLs fail to cache-write on this
  Windows box (Defender locks the atomic tempfile) → **vendor fonts locally**. Prior-round gotchas still
  hold: YAML `bg_opa` is a **percentage**; gfonts lack `/` glyph.

### Prior baseline (v3 — superseded 2026-07-11)
- K718-style carousel: ONE LVGL page + animated gray-blob background (5 orbiting `obj` on a 66ms interval)
  behind 5 stacked `LV_OBJ_FLAG_HIDDEN` containers; text-only buttons; Arylic-only volume/media.

### Prior baseline (v2 — superseded)
- Two swipeable pages: Page 1 (clock + Ceiling Fan + Arylic ring), Page 2 (Night Lamp/Floor Fan/TV tiles).

## 3. Toolchain / how to build & flash (all set up already)

- ESPHome CLI: `e:\GitHub\HA_Agent\esphome\.venv\Scripts\esphome.exe`
- **Python 3.12 venv** at `esphome/.venv` — MUST be 3.12 (a 3.11 venv breaks the build:
  PlatformIO's penv is 3.12 and littlefs's `lfs.cp312` .pyd can't load in 3.11 → "cannot import name 'lfs'").
- Must put **`C:\Program Files\Git\cmd` on PATH** before running esphome (it shells to git for packages).
- **Updates are OTA now (no cable):** `esphome run office-knob.yaml --device guition-office-knob.local`
  (run from the `guition-office-knob` folder, with git on PATH). Validate first: `esphome config office-knob.yaml`.
- Secrets (gitignored): `esphome/guition-office-knob/secrets.yaml` holds `wifi_ssid`, `wifi_password`, `api_key`.
- **First-flash gotcha (only if re-flashing bare metal):** the S3 is reached over USB by using a
  **USB-A-to-C cable and flipping the C connector orientation** (C-to-C is unreliable), plus holding
  **BOOT** while plugging. The other orientation reaches the U4WDH (a CH340 COM port). OTA avoids all this.

## 4. Reference configs (already cloned / known-good for THIS board)

- **KrX3D/WaveShare-Knob-Esp32S3** — cloned at `esphome/k518-krx3d-src/`. Names Sharon's exact board.
  Its `example/esphome/SmartKnob/` packages are a goldmine to lift patterns from:
  - `waveshare.yaml` — display/touch/spi/i2c/backlight + screensaver (LVGL "snow" on backlight-off).
  - `mediaplayer.yaml` — **full media player**: HA sensors for title/artist/album/volume/position,
    album art via `online_image`, transport + seek (knob), volume arc. Great basis for a Player screen.
  - `lvgl.yaml` — fonts, battery arc. `adc_battery.yaml` — battery %. `drv2605.yaml` — **haptic motor**
    (tactile feedback on knob turns). `sd_card.yaml` — SD. `audio.yaml` — experimental.
  - `components/rotary_encoder_custom/` — the knob component (polling, min/max, on_clockwise/anticlockwise).
- **nkinnan/Waveshare-ESP32-S3-Knob-Touch-LCD-1.8_and_Guition-K5-Knob-Series-JC3636K518** — flashing
  docs, schematic links, the "flip A-to-C cable" method.
- **MichalZaniewicz/esphome-guition-jc3636k718c-va** — DESIGN INSPIRATION ONLY (different board).

## 5. K718 feature/look catalog to emulate — feasibility on the K518

| K718 feature | Emulate on K518? | Notes |
|---|---|---|
| Horizontal **carousel** of screens | ✅ Yes | LVGL pages + swipe (v2 already does 2 pages). |
| **Watchfaces** (Classic / **Neon** big two-tone digits+rings / Minecraft) | ✅ Yes | Pure LVGL layout styling. Neon is a great default look. |
| **Control tiles** (swipe up) + **Settings** (swipe down) | ✅ Yes | v2 has a controls page; can add gesture-based up/down. |
| **Media player** (album art, title/artist, transport, progress, volume) | ✅ Yes | Reuse KrX3D `mediaplayer.yaml`; knob=volume/seek. Sound is on the real speaker, not the device. |
| **Timer** (knob-set, depleting ring, alarm) | ✅ Yes (visual) | LVGL + interval; "alarm" can be an HA notify (no local speaker). |
| **Weather** (7-day radial dial, icons) | ✅ Yes | HA weather sensors (`weather.forecast_home`) + LVGL arc. |
| **Sensors** screen (1–6 entities, knob cycles) | ✅ Yes | HA sensors + knob. |
| **LED ring reactions** (listen/think/speak/volume/timer/alarm) | ⚠️ Verify HW | KrX3D config has no ring; confirm ring exists + pin first. |
| **Games** (Snake / Cars / Space / Knobuss) | 🧪 Port individually | K718 game code is bespoke LVGL+lambda, ~51KB each, tied to that repo's framework + a different knob input. Port one at a time (Snake first). Exploratory. |
| **Voice assistant / wake word / local sound** | ❌ No | Speaker is on the U4WDH, not the S3. |
| **Haptic feedback** on knob | ✅ Bonus | KrX3D `drv2605.yaml` (if the DRV2605 motor is present). |

## 6. Office entities (verified live in HA) to wire into screens

- **Lights:** Office Light `light.shellyplus1pm_a0a3b3de0830_switch_0` (⚠️ a safety automation forces it ON —
  don't put a plain toggle on it), Night Lamp `light.zigbee_night_lamp`, On Air sign
  `light.zigbee_on_air_sign_light` (often `unavailable`), TV Backlight `light.zigbee_office_tv_outlet_l2`.
- **Fans:** Ceiling `fan.ceiling_fan_light`, Floor `switch.local_office_floor_fan_plug` (prefer tuya_local twins).
- **Media:** Arylic `media_player.arylic_a30` (often `unavailable`), Office Echo
  `media_player.sharon_s_echo_show_5_2nd_gen`, Office TV `media_player.office_tv_3`.
- **Sensors:** temp `sensor.awtrix_1f8230_temperature` (reads a bit high), humidity
  `sensor.awtrix_1f8230_humidity`, illuminance `sensor.zigbee_presence_sensor_office_illuminance`,
  presence `binary_sensor.zigbee_presence_sensor_office_presence`.
- **Weather:** `weather.forecast_home`. Location: Hod HaSharon (~32.15, 34.89), TZ Asia/Jerusalem.
- **Booleans:** `input_boolean.toogle_workingfromhome`, `input_boolean.toggle_holdoffice`.

## 7. Suggested v3 design (a K718-style carousel for the Office)

Screens, left→right, swipe to move; tap/knob to act:
1. **Home / Clock** — Neon-style big digits, date, room temp/humidity, presence dot.
2. **Media** — Arylic (or Echo): album art + title/artist + transport, knob = volume.
3. **Sensors** — knob cycles temp / humidity / illuminance / presence, shown big.
4. **Weather** — radial 7-day dial from `weather.forecast_home`.
5. **Controls** — the current v2 tiles page (lights/fans), maybe paginated for more devices.
6. **(later)** Timer; **(later, exploratory)** Snake game.
Optional: haptic tick on knob turns; screensaver dim; a Settings page (brightness, active watchface).

## 8. Coding conventions & guardrails (project)

- This lives in the BMAD HA-Agent repo (`e:\GitHub\HA_Agent`). Commit prefix for these files: `[agents]` or a
  new device area; **never commit `secrets.yaml`** (already gitignored). No HA dashboard/config edits needed
  for device work. Validate (`esphome config`) before every compile; build+flash is OTA.
- Keep LVGL performance in mind (round 360×360 QSPI is not fast): prefer a smaller draw buffer in fast RAM,
  avoid heavy full-screen redraws/animations, `logger: level: INFO`.
- Memory: see `reference_guition_office_knob.md` in the agent memory for the condensed version of all this.
