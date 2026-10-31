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

### `il-laser-printer-card`
| Option | Description |
|---|---|
| `entity` *(required)* | Printer status enum (`idle` / `printing` / `warmup` / …) |
| `message` | Free-text status, shown for unknown states |
| `toner`, `pages` | Toner % (`toner_warn`, default 10) and page counter |
| `paper_jam`, `no_paper`, `door_open`, `no_toner`, `low_toner` | Problem binary sensors. Any of them except low toner turns the card into an alert |
