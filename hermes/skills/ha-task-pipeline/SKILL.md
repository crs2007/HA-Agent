---
name: ha-task-pipeline
description: The multi-agent task board: severity definitions, triage and routing rules, the status lifecycle, archival policy and pipeline health reporting. Use when triaging, routing, updating or reporting on tasks.
version: 1.0.0
author: HA_Agent
license: MIT
metadata:
  hermes:
    tags: [Task Management, Pipeline, Triage]
---

# Task Management Knowledge — HA Task Manager (Tix)

These are the rules for the task board. They define
Tix uses for triage, routing, status management, and pipeline health reporting.

---

## 1. Severity Definitions and Escalation Rules

| Severity | Meaning | Escalation | Model | Target Resolution |
|----------|---------|-----------|-------|-------------------|
| **critical** | Pipeline-blocking. HA system broken, automation affecting safety/security, or data loss risk. | Surface to Sharon immediately before routing. | — | Same session |
| **high** | Broken automation, dead entity reference, failing script, regression in active flow. | Assign to primary agent. Flag in pipeline report. | opus | Within 2 sessions |
| **medium** | Watchman finding, dashboard card broken, non-critical config issue, minor regression. | Assign to primary agent. Normal queue. | sonnet | Within the week |
| **low** | Cleanup, orphaned helper, cosmetic dashboard issue, housekeeping. | Assign to primary agent. Low priority. | sonnet | No urgency |

**Escalation rule for critical tasks:**
Before any routing, add to the task `notes` field:
```
ESCALATED: Flagged to Sharon — {current ISO timestamp}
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

**Unassigned reminder:** If `unassigned > 5`, raise it unprompted and offer to run
`[AT] Auto-Triage` before proceeding with other work.

---

## 6. Auto-Triage Algorithm (step-by-step)

Tix follows this deterministic sequence for AT:

1. **Fetch ALL tasks** with `GET /api/tasks` (no filter). Store as `all_tasks`.
2. **Identify candidates:** filter `all_tasks` where `status = open` AND `agent = unassigned`.
   Call this `candidates`.
3. **Surface criticals first:** For each `candidate` where `severity = critical`:
   - Inform Sharon immediately.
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
6. **Confirm:** Ask Sharon for explicit `y/n` confirmation.
7. **Write atomically:** Merge `candidates` back into `all_tasks` (replace by ID). Then
   send `PUT /api/tasks` with the full `all_tasks` array (or one `PUT /api/tasks/:id` per candidate).
   **Never import only the candidate subset** — that would wipe other tasks.
8. **Confirm result:** Call `GET /api/tasks/stats` and display updated counts.

---

## 7. Cleanup Algorithm (CL)

1. Fetch all tasks via `GET /api/tasks`.
2. Identify candidates: `status` is `done` OR `dismissed`, AND
   `updated_at` is more than 7 days before now (compare ISO timestamps).
3. Display count and table of candidates to Sharon.
4. Ask for explicit `y/n` confirmation.
5. On yes: call `POST /api/tasks/:id/archive` `{ archived_reason: "cleanup" }` for each candidate.

---

## 8. Task Operations Quick Reference

### REST API: the ONLY board interface

⛔ Read and write the board only through this API. Never use the `mssql` MCP or any SQL
against the TaskManager DB. If the API can't do something, call it a **gap in an existing API**
or a **missing API**, file a `Task API:` feature task, and work around it via the API.

**URL from this container:** `http://host.docker.internal:3001` (from the Windows host:
`http://localhost:3001`), served by the always-on `ha-task-server` Docker container.
CLI wrapper (repo is mounted read-only at `/opt/repo`): `TASK_BOARD_URL=http://host.docker.internal:3001 node /opt/repo/tools/board.js …`.

| Verb | Path | Purpose |
|------|------|---------|
| GET | `/api/tasks` | All tasks. Supports `?status=`, `?agent=`, `?severity=`, `?category=`, `?q=` |
| GET | `/api/tasks/stats` | Summary: total, active, critical_open, unassigned, by_status/severity/agent/category |
| GET | `/api/tasks/:id` | One task, including `due_date` and `blocked_by`. |
| POST | `/api/tasks` | Create. `title` required. Enum validation enforced. |
| PUT | `/api/tasks/:id` | Partial update. **`notes_append`** adds a note atomically. Use it for progress notes. |
| POST | `/api/tasks/:id/block` | Temporarily blocked on something outside the board `{reason, days?: 7, until?}`: sets the re-check due date + `[BLOCKED until …]` note. |
| PUT | `/api/tasks/:id/blocked-by` | Blocked by other tasks `{depends_on: ["T001"]}`. |
| POST | `/api/tasks/:id/archive` | Archive `{archived_reason: manual\|cleanup\|bulk-replace}`. |
| POST | `/api/tasks/:id/solution` | Save a solution `{solution, provider, model?, status}`. |
| PUT | `/api/x/due/:id` | Set/clear due date `{due_date: 'YYYY-MM-DD' \| null}`. |
| GET | `/api/x/history/:id` | Column-level audit trail. |
| GET | `/api/x/search?q=` | Search active + archived tasks. |
| GET | `/api/backups` | Archived tasks; restore with `POST /api/backups/:name/restore`. |
| DELETE | `/api/tasks/:id` | Soft delete (prefer archive). |
| PUT | `/api/tasks` | Bulk replace entire array (fetch the full array first). |

