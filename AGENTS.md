# AGENTS.md

Cross-tool agent instructions for the **BMAD HA system**. This is the tool-neutral
companion to [`CLAUDE.md`](CLAUDE.md): Claude Code reads `CLAUDE.md`, while VS Code
Copilot agents (CLI/Cloud) and other AGENTS.md-aware tools read this file. The two are
kept in sync — `CLAUDE.md` is the full Claude-specific source of truth, `AGENTS.md` is the
shared subset every agent must honor.

## Project Overview

A BMAD-METHOD project with specialized AI agents that manage Sharon's Home Assistant system.

- **HA Instance:** http://homeassistant.local:8123/
- **Platform:** Home Assistant OS on Proxmox VM 102 (node `HOME-LAB`, 2 vCPU / 12 GB RAM). Migrated from RPi4 on 2026-04-16.
- **Location:** Hod HaSharon, Israel | Timezone: Asia/Jerusalem
- **Scale:** 121 automations, 104 scripts, 2,600+ entities, 14 areas
- **HA Config Local:** `E:\GitHub\Home-Assistant_Config` (no GitHub mirror yet — the live HA instance is sole source of truth)
- **Language:** Hebrew primary, English secondary — but automation & script names (`alias`) are **English only, no emoji, prefixed with the Area** (e.g. `Outdoor Hallway Doorbell TV Popup`), with the matching registry area

## ⛔ CRITICAL — Live-Instance-First Workflow (the #1 rule)

**The live HA instance is the source of truth. No GitHub mirror exists yet.**

The files in `_bmad/bmm/knowledge/inventory/raw/` (especially `lovelace.dashboard_*`) are
**point-in-time snapshots**. They are NOT live. Sharon edits HA directly via the UI — the
local snapshot can be weeks behind.

**BEFORE editing any `lovelace.dashboard_*` file you MUST:**
1. Pull the current version from the live HA instance via `tools/pull_dashboard.js` (or read live config via MCP)
2. Overwrite the local snapshot with the live version
3. THEN apply your changes
4. THEN push back with `tools/push_dashboard.js`

**Skipping step 1 will silently overwrite Sharon's recent changes. This has happened — do not repeat it.**

For any config change: compare the local repo with the live HA config (via MCP) first. If
they differ, show the diff and ask Sharon which version to keep. Always show YAML before
applying and get explicit confirmation.

## The Agents

Personas are defined in `_bmad/bmm/agents/` and surfaced to each tool through thin wrappers:
Claude Code uses `.claude/skills/ha-*/SKILL.md`; VS Code Copilot uses `.github/agents/*.agent.md`.

| Persona | Name | Purpose | Model |
|---------|------|---------|-------|
| Dashboard Designer | Noa | Lovelace dashboards, Mushroom cards, Hebrew RTL, glassmorphism | sonnet |
| Developer | Dev | Automations, scripts, bug fixes, version control, watchman PRs | sonnet |
| Reviver | Watch | Watchman reports, entity health, GitHub Issues/PRs | sonnet |
| Reviewer | Quinn-HA | Review watchman PRs, validate config, approve/reject | opus |
| Task Manager | Tix | BMAD pipeline task queue (triage, routing, reporting) | sonnet (haiku OK for board chores) |

Each agent must, on activation: load `_bmad/bmm/config.yaml` (session variables like
`{user_name}`, `{communication_language}`, `{ha_config_repo}`), load its mapped knowledge
files from `_bmad/bmm/knowledge/`, connect to HA via MCP, then present a numbered menu and
**wait for input — never auto-execute**.

## MCP Connection

- **ha-mcp** (primary): entity states, service calls, dashboard CRUD, automation management
- **homeassistant** (fallback): HA native MCP / Assist pipeline tools
- **proxmox** (stdio): Proxmox VE management — VM/LXC lifecycle, snapshots, storage
- **mssql**: TaskManager DB — used only by the orchestrator's eval; agents use the board REST API
- Plus `github`, `context7`, `tavily`, `ssh`, `playwright`, `immich`

In Claude Code, `immich`, `playwright`, `ssh`, `tavily`, `ha-mcp-alternative` and `mssql` are
disabled for interactive sessions (`.claude/settings.local.json`) to keep starting context small;
enable one on demand via `/mcp`.

Claude Code reads MCP servers from `.mcp.json`. VS Code Copilot agents read them from
`.vscode/mcp.json`, which is **secret-free** — credentials are prompted via `${input:...}`
on first launch, never committed.

## Git Workflow

1. **Before any config change:** compare local repo with live HA config via MCP; ask Sharon if they differ.
2. **Sharon may edit directly in HA** via UI / File Editor — always check for drift.
3. **After changes:** commit locally (push when a GitHub remote is created).
4. **Commit prefixes:** `[automation]`, `[script]`, `[fix]`, `[dashboard]`, `[config]`, `[agents]`, `[docs]`
5. **Never commit:** `secrets.yaml`, `.storage/`, `home-assistant_v2.db`, `.env`, raw inventory snapshots, `.mcp.json`, `.vscode/mcp.json` — and never paste tokens/passwords into tracked files.

## Cross-Agent Handoff — PR-Driven Pipeline

Agents don't call each other directly; Sharon orchestrates. Primary flow uses GitHub PRs:

1. **Reviver** runs Watchman → creates draft PRs (critical/high/medium) or Issues (low)
2. **Developer** picks up a draft PR → implements the fix → marks ready for review
3. **Reviewer** validates via MCP + checklist → approves or requests changes
4. **Sharon** merges approved PRs

Handoff note format: `HANDOFF → [target-agent]: [task description]`

## Task Board Access Rules (mandatory)

1. Read the board through the REST API only (`http://localhost:3001/api/...`), never via SQL or the `mssql` MCP.
2. Write to the board through the REST API only. Never change the board by calling SQL Server directly (sqlcmd, execute_statement, run_sql_file, scripts).
3. Report API gaps: a *gap in an existing API* (endpoint lacks a field, filter or behaviour) or a *missing API* (no endpoint). Create a `Task API:` feature task for it and work around it via the API, not SQL.

## Loop Engineering

Run repeatable work as **loops**, not hand-typed prompts. This harness already has 5 of the 6
loop parts (written-down context, MCP tool reach, an independent Reviewer, the Tix board as
on-disk state); the missing part is a **trigger** — the PR pipeline above is a loop, just
human-paced. Define loopable tasks as a contract: **end state · evidence (live MCP check) ·
constraints · budget**. Cost is iterations, not tokens. Don't loop one-shot/exploratory/
uncheckable work. ⛔ Any loop that could edit HA config MUST pull live state first and route
the edit through the human-review (draft PR) gate — never edit live config unattended.
First trigger: the orchestrator's **free-model runner** (`FREE_RUNNER=1`) works eligible board
tasks read-only with OpenRouter `:free` models ($0) and posts proposals for review.
Full details: `_bmad/bmm/knowledge/loop-engineering.md`.

**Context & cost discipline:** every model call re-reads the whole conversation, so cost is
the area under the context curve. Default to the cheaper model (Sonnet; Opus only for the
Reviewer and genuinely hard work), keep one task per session, and at ~150K context hand off
to a fresh session via a short note in `.claude/handoffs/`. Review is **risk-tiered**
(`_bmad/bmm/checklists/review-risk-tiers.md`): tag handoffs `HANDOFF → ha-reviewer: [risk:low|medium|high] …`.

## Key Conventions

- **Notifications:** use `script.smart_announcement_universal_notifier` (not direct TTS)
- **Tuya devices:** prefer `tuya_local` entity over `tuya` cloud entity
- **Room automation:** check the room hold boolean before room-specific actions
- **Automations:** `continue_on_error: true`, explicit `mode:`, native constructs before Jinja2 templates
- **Entity references:** prefer `entity_id` over `device_id` (except Z2M device triggers)

## Versioning

CalVer `YYYY.MM.DD.Minor` (e.g., `2026.06.06.0`). Minor starts at `0` and increments for
multiple same-day releases. Update **Version** and **Release Date** in `README.md` on release.

See `_bmad/bmm/knowledge/` for full coding conventions, dashboard rules, and system overview.
