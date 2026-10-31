# il-appliance-cards

These are companion Lovelace cards for products that [ha-appliance-electromenager-cards](https://github.com/skyrotter/ha-appliance-electromenager-cards) doesn't cover. They copy that library's card tokens: radius, tile row, status dot, and the dim-when-off / glow-when-running look. That way they sit next to its cards without standing out.

- The cards are vanilla `HTMLElement` with shadow DOM and inline SVG.
- They have no dependencies.
- Their element names use the `il-` prefix, so they never collide with the HACS bundle.

## Build & deploy

```bash
node frontend/il-appliance-cards/build.js          # writes dist/il-appliance-cards.js
node frontend/il-appliance-cards/build.js --check  # fails if dist/ is stale
```

1. Copy `dist/il-appliance-cards.js` to `\\192.168.68.166\config\www\il-appliance-cards.js`.
2. Bump the version query on the Lovelace resource `/local/il-appliance-cards.js?v=<CalVer>` (type `module`).

## Common options

| Option | Default | |
|---|---|---|
| `name` | card default | Title |
| `transparent` | `false` | Removes the card background |
| `tap_action` | `more-info` | `more-info`, `toggle`, `navigate`, `url`, `perform-action`, `none` |
| `hold_action` | `none` | Same values as `tap_action` |
| `confirm_off` | `false` | The power button needs a second tap within 3 s to turn off |
| `show_toggle` | `true` | Hides the power button when `false` |

Clicking a tile opens more-info for that tile's entity.

## Cards

### `il-shabbat-plate-card`
| Option | Description |
|---|---|
| `switch` *(required)* | Plate outlet switch |
| `power` | Power sensor. The plate counts as heating when power is above `threshold` (default 20 W) |
| `energy`, `temperature` | Energy (kWh) and device temperature. `temperature_warn` defaults to 70 °C |
| `shabbat_entity` | Boolean that shows the **Shabbat mode** badge and lights the candles |
| `entry`, `exit` | Candle-lighting and havdalah time sensors (Hebcal) |

### `il-solar-boiler-card`
| Option | Description |
|---|---|
| `switch` *(required)* | Electric boost switch |
| `schedule_entity` | Morning-boost boolean, shown as a badge and a tile |
| `sun_entity` | Defaults to `sun.sun`. Elevation drives the sun brightness and the collector glint |
| `power`, `temperature` | Optional. Water temperature tints the tank water |

### `il-aroma-diffuser-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `fan.*` diffuser entity. `preset_mode` low / high / intermittent sets the mist intensity |
| `switch` | Smart-plug switch. The power button uses it when set |
| `power`, `threshold` | Socket power, used as a fallback when the fan entity is unavailable |
| `light` | Mood light. Its `rgb_color` tints the halo |
| `remaining`, `problem` | Timer sensor and problem binary sensor |
| `finish` | `wood` (default, light wood grain) or `white` (ceramic) |
| `script` | Adds an **Activate aroma** button that runs this script |

### `il-roomba-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `vacuum.*` |
| `model` | `971` / any `9xx` draws the silver 900-series with camera; `675` / any `6xx` draws the black 600-series with carry handle |
| `battery`, `bin_full`, `charging` | Battery %, bin-full binary sensor (the `bin_full` attribute also works) and charging binary sensor |
| `missions`, `avg_mission` | Mission counter and average mission time |

Buttons: Clean / Pause / Resume and Dock (`vacuum.start` / `pause` / `return_to_base`).

### `il-wiim-amp-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `media_player.*`. The front screen shows its `entity_picture`, title, artist and progress |
| `switch`, `power` | Outlet switch (power button and the "Outlet off" state) and its power sensor |
| `input`, `sample_rate`, `bit_depth` | Input sensor, plus the audio-format line (`24bit \| 192kHz`). EQ is shown when no format is known |

Buttons: previous, play/pause, next, volume −, mute, volume +. The knob ring tracks `volume_level`.

### `il-subwoofer-card`
| Option | Description |
|---|---|
| `switch` *(required)* | Sub outlet |
| `media_player` | The cone pumps while this player plays, faster at higher volume |
| `power`, `threshold` | Fallback "playing" detection when there's no `media_player` (default 15 W) |
| `energy`, `level` | Energy sensor and sub-level number (for example the WiiM subwoofer level) |

### `il-microphone-card`
| Option | Description |
|---|---|
| `switch` *(required)* | Mic / phantom-power outlet |
| `live_entity` | Optional boolean. Shows the **ON AIR** badge and turns the sound arcs red |
| `power` | Optional power sensor |

### `il-floor-lamp-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `light.*`. The glow follows `rgb_color` / `color_temp_kelvin` and brightness, and cycles hue while an effect (except `Scene`) runs |
| `presets` | Up to 4 `[r, g, b]` swatch buttons. Defaults: warm, pink, blue, green |
| `power` | Optional power sensor |

Buttons: dimmer, brighter, colour presets.

### `il-tami4-card`
| Option | Description |
|---|---|
| `switch` *(required)* | Tami4 plug |
| `power`, `threshold` | Power sensor. It counts as boiling above `threshold` (default 300 W) |
| `fingerbot`, `fingerbot_battery` | FingerBot switch (pressing animation for 15 s after it changes) and its battery. Below 20 % shows a warning badge |
| `boil_script` | Script the **Boil** button runs |

### `il-airwick-card`
| Option | Description |
|---|---|
| `button` *(required)* | Spray `button.*`. Its state (last-press time) drives the puff animation and the "Last spray" tile |
| `status` | Connectivity binary sensor (Online / Offline) |
| `automation` | Spray automation. The **Auto on/off** button toggles it |
| `schedule` | List of `"HH:MM"` times, used for the "Next spray" tile |

### `il-office-chair-card`
| Option | Description |
|---|---|
| `entity` *(required)* | Occupancy / pressure binary sensor |
| `battery` | Sensor battery |
| `stretch_after` | Minutes seated before the **Time to stretch** badge appears (default 50) |

### `il-tablet-card`
| Option | Description |
|---|---|
| `battery` *(required)* | Battery level sensor. It drives the on-screen widget |
| `battery_state`, `charger_type` | Companion-app battery state and charger type |
| `switch` | Smart charger outlet, used as the power button |
| `low` | Low-battery threshold (default 20 %) |

### `il-nest-mini-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `media_player.*` (use the Music Assistant player) |

Buttons: play/pause, volume −, volume +. The LEDs wave while playing and turn orange when muted.

### `il-arylic-amp-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `media_player.*` |
| `input` | Current-input sensor |
| `power_on`, `power_off` | Scripts for the **Power on** / **Standby** button. When set, "unavailable" is shown as Standby |
| `switch` | Optional outlet for the power button |

### `il-ceiling-light-card`
| Option | Description |
|---|---|
| `entity` *(required)* | `light.*`. The diffuser glow and the cone of light follow its colour and brightness |
| `power` | Optional power sensor |

The power button toggles the light. Use `tap_action: toggle` to make a plain tap toggle it too.

### `il-ceiling-fan-card`
| Option | Description |
|---|---|
| `model` | `nisko` (straight blades, drum light; default) or `curve` (swept blades, cup light) |
| `entity`, `light` | `fan.*` and `light.*`. Blade speed follows `percentage`. Buttons: Light, Fan, slower, faster |
| `speed_sensor`, `light_sensor`, `max_level` | Use these instead of `entity`/`light` for RF fans: speed sensor `0`/`off`…`max_level` (default 6), and a light-state sensor (`on`/`off`) |
| `light_script`, `fan_on_script`, `fan_off_script` | Scripts behind the Light / Fan buttons in sensor mode |
| `power` | Optional power sensor |

Set either `entity` or `speed_sensor`.

### `il-laser-printer-card`
| Option | Description |
|---|---|
| `entity` *(required)* | Printer status enum (`idle` / `printing` / `warmup` / …) |
| `message` | Free-text status, shown for unknown states |
| `toner`, `pages` | Toner % (`toner_warn`, default 10) and page counter |
| `paper_jam`, `no_paper`, `door_open`, `no_toner`, `low_toner` | Problem binary sensors. Any of them except low toner turns the card into an alert |
