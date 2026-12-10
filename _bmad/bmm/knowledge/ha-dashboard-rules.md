# Home Assistant Dashboard Design Rules

## Layout Principles
- **3-per-row** using `horizontal-stack` as the default grid
- **Fixed card footprint** — resize internal elements, NEVER expand containers
- **vertical-stack** for column grouping within a row
- **stack-in-card** for combining multiple elements into a single card boundary

## Color Conventions
### Fan/Light Cards
- **Amber** = both fan and light on
- **Yellow** = light only
- **Blue** = fan only
- **Grey** = off

### Office Room Colors
- Teal: `rgba(138, 205, 215)`
- Amber: `rgba(249, 180, 45)`
- Coral: `rgba(223, 130, 108)`

## Dark / Light Mode (follows the device)
Since 2026-12-10 the dashboards switch dark/light with the device's OS/browser setting:
- **Backend default theme = `Mushroom` for both light and dark.** A user profile set to "Use default theme" + mode **Auto** follows the device. Never edit `themes/mushroom/*.yaml` (HACS overwrites them).
- **`tab-glass`** (Home view theme, `themes/tab-glass.yaml`) has `modes: light/dark` and defines the glass variables per mode: `--glass-bg`, `--glass-border`, `--glass-shadow`, `--glass-shadow-hover`, `--glass-overlay`, `--glass-view-bg`.
- **Never hardcode white/black surfaces, borders or text** in card_mod. Use `var(--glass-*)` for glass and `var(--primary-text-color)` / `var(--secondary-text-color)` for text, always with the old literal as the fallback so the card still renders outside tab-glass.
- **Exceptions (intentionally fixed):** overlays on camera images, accent/brand colors (they read on both backgrounds), the Calendar view (it sits on a random photo background, so its white text and dark glass must not flip), and person-tracker `layout: "glass"` (the card draws its own dark gradient and ignores `card_background`).
- Verify both modes with Playwright `browser_emulate_media colorScheme: light|dark`.

## Glassmorphism Standard
The default glass style for Home view cards (mode-aware, see above):
```css
ha-card {
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  background: var(--glass-bg, rgba(255, 255, 255, 0.08)) !important;
  border: 1px solid var(--glass-border, rgba(255, 255, 255, 0.15)) !important;
  box-shadow: 0 4px 20px var(--glass-shadow, rgba(0, 0, 0, 0.25));
}
```
- For `mushroom-template-card` nav buttons: add via `card_mod.style`
- For `button-card` cards: add via `styles.card` array properties + slightly tinted background gradient (e.g., `rgba(R, G, B, 0.08)` matching the card's theme color; colored tints are fine in both modes)
- Person-tracker-card: uses `layout: "glass"` with `card_background: "var(--glass-bg, rgba(255, 255, 255, 0.08))"` and `card_border_radius: "16px"`. Note: the glass layout ignores `card_background` and stays dark in both modes.
- Front door card: glass backdrop with conditional border color based on lock state

## New Rooms Design Card Pattern
Since 2026-11-01 all 6 room cards (Living Room, Kitchen, Office, Entrance, Bedroom, Warehouse) are `custom:area-control-card` — Sharon's own card (github.com/crs2007/area-control-card, HACS, local clone `E:\GitHub\area-control-card`). Section = `mushroom-title-card` + one `grid` (`columns: 2`, `square: false`) on `dashboard-mushroom` view 0.
- **Per card:** `area`, `name`, `color_preset`, `room_type`, `presence_entity` (string or list), `navigation_path`, `hold_action: more-info`, `entities` (max 8 chips).
- **Visual:** animated room scene via `room_type` (`living`, `kitchen`, `office`, `bedroom`, `bathroom`, `kids`, `dining`, `outdoor`). Rooms with no matching scene use `room_type: none` + `card_icon`. Don't set `card_icon` on a room that has a scene — it wins over the scene.
- **Chips:** default tap toggles the entity. For script-driven devices add a per-chip `tap_action` (card ≥ 2026.11.01.2), e.g. rollers → `perform-action script.toggle_room_roller_covers_2` with `{room, below_position, above_position}`, TVs → `script.<room>_tv_on`. Non-toggleable entities (`binary_sensor`, `lock`) → `tap_action: {action: more-info}`. The chip still glows from the entity's own state.
- **Chip colors** are per domain (light amber, fan cyan, media purple, cover teal, lock green) — no card_mod / keyframes needed.
- **GUI editor caveat:** `tap_action` on chips is YAML-only; changing the Area in the GUI editor clears the entity list.

### Room Card Color Presets
| Room | color_preset | room_type | Presence |
|------|--------------|-----------|----------|
| Living Room | amber | living | `binary_sensor.person_detection` |
| Kitchen | sunset | kitchen | `binary_sensor.zigbee_kitchen_presence_sensor_presence` |
| Office | ocean | office | `binary_sensor.office_sensors` |
| Entrance | lavender | none + `mdi:door-open` | hallway presence + outdoor hallway motion group |
| Bedroom | forest | bedroom | `binary_sensor.zigbee_closet_motion_sensor_motion_occupancy` |
| Warehouse | slate | none + `mdi:tools` | `binary_sensor.zigbee_wearhouse_presence_sensor_presence` |

## Non-Admin Navigation Pattern
Non-admin users (kiosk mode) have no tab bar. Navigation is via:
1. **English row** (2 horizontal-stacks, 6 buttons): Light, Switch, Camera, Shade, Sensors, Batteries
2. **Hebrew quick-nav** (5 horizontal-stacks, 15 buttons): All family-relevant tabs in Hebrew
   - Skip admin-only tabs: HA Monitor, Helpers, System Monitor
   - Each button: `mushroom-template-card`, `layout: "vertical"`, with glass `card_mod`
   - 3 cards per row via `horizontal-stack`

## Hebrew & RTL Support
- Apply `direction: rtl` via card-mod where needed
- Hebrew labels are the primary language
- Ensure text alignment and icon placement work in RTL context

## Card Catalog

### Primary Cards
- **Mushroom Cards**: entity, template, chips, title, light, climate, cover, fan, media-player, alarm, lock, number, select, update
- **area-control-card**: Room cards (New Rooms Design) — area chips, animated room scenes, presence; Sharon's own card
- **button-card**: Custom templates, conditional styling, multi-action
- **bubble-card**: Navigation and quick access

### Layout Cards
- **stack-in-card**: Combine multiple cards into one
- **horizontal-stack / vertical-stack**: Grid layout
- **layout-card**: Advanced grid and masonry layouts
- **grid**: Simple CSS grid

### Data Visualization
- **mini-graph-card**: Inline sparkline graphs
- **apexcharts-card**: Advanced charts and graphs
- **sankey-chart**: Energy flow visualization
- **battery-state-card**: Battery level overview

### Media & Camera
- **advanced-camera-card**: Live camera feeds (quirk: init issues in stack-in-card)
- **universal-remote-card**: TV and device remote control
- **mini-media-player**: Compact media controls

### Utility
- **auto-entities**: Dynamic entity lists
- **state-switch**: Conditional card display
- **config-template-card**: Template-based configuration
- **swipe-card**: Swipeable card container

### Specialty
- **week-planner-card**: Calendar week view
- **calendar-card-pro**: Enhanced calendar display
- **kiosk-mode**: Tablet/kiosk display mode
- **person-tracker-card**: Advanced person tracking with 8 layouts (classic, compact, modern, neon, glass, bioluminescence, holographic-3d, weather-station), auto-detection of battery/activity/connection sensors, animated weather backgrounds, glassmorphism, distance/travel tracking

## Person Tracker Card Design Patterns
The person-tracker-card supports multiple visual themes:
- **Glass**: Frosted glassmorphism with translucent chips, gradient orbs, animated status dot
- **Neon**: Dark cyberpunk theme with glowing neon badges, monospace font, scanline overlay
- **Holographic 3D**: Futuristic card with real CSS 3D perspective, floating tilt animation
- **Modern**: Sleek horizontal design with SVG circular progress rings
- **Bioluminescence**: Deep-ocean theme with animated glowing orbs, rising particles

Use person-tracker-card for family member displays. It auto-detects companion app sensors (battery, activity, WiFi/mobile connection, distance). Supports Waze/Google Routes integration for travel time.

## Animated Appliance Cards (since 2026-10-31, expanded 2026-12-04)
HACS **skyrotter/ha-appliance-electromenager-cards** (`custom:appliance-<kind>-card`, 144 kinds as of v1.272.0, English UI). Preferred card for any physical appliance. The `il-*` cards below stay even where the library now has an equivalent (Sharon's decision 2026-12-04, because they're drawn from the real devices). Options reference: the card's `docs/cards/<kind>.md` in the repo. `ha_config_get_dashboard(describe=True)` can't inspect this bundle (memory limit). In use on `dashboard-mushroom`:

| Device | Card | Views |
|---|---|---|
| Washing machine (Tasmota plug) | `appliance-washer-card` (`entity: binary_sensor.washing_machine_operating`, `switch`, `power`, `energy`, `confirm_off`) | Switches, sensors |
| Stove (`switch.stove_safe`, no power sensor) | `appliance-hob-card` with `tap_action: toggle` | kitchen, Switches |
| Freezer (Zigbee temp) | `appliance-drawer-freezer-card` | kitchen |
| Shelly rollers ×6 | `appliance-roller-shutter-card` (`entity_power`, `travel_time: 20`, explicit `name` — unnamed falls back to "Roller shutter") | roller-shutters + room views |
| Office floor fan | `appliance-fan-card` (power + socket switch) | Switches, office |
| Office Pi heat fan | `appliance-fan-card` (`switch.3ch_wifi_usb_switch_module_cbu_switch_1` as entity + switch, `oscillating: false`) | office |
| HOME-LAB node | `appliance-server-rack-card` (`binary_sensor.node_home_lab_status`) | proxmox |
| Proxmox guests VM102 / LXC 100, 101, 103 | `appliance-mini-pc-card` (status, cpu, ram, disk, `last_boot` uptime; `show_cpu/ram/disk: false` because the horseshoe gauges above show them; VM102 = `model: home_assistant_green` + Health extra tile) | proxmox |
| Front door Nuki (`lock.front_door`) | `appliance-smart-lock-card` (unlatch + Lock 'n' Go buttons, battery, door contact `binary_sensor.0x00124b003002a229_contact`) | Home |
| Blink (`alarm_control_panel.blink_front_outdoor`) | `appliance-alarm-keypad-card` | Cameras |
| Balcony oven (`switch.zigbee_balcony_outlet_l1`, no power sensor) | `appliance-oven-card` (entity + switch, `confirm_always`) | Balcony |
| TVs | `appliance-tv-card`: Living Room `media_player.samsung_q7_series_65` + `sensor.zigbee_living_room_tv_power/_energy` with controls/source/volume (replaced the Simpsons-GIF mini-media-player); Office `media_player.samsung_au7200_55_tv` (media-control kept below it); Bedroom `media_player.tv_khdr_shynh_2` + outlet switch/power/energy, `confirm_always` | Living-Room, office, parents |
| LED strips | `appliance-led-strip-card`: Ofri bed + Lenny bed Zigbee controllers (`color_palette: true`), `light.shellyofficesmartled`, Govee `light.h6099` (`shape: bars`, TV backlight) | Lights, children, ofri, office |
| Room climate | `appliance-room-climate-card`: Office (AWTRIX temp/humidity), Ofri, Parents bedroom (Zigbee T/H + battery). Replaced andy-temperature and template + mini-graph combos | office, ofri, parents |
| Water meter `sensor.meter_8578_*` | `appliance-water-meter-card` (index = total, today = daily, leak = kitchen sink WD) above the trimmed month/forecast overview | Water Insights |
| Rain sensor (`sensor.zigbee_rain_sensor_rainwater`, text `raining`) | `appliance-rain-gauge-card` + battery | Balcony |
| Kitchen sink leak | `appliance-leak-detector-card` (+ battery) | kitchen, sensors |
| SLZB-06M coordinator | `appliance-zigbee-coordinator-card` (`model: slzb06`, `binary_sensor.zigbee2mqtt_bridge_connected`, `slzb_06m_*` ethernet/restart/chip temps, bridge version) | System Monitor |

**Deliberately not converted:** the doorbell, because `appliance-video-doorbell-card` only shows snapshots and the picture-entity tiles use `camera_view: live`. Also RIMERWORKD, a laptop with no power or ping sensor, so the laptop/desktop card would lose its CPU/RAM rows. Also the Echo mini-media-players (radio shortcuts), sensors, lights, plugs, and Office/Parents/Ofri/Lenny ceiling fans (`il-ceiling-fan-card`).

**Layout rule:** tall appliance cards go on their own row. Don't put them inside a 2–4-wide horizontal-stack; pull them out below it.

**Gaps filled locally — `il-appliance-cards`** (source `frontend/il-appliance-cards/`, same visual tokens as the library):
- `il-shabbat-plate-card` — Shabbat plate (Shelly kitchen Shabbat outlet), Hebcal in/out, Shabbat-mode badge (kitchen)
- `il-solar-boiler-card` — dud shemesh, `switch.boiler_safe` electric boost + morning-boost schedule + sun (Switches)
- `il-aroma-diffuser-card` — mist follows preset, mood-light halo, socket switch (Switches)
- `il-laser-printer-card` — Brother HL-L2350DW status/toner/jam/paper (sensors)

**Drawn from Sharon's product photos** (`_bmad-output/images/`, 2026-10-31) — SVGs modelled on the real devices:
- `il-roomba-card` — Moses = Roomba **971** (silver), Aharon = Roomba **675** (black), `model:` picks the drawing (Living-Room)
- `il-wiim-amp-card` — WiiM Amp Ultra; screen shows live album art/track; replaces the WiiM rows of "Living Room Media" (vertical-stack: TV entities + amp + sub)
- `il-subwoofer-card` — both subs are Jamo: living room (Zigbee outlet + power + WiiM sub level, pumps with the WiiM) and office (Tuya socket)
- `il-microphone-card` — RODE NT1 5th gen, office mic socket (Switches)
- `il-floor-lamp-card` — RGB corner pole lamp = "Smart LR LED" `light.living_room_smart_light_safe` (Living-Room, Lights)
- `il-aroma-diffuser-card` redrawn as the white onion diffuser (LIGHT/MIST buttons, seam light)
- `il-tami4-card` — Tami4 on `switch.zigbee_balcony_outlet_l2`; boil = `script.alexa_coffee` (FingerBot), boil detection on `sensor.shellybalconyoutlet_power` (balcony)
- `il-airwick-card` — ESP spray `button.spray_spray` + `automation.airwick_spray` schedule (Living-Room, next to Activate Aroma)
- `il-office-chair-card` — office (`zigbee_office_chair_contact`) + Ofri (`zigbee_ofri_chair_sensor_pressure`), same mesh-chair drawing, stretch badge after 50 min (office, ofri, sensors) — keep it OUT of 3–4-wide horizontal-stacks (too narrow)
- `il-tablet-card` — Galaxy Tab A7 Lite kiosk, charger `switch.zigbee_tablet_power_outlet_l2` (Living-Room, replaced glance + picture-elements)
- `il-nest-mini-card` — 6 Nest Minis on their **Music Assistant** players (`*_speaker` / `*_speaker_2` with `app_id: music_assistant`, not the Cast twins); one per room view + "Speakers" grid at the bottom of Living-Room
- `il-ceiling-light-card` — round black-trim flush mount: Entrance (`light.entrance_light_safe`), Game (`light.game_room_light_safe`), Living Room (`light.shelly1pmminig3_ecda3bc05444_switch_0`), Kitchen (`light.kitchen_main_light_safe`); tap toggles (Living-Room, Lights, kitchen)
- `il-ceiling-fan-card` — `model: nisko` for Office + Parents (`fan.*_ceiling_fan_safe` + `light.*_ceiling_fan_light_safe`); `model: curve` for Ofri (`sensor.ofri_fan_speed`/`_light_state` + `script.ofri_*`) and Lenny (`sensor.ceiling_fan_speed`/`_light_state` + `script.lenny_*`). Replaces only the header inside each stack-in-card — the speed chips stay (Lights, office, parents, children)
- Aroma diffuser is the **wood** onion diffuser (one device: `fan.aroma_diffuser_aroma_diffuser`); Living-Room card replaced "Activate Aroma" and keeps `script.activate_aroma_script` as a button
- `il-arylic-amp-card` — Arylic A30+ office only (A50+ retired, WiiM took its outlet); Power on / Standby via `script.arylic_a30_power_*`

**Redeploy gap cards:** edit `src/` → `node frontend/il-appliance-cards/build.js` → copy `dist/il-appliance-cards.js` to `\\192.168.68.166\config\www\` → bump `?v=` on the `/local/il-appliance-cards.js` Lovelace resource (WS `lovelace/resources/update`) → hard refresh.

## Known Quirks
1. **mushroom `secondary_info`**: Only predefined values, NOT Jinja2 — use `mushroom-template-card` for custom templating
2. **advanced-camera-card**: Initialization issues in `stack-in-card` — use `card_wide: true` or `picture-entity`
3. **kiosk-mode**: Version in `configuration.yaml` must match HA version — update version query string after HACS upgrades
4. **No `mushroom-script-card`**: Use `mushroom-entity-card` with `tap_action: toggle` for scripts
5. **Card-mod**: Use for custom styling, RTL direction, conditional colors

## Dashboards
| Dashboard | URL Path | Mode | Purpose |
|-----------|----------|------|---------|
| Mushroom | `dashboard-mushroom` | Storage | Primary UI (467KB) |
| Kiosk | `dashboard-kiosk` | Storage | Tablet display (25KB) |
| Calendar Planner | `calander-planer` | Storage | Calendar management |
| YAML Kiosk | `kiosk` | YAML | Additional kiosk at `dashboards/kiosk_dashboard.yaml` |

## Design Review Checklist
Before finalizing any dashboard change, run through `_bmad/bmm/checklists/dashboard-review.md`.
