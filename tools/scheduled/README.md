# Scheduled loops (triggers)

The **trigger** part of the loop-engineering model (see
[`_bmad/bmm/knowledge/loop-engineering.md`](../../_bmad/bmm/knowledge/loop-engineering.md)).
These turn manual agent workflows into real loops that start on their own.

Because the agents depend on **local** MCP servers (`ha-mcp` → `homeassistant.local`,
the task board REST API → `localhost:3001`, `github`), the trigger must run **on Sharon's PC** — not as a
cloud routine, which can't reach the local network.

## Reviver health sweep

A daily, **read-only** "PR babysitter / CI health" loop: runs Watchman + Zigbee + runtime
errors via MCP and opens **draft PRs/Issues** in the HA config repo. It never edits live HA
config — the fix step stays behind the existing human-review (draft PR) gate.

| File | Purpose |
|------|---------|
| `reviver-health-prompt.md` | The `/goal` contract the headless run executes (version-controlled, editable) |
| `reviver-health-sweep.ps1` | Launcher — runs `claude` headless as the Reviver. `-DryRun` = audit only, no GitHub writes |
| `register-task.ps1` | Installs/removes the Windows Scheduled Task that fires the launcher |
| `logs/` | Per-run logs + last-success markers (gitignored) |

### Setup

```powershell
# 1. Safe test first — read-only audit, creates nothing:
pwsh -File tools/scheduled/reviver-health-sweep.ps1 -DryRun

# 2. Once the dry run looks right, install the daily trigger (08:17 local by default):
pwsh -File tools/scheduled/register-task.ps1

# 3. Force one real run through the scheduler to confirm it fires:
Start-ScheduledTask -TaskName "HA_Agent - Reviver Health Sweep"

# Remove it later:
pwsh -File tools/scheduled/register-task.ps1 -Remove
```

## Watchman → Tix board sweep

A **weekly** loop that runs a Watchman report and opens NEW **Tix board tasks** (the
board REST API at `:3001`, via `tools/board.js`) for findings not already tracked.
Read-only on Home Assistant; its only writes are board create calls (`tools/board.js create`) (dedup'd, so it
never creates a duplicate of an existing task). Distinct from the GitHub-targeted health
sweep above — this one feeds the Tix board, not the repo.

The Scheduled Task fires **daily at 10:00** as a heartbeat, but the launcher only runs the
real action once `IntervalDays` (default 7) have elapsed since the last success, tracked by
`logs/watchman-board.last-success`. So if the PC is off on the due day, the next morning
catches up — without firing more than ~weekly.

| File | Purpose |
|------|---------|
| `watchman-board-prompt.md` | The `/goal` contract (Watchman → board, dedup, board-only writes) |
| `watchman-board-sweep.ps1` | Launcher — `-DryRun` (create nothing), `-Force` (bypass the weekly gate), `-IntervalDays`, `-Model` |
| `register-watchman-board-task.ps1` | Installs/removes the daily-10:00 Windows Scheduled Task |

```powershell
# 1. Safe test first — full audit + dedup, creates nothing on the board:
pwsh -File tools/scheduled/watchman-board-sweep.ps1 -DryRun

# 2. Install the daily-10:00 trigger (real action gated to weekly):
pwsh -File tools/scheduled/register-watchman-board-task.ps1

# 3. Force one real run now (bypasses the weekly gate):
pwsh -File tools/scheduled/watchman-board-sweep.ps1 -Force

# Remove it later:
pwsh -File tools/scheduled/register-watchman-board-task.ps1 -Remove
```

## Housekeeper → Tix board sweep

A **weekly** loop that turns [HA-Housekeeper](https://github.com/bertel2020/HA-Housekeeper)
findings (broken references, not-loaded integrations, unused automations) into **Tix board
tasks**. Same shape as the Watchman sweep above, with one difference: the data comes from a
deterministic collector, `housekeeper-findings.js`, because Housekeeper exposes its finding
list only over the admin websocket (`ha_housekeeper/inventory`), which ha-mcp can't reach.

The collector is **read-only** (allowlist: `inventory`, `scan`, `status`; never `plan_*`,
`ignore`, `mark_*`), drops findings Sharon silenced (`housekeeper_ignore` label / kept on
purpose / snoozed) and groups the rest by root cause (52 broken refs → ~29 groups). Each group
carries a `dedup_key` (`hk:<classification>:<root id>`) that the agent writes into the task
description. **Dedup is cross-source**: a group is skipped if any non-archived task — Watchman
ones included — carries the key or names the same entity id. Budget: 15 new tasks per run;
the rest drain over later weeks.

Fires **daily at 10:45** (heartbeat, gated to ~weekly via `logs/housekeeper-board.last-success`),
so it never overlaps Watchman (10:00) or the upgrade check (11:30).

| File | Purpose |
|------|---------|
| `housekeeper-findings.js` | Collector — `--pretty`, `--scan` (fresh scan first), `--raw` (debug dump). Needs `HASS_TOKEN` (env, `tools/scheduled/.env` or repo `.env`) |
| `housekeeper-board-prompt.md` | The `/goal` contract (findings → board, cross-source dedup, board-only writes) |
| `housekeeper-board-sweep.ps1` | Launcher — `-DryRun`, `-Force`, `-IntervalDays`, `-Model` |
| `register-housekeeper-board-task.ps1` | Installs/removes the daily-10:45 Windows Scheduled Task |

```powershell
node tools/scheduled/housekeeper-findings.js --pretty            # inspect the collector output
pwsh -File tools/scheduled/housekeeper-board-sweep.ps1 -DryRun   # full audit + dedup, creates nothing
pwsh -File tools/scheduled/housekeeper-board-sweep.ps1 -Force    # one real run (rerun => 0 new)
pwsh -File tools/scheduled/register-housekeeper-board-task.ps1   # install the trigger
```

## Stack upgrade check

A **weekly** loop that surveys the self-hosted stack for available upgrades and opens a Tix
board task — carrying a researched upgrade plan — for anything not already tracked. Strictly
**detect-and-plan**: read-only on every system, and the only writes are board create
calls. Nothing is upgraded, restarted or snapshotted by the run; Sharon applies the upgrade
behind the normal human-review gate.

Same heartbeat design as the Watchman sweep: the Scheduled Task fires **daily at 11:30**,
but the launcher only runs the real action once `IntervalDays` (default 7) have elapsed
since the last success, tracked by `logs/upgrade-check.last-success`. If the PC is off on
the due day, the next morning catches up.

**In scope (~25 components):** Proxmox VE, HA Core / OS / Supervisor, all HA add-ons,
Frigate **server**, Immich, Pi-hole (core/web/FTL).
**Out of scope:** HACS integrations and cards, and all device firmware (Shelly / ZHA / MQTT
/ Reolink / SMLIGHT / Matter) — high volume, low stakes. Widen the scope by editing the
prompt's Scope section.

| File | Purpose |
|------|---------|
| `upgrade-check-prompt.md` | The `/goal` contract (survey → research → plan → dedup → board-only writes) |
| `stack-versions.js` | Deterministic collector for Proxmox / Immich / Pi-hole / **ha-mcp** — the components `ha_get_updates` can't answer for. Prints JSON |
| `upgrade-check-sweep.ps1` | Launcher — `-DryRun` (create nothing), `-Force` (bypass the weekly gate), `-IntervalDays`, `-Model` |
| `register-upgrade-check-task.ps1` | Installs/removes the daily-11:30 Windows Scheduled Task |

Version sources split cleanly in two: everything on the HA side (Core/OS/Supervisor,
add-ons, and the Frigate server via `update.frigate_server`) comes from a single
`ha_get_updates` MCP call, so it is **not** duplicated in the collector. Only Proxmox,
Immich, Pi-hole and ha-mcp need direct HTTP.

### Why ha-mcp is collected here and not left to `ha_get_updates`

ha-mcp is the add-on every agent in this project talks to, and it can fall behind in **two
independent ways that look identical from Home Assistant**:

- the **add-on** is older than what the store offers → a normal update, and
- the **Supervisor store cache** is older than what upstream publishes → HA reports
  *"no update available"* while being many releases behind.

The second case is invisible to `ha_get_updates`, which only ever sees the store's view.
That is exactly how this instance sat on **7.3.0** while upstream shipped 7.14.2 and then
8.0.0 — every HA-side check said "up to date". So the collector reports three versions:

| Field | Meaning |
|-------|---------|
| `current_version` | installed on the HA instance right now |
| `store_version` | what HA's add-on store is currently offering |
| `latest_version` | what upstream `master` publishes (`homeassistant-addon/config.yaml`) |

`store_cache_stale: true` means a **store refresh** is needed (Settings → Add-ons → ⋮ →
Check for updates) *before* any add-on update — a different fix from a plain upgrade, so
`action_required` names which one applies.

`latest_version` is fetched from public `raw.githubusercontent.com` and needs **no
credentials**, so the upstream-drift signal still works on a host with no `.env`. The
installed and store versions need `HASS_TOKEN` (or `HA_TOKEN`) in `.env`; without it they
come back `null` with a `note` rather than failing the component. `HA_BASE_URL` overrides
the default `http://homeassistant.local:8123`.

> HA blocks the `/api/hassio/*` Supervisor proxy for long-lived tokens (401), so the
> `update.home_assistant_mcp_server_update` entity is the only credential-friendly route
> to the installed add-on version. Don't "fix" this by reaching for `/api/hassio/addons/…`.

### Credentials — `tools/scheduled/.env`

The collector reads `tools/scheduled/.env`, which is **gitignored — never commit it**.
Without it the run still works, but Proxmox / Immich / Pi-hole report as *unavailable* and
only the HA-side components are checked. Create it with:

```ini
# --- Proxmox VE ---
# API token: Datacenter -> Permissions -> API Tokens. PVEAuditor on / is enough (read-only).
PROXMOX_HOST=192.168.68.180
PROXMOX_NODE=HOME-LAB
PROXMOX_TOKEN_ID=root@pam!upgrade-check
PROXMOX_TOKEN_SECRET=
PROXMOX_INSECURE=1          # PVE ships a self-signed cert; 0 only if you installed a valid one

# --- Immich ---
# Reuse the key from the immich MCP server, or mint one: Account Settings -> API Keys.
IMMICH_BASE_URL=http://192.168.68.82:2283
IMMICH_API_KEY=

# --- Pi-hole (v6) ---
# Needs an *app password*, not the admin password:
#   Pi-hole UI -> Settings -> Web Interface / API -> Basic -> App password
PIHOLE_BASE_URL=http://192.168.68.29
PIHOLE_PASSWORD=

# --- GitHub (optional) ---
# Only used to look up the latest Immich release. Unauthenticated is 60 req/hr per IP,
# plenty for a weekly run — set this only if you hit rate limits. No scopes needed.
GITHUB_TOKEN=
```

Proxmox reads the node's **cached** apt list; it never POSTs to `/apt/update` to refresh it,
since that would be a write to the hypervisor. Proxmox refreshes that cache daily on its
own, so the view can be up to a day stale — the correct trade for staying read-only.

### Setup

```powershell
# 1. Collector alone — no LLM, no board writes. Confirm each component reports a version.
node tools/scheduled/stack-versions.js --pretty

# 2. Safe test — full survey + research + dedup, creates nothing on the board:
pwsh -File tools/scheduled/upgrade-check-sweep.ps1 -DryRun

# 3. Install the daily-11:30 trigger (real action gated to weekly):
pwsh -File tools/scheduled/register-upgrade-check-task.ps1

# 4. Force one real run now (bypasses the weekly gate):
pwsh -File tools/scheduled/upgrade-check-sweep.ps1 -Force

# Remove it later:
pwsh -File tools/scheduled/register-upgrade-check-task.ps1 -Remove
```

Created tasks carry `source = scheduled:upgrade-check` and are titled
`Upgrade <Component>: <current> → <latest>`. Both are load-bearing: next week's dedup
matches on the component name in the title, so a component already tracked by a
non-terminal task never gets a second one.

## Agent golden-task eval (regression verifier)

A **nightly** read-only loop that replays a fixed set of golden tasks
(`golden-tasks.json`) through the live orchestrator's `/api/agent-stream` and
fails if an agent stops calling its expected tools — the verifier half of the
agent-improvement loop. It mutates nothing (every task runs `write=0 chain=0`);
results land in `logs/eval-agents-*.log` and the exit code is non-zero on any
failure. Requires the orchestrator running on the host (`:3002`).

| File | Purpose |
|------|---------|
| `golden-tasks.json` | The golden task set: prompt + `expectAnyTool` per agent |
| `eval-agents.js` | Runner — replays tasks over SSE, checks tool-calls, writes the log |
| `register-eval-task.ps1` | Installs/removes the daily-03:00 Windows Scheduled Task |

```powershell
# Run it now (orchestrator must be up on :3002):
node tools/scheduled/eval-agents.js

# Install the nightly-03:00 trigger:
pwsh -File tools/scheduled/register-eval-task.ps1

# Remove it later:
pwsh -File tools/scheduled/register-eval-task.ps1 -Remove
```

## Requirements / notes

- **`HASS_TOKEN`** must be set as a *user* environment variable (the same one Claude Code
  uses). The task runs as the logged-on user so it inherits that env and local-network access.
- The task uses `-LogonType Interactive`, so it runs **while Sharon is logged on**. If you
  need it to run while logged off, switch the principal in `register-task.ps1` and store the
  token where the non-interactive session can read it (do **not** commit it).
- Safety: the run uses `--permission-mode bypassPermissions` (unattended), but read-only
  behavior is enforced by the prompt contract and the Reviver role, and local `Edit`/`Write`
  tools are disallowed. The dry run is the place to verify this before scheduling.
