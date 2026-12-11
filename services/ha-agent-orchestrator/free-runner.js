'use strict';

/**
 * free-runner.js — works Tix board tasks with FREE OpenRouter models only.
 *
 * Loop (one task at a time, every FREE_RUNNER_INTERVAL_MIN):
 *   1. pick an eligible task via the board REST API (never SQL)
 *   2. pick free models for it from the task + model properties (openrouter-models.js)
 *   3. run the task's agent persona READ-ONLY (ha-mcp read tools + board read)
 *   4a. success  → solution (status proposed) + task status planned → "Plan ready" push;
 *                  applying it stays a human / Reviewer step (live-instance-first)
 *   4b. decision → POST /api/x/decision/:id → task blocked + HA actionable push;
 *                  the answer sets the task open again and the runner resumes with it
 *   4c. failure  → next model; after all models, a GAVE UP note (not picked again)
 *
 * Markers it writes in task notes (no schema change; the board has no tags):
 *   [free-runner] claimed …   [free-runner] proposal …   [free-runner] GAVE UP …
 * Markers it reads in description/notes:
 *   [free-ok]   opt a task in even if its category isn't on the allow-list
 *   [free-skip] never touch this task
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { runAgent, filterTools } = require('./providers');
const { parseRoster, loadSystemPrompt } = require('./agents');
const { selectModels, recordOutcome, keyStatus, profileForTask } = require('./openrouter-models');
const { parseHandoff, parseRisk } = require('./handoff');
const db = require('./db');

const CONFIG_FILE = path.join(__dirname, 'free-runner.config.json');
const STATE_FILE = path.join(__dirname, 'data', 'free-runner-state.json');
const BOARD = (process.env.TASK_API_URL || 'http://localhost:3001').replace(/\/$/, '');

const DEFAULTS = {
  mode: 'category',                       // 'category' (allow-list or [free-ok]) | 'opt-in' ([free-ok] only)
  categories: ['automation', 'script', 'fix', 'config', 'investigation', 'health', 'watchman', 'bug'],
  exclude_severities: ['critical'],
  servers: ['ha-mcp'],
  deny_tools: ['ha_get_camera_image', 'ha_get_logs'],   // no images / raw logs to third-party endpoints
  allow: [], deny: [],                    // model id substrings
  min_context_k: 32,
  max_models: 3,
  max_turns: 15,
  max_claims: 2,
  max_tasks_per_day: 15,                  // worst case ~45 req/task (15 turns × 3 models) vs 1000/day quota
  min_remaining_requests: 15,             // keep a buffer of the free daily quota
  min_answer_chars: 200,
};

const CLAIM = '[free-runner] claimed';
const GAVE_UP = '[free-runner] GAVE UP';
const ANSWERED = '[DECISION ANSWERED]';
const ASKED = '[DECISION NEEDED]';
const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1 };

function loadConfig() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}
function loadState() {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (s.date === today) return s;
  } catch { /* fresh */ }
  return { date: today, tasks: 0, log: [] };
}
function saveState(s) {
  try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }
  catch (e) { console.warn('[free-runner] state not saved:', e.message); }
}

// ── Board REST client ───────────────────────────────────────────────────────
async function board(method, p, body) {
  const res = await fetch(BOARD + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(`${method} ${p} → ${res.status} ${j?.error || text}`), { status: res.status });
  return j;
}

const lastIdx = (s, m) => String(s || '').lastIndexOf(m);

// What the runner should do with a task, or null to skip it.
function classify(task, cfg, dueMap, blockedSet) {
  const notes = task.notes || '';
  const text = `${task.description || ''}\n${notes}`;
  if (task.status !== 'open') return null;
  if (text.includes('[free-skip]')) return null;
  if ((cfg.exclude_severities || []).includes(task.severity)) return null;
  if (blockedSet.has(task.id)) return null;
  const due = dueMap.get(task.id);
  if (due && due > new Date().toISOString().slice(0, 10)) return null;
  if (lastIdx(notes, ASKED) > lastIdx(notes, ANSWERED)) return null;          // still waiting on Sharon

  const lastAnswer = lastIdx(notes, ANSWERED);
  const resume = lastAnswer >= 0 && lastAnswer > lastIdx(notes, CLAIM) && notes.includes(CLAIM);
  if (resume) return 'resume';

  if (lastIdx(notes, GAVE_UP) >= 0) return null;
  const claims = notes.split(CLAIM).length - 1;
  const answers = notes.split(ANSWERED).length - 1;
  if (claims - answers >= cfg.max_claims) return null;
  if (task.solution_status) return null;                                     // already has a solution

  const optIn = text.includes('[free-ok]');
  if (cfg.mode === 'opt-in') return optIn ? 'new' : null;
  return optIn || (cfg.categories || []).includes(String(task.category || '').toLowerCase()) ? 'new' : null;
}

async function pickTask(cfg, onlyId) {
  const [tasks, due, links] = await Promise.all([
    onlyId ? board('GET', `/api/tasks/${onlyId}`).then(t => [t]) : board('GET', '/api/tasks?status=open'),
    board('GET', '/api/x/due').catch(() => []),
    board('GET', '/api/tasks/links').catch(() => []),
  ]);
  const dueMap = new Map((due || []).map(d => [String(d.task_id).trim(), d.due_date]));
  const blockedSet = new Set((links || []).filter(l => l.is_open).map(l => String(l.task_id).trim()));
  const cands = [];
  for (const t of tasks) {
    const kind = classify(t, cfg, onlyId ? new Map() : dueMap, blockedSet);
    if (kind) cands.push({ task: t, kind });
  }
  cands.sort((a, b) =>
    (b.kind === 'resume') - (a.kind === 'resume')
    || (SEV_RANK[b.task.severity] || 0) - (SEV_RANK[a.task.severity] || 0)
    || new Date(a.task.created_at) - new Date(b.task.created_at));
  return cands[0] || null;
}

function agentFor(task) {
  const roster = parseRoster().map(a => a.name);
  if (roster.includes(task.agent) && task.agent !== 'ha-task-manager') return task.agent;
  const c = String(task.category || '').toLowerCase();
  if (c === 'dashboard') return 'ha-dashboard-designer';
  if (['watchman', 'health'].includes(c)) return 'ha-reviver';
  return 'ha-developer';
}

// ── Local (non-MCP) tools ────────────────────────────────────────────────────
const LOCAL_TOOLS = [
  {
    name: 'request_decision',
    description: 'Ask Sharon (the home owner) to choose when you face a REAL decision you must not make alone: a destructive or user-visible change, two valid designs with different trade-offs, or information only she has. Do NOT use it to ask permission to continue, to confirm an obvious step, or because you are unsure how to use a tool. Give 2-4 concrete options, each with a one-line consequence, and recommend exactly one. After calling it, stop.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'One clear question.' },
        options: {
          type: 'array', minItems: 2, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Short key: A, B, C or D' },
              label: { type: 'string', description: 'Option, max ~8 words' },
              detail: { type: 'string', description: 'One-line consequence' },
            },
            required: ['key', 'label'],
          },
        },
        recommended: { type: 'string', description: 'Key of the option you recommend' },
        context: { type: 'string', description: 'What you found so far, so the work resumes without redoing it' },
      },
      required: ['question', 'options', 'recommended'],
    },
  },
  {
    name: 'board_get_task',
    description: 'Read another Tix board task by id (e.g. T123): title, description, plan, notes, solution. Read-only.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'board_search',
    description: 'Search all Tix board tasks (active and archived) for text — useful to find earlier fixes for the same entity or problem. Read-only.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  },
];

async function callLocal(name, args) {
  if (name === 'board_get_task') {
    const t = await board('GET', `/api/tasks/${encodeURIComponent(String(args.id || '').trim())}`);
    const pick = ({ id, title, status, severity, category, description, plan, notes, solution }) =>
      ({ id, title, status, severity, category, description, plan, notes: (notes || '').slice(-3000), solution });
    return { text: JSON.stringify(pick(t)) };
  }
  if (name === 'board_search') {
    return { text: JSON.stringify(await board('GET', `/api/x/search?q=${encodeURIComponent(String(args.q || ''))}`)) };
  }
  return { text: `Unknown local tool ${name}`, isError: true };
}

function buildPrompt(task, kind, history) {
  const lines = [
    `Work on Tix board task ${task.id}.`,
    `Title: ${task.title}`,
    `Category: ${task.category} | Severity: ${task.severity} | Status: ${task.status}`,
    `Description:\n${task.description || '(none)'}`,
  ];
  if (task.plan) lines.push(`Existing plan:\n${task.plan}`);
  if (task.notes) lines.push(`Notes (latest last):\n${task.notes.slice(-4000)}`);
  if (kind === 'resume' && history.length) {
    const done = history.filter(h => h.answer);
    lines.push('Sharon already answered these decisions — follow them, do not ask again:\n' + done.map(h =>
      `Q: ${h.asked.question}\nA: ${h.answer.key ? `${h.answer.key}) ${h.answer.label}` : ''}${h.answer.text ? ` — ${h.answer.text}` : ''}` +
      (h.asked.context ? `\n(Your earlier findings: ${h.asked.context})` : '')).join('\n\n'));
  }
  lines.push(`
How to work:
- You are READ-ONLY. Investigate with the Home Assistant read tools (ha-mcp__ha_search, ha-mcp__ha_get_state, ha-mcp__ha_config_get_automation, ha-mcp__ha_config_get_script, ha-mcp__ha_eval_template, ha-mcp__ha_get_history, …). Ground every claim in a tool result; call at least one tool.
- You cannot change anything. Your output is a PROPOSAL that Sharon / the Reviewer will apply.
- If you hit a real decision only Sharon can make, call request_decision once (2-4 options, one recommended) and stop.
- Otherwise end with a proposal in this exact markdown shape:
## Findings
(what you checked and what you found, with entity ids)
## Proposed change
(exact YAML / steps in fenced code blocks, following the HA coding conventions: English alias with Area prefix, explicit mode, continue_on_error where relevant, entity_id not device_id)
## Verification
(how to confirm the fix live)
## Risk
low | medium | high — one line why
Then a final line: HANDOFF → ha-reviewer: [risk:<low|medium|high>] Review free-model proposal for ${task.id}`);
  return lines.join('\n\n');
}

// ── Runner ───────────────────────────────────────────────────────────────────
class FreeRunner {
  constructor(mcp) {
    this.mcp = mcp;
    this.busy = false;
    this.timer = null;
    this.last = null;          // last tick summary, for /api/free-runner/status
  }

  start(intervalMin = Number(process.env.FREE_RUNNER_INTERVAL_MIN) || 15) {
    if (!process.env.OPENROUTER_API_KEY) { console.log('[free-runner] disabled — OPENROUTER_API_KEY not set'); return; }
    this.intervalMin = intervalMin;
    const tick = () => this.tick().catch(e => console.error('[free-runner]', e.message))
      .finally(() => { this.timer = setTimeout(tick, intervalMin * 60000); });
    this.timer = setTimeout(tick, 20000);   // let MCP servers settle first
    console.log(`[free-runner] enabled — every ${intervalMin} min, board ${BOARD}`);
  }

  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }

  status() {
    return { enabled: !!this.timer, busy: this.busy, intervalMin: this.intervalMin || null, state: loadState(), last: this.last, config: loadConfig() };
  }

  // One unit of work. onlyId = a specific task (manual "run now"), still subject
  // to the safety rules (status, severity, skip/pending markers).
  async tick(onlyId = null) {
    if (this.busy) return { skipped: 'busy' };
    this.busy = true;
    try {
      const cfg = loadConfig();
      const state = loadState();
      if (!onlyId && state.tasks >= cfg.max_tasks_per_day) return (this.last = { at: new Date(), skipped: 'daily task cap reached' });
      const ks = await keyStatus();
      if (ks?.free && ks.free.remaining != null && ks.free.remaining < cfg.min_remaining_requests)
        return (this.last = { at: new Date(), skipped: `free quota low (${ks.free.remaining}/${ks.free.limit} left today)` });
      if (!this.mcp.readyIds.includes('ha-mcp')) return (this.last = { at: new Date(), skipped: 'ha-mcp not connected' });

      const pick = await pickTask(cfg, onlyId);
      if (!pick) return (this.last = { at: new Date(), skipped: onlyId ? `${onlyId} not eligible` : 'no eligible task' });
      const out = await this.work(pick.task, pick.kind, cfg);
      state.tasks++; state.log.push({ at: new Date().toISOString(), task: pick.task.id, kind: pick.kind, ...out });
      saveState(state);
      return (this.last = { at: new Date(), task: pick.task.id, kind: pick.kind, ...out });
    } finally { this.busy = false; }
  }

  async work(task, kind, cfg) {
    const agent = agentFor(task);
    const { profile, models, ranked } = await selectModels(task, cfg);
    if (!models.length) {
      await board('PUT', `/api/tasks/${task.id}`, { notes_append: `${GAVE_UP}: no free tool-capable model matched (profile ${profile}).` });
      return { outcome: 'no-model', profile };
    }
    await board('PUT', `/api/tasks/${task.id}`, {
      status: 'in-progress',
      notes_append: `${CLAIM} (${kind}) agent=${agent} profile=${profile} models=${models.join(', ')}`,
    });
    console.log(`[free-runner] ${task.id} ${kind} agent=${agent} profile=${profile} → ${models.join(' > ')}`);

    const decisionState = kind === 'resume' ? await board('GET', `/api/x/decision/${task.id}`).catch(() => null) : null;
    const prompt = buildPrompt(task, kind, decisionState?.history || []);
    const servers = cfg.servers.filter(s => this.mcp.readyIds.includes(s));
    const deny = new Set(cfg.deny_tools || []);
    const mcpTools = filterTools(this.mcp.toolsForServers(servers), false).filter(t => !deny.has(t._orig));
    const tools = [...mcpTools, ...LOCAL_TOOLS];
    const allowed = new Set(tools.map(t => t.name));
    const callTool = (n, a) => {
      if (!allowed.has(n)) return Promise.resolve({ text: `Refused: "${n}" is not available — this run is READ-ONLY.`, isError: true });
      if (LOCAL_TOOLS.some(t => t.name === n)) return callLocal(n, a);
      return this.mcp.callTool(n, a);
    };
    const system = loadSystemPrompt(agent, { allowWrites: false, servers, provider: 'openrouter' });
    const chainId = crypto.randomUUID();
    const failures = [];

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const r = await this.attempt({ agent, model, fallbacks: models.slice(i + 1), system, prompt, tools, callTool, cfg, task, servers, chainId });
      if (r.decision) {
        recordOutcome(r.usedModel || model, 'success');
        const d = r.decision;
        // Weak models often name the recommended option by label or omit keys.
        d.options = d.options.slice(0, 4).map((o, k) => ({ ...o, key: String(o.key || 'ABCD'[k]) }));
        if (!d.options.some(o => o.key === d.recommended)) {
          const byLabel = d.options.find(o => o.label && String(o.label).toLowerCase() === String(d.recommended || '').toLowerCase());
          d.recommended = (byLabel || d.options[0]).key;
        }
        try {
          await board('POST', `/api/x/decision/${task.id}`, {
            question: d.question, options: d.options, recommended: d.recommended,
            context: d.context || r.text.slice(0, 1500), by: `free-runner/${r.usedModel || model}`,
          });
          return { outcome: 'decision', model: r.usedModel || model, question: d.question };
        } catch (e) {
          failures.push(`${model}: invalid decision (${e.message})`);
          recordOutcome(model, 'failed');
          continue;
        }
      }
      if (r.ok) {
        recordOutcome(r.usedModel || model, 'success');
        const risk = parseRisk((parseHandoff(r.text) || {}).task || '') || 'high';
        const used = r.usedModel || model;
        await board('POST', `/api/tasks/${task.id}/solution`, {
          solution: `${r.text}\n\n---\n_Proposed by free model \`${used}\` via free-runner (read-only, profile ${profile}, ${r.toolCalls} tool calls). Not applied — review before applying._`,
          provider: 'openrouter', model: used.slice(0, 80), status: 'proposed',
        });
        await board('PUT', `/api/tasks/${task.id}`, {
          status: 'planned',
          notes_append: `[free-runner] proposal by ${used} (risk:${risk}). HANDOFF → ha-reviewer: [risk:${risk}] Review free-model proposal for ${task.id}`,
        });
        try { await db.recordHandoff({ chainId, from: agent, to: 'ha-reviewer', task: `[risk:${risk}] Review free-model proposal for ${task.id}`, looped: false, reason: 'free-runner proposal' }); } catch { /* best-effort */ }
        return { outcome: 'proposal', model: used, risk, toolCalls: r.toolCalls };
      }
      failures.push(`${model}: ${r.reason}`);
      recordOutcome(model, r.kind || 'failed');
    }

    await board('PUT', `/api/tasks/${task.id}`, {
      status: 'open',
      notes_append: `${GAVE_UP} after ${models.length} free model(s):\n- ${failures.join('\n- ')}\nRemove this note's marker or add [free-ok] + a new note to retry; otherwise route to a Claude agent.`,
    });
    return { outcome: 'gave-up', failures };
  }

  async attempt({ agent, model, fallbacks, system, prompt, tools, callTool, cfg, task, servers, chainId }) {
    let text = '', toolCalls = 0, toolErrors = 0, fabricated = false, hitMax = false, usage = null, usedModel = null, decision = null, error = null;
    const startedAt = new Date();
    const t0 = Date.now();
    try {
      for await (const ev of runAgent({
        provider: 'openrouter', model, fallbackModels: fallbacks, system, prompt, tools, callTool,
        maxTurns: cfg.max_turns,
      })) {
        if (ev.type === 'model') usedModel = ev.model;
        else if (ev.type === 'tool_call') {
          toolCalls++;
          if (ev.name === 'request_decision') { decision = ev.args || {}; break; }
        }
        else if (ev.type === 'tool_result' && ev.isError) toolErrors++;
        else if (ev.type === 'warning') fabricated = true;
        else if (ev.type === 'text' && ev.text) text += (text ? '\n' : '') + ev.text;
        else if (ev.type === 'done') { usage = ev.usage; if (ev.note === 'max turns reached') hitMax = true; }
      }
    } catch (e) { error = e; }

    try {
      await db.recordRun({
        chainId, agent, provider: 'openrouter', model: (usedModel || model).slice(0, 80), mode: 'read-only', servers,
        prompt: `[free-runner] ${task.id} ${task.title}`.slice(0, 4000),
        toolCalls, toolErrors, hitMaxTurns: hitMax, fabricated,
        inputTokens: usage?.prompt_tokens ?? null, outputTokens: usage?.completion_tokens ?? null,
        note: error ? `error: ${error.message}`.slice(0, 200) : decision ? 'decision requested' : null,
        startedAt, durationMs: Date.now() - t0, costUsd: 0, taskId: task.id,
      });
    } catch (e) { console.warn('[free-runner] run not recorded:', e.message); }

    if (error) {
      const st = error.status || error.response?.status;
      return { ok: false, kind: st === 429 ? 'rate_limited' : 'error', reason: `${st || ''} ${error.message}`.trim().slice(0, 200) };
    }
    if (decision) {
      if (!decision.question || !Array.isArray(decision.options) || decision.options.length < 2)
        return { ok: false, kind: 'failed', reason: 'malformed request_decision call' };
      return { decision, text, usedModel };
    }
    if (fabricated) return { ok: false, kind: 'fabricated', reason: 'printed tool calls as text instead of calling them' };
    if (hitMax) return { ok: false, kind: 'failed', reason: `no answer within ${cfg.max_turns} turns` };
    if (toolCalls === 0) return { ok: false, kind: 'failed', reason: 'answered without calling any read tool (ungrounded)' };
    if (text.length < cfg.min_answer_chars || !/##\s*Proposed change/i.test(text))
      return { ok: false, kind: 'failed', reason: 'no proposal in the required shape' };
    return { ok: true, text, toolCalls, usedModel };
  }
}

module.exports = { FreeRunner, classify, buildPrompt, agentFor, loadConfig, profileForTask };
