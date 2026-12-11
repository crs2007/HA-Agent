#!/usr/bin/env node
'use strict';

/**
 * server.js — host-side agent orchestrator for the HA Agent Console.
 *
 * Runs on the Windows host (NOT in the task-server container) because it spawns
 * the project's stdio MCP servers and needs host paths / credentials. Exposes:
 *   GET /api/health        — liveness + connected MCP tool names
 *   GET /api/providers     — which LLM providers are configured + model lists
 *   GET /api/orch/agents   — the BMAD agent roster
 *   GET /api/agent-stream  — SSE: run an agent and stream text + tool activity
 *
 * The browser (served from the :3001 portal) connects here at :3002 via SSE.
 */

require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { McpManager } = require('./mcp-manager');
const { runAgent, filterTools, probeClaudeCli } = require('./providers');
const { parseRoster, loadSystemPrompt } = require('./agents');
const {
  parseHandoff, checkHandoff, MAX_HANDOFF_DEPTH,
  parseRisk, reviewTierForRisk, tierForRosterModel,
  parseTaskId, normalizeTaskId, taskIdForHop,
} = require('./handoff');
const db = require('./db');
const { FreeRunner } = require('./free-runner');
const { selectModels, keyStatus } = require('./openrouter-models');
const features = require('./features');

const PORT = process.env.ORCH_PORT || 3002;
const SCHED_DIR = path.join(__dirname, '..', '..', 'tools', 'scheduled');
const SCHED_LOGS = path.join(SCHED_DIR, 'logs');

// Whether the local Claude Code CLI is installed + reachable (subscription-billed
// provider). Probed once at startup; read by providerStatus(). See claude-cli.js.
let claudeReady = false;

// ── MCP: connect to a curated subset of the project's .mcp.json servers ──────
// (mssql/Tix, ha-mcp, github, proxmox by default; override via ORCH_MCP_SERVERS).
// Each connected server's tools are namespaced `serverId__tool`; the console
// picks which servers to expose per run. See mcp-manager.js.
const mcp = new McpManager();
let mcpReady = false;

// Free OpenRouter models (`:free` only — providers.js assertFreeModels re-checks
// every call). providerStatus() is sync, so the per-tier picks are a snapshot of
// the live catalog taken at startup (refreshOpenrouterTiers). The free runner is
// created only when FREE_RUNNER=1.
let openrouterTiers = {};
let freeRunner = null;
async function refreshOpenrouterTiers() {
  if (!process.env.OPENROUTER_API_KEY) return;
  const top = async profile => (await selectModels({}, { profile, max_models: 1 })).models[0];
  openrouterTiers = { high: await top('reasoning'), balanced: await top('code'), fast: await top('fast') };
}

// Comma-separated env override (e.g. OPENAI_MODELS=gpt-4o,gpt-4o-mini); empty → [].
function envModels(name) {
  return (process.env[name] || '').split(',').map(s => s.trim()).filter(Boolean);
}

// Build a provider entry from a Claude-tier→model map. Tiers mirror Claude's
// reference tiers — high≈opus, balanced≈sonnet, fast≈haiku — so the console can
// auto-default to the vendor's equivalent of the selected agent's tier. An env
// override (high→balanced→fast order) replaces the curated defaults when set.
function tierEntry(configured, tiers, defaultTier, override) {
  const t = override.length
    ? { high: override[0], balanced: override[1] || override[0], fast: override[override.length - 1] }
    : tiers;
  const models = [...new Set([t.high, t.balanced, t.fast].filter(Boolean))];
  return { configured, tiers: t, models, default: t[defaultTier] };
}

function providerStatus() {
  const ollamaModels = (process.env.OLLAMA_MODELS || 'llama3.1:latest')
    .split(',').map(s => s.trim()).filter(Boolean);
  const ollamaDefault = ollamaModels[0];
  const claudeTiers = { high: 'claude-opus-5-5', balanced: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' };
  return {
    anthropic: tierEntry(
      !!process.env.ANTHROPIC_API_KEY, claudeTiers,
      'balanced', envModels('ANTHROPIC_MODELS')),
    // Subscription-billed: same Claude models, run via the local Claude Code CLI
    // (Pro/Max login) instead of an API key. See claude-cli.js.
    'claude-code': tierEntry(
      claudeReady, claudeTiers,
      'balanced', envModels('CLAUDE_CODE_MODELS')),
    openai: tierEntry(
      !!process.env.OPENAI_API_KEY,
      { high: 'gpt-4o', balanced: 'gpt-4o', fast: 'gpt-4o-mini' },
      'fast', envModels('OPENAI_MODELS')),
    gemini: tierEntry(
      !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
      { high: 'gemini-2.5-pro', balanced: 'gemini-2.5-flash', fast: 'gemini-2.5-flash-lite' },
      'balanced', envModels('GEMINI_MODELS')),
    // Free models only ($0). OPENROUTER_MODELS (high→balanced→fast) overrides the
    // startup catalog picks; a non-`:free` id is refused at call time.
    openrouter: tierEntry(
      !!process.env.OPENROUTER_API_KEY, openrouterTiers,
      'balanced', envModels('OPENROUTER_MODELS')),
    ollama: {
      configured: true,
      base: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
      // Local models vary, so every tier resolves to the configured default.
      tiers: { high: ollamaDefault, balanced: ollamaDefault, fast: ollamaDefault },
      models: ollamaModels,
      default: ollamaDefault,
    },
  };
}

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/api/health', (req, res) =>
  res.json({
    ok: true, mcpReady, memory: db.isAvailable(),
    servers: mcp.servers,
    tools: mcp.tools.map(t => t.name),
  }));

app.get('/api/providers', (req, res) => res.json(providerStatus()));

app.get('/api/orch/agents', (req, res) => res.json(parseRoster()));

// ── Free-model runner (free-runner.js) ───────────────────────────────────────
app.get('/api/free-runner/status', async (req, res) => {
  const quota = process.env.OPENROUTER_API_KEY ? await keyStatus() : null;
  if (!freeRunner) return res.json({ enabled: false, reason: process.env.FREE_RUNNER === '1' ? 'OPENROUTER_API_KEY not set' : 'FREE_RUNNER is not 1', quota });
  res.json({ ...freeRunner.status(), quota });
});

// Run one tick now. ?task=T123 targets one task (still subject to the safety
// rules); without it, the runner picks the next eligible task. Works even when
// the timer is off (FREE_RUNNER=0) as long as OPENROUTER_API_KEY is set.
app.post('/api/free-runner/run-now', async (req, res) => {
  if (!process.env.OPENROUTER_API_KEY) return res.status(400).json({ error: 'OPENROUTER_API_KEY not set' });
  if (!mcpReady) return res.status(503).json({ error: 'MCP not ready' });
  const runner = freeRunner || (freeRunner = new FreeRunner(mcp));
  const onlyId = normalizeTaskId(req.query.task) || null;
  try { res.json(await runner.tick(onlyId)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Connected MCP servers + per-server tool counts, for the console's server picker.
app.get('/api/orch/mcp-servers', (req, res) => res.json(mcp.servers));

// ── Scheduled triggers (host-only) ───────────────────────────────────────────
// The :3001 portal is a Linux container — it can neither query Windows Task
// Scheduler nor see tools/scheduled/logs/. The orchestrator runs on the host, so
// it can. Returns the registered `HA_Agent *` tasks (state, next/last run,
// result), the weekly-gate markers, and recent run-log files.
// Resolve a PowerShell executable by full path — the orchestrator inherits a
// trimmed PATH that may not include System32, so a bare `powershell` can fail to
// spawn (-> empty task list). Prefer explicit full paths.
function resolvePwsh() {
  const candidates = [
    process.env.PWSH_PATH,
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch { /* next */ } }
  return 'powershell';
}

function listScheduledTasks() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const ps = resolvePwsh();
    // -AsArray is PS7-only; omit it and normalize a single object on the JS side.
    const script =
      "$ErrorActionPreference='SilentlyContinue';" +
      "Get-ScheduledTask | Where-Object { $_.TaskName -like 'HA_Agent*' } | ForEach-Object {" +
      "  $i = $_ | Get-ScheduledTaskInfo;" +
      "  [pscustomobject]@{" +
      "    name=$_.TaskName; state=\"$($_.State)\";" +
      "    nextRun=$(if($i.NextRunTime){$i.NextRunTime.ToString('o')});" +
      "    lastRun=$(if($i.LastRunTime -and $i.LastRunTime.Year -gt 1999){$i.LastRunTime.ToString('o')});" +
      "    lastResult=$i.LastTaskResult" +
      "  }" +
      "} | ConvertTo-Json -Depth 3";
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return resolve([]);
        try { const j = JSON.parse(stdout); resolve(Array.isArray(j) ? j : [j]); }
        catch { resolve([]); }
      });
  });
}

// Enable or disable one registered `HA_Agent *` scheduled task. The name must be
// one Task Scheduler already lists; it reaches PowerShell through an env var, so
// it is never spliced into the script text.
function setScheduledTaskEnabled(name, enabled) {
  return new Promise((resolve, reject) => {
    const script = "$ErrorActionPreference='Stop';" +
      (enabled ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask') +
      " -TaskName $env:HA_SCHED_TASK | Out-Null; (Get-ScheduledTask -TaskName $env:HA_SCHED_TASK).State.ToString()";
    execFile(resolvePwsh(), ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15000, windowsHide: true, env: { ...process.env, HA_SCHED_TASK: name } },
      (err, stdout, stderr) => err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(stdout.trim()));
  });
}

app.post('/api/scheduled/tasks/enabled', async (req, res) => {
  const { name, enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
  if (process.platform !== 'win32') return res.status(501).json({ error: 'Task Scheduler is Windows-only' });
  const known = (await listScheduledTasks()).map(t => t.name);
  if (!known.includes(name)) return res.status(404).json({ error: `not a registered HA_Agent task: ${name}` });
  try { res.json({ name, state: await setScheduledTaskEnabled(name, enabled) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Feature switches (features.js) — the board's Settings screen ─────────────
app.get('/api/features', (req, res) => {
  const list = features.list();
  const fr = list.find(f => f.key === 'free_runner');
  if (fr) {
    fr.running = !!(freeRunner && freeRunner.timer);
    if (!process.env.OPENROUTER_API_KEY) fr.blocked = 'OPENROUTER_API_KEY is not set in .env';
  }
  res.json({ features: list });
});

app.post('/api/features/:key', (req, res) => {
  const key = req.params.key;
  if (key === 'free_runner' && req.body?.enabled === true) {
    if (!process.env.OPENROUTER_API_KEY) return res.status(400).json({ error: 'OPENROUTER_API_KEY is not set in .env' });
    if (!mcpReady) return res.status(503).json({ error: 'MCP not ready yet — try again shortly' });
  }
  let f;
  try { f = features.set(key, req.body || {}); }
  catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
  if (key === 'free_runner') {
    // (Re)start on enable or interval change; stop on disable.
    if (freeRunner) freeRunner.stop();
    if (f.enabled) {
      freeRunner = freeRunner || new FreeRunner(mcp);
      freeRunner.start(Number(process.env.FREE_RUNNER_INTERVAL_MIN) || 15);
    }
    f.running = !!(freeRunner && freeRunner.timer);
  }
  console.log(`[features] ${key} → ${f.enabled ? 'on' : 'off'}${f.settings.length ? ' ' + JSON.stringify(Object.fromEntries(f.settings.map(s => [s.key, s.value]))) : ''}`);
  res.json(f);
});

app.get('/api/scheduled/tasks', async (req, res) => {
  const tasks = await listScheduledTasks();
  let runs = [], markers = {};
  try {
    if (fs.existsSync(SCHED_LOGS)) {
      const files = fs.readdirSync(SCHED_LOGS);
      runs = files.filter(f => /\.(log|txt)$/i.test(f))
        .map(f => { const st = fs.statSync(path.join(SCHED_LOGS, f)); return { name: f, size: st.size, mtime: st.mtime }; })
        .sort((a, b) => new Date(b.mtime) - new Date(a.mtime)).slice(0, 8);
      for (const f of files.filter(f => /last-success$/.test(f))) {
        try { markers[f] = fs.readFileSync(path.join(SCHED_LOGS, f), 'utf8').trim(); } catch { /* skip */ }
      }
    }
  } catch { /* logs dir unreadable — return tasks only */ }
  res.json({ tasks, runs, markers });
});

// ── Conversation memory (chat schema) ───────────────────────────────────────
app.get('/api/conversations', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  try { res.json(await db.listConversations(Number(req.query.limit) || 50)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/conversations/:id/messages', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  try { res.json(await db.getMessages(req.params.id)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/conversations/:id', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  try { await db.deleteConversation(req.params.id); res.sendStatus(204); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Run outcomes (the improvement loop) ──────────────────────────────────────
// Recent runs with their captured metrics + 👍/👎 verdicts, and a verdict-setter
// the console calls from the thumbs buttons.
app.get('/api/runs', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  try { res.json(await db.listRuns(Number(req.query.limit) || 50)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/runs/:id/verdict', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  const verdict = (req.body && req.body.verdict) || '';
  if (verdict && verdict !== 'up' && verdict !== 'down') {
    return res.status(400).json({ error: "verdict must be 'up', 'down', or '' to clear" });
  }
  try { res.json({ ok: await db.setVerdict(req.params.id, verdict) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Latency telemetry over a trailing window (schema 14). Percentiles are
// computed in SQL, not here — the weekly audit triages these numbers, it never
// derives them, so there is exactly one implementation of "p95".
app.get('/api/telemetry', async (req, res) => {
  if (!db.isAvailable()) return res.status(503).json({ error: 'memory DB unavailable' });
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
  try {
    const [tools, runs, servers] = await Promise.all([
      db.telemetry('chat.usp_Telemetry_ToolLatency', days),
      db.telemetry('chat.usp_Telemetry_RunLatency', days),
      db.telemetry('chat.usp_Telemetry_ServerStarts', days),
    ]);
    res.json({ days, generated_at: new Date().toISOString(), tools, runs, servers });
  } catch (e) {
    // A missing schema 14 is a setup problem, not a server fault — say which.
    res.status(500).json({ error: e.message, hint: 'Apply tools/database/14_telemetry.sql' });
  }
});

app.get('/api/agent-stream', async (req, res) => {
  const agent = req.query.agent || 'ha-task-manager';
  const provider = req.query.provider || 'ollama';
  const prompt = req.query.prompt;
  const allowWrites = req.query.write === '1';
  // Per-run server picker: comma-separated server ids. Empty → all connected.
  const selectedServers = (req.query.servers || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (!prompt) return res.status(400).json({ error: 'prompt query param required' });

  const ps = providerStatus()[provider];
  if (!ps) return res.status(400).json({ error: `unknown provider: ${provider}` });
  if (!ps.configured) return res.status(400).json({ error: `provider ${provider} not configured (missing API key)` });
  const model = req.query.model || ps.default;

  // Memory is on only when requested AND the chat DB is reachable.
  const memory = req.query.memory === '1' && db.isAvailable();
  let conversationId = req.query.conversation || null;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  if (res.flushHeaders) res.flushHeaders();
  const sse = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // Auto-chain handoffs: when on, a HANDOFF directive is run automatically (until
  // a loop is detected or the depth cap is hit). When off, the handoff is still
  // parsed, recorded, and surfaced — but Sharon drives the next hop.
  const chainHandoffs = req.query.chain === '1';

  // Board task this chain works on (chat.AgentRuns.task_id → cost per finished
  // task): an explicit ?task=T364 wins, else the first T-ID in the prompt. A
  // chained hop records its own prompt's ID if it names one, else this one.
  const chainTaskId = normalizeTaskId(req.query.task) || parseTaskId(prompt);

  try {
    if (!mcpReady) { sse('error', { error: 'MCP not ready' }); return res.end(); }

    if (memory && !conversationId) {
      const conv = await db.createConversation({ agent, provider, model, title: prompt.slice(0, 80) });
      conversationId = conv.conversation_id;
    }
    // One id ties every run + handoff of this thread together (= conversation_id
    // when memory is on, else an ephemeral id just for this connection's chain).
    const chainId = conversationId || crypto.randomUUID();

    // Tools + the security gate are computed once and shared across every hop.
    const usedServers = selectedServers.length ? selectedServers : mcp.readyIds;
    const tools = filterTools(mcp.toolsForServers(selectedServers), allowWrites);
    // SECURITY GATE: mcp.callTool() will execute ANY connected tool by name —
    // filterTools() only controls what's advertised. A model (or a prompt
    // injection) can name a write tool that was hidden in read-only mode, or a
    // tool on a server not selected for this run. Enforce the filtered set at
    // execution time, not just advertisement time.
    const allowed = new Set(tools.map(t => t.name));
    const callTool = (n, a) => {
      if (!allowed.has(n)) {
        const why = allowWrites
          ? 'it is not a connected tool on a server selected for this run'
          : 'this run is READ-ONLY — write tools are disabled';
        return Promise.resolve({ text: `Refused: tool "${n}" is not available (${why}). Only the tools listed for this run may be called.`, isError: true });
      }
      return mcp.callTool(n, a);
    };

    // Run one agent turn: stream its events, capture outcome metrics, persist the
    // run row, and emit a `run` event (carries run_id for the 👍/👎 verdict).
    const runOneAgent = async (curAgent, curPrompt, model, firstHop = false) => {
      let history = [];
      if (memory) {
        history = await db.getHistory(conversationId);
        await db.addMessage({ conversationId, role: 'user', content: curPrompt });
      }
      sse('meta', {
        agent: curAgent, provider, model,
        mode: allowWrites ? 'write' : 'read-only',
        memory, conversation: conversationId, servers: usedServers,
      });
      const system = loadSystemPrompt(curAgent, { allowWrites, servers: usedServers, provider });
      sse('tools', { tools: tools.map(t => t.name) });

      let assistantText = '', toolCalls = 0, toolErrors = 0, hitMax = false, fabricated = false, usage = null;
      let cliDurationMs = null, cliApiDurationMs = null, costUsd = null;
      // Our own wall clock for the run. chat.AgentRuns.created_at is the INSERT
      // time (i.e. run END), so without this the elapsed time is unrecoverable.
      const runStartedAt = new Date();
      const runT0 = process.hrtime.bigint();
      for await (const ev of runAgent({
        provider, model, system, prompt: curPrompt, tools, history, callTool,
        // Used only by the claude-code provider (owns its own MCP loop): the gate
        // and which servers to scope its --mcp-config to.
        allowWrites, servers: usedServers,
      })) {
        if (ev.type === 'tool_call') toolCalls++;
        else if (ev.type === 'tool_result' && ev.isError) toolErrors++;
        else if (ev.type === 'warning') fabricated = true;
        else if (ev.type === 'done') {
          usage = ev.usage;
          // claude-code only: the CLI measures its own turn. Kept alongside our
          // wall clock so we can tell model time from tool time.
          if (ev.cliDurationMs != null) cliDurationMs = ev.cliDurationMs;
          if (ev.cliApiDurationMs != null) cliApiDurationMs = ev.cliApiDurationMs;
          if (ev.costUsd != null) costUsd = ev.costUsd;
          else if (provider === 'openrouter') costUsd = 0;   // `:free` only (assertFreeModels)
          if (ev.note === 'max turns reached') hitMax = true;
        }
        else if (ev.type === 'text' && ev.text) assistantText += (assistantText ? '\n' : '') + ev.text;
        sse(ev.type, ev);
      }

      if (memory && assistantText) {
        await db.addMessage({ conversationId, role: 'assistant', content: assistantText, provider, model });
      }

      // Normalize token usage across providers (anthropic: input/output_tokens;
      // openai-compatible: prompt/completion_tokens; claude-code: input/output).
      const inputTokens  = usage ? (usage.input_tokens  ?? usage.prompt_tokens     ?? null) : null;
      const outputTokens = usage ? (usage.output_tokens ?? usage.completion_tokens ?? null) : null;
      // With prompt caching nearly all input is cache reads — the real cost driver.
      const cacheReadTokens  = usage ? (usage.cache_read_input_tokens ?? null) : null;
      const cacheWriteTokens = usage ? (usage.cache_creation_input_tokens ?? null) : null;
      const taskId = firstHop ? chainTaskId : taskIdForHop(curPrompt, chainTaskId);
      const runDurationMs = Number(process.hrtime.bigint() - runT0) / 1e6;
      let runId = null;
      try {
        runId = await db.recordRun({
          conversationId, chainId, agent: curAgent, provider, model,
          mode: allowWrites ? 'write' : 'read-only', servers: usedServers, prompt: curPrompt,
          toolCalls, toolErrors, hitMaxTurns: hitMax, fabricated, inputTokens, outputTokens,
          note: hitMax ? 'max turns reached' : null,
          startedAt: runStartedAt, durationMs: Math.round(runDurationMs),
          cliDurationMs, cliApiDurationMs,
          cacheReadTokens, cacheWriteTokens, costUsd, taskId,
        });
      } catch (e) { console.warn('[recordRun] outcome not persisted (schema 11 missing / DB down?):', e.message); }
      console.log(`[run] ${curAgent} model=${model} task=${taskId || '-'} in=${inputTokens} cacheRead=${cacheReadTokens} cacheWrite=${cacheWriteTokens} out=${outputTokens} cost=${costUsd != null ? '$' + costUsd.toFixed(4) : '-'}`);
      sse('run', {
        runId, agent: curAgent, model, toolCalls, toolErrors, hitMaxTurns: hitMax, fabricated,
        inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, taskId,
        durationMs: Math.round(runDurationMs), cliDurationMs, cliApiDurationMs,
      });
      return assistantText;
    };

    // Handoff loop: run the agent, follow a HANDOFF directive to the next agent,
    // stop on a detected loop (or when auto-chaining is off). The bound is a
    // backstop; checkHandoff() already caps depth and catches ping-pong cycles.
    // Each chained hop runs on the TARGET agent's tier (config.yaml roster), not
    // the caller's model; a reviewer hop's tier comes from the [risk:*] tag.
    const roster = parseRoster();
    const hopModel = (to, task) => {
      const tier = to === 'ha-reviewer'
        ? reviewTierForRisk(parseRisk(task))
        : tierForRosterModel((roster.find(a => a.name === to) || {}).model);
      return tier ? (ps.tiers[tier] || model) : null;
    };

    let curAgent = agent, curPrompt = prompt, curModel = model;
    const agentChain = [agent];
    for (let hop = 0; hop <= MAX_HANDOFF_DEPTH; hop++) {
      const assistantText = await runOneAgent(curAgent, curPrompt, curModel, hop === 0);
      const h = parseHandoff(assistantText);
      if (!h) break;

      const nextModel = hopModel(h.to, h.task);
      let check = checkHandoff(agentChain, h.to);
      if (check.ok && nextModel === null) {
        check = { ...check, ok: false, looped: false, reason: 'risk:low — no reviewer run (producer self-check per review-risk-tiers.md)' };
      }
      try {
        await db.recordHandoff({ chainId, from: curAgent, to: h.to, task: h.task, looped: check.looped, reason: check.reason });
      } catch { /* best-effort */ }
      sse('handoff', {
        from: curAgent, to: h.to, task: h.task,
        ok: check.ok, looped: check.looped, reason: check.reason,
        chain: agentChain.concat(h.to),
        willContinue: chainHandoffs && check.ok,
      });

      if (!check.ok) break;          // loop / depth cap — stop and surface it
      if (!chainHandoffs) break;     // recorded; Sharon drives the next hop
      agentChain.push(h.to);
      curAgent = h.to; curPrompt = h.task; curModel = nextModel;
    }
    sse('end', {});
  } catch (e) {
    sse('error', { error: e.message });
  } finally {
    res.end();
  }
});

(async () => {
  try {
    await mcp.start();
    mcpReady = mcp.readyIds.length > 0;
    for (const s of mcp.servers) {
      console.log(s.ready
        ? `  ✓ ${s.id} — ${s.toolCount} tools`
        : `  ✗ ${s.id} — ${s.error}`);
    }
    console.log(`MCP ready — ${mcp.tools.length} tools from ${mcp.readyIds.length} server(s): ${mcp.readyIds.join(', ') || 'none'}`);
    if (!mcpReady) console.error('No MCP servers connected (agent runs will error).');
  } catch (e) {
    console.error('MCP connect failed (agent runs will error):', e.message);
  }
  try {
    await db.init();
    console.log('Memory DB connected (chat schema) — conversation memory enabled');
  } catch (e) {
    console.error('Memory DB unavailable (memory disabled, agent still runs):', e.message);
  }
  try {
    claudeReady = await probeClaudeCli();
    console.log(claudeReady
      ? 'Claude Code CLI found — "claude-code" provider available (subscription-billed)'
      : 'Claude Code CLI not found — "claude-code" provider disabled (install & log in `claude`, or set CLAUDE_CLI_JS)');
  } catch (e) {
    console.error('Claude Code probe failed ("claude-code" provider disabled):', e.message);
  }
  try {
    await refreshOpenrouterTiers();
    if (process.env.OPENROUTER_API_KEY)
      console.log(`OpenRouter free models — high=${openrouterTiers.high} balanced=${openrouterTiers.balanced} fast=${openrouterTiers.fast}`);
  } catch (e) {
    console.error('OpenRouter catalog unavailable ("openrouter" provider has no default models):', e.message);
  }
  if (process.env.FREE_RUNNER === '1' && mcpReady) {
    freeRunner = new FreeRunner(mcp);
    freeRunner.start(Number(process.env.FREE_RUNNER_INTERVAL_MIN) || 15);
  }
  app.listen(PORT, () => console.log(`HA Agent Orchestrator on http://localhost:${PORT}`));
})();
