# HA Agent Orchestrator

Host-side service that lets the **Agent Console** (`http://localhost:3001/agents`)
actually *drive* a BMAD agent and stream its activity live. Provider-agnostic:
**Anthropic Claude**, **OpenAI**, and **Ollama** (local). Tools reach the system
through an **MCP client** — currently the `mssql` Tix task-board server.

## Why it runs on the host (not the container)

It spawns the project's stdio MCP servers (`tools/mssql-mcp-server.js`, and later
`ha-mcp` etc.), which need host paths, credentials, and local-network access that
don't exist inside the `ha-task-server` Alpine container. The browser is on the
host too, so the console page (served from `:3001`) connects here at `:3002`.

```
browser ──/agents page (port 3001)──▶ EventSource ──▶ orchestrator (port 3002)
                                                          │
                                                          ├─ provider: Claude / OpenAI / Ollama
                                                          └─ MCP client ─▶ mssql task-board server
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
OLLAMA_BASE_URL=http://localhost:11434/v1
OLLAMA_MODELS=llama3.1:latest   # comma-separated; first is the UI default

# Tix DB — passed to the spawned mssql MCP server.
# Leave MSSQL_USER blank for Windows Auth / named pipes (host default);
# set these for SQL-auth/TCP (mirror services/ha-task-server/.env).
MSSQL_SERVER=
MSSQL_DATABASE=TaskManager
MSSQL_USER=
MSSQL_PASSWORD=
```

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Liveness + connected MCP tool names |
| GET | `/api/providers` | Which providers are configured + model lists |
| GET | `/api/orch/agents` | BMAD agent roster (from `config.yaml`) |
| GET | `/api/agent-stream?agent=&provider=&model=&prompt=&write=` | SSE run |

`agent-stream` SSE events: `meta`, `tools`, `text`, `tool_call`, `tool_result`,
`done`, `end`, `error`.

## Safety

- **Read-only by default.** `write=1` is required to expose mutating tools, and
  the system prompt enforces the live-instance-first / draft-PR rule for any HA
  config change. Read-only mode restricts the agent to query tools only
  (`task_list`, `task_get`, `task_stats`, `execute_query`, …).
- Agent loops are bounded (`MAX_TURNS = 8` in `providers.js`).

## Files

- `server.js` — Express + SSE + MCP lifecycle
- `providers.js` — unified tool-calling loop for Claude / OpenAI / Ollama
- `mcp-client.js` — minimal stdio JSON-RPC MCP client
- `agents.js` — roster + console system-prompt builder
