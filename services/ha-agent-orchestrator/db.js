'use strict';

/**
 * db.js — conversation-memory persistence (the `chat` schema in TaskManager).
 *
 * Separate from the mssql MCP server: that exposes the task board as agent
 * *tools*; this is the app's own bookkeeping (chat history), so the orchestrator
 * talks to the DB directly through the chat.* stored procedures. Connection uses
 * the same MSSQL_* env the orchestrator passes to the MCP server.
 *
 * Memory is best-effort: if the DB is unreachable, isAvailable() stays false and
 * the agent still runs — just statelessly.
 */

const sql = require('mssql');

const DB_CONFIG = {
  server:   process.env.MSSQL_SERVER   || 'localhost\\SQLSERVER2022',
  database: process.env.MSSQL_DATABASE || 'TaskManager',
  options: {
    trustedConnection:      !process.env.MSSQL_USER,
    encrypt:                false,
    trustServerCertificate: true,
    enableArithAbort:       true,
  },
  ...(process.env.MSSQL_USER && {
    user:     process.env.MSSQL_USER,
    password: process.env.MSSQL_PASSWORD || '',
  }),
  pool: { max: 5, min: 1, idleTimeoutMillis: 30000 },
};

let pool = null;
let available = false;

async function init() {
  pool = await sql.connect(DB_CONFIG);
  available = true;
}

function isAvailable() { return available; }

async function createConversation({ agent, provider, model, title }) {
  const r = await pool.request()
    .input('agent',    sql.NVarChar(60),  agent)
    .input('provider', sql.NVarChar(20),  provider)
    .input('model',    sql.NVarChar(80),  model)
    .input('title',    sql.NVarChar(200), title || null)
    .execute('chat.usp_Conversation_Create');
  return r.recordset[0];
}

async function addMessage({ conversationId, role, content, toolName, provider, model }) {
  await pool.request()
    .input('conversation_id', sql.UniqueIdentifier,  conversationId)
    .input('role',            sql.NVarChar(20),      role)
    .input('content',         sql.NVarChar(sql.MAX), content ?? '')
    .input('tool_name',       sql.NVarChar(100),     toolName ?? null)
    .input('provider',        sql.NVarChar(20),      provider ?? null)
    .input('model',           sql.NVarChar(80),      model ?? null)
    .execute('chat.usp_Message_Add');
}

// History for replay to the model: user/assistant text turns only.
async function getHistory(conversationId) {
  const r = await pool.request()
    .input('conversation_id', sql.UniqueIdentifier, conversationId)
    .execute('chat.usp_Conversation_GetMessages');
  return r.recordset
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => ({ role: m.role, content: m.content || '' }));
}

// Full rows for the UI transcript view.
async function getMessages(conversationId) {
  const r = await pool.request()
    .input('conversation_id', sql.UniqueIdentifier, conversationId)
    .execute('chat.usp_Conversation_GetMessages');
  return r.recordset;
}

async function listConversations(limit = 50) {
  const r = await pool.request()
    .input('limit', sql.Int, limit)
    .execute('chat.usp_Conversation_List');
  return r.recordset;
}

async function deleteConversation(conversationId) {
  await pool.request()
    .input('conversation_id', sql.UniqueIdentifier, conversationId)
    .execute('chat.usp_Conversation_Delete');
}

// ── Run-outcome capture + handoffs (the agent-improvement loop) ──────────────
// All best-effort: a missing proc (schema 11 not yet applied) or a down DB must
// never break a run, so callers wrap these in try/catch and ignore null returns.

// Records one agent run's outcome metrics; returns its run_id (for the 👍/👎
// verdict button) or null if memory is unavailable.
async function recordRun(r) {
  if (!available) return null;
  const res = await pool.request()
    .input('conversation_id', sql.UniqueIdentifier,  r.conversationId || null)
    .input('chain_id',        sql.UniqueIdentifier,  r.chainId || null)
    .input('agent',           sql.NVarChar(60),      r.agent)
    .input('provider',        sql.NVarChar(20),      r.provider)
    .input('model',           sql.NVarChar(80),      r.model)
    .input('mode',            sql.NVarChar(10),      r.mode || 'read-only')
    .input('servers',         sql.NVarChar(400),     (r.servers || []).join(',') || null)
    .input('prompt',          sql.NVarChar(sql.MAX), r.prompt ?? null)
    .input('tool_calls',      sql.Int,               r.toolCalls || 0)
    .input('tool_errors',     sql.Int,               r.toolErrors || 0)
    .input('hit_max_turns',   sql.Bit,               r.hitMaxTurns ? 1 : 0)
    .input('fabricated',      sql.Bit,               r.fabricated ? 1 : 0)
    .input('input_tokens',    sql.Int,               r.inputTokens ?? null)
    .input('output_tokens',   sql.Int,               r.outputTokens ?? null)
    .input('note',            sql.NVarChar(200),     r.note ?? null)
    .execute('chat.usp_Run_Record');
  return res.recordset[0]?.run_id || null;
}

async function setVerdict(runId, verdict) {
  if (!available) return false;
  const res = await pool.request()
    .input('run_id',  sql.UniqueIdentifier, runId)
    .input('verdict', sql.NVarChar(10),     verdict || '')
    .execute('chat.usp_Run_SetVerdict');
  return (res.recordset[0]?.updated || 0) > 0;
}

async function listRuns(limit = 50) {
  if (!available) return [];
  const res = await pool.request()
    .input('limit', sql.Int, limit)
    .execute('chat.usp_Run_List');
  return res.recordset;
}

async function recordHandoff(h) {
  if (!available) return null;
  const res = await pool.request()
    .input('chain_id',   sql.UniqueIdentifier,  h.chainId)
    .input('from_agent', sql.NVarChar(60),      h.from)
    .input('to_agent',   sql.NVarChar(60),      h.to)
    .input('task',       sql.NVarChar(sql.MAX), h.task ?? null)
    .input('looped',     sql.Bit,               h.looped ? 1 : 0)
    .input('reason',     sql.NVarChar(300),     h.reason ?? null)
    .input('run_id',     sql.UniqueIdentifier,  h.runId || null)
    .execute('chat.usp_Handoff_Record');
  return res.recordset[0]?.seq ?? null;
}

module.exports = {
  init, isAvailable, createConversation, addMessage,
  getHistory, getMessages, listConversations, deleteConversation,
  recordRun, setVerdict, listRuns, recordHandoff,
};
