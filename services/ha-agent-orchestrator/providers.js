'use strict';

/**
 * providers.js — provider-agnostic agent tool-calling loop.
 *
 * Exposes runAgent() as an async generator that yields a uniform event stream
 * regardless of provider, so the SSE layer and the UI stay provider-neutral:
 *   { type:'text',        text }
 *   { type:'tool_call',   id, name, args }
 *   { type:'tool_result', id, name, result }
 *   { type:'done',        usage, note? }
 *
 * Anthropic uses @anthropic-ai/sdk; OpenAI, Ollama, and Gemini share the OpenAI
 * SDK (Ollama and Gemini both expose OpenAI-compatible APIs), differing only in
 * baseURL/key.
 *
 * The "claude-code" provider is the odd one out: it shells to the local Claude
 * Code CLI (subscription-billed, runs its own loop + MCP) and lives in
 * claude-cli.js; runAgent just dispatches to it.
 */

const { runClaudeCode, probeClaudeCli } = require('./claude-cli');

const MAX_TURNS = 8;

// Weak/local models (notably Ollama llama3.x) frequently "call" a tool by
// printing a JSON blob like {"name":"x","parameters":{…}} into the message
// content instead of using the provider's structured tool-calling interface.
// That JSON is never parsed or executed, so the run looks like it acted when it
// did nothing. Detect that shape so we can surface an honest warning.
const FABRICATED_TOOLCALL = /\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"(parameters|arguments|args|input)"\s*:/i;

// Read-only classification by tool-name heuristic, so it scales across every
// MCP server (mssql, ha-mcp, github, proxmox, …) without a hand-kept allowlist.
// Default-DENY: a tool counts as read-only only if its (un-namespaced) name
// clearly reads/queries; anything else is treated as a write and hidden unless
// write=1. A few non-obvious reads are pinned explicitly.
const READ_VERB = /^(get|list|search|read|eval|fetch|find|query|describe|show|view|ping|map|status|info|overview|history|stats?|exposure|trace|capabilit|resolve|crawl|extract|inspect)/i;
const READ_CONTAINS = /(_get_|_get$|_list_|_list$|_search|_history|_stats?(_|$)|_status|_info|_traces?|_exposure|_schema|_eval(_|$))/i;
const READ_PINNED = new Set([
  'execute_query', 'list_tables', 'list_stored_procedures',
  'task_list', 'task_get', 'task_stats', 'task_archive_list', 'task_audit',
  'GetLiveContext', 'GetDateTime',
]);

// Accepts a bare or `serverId__tool` name; classifies on the un-namespaced part.
function isReadOnlyName(name) {
  const idx = name.indexOf('__');
  const bare = idx === -1 ? name : name.slice(idx + 2);
  return READ_PINNED.has(bare) || READ_VERB.test(bare) || READ_CONTAINS.test(bare);
}

// Prefer what the server DECLARES over what its name suggests. MCP tool
// annotations are the real primitive here; the regex above is a fallback for
// servers that don't ship them. Both of ours now do — mssql declares all 15,
// ha-mcp all 85 — so the heuristic is increasingly a safety net rather than the
// mechanism. Keep it: third-party servers may still declare nothing.
//
// A tool object may be namespaced by mcp-manager (which preserves `annotations`
// alongside `inputSchema`), or be a bare name during tests.
function isReadOnlyTool(tool) {
  if (typeof tool === 'string') return isReadOnlyName(tool);
  const hint = tool?.annotations?.readOnlyHint;
  if (typeof hint === 'boolean') return hint;
  return isReadOnlyName(tool?.name ?? '');
}

function filterTools(tools, allowWrites) {
  return allowWrites ? tools : tools.filter(t => isReadOnlyTool(t));
}

function toAnthropicTools(tools) {
  return tools.map(t => ({
    name: t.name,
    description: t.description || '',
    input_schema: t.inputSchema || { type: 'object', properties: {} },
  }));
}

function toOpenAITools(tools) {
  return tools.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.inputSchema || { type: 'object', properties: {} },
    },
  }));
}

async function* runAgent(opts) {
  if (opts.provider === 'anthropic') yield* runAnthropic(opts);
  else if (opts.provider === 'claude-code') yield* runClaudeCode(opts);
  else yield* runOpenAICompatible(opts);
}

async function* runAnthropic({ model, system, prompt, tools, callTool, history = [] }) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const atools = toAnthropicTools(tools);
  const messages = [
    ...history.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: prompt },
  ];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const resp = await client.messages.create({
      model, max_tokens: 2048, system, messages,
      ...(atools.length ? { tools: atools } : {}),
    });

    const toolUses = [];
    for (const block of resp.content) {
      if (block.type === 'text' && block.text) yield { type: 'text', text: block.text };
      if (block.type === 'tool_use') toolUses.push(block);
    }

    if (resp.stop_reason !== 'tool_use' || toolUses.length === 0) {
      yield { type: 'done', usage: resp.usage }; return;
    }

    messages.push({ role: 'assistant', content: resp.content });
    const results = [];
    for (const tu of toolUses) {
      yield { type: 'tool_call', id: tu.id, name: tu.name, args: tu.input };
      let out;
      try { out = await callTool(tu.name, tu.input); }
      catch (e) { out = { text: 'Error: ' + e.message, isError: true }; }
      yield { type: 'tool_result', id: tu.id, name: tu.name, result: out.text, isError: !!out.isError };
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.text, is_error: out.isError });
    }
    messages.push({ role: 'user', content: results });
  }
  yield { type: 'done', usage: null, note: 'max turns reached' };
}

async function* runOpenAICompatible({ provider, model, system, prompt, tools, callTool, history = [] }) {
  const OpenAI = require('openai');
  const client =
    provider === 'ollama'
      ? new OpenAI({ baseURL: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1', apiKey: 'ollama' })
      : provider === 'gemini'
        ? new OpenAI({
            // Google exposes an OpenAI-compatible endpoint, so Gemini reuses this
            // same loop — only the baseURL/key differ (like Ollama).
            baseURL: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',
            apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
          })
        : new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const otools = toOpenAITools(tools);
  const messages = [
    { role: 'system', content: system },
    ...history.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: prompt },
  ];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const resp = await client.chat.completions.create({
      model, messages,
      ...(otools.length ? { tools: otools, tool_choice: 'auto' } : {}),
    });
    const msg = resp.choices[0].message;
    const calls = msg.tool_calls || [];
    if (msg.content) {
      yield { type: 'text', text: msg.content };
      // Honest signal: the model narrated a tool call as text but did not use the
      // structured interface, so nothing ran. Common with weak local models.
      if (calls.length === 0 && otools.length && FABRICATED_TOOLCALL.test(msg.content)) {
        yield { type: 'warning', text:
          `The ${provider} model "${model}" printed a tool call as plain text instead of invoking it — nothing was executed. Weak local models (e.g. llama3.1) can't reliably drive tools; use the claude-code provider for real agent actions.` };
      }
    }

    if (calls.length === 0) { yield { type: 'done', usage: resp.usage }; return; }

    messages.push(msg);
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* leave {} */ }
      yield { type: 'tool_call', id: call.id, name: call.function.name, args };
      let out;
      try { out = await callTool(call.function.name, args); }
      catch (e) { out = { text: 'Error: ' + e.message, isError: true }; }
      yield { type: 'tool_result', id: call.id, name: call.function.name, result: out.text, isError: !!out.isError };
      messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
    }
  }
  yield { type: 'done', usage: null, note: 'max turns reached' };
}

module.exports = { runAgent, filterTools, isReadOnlyTool, probeClaudeCli };
