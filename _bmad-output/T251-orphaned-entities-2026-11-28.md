# T251 - HA Housekeeper orphaned entities: removal proposal

Date: 2026-11-28. Status: SAFE groups S1-S9 executed 2026-11-29 (see "Execution results" at the end); KEEP and UNSURE untouched. The sections up to there describe the state before removal.
Source: `ha_housekeeper/inventory` snapshot scanned 2026-11-28T17:42Z (Housekeeper 2.4.0, HA 2026.11.3).

## Summary

106 orphaned findings (rule `entity.not_provided`). The task title says 105; the set changes between scans.

| Class | Count | Meaning |
|---|---|---|
| SAFE to remove | 53 | No reference found, and replaced, source gone, or no longer provided by a working integration |
| KEEP | 40 | Offline or intermittent hardware, or referenced by live config |
| UNSURE | 13 | No reference found; needs Sharon's knowledge |

| Group | Class | Count |
|---|---|---|
| S1 alexa_media: next alarm/timer/reminder | SAFE | 18 |
| S2 energy: cost sensors | SAFE | 8 |
| S3 homeassistant: scenes | SAFE | 8 |
| S4 mqtt (Zigbee2MQTT / Govee2MQTT) | SAFE | 6 |
| S5 reolink: volume | SAFE | 2 |
| S6 frigate: face sensors | SAFE | 2 |
| S7 proxmoxve_custom: node power buttons | SAFE | 3 |
| S8 music_assistant: auto-named player ma_3j3424m2d9 | SAFE | 2 |
| S9 single leftovers (google, watchman, template, wiim) | SAFE | 4 |
| K1 alexa_devices: drop-in / announcements / communications | KEEP | 20 |
| K2 matter: Govee Office TV LED (H6099) | KEEP | 10 |
| K3 music_assistant / spotcast: players of offline hardware | KEEP | 7 |
| K4 referenced by live config | KEEP | 3 |
| U1 alexa_media: Office Echo display controls | UNSURE | 3 |
| U2 music_assistant: Cast dashboard players _3 | UNSURE | 3 |
| U3 cast: undiscovered Chromecasts | UNSURE | 4 |
| U4 slimproto: piCorePlayer | UNSURE | 1 |
| U5 ibeacon: Nuki | UNSURE | 2 |

## Approval needed

1. Remove the SAFE groups S1-S9 (53 entities): all, or by group.
2. S2, S4 and sensor.watchman_missing_services in S9: accept that long-term statistics stay behind and may raise "orphaned statistics" repairs (purging statistics is a separate, irreversible decision).
3. S3: confirm the 8 old scenes are not wanted.
4. U1-U5: yes or no per group.
5. K2 and K4: repair or retire (T078, T103; the oref end-time card needs a dashboard edit).

## Overlap with the weekly sweep

No board or archive task found with a `hk:orphan*` dedup key. The sweep prompt only maps the classes problem, broken_reference and unused, so the `orphaned` class appears not to be covered (inference from the prompt and the board). Related tasks: T057 (Echo Dot), T078 (H6099), T103 (processor temperature), T110 / T159 (Arylic), T130 (Office TV), T131 (SoundSystem_E6D1), T250 (orphaned statistics).

## Reference check

- Searched 424 live files (read only) for each entity_id and its registry id: YAML, Jinja, Python, JS and JSON on the config share (including scripts, AppDaemon, blueprints, www and Zigbee2MQTT folders), plus .storage dashboards, config entries (UI helpers and groups), energy, exposed entities, persons, Alarmo, Assist pipelines and input helpers.
- Not searched: custom_components, media and backup files, other add-on data, external clients. A search of this repo's services, hermes, esphome and tools folders for the referenced ids and some safe ones, and of the CYD firmware folder for the main referenced ids, found nothing.
- Entity ids built dynamically in templates would not be detected.
- "Exposed to Assist" is set on several entities (scenes, media players); not counted as a reference.

References found (all in KEEP):

| Entity | File: line numbers (as of today) |
|---|---|
| sensor.system_monitor_processor_temperature | automations.yaml: 7933, 8017, 9672, 9677; command_line.yaml: 4; lovelace.dashboard_kiosk: 522, 525 |
| light.h6099 | automations.yaml: 10851; scripts.yaml: 3336, 3361, 7378; core.config_entries: 49; lovelace.dashboard_mushroom: 7120 |
| sensor.oref_alert_end_time | lovelace.dashboard_mushroom: 11301, 11374, 11377 |
| media_player.office_tv | lovelace.dashboard_mushroom: 7422 |

For light.h6099 the config-entry hit is the "All Lights" group. The command_line.yaml hit for processor_temperature is a comment. The automation using H6099 also has a device action that points to it by registry id.

## Risks

- "Since" is Housekeeper's own observation date (earliest 10-13), not necessarily when the entity died. The recorder keeps 5 days, so "no real state" covers that window only.
- The list changes between restarts. Re-pull it just before removal and remove only ids that are both approved here and still orphaned.
- Registry removal drops customisations (name, area, labels, Assist exposure).
- Take a full backup first. Remove per entity with `ha_remove_entity`; do not remove devices or config entries. Never use Housekeeper plan_*, ignore or mark_* commands.
- Verify afterwards: re-run the collector and confirm the orphaned count drops by the number removed.
- 12 of the 106 have long-term statistics (column below).

## Full classified list

### SAFE (53)

#### S1 alexa_media: next alarm/timer/reminder (18)

Old unique_id format (`..._Next alarm`). The integration now uses `..._next Alarm`, registered as separate entities (checked on four Echos; same naming pattern for the rest).

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| sensor.office_echo_next_alarm | alexa_media | 2026-10-13 | no | no |
| sensor.office_echo_next_timer | alexa_media | 2026-10-13 | no | no |
| sensor.office_echo_next_reminder | alexa_media | 2026-10-13 | no | no |
| sensor.living_room_echo_next_alarm_2 | alexa_media | 2026-10-13 | no | no |
| sensor.living_room_echo_next_timer_2 | alexa_media | 2026-10-13 | no | no |
| sensor.living_room_echo_next_reminder_2 | alexa_media | 2026-10-13 | no | no |
| sensor.echo_dot_next_alarm | alexa_media | 2026-10-13 | no | no |
| sensor.echo_dot_next_timer | alexa_media | 2026-10-13 | no | no |
| sensor.echo_dot_next_reminder | alexa_media | 2026-10-13 | no | no |
| sensor.hallway_echo_dot_next_alarm_2 | alexa_media | 2026-10-13 | no | no |
| sensor.hallway_echo_dot_next_timer_2 | alexa_media | 2026-10-13 | no | no |
| sensor.hallway_echo_dot_next_reminder_2 | alexa_media | 2026-10-13 | no | no |
| sensor.ofri_echo_dot_next_alarm_2 | alexa_media | 2026-10-13 | no | no |
| sensor.ofri_echo_dot_next_timer_2 | alexa_media | 2026-10-13 | no | no |
| sensor.ofri_echo_dot_next_reminder_2 | alexa_media | 2026-10-13 | no | no |
| sensor.balcony_echo_dot_next_alarm_2 | alexa_media | 2026-10-13 | no | no |
| sensor.balcony_echo_dot_next_timer_2 | alexa_media | 2026-10-13 | no | no |
| sensor.balcony_echo_dot_next_reminder_2 | alexa_media | 2026-10-13 | no | no |

#### S2 energy: cost sensors (8)

Duplicates or leftovers: either an active `_cost` twin exists for the same source, or the source sensor was not found. Not referenced by Energy preferences. See statistics risk.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| sensor.zigbee_kitchen_circuit_breaker_energy_cost_2 | energy | 2026-10-13 | yes | no |
| sensor.zigbee_tools_circuit_breaker_energy_cost_2 | energy | 2026-10-23 | yes | no |
| sensor.bathroom_light_switch_0_energy_cost | energy | 2026-10-13 | yes | no |
| sensor.zigbee_place_holder_energy_cost | energy | 2026-10-13 | yes | no |
| sensor.zigbee_place_holder_energy_cost_2 | energy | 2026-11-28 | yes | no |
| sensor.bedroom_roller_cover_0_energy_cost_2 | energy | 2026-10-13 | yes | no |
| sensor.bathroom_light_switch_0_energy_cost_2 | energy | 2026-11-25 | yes | no |
| sensor.zigbee_office_outlet_energy_cost_2 | energy | 2026-11-23 | yes | no |

#### S3 homeassistant: scenes (8)

Definitions are no longer in scenes.yaml (it defines one other scene only).

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| scene.i_am_leaving | homeassistant | 2026-10-13 | no | no |
| scene.test_scene | homeassistant | 2026-10-13 | no | no |
| scene.ha_night_light | homeassistant | 2026-10-13 | no | no |
| scene.i_am_home | homeassistant | 2026-10-13 | no | no |
| scene.scene_boiler | homeassistant | 2026-10-13 | no | no |
| scene.night_light_scene | homeassistant | 2026-10-13 | no | no |
| scene.closet_light | homeassistant | 2026-10-13 | no | no |
| scene.ofri_night_light_scene | homeassistant | 2026-10-13 | no | no |

#### S4 mqtt (Zigbee2MQTT / Govee2MQTT) (6)

Device or bridge is alive but no longer provides these. Interval, outage memory and indicator mode exist as number/select entities; place-holder current/voltage and the Govee one-click scene are gone.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| sensor.0xa4c13813c133cb32_illuminance_interval | mqtt | 2026-10-13 | no | no |
| sensor.0x70b3d52b60046838_power_outage_memory | mqtt | 2026-10-13 | no | no |
| sensor.0x70b3d52b60046838_indicator_mode | mqtt | 2026-10-26 | no | no |
| sensor.zigbee_place_holder_current | mqtt | 2026-10-13 | yes | no |
| sensor.zigbee_place_holder_voltage | mqtt | 2026-10-13 | no | no |
| scene.govee_to_mqtt_one_click_default_video_sync_on | mqtt | 2026-10-13 | no | no |

#### S5 reolink: volume (2)

Both cameras are online with their other entities; volume is no longer provided.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| number.main_cam_volume | reolink | 2026-10-13 | no | no |
| number.living_room_cam_volume | reolink | 2026-10-13 | no | no |

#### S6 frigate: face sensors (2)

Other face sensors are live, including general_frigate_cleaning_guy_last_camera and general_frigate_hagar_sides_last_camera.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| sensor.frigate_cleaning_guy_last_camera | frigate | 2026-10-13 | no | no |
| sensor.frigate_hagar_last_camera | frigate | 2026-10-13 | no | no |

#### S7 proxmoxve_custom: node power buttons (3)

Node is online and Start all / Stop all exist. button.py gates buttons on API token privileges, so the likely cause is a missing privilege (inference). They return if it is granted.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| button.node_home_lab_shutdown | proxmoxve_custom | 2026-10-13 | no | no |
| button.node_home_lab_reboot | proxmoxve_custom | 2026-10-13 | no | no |
| button.node_home_lab_wake_on_lan | proxmoxve_custom | 2026-10-13 | no | no |

#### S8 music_assistant: auto-named player ma_3j3424m2d9 (2)

No live entity on its device and no real state in the recorder window.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| button.ma_3j3424m2d9_favorite_current_song | music_assistant | 2026-10-13 | no | no |
| media_player.ma_3j3424m2d9 | music_assistant | 2026-10-13 | no | no |

#### S9 single leftovers (google, watchman, template, wiim) (4)

calendar.birthdays_2 is live; Watchman provides missing_actions; no template definition for zigbee_unavailable_devices found in YAML; the WiiM device has a newer, playing media_player.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| calendar.birthdays | google | 2026-10-13 | no | no |
| sensor.watchman_missing_services | watchman | 2026-10-13 | yes | no |
| sensor.zigbee_unavailable_devices | template | 2026-10-13 | no | no |
| media_player.wiim_amp_ultra_e638_4 | wiim | 2026-10-17 | no | no |

### KEEP (40)

#### K1 alexa_devices: drop-in / announcements / communications (20)

Intermittent: the Living Room, Balcony and Office ones had real states on 11-24 or 11-27, so removal is likely to be undone. The others (Hallway, Ofri, Echo Dot, WiiM) had none in the recorder window; same behaviour assumed. Echo Dot is offline (T057).

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| select.general_echo_dot_drop_in | alexa_devices | 2026-10-13 | no | no |
| select.living_room_living_room_echo_drop_in | alexa_devices | 2026-11-24 | no | no |
| switch.general_echo_dot_announcements | alexa_devices | 2026-10-13 | no | no |
| switch.living_room_living_room_echo_announcements | alexa_devices | 2026-11-24 | no | no |
| switch.general_echo_dot_communications | alexa_devices | 2026-10-13 | no | no |
| switch.living_room_living_room_echo_communications | alexa_devices | 2026-11-24 | no | no |
| select.office_office_echo_drop_in | alexa_devices | 2026-11-28 | no | no |
| select.outdoor_balcony_echo_dot_drop_in | alexa_devices | 2026-11-24 | no | no |
| select.ofri_ofri_echo_dot_drop_in | alexa_devices | 2026-11-13 | no | no |
| switch.office_office_echo_announcements | alexa_devices | 2026-11-28 | no | no |
| switch.outdoor_balcony_echo_dot_announcements | alexa_devices | 2026-11-24 | no | no |
| switch.ofri_ofri_echo_dot_announcements | alexa_devices | 2026-11-13 | no | no |
| switch.office_office_echo_communications | alexa_devices | 2026-11-28 | no | no |
| switch.outdoor_balcony_echo_dot_communications | alexa_devices | 2026-11-24 | no | no |
| switch.ofri_ofri_echo_dot_communications | alexa_devices | 2026-11-13 | no | no |
| select.hallway_hallway_echo_dot_drop_in | alexa_devices | 2026-11-18 | no | no |
| switch.hallway_hallway_echo_dot_announcements | alexa_devices | 2026-11-18 | no | no |
| switch.hallway_hallway_echo_dot_communications | alexa_devices | 2026-11-18 | no | no |
| switch.sharon_s_wiim_amp_ultra_announcements | alexa_devices | 2026-11-13 | no | no |
| switch.sharon_s_wiim_amp_ultra_communications | alexa_devices | 2026-11-13 | no | no |

#### K2 matter: Govee Office TV LED (H6099) (10)

The whole Matter device is not provided. light.h6099 is used by an automation, scripts, the All Lights group and a dashboard (T078). Repair or re-commission, or retire it and clean the references first.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| update.h6099_firmware | matter | 2026-10-13 | no | no |
| button.h6099_identify | matter | 2026-10-13 | no | no |
| light.h6099 | matter | 2026-10-13 | no | yes |
| number.h6099_on_level | matter | 2026-10-13 | no | no |
| number.h6099_on_transition_time | matter | 2026-10-13 | no | no |
| number.h6099_off_transition_time | matter | 2026-10-13 | no | no |
| number.h6099_on_off_transition_time | matter | 2026-10-13 | no | no |
| select.h6099_mode | matter | 2026-10-13 | no | no |
| select.h6099_power_on_behavior_on_startup | matter | 2026-10-13 | no | no |
| number.govee_office_tv_led_power_on_level | matter | 2026-10-13 | no | no |

#### K3 music_assistant / spotcast: players of offline hardware (7)

Shadow players of hardware that is currently offline (Office TV T130, SoundSystem_E6D1 T131, Arylic A30 T110). The Arylic ones had real states on 11-26.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| button.office_tv_favorite_current_song | music_assistant | 2026-10-13 | no | no |
| media_player.office_tv_4 | music_assistant | 2026-10-13 | no | no |
| button.arylic_a30_favorite_current_song_2 | music_assistant | 2026-11-26 | no | no |
| media_player.arylic_a30_3 | music_assistant | 2026-11-26 | no | no |
| button.soundsystem_e6d1_favorite_current_song | music_assistant | 2026-10-16 | no | no |
| media_player.soundsystem_e6d1 | music_assistant | 2026-10-16 | no | no |
| media_player.arylic_a30_31jxn4bkubxsjo7st7fpoyyaoxbm_spotcast | spotcast | 2026-11-26 | no | no |

#### K4 referenced by live config (3)

office_tv: TV offline, keep. processor_temperature: not provided on the VM (T103). oref_alert_end_time: no match for it in the installed integration's sensor.py. The last two can be removed once references are cleaned.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| sensor.system_monitor_processor_temperature | systemmonitor | 2026-10-13 | yes | yes |
| sensor.oref_alert_end_time | oref_alert | 2026-10-13 | no | yes |
| media_player.office_tv | cast | 2026-10-13 | no | yes |

### UNSURE (13)

#### U1 alexa_media: Office Echo display controls (3)

Created 11-08; the same controls are live for the Ofri Echo. May be provided conditionally by the Amazon API.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| switch.office_office_echo_display | alexa_media | 2026-11-08 | no | no |
| switch.office_office_echo_adaptive_brightness | alexa_media | 2026-11-08 | no | no |
| number.office_office_echo_display_brightness | alexa_media | 2026-11-08 | no | no |

#### U2 music_assistant: Cast dashboard players _3 (3)

Players with a `dashboard:chromecast` unique_id created in November; balcony had a real state on 11-23. Probably ephemeral; the _2 players and cast speakers are live.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| media_player.balcony_speaker_3 | music_assistant | 2026-11-28 | no | no |
| media_player.ofri_speaker_3 | music_assistant | 2026-11-13 | no | no |
| media_player.lenny_speaker_3 | music_assistant | 2026-11-20 | no | no |

#### U3 cast: undiscovered Chromecasts (4)

Cast entities are not provided until the device is discovered again. Likely stale (no references; media_player.bedroom_tv_khdr_shynh may have replaced khdr_shynh), not proven.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| media_player.khdr_shynh | cast | 2026-10-13 | no | no |
| media_player.chromecast6142 | cast | 2026-10-13 | no | no |
| media_player.office_tv_2 | cast | 2026-10-13 | no | no |
| media_player.chromecast1976 | cast | 2026-10-13 | no | no |

#### U4 slimproto: piCorePlayer (1)

Only entity of its device; confirm the player is retired.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| media_player.picoreplayer | slimproto | 2026-10-13 | no | no |

#### U5 ibeacon: Nuki (2)

Provided only while the beacon is heard. lock.front_door (MQTT) works. Confirm the iBeacon is not wanted; the distance sensor has statistics.

| Entity | Platform | Since | Statistics | Referenced |
|---|---|---|---|---|
| device_tracker.nuki_3fc5c96c | ibeacon | 2026-10-13 | no | no |
| sensor.nuki_3fc5c96c_estimated_distance | ibeacon | 2026-10-13 | yes | no |

## Execution 2026-11-29: scene records taken before removal

Full definitions were NOT retrievable: the ids are absent from live scenes.yaml (file last modified 2026-03-30), the Gitea config snapshot history of scenes.yaml, and the repo inventory copy of scenes.yaml. Older HA backups were not opened. Member entities and states are unknown. Only registry metadata survives:

| Entity | Scene id (unique_id) | Name | Icon | Registry entry created | Area |
|---|---|---|---|---|---|
| scene.i_am_leaving | 1731064269606 | I Am Leaving | - | 2024-11-08 | - |
| scene.test_scene | 1731065897216 | Test Scene | - | 2024-11-08 | - |
| scene.ha_night_light | 1731242141945 | HA Night Light | mdi:weather-moonset | 2024-11-10 | - |
| scene.i_am_home | 1731245503614 | I Am Home | - | 2024-11-10 | - |
| scene.scene_boiler | 1731271784641 | Scene Boiler | mdi:water-boiler-auto | 2024-11-10 | - |
| scene.night_light_scene | 1734115741708 | Night Light Scene | mdi:weather-night | 2024-12-13 | - |
| scene.closet_light | 1734167759558 | Closet Light | mdi:hanger | 2024-12-14 | bedroom |
| scene.ofri_night_light_scene | 1736959980503 | Ofri Night Light Scene | mdi:weather-night | 2025-01-15 | ofri |

## Execution results 2026-11-29

- Approval: relayed by the coordinating agent as the user's reply "T251- Go ahead" to the request to approve the safe groups, old scenes and leftover statistics. Unsure groups were not decided.
- Backup before changes: "T251 pre-orphan-removal 2026-11-29", id 5d8b9a91, Home Assistant config and database, local, completed successfully.
- Pre-removal re-check (fresh scan 05:37Z): 106 orphaned, same set as the proposal. All 53 SAFE entities still orphaned with the same platform and unique_id, restored/unavailable or absent from states, and with no reference in live files or the Housekeeper graph.
- Removed with `ha_remove_entity`: 53 of 53 (every entity listed under SAFE above), 0 errors.
- Statistics: cleared for the 10 removed entities that had them (8 energy cost sensors, zigbee_place_holder_current, watchman_missing_services). All 10 had a statistic id before (a monthly query returned no data rows); none is listed afterwards. Energy preferences mapped none of the removed entities.
- Verification (fresh scan 05:39Z): orphaned 106 -> 53; no removed id in any finding, in states or in the entity registry; no new orphans; orphaned statistics 0.
- Remaining: 40 KEEP and 13 UNSURE.
- No restart, YAML edit or repository commit was made. Another change plans a restart; re-check afterwards that none of the removed entities returns.
