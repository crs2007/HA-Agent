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
 * Anthropic uses @anthropic-ai/sdk; OpenAI and Ollama share the OpenAI SDK
 * (Ollama exposes an OpenAI-compatible API), differing only in baseURL/key.
 */

const MAX_TURNS = 8;

// Tools considered safe in read-only mode (everything else is a write/mutation).
const READ_ONLY_TOOLS = new Set([
  'execute_query', 'list_tables', 'list_stored_procedures',
  'task_list', 'task_get', 'task_stats', 'task_archive_list', 'task_audit',
]);

function filterTools(tools, allowWrites) {
  return allowWrites ? tools : tools.filter(t => READ_ONLY_TOOLS.has(t.name));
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
      yield { type: 'tool_result', id: tu.id, name: tu.name, result: out.text };
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.text, is_error: out.isError });
    }
    messages.push({ role: 'user', content: results });
  }
  yield { type: 'done', usage: null, note: 'max turns reached' };
}

async function* runOpenAICompatible({ provider, model, system, prompt, tools, callTool, history = [] }) {
  const OpenAI = require('openai');
  const client = provider === 'ollama'
    ? new OpenAI({ baseURL: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1', apiKey: 'ollama' })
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
    if (msg.content) yield { type: 'text', text: msg.content };

    const calls = msg.tool_calls || [];
    if (calls.length === 0) { yield { type: 'done', usage: resp.usage }; return; }

    messages.push(msg);
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* leave {} */ }
      yield { type: 'tool_call', id: call.id, name: call.function.name, args };
      let out;
      try { out = await callTool(call.function.name, args); }
      catch (e) { out = { text: 'Error: ' + e.message, isError: true }; }
      yield { type: 'tool_result', id: call.id, name: call.function.name, result: out.text };
      messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
    }
  }
  yield { type: 'done', usage: null, note: 'max turns reached' };
}

module.exports = { runAgent, filterTools, READ_ONLY_TOOLS };
