# Task Management Knowledge — HA Task Manager (Tix)

This file is loaded by the `ha-task-manager` agent at activation. It defines the rules
Tix uses for triage, routing, status management, and pipeline health reporting.

---

## 1. Severity Definitions and Escalation Rules

| Severity | Meaning | Escalation | Model | Target Resolution |
|----------|---------|-----------|-------|-------------------|
| **critical** | Pipeline-blocking. HA system broken, automation affecting safety/security, or data loss risk. | Surface to `{user_name}` immediately before routing. | opus | Same session |
| **high** | Broken automation, dead entity reference, failing script, regression in active flow. | Assign to primary agent. Flag in pipeline report. | opus | Within 2 sessions |
| **medium** | Watchman finding, dashboard card broken, non-critical config issue, minor regression. | Assign to primary agent. Normal queue. | sonnet | Within the week |
| **low** | Cleanup, orphaned helper, cosmetic dashboard issue, housekeeping. | Assign to primary agent. Low priority. | sonnet | No urgency |

**Escalation rule for critical tasks:**
Before any routing, add to the task `notes` field:
```
ESCALATED: Flagged to {user_name} — {current ISO timestamp}
```
Then surface the task at the top of any triage or report output.

---

## 2. Status Progression

Valid transitions:

```
open
 │
 ├──► in-progress ──► done
 │         │
 │         ├──► dismissed   (decided not to implement)
 │         └──► ignored     (acknowledged, no action, may revisit later)
 │
 ├──► planned              (scheduled for a future session, not yet active)
 │
 └──► dismissed            (closed before starting — won't fix)

done / dismissed / ignored / planned
 └──► archived             (terminal state — set only by CL cleanup)
```

**Rules:**
- Never skip `in-progress` when moving to `done` unless the fix was trivially confirmed in the same breath.
- `dismissed` = decided not to implement. `ignored` = acknowledged but deprioritized indefinitely.
- `archived` is terminal. Only the CL (Cleanup) menu item should set this in bulk.
- Moving backwards (e.g., `done` → `in-progress`) is allowed if a regression is discovered.

---

## 3. Category-to-Agent Routing Table

Used by AT (Auto-Triage) to assign `unassigned` tasks.

| Category | Primary Agent | Escalation Agent | Escalation Condition |
|----------|--------------|-----------------|----------------------|
| automation | ha-developer | ha-reviewer | severity = critical |
| script | ha-developer | ha-reviewer | severity = high or critical |
| fix | ha-developer | ha-reviewer | severity = high or critical |
| dashboard | ha-dashboard-designer | ha-developer | config-level errors only |
| config | ha-developer | ha-reviewer | severity = critical |

**Secondary model override:** When escalating to `ha-reviewer`, also set `model = opus`.

---

## 4. Model Selection

| Severity | Agent has model=unassigned? | Assign model |
|----------|-----------------------------|-------------|
| critical | yes | opus |
| high | yes | opus |
| medium | yes | sonnet |
| low | yes | sonnet |
| any | no (already set) | leave unchanged |

---

## 5. Pipeline Health Thresholds

Calculate pipeline health after every `PR` (Pipeline Report) invocation.

| Metric | Healthy | Warning | Critical Pipeline |
|--------|---------|---------|-------------------|
| `critical_open` | 0 | ≥ 1 | ≥ 3 |
| Active tasks (non-terminal) | < 20 | 20–40 | > 40 |
| `unassigned` active tasks | 0 | 1–5 | > 5 |
| Throughput (done / total × 100) | ≥ 60 % | 40–59 % | < 40 % |

**Throughput formula:**
```
throughput = (count of done tasks / total tasks) × 100
```
Only count tasks that exist — an empty board is reported as N/A, not 100 %.

**Unassigned reminder:** If `unassigned > 5` at activation time, remind `{user_name}` to run
`[AT] Auto-Triage` before proceeding with other work.

---

## 6. Auto-Triage Algorithm (step-by-step)

Tix follows this deterministic sequence for AT:

1. **Fetch ALL tasks** with `GET /api/tasks` (no filter). Store as `all_tasks`.
2. **Identify candidates:** filter `all_tasks` where `status = open` AND `agent = unassigned`.
   Call this `candidates`.
3. **Surface criticals first:** For each `candidate` where `severity = critical`:
   - Inform `{user_name}` immediately.
   - Append escalation note to `candidate.notes`.
4. **Apply routing table:** For each `candidate`:
   - Look up `candidate.category` in the routing table.
   - Determine `primary_agent` and whether escalation applies.
   - Set `candidate.agent` to `primary_agent` (or escalation agent if condition met).
   - If model is still `unassigned`, set it per the model selection table.
5. **Show diff table** — display proposed assignments before writing:
   ```
   | ID    | Title           | Severity | Category | → Agent          | → Model |
   |-------|-----------------|----------|----------|-----------------|---------|
   | T012  | Fix motion lamp | high     | fix      | ha-reviewer     | opus    |
   | T015  | Dashboard card  | medium   | dashboard| ha-dashboard-.. | sonnet  |
   ```
6. **Confirm:** Ask `{user_name}` for explicit `y/n` confirmation.
7. **Write atomically:** Merge `candidates` back into `all_tasks` (replace by ID). Then
   send `PUT /api/tasks` with the full `all_tasks` array (or one `PUT /api/tasks/:id` per candidate).
   **Never import only the candidate subset** — that would wipe other tasks.
8. **Confirm result:** Call `GET /api/tasks/stats` and display updated counts.

---

## 7. Cleanup Algorithm (CL)

1. Fetch all tasks via `GET /api/tasks`.
2. Identify candidates: `status` is `done` OR `dismissed`, AND
   `updated_at` is more than 7 days before now (compare ISO timestamps).
3. Display count and table of candidates to `{user_name}`.
4. Ask for explicit `y/n` confirmation.
5. On yes: call `POST /api/tasks/:id/archive` `{ archived_reason: "cleanup" }` for each candidate.

---

## 8. Task Operations Quick Reference

> ⛔ **Board access rule (2026-12-02): REST API only.** Read and write the board via `http://localhost:3001/api/...` (section below). Never touch SQL Server directly for board work. The MCP table below is legacy reference only. If the API lacks a capability, classify it as a **gap in an existing API** or a **missing API**, create a `Task API:` feature task, and work around it via the API. Check the `/api/x/*` extension routes (Board extensions section below) before calling something missing.

### Legacy: mssql MCP tools (do NOT use for board work; kept for reference)

| MCP Tool | Purpose | Required params | Optional params |
|----------|---------|-----------------|-----------------|
| `task_list` | List/filter tasks | — | status, agent, severity, category, q |
| `task_get` | Fetch one task | id | — |
| `task_create` | Create task, auto-assigns ID | title | description, severity, category, status, agent, model, source, plan, notes |
| `task_update` | Partial update (omitted = unchanged) | id | any other field |
| `task_archive` | Move to archive | id | archived_reason (manual\|cleanup\|bulk-replace) |
| `task_delete` | Soft delete (restorable), prefer task_archive | id | — |
| `task_stats` | Pipeline health counts + breakdowns | — | — |
| `task_bulk_import` | Atomic replace all tasks | tasks (array) | — |
| `task_archive_list` | List archived tasks | — | — |
| `task_audit` | Column-level audit trail | task_id | — |

### Primary: REST API (the only supported board interface)

**Default URL:** `http://localhost:3001` — served by the always-on `ha-task-server` Docker
container (auto-starts with Docker Desktop; no manual start needed). If it's down, bring it back
with `docker start ha-task-server`.

| Verb | Path | Purpose |
|------|------|---------|
| GET | `/api/tasks` | All tasks. Supports `?status=`, `?agent=`, `?severity=`, `?category=`, `?q=` |
| GET | `/api/tasks/stats` | Summary: total, active, critical_open, unassigned, by_status/severity/agent/category |
| POST | `/api/tasks` | Create. `title` required. Enum validation enforced. |
| GET | `/api/tasks/:id` | One task, including `due_date` and `blocked_by` (same shape as MCP `task_get`). |
| PUT | `/api/tasks/:id` | Update single task. Enum validation enforced. **`notes_append`** (string) appends a note atomically instead of replacing `notes`. Use it for every progress note. |
| POST | `/api/tasks/:id/archive` | Archive, `{archived_reason: manual\|cleanup\|bulk-replace}`. Restore: `POST /api/backups/<name>/restore`. |
| POST | `/api/tasks/:id/block` | Temporarily blocked on something outside the board (part on order, physical test): `{reason, days?: 7, until?: 'YYYY-MM-DD'}`. Sets the due date to the re-check date and appends a `[BLOCKED until …]` note. The board marks it overdue when the date passes. Unblock: `PUT /api/x/due/:id {due_date:null}` + a note. Blocked by another *task*: `PUT /api/tasks/:id/blocked-by`. |
| POST | `/api/tasks/:id/solution` | Save a solution `{solution, provider, model?, status}`. |
| PUT | `/api/x/due/:id` | Set/clear due date `{due_date: 'YYYY-MM-DD' \| null}`. |
| GET | `/api/x/history/:id` | Column-level audit trail. |
| DELETE | `/api/tasks/:id` | Soft delete: archived as `deleted`, restorable (prefer archive via CL). |
| PUT | `/api/tasks` | Bulk replace entire array. Used by AT and CL. |

## Service & deploy

- **`ha-task-server` Docker container** — the always-on board at `http://localhost:3001` (web UI + REST API), running on the Windows PC via Docker Desktop and reaching host SQL Server through `host.docker.internal`. Source: `services/ha-task-server/` (Dockerfile + docker-compose.yml); password in the gitignored `services/ha-task-server/.env`.
- **Deploy/rebuild:** `pwsh -File services/ha-task-server/deploy.ps1`. The console HTML (`_bmad/bmm/tasks/ha-agents.html`, `ha-tasks.html`) and `config.yaml` are COPYed into the image at build time, so UI/config changes only reach `:3001` after a rebuild. The script locates `docker.exe`, puts `docker-credential-desktop` + `git.exe` on PATH (without them the build fails with "error getting credentials"), runs `docker compose up -d --build`, waits for healthy, and verifies the new markers are served. `restart: unless-stopped` → auto-starts with Docker Desktop.
  - By hand: `docker compose -f services/ha-task-server/docker-compose.yml up -d --build`.
  - The host orchestrator on `:3002` (`node launch.js`) is **not** containerized — restart it separately for backend changes (`server.js`, `providers.js`, `agents.js`, `handoff.js`, `db.js`).
- `tools/task-server.js` picks its DB driver by env: TCP `mssql` when `MSSQL_SERVER` is set (container), else named-pipe `msnodesqlv8` (Windows host).
- **Pages and side menu:** `/` board, `/agents` console, `/settings`, `/changelog`. Each page loads `sidenav.js` (shared left menu with relative links, so it also works behind the HA ingress panel). New pages must be COPYed in the Dockerfile and include `sidenav.js` + `footer.js`.
- **Settings screen (`/settings`):** on/off switches for host features, served by the orchestrator: `GET :3002/api/features`, `POST :3002/api/features/:key {enabled?, settings?}` (free_runner + `interval_min`, warm_pool, telemetry). The switches take effect without a restart and are saved in the gitignored `services/ha-agent-orchestrator/data/features.json`, which overrides `.env`. It also enables or disables the `HA_Agent *` scheduled jobs (`POST :3002/api/scheduled/tasks/enabled {name, enabled}`). The board container's own features (HA notifications, Gitea sync) are shown read-only via `GET /api/x/features`; they are changed through the container env and a redeploy.
- The `mssql` MCP server (stdio, `HA_Task_DBAccess` login) still exists for the orchestrator's golden-task eval, but is **disabled for interactive sessions** — agents use the REST API only (see CLAUDE.md access rules).

## Board extensions (migrations 16 and 17, 2026-11-29)

- **Blocked by:** `PUT /api/tasks/:id/blocked-by`; `GET /api/tasks/:id` returns `blocked_by`, `GET /api/tasks/links` lists all. Do not implement a task with an open blocker. Blocked on something outside the board: `POST /api/tasks/:id/block`.
- **Due dates:** `PUT /api/x/due/:id`; `GET /api/tasks/:id` returns `due_date`, `GET /api/x/due` lists all.
- **Templates and recurring tasks:** `/api/x/templates`; recurring tasks have source `recurring:<template_id>`.
- **Checklists:** `- [ ]` lines in plan, description or notes.
- **Search, saved views, history, agent cost, analytics:** `/api/x/search|views|history/:id|cost/:id|analytics`.
- **Agent cost (migration 18 columns):** `GET /api/x/cost/:id` = runs, tokens (incl. cache), `cost_usd` and a per-agent breakdown for one task (matched by `chat.AgentRuns.task_id`; untagged pre-18 runs fall back to a prompt mention, see `runs_by_prompt`). `GET /api/x/cost?status=done|<status>|all&since=YYYY-MM-DD&limit=100` = per-task rollup plus `summary.avg_cost_usd_per_task`. `/api/x/analytics` adds `cost_usd` per agent in `runs` and `cost_per_finished_task` (overall + `by_agent`). `cost_usd` is the CLI's estimate, NULL when unknown (non-claude-code providers, pre-18 runs). The orchestrator tags runs from `?task=T123` on `/api/agent-stream`, else the first T-ID in the prompt; chained hops inherit it.
- **Decisions (2026-12-10, no schema change):** an agent that needs Sharon to choose calls `POST /api/x/decision/:id {question, options:[{key?,label,detail?}] (2-4), recommended, context?, days?: 3, by?}`. That sets the task `in-progress`, sets the due date to the re-check date, appends `[BLOCKED until …]` + a `[DECISION NEEDED] {json}` note line, and posts `type:'decision'` to the HA webhook. Answer: `POST /api/x/decision/:id/answer {key} | {text}` (+ `by: ha|console|api`), which clears the due date, appends `[DECISION ANSWERED] {json}` and sets status `open`. `GET /api/x/decision/:id` → `{pending, history:[{asked, answer}]}`; `GET /api/x/decisions` → all pending. The `:3001/agents` console has a Decisions panel with answer buttons.
- **Free-model runner markers** (notes/description; the board has no tags): `[free-ok]` opts a task in, `[free-skip]` opts it out; the runner writes `[free-runner] claimed …`, `[free-runner] proposal …` and `[free-runner] GAVE UP …` (no re-pick after GAVE UP). See `services/ha-agent-orchestrator/free-runner.js` and `loop-engineering.md` § Loops we run.
- **Delete is a soft delete;** restore with `POST /api/backups/<id>/restore`.
- **Notifications:** `TASK_NOTIFY_WEBHOOK_URL` → `automation.task_board_notifications` (`tools/task-notifier.js`). Tapping the phone notification opens the HA panel `/tasks` (משימות), a hass_ingress `work_mode: ingress` proxy of `http://192.168.68.246:3001` (live `ingress.yaml`; reload with `ingress.reload`). The proxy serves the board under `/api/ingress/tasks/`, so **board front-end URLs (`ha-tasks.html`, `extras.js`, `footer.js`) must stay relative** (`api/...`, not `/api/...`). HA reaches the board only if the Windows firewall allows inbound TCP 3001 from the LAN.
- **Gitea sync (off until configured):** `tools/task-gitea.js`; env `GITEA_URL`, `GITEA_TOKEN`, `GITEA_WEBHOOK_SECRET` in `services/ha-task-server/.env`; linked tasks have source `gitea:<owner>/<repo>#<n>`.
