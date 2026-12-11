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
 * Two execution modes (see runClaudeCode dispatcher at the bottom):
 *   - one-shot (default): spawn `claude --print` per run; simple and isolated,
 *     but each run cold-starts its own MCP connections. For a slow server like
 *     ha-mcp (an mcp-remote proxy to the live HA endpoint) that handshake can
 *     exceed 30s, so ha-mcp runs are flaky.
 *   - warm pool (opt-in, CLAUDE_CODE_WARM=1): keep a long-lived streaming-input
 *     process per (model, mode, servers, system) and reuse it across runs, so
 *     MCP connects ONCE. A warm process is a single growing session, so this is
 *     off by default and history bleed across independent runs is bounded by an
 *     idle timeout + a per-process turn cap. Any warm failure falls back to a
 *     one-shot spawn, so enabling it can never make a run worse than the default.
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

// Pass FULL model ids. Aliases resolve per CLI version: the standalone
// ~/.local/bin/claude.exe (2.1.114) maps `sonnet` to Sonnet 4.6, so aliases
// silently ran headless work on older models (verified 2026-12-10). Legacy ids
// from older callers / saved console state are upgraded to the current family.
const MODEL_ALIAS = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  'claude-opus-4-8': 'claude-opus-5-5',
  'claude-opus-4-7': 'claude-opus-5-5',
  'claude-sonnet-4-6': 'claude-sonnet-5-5',
  'claude-haiku-4-5-20251001': 'claude-haiku-5-5',
};
const mapModel = m => MODEL_ALIAS[m] || m || 'claude-sonnet-5-5';

// Reasoning effort per model family (cost discipline, loop-engineering.md):
// Opus is used deliberately for high-stakes work; Sonnet is the workhorse;
// Haiku does chores. Override all with CLAUDE_CODE_RUN_EFFORT.
function effortFor(model) {
  if (process.env.CLAUDE_CODE_RUN_EFFORT) return process.env.CLAUDE_CODE_RUN_EFFORT;
  const m = mapModel(model);
  if (m.includes('opus')) return 'high';
  if (m.includes('haiku')) return 'low';
  return 'medium';
}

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
//   1. CLAUDE_CLI_JS / CLAUDE_BIN overrides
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
  const file = path.join(os.tmpdir(), `orch-mcp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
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

// The read/write allowlist for a run (see the class comment): read mode allows
// only the pre-filtered read tools; write mode allows every tool on each server.
function allowedTools({ tools, allowWrites, servers }) {
  return allowWrites ? servers.map(s => `mcp__${s}`) : tools.map(t => toCcName(t.name));
}

// Fold prior turns into the prompt (the API providers replay history the same
// way), so a run's correctness never depends on Claude Code's own session memory
// — which matters for the warm pool, where the process is reused across runs.
function foldHistory(history, prompt) {
  return history.length
    ? history.map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`).join('\n\n')
      + '\n\n---\n\n' + prompt
    : prompt;
}

// Translate one Claude Code stream-json object into 0+ uniform events. Shared by
// both execution modes. `names` maps tool_use id -> display name across events.
function translateObj(obj, names) {
  const out = [];
  if (obj.type === 'assistant' && obj.message) {
    for (const b of obj.message.content || []) {
      if (b.type === 'text' && b.text) out.push({ type: 'text', text: b.text });
      else if (b.type === 'tool_use') {
        const dn = stripMcp(b.name);
        names.set(b.id, dn);
        out.push({ type: 'tool_call', id: b.id, name: dn, args: b.input });
      }
    }
  } else if (obj.type === 'user' && obj.message) {
    for (const b of obj.message.content || []) {
      if (b.type === 'tool_result') {
        out.push({ type: 'tool_result', id: b.tool_use_id, name: names.get(b.tool_use_id) || '', result: textOf(b.content) });
      }
    }
  }
  return out;
}

// The CLI's own `result` event already measures the turn — `duration_ms` is the
// wall clock it saw, `duration_api_ms` the part spent waiting on the model. The
// gap between them is roughly local+MCP tool time, which is the number the
// telemetry loop cares about. Free to collect; we only have to stop dropping it.
function cliTiming(obj) {
  const wall = Number(obj.duration_ms);
  const api  = Number(obj.duration_api_ms);
  const out = {};
  if (Number.isFinite(wall)) out.cliDurationMs = wall;
  if (Number.isFinite(api))  out.cliApiDurationMs = api;
  // Client-side cost estimate. Per run in one-shot mode; in warm-pool mode it is
  // the session's running total, which WarmProc.turn() converts via turnCost().
  const cost = Number(obj.total_cost_usd);
  if (Number.isFinite(cost)) out.costUsd = cost;
  return out;
}

// Streaming-input sessions report total_cost_usd cumulatively across turns
// (Agent SDK cost-tracking docs), so one turn's cost = current − previous total.
// A total that went DOWN means the session reset (/clear) — the new total is
// then this turn's cost; a zeroed total (crashed session) is unknown → null.
function turnCost(prevTotal, total) {
  if (!Number.isFinite(total)) return { cost: null, total: prevTotal };
  if (total === 0 && prevTotal > 0) return { cost: null, total: prevTotal };
  if (total < prevTotal) return { cost: total, total };
  return { cost: Math.round((total - prevTotal) * 1e6) / 1e6, total };
}

// ── One-shot mode (default): spawn `claude --print` per run ──────────────────
async function* runClaudeCodeOneShot({ model, system, prompt, tools = [], history = [], allowWrites = false, servers = [] }) {
  const runner = resolveRunner();
  const mcpConfig = writeMcpConfig(servers);
  const allowed = allowedTools({ tools, allowWrites, servers });

  const args = [
    ...runner.base,
    '--print',
    '--output-format', 'stream-json',
    '--verbose',                       // required for stream-json under --print
    '--model', mapModel(model),
    '--effort', effortFor(model),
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
  child.stdin.write(foldHistory(history, prompt));
  child.stdin.end();

  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  const exit = new Promise((res, rej) => {
    child.on('error', rej);
    child.on('close', code => res(code));
  });

  try {
    const names = new Map();
    let usage = null, note, timing = null;

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of rl) {
      const s = line.trim();
      if (!s) continue;
      let obj;
      try { obj = JSON.parse(s); } catch { continue; }
      for (const ev of translateObj(obj, names)) yield ev;
      if (obj.type === 'result') {
        usage = obj.usage || null;
        timing = cliTiming(obj);
        if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) note = obj.subtype || 'error';
      }
    }

    const code = await exit;
    if (code !== 0) {
      const detail = stderr.trim().slice(0, 500) || `exit ${code}`;
      throw new Error(`claude-code CLI failed (${detail}). Is \`claude\` installed and logged in?`);
    }
    yield { type: 'done', usage, ...timing, ...(note ? { note } : {}) };
  } finally {
    fs.promises.unlink(mcpConfig).catch(() => {});
  }
}

// ── Warm pool (opt-in): reuse a streaming-input process across runs ───────────
// Read per run so the Settings screen can switch it without a restart.
const warmEnabled    = () => process.env.CLAUDE_CODE_WARM === '1';
// Idle recycle keeps a warm process only ~2m past its last use, so distinct
// batches (e.g. two eval runs minutes apart) each start on a fresh session while
// a single batch's rapid-fire runs still reuse the same hot MCP connection.
const WARM_IDLE_MS   = Number(process.env.CLAUDE_CODE_WARM_IDLE_MS) || 120000;
// A warm process is one growing session (we can't /clear it — that also drops the
// MCP connection), so RESET_BANNER isolates each run and this cap recycles the
// process before accumulated history starts to bleed across independent runs.
// Sized to clear a full eval batch (~5 turns on the shared ha-mcp process)
// without a mid-batch recycle, which would re-trigger the cold start.
const WARM_TURN_CAP  = Number(process.env.CLAUDE_CODE_WARM_TURN_CAP) || 8;
const WARM_WARMUP_MS = Number(process.env.CLAUDE_CODE_WARM_WARMUP_MS) || 150000; // one-time connect budget (polled)

// A long-lived `claude` streaming-input process. One growing session; turns run
// serially (mutex) and each reads output until its own `result` event.
class WarmProc {
  constructor(child, mcpConfig, key) {
    this.child = child;
    this.mcpConfig = mcpConfig;
    this.key = key;
    this.turns = 0;
    this.costTotal = 0;           // last cumulative total_cost_usd (see turnCost)
    this.dead = false;
    this._q = [];                 // parsed objs buffered ahead of a consumer
    this._waiters = [];           // resolvers awaiting the next obj
    this._lock = Promise.resolve();
    this._idle = null;
    this.stderr = '';

    child.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-2000); });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      const s = line.trim(); if (!s) return;
      let obj; try { obj = JSON.parse(s); } catch { return; }
      if (this._waiters.length) this._waiters.shift()(obj);
      else this._q.push(obj);
    });
    const die = () => { this.dead = true; while (this._waiters.length) this._waiters.shift()(null); };
    child.on('close', die);
    child.on('error', die);
  }

  // Next parsed stream-json object, or null once the process is gone.
  _next() {
    if (this._q.length) return Promise.resolve(this._q.shift());
    if (this.dead) return Promise.resolve(null);
    return new Promise(res => this._waiters.push(res));
  }

  _send(text) {
    const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    this.child.stdin.write(JSON.stringify(msg) + '\n');
  }

  // Serialize turns on this process (a shared session can only run one at a time).
  async _acquireLock() {
    const prev = this._lock;
    let release;
    this._lock = new Promise(r => (release = r));
    await prev;
    return release;
  }

  touchIdle(onTimeout) {
    if (this._idle) clearTimeout(this._idle);
    this._idle = setTimeout(() => { this.kill(); onTimeout(); }, WARM_IDLE_MS);
    this._idle.unref?.();
  }

  kill() {
    if (this._idle) clearTimeout(this._idle);
    try { this.child.stdin.end(); } catch { /* already closed */ }
    try { this.child.kill(); } catch { /* already gone */ }
    this.dead = true;
    fs.promises.unlink(this.mcpConfig).catch(() => {});
  }

  // Run one turn: send the prompt, translate events until this turn's `result`.
  async *turn(promptText) {
    const release = await this._acquireLock();
    const names = new Map();
    let usage = null, note, timing = null;
    try {
      if (this.dead) { yield { type: 'done', usage: null, note: 'warm-process-exited' }; return; }
      this.turns++;
      this._send(promptText);
      for (;;) {
        const obj = await this._next();
        if (obj === null) { note = 'warm-process-exited'; break; }
        for (const ev of translateObj(obj, names)) yield ev;
        if (obj.type === 'result') {
          usage = obj.usage || null;
          timing = cliTiming(obj);
          // total_cost_usd is the session's running total here, so a run's cost
          // is the increase since the previous turn (warm-up turns included).
          if (timing.costUsd != null) {
            const { cost, total } = turnCost(this.costTotal, timing.costUsd);
            this.costTotal = total;
            if (cost == null) delete timing.costUsd; else timing.costUsd = cost;
          }
          if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) note = obj.subtype || 'error';
          break;
        }
      }
      yield { type: 'done', usage, ...timing, ...(note ? { note } : {}) };
    } finally {
      release();
    }
  }
}

const _pool = new Map();        // key -> WarmProc
const _creating = new Map();    // key -> Promise<WarmProc> (dedupe concurrent creation)

// The warm process runs under Claude Code's default system (no agent persona),
// so give it the exact tool name + select syntax to load, or it flails the same
// way the cold path did. A known lightweight read per server confirms the link.
function warmupPrompt(servers = []) {
  const hint = servers.includes('ha-mcp') ? 'mcp__ha-mcp__ha_search'
    : servers.includes('mssql') ? 'mcp__mssql__task_list'
    : null;
  return 'Connection warm-up only. '
    + (hint
        ? `Load the tool \`${hint}\` with ToolSearch query \`select:${hint}\`, then call it once with a minimal argument and reply READY. If a server reports it is still connecting, keep retrying that same select until it loads.`
        : 'If you have any MCP read tool, load one by its full name and call it once, then reply READY.')
    + ' Do nothing else.';
}

// A warm process is one growing session, so a scored run would otherwise "see"
// the warm-up turn and any earlier run's messages. This banner makes each run
// self-contained despite the shared session — the fix for cross-run history bleed.
const RESET_BANNER =
  '=== NEW INDEPENDENT REQUEST ===\nIgnore every earlier message in this session; '
  + 'they are unrelated warm-up/other tasks. Answer ONLY the request below, and call '
  + 'the tools you need freshly — do not assume a prior tool result still applies.\n\n';

// Keyed by model/mode/servers ONLY (not the agent system prompt) so every agent
// on the same connection set shares one warm process → one MCP cold-start total.
function poolKey({ model, allowWrites, servers }) {
  return [mapModel(model), allowWrites ? 'w' : 'r', [...servers].sort().join(',')].join('|');
}

function spawnWarm({ model, tools = [], allowWrites, servers }) {
  const runner = resolveRunner();
  const mcpConfig = writeMcpConfig(servers);
  // Same read/write gate as the one-shot path — in read mode we allow ONLY the
  // pre-filtered read tools, never a server wildcard, so the warm pool keeps the
  // exact read-only guarantee. The read-tool set is agent-independent (it depends
  // only on servers+mode), so it correctly bounds every agent sharing this
  // process. NOTE: the agent's system prompt is NOT baked in here (that would
  // force a separate process — and separate MCP cold-start — per agent); it is
  // injected into each turn's message instead, so ALL agents on the same
  // model/mode/servers share ONE warm MCP connection.
  const allowed = allowedTools({ tools, allowWrites, servers });
  const args = [
    ...runner.base,
    '--print',
    '--input-format', 'stream-json',   // keep the process alive for many turns
    '--output-format', 'stream-json',
    '--verbose',
    '--model', mapModel(model),
    '--effort', effortFor(model),
    '--permission-mode', 'default',
    '--mcp-config', mcpConfig,
    '--strict-mcp-config',
    '--no-session-persistence',        // ephemeral: don't litter resumable sessions
  ];
  if (allowed.length) args.push('--allowedTools', allowed.join(','));

  const child = spawn(runner.cmd, args, {
    cwd: ROOT, shell: !!runner.shell, env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return new WarmProc(child, mcpConfig, poolKey({ model, allowWrites, servers }));
}

// Get a warm, MCP-connected process for this signature, creating (and priming
// with a one-time warm-up turn) if needed. Concurrent callers share creation.
async function acquireWarm(opts) {
  const key = poolKey(opts);
  let wp = _pool.get(key);
  if (wp && !wp.dead) return wp;
  if (_creating.has(key)) return _creating.get(key);

  const p = (async () => {
    const proc = spawnWarm(opts);
    // Prime it: drive warm-up turns until one lands a REAL (non-ToolSearch) MCP
    // tool call — proof the server actually connected. A single turn isn't enough
    // because a slow server (ha-mcp) can still be "connecting", and the agent then
    // gives up mid-turn; so we retry across turns (letting the handshake advance
    // between them) until a call succeeds or the budget runs out. This is what
    // makes a reused warm process reliably hot instead of hopefully hot.
    const deadline = Date.now() + WARM_WARMUP_MS;
    let warm = false;
    try {
      const wprompt = warmupPrompt(opts.servers);
      while (Date.now() < deadline && !proc.dead && !warm) {
        for await (const ev of proc.turn(wprompt)) {
          if (ev.type === 'tool_call' && ev.name && ev.name !== 'ToolSearch') warm = true;
        }
        if (!warm) await new Promise(r => setTimeout(r, 3000));  // let the handshake advance, retry
      }
    } catch (e) {
      proc.kill();
      throw new Error(`warm-up failed: ${e.message}${proc.stderr ? ' | ' + proc.stderr.trim().slice(0, 200) : ''}`);
    }
    if (!warm) {
      proc.kill();
      throw new Error(`warm-up could not connect MCP within ${WARM_WARMUP_MS}ms${proc.stderr ? ' | ' + proc.stderr.trim().slice(0, 200) : ''}`);
    }
    proc.turns = 0;   // count only scored runs toward the bleed cap, not warm-up
    _pool.set(key, proc);
    return proc;
  })();

  _creating.set(key, p);
  try { return await p; }
  finally { _creating.delete(key); }
}

async function* runClaudeCodeWarm(opts) {
  let wp;
  try {
    wp = await acquireWarm(opts);
  } catch (e) {
    // Any warm-path setup failure → fall back to a one-shot spawn so enabling
    // the pool can never make a run fail where the default would have worked.
    console.warn('[claude-code] warm pool unavailable, falling back to one-shot:', e.message);
    yield* runClaudeCodeOneShot(opts);
    return;
  }

  const key = wp.key;
  try {
    // The agent's system prompt rides in the message (not baked into the process),
    // so this shared process can act as any agent per turn. RESET_BANNER + the
    // role preamble keep each scored run self-contained despite the shared session.
    const roled = opts.system
      ? `[ROLE FOR THIS REQUEST]\n${opts.system}\n\n${RESET_BANNER}${foldHistory(opts.history || [], opts.prompt)}`
      : RESET_BANNER + foldHistory(opts.history || [], opts.prompt);
    yield* wp.turn(roled);
  } finally {
    // Recycle when the shared session has grown enough to risk cross-run bleed;
    // otherwise keep it warm and arm the idle timer.
    if (wp.dead || wp.turns >= WARM_TURN_CAP) { _pool.delete(key); wp.kill(); }
    else wp.touchIdle(() => _pool.delete(key));
  }
}

function shutdownWarmPool() {
  for (const wp of _pool.values()) wp.kill();
  _pool.clear();
}
process.on('exit', shutdownWarmPool);
process.on('SIGINT', () => { shutdownWarmPool(); process.exit(0); });
process.on('SIGTERM', () => { shutdownWarmPool(); process.exit(0); });

// ── Dispatcher ───────────────────────────────────────────────────────────────
async function* runClaudeCode(opts) {
  if (warmEnabled()) yield* runClaudeCodeWarm(opts);
  else yield* runClaudeCodeOneShot(opts);
}

module.exports = { runClaudeCode, probeClaudeCli, shutdownWarmPool, turnCost };
