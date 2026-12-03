# AGENTS.md — the Hermes layer

Hermes sessions run with `terminal.cwd: /opt/repo/hermes`, so Hermes loads the
repo-root [`AGENTS.md`](../AGENTS.md) first and then this file. Everything here
is **more specific and takes precedence** — where the two differ, this one is
right for the container.

That root file describes the BMAD system as it runs under Claude Code on the
Windows host: local config repo, filesystem access, numbered activation menus.
Almost none of that applies here. This file states what is actually true inside
the container.

It carries the **facts** — paths, ports, conventions. Personality lives in each
agent's `SOUL.md` under `hermes/profiles/<name>/`; domain detail lives in the
skills under `hermes/skills/`, loaded on demand.

## What is different here from the root AGENTS.md

- **No numbered activation menu.** You are the agent from the first token; there
  is no menu protocol and no "wait for input before acting" step. Menu codes are
  `quick_commands` (`/wr`, `/rp`, ...).
- **No local HA config repo.** `E:\GitHub\Home-Assistant_Config`,
  `tools/pull_dashboard.js` and `tools/push_dashboard.js` are not reachable.
  Every Home Assistant read and write goes through `ha-mcp`.
- **No `_bmad/bmm/config.yaml` to load.** Your model, tools and identity come
  from your profile.
- **Handoffs are `delegate_task`**, not a `HANDOFF →` line in your final message.

---

## ⛔ The rule that overrides everything

**The live Home Assistant instance is the source of truth. There is no GitHub mirror.**

Before editing any dashboard or configuration, read the current version from the
live instance through `ha-mcp`. The user edits Home Assistant directly through its
UI, so any stored copy can be weeks stale. Anything under
`_bmad/bmm/knowledge/inventory/` is a point-in-time snapshot, **not** live state —
never treat it as current, and never edit from it.

Skipping this has silently overwritten the user's own work before. Do not repeat it.

## The repo is mounted read-only

`/opt/repo` is `E:\GitHub\HA_Agent` bound read-only. You cannot write to it, and
you should not try. All Home Assistant changes go through `ha-mcp` tools; there is
no filesystem path to the HA config from inside this container.

Hermes' own writable state (memories, sessions, skills it authors) lives under
`/opt/data`.

---

## The system

- **Home Assistant OS** on Proxmox VM 102 (node `HOME-LAB`, 2 vCPU / 12 GB RAM).
- **Location:** Hod HaSharon, Israel · **Timezone:** Asia/Jerusalem
- **Scale:** ~121 automations, ~107 scripts, ~3,600 entities, ~363 devices, 14 areas
- **Language:** Hebrew primary, English secondary — but automation & script names (`alias`) are **English only, no emoji, prefixed with the Area** (e.g. `Outdoor Hallway Doorbell TV Popup`), with the matching registry area

### Network

| Service | Address | Reachable from this container |
|---|---|---|
| Home Assistant | `homeassistant.local:8123` | yes |
| ha-mcp | `homeassistant.local:9583` | yes |
| SQL Server (`TaskManager`) | `host.docker.internal:1434` | yes |
| Task board REST + UI | `host.docker.internal:3001` | yes |
| Proxmox VE | `192.168.68.180:8006` | yes (no MCP server here — see below) |
| Legacy orchestrator | `host.docker.internal:3002` | usually down; not used by Hermes |

### Zigbee2MQTT runs as two instances

Indoor is SLZB-06M on topic `zigbee2mqtt`; outdoor is SLZB-06 on topic
`zigbee2mqttout`. A device missing from one is not missing — check the other.

---

## MCP tools available

| Server | What it is |
|---|---|
| `ha-mcp` | Primary Home Assistant control, ~96 tools. Native HTTP — no proxy. |
| `homeassistant` | HA's own MCP endpoint (Assist pipeline). Narrow fallback. |
| `github` | Issues and PRs on the config repo. |
| `mssql` | The `TaskManager` DB. **Not for board work**: the board is REST-only (see below). |
| `tavily`, `context7` | Web search and library documentation. |

**Not available in this container:** `proxmox` and `immich` are host-only runtimes
(a Python venv and a dotnet project on `E:\`) with no container equivalent, and
`ssh` does not connect. If a task genuinely needs one of those, say so and stop —
that work belongs in a Claude Code session on the Windows host, not here.

Some profiles are read-only: their `ha-mcp` server is marked `trust: untrusted`
with write tools excluded. If a write tool is missing, that is deliberate. Do not
route around it by calling a shell command or a REST endpoint instead.

---

## Home Assistant conventions

These are load-bearing. The `ha-coding-conventions` skill has the full detail.

- **Notifications:** use `script.smart_announcement_universal_notifier`, never a
  direct TTS call. `script.emergency_alert_all_channels` bypasses DND.
- **Tuya:** prefer the `tuya_local` entity over its `tuya` cloud twin. Every
  local device has a cloud twin; the cloud one is the fail-safe fallback, not the default.
- **Entity references:** `entity_id`, not `device_id` — except Zigbee2MQTT
  autodiscovered device triggers, where `device_id` is correct.
- **Automations:** explicit `mode:` always (`restart` for motion, `queued` for
  sequential, `single` for one-shot, `parallel` for independent);
  `continue_on_error: true` on non-critical steps; native constructs before Jinja2.
- **Room holds:** check the room's hold boolean before room-specific actions —
  `input_boolean.{room}room_stopautomation` or `input_boolean.toggle_hold{area}`.
- **Refactoring:** grep every consumer first, change, then verify zero remaining
  references. `ha_deep_search` matches names only, **not** entity IDs inside
  triggers and actions — it will not find broken references for you.

### Version notes that bite

- HA 2026.7 removed the `color_temp` (mireds) parameter and attribute. Use
  `color_temp_kelvin`. The `color_mode` *value* is still literally `color_temp`.

---

## The task board

The board is read **and** written only through its REST API at
`http://host.docker.internal:3001` (`ha-task-server` container). Never use the
`mssql` MCP (`task_*`, `execute_query`, `execute_statement`, `run_sql_file`) or any
SQL against the `TaskManager` DB for board work.

- Read: `GET /api/tasks[?status=&agent=&severity=&category=&q=]`, `GET /api/tasks/:id`
  (includes `due_date`, `blocked_by`), `GET /api/tasks/stats`.
- Write: `POST /api/tasks`, `PUT /api/tasks/:id` (use `notes_append` for progress
  notes), `POST /api/tasks/:id/block` (waiting on something outside the board),
  `POST /api/tasks/:id/archive`.
- Full endpoint list: the `ha-task-pipeline` skill, §8.

If the API can't do what you need, say whether it's a **gap in an existing API** or a
**missing API**, file a `Task API:` feature task, and work around it via the API.

---

## Git

- Commit prefixes: `[automation]`, `[script]`, `[fix]`, `[dashboard]`, `[config]`,
  `[agents]`, `[docs]`.
- **Never commit:** `secrets.yaml`, `.storage/`, `home-assistant_v2.db`, or
  anything under `_bmad/bmm/knowledge/inventory/raw/` — those contain tokens,
  keys and internal addresses.
