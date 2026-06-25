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

function loadSystemPrompt(agentName, { allowWrites, servers = [] } = {}) {
  const meta = parseRoster().find(a => a.name === agentName);
  const persona = extractPersona(agentName);
  const name = meta ? meta.displayName : agentName;
  const title = meta && meta.title ? ` (${meta.title})` : '';

  const safety = allowWrites
    ? 'Write tools are ENABLED. For any Home Assistant config change you MUST follow the live-instance-first rule: read live state first and route changes through a draft PR for human review — never edit live HA config directly.'
    : 'You are in READ-ONLY mode: use only query/read tools. Do NOT create, update, delete, archive, or otherwise mutate anything.';

  const reach = servers.length
    ? `You have MCP tools reaching: ${servers.map(id => `${id} (${SERVER_HINT[id] || 'tools'})`).join('; ')}. Tool names are namespaced \`server__tool\` — call them by their full name.`
    : 'You have tools available via MCP.';

  // Weak models otherwise emit a JSON tool-call blob into the message text (which
  // never executes) or invent tools/destructive writes. Pin the contract.
  const toolDiscipline = ' To use a tool, invoke it through the provider tool-calling interface — never print the call as JSON/text in your reply, as that does NOT execute. Only call tools that exist in the list above; never invent a tool name or fabricate a write/SQL statement. If no listed tool fits, say so in plain language.';

  // When the SQL Server-backed Tix board is in scope, the model otherwise tends
  // to emit generic/Python-flavored SQL (`IS False`, `LIMIT`, `TRUE`/`FALSE`)
  // that SQL Server rejects. Pin the dialect explicitly.
  const sql = servers.includes('mssql')
    ? '\nThe Tix database is Microsoft SQL Server — write T-SQL, not generic/Python SQL: there are no TRUE/FALSE literals (BIT columns compare with `= 1` / `= 0`, and `IS False` is invalid — use `= 0`), row limits use `SELECT TOP (n) ...` not `LIMIT n`, strings use single quotes, and identifiers may be bracketed `[col]`. Prefer the structured `task_*` tools over raw `execute_query` when one fits.'
    : '';

  return [
    `You are ${name}${title}, an agent in Sharon's Home Assistant BMAD system, operating headless in a web console.`,
    persona ? `\nPersona: ${persona}` : '',
    `\n${reach}${toolDiscipline} Be concise and factual, briefly state your reasoning, and prefer calling a tool over guessing. ${safety}`,
    sql,
  ].join('');
}

module.exports = { parseRoster, loadSystemPrompt };
