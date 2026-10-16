# HA Agent Orchestrator

Host-side service that lets the **Agent Console** (`http://localhost:3001/agents`)
actually *drive* a BMAD agent and stream its activity live. Provider-agnostic:
**Anthropic Claude**, **OpenAI**, **Google Gemini**, and **Ollama** (local). Each
non-Claude vendor's models are mapped to Claude's tiers (high≈opus, balanced≈sonnet,
fast≈haiku), so the console auto-defaults to the vendor's equivalent of the selected
agent's tier. Tools reach the system
through an **MCP manager** that connects to the project's `.mcp.json` servers
(default: `mssql`/Tix, `ha-mcp`, `github`, `proxmox`, `immich`, `tavily`,
`context7`, `playwright`) and presents their tools as one namespaced catalog
(`serverId__tool`). Left out of the default: the redundant HA fallbacks
(`ha-mcp-alternative`, `homeassistant`) since `ha-mcp` covers Home Assistant,
and `ssh` (its `ssh-mcp` arg-forwarding currently fails under npx on Windows).
Add any of them back via `ORCH_MCP_SERVERS`.

The console shows a **per-run server picker** so each agent run only loads the
tools it needs — essential because the full set is hundreds of tools, far more
than a local Ollama model can handle and costly for any model. Pick the one or
two servers relevant to the task.

## Why it runs on the host (not the container)

It spawns the project's stdio MCP servers (`tools/mssql-mcp-server.js`, and later
`ha-mcp` etc.), which need host paths, credentials, and local-network access that
don't exist inside the `ha-task-server` Alpine container. The browser is on the
host too, so the console page (served from `:3001`) connects here at `:3002`.

```
browser ──/agents page (port 3001)──▶ EventSource ──▶ orchestrator (port 3002)
                                                          │
                                                          ├─ provider: Claude / OpenAI / Gemini / Ollama
                                                          └─ MCP manager ─┬─▶ mssql (Tix task board)
                                                                          ├─▶ ha-mcp (Home Assistant)
                                                                          ├─▶ github
                                                                          ├─▶ proxmox
                                                                          └─▶ immich / tavily / context7 / playwright
```

## Setup

```bash
cd services/ha-agent-orchestrator
npm install
# create .env (see "Configuration" below), then:
npm start            # → HA Agent Orchestrator on http://localhost:3002
```

## Configuration (`.env`)

Create a `.env` file in this folder (gitignored). At least one provider must be
configured; Ollama needs no key as long as `ollama serve` is running.

```ini
ORCH_PORT=3002

# Providers (enable any subset)
ANTHROPIC_API_KEY=          # https://console.anthropic.com/
OPENAI_API_KEY=             # https://platform.openai.com/
GEMINI_API_KEY=             # https://aistudio.google.com/apikey  (GOOGLE_API_KEY also accepted)
# GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/  # OpenAI-compat endpoint (default)
OLLAMA_BASE_URL=http://localhost:11434/v1
OLLAMA_MODELS=llama3.1:latest   # comma-separated; first is the UI default

# Optional model-list overrides for the cloud vendors (comma-separated, high→fast
# order). When unset, curated Claude-tier equivalents are used:
#   OPENAI_MODELS=gpt-4o,gpt-4o-mini
#   GEMINI_MODELS=gemini-2.5-pro,gemini-2.5-flash,gemini-2.5-flash-lite
#   ANTHROPIC_MODELS=claude-opus-4-8,claude-sonnet-4-6,claude-haiku-4-5-20251001

# Which .mcp.json servers to connect at startup (comma-separated). Optional —
# defaults to the full set below. Trim it to cut startup cost / child processes.
ORCH_MCP_SERVERS=mssql,ha-mcp,github,proxmox,immich,tavily,context7,playwright
ORCH_MCP_START_TIMEOUT_MS=45000   # per-server spawn timeout

# Memory DB (chat schema). Used by db.js, NOT by the MCP servers — those get
# their own credentials from .mcp.json. Leave MSSQL_USER blank for Windows Auth.
MSSQL_SERVER=
MSSQL_DATABASE=TaskManager
MSSQL_USER=
MSSQL_PASSWORD=
```

> **Note on MCP credentials:** the MCP servers are spawned exactly as declared in
> the project's `.mcp.json` (same servers Claude Code uses), with `cwd` set to the
> repo root. The `MSSQL_*` vars above are only for the chat-memory DB (`db.js`).

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Liveness + per-server status + MCP tool names + `memory` flag |
| GET | `/api/providers` | Which providers are configured + model lists |
| GET | `/api/orch/agents` | BMAD agent roster (from `config.yaml`) |
| GET | `/api/orch/mcp-servers` | Connected MCP servers + per-server tool counts (for the picker) |
| GET | `/api/agent-stream?agent=&provider=&model=&prompt=&write=&memory=&chain=&conversation=&servers=` | SSE run |
| GET | `/api/conversations` | List stored conversations |
| GET | `/api/conversations/:id/messages` | Transcript of one conversation |
| DELETE | `/api/conversations/:id` | Delete a conversation |
| GET | `/api/runs?limit=` | Recent agent runs with captured outcome metrics + verdicts |
| POST | `/api/runs/:id/verdict` | Set a 👍/👎 verdict on a run (`{"verdict":"up"\|"down"\|""}`) |

`servers` is a comma-separated list of connected server ids to expose for that
run (empty → all connected). `chain=1` auto-runs handoffs (see below).
`agent-stream` SSE events: `meta`, `tools`, `text`, `tool_call`, `tool_result`,
`warning`, `done`, `run`, `handoff`, `end`, `error`. The `meta` event echoes the
`conversation` id, `memory` flag, and the `servers` actually used; `run` carries
the `runId` + outcome metrics (tool calls/errors, max-turns, fabricated, tokens)
for the verdict buttons; `handoff` carries the next agent, the loop verdict, and
the chain so far.

## Improvement loop (run outcomes + handoffs)

Every run is scored, not just transcribed — turning the chat store into a
feedback loop:

- **Run-outcome capture.** Each run records its metrics (`tool_calls`,
  `tool_errors`, `hit_max_turns`, `fabricated`, tokens) to `chat.AgentRuns`; the
  console shows them with 👍/👎 buttons that write a `verdict`. This is the signal
  for spotting which agent/provider/prompt actually works.
- **Agent-to-agent handoffs.** An agent can end its reply with a directive —
  `HANDOFF → ha-developer: <task>` — to route work to the right specialist
  (parsed in `handoff.js`). Each hop is recorded in `chat.Handoffs`. With
  `chain=1` the orchestrator auto-runs the next agent; otherwise it records the
  handoff and lets Sharon drive the next hop.
- **Loop detection.** A handoff is refused (and flagged `looped`) on a
  self-handoff, a ping-pong edge repeated past `MAX_EDGE_REPEAT` (the normal
  Dev↔Reviewer round-trip is still allowed once), or a chain past
  `MAX_HANDOFF_DEPTH`. Detection runs even when auto-chaining is off, so a
  would-be loop is still surfaced.
- **Golden-task eval.** `tools/scheduled/eval-agents.js` replays read-only golden
  tasks through this same endpoint nightly and fails if an agent stops calling
  its expected tools — the regression verifier. Register it with
  `tools/scheduled/register-eval-task.ps1`.

## Memory (conversation history)

Like agent_workshop's "Memory" toggle, but **persisted in the TaskManager DB**
under a dedicated `chat` schema (`chat.Conversations` + `chat.Messages`) instead
of the browser. With `memory=1`, the orchestrator loads the conversation's prior
user/assistant turns from the DB and replays them to the model each request, then
persists the new turn. Omit `conversation` to start a new one (the id comes back
in the `meta` event).

Apply the schema once (each is idempotent):

```bash
node tools/database/run-sql.js 10_chat_memory.sql          # conversations + messages
node tools/database/run-sql.js 11_agent_runs_handoffs.sql  # run outcomes + handoffs
```

If the chat DB is unreachable, `/api/health` reports `memory:false`, the UI
disables the Memory toggle, and agents still run statelessly.

`db.js` connects with the same `MSSQL_*` env as the MCP server, through the
ownership-chained `chat.usp_*` procedures (granted to `TaskAppRole`).

## Safety

- **Read-only by default.** `write=1` is required to expose mutating tools. With
  many servers an allowlist doesn't scale, so `isReadOnlyTool` (`providers.js`)
  decides in two steps:
  1. **The tool's declared `annotations.readOnlyHint`**, when the server ships
     one. This is the real MCP primitive and it always wins. Both of our servers
     declare it — `mssql` on all 15 tools, `ha-mcp` on all 85 — so for them the
     classification is now the server's stated contract, not a guess.
  2. **A name heuristic**, as a fallback for servers that declare nothing:
     get/list/search/read/eval/history/stats/… count as reads; everything else
     (set/create/delete/restart/`call_service`, `execute_statement`, …) is a
     write. Default-deny — an unrecognized name is treated as a write.

  A `readOnlyHint: true` is a promise the *server* must keep. `execute_query`
  declares it and enforces it in `assertSelectOnly()`
  (`tools/mssql-mcp-server.js`): the query must start with `SELECT`/`WITH` and
  contain no write keyword anywhere, so a batch like
  `SELECT 1; DELETE FROM dbo.Tasks` is refused rather than executed.
- The system prompt still enforces the live-instance-first / draft-PR rule for any
  HA config change when writes are enabled.
- Agent loops are bounded (`MAX_TURNS = 8` in `providers.js`).

## Files

- `server.js` — Express + SSE + MCP lifecycle
- `providers.js` — unified tool-calling loop + read-only heuristic
- `mcp-manager.js` — connects the curated `.mcp.json` servers, namespaces + routes tools
- `mcp-client.js` — minimal stdio JSON-RPC MCP client (one per server)
- `agents.js` — roster + console system-prompt builder
- `handoff.js` — parse `HANDOFF →` directives + loop detection (`node --test` covers it)
