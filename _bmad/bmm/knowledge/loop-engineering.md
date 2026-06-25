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
| **A trigger** | everything is invoked manually by Sharon | ❌ **The gap** |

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
  often is not cheaper.
- **A weak verifier is the most expensive bug.** A loose "done" check either stops early on
  broken work or grinds on work that was already fine — both waste whole iterations. Tighten
  the check before anything else.
- **Failing fast is cost control.** The stop condition protects the bill as much as the codebase.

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

## How to add a new loop

1. Pick one repeatable task with a cheap automated check (start with routine ops work).
2. Scope it tight — name the files/areas it may touch.
3. Give it a budget and a stop condition (max attempts/runtime/files/consecutive failures).
4. Add an independent verifier (a separate agent grades the work — here, the Reviewer).
5. Run it on a cadence (`/loop` for an interval, `/schedule`/cron for a schedule, hooks at
   lifecycle points).
6. Keep memory on disk (the Tix board / markdown, not the context window).
