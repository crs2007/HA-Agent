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
const { McpManager } = require('./mcp-manager');
const { runAgent, filterTools } = require('./providers');
const { parseRoster, loadSystemPrompt } = require('./agents');
const db = require('./db');

const PORT = process.env.ORCH_PORT || 3002;

// ── MCP: connect to a curated subset of the project's .mcp.json servers ──────
// (mssql/Tix, ha-mcp, github, proxmox by default; override via ORCH_MCP_SERVERS).
// Each connected server's tools are namespaced `serverId__tool`; the console
// picks which servers to expose per run. See mcp-manager.js.
const mcp = new McpManager();
let mcpReady = false;

function providerStatus() {
  const ollamaModels = (process.env.OLLAMA_MODELS || 'llama3.1:latest')
    .split(',').map(s => s.trim()).filter(Boolean);
  return {
    anthropic: {
      configured: !!process.env.ANTHROPIC_API_KEY,
      models: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
      default: 'claude-sonnet-4-6',
    },
    openai: {
      configured: !!process.env.OPENAI_API_KEY,
      models: ['gpt-4o', 'gpt-4o-mini'],
      default: 'gpt-4o-mini',
    },
    ollama: {
      configured: true,
      base: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
      models: ollamaModels,
      default: ollamaModels[0],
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

// Connected MCP servers + per-server tool counts, for the console's server picker.
app.get('/api/orch/mcp-servers', (req, res) => res.json(mcp.servers));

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

  try {
    if (!mcpReady) { sse('error', { error: 'MCP not ready' }); return res.end(); }

    // Load (or create) the conversation and its replay history.
    let history = [];
    if (memory) {
      if (!conversationId) {
        const title = prompt.slice(0, 80);
        const conv = await db.createConversation({ agent, provider, model, title });
        conversationId = conv.conversation_id;
      } else {
        history = await db.getHistory(conversationId);
      }
      await db.addMessage({ conversationId, role: 'user', content: prompt });
    }

    const usedServers = selectedServers.length ? selectedServers : mcp.readyIds;
    sse('meta', {
      agent, provider, model,
      mode: allowWrites ? 'write' : 'read-only',
      memory, conversation: conversationId,
      servers: usedServers,
    });

    const tools = filterTools(mcp.toolsForServers(selectedServers), allowWrites);
    sse('tools', { tools: tools.map(t => t.name) });
    const system = loadSystemPrompt(agent, { allowWrites, servers: usedServers });

    let assistantText = '';
    for await (const ev of runAgent({
      provider, model, system, prompt, tools, history,
      callTool: (n, a) => mcp.callTool(n, a),
    })) {
      if (ev.type === 'text' && ev.text) assistantText += (assistantText ? '\n' : '') + ev.text;
      sse(ev.type, ev);
    }

    if (memory && assistantText) {
      await db.addMessage({ conversationId, role: 'assistant', content: assistantText, provider, model });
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
  app.listen(PORT, () => console.log(`HA Agent Orchestrator on http://localhost:${PORT}`));
})();
