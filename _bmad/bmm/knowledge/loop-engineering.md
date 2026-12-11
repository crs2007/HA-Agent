# Loop Engineering

How the HA_Agent harness should run repeatable work as **loops**, not hand-typed prompts.

> Source: Elvis Saravia (@omarsar0), *"From Prompting Agents to Loop Engineering"* (June 2026).
> The thesis: the work has moved up a level — from prompting an agent to **engineering the
> loop that prompts it for you**. The loop, not the model, is now the expensive and
> failure-prone part. Build it like the engineer who stays responsible for the output.

## What a loop is

A loop is a small system that: sets a goal → acts → checks → feeds the error/next step
back → repeats until the check passes or the loop stops itself. You stop sitting inside the
loop typing prompts; the model becomes a subroutine the loop calls.

## The six parts of a loop

1. **A trigger** — something that starts the loop without a human pressing go: a schedule,
   webhook, file change, or a label landing on a PR. *This is what separates a real loop
   from a single run you repeat by hand.*
2. **Isolation** — a private checkout per agent (usually a git worktree) so concurrent
   agents can't overwrite each other.
3. **Written-down context** — conventions, build steps, and rules where the agent reads
   them every run, so it doesn't re-derive the project from scratch each pass.
4. **Reach into tools** — connectors to issue tracker, CI, DB, chat, so the loop opens the
   PR / links the ticket / posts the result instead of waiting for a human to carry it.
5. **A second agent that checks** — an independent verifier held apart from the producer,
   because a model reviewing its own work passes almost everything.
6. **State on disk** — a board, markdown, or queue outside the conversation recording what
   is done and what's next. The model forgets between runs; the file does not.

## Where HA_Agent already stands

We are **already a hand-built harness with 5 of the 6 parts** — we just run them manually:

| Loop part | In this project | Status |
|---|---|---|
| Written-down context | `CLAUDE.md`, `AGENTS.md`, `_bmad/bmm/knowledge/`, memory files | ✅ Strong |
| Reach into tools | MCP: `ha-mcp`, `mssql`, `proxmox`, `github` | ✅ Strong |
| Second agent checks | Reviewer (Quinn-HA) is separate from Developer (Dev) | ✅ Strong |
| State on disk | Tix board (MSSQL `TaskManager`) + dashboard `localhost:3001` | ✅ Strong |
| Isolation | git worktrees available, not used systematically | ⚠️ Partial |
| **A trigger** | mostly manual; the free-model runner (2026-12-10) is the first timer trigger | ⚠️ Partial |

The PR-driven pipeline (Reviver → Developer → Reviewer → Sharon merges) **is a loop** —
it's just human-paced. Adding triggers is the main thing the article asks of us.

## The `/goal` contract — how to define a loopable task

A good goal reads like a contract, not a prompt. Specify all four, or the model fills the
gap with the easiest reading (stops early, takes a shortcut, redefines "done"):

- **End state** — a checkable condition (`watchman report shows 0 broken references`),
  not "make it better".
- **Evidence** — what proves it: an MCP live-state read, a test result, CI green, an empty
  queue. In this project, the evidence is almost always a **live MCP check**, not a snapshot.
- **Constraints** — scope and guardrails the agent must not break (which files/areas, the
  live-instance-first rule below).
- **Budget** — max attempts, max runtime, max files, **max consecutive failures**. An
  unattended loop with no cap doesn't eventually succeed; it eventually drains the account.

## Cost discipline — iterations, not tokens

Inside a loop the spend is no longer one call but **how many times the loop goes around**.

- Track **cost per finished task**, not cost per call. A cheaper model that loops twice as
  often is not cheaper. Orchestrator runs record `task_id` + `cost_usd` (pass `?task=T123`
  to `/api/agent-stream`, or name the ID in the prompt); read the rollup at
  `GET :3001/api/x/cost` (done tasks) and `cost_per_finished_task` in `/api/x/analytics`.
- **A weak verifier is the most expensive bug.** A loose "done" check either stops early on
  broken work or grinds on work that was already fine — both waste whole iterations. Tighten
  the check before anything else.
- **Failing fast is cost control.** The stop condition protects the bill as much as the codebase.

## Context & cost discipline

> Source: Amit Raz (@razamit), thread of 2026-12-09 on where his Claude Code quota went.
> Our own numbers: `_bmad-output/usage-baseline-2026-12-10.md` (measured with `tools/usage-report.js`).

**The model:** the model has no memory between calls. Every call, including a tool call or a
`git status`, re-sends the whole conversation. The re-read cost of a session is therefore the
**area under its context curve**: a session twice as long costs about **4×** in re-reads, because
both the number of calls and the context height grow. Caching makes re-reads cheap per token, but
at 300–800K context they still dominate.

**Our baseline (≈30 days to 2026-12-10):** 63% of spend was re-reading old context (Amit: 32%);
Opus was 86% of spend; sessions that grew past 200K were 58–72% of each project's cost.
School-Hours-Schedule alone was 69% of all usage.

**Rules (all projects; user-level settings carry them):**

1. **Sonnet by default.** `~/.claude/settings.json` sets `model: sonnet` (effort medium). Switch to
   Opus (`/model opus`) only for the Reviewer and genuinely hard design/debug work. Switch at a
   session start: the prompt cache is per model, so switching mid-session re-writes the whole context.
2. **One task per session; hand off at ~150K.** The status line (`~/.claude/statusline.js`) shows
   context size and cost: yellow at 150K, red at 250K. At a natural task boundary run `/handoff`,
   which writes a ≤1.5K-token note to `.claude/handoffs/` (and a board note), then `/clear` and continue.
   **Handoff only pays if the new session starts small:** pointers (paths, task ids, SHAs), never pasted logs.
3. **Auto-compact at ~300K is a safety net, not the plan** (`autoCompactWindow: 300000`). Compaction
   itself costs a full re-read plus a summary, and loses detail. Hand off at task boundaries instead
   (Boaz's reply to the thread: don't compact mid-task; cache hits matter).
4. **Broad reads go to subagents.** An Explore subagent reading 30 files returns a summary; the main
   context never carries those files. Splitting one 50-call job into two 25-call jobs cut re-reads by
   36% in Amit's numbers, even after each subagent's fixed start cost.
5. **Keep the starting context lean.** Rarely used MCP servers are disabled per project
   (`disabledMcpjsonServers`), the memory index stays one short line per memory, and CLAUDE.md
   carries rules + pointers, not reference detail.
6. **Review by risk, not by habit.** `_bmad/bmm/checklists/review-risk-tiers.md`: low = self-check,
   medium = Sonnet reviewer, high = Opus reviewer.
7. **Headless runs carry caps.** Sweeps pass `--effort medium --max-budget-usd` (default $4, upgrade
   check $6; past sweeps cost $0.70–1.70). Use full model ids (`claude-sonnet-5-5`): the standalone
   CLI resolves the `sonnet` alias to an older model.
8. **Measure, don't guess.** `node tools/usage-report.js --since <date>` before/after any change.

## When NOT to loop

- **One-shot edits** — finishable in a single pass; a loop is pure overhead.
- **Unscoped / exploratory work** — "figure out why X" has no pass condition; it never converges.
- **No cheap automated check** — if the only verifier is human eyes, you're still inside the
  loop. Build the check first, or do it by hand.

## ⛔ Hard guardrail for this project

Any loop that could **edit HA config (dashboards, automations, scripts)** MUST:

1. **Pull live HA state first** (`tools/pull_dashboard.js` or read live config via MCP) before
   touching any local snapshot — the snapshots in `_bmad/bmm/knowledge/inventory/raw/` are
   point-in-time and can be weeks behind. See [[feedback_pi_first_workflow.md]] (the #1 rule).
2. **Route the edit through a human-review gate** — the existing draft-PR pipeline. Never
   auto-merge, never edit live config unattended.

A loop that runs while Sharon sleeps also makes mistakes while she sleeps. Read-only audit +
PR creation can be automated; the *edit* step stays human-gated.

## Loops we run

### Reviver health sweep (read-only, scheduled)
The textbook "PR babysitter / CI health" loop. See `_bmad/bmm/agents/ha-reviver.md`.
- **Trigger:** scheduled (cron cloud agent via `/schedule`), e.g. daily.
- **Action:** run Watchman + Zigbee health audit (`[HA]`) via MCP; cluster findings by signature.
- **Output:** open **draft PRs/Issues** in `{ha_config_repo}` and post to the Tix board.
- **Stop-and-report:** never auto-merge, never edit live config; hand off to the
  human-paced Developer → Reviewer → Sharon path.
- **Budget:** read-only audit + PR creation only.

### Free-model task runner (read + propose, timer) — first real trigger
`services/ha-agent-orchestrator/free-runner.js`, started by the orchestrator when `FREE_RUNNER=1`
(every `FREE_RUNNER_INTERVAL_MIN`, default 15). Manual: `POST :3002/api/free-runner/run-now?task=T123`;
status: `GET :3002/api/free-runner/status`.
- **Trigger:** timer inside the orchestrator; one task per tick. On/off and interval: the board's Settings screen (`:3001/settings`).
- **Picks:** `open` tasks in the allow-listed categories (or `[free-ok]`), not critical, not
  `[free-skip]`, not blocked/due in the future, no solution yet, no pending decision, no GAVE UP.
- **Models:** OpenRouter `:free` models only, chosen per task profile (`openrouter-models.js`:
  reasoning / code / long-code / fast / vision, plus our own success track record). Free-only is
  enforced at call time for the primary and every fallback (`assertFreeModels`: `:free` id AND
  price 0 in the live catalog) — the account has credits, so this guard is what keeps spend at $0.
- **Action:** the task's agent persona runs READ-ONLY (ha-mcp read tools minus camera/logs, plus
  board read). Output = a proposal saved as a solution (`proposed`), task → `planned`, and a
  `HANDOFF → ha-reviewer: [risk:x]` note. Applying it stays a human/Reviewer step.
- **Decisions:** the model may call `request_decision` → `POST /api/x/decision/:id` → HA push with
  answer buttons; the answer reopens the task and the runner resumes with it.
- **Budget:** `max_tasks_per_day` 15, `max_turns` 15, 3 models per task, `max_claims` 2, stop when
  fewer than 15 free requests remain today (1000/day quota). Override in the optional
  `free-runner.config.json`; state in `data/` (gitignored).
- **Evidence of done:** the proposal must have called ≥1 read tool and contain `## Proposed change`;
  otherwise the next model tries, then GAVE UP.
- ⚠️ **Privacy:** free endpoints may log or train on prompts. Task text and HA read results go to
  third parties — keep secrets out of task descriptions; camera images and raw logs are never sent.

## How to add a new loop

1. Pick one repeatable task with a cheap automated check (start with routine ops work).
2. Scope it tight — name the files/areas it may touch.
3. Give it a budget and a stop condition (max attempts/runtime/files/consecutive failures).
4. Add an independent verifier (a separate agent grades the work — here, the Reviewer).
5. Run it on a cadence (`/loop` for an interval, `/schedule`/cron for a schedule, hooks at
   lifecycle points).
6. Keep memory on disk (the Tix board / markdown, not the context window).
