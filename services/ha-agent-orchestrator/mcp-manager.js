'use strict';

/**
 * mcp-manager.js — connect to several of the project's MCP servers at once and
 * present their tools to the agent as one namespaced catalog.
 *
 * The orchestrator used to hard-wire a single stdio server (mssql/Tix). This
 * reads the project's `.mcp.json` (same servers Claude Code uses) and spawns a
 * curated subset, so console agents can reach HA, GitHub and Proxmox too.
 *
 * Design constraints (see services/ha-agent-orchestrator/README.md):
 *  - Tool names are namespaced `serverId__toolName` so collisions across servers
 *    can't clash and we can route a call back to the right client. Server ids
 *    use hyphens (e.g. `ha-mcp`) and never contain `__`, tool names use single
 *    underscores, so splitting on the FIRST `__` is unambiguous.
 *  - Startup is resilient & concurrent: one slow/broken server (npx download,
 *    network proxy, python venv) must not block or kill the others. Each spawn
 *    gets a timeout; failures are recorded, not thrown.
 *  - Which servers connect is controlled by ORCH_MCP_SERVERS (comma-separated;
 *    default below). Which of the connected servers a given run actually exposes
 *    is chosen per-request in server.js (the console's server picker).
 */

const fs = require('fs');
const path = require('path');
const { McpStdioClient } = require('./mcp-client');

const ROOT = path.join(__dirname, '..', '..');
const MCP_JSON = path.join(ROOT, '.mcp.json');

// Default set connected at startup (each becomes pickable per-run in the
// console). Excludes the redundant HA fallbacks `ha-mcp-alternative` and
// `homeassistant` (`ha-mcp` already covers Home Assistant) and `ssh` (its
// ssh-mcp arg-forwarding fails under npx on Windows — re-add via env once
// fixed). Override with ORCH_MCP_SERVERS=mssql,ha-mcp,github to trim startup.
const DEFAULT_SERVERS = [
  'mssql', 'ha-mcp', 'github', 'proxmox',
  'immich', 'tavily', 'context7', 'playwright',
];
const START_TIMEOUT_MS = Number(process.env.ORCH_MCP_START_TIMEOUT_MS) || 45000;

const SEP = '__';

function selectedServerIds() {
  const raw = (process.env.ORCH_MCP_SERVERS || DEFAULT_SERVERS.join(','))
    .split(',').map(s => s.trim()).filter(Boolean);
  return raw.length ? raw : DEFAULT_SERVERS;
}

function readMcpConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(MCP_JSON, 'utf8'));
    return cfg.mcpServers || {};
  } catch (e) {
    console.error('[mcp-manager] cannot read .mcp.json:', e.message);
    return {};
  }
}

class McpManager {
  constructor() {
    this.clients = new Map();   // id -> McpStdioClient (only the ones that started)
    this.servers = [];          // [{ id, ready, toolCount, error }]
  }

  // Spawn every configured+selected server concurrently; never reject — record
  // per-server status so the orchestrator can come up even if some fail.
  async start() {
    const all = readMcpConfig();
    const ids = selectedServerIds().filter(id => {
      if (!all[id]) { this.servers.push({ id, ready: false, toolCount: 0, error: 'not in .mcp.json' }); return false; }
      return true;
    });

    await Promise.all(ids.map(async id => {
      const spec = all[id];
      const client = new McpStdioClient(spec.command, spec.args || [], spec.env || {}, {
        cwd: ROOT, label: id,
      });
      try {
        await withTimeout(client.start(), START_TIMEOUT_MS, `${id} start timed out`);
        this.clients.set(id, client);
        this.servers.push({ id, ready: true, toolCount: client.tools.length, error: null });
      } catch (e) {
        try { client.stop(); } catch { /* ignore */ }
        this.servers.push({ id, ready: false, toolCount: 0, error: e.message });
      }
    }));

    // Stable order for the UI/health output.
    this.servers.sort((a, b) => a.id.localeCompare(b.id));
    return this.servers;
  }

  get readyIds() {
    return [...this.clients.keys()];
  }

  // All tools from connected servers, namespaced. Each tool keeps its original
  // schema plus _server/_orig so callTool() can route without re-parsing names.
  get tools() {
    const out = [];
    for (const [id, client] of this.clients) {
      for (const t of client.tools) {
        out.push({
          name: `${id}${SEP}${t.name}`,
          description: t.description || '',
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
          _server: id,
          _orig: t.name,
        });
      }
    }
    return out;
  }

  // Tools limited to the given server ids (the per-run picker). Unknown/unready
  // ids are silently dropped. Empty/undefined → all connected servers.
  toolsForServers(ids) {
    if (!ids || !ids.length) return this.tools;
    const allow = new Set(ids);
    return this.tools.filter(t => allow.has(t._server));
  }

  // Route a namespaced call back to the owning client. Splits on the FIRST `__`.
  async callTool(namespacedName, args) {
    const idx = namespacedName.indexOf(SEP);
    if (idx === -1) throw new Error(`tool name not namespaced: ${namespacedName}`);
    const id = namespacedName.slice(0, idx);
    const orig = namespacedName.slice(idx + SEP.length);
    const client = this.clients.get(id);
    if (!client) throw new Error(`MCP server not connected: ${id}`);
    return client.callTool(orig, args);
  }

  stop() {
    for (const client of this.clients.values()) {
      try { client.stop(); } catch { /* ignore */ }
    }
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { McpManager, selectedServerIds, SEP };
