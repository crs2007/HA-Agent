'use strict';

/**
 * claude-cli.js — "claude-code" provider: run an agent turn on the local
 * Claude Code CLI instead of the metered Anthropic API.
 *
 * Why: Claude Code authenticates with Sharon's Claude Pro/Max *subscription*
 * (the same login used interactively on this host), so this path bills against
 * the subscription's usage limits rather than ANTHROPIC_API_KEY credits.
 *
 * How it differs from the API providers (providers.js): Claude Code owns its own
 * agentic loop AND its own MCP connections, so it does NOT use the orchestrator's
 * `callTool`. We instead:
 *   - hand it a per-run MCP config (the same .mcp.json servers, scoped to the
 *     run's server picker) via --mcp-config + --strict-mcp-config, and
 *   - reproduce the orchestrator's read-only/write gate via --allowedTools
 *     (read mode: only the already-filtered read tools; write mode: every tool
 *     on the selected servers). Tools not on the allowlist are auto-denied in
 *     headless --print mode, so nothing mutates unless writes are enabled.
 *
 * We then translate Claude Code's `stream-json` event stream into the same
 * uniform events the SSE layer and UI already consume:
 *   { type:'text' } { type:'tool_call' } { type:'tool_result' } { type:'done' }
 *
 * Requirements: the Claude Code CLI must be installed and logged in (`claude`
 * on PATH, or set CLAUDE_CLI_JS to its cli.js) under the user the orchestrator
 * runs as. Run `claude` once interactively to authenticate before using this.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn, execSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const MCP_JSON = path.join(ROOT, '.mcp.json');

// Claude Code accepts both aliases and full ids; aliases are the most stable
// across CLI versions, so map our reference ids down to them when we can.
const MODEL_ALIAS = {
  'claude-opus-4-8': 'opus',
  'claude-sonnet-4-6': 'sonnet',
  'claude-haiku-4-5-20251001': 'haiku',
};
const mapModel = m => MODEL_ALIAS[m] || m || 'sonnet';

// Standard native-installer binary locations (the installer drops a real exe,
// not an npm cli.js). Spawned directly — a true executable needs no shell, so
// args pass literally with no quoting hazards.
function nativeBinCandidates() {
  const home = os.homedir();
  const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local')];
  return dirs.flatMap(d => names.map(n => path.join(d, n)));
}

// Resolve how to invoke the CLI, cached. Order of preference:
//   1. CLAUDE_BIN / CLAUDE_CLI_JS overrides
//   2. native installer binary (~/.local/bin/claude[.exe]) — direct, no shell
//   3. npm-global cli.js — run with the orchestrator's own node
//   4. `claude` on PATH via a shell (last resort; quoting-fragile)
// All but (4) pass args literally, so system/prompt text with any characters is
// safe. (4) is verified at probe time with `claude --version`.
let _runner;
function resolveRunner() {
  if (_runner) return _runner;

  if (process.env.CLAUDE_CLI_JS && fs.existsSync(process.env.CLAUDE_CLI_JS)) {
    return (_runner = { cmd: process.execPath, base: [process.env.CLAUDE_CLI_JS], shell: false });
  }
  if (process.env.CLAUDE_BIN && fs.existsSync(process.env.CLAUDE_BIN)) {
    return (_runner = { cmd: process.env.CLAUDE_BIN, base: [], shell: false });
  }
  for (const bin of nativeBinCandidates()) {
    if (fs.existsSync(bin)) return (_runner = { cmd: bin, base: [], shell: false });
  }
  try {
    const root = execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const p = path.join(root, '@anthropic-ai', 'claude-code', 'cli.js');
    if (fs.existsSync(p)) return (_runner = { cmd: process.execPath, base: [p], shell: false });
  } catch { /* npm not on PATH — fall through */ }

  return (_runner = { cmd: 'claude', base: [], shell: true, viaPath: true });
}

// Startup probe: is the CLI runnable? cli.js found → yes; PATH fallback → verify
// with `claude --version` so an unconfigured host reports the provider as such.
async function probeClaudeCli() {
  const r = resolveRunner();
  if (!r.viaPath) return true;
  try {
    execSync(`${r.cmd} --version`, { stdio: 'ignore', timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

// Scope a temp MCP config to the run's selected servers (defaults to all in
// .mcp.json). Written to a temp file so server env (tokens, SQL password) never
// lands on the command line / process list. Caller deletes it.
function writeMcpConfig(ids) {
  let all = {};
  try { all = (JSON.parse(fs.readFileSync(MCP_JSON, 'utf8')).mcpServers) || {}; }
  catch (e) { throw new Error('claude-code: cannot read .mcp.json: ' + e.message); }
  const list = ids && ids.length ? ids : Object.keys(all);
  const picked = {};
  for (const id of list) if (all[id]) picked[id] = all[id];
  const file = path.join(os.tmpdir(), `orch-mcp-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: picked }), 'utf8');
  return file;
}

// Orchestrator tool names are `server__tool`; Claude Code names MCP tools
// `mcp__server__tool`. Convert between the two for the allowlist / display.
const toCcName = n => 'mcp__' + n;
const stripMcp = n => (n && n.startsWith('mcp__') ? n.slice(5) : n);

// A tool_result's content is a string or an array of content blocks.
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(b => (typeof b === 'string' ? b : b.text || '')).join('');
  }
  return content == null ? '' : String(content);
}

async function* runClaudeCode({ model, system, prompt, tools = [], history = [], allowWrites = false, servers = [] }) {
  const runner = resolveRunner();
  const mcpConfig = writeMcpConfig(servers);

  // Write mode allows every tool on the selected servers (one `mcp__server`
  // wildcard each — compact); read mode allows only the pre-filtered read tools.
  const allowed = allowWrites
    ? servers.map(s => `mcp__${s}`)
    : tools.map(t => toCcName(t.name));

  // Fold prior turns into the prompt (the API providers replay history the same
  // way). Future: persist Claude Code's session_id and use --resume instead.
  const full = history.length
    ? history.map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`).join('\n\n')
      + '\n\n---\n\n' + prompt
    : prompt;

  const args = [
    ...runner.base,
    '--print',
    '--output-format', 'stream-json',
    '--verbose',                       // required for stream-json under --print
    '--model', mapModel(model),
    '--append-system-prompt', system,
    '--permission-mode', 'default',    // non-allowlisted tools auto-deny headless
    '--mcp-config', mcpConfig,
    '--strict-mcp-config',             // ignore all other MCP sources
  ];
  // --allowedTools is variadic and would swallow a positional prompt, so the
  // prompt goes via stdin (also avoids any arg-length / quoting limits on it).
  if (allowed.length) args.push('--allowedTools', allowed.join(','));

  const child = spawn(runner.cmd, args, {
    cwd: ROOT, shell: !!runner.shell, env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.write(full);
  child.stdin.end();

  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  const exit = new Promise((res, rej) => {
    child.on('error', rej);
    child.on('close', code => res(code));
  });

  try {
    const names = new Map();   // tool_use id -> display name (for tool_result)
    let usage = null, note;

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of rl) {
      const s = line.trim();
      if (!s) continue;
      let obj;
      try { obj = JSON.parse(s); } catch { continue; }

      if (obj.type === 'assistant' && obj.message) {
        for (const b of obj.message.content || []) {
          if (b.type === 'text' && b.text) yield { type: 'text', text: b.text };
          else if (b.type === 'tool_use') {
            const dn = stripMcp(b.name);
            names.set(b.id, dn);
            yield { type: 'tool_call', id: b.id, name: dn, args: b.input };
          }
        }
      } else if (obj.type === 'user' && obj.message) {
        for (const b of obj.message.content || []) {
          if (b.type === 'tool_result') {
            yield {
              type: 'tool_result',
              id: b.tool_use_id,
              name: names.get(b.tool_use_id) || '',
              result: textOf(b.content),
            };
          }
        }
      } else if (obj.type === 'result') {
        usage = obj.usage || null;
        if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) {
          note = obj.subtype || 'error';
        }
      }
    }

    const code = await exit;
    if (code !== 0) {
      const detail = stderr.trim().slice(0, 500) || `exit ${code}`;
      throw new Error(`claude-code CLI failed (${detail}). Is \`claude\` installed and logged in?`);
    }
    yield { type: 'done', usage, ...(note ? { note } : {}) };
  } finally {
    fs.promises.unlink(mcpConfig).catch(() => {});
  }
}

module.exports = { runClaudeCode, probeClaudeCli };
