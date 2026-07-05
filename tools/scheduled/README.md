# Scheduled loops (triggers)

The **trigger** part of the loop-engineering model (see
[`_bmad/bmm/knowledge/loop-engineering.md`](../../_bmad/bmm/knowledge/loop-engineering.md)).
These turn manual agent workflows into real loops that start on their own.

Because the agents depend on **local** MCP servers (`ha-mcp` → `homeassistant.local`,
`mssql` → local SQL Server, `github`), the trigger must run **on Sharon's PC** — not as a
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
`mssql` server — the items on the `:3001` Pipeline page) for findings not already tracked.
Read-only on Home Assistant; its only writes are board `task_create` calls (dedup'd, so it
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
