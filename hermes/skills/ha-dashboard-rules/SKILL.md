---
name: ha-dashboard-rules
description: Lovelace dashboard layout rules: 3-per-row horizontal-stack grid, fixed card footprint, glassmorphism, Mushroom cards, chip styling, room colour conventions and card-mod usage. Use when designing, editing or reviewing any Home Assistant dashboard or card.
version: 1.0.0
author: HA_Agent
license: MIT
metadata:
  hermes:
    tags: [Home Assistant, Lovelace, Dashboards, UI]
---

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

## Glassmorphism Standard
The default glass style for Home view cards:
```css
ha-card {
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  background: rgba(255, 255, 255, 0.08) !important;
  border: 1px solid rgba(255, 255, 255, 0.15) !important;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
}
```
- For `mushroom-template-card` nav buttons: add via `card_mod.style`
- For `button-card` room cards: add via `styles.card` array properties + slightly tinted background gradient (e.g., `rgba(R, G, B, 0.08)` matching the card's theme color)
- Person-tracker-card: uses `layout: "glass"` with `card_background: "rgba(255, 255, 255, 0.08)"` and `card_border_radius: "16px"`
- Front door card: glass backdrop with conditional border color based on lock state

## New Rooms Design Card Pattern
The 4 room cards (Living Room, Kitchen, Office, Entrance) use `custom:button-card` with:
- **Layout:** 3-row grid: `"n btn" / "s btn" / "i btn"` — name+state on left, chips on right
- **Gradient orb:** `img_cell` 160x140px, position absolute bottom-left, `border-radius: 500px`, themed gradient, `opacity: 0.95`
- **Icon:** 60px white, animated when entity is on (rock/bounce/spin/pulse)
- **Chips:** `mushroom-chips-card` in `custom_fields.btn`, 2-column grid layout, each chip has `icon_color` template + glow animation
- **Sizing:** `min-height: 230px` on all cards for consistent height regardless of chip count
- **Glass:** `backdrop-filter`, border, box-shadow, border-radius: 16px in `styles.card`
- **Glow animations:** Each chip color has a matching `@keyframes glow-{color}` in `extra_styles`

### Room Card Color Themes
| Room | Gradient | Name Color | Glow Colors |
|------|----------|------------|-------------|
| Living Room | `#FFC47E → #FFD9A0` (amber) | `#FFC47E` | cyan, orange, green |
| Kitchen | `#FF6F00 → #FF8F00` (deep orange) | `#FF6F00` | yellow-orange, peach, coral, deep-orange |
| Office | `#0764fa → #4A90E2` (blue) | `#0764fa` | cyan, orange |
| Entrance | `#d97cf2 → #E8A0F8` (purple) | `#d97cf2` | purple, green |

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
Before finalizing any dashboard change, run through the Dashboard Review Checklist at the end of this skill.

# Mushroom Dashboard TODO

Last updated: 2026-03-20

## Active Tasks

_(none — all current tasks completed)_

---

## Completed (2026-03-20 — current session)
- [x] Audit all entity references against live HA — found 3 broken
- [x] Fix `switch.aroma_diffuser` → `switch.aroma_diffuser_socket_socket_1`
- [x] Fix `light.smart_office_led_strip` → `light.shellyofficesmartled`
- [x] Fix `binary_sensor.front_door_contact` — removed (no replacement sensor), simplified front door card to lock-only state
- [x] Fix Entrance card chip styling to match other 3 room cards (alignment, grid CSS, icon_color, glow animations)
- [x] Add 9 Hebrew quick-nav tabs (Office, Balcony, Parents, Switches, Sensors, Batteries, Ofri, Red Alert, Water Insights)
- [x] Apply min-height (230px) to all 4 New Rooms Design cards
- [x] Apply glassmorphism to all Home view cards (21 nav buttons + 4 room cards + front door)
- [x] Fix push_dashboard.js path mapping (hyphen vs underscore)

## Completed (2026-03-20 — prior session)
- [x] Fix CSS typo: `min-hight` → `min-height` (Living Room, Office, Entrance)
- [x] Remove duplicate `light.smart_office_led_strip` chip from Office
- [x] Fix Office fan chip calling wrong service (was `script.office_tv_on`)
- [x] Add missing `tap_action navigate` to Entrance card
- [x] Add missing `extra_styles` (pulse + glow-purple) to Entrance card
- [x] Fix Kitchen roller chip entity (was `cover.living_room_roller_cover_0`)
- [x] Fix Entrance main entity (was `light.local_tuya_kitchen_light`)
- [x] Fix Entrance ceiling light chip entity + icon_color template
- [x] Fix Lenny person card missing `entity_picture`
- [x] Align all 4 room cards to consistent gradient/opacity/white-icon standard
- [x] Add Hebrew quick-nav panel for non-admin users (6 tabs)

---

## Notes
- Dashboard file: `lovelace.dashboard_mushroom` — ⛔ any local copy is a STALE snapshot. Always read the live version via `ha-mcp` before editing.
- Push tool: `tools/push_dashboard.js`
- Admin-only tabs (excluded from nav): HA Monitor, Helpers, System Monitor


---

# Dashboard Review Checklist


Run through this checklist before finalizing any dashboard change.

## Layout
- [ ] 3-per-row layout via `horizontal-stack`
- [ ] Fixed card footprint — no unbounded growth, resize internal elements only
- [ ] Consistent spacing between cards
- [ ] Responsive: cards don't break on tablet/mobile views

## Hebrew & RTL
- [ ] Hebrew labels with `direction: rtl` via card-mod where needed
- [ ] Text alignment correct in RTL context
- [ ] Icon placement works with RTL direction

## Card Conventions
- [ ] Color conventions followed (amber=both, yellow=light, blue=fan, grey=off)
- [ ] Office room colors correct (teal/amber/coral)
- [ ] `mushroom-template-card` used for custom secondary info (NOT `secondary_info` with Jinja)
- [ ] `mushroom-entity-card` with `tap_action: toggle` used for scripts (no `mushroom-script-card`)

## Glassmorphism & Styling
- [ ] Home view cards use glass `card_mod` (backdrop-filter, semi-transparent bg, subtle border, shadow)
- [ ] Room cards have consistent `min-height: 230px`
- [ ] Room card chips follow standard pattern: `alignment: "end"`, 2-col grid CSS, `icon_color` template, transparent off-state, glow animations
- [ ] Each room card's `extra_styles` includes matching `@keyframes glow-*` for its chip colors

## Entity Health
- [ ] All entity_id references verified against live HA (use MCP `get_state`)
- [ ] All script/service references verified
- [ ] Navigation paths match actual view paths
- [ ] No references to removed or renamed entities

## Non-Admin Navigation
- [ ] Hebrew quick-nav covers all family-relevant tabs (skip admin-only: HA Monitor, Helpers, System Monitor)
- [ ] All nav buttons have glass card_mod styling
- [ ] Navigation paths work in kiosk mode

## Known Quirks Avoided
- [ ] No `advanced-camera-card` nested in `stack-in-card` (use `card_wide: true` or `picture-entity`)
- [ ] kiosk-mode version matches HA version
- [ ] No colorloop with rgb_color in card actions

## Person Tracker Cards
- [ ] person-tracker-card layout chosen appropriate for context (compact for overview, glass/neon for featured)
- [ ] Auto-detection sensors verified or manually configured
- [ ] Theme consistent with overall dashboard style

## Accessibility
- [ ] Cards have meaningful labels (not just icons)
- [ ] State changes are visually clear (color, icon, or text change)
- [ ] Important information is not hidden behind tap actions

## MCP Verification
- [ ] Current dashboard state read via MCP before changes
- [ ] YAML diff shown and approved by Sharon before applying
