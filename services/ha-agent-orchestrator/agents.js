'use strict';

/**
 * agents.js — load the BMAD agent roster and build console system prompts.
 *
 * Roster comes from _bmad/bmm/config.yaml (single source of truth). The system
 * prompt adapts each agent's <persona> for headless web-console use — we keep
 * the persona but drop the interactive activation/menu protocol that only makes
 * sense inside Claude Code, and append an explicit read-only/write safety rule.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(ROOT, '_bmad', 'bmm', 'config.yaml');
const AGENTS_DIR = path.join(ROOT, '_bmad', 'bmm', 'agents');

const AGENT_ICON = {
  'ha-dashboard-designer': '🎨',
  'ha-developer': '⚙️',
  'ha-reviver': '🔍',
  'ha-reviewer': '✅',
  'ha-task-manager': '📋',
};

function parseRoster() {
  let agents = [];
  try {
    const lines = fs.readFileSync(CONFIG_FILE, 'utf8').split(/\r?\n/);
    let inBlock = false, cur = null;
    for (const line of lines) {
      if (/^custom_agents:\s*$/.test(line)) { inBlock = true; continue; }
      if (!inBlock) continue;
      if (/^\S/.test(line)) break;
      const item = line.match(/^\s*-\s*name:\s*(.+?)\s*$/);
      if (item) { cur = { name: item[1].trim() }; agents.push(cur); continue; }
      const kv = line.match(/^\s+([a-zA-Z_]+):\s*(.+?)\s*$/);
      if (kv && cur) cur[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* fall through */ }
  if (agents.length === 0) agents = Object.keys(AGENT_ICON).map(name => ({ name }));
  return agents.map(a => ({
    name: a.name,
    displayName: a.displayName || a.name,
    title: a.title || '',
    model: a.model || 'unassigned',
    icon: AGENT_ICON[a.name] || '🤖',
  }));
}

function extractPersona(agentName) {
  try {
    const md = fs.readFileSync(path.join(AGENTS_DIR, agentName + '.md'), 'utf8');
    const m = md.match(/<persona>([\s\S]*?)<\/persona>/i);
    if (m) {
      return m[1]
        .replace(/<\/?[a-z_][^>]*>/gi, ' ')   // strip XML tags
        .replace(/\s+/g, ' ')
        .trim();
    }
  } catch { /* ignore */ }
  return '';
}

// Human-readable hint for each MCP server id, so the system prompt tells the
// agent what its connected tools can actually reach.
const SERVER_HINT = {
  mssql: 'the Tix task board (Microsoft SQL Server / T-SQL)',
  'ha-mcp': 'Home Assistant (entities, states, services, dashboards)',
  'ha-mcp-alternative': 'Home Assistant (alternative)',
  homeassistant: 'Home Assistant Assist',
  github: 'GitHub (repos, issues, PRs)',
  proxmox: 'Proxmox (VMs, containers, snapshots)',
  immich: 'Immich (photos)',
  playwright: 'a headless browser',
  tavily: 'web search',
  context7: 'library documentation',
  ssh: 'SSH to the HA host',
};

// A few high-value READ tools per server, named so the agent searches/loads the
// real tool instead of guessing a bare name. Under the claude-code provider the
// server's tools are DEFERRED behind ToolSearch, and agents that don't know a
// concrete name spin on unresolved searches (e.g. ha-mcp) and never call one.
const SERVER_KEY_TOOLS = {
  'ha-mcp': 'ha_search_entities, ha_get_state, ha_eval_template, ha_get_overview',
  mssql: 'task_list, task_stats, execute_query',
  github: 'list_issues, search_issues, pull_request_read',
  proxmox: 'get_vms, get_containers, get_cluster_status',
};

function loadSystemPrompt(agentName, { allowWrites, servers = [], provider } = {}) {
  const meta = parseRoster().find(a => a.name === agentName);
  const persona = extractPersona(agentName);
  const name = meta ? meta.displayName : agentName;
  const title = meta && meta.title ? ` (${meta.title})` : '';

  const safety = allowWrites
    ? 'Write tools are ENABLED. For any Home Assistant config change you MUST follow the live-instance-first rule: read live state first and route changes through a draft PR for human review — never edit live HA config directly.'
    : 'You are in READ-ONLY mode: use only query/read tools. Do NOT create, update, delete, archive, or otherwise mutate anything.';

  const reach = servers.length
    ? `You have MCP tools reaching: ${servers.map(id => {
        const ex = SERVER_KEY_TOOLS[id];
        return `${id} (${SERVER_HINT[id] || 'tools'}${ex ? `; key read tools: ${ex}` : ''})`;
      }).join('; ')}. Tool names are namespaced \`server__tool\` — call them by their full name.`
    : 'You have tools available via MCP.';

  // The claude-code provider defers a server's tools behind ToolSearch, so an
  // agent must LOAD a tool by full name before it can call it. Without this,
  // agents search bare names (e.g. `ha_get_entity`), never resolve a callable,
  // and loop — the exact failure the golden-task eval catches on ha-mcp tasks.
  const deferred = provider === 'claude-code'
    ? ' Some MCP tools are DEFERRED and won\'t appear until you load them: to use one, first call ToolSearch with query `select:mcp__<server>__<tool>` using the full name (e.g. `select:mcp__ha-mcp__ha_search_entities`), THEN invoke it — searching is not calling, so once it loads, actually call it. IMPORTANT: if a search reports a server is "still connecting", it just needs a moment — keep retrying the SAME select every few seconds for up to ~30s until the tool loads; do NOT give up or tell the user to retry. Only conclude a tool is unavailable after it stays unresolved past that window.'
    : '';

  // Weak models otherwise emit a JSON tool-call blob into the message text (which
  // never executes) or invent tools/destructive writes. Pin the contract.
  const toolDiscipline = ' To use a tool, invoke it through the provider tool-calling interface — never print the call as JSON/text in your reply, as that does NOT execute. Only call tools that exist in the list above; never invent a tool name or fabricate a write/SQL statement. If no listed tool fits, say so in plain language.';

  // Console runs are one-shot, not the interactive Claude Code session the BMAD
  // personas assume. Without this, menu-driven agents (esp. the Developer) greet
  // or answer a state question from persona knowledge instead of calling a read
  // tool — which the golden-task eval catches as "no expected tool called".
  const oneShot = ' This is a single-shot task, not an interactive session: do not greet, show a menu, or ask what to do — carry out the request now. If the task asks about live Home Assistant or Tix-board state, you MUST call a read tool before answering; never answer a state question from memory or persona knowledge.';

  // Agent-to-agent routing: agents don't call each other, but they can hand a
  // task to the right specialist by ending their reply with a HANDOFF line. The
  // orchestrator parses it, records the chain, and refuses to auto-continue a
  // loop (see handoff.js) — so "don't hand back and forth" is also enforced, not
  // just requested.
  const handoff =
    '\nIf the task truly belongs to another HA agent, end your reply with a single line: `HANDOFF → <agent>: <task>` where <agent> is one of ha-developer, ha-reviewer, ha-reviver, ha-dashboard-designer, ha-task-manager. Hand off only for a genuine cross-role need (e.g. a fix belongs to the Developer, a review to the Reviewer); finish the work yourself otherwise, and never bounce a task back and forth.';

  // When the SQL Server-backed Tix board is in scope, the model otherwise tends
  // to emit generic/Python-flavored SQL (`IS False`, `LIMIT`, `TRUE`/`FALSE`)
  // that SQL Server rejects. Pin the dialect explicitly.
  const sql = servers.includes('mssql')
    ? '\nThe Tix database is Microsoft SQL Server — write T-SQL, not generic/Python SQL: there are no TRUE/FALSE literals (BIT columns compare with `= 1` / `= 0`, and `IS False` is invalid — use `= 0`), row limits use `SELECT TOP (n) ...` not `LIMIT n`, strings use single quotes, and identifiers may be bracketed `[col]`. Prefer the structured `task_*` tools over raw `execute_query` when one fits.'
    : '';

  return [
    `You are ${name}${title}, an agent in Sharon's Home Assistant BMAD system, operating headless in a web console.`,
    persona ? `\nPersona: ${persona}` : '',
    `\n${reach}${toolDiscipline}${deferred}${oneShot} Be concise and factual, briefly state your reasoning, and prefer calling a tool over guessing. ${safety}`,
    handoff,
    sql,
  ].join('');
}

module.exports = { parseRoster, loadSystemPrompt };
