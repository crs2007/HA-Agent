# Office Echo Show 5 — HA Control Panel (jailbroken)

Set up 2026-12-05. Follow-ups: board task **T344**.

## Hardware / OS
| Item | Value |
|---|---|
| Device | Amazon Echo Show 5 **2nd gen (2021), codename `cronos`, model C76N8S** |
| Stock firmware before unlock | Fire OS 6575.1 (NS65751/**8851**), LK `44072a3-20240709_162755` |
| Unlock | Rortiz2 `amonet-cronos-v2.0.2` (XDA thread 4772596) — bootloader unlocked + TWRP |
| OS | LineageOS 18.1 (Android 11) `18.1-20261101-UNOFFICIAL-cronos` (bengris32/R0rt1z2) |
| IP | 192.168.68.236 (Wi-Fi), screen 960×480 |
| WebView | 146 (fine; View Assist needs ≥ 87) |

**Alexa is gone.** All `media_player.sharon_s_echo_show_5_2nd_gen` / `*.office_office_echo*` entities are dead (cleanup in T344).

### Boot keys (after unlock)
- **Vol-Up** while powering on → TWRP
- **Vol-Down** while powering on → hacked fastboot
- **Mute + Vol-Down** with USB connected → USBDL (unbrick port; never flash LK/Preloader/TEE)
- The **mute button is also the power button** on this ROM, and it still toggles the **hardware mic cut**. If "Hey Jarvis" does nothing and VACA diagnostics show Mic Level 0, check `adb shell dumpsys audio | grep "mic mute"` — `FromSwitch=true` means the mic is hardware-muted; one press of the mute button fixes it (2026-12-05 root cause).
- Voice tuning set 2026-12-05: mic gain +6, wake sound "Ding", engine openwakeword, threshold 6. `switch.vaca_..._on_screen_diagnostics` shows live mic level + wake score.

### Backup / rollback
- Raw stock partition dump (sha256-verified): `E:\EchoShow\backup\stock-NS65751-8851\` (+ `SHA256SUMS.txt`). Contains device-unique keys (`persist`, `kb`, `dkb`) — **never commit or share**.
- Back to Fire OS: TWRP → wipe → install stock `update.bin` renamed `.zip` (see XDA OP), or `restore-stock-cronos.zip` in `E:\EchoShow\amonet\`.
- Tools on the PC: `C:\Tools\platform-tools` (adb/fastboot), `C:\Tools\scrcpy-win64-v5.0.1`. Windows needs the Google USB driver force-installed as "Android Bootloader Interface" for fastboot (`VID_0BB4&PID_0C01`).
- Windows gotchas: busybox `dd` in TWRP rejects `bs=1M` (use `bs=1048576`); Git Bash needs `MSYS_NO_PATHCONV=1` for `adb shell /dev/...` paths.
- ADB over Wi-Fi (`:5555`) is enabled by the ROM at boot but `ro.adb.secure=1` — every new host must be approved on-screen.

## HA side
| Piece | Entity / ID |
|---|---|
| VACA app 0.14.1 + VACA integration v0.14.1 (versions must match) | device **Office Echo Show** (area Office), entry `01M92VRXWB6DNC9T1NW5Y0Y6B5` |
| Satellite | `assist_satellite.vaca_amzn_echo_show_5_2nd_generation_d76e` |
| Media player (TTS/music) | `media_player.vaca_amzn_echo_show_5_2nd_generation_d76e_media_player` |
| Screen wake / refresh | `button.vaca_..._wake`, `button.vaca_..._refresh` |
| View Assist device sensor | `sensor.office_echo_show` (entry `01M92WX62EG6Z40H5Y066GJTAB`) |
| Assist pipeline | **Office Echo** `01m92vsh0h3ecw2x6debtq5phk` — he; STT `stt.google_ai_stt`; TTS `tts.google_ai_tts`; agent Gemini with prefer-local-intents |
| Wake word | **Hey Jarvis** (on-device OpenWakeWord) |
| HA login on device | non-admin user `office_echo` (local only) |
| Dashboard | `/dashboard-office-echo` — views `home` (RTL 3-col grid, kiosk_mode) and `doorbell` (live `camera.doorbell`, tap → home) |

- **Navigate the screen:** `view_assist.navigate` with `device: sensor.office_echo_show`, `path: /dashboard-office-echo/<view>`, `revert_timeout: <s>` (0 = stay). The View Assist frontend listener needs ~1 min after a browser reload before navigate works.
- After a reload/reboot the browser first lands on the `office_echo` user's default dashboard (Mushroom), then View Assist brings it to the Office dashboard.
- View Assist's own `home` option did **not** change `home_screen` (attribute stays `/view-assist/clock`); revert goes back to the previous view, which in practice is the Office dashboard.
- **BrowserMod was removed** 2026-12-05 (View Assist conflict). Its 3 dashboard uses were replaced natively (Mushroom doorbell snapshot → more-info `image.doorbell_person`; Calendar planner add-event button → `script.turn_on`).

## Automations touched (2026-12-05)
- `automation.doorbell_tv_popup` — both branches now wake the Echo and show `/dashboard-office-echo/doorbell` for 30s.
- Old-Echo references repointed/removed: `script.turn_off_office`, `automation.on_air_sign_automation`, `automation.candel_wait`, `script.play_jarvis` (DND → `sensor.office_echo_show` attr `do_not_disturb`), `script.birthday_greeting`, `script.smart_announcement_universal_notifier` (+debug copy), `script.announce_to_active_rooms_duplicate`, `script.targeted_announcement`, `script.debug_active_rooms_announcement`, Room Speakers group, `group.alexa_devices` (group.yaml), `notify.workingfromhome` (notify.yaml), Mushroom Office mini-media-player.
- **Decision (Sharon):** Office voice announcements use the **Nest `media_player.office_speaker` only** — the Echo is not an announcement target (avoids double audio).
- Assist fix: `sensor.office_broadlink_remote_temperature` (always 0.0) un-exposed from Assist; `sensor.awtrix_1f8230_temperature` got aliases `טמפרטורה במשרד` / `Office temperature`.
- Left on purpose (backups): `script.smart_announcement_universal_notifier_v131_backup`, disabled automation `1768136573654`.
