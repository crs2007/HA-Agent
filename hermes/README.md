# Hermes agents

The HA agents, ported to run on [Hermes Agent](https://hermes-agent.nousresearch.com)
in the `hermes` container (`E:\GitHub\Hermes`) instead of on the hand-built
orchestrator.

Hermes ships natively most of what `services/ha-agent-orchestrator/` implements by
hand — a provider-agnostic tool loop, MCP fan-out, a read/write gate, subagent
delegation, cron, and a dashboard. What was worth keeping from the BMAD agents is
the *content*: the personas, the HA conventions, the checklists.

## What lives where

| | |
|---|---|
| `profiles/<name>/SOUL.md` | Who the agent is and how it speaks. Nothing factual. |
| `profiles/<name>/config.yaml` | Model pin, which MCP servers it gets, its write gate, its quick commands. |
| `config/base.config.yaml` | Settings shared by every profile. |
| `config/mcp-servers.yaml` | Every MCP server, defined once. Secrets are `${env:VAR}` only. |
| `skills/` | The domain knowledge, loaded on demand. |
|  `AGENTS.md` | The facts: paths, ports, conventions, the live-instance-first rule. |

The split between `SOUL.md` and `AGENTS.md` is Hermes' own rule and it matters:
a soul that accumulates file paths and port numbers stops being a personality and
starts being a stale config file. Identity in the soul, facts in `AGENTS.md`,
detail in a skill.

## The agents

| Profile | Who | Model | Writes? |
|---|---|---|---|
| `default` | **House** — the family's Telegram assistant | `gemini-3.8-flash` | devices yes, config no |
| `noa` | **Noa** — dashboards | `gemini-3.1-pro-preview` | dashboards only |
| `dev` | **Dev** — automations, scripts, fixes | `gemini-3.1-pro-preview` | yes |
| `watch` | **Watch** — health sweeps | `gemini-3.8-flash` | no |
| `quinn` | **Quinn-HA** — review | `gemini-3.1-pro-preview` | no |
| `tix` | **Tix** — the task board | `gemini-3.8-flash` | board only |
| `orchestrator` | routes goals to agents | `gemini-3.1-pro-preview` | board only |

`house` deploys onto Hermes' `default` profile because that profile owns the
Telegram bot token. One gateway process, no `gateway.multiplex_profiles`, none of
its port-binding rules.

### Read-only is enforced, not requested

A soul saying "you are read-only" is a suggestion to a language model. The actual
gate is in `config.yaml`: `trust: untrusted` on the `ha-mcp` server (so any tool
without a `readOnlyHint` annotation needs approval) plus an explicit `tools.exclude`
list. If a write tool appears missing, that is deliberate — do not route around it
with a shell command or a REST call.

## Deploying

```powershell
pwsh -File hermes/deploy.ps1              # all profiles
pwsh -File hermes/deploy.ps1 -Profiles dev,quinn
```

**Skills are not deployed.** `skills.external_dirs` points at
`/opt/repo/hermes/skills`, so Hermes reads them in place off the read-only mount —
edit a skill in git, start a new session, done.

**Profiles are deployed**, because Hermes owns `/opt/data/profiles/<name>/`. For
each one, `deploy.ps1` creates the profile if missing, copies `SOUL.md`, then runs
`build-profile-config.py` to deep-merge our settings into the profile's existing
`config.yaml`. It deep-merges rather than overwrites because Hermes keeps hundreds
of its own defaults in that file.

The merge order, last wins:

1. the profile's existing `config.yaml` (Hermes' defaults — preserved)
2. `config/base.config.yaml`
3. the servers named in `x_mcp_servers`, expanded from `config/mcp-servers.yaml`
4. `profiles/<name>/config.yaml`

`x_mcp_servers` is our selector, not a Hermes key. It is expanded into
`mcp_servers` and stripped, so each profile connects only what it needs.

## Prerequisites

Both are one-time and neither is in git.

**1. The repo must be mounted read-only** in `E:\GitHub\Hermes\docker-compose.yml`:

```yaml
volumes:
  - hermes_data:/opt/data
  - E:/GitHub/HA_Agent:/opt/repo:ro
```

**2. `/opt/data/.env` must exist inside the container** with the MCP credentials:
`HASS_TOKEN`, `HA_MCP_PATH_TOKEN`, `GITHUB_TOKEN`, `MSSQL_PASSWORD`,
`TAVILY_API_KEY`, `CONTEXT7_API_KEY`. Values are in the repo-root `.mcp.json`.
It lives in the `hermes_data` volume, never in git. `deploy.ps1` warns if it is
missing or incomplete but does not create it.

## Notable ports of behaviour

**`ha-mcp` no longer goes through `mcp-remote`.** It is natively an HTTP MCP
endpoint, so Hermes connects with `url:` directly. The `mcp-remote` stdio proxy's
>30s cold start was the measured ceiling on golden-task scores; it is gone.

**The BMAD numbered menu is gone.** It required an interactive session and fought
one-shot and gateway invocation — the orchestrator had to add a prompt fragment
specifically to suppress it. The menu codes are `quick_commands` now: `/wr` on
`watch`, `/rp` on `quinn`, and so on.

**Handoffs are `delegate_task`, not `HANDOFF →` parsing.** No regex, no Stop hook.

## What this does not replace

- **The task board.** Tasks stay in SQL Server `TaskManager`, reached ONLY through
  the board REST API at `http://host.docker.internal:3001` for reads and writes
  (CLI: `/opt/repo/tools/board.js`). No SQL / `mssql` MCP for board work — see `AGENTS.md`.
  Hermes' own Kanban is not adopted.
- **`proxmox` and `immich` MCP.** Host-only runtimes (a Python venv and a dotnet
  project on `E:\`) with no container equivalent. That work stays in Claude Code
  on the Windows host until each is re-hosted as an HTTP MCP server.
- **`:3001`, `:3002` and the MSSQL schema.** All still running, untouched.
- **Filesystem access to the HA config.** There is none by design; every HA change
  goes through `ha-mcp`.

## The Kanban question

The most significant thing left on the table. Hermes' Kanban is a durable
SQLite-backed board whose dispatcher spawns `hermes -p <assignee>` as a real OS
process per task, with claim TTLs, crash reclaim, a review lane and a full audit
trail — the closest thing to today's Reviver → Developer → Reviewer → Sharon
pipeline, but automatic.

Adopting it would mean moving the board off SQL Server, which is why it was
deferred. Until then the orchestrator routes with `delegate_task`, whose children
are **not durable**: a restart strands in-flight work.
