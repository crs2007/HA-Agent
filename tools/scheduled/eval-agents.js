#!/usr/bin/env node
'use strict';

/**
 * eval-agents.js — golden-task regression harness for the HA agents.
 *
 * Pillar 2 of the agent-improvement loop: a *verifier*. It replays a fixed set of
 * read-only golden tasks (golden-tasks.json) through the LIVE orchestrator's
 * /api/agent-stream — the exact path the console uses — and checks that each
 * agent actually CALLED an expected tool (vs. narrating it, fabricating, or
 * erroring). This is what catches "a system-prompt / read-heuristic tweak
 * silently broke tool-calling" before it reaches Sharon.
 *
 * Safe by construction: every task runs write=0 & chain=0, so nothing mutates and
 * no handoff fires. Each run is also recorded in chat.AgentRuns (note='eval') by
 * the orchestrator, so eval history lands in the same outcome table as live runs.
 *
 * Usage:   node tools/scheduled/eval-agents.js
 * Env:     ORCH_BASE (default http://localhost:3002), EVAL_PROVIDER (override),
 *          EVAL_TIMEOUT_MS. Exit code is non-zero if any task FAILS (so Windows
 *          Task Scheduler shows the run as failed).
 */

const fs = require('fs');
const path = require('path');

const ORCH_BASE = process.env.ORCH_BASE || 'http://localhost:3002';
// How many extra attempts to grant a task that failed only because the spawned
// claude-code CLI's ha-mcp connection was still cold (see the retry loop below).
const COLD_START_RETRIES = Number(process.env.EVAL_COLD_START_RETRIES) || 2;
const SPEC_FILE = path.join(__dirname, 'golden-tasks.json');
const LOG_DIR = path.join(__dirname, 'logs');

// Read one SSE stream from /api/agent-stream and reduce it to a result summary.
async function runTask(t, defaults) {
  const provider = process.env.EVAL_PROVIDER || t.provider || defaults.provider || 'claude-code';
  const servers = t.servers || defaults.servers || '';
  const timeoutMs = Number(process.env.EVAL_TIMEOUT_MS) || t.timeoutMs || defaults.timeoutMs || 120000;

  const url = `${ORCH_BASE}/api/agent-stream`
    + `?agent=${encodeURIComponent(t.agent)}`
    + `&provider=${encodeURIComponent(provider)}`
    + `&write=0&memory=0&chain=0`
    + `&servers=${encodeURIComponent(servers)}`
    + `&prompt=${encodeURIComponent(t.prompt)}`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const toolsCalled = [];
  let fabricated = false, errorMsg = null, model = '', coldStart = false;

  try {
    const resp = await fetch(url, { headers: { Accept: 'text/event-stream' }, signal: ac.signal });
    if (!resp.ok) {
      return { fail: true, reason: `HTTP ${resp.status}`, toolsCalled, provider };
    }
    // Minimal SSE parser: split on blank lines, read `event:`/`data:` pairs.
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        let ev = 'message', data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        let d = {}; try { d = JSON.parse(data); } catch { /* ignore */ }
        if (ev === 'meta' && d.model) model = d.model;
        else if (ev === 'tool_call' && d.name) toolsCalled.push(d.name);
        else if (ev === 'warning') fabricated = true;
        else if (ev === 'error') errorMsg = d.error || 'stream error';
        // The claude-code provider spawns a fresh CLI per run whose ha-mcp
        // connection cold-starts; ToolSearch then reports the server is "still
        // connecting" and the agent can loop/give up before any real tool loads.
        // Flag it so the caller can retry once (the connection warms on a 2nd try).
        else if (ev === 'tool_result' && typeof d.result === 'string'
                 && /still connecting|No matching deferred tools/i.test(d.result)) coldStart = true;
        else if (ev === 'end') { /* stream complete */ }
      }
    }
  } catch (e) {
    return { fail: true, reason: ac.signal.aborted ? `timeout after ${timeoutMs}ms` : e.message, toolsCalled, provider, model, coldStart };
  } finally {
    clearTimeout(timer);
  }

  const want = t.expectAnyTool || [];
  const hit = want.find(w => toolsCalled.includes(w));
  if (errorMsg) return { fail: true, reason: `error: ${errorMsg}`, toolsCalled, provider, model, coldStart };
  if (fabricated) return { fail: true, reason: 'fabricated tool-call (printed as text, not executed)', toolsCalled, provider, model, coldStart };
  // A forbidden tool (e.g. mssql__* for board reads, which must go via the REST
  // API) fails the task even if an expected tool was also called.
  const banned = (t.forbidTools || []).filter(f => toolsCalled.some(c => c === f || (f.endsWith('*') && c.startsWith(f.slice(0, -1)))));
  if (banned.length) return { fail: true, reason: `called forbidden tool(s): ${banned.join(', ')}`, toolsCalled, provider, model, coldStart };
  if (want.length && !hit) {
    return { fail: true, reason: `no expected tool called (wanted one of: ${want.join(', ')})`, toolsCalled, provider, model, coldStart };
  }
  return { fail: false, reason: hit ? `called ${hit}` : 'completed', toolsCalled, provider, model, coldStart };
}

// Pre-warm the ha-mcp connection: under claude-code every run spawns a fresh CLI
// whose ha-mcp session cold-starts, so whichever ha-mcp task runs FIRST otherwise
// eats the whole startup on its own (its retries warm the server for the tasks
// after it, but not for itself). One throwaway run up front warms it for all.
async function warmUp(agent) {
  const url = `${ORCH_BASE}/api/agent-stream`
    + `?agent=${encodeURIComponent(agent)}&provider=claude-code`
    + `&write=0&memory=0&chain=0&servers=ha-mcp`
    + `&prompt=${encodeURIComponent('Warm-up only: call ha_search once with query "light", then stop.')}`;
  const ac = new AbortController();
  // Generous: this drain also triggers the orchestrator's warm-pool one-time
  // MCP handshake (CLAUDE_CODE_WARM), which polls until ha-mcp connects (up to
  // ~150s) so later scored runs reuse an already-hot connection.
  const timer = setTimeout(() => ac.abort(), 210000);
  try {
    const resp = await fetch(url, { headers: { Accept: 'text/event-stream' }, signal: ac.signal });
    if (resp.ok) { const rd = resp.body.getReader(); for (;;) { const { done } = await rd.read(); if (done) break; } }
  } catch { /* best-effort warm-up */ } finally { clearTimeout(timer); }
}

async function main() {
  const spec = JSON.parse(fs.readFileSync(SPEC_FILE, 'utf8'));
  const defaults = spec.defaults || {};
  const lines = [];
  const log = s => { console.log(s); lines.push(s); };

  log(`# Agent golden-task eval — ${new Date().toISOString()}`);
  log(`orchestrator: ${ORCH_BASE}`);

  // Fail fast with a clear message if the orchestrator isn't up.
  try {
    const h = await fetch(`${ORCH_BASE}/api/health`).then(r => r.json());
    if (!h.mcpReady) log('⚠ orchestrator reports MCP not ready — tasks will likely fail');
  } catch {
    log(`✗ orchestrator unreachable at ${ORCH_BASE} — start it on the host (npm start in services/ha-agent-orchestrator).`);
    writeLog(lines); process.exit(2);
  }

  // Warm ha-mcp once (claude-code cold-start) before scoring any real task.
  const evalProvider = process.env.EVAL_PROVIDER || defaults.provider || 'claude-code';
  const haTask = spec.tasks.find(t => (t.servers || defaults.servers || '').includes('ha-mcp'));
  if (evalProvider === 'claude-code' && haTask) {
    log('warming ha-mcp (claude-code spawns a cold CLI per run)…');
    await warmUp(haTask.agent);
  }

  let pass = 0, fail = 0, skip = 0;
  for (const t of spec.tasks) {
    // `skip`: a known-blocked task (the reason names the board task). Logged, not scored.
    if (t.skip) { skip++; log(`SKIP ${t.name} — ${t.skip}`); continue; }
    process.stdout.write(`• ${t.name} (${t.agent}) … `);
    let r = await runTask(t, defaults);
    // Retry when the only reason it failed is a cold ha-mcp connection in the
    // freshly-spawned claude-code CLI — the server warms across tries, so this
    // absorbs startup-latency flakes without masking a real regression. Bounded
    // (COLD_START_RETRIES) so a genuinely broken run still fails fast.
    for (let a = 0; r.fail && r.coldStart && a < COLD_START_RETRIES; a++) {
      process.stdout.write(`cold-start, retrying (${a + 1}/${COLD_START_RETRIES})… `);
      await new Promise(res => setTimeout(res, 5000));
      r = await runTask(t, defaults);
    }
    const tag = `${r.provider}${r.model ? '/' + r.model : ''}`;
    if (r.fail) { fail++; log(`FAIL ${t.name} [${tag}] — ${r.reason} (tools called: ${r.toolsCalled.join(', ') || 'none'})`); }
    else { pass++; log(`PASS ${t.name} [${tag}] — ${r.reason}`); }
  }

  log(`\nResult: ${pass} passed, ${fail} failed, ${skip} skipped, ${spec.tasks.length} total`);
  writeLog(lines);
  if (fail === 0) {
    try { fs.writeFileSync(path.join(LOG_DIR, 'eval-agents.last-success'), new Date().toISOString()); } catch { /* ignore */ }
  }
  process.exit(fail === 0 ? 0 : 1);
}

function writeLog(lines) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(LOG_DIR, `eval-agents-${stamp}.log`), lines.join('\n') + '\n');
  } catch (e) { console.error('could not write eval log:', e.message); }
}

main().catch(e => { console.error(e); process.exit(2); });
