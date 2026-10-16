# Office Voice Knob — Guition JC3636K718C

ESPHome config for the **Guition JC3636K718C** 1.8" round knob display in the Office,
built on [MichalZaniewicz/esphome-guition-jc3636k718c-va](https://github.com/MichalZaniewicz/esphome-guition-jc3636k718c-va).
Only `guition-va.yaml` is maintained here — the firmware core + screens are pulled from
GitHub at compile time.

## What it controls / shows (Office)

| Screen | Content |
|--------|---------|
| **Home / Clock** (Neon watchface) | Time, date, `weather.forecast_home`, room temp/humidity (AWTRIX), presence |
| **Control tiles** (swipe up) | 1) Office Light · 2) On Air sign · 3) Ceiling fan · 4) Night lamp |
| **Player** | `media_player.arylic_a30` — album art, transport, knob = volume |
| **Sensors** (knob cycles) | Temp · Humidity · Illuminance · Presence |
| **Games** | Cool Cars + Snake 360 (knob steers) |
| **Voice** | HA Assist pipeline, wake word **`hey_jarvis`** (avoids the Echo's "Alexa") |
| **Settings** (swipe down) | Display, watchface, LED ring, voice, system |

## Deploy (ESPHome Builder add-on)

1. **Add-on → New device** → name `guition-office-va` → **Edit YAML** → paste `guition-va.yaml`.
2. Copy **`partitions.csv`** into `/config/esphome/` (Samba `\\192.168.68.166\config\esphome\`
   or the File editor add-on) next to the generated YAML.
3. Ensure `/config/esphome/secrets.yaml` has `wifi_ssid` / `wifi_password` (see `secrets.example.yaml`).
4. **First flash (USB, mandatory):** plug the device into this PC, open the add-on in the
   browser, **Install → Plug into this computer** (Web Serial). The 16 MB partition table
   cannot be set over OTA.
5. **Adopt in HA:** the ESPHome integration auto-discovers it → Add → in the device page
   **assign an Assist pipeline** (STT/LLM/TTS) for voice.
6. **Later updates:** Install → **Wirelessly** (OTA). If remote packages get stale, use the
   add-on's **Clean Build Files** then re-install.

## Notes / to confirm

- ⚠️ `light.zigbee_on_air_sign_light` was **unavailable** at build time — power it / rejoin
  Zigbee before relying on the On Air tile.
- `room_temp_entity` uses the AWTRIX on-device sensor (reads ~37 °C, runs hot). Swap for a
  true room sensor if one is added.
- Two "Office Light" entities exist; the Shelly relay `..._switch_0` is the real ceiling
  light and is what tile 1 uses.
- Prefer `tuya_local` twins over cloud twins for any future switch tiles (e.g. floor fan).
- Board must be **K718** (ST77916), not W518.

## Verify (end-to-end)

- Swipe up → 4 tiles render; tap each and confirm the Office entity toggles in HA
  (and reverse: toggle in HA → tile color updates).
- Player: play on the Arylic A30+ → art/title/transport + knob volume.
- Voice: "Hey Jarvis, turn on the office light" → wake beep + LED ring + light on; confirm
  the Echo does **not** co-wake.
- Home + Sensors screens show live presence/temp/humidity.
