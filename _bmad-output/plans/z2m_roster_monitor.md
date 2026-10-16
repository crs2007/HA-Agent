# Zigbee2MQTT Device Roster Monitor

> **Validated against live HA (2026-08-13):** two Z2M add-on instances confirmed (`45df7312_zigbee2mqtt`
> indoor, `9336c2b0_zigbee2mqtt` outdoor); both MQTT base topics below read directly from each
> instance's live `configuration.yaml` — no longer an assumption. See the topic-choice callout in
> §1 and the bootstrap notes in §6 for details.

Detects devices that **disappear from the Z2M network entirely** — a failure mode the current
device-level Zigbee health sensors (`sensor.zigbee_devices_offline` / `_total`, see `template.yaml`
"Zigbee health — DEVICE level" block) still can't catch: they derive `total` from HA's live entity/
device registry, so a device that's fully removed from Z2M (and therefore from that registry) shrinks
both the offline count *and* the total together, keeping `sensor.zigbee_network_health` at 100%.
(That device-level rewrite already fixed the *other* historical gaps — domain-limited scanning,
missed battery/button devices — so this plan only needs to close the "vanished from the roster
entirely" case, not re-solve the whole health picture.)

**How it works:** Z2M publishes a retained JSON array of every paired device to
`zigbee2mqtt/bridge/devices` (and `zigbee2mqttout/bridge/devices`). We snapshot that as a *baseline*
into our own retained MQTT topic, then continuously diff live vs baseline.

Devices are keyed on **IEEE address**, not friendly name — so renaming a device in Z2M will not
produce a false "missing" alert.

---

## 1. `mqtt.yaml` — roster sensors

`mqtt.yaml` already has a `sensor:` key with one entry (`Zigbee2MQTT Bridge State`,
`state_topic: zigbee2mqtt/bridge/state`) — append these four entries to that existing list. Do
**not** add a second top-level `sensor:` key; YAML would silently let the second one win and drop
the bridge-state sensor.

```yaml
sensor:
  - name: "Z2M Indoor Live Roster"
    unique_id: z2m_indoor_live_roster
    state_topic: "zigbee2mqtt/bridge/devices"
    icon: mdi:zigbee
    unit_of_measurement: "devices"
    value_template: >
      {% set ns = namespace(c=0) %}
      {% for d in value_json %}
        {% if (d.type | default('')) != 'Coordinator' %}{% set ns.c = ns.c + 1 %}{% endif %}
      {% endfor %}
      {{ ns.c }}
    json_attributes_topic: "zigbee2mqtt/bridge/devices"
    json_attributes_template: >
      {% set ns = namespace(items=[]) %}
      {% for d in value_json %}
        {% if (d.type | default('')) != 'Coordinator' %}
          {% set ns.items = ns.items + [ d.ieee_address ~ '|' ~ (d.friendly_name | default(d.ieee_address)) ] %}
        {% endif %}
      {% endfor %}
      {{ {'items': ns.items | sort} | tojson }}

  - name: "Z2M Outdoor Live Roster"
    unique_id: z2m_outdoor_live_roster
    state_topic: "zigbee2mqttout/bridge/devices"
    icon: mdi:zigbee
    unit_of_measurement: "devices"
    value_template: >
      {% set ns = namespace(c=0) %}
      {% for d in value_json %}
        {% if (d.type | default('')) != 'Coordinator' %}{% set ns.c = ns.c + 1 %}{% endif %}
      {% endfor %}
      {{ ns.c }}
    json_attributes_topic: "zigbee2mqttout/bridge/devices"
    json_attributes_template: >
      {% set ns = namespace(items=[]) %}
      {% for d in value_json %}
        {% if (d.type | default('')) != 'Coordinator' %}
          {% set ns.items = ns.items + [ d.ieee_address ~ '|' ~ (d.friendly_name | default(d.ieee_address)) ] %}
        {% endif %}
      {% endfor %}
      {{ {'items': ns.items | sort} | tojson }}

  - name: "Z2M Indoor Baseline Roster"
    unique_id: z2m_indoor_baseline_roster
    state_topic: "ha/zigbee_roster/indoor"
    icon: mdi:clipboard-list
    unit_of_measurement: "devices"
    value_template: "{{ value_json['items'] | count }}"
    json_attributes_topic: "ha/zigbee_roster/indoor"

  - name: "Z2M Outdoor Baseline Roster"
    unique_id: z2m_outdoor_baseline_roster
    state_topic: "ha/zigbee_roster/outdoor"
    icon: mdi:clipboard-list
    unit_of_measurement: "devices"
    value_template: "{{ value_json['items'] | count }}"
    json_attributes_topic: "ha/zigbee_roster/outdoor"
```

> **Topic choice:** `ha/zigbee_roster/*` deliberately avoids the `homeassistant/` prefix, which is
> reserved for MQTT discovery and would be misparsed.

> **Base topics — confirmed live, not guessed:** read directly from each add-on's
> `configuration.yaml` via Samba on 2026-08-13.
> - Indoor (`45df7312_zigbee2mqtt`): no `mqtt.base_topic` key set → Z2M default `zigbee2mqtt`.
> - Outdoor (`9336c2b0_zigbee2mqtt`, `data_path: /config/zigbee2mqttout`): explicit
>   `mqtt.base_topic: zigbee2mqttout`.
>
> Both match what this plan assumes, so `state_topic` values in §1 don't need a pre-deploy check.
> One asymmetry worth knowing about: the indoor instance's config has an explicit
> `availability: enabled: true` block; the outdoor instance's `configuration.yaml` has **no**
> `availability:` block at all. Z2M's own default for that setting has changed across versions —
> confirm in the outdoor instance's frontend (Settings → Devices) that availability tracking is
> actually on before relying on the "paired-but-unreachable still complements this feature" claim
> in the Notes section for outdoor devices. If it's off there, enable it — otherwise unreachable
> (not fully vanished) outdoor devices won't show in `sensor.zigbee_devices_offline` either.

---

## 2. `template.yaml` — the diff sensors

Add to the existing top-level list.

```yaml
- sensor:
    - name: "Z2M Missing Devices"
      unique_id: z2m_missing_devices
      unit_of_measurement: "devices"
      icon: >
        {% if states('sensor.z2m_missing_devices') | int(0) > 0 %}
          mdi:zigbee-off
        {% else %}
          mdi:zigbee
        {% endif %}
      state: >
        {% set pairs = [('sensor.z2m_indoor_live_roster','sensor.z2m_indoor_baseline_roster'),
                        ('sensor.z2m_outdoor_live_roster','sensor.z2m_outdoor_baseline_roster')] %}
        {% set ns = namespace(total=0, ids=[]) %}
        {% for p in pairs %}
          {% set live = state_attr(p[0], 'items') or [] %}
          {% set base = state_attr(p[1], 'items') or [] %}
          {% set ns.ids = [] %}
          {% for i in live %}{% set ns.ids = ns.ids + [i.split('|')[0]] %}{% endfor %}
          {% if ns.ids | count > 0 %}
            {% for i in base %}
              {% if i.split('|')[0] not in ns.ids %}{% set ns.total = ns.total + 1 %}{% endif %}
            {% endfor %}
          {% endif %}
        {% endfor %}
        {{ ns.total }}
      attributes:
        missing_devices: >
          {% set pairs = [('sensor.z2m_indoor_live_roster','sensor.z2m_indoor_baseline_roster','Indoor'),
                          ('sensor.z2m_outdoor_live_roster','sensor.z2m_outdoor_baseline_roster','Outdoor')] %}
          {% set ns = namespace(out=[], ids=[]) %}
          {% for p in pairs %}
            {% set live = state_attr(p[0], 'items') or [] %}
            {% set base = state_attr(p[1], 'items') or [] %}
            {% set ns.ids = [] %}
            {% for i in live %}{% set ns.ids = ns.ids + [i.split('|')[0]] %}{% endfor %}
            {% if ns.ids | count > 0 %}
              {% for i in base %}
                {% if i.split('|')[0] not in ns.ids %}
                  {% set ns.out = ns.out + [ i.split('|', 1)[1] ~ ' [' ~ p[2] ~ ']' ] %}
                {% endif %}
              {% endfor %}
            {% endif %}
          {% endfor %}
          {{ ns.out }}
        live_total: >
          {{ (states('sensor.z2m_indoor_live_roster') | int(0)) +
             (states('sensor.z2m_outdoor_live_roster') | int(0)) }}
        baseline_total: >
          {{ (states('sensor.z2m_indoor_baseline_roster') | int(0)) +
             (states('sensor.z2m_outdoor_baseline_roster') | int(0)) }}

    - name: "Z2M New Devices"
      unique_id: z2m_new_devices
      unit_of_measurement: "devices"
      icon: mdi:zigbee
      state: >
        {% set pairs = [('sensor.z2m_indoor_live_roster','sensor.z2m_indoor_baseline_roster'),
                        ('sensor.z2m_outdoor_live_roster','sensor.z2m_outdoor_baseline_roster')] %}
        {% set ns = namespace(total=0, ids=[]) %}
        {% for p in pairs %}
          {% set live = state_attr(p[0], 'items') or [] %}
          {% set base = state_attr(p[1], 'items') or [] %}
          {% set ns.ids = [] %}
          {% for i in base %}{% set ns.ids = ns.ids + [i.split('|')[0]] %}{% endfor %}
          {% if ns.ids | count > 0 %}
            {% for i in live %}
              {% if i.split('|')[0] not in ns.ids %}{% set ns.total = ns.total + 1 %}{% endif %}
            {% endfor %}
          {% endif %}
        {% endfor %}
        {{ ns.total }}
      attributes:
        new_devices: >
          {% set pairs = [('sensor.z2m_indoor_live_roster','sensor.z2m_indoor_baseline_roster','Indoor'),
                          ('sensor.z2m_outdoor_live_roster','sensor.z2m_outdoor_baseline_roster','Outdoor')] %}
          {% set ns = namespace(out=[], ids=[]) %}
          {% for p in pairs %}
            {% set live = state_attr(p[0], 'items') or [] %}
            {% set base = state_attr(p[1], 'items') or [] %}
            {% set ns.ids = [] %}
            {% for i in base %}{% set ns.ids = ns.ids + [i.split('|')[0]] %}{% endfor %}
            {% if ns.ids | count > 0 %}
              {% for i in live %}
                {% if i.split('|')[0] not in ns.ids %}
                  {% set ns.out = ns.out + [ i.split('|', 1)[1] ~ ' [' ~ p[2] ~ ']' ] %}
                {% endif %}
              {% endfor %}
            {% endif %}
          {% endfor %}
          {{ ns.out }}
```

**Two deliberate guards:**
- If the live roster is empty (MQTT not yet connected, bridge restarting) the diff returns `0` —
  no false "everything disappeared" alarm at HA startup.
- If the baseline is empty (not yet bootstrapped) `Z2M New Devices` returns `0`, so the first run
  doesn't flood you with ~100 "new device" entries.

---

## 3. `scripts.yaml` — accept current roster as baseline

```yaml
z2m_roster_accept_baseline:
  alias: "📋 Z2M - Accept Current Roster as Baseline"
  description: Publishes the current Z2M device roster (both instances) as the retained baseline
  icon: mdi:clipboard-check
  mode: single
  sequence:
    - action: mqtt.publish
      data:
        topic: ha/zigbee_roster/indoor
        retain: true
        qos: 1
        payload: >
          {{ {'items': (state_attr('sensor.z2m_indoor_live_roster','items') or []),
              'updated': now().isoformat()} | tojson }}
      continue_on_error: true
    - action: mqtt.publish
      data:
        topic: ha/zigbee_roster/outdoor
        retain: true
        qos: 1
        payload: >
          {{ {'items': (state_attr('sensor.z2m_outdoor_live_roster','items') or []),
              'updated': now().isoformat()} | tojson }}
      continue_on_error: true
    - delay:
        seconds: 2
    - action: persistent_notification.create
      data:
        notification_id: z2m_baseline_updated
        title: "📋 רשימת מכשירי Zigbee עודכנה"
        message: >
          הרשימה הבסיסית נשמרה מחדש.
          פנים: {{ states('sensor.z2m_indoor_live_roster') }} מכשירים.
          חוץ: {{ states('sensor.z2m_outdoor_live_roster') }} מכשירים.
      continue_on_error: true
```

---

## 4. `automations.yaml` — alerting

```yaml
- id: z2m_roster_missing_detected
  alias: "🔵 Z2M Roster - Device Disappeared"
  description: Alerts when a device present in the baseline is no longer paired in Zigbee2MQTT
  triggers:
    - trigger: numeric_state
      entity_id: sensor.z2m_missing_devices
      above: 0
      for:
        minutes: 5
  conditions: []
  actions:
    - variables:
        missing: "{{ state_attr('sensor.z2m_missing_devices','missing_devices') or [] }}"
        count: "{{ states('sensor.z2m_missing_devices') | int(0) }}"
    - action: persistent_notification.create
      data:
        notification_id: z2m_missing_devices
        title: "🚨 מכשירי Zigbee נעלמו מהרשת"
        message: >
          {{ count }} מכשירים שהיו רשומים כבר לא מופיעים ב-Zigbee2MQTT:

          {% for d in missing %}
          • {{ d }}
          {% endfor %}

          בדוק אם הם הוסרו בטעות או נשרו מהרשת.
          לאחר הטיפול הרץ את script.z2m_roster_accept_baseline כדי לעדכן את הרשימה.
      continue_on_error: true
  mode: single

- id: z2m_roster_missing_cleared
  alias: "🔵 Z2M Roster - Clear Missing Alert"
  description: Dismisses the missing-device notification once the roster matches again
  triggers:
    - trigger: numeric_state
      entity_id: sensor.z2m_missing_devices
      below: 1
      for:
        minutes: 2
  conditions: []
  actions:
    - action: persistent_notification.dismiss
      data:
        notification_id: z2m_missing_devices
      continue_on_error: true
  mode: single

- id: z2m_roster_new_device_autoadd
  alias: "🔵 Z2M Roster - Auto-Add New Devices"
  description: Adds newly paired devices to the baseline automatically and notifies
  triggers:
    - trigger: numeric_state
      entity_id: sensor.z2m_new_devices
      above: 0
      for:
        minutes: 2
  conditions: []
  actions:
    - variables:
        added: "{{ state_attr('sensor.z2m_new_devices','new_devices') or [] }}"
        count: "{{ states('sensor.z2m_new_devices') | int(0) }}"
    - action: script.turn_on
      target:
        entity_id: script.z2m_roster_accept_baseline
      continue_on_error: true
    - action: persistent_notification.create
      data:
        notification_id: z2m_new_devices
        title: "🆕 מכשירי Zigbee חדשים נוספו"
        message: >
          {{ count }} מכשירים חדשים נוספו לרשימה:

          {% for d in added %}
          • {{ d }}
          {% endfor %}
      continue_on_error: true
  mode: single
```

The 2-minute `for:` on auto-add is deliberate — it lets a pairing session settle (interview, rename)
before the device is written into the baseline under its final friendly name.

No `conditions:` needed on the auto-add automation — the "first run, baseline not bootstrapped yet"
guard already lives inside `sensor.z2m_new_devices`'s own template (§2: per-pair, only counts new
devices once that pair's baseline is non-empty), so a separate indoor-only condition here would
just be redundant and — worse — asymmetric, since it only checked the indoor baseline and would've
let a batch of legitimately-new *outdoor* devices trigger auto-accept before outdoor was ever
bootstrapped.

---

## 5. `recorder.yaml` — exclude the roster sensors

These carry large list attributes that will bloat SQLite on the Pi.

```yaml
    exclude:
      entities:
        - sensor.z2m_indoor_live_roster
        - sensor.z2m_outdoor_live_roster
        - sensor.z2m_indoor_baseline_roster
        - sensor.z2m_outdoor_baseline_roster
        - sensor.z2m_missing_devices
        - sensor.z2m_new_devices
```

---

## 6. Bootstrap (one time)

1. `ha core check`, then restart Home Assistant.
2. **Developer Tools → States** — confirm `sensor.z2m_indoor_live_roster` and
   `sensor.z2m_outdoor_live_roster` show sensible counts and have an `items` attribute.
   - If either is `unknown`: Z2M republishes `bridge/devices` on start, so restart that add-on
     (base topics are already confirmed correct — see §1 — so an `unknown` state here means the
     add-on hasn't published yet, not a wrong topic).
3. **Developer Tools → Actions** → run `script.z2m_roster_accept_baseline`.
4. Confirm `sensor.z2m_missing_devices` and `sensor.z2m_new_devices` both read `0`.

Test it: rename any device in Z2M (should stay at 0 — IEEE keyed), then temporarily remove a cheap
device from Z2M and wait 5 minutes for the notification.

---

## 7. Dashboard card (Mushroom)

```yaml
type: custom:stack-in-card
cards:
  - type: custom:mushroom-template-card
    primary: מכשירי Zigbee
    secondary: >-
      {{ state_attr('sensor.z2m_missing_devices','live_total') }} פעילים /
      {{ state_attr('sensor.z2m_missing_devices','baseline_total') }} רשומים
    icon: >-
      {% if states('sensor.z2m_missing_devices') | int(0) > 0 %}
        mdi:zigbee-off
      {% else %}
        mdi:zigbee
      {% endif %}
    icon_color: >-
      {% if states('sensor.z2m_missing_devices') | int(0) > 0 %}
        red
      {% else %}
        green
      {% endif %}
    tap_action:
      action: more-info
      entity: sensor.z2m_missing_devices
  - type: conditional
    conditions:
      - condition: numeric_state
        entity: sensor.z2m_missing_devices
        above: 0
    card:
      type: markdown
      content: >-
        **חסרים:**
        {% for d in state_attr('sensor.z2m_missing_devices','missing_devices') or [] %}
        - {{ d }}
        {% endfor %}
```

---

## Notes

- **Complements, doesn't replace, availability monitoring.** A device that is *paired but
  unreachable* still stays in `bridge/devices` and (when `availability:` is enabled for that
  instance) goes `unavailable` in HA — so it's already caught by `sensor.zigbee_devices_offline`,
  not by this feature. A device that's *gone from the network entirely* shows here instead. You
  want both signals — but confirm `availability:` is actually on for the **outdoor** instance
  first (see the callout in §1); its `configuration.yaml` doesn't have that block, so it may be
  running on whatever Z2M's built-in default is for that version, and I couldn't verify from here
  whether that's on or off.
- **Correcting an earlier assumption, not a follow-up anymore:** `sensor.zigbee_devices_total` /
  `sensor.zigbee_devices_offline` were already rewritten to a device-level scan (`template.yaml`,
  "Zigbee health — DEVICE level" block, tagged `T094 Phase 2`) — it now walks
  `integration_entities('mqtt') + integration_entities('zha')` and groups by `device_id`, so it
  already covers battery-only devices, buttons, and non-light/switch/cover domains; the old
  "only scans light/switch/cover" gap this note used to describe is closed. What that device-level
  scan *still* can't catch — and what this roster monitor is actually for — is a device removed
  from Z2M's own roster: since its `total` comes from HA's entity registry, a fully-removed device
  drops out of both the offline count and the total at once, so `sensor.zigbee_network_health`
  stays at 100%. That's the real gap this plan closes; no further sensor rewrite is needed.
- If a device drops off the network and you decide *not* to re-pair it, run
  `script.z2m_roster_accept_baseline` to clear the alert permanently.
- **Unrelated, spotted while validating this plan:** `sensor.zigbee2mqtt_bridge_state` in
  `mqtt.yaml` has no `value_template`, so its state is the raw payload `{"state":"online"}`, not
  the bare string `online`. `binary_sensor.zigbee2mqtt_bridge_connected` and the
  `Monitor Zigbee2MQTT Service` watchdog automation both compare against bare `online`/`offline`,
  so they likely never fire correctly. Out of scope here, but worth its own fix.
