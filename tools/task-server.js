#!/usr/bin/env node
'use strict';

/**
 * task-server.js — MS SQL Server backend
 * All persistence is via stored procedures in the TaskManager database.
 * REST API surface is 100% backwards-compatible with the original file-based server.
 *
 * DB: localhost\SQLSERVER2022 / TaskManager (Windows Auth by default)
 * Override with env vars: MSSQL_SERVER, MSSQL_DATABASE, MSSQL_USER, MSSQL_PASSWORD
 */

const express = require('express');
const path    = require('path');
const fs      = require('fs');
const { startNotifier } = require('./task-notifier');
const taskExtras = require('./task-extras');
const taskGitea  = require('./task-gitea');

// Pick the DB driver by environment:
//   - TCP (tedious) when MSSQL_SERVER is set — required for the Linux container,
//     which reaches the host SQL Server via host.docker.internal + SQL auth.
//   - Named pipes (msnodesqlv8) otherwise — preserves the original Windows-host
//     `npm run tasks` behavior (Trusted_Connection / Windows Auth).
// require('mssql/msnodesqlv8') is only evaluated on the named-pipe branch, so the
// container image never needs that native module.
const USE_TCP = !!process.env.MSSQL_SERVER;
const sql     = USE_TCP ? require('mssql') : require('mssql/msnodesqlv8');

const PORT     = process.env.PORT || 3001;
const HTML_FILE = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'ha-tasks.html');

// ── Agent Console (read-only observability page) assets ─────────────────────
const AGENTS_HTML    = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'ha-agents.html');
const CONFIG_FILE    = path.join(__dirname, '..', '_bmad', 'bmm', 'config.yaml');
const SCHEDULED_LOGS = path.join(__dirname, 'scheduled', 'logs');

// ── Site footer + changelog (shared across the board and the console) ────────
const CHANGELOG_HTML = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'ha-changelog.html');
const FOOTER_JS      = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'footer.js');
const REPO           = 'crs2007/HA-Agent';
const REPO_URL       = `https://github.com/${REPO}`;
const toDateStr      = d => (d ? new Date(d).toISOString().slice(0, 10) : null);

// Static per-agent presentation (icon + one-line role). Merged with the
// model/displayName/title parsed from config.yaml's custom_agents block so
// config.yaml stays the single source of truth for roster membership.
const AGENT_META = {
  'ha-dashboard-designer': { icon: '🎨', role: 'Designs & maintains Lovelace dashboards' },
  'ha-developer':          { icon: '⚙️', role: 'Builds automations, scripts, fixes bugs' },
  'ha-reviver':            { icon: '🔍', role: 'Runs Watchman reports, health monitoring' },
  'ha-reviewer':           { icon: '✅', role: 'Reviews PRs, validates config changes' },
  'ha-task-manager':       { icon: '📋', role: 'Triages & routes the task queue' },
};

// Minimal parser for the fixed `custom_agents:` list in config.yaml — avoids
// pulling a YAML dependency into the slim Alpine image. Falls back to AGENT_META
// keys if config.yaml is unreadable (e.g. not copied into the container).
function parseAgentRoster() {
  let agents = [];
  try {
    const lines = fs.readFileSync(CONFIG_FILE, 'utf8').split(/\r?\n/);
    let inBlock = false, cur = null;
    for (const line of lines) {
      if (/^custom_agents:\s*$/.test(line)) { inBlock = true; continue; }
      if (!inBlock) continue;
      if (/^\S/.test(line)) break;                       // dedent → block ended
      const item = line.match(/^\s*-\s*name:\s*(.+?)\s*$/);
      if (item) { cur = { name: item[1].trim() }; agents.push(cur); continue; }
      const kv = line.match(/^\s+([a-zA-Z_]+):\s*(.+?)\s*$/);
      if (kv && cur) cur[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* fall through to AGENT_META fallback below */ }
  if (agents.length === 0) agents = Object.keys(AGENT_META).map(name => ({ name }));
  return agents.map(a => ({
    name:        a.name,
    displayName: a.displayName || a.name,
    title:       a.title || '',
    model:       a.model || 'unassigned',
    icon:        (AGENT_META[a.name] || {}).icon || '🤖',
    role:        (AGENT_META[a.name] || {}).role || '',
  }));
}

const EXTRAS_JS      = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'extras.js');
const SIDENAV_JS     = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'sidenav.js');
const SETTINGS_HTML  = path.join(__dirname, '..', '_bmad', 'bmm', 'tasks', 'ha-settings.html');

// ── String → FK ID maps (mirror dbo._Severity / dbo._Status seed data) ──────
const SEVERITY_ID = { low: 1, medium: 2, high: 3, critical: 4 };
const STATUS_ID   = { open: 1, 'in-progress': 2, planned: 3, done: 4, dismissed: 5, ignored: 6, archived: 7 };

// ── Reviewer model → Tasks.model tier (upgrade-only) ────────────────────────
// On /apply-review, if the reviewer ran on a higher tier than the task's
// current model, we promote Tasks.model to match — so the implementer uses
// the same caliber of model that designed the alternative plan.
// Returns null for unrecognized reviewer ids; callers treat null as
// "leave Tasks.model unchanged" (usp_Task_Update does ISNULL(@model, model)).
const MODEL_TIER_RANK = { unassigned: 0, haiku: 1, sonnet: 2, opus: 3 };
function normalizeReviewerModel(reviewerModel) {
  if (!reviewerModel) return null;
  const m = String(reviewerModel).toLowerCase();
  if (m.includes('opus'))   return 'opus';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('haiku'))  return 'haiku';
  return null;
}
function shouldUpgradeModel(current, reviewer) {
  const c = MODEL_TIER_RANK[current]  ?? 0;
  const r = MODEL_TIER_RANK[reviewer] ?? 0;
  return r > c;
}

// ----------------------------------------------------------------------------
// Database configuration
// Connects via Named Pipes (no SQL Browser / TCP required).
// Override the full ODBC connection string with MSSQL_CONNECTION_STRING.
// ----------------------------------------------------------------------------
const DEFAULT_CONNSTR =
  'Driver={ODBC Driver 18 for SQL Server}' +
  ';Server=np:\\\\.\\pipe\\MSSQL$SQLSERVER2022\\sql\\query' +
  ';Database=TaskManager;Trusted_Connection=yes;TrustServerCertificate=yes;';

const POOL_OPTS = { max: 10, min: 2, idleTimeoutMillis: 30000 };

const DB_CONFIG = USE_TCP
  ? {
      server:   process.env.MSSQL_SERVER,                 // e.g. host.docker.internal
      port:     Number(process.env.MSSQL_PORT) || 1433,
      database: process.env.MSSQL_DATABASE || 'TaskManager',
      user:     process.env.MSSQL_USER,
      password: process.env.MSSQL_PASSWORD,
      options:  { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
      pool:     POOL_OPTS,
    }
  : {
      connectionString: process.env.MSSQL_CONNECTION_STRING || DEFAULT_CONNSTR,
      pool: POOL_OPTS,
    };

let pool;
async function getPool() {
  if (!pool) {
    pool = await sql.connect(DB_CONFIG);
    console.log(`Connected to SQL Server (TaskManager via ${USE_TCP ? 'TCP' : 'Named Pipes'})`);
  }
  return pool;
}

// ----------------------------------------------------------------------------
// Shape helpers
// ----------------------------------------------------------------------------

// Convert a DB result row to the JSON shape the API has always returned.
// id is VARCHAR(8) since 13_widen_task_id.sql; the trim is kept because rows
// written while it was CHAR(4) may still right-pad under some driver configs.
function rowToTask(row) {
  return {
    id:                   (row.id || '').trim(),
    title:                row.title       ?? '',
    description:          row.description ?? '',
    severity:             row.severity,
    category:             row.category,
    status:               row.status,
    agent:                row.agent,
    model:                row.model,
    source:               row.source      ?? '',
    plan:                 row.plan        ?? '',
    log_count:            row.log_count   ?? 0,
    notes:                row.notes       ?? '',
    plan_review:          row.plan_review          ?? '',
    plan_review_at:       row.plan_review_at       ?? null,
    plan_review_provider: row.plan_review_provider ?? '',
    plan_review_model:    row.plan_review_model    ?? '',
    plan_review_type:     row.plan_review_type     ?? '',
    solution:             row.solution             ?? '',
    solution_at:          row.solution_at          ?? null,
    solution_provider:    row.solution_provider    ?? '',
    solution_model:       row.solution_model       ?? '',
    solution_status:      row.solution_status      ?? '',
    created_at:           row.created_at,
    updated_at:           row.updated_at,
  };
}

// Assemble the 5-result-set output of usp_Task_GetStats into the expected shape.
function buildStats(recordsets) {
  const [scalars, byStatus, bySeverity, byAgent, byCategory] = recordsets;
  const toMap = rows => rows.reduce((acc, r) => { acc[r.key] = r.count; return acc; }, {});
  return {
    total:         scalars[0].total,
    active:        scalars[0].active,
    critical_open: scalars[0].critical_open,
    unassigned:    scalars[0].unassigned,
    by_status:     toMap(byStatus),
    by_severity:   toMap(bySeverity),
    by_agent:      toMap(byAgent),
    by_category:   toMap(byCategory),
  };
}

// ----------------------------------------------------------------------------
// Express app
// ----------------------------------------------------------------------------
const app = express();
app.use(express.json({
  limit:  '10mb',                                    // covers the largest bulk payloads
  verify: (req, res, buf) => { req.rawBody = buf; },  // for webhook signatures
}));

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin',  '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Serve the task board HTML UI (unchanged)
app.get('/', (req, res) => res.sendFile(HTML_FILE));

// ── Shared footer + hidden changelog page (both pages link here) ─────────────
// /footer.js is injected by both the board and the console; /changelog is the
// hidden page the footer's version number links to.
app.get('/footer.js', (req, res) => res.sendFile(FOOTER_JS));
app.get('/extras.js', (req, res) => res.sendFile(EXTRAS_JS));
app.get('/changelog', (req, res) => res.sendFile(CHANGELOG_HTML));

// Shared side menu (every page) + the Settings screen (feature on/off switches).
// The switches themselves live on the host orchestrator (:3002 /api/features);
// this server only reports its own env-driven features, read-only.
app.get('/sidenav.js', (req, res) => res.sendFile(SIDENAV_JS));
app.get('/settings', (req, res) => res.sendFile(SETTINGS_HTML));
app.get('/api/x/features', (req, res) => {
  const e = process.env;
  res.json({ features: [
    { key: 'notifications', label: 'HA push notifications', enabled: !!e.TASK_NOTIFY_WEBHOOK_URL,
      description: 'Status changes and decisions are posted to the HA webhook (phone pushes).',
      how: 'Set TASK_NOTIFY_WEBHOOK_URL for the ha-task-server container, then redeploy.' },
    { key: 'gitea_inbound', label: 'Gitea → board sync', enabled: !!e.GITEA_WEBHOOK_SECRET,
      description: 'Gitea issues open, close and reopen board tasks.',
      how: 'Set GITEA_WEBHOOK_SECRET for the container, then redeploy.' },
    { key: 'gitea_outbound', label: 'Board → Gitea sync', enabled: !!(e.GITEA_URL && e.GITEA_TOKEN),
      description: 'A task reaching done or dismissed closes its linked Gitea issue.',
      how: 'Set GITEA_URL and GITEA_TOKEN for the container, then redeploy.' },
  ] });
});

// GET /api/version — newest release (footer version + release date) + repo info.
// Degrades cleanly (still returns repo) so the footer renders before the
// 12_releases_changelog.sql migration has been applied.
app.get('/api/version', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request().execute('dbo.usp_Release_GetLatest');
    const row    = result.recordset[0] || {};
    res.json({
      version:     row.version || null,
      releaseDate: toDateStr(row.release_date),
      summary:     row.summary || null,
      repo:        REPO,
      repoUrl:     REPO_URL,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, repo: REPO, repoUrl: REPO_URL });
  }
});

// GET /api/changelog — every release (newest first) with its changes grouped by
// component scope, for the /changelog page accordion.
app.get('/api/changelog', async (req, res) => {
  try {
    const db                  = await getPool();
    const result              = await db.request().execute('dbo.usp_Release_GetAll');
    const [releases, changes] = result.recordsets;
    const byRelease = (changes || []).reduce((acc, c) => {
      (acc[c.release_id] ||= []).push({ scope: c.scope, summary: c.summary, detail: c.detail || '' });
      return acc;
    }, {});
    res.json((releases || []).map(r => ({
      version: r.version,
      date:    toDateStr(r.release_date),
      summary: r.summary || '',
      changes: byRelease[r.id] || [],
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// Agent Console — read-only observability page + its data endpoints.
// These namespaces (/agents, /api/agents, /api/pipeline, /api/scheduled) do not
// collide with the /api/tasks/:id wildcard, so ordering here is not sensitive.
// ============================================================================

// Serve the agent console HTML UI
app.get('/agents', (req, res) => res.sendFile(AGENTS_HTML));

// GET /api/agents — the agent roster (config.yaml + static icons/roles)
app.get('/api/agents', (req, res) => {
  try {
    res.json(parseAgentRoster());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/pipeline — pipeline snapshot: aggregate stats + every task, so the
// console can lay out per-agent handoff lanes and the health strip in one call.
app.get('/api/pipeline', async (req, res) => {
  try {
    const db        = await getPool();
    const statsRes  = await db.request().execute('dbo.usp_Task_GetStats');
    const tasksRes  = await db.request()
      .input('status_id',   sql.SmallInt,      null)
      .input('agent',       sql.NVarChar(60),  null)
      .input('severity_id', sql.SmallInt,      null)
      .input('category',    sql.NVarChar(50),  null)
      .input('q',           sql.NVarChar(200), null)
      .execute('dbo.usp_Task_GetAll');
    res.json({
      stats: buildStats(statsRes.recordsets),
      tasks: tasksRes.recordset.map(rowToTask),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/scheduled/runs — recent scheduled-trigger logs (Reviver health sweep).
// Logs live on the Windows host (tools/scheduled/logs/, gitignored); inside the
// container the directory is absent, so this degrades gracefully to an empty list.
app.get('/api/scheduled/runs', (req, res) => {
  try {
    if (!fs.existsSync(SCHEDULED_LOGS)) return res.json([]);
    const runs = fs.readdirSync(SCHEDULED_LOGS)
      .filter(f => /\.(log|txt)$/i.test(f))
      .map(f => {
        const st = fs.statSync(path.join(SCHEDULED_LOGS, f));
        return { name: f, size: st.size, mtime: st.mtime };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime))
      .slice(0, 10);
    res.json(runs);
  } catch {
    res.json([]);
  }
});

// ============================================================================
// GET /api/tasks/stats
// IMPORTANT: must be registered BEFORE /api/tasks/:id — Express matches in order.
// ============================================================================
app.get('/api/tasks/stats', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request().execute('dbo.usp_Task_GetStats');
    res.json(buildStats(result.recordsets));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// GET /api/tasks  — list with optional filters
// Supports: ?status= ?agent= ?severity= ?category= ?q=
// ============================================================================
app.get('/api/tasks', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request()
      .input('status_id',   sql.SmallInt,     req.query.status   ? STATUS_ID[req.query.status]     : null)
      .input('agent',       sql.NVarChar(60), req.query.agent    || null)
      .input('severity_id', sql.SmallInt,     req.query.severity ? SEVERITY_ID[req.query.severity] : null)
      .input('category',    sql.NVarChar(50), req.query.category || null)
      .input('q',           sql.NVarChar(200), req.query.q       || null)
      .execute('dbo.usp_Task_GetAll');
    res.json(result.recordset.map(rowToTask));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// Task dependencies ("blocked by")
// GET /api/tasks/links must stay registered before GET /api/tasks/:id.
// ============================================================================
app.get('/api/tasks/links', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request()
      .query('SELECT task_id, depends_on_id, is_open FROM dbo.vw_TaskLinks ORDER BY task_id, depends_on_id');
    res.json(result.recordset);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/tasks/:id/blocked-by  { "depends_on": ["T001"] }  — replaces the list
app.put('/api/tasks/:id/blocked-by', async (req, res) => {
  const ids = req.body?.depends_on;
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'depends_on must be an array of task IDs' });
  try {
    const db     = await getPool();
    const result = await db.request()
      .input('task_id',    sql.VarChar(8),          req.params.id)
      .input('depends_on', sql.NVarChar(sql.MAX), JSON.stringify(ids))
      .execute('dbo.usp_TaskLinks_Replace');
    res.json(result.recordset);
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    if (e.number >= 50010 && e.number <= 50013) return res.status(400).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// GET /api/tasks/:id  — get a single task by ID
// IMPORTANT: must be registered AFTER /api/tasks/stats — Express matches in order.
// ============================================================================
app.get('/api/tasks/:id', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request()
      .input('id', sql.VarChar(8), req.params.id)
      .execute('dbo.usp_Task_GetById');
    if (result.recordset.length === 0)
      return res.status(404).json({ error: 'Not found' });
    res.json({ ...rowToTask(result.recordset[0]), ...(await getTaskExtras(db, req.params.id)) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// due_date + blocked_by for one task — the same shape the mssql MCP task_get returns.
async function getTaskExtras(db, id) {
  const links = await db.request().input('id', sql.VarChar(8), id)
    .query('SELECT depends_on_id AS id, is_open FROM dbo.vw_TaskLinks WHERE task_id = @id ORDER BY depends_on_id');
  const due = await db.request().input('id', sql.VarChar(8), id)
    .query('SELECT CONVERT(CHAR(10), due_date, 23) AS due_date FROM dbo.TaskDue WHERE task_id = @id');
  return { due_date: due.recordset[0]?.due_date ?? null, blocked_by: links.recordset };
}

// ============================================================================
// POST /api/tasks/:id/archive  { archived_reason?: manual|cleanup|bulk-replace }
// Moves the task to TasksArchive (restore: POST /api/backups/<name>/restore).
// MUST be registered before /api/tasks/:id.
// ============================================================================
const ARCHIVE_REASONS = ['manual', 'cleanup', 'bulk-replace'];
app.post('/api/tasks/:id/archive', async (req, res) => {
  const reason = req.body?.archived_reason ?? 'manual';
  if (!ARCHIVE_REASONS.includes(reason))
    return res.status(400).json({ error: `archived_reason must be one of ${ARCHIVE_REASONS.join('|')}` });
  try {
    const db = await getPool();
    await db.request()
      .input('id',              sql.VarChar(8),     req.params.id)
      .input('archived_reason', sql.NVarChar(100), reason)
      .execute('dbo.usp_Task_Archive');
    res.json({ id: req.params.id, archived: true, archived_reason: reason });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// POST /api/tasks/:id/block  { reason, until?: 'YYYY-MM-DD', days?: 7 }
// Temporarily blocked on something outside the board (a part on order, a
// physical test). Sets the due date to the re-check date (default 7 days) and
// appends a "[BLOCKED until …]" note — the board shows it as overdue once the
// date passes. Unblock: PUT /api/x/due/:id {due_date:null} + a note.
// Task-to-task blockers use PUT /api/tasks/:id/blocked-by instead.
// ============================================================================
app.post('/api/tasks/:id/block', async (req, res) => {
  const { reason, until, days } = req.body || {};
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'reason is required' });
  let date = until;
  if (date == null) {
    const n = days == null ? 7 : Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) return res.status(400).json({ error: 'days must be 1-365' });
    date = new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    return res.status(400).json({ error: 'until must be YYYY-MM-DD' });
  try {
    const db = await getPool();
    await db.request()
      .input('task_id',  sql.VarChar(8),  req.params.id)
      .input('due_date', sql.VarChar(10), date)
      .execute('dbo.usp_TaskDue_Set');
    const today = new Date().toISOString().slice(0, 10);
    const row = await appendNotes(db, req.params.id,
      `[BLOCKED until ${date}, set ${today}] ${String(reason).trim()} - re-check on ${date}.`, {});
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json({ ...rowToTask(row), ...(await getTaskExtras(db, req.params.id)) });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    if (e.number >= 50000) return res.status(400).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// Decisions — an agent (e.g. the free-model runner) needs Sharon to choose.
//   POST /api/x/decision/:id         { question, options:[{key?,label,detail?}], recommended, context?, days? }
//   POST /api/x/decision/:id/answer  { key } | { text }   (+ by?: 'ha'|'console'|'api')
//   GET  /api/x/decision/:id         → { pending, history:[{asked, answer}] }
//   GET  /api/x/decisions            → open questions across the board
// Stored as machine-readable lines in notes (no schema change):
//   [DECISION NEEDED] {json}   /   [DECISION ANSWERED] {json}
// Asking also blocks the task (due date = re-check date) and pushes an
// actionable notification to the HA webhook; answering unblocks it and sets
// status open so the runner resumes with the answer.
// ============================================================================
const DECISION_ASK = '[DECISION NEEDED] ';
const DECISION_ANS = '[DECISION ANSWERED] ';

function decisionHistory(notes) {
  const out = [];
  for (const line of String(notes || '').split(/\r?\n/)) {
    const ask = line.startsWith(DECISION_ASK), ans = line.startsWith(DECISION_ANS);
    if (!ask && !ans) continue;
    let j; try { j = JSON.parse(line.slice((ask ? DECISION_ASK : DECISION_ANS).length)); } catch { continue; }
    if (ask) out.push({ asked: j, answer: null });
    else if (out.length && !out[out.length - 1].answer) out[out.length - 1].answer = j;
  }
  return out;
}
const pendingDecision = notes => {
  const h = decisionHistory(notes);
  return h.length && !h[h.length - 1].answer ? h[h.length - 1].asked : null;
};

async function getTaskRow(db, id) {
  const r = await db.request().input('id', sql.VarChar(8), id).execute('dbo.usp_Task_GetById');
  return r.recordset[0] || null;
}

async function notifyDecision(task, d) {
  const url = process.env.TASK_NOTIFY_WEBHOOK_URL;
  if (!url) return false;
  const opt = d.options.map(o => `${o.key === d.recommended ? '⭐ ' : ''}${o.key}) ${o.label}`).join('\n');
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'decision',
        // title/message keep the existing notification automation working as-is.
        title: `Task board: decision needed — ${task.id}`,
        message: `${task.title}\n${d.question}\n${opt}`,
        task_id: task.id, task_title: task.title,
        question: d.question, options: d.options, recommended: d.recommended,
      }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch (e) { console.error('Decision notify:', e.message); return false; }
}

app.post('/api/x/decision/:id', async (req, res) => {
  const b = req.body || {};
  const question = String(b.question || '').trim();
  if (!question) return res.status(400).json({ error: 'question is required' });
  if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > 4)
    return res.status(400).json({ error: 'options must be an array of 2-4 items' });
  const options = b.options.map((o, i) => ({
    key: String(o.key || 'ABCD'[i]).trim().slice(0, 12),
    label: String(o.label || '').trim().slice(0, 120),
    detail: o.detail ? String(o.detail).trim().slice(0, 400) : undefined,
  }));
  if (options.some(o => !o.label)) return res.status(400).json({ error: 'every option needs a label' });
  if (new Set(options.map(o => o.key)).size !== options.length) return res.status(400).json({ error: 'option keys must be unique' });
  if (!options.some(o => o.key === b.recommended)) return res.status(400).json({ error: 'recommended must be one of the option keys' });
  const days = b.days == null ? 3 : Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > 60) return res.status(400).json({ error: 'days must be 1-60' });
  try {
    const db = await getPool();
    const cur = await getTaskRow(db, req.params.id);
    if (!cur) return res.status(404).json({ error: 'Not found' });
    if (pendingDecision(cur.notes)) return res.status(409).json({ error: 'a decision is already pending on this task' });
    const until = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const d = {
      question, options, recommended: b.recommended,
      context: b.context ? String(b.context).slice(0, 2000) : undefined,
      by: b.by ? String(b.by).slice(0, 60) : undefined,
      asked_at: new Date().toISOString(),
    };
    await db.request().input('task_id', sql.VarChar(8), req.params.id)
      .input('due_date', sql.VarChar(10), until).execute('dbo.usp_TaskDue_Set');
    const row = await appendNotes(db, req.params.id,
      `[BLOCKED until ${until}] Waiting for Sharon's decision: ${question}\n${DECISION_ASK}${JSON.stringify(d)}`,
      { status_id: STATUS_ID['in-progress'] });
    const notified = await notifyDecision(rowToTask(row), d);
    res.json({ task: rowToTask(row), decision: d, notified });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/x/decision/:id/answer', async (req, res) => {
  const b = req.body || {};
  try {
    const db = await getPool();
    const cur = await getTaskRow(db, req.params.id);
    if (!cur) return res.status(404).json({ error: 'Not found' });
    const d = pendingDecision(cur.notes);
    if (!d) return res.status(409).json({ error: 'no pending decision on this task' });
    const opt = b.key != null ? d.options.find(o => o.key === String(b.key)) : null;
    if (b.key != null && !opt) return res.status(400).json({ error: `key must be one of: ${d.options.map(o => o.key).join(', ')}` });
    const text = b.text != null ? String(b.text).trim().slice(0, 2000) : '';
    if (!opt && !text) return res.status(400).json({ error: 'send key (an option) or text (a free answer)' });
    const a = {
      key: opt ? opt.key : null, label: opt ? opt.label : null, text: text || undefined,
      recommended: opt ? opt.key === d.recommended : false,
      by: b.by ? String(b.by).slice(0, 20) : 'api', answered_at: new Date().toISOString(),
    };
    await db.request().input('task_id', sql.VarChar(8), req.params.id)
      .input('due_date', sql.VarChar(10), null).execute('dbo.usp_TaskDue_Set');
    const row = await appendNotes(db, req.params.id,
      `Decision: ${opt ? `${opt.key}) ${opt.label}` : ''}${opt && text ? ' — ' : ''}${text}\n${DECISION_ANS}${JSON.stringify(a)}`,
      { status_id: STATUS_ID.open });
    res.json({ task: rowToTask(row), answer: a });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/x/decision/:id', async (req, res) => {
  try {
    const cur = await getTaskRow(await getPool(), req.params.id);
    if (!cur) return res.status(404).json({ error: 'Not found' });
    const history = decisionHistory(cur.notes);
    res.json({ task_id: req.params.id, pending: pendingDecision(cur.notes), history });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/x/decisions', async (req, res) => {
  try {
    const db = await getPool();
    const r = await db.request().query(
      "SELECT id, title, notes FROM dbo.Tasks WHERE notes LIKE N'%[[]DECISION NEEDED]%'");
    res.json(r.recordset
      .map(t => ({ task_id: t.id.trim(), title: t.title, decision: pendingDecision(t.notes) }))
      .filter(t => t.decision));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Appends text to a task's notes atomically: the row is locked (UPDLOCK) from
// the read until usp_Task_Update commits, so concurrent appends never lose text.
// `fields` are other usp_Task_Update inputs (already resolved, null = unchanged).
async function appendNotes(db, id, text, fields) {
  const tx = new sql.Transaction(db);
  await tx.begin();
  try {
    const cur = await new sql.Request(tx).input('id', sql.VarChar(8), id)
      .query('SELECT notes FROM dbo.Tasks WITH (UPDLOCK, HOLDLOCK) WHERE id = @id');
    if (cur.recordset.length === 0) { await tx.rollback(); return null; }
    const old = cur.recordset[0].notes || '';
    const notes = old ? `${old}\n\n${text}` : text;
    const r = await new sql.Request(tx)
      .input('id',          sql.VarChar(8),          id)
      .input('title',       sql.NVarChar(500),     fields.title       ?? null)
      .input('description', sql.NVarChar(sql.MAX), fields.description ?? null)
      .input('severity_id', sql.SmallInt,          fields.severity_id ?? null)
      .input('category',    sql.NVarChar(50),      fields.category    ?? null)
      .input('status_id',   sql.SmallInt,          fields.status_id   ?? null)
      .input('agent',       sql.NVarChar(60),      fields.agent       ?? null)
      .input('model',       sql.NVarChar(20),      fields.model       ?? null)
      .input('source',      sql.NVarChar(500),     fields.source      ?? null)
      .input('plan',        sql.NVarChar(sql.MAX), fields.plan        ?? null)
      .input('log_count',   sql.Int,               fields.log_count   ?? null)
      .input('notes',       sql.NVarChar(sql.MAX), notes)
      .execute('dbo.usp_Task_Update');
    await tx.commit();
    return r.recordset[0] ?? null;
  } catch (e) {
    try { await tx.rollback(); } catch { /* already rolled back by SQL Server */ }
    throw e;
  }
}

// ============================================================================
// POST /api/tasks  — create a new task (auto-assign ID)
// ============================================================================
app.post('/api/tasks', async (req, res) => {
  try {
    const db   = await getPool();
    const body = req.body || {};
    const result = await db.request()
      .input('id',          sql.VarChar(8),          null)
      .input('title',       sql.NVarChar(500),     body.title       ?? null)
      .input('description', sql.NVarChar(sql.MAX), body.description ?? null)
      .input('severity_id', sql.SmallInt,          SEVERITY_ID[body.severity] ?? 2)
      .input('category',    sql.NVarChar(50),      body.category    ?? 'automation')
      .input('status_id',   sql.SmallInt,          STATUS_ID[body.status]     ?? 1)
      .input('agent',       sql.NVarChar(60),      body.agent       ?? 'unassigned')
      .input('model',       sql.NVarChar(20),      body.model       ?? 'unassigned')
      .input('source',      sql.NVarChar(500),     body.source      ?? null)
      .input('plan',        sql.NVarChar(sql.MAX), body.plan        ?? null)
      .input('log_count',   sql.Int,               body.log_count   ?? 0)
      .input('notes',       sql.NVarChar(sql.MAX), body.notes       ?? null)
      .input('created_at',  sql.DateTime2(3),      null)
      .input('updated_at',  sql.DateTime2(3),      null)
      .execute('dbo.usp_Task_Insert');
    res.status(201).json(rowToTask(result.recordset[0]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// POST /api/tasks/:id/save-review
// Body: { provider, model, type, content }
//   provider — free-form label of the reviewing LLM (e.g. 'claude-code',
//              'gpt-4o', 'gemini'). Stored verbatim.
//   model    — specific model id used by that LLM.
//   type     — 'notes' (plan is sound, optimization notes) or 'alternative'
//              (full replacement plan). Constrained by CK_Tasks_review_type.
//   content  — markdown body. For 'notes': bullet list. For 'alternative': a
//              full plan that can later be applied via /apply-review.
//
// Called by the in-VS-Code LLM agent after it reviews a task plan. The agent
// reaches this endpoint via fetch (or the mssql MCP server, which exposes
// usp_Task_SaveReview directly). MUST be registered before /api/tasks/:id.
// ============================================================================
app.post('/api/tasks/:id/save-review', async (req, res) => {
  try {
    const { provider, model, type, content } = req.body || {};
    if (!provider || !model || !type || !content)
      return res.status(400).json({
        error: 'provider, model, type, and content are all required',
      });
    if (type !== 'notes' && type !== 'alternative')
      return res.status(400).json({
        error: 'type must be "notes" or "alternative"',
      });

    const db = await getPool();
    const result = await db.request()
      .input('id',                   sql.VarChar(8),           req.params.id)
      .input('plan_review',          sql.NVarChar(sql.MAX), content)
      .input('plan_review_provider', sql.NVarChar(40),      provider)
      .input('plan_review_model',    sql.NVarChar(80),      model)
      .input('plan_review_type',     sql.NVarChar(20),      type)
      .execute('dbo.usp_Task_SaveReview');

    res.json(rowToTask(result.recordset[0]));
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// POST /api/tasks/:id/apply-review
// Replaces the task's plan with the proposed alternative review content,
// then clears the five plan_review_* columns. The old plan is preserved
// automatically by the per-field audit trigger on usp_Task_Update.
// Only valid when plan_review_type === 'alternative'.
// MUST be registered before /api/tasks/:id below.
// ============================================================================
app.post('/api/tasks/:id/apply-review', async (req, res) => {
  try {
    const db = await getPool();

    const taskRes = await db.request()
      .input('id', sql.VarChar(8), req.params.id)
      .execute('dbo.usp_Task_GetById');
    if (taskRes.recordset.length === 0)
      return res.status(404).json({ error: 'Task not found' });
    const task = rowToTask(taskRes.recordset[0]);

    if (task.plan_review_type !== 'alternative')
      return res.status(400).json({
        error: 'No alternative plan available to apply (review type is "' +
               (task.plan_review_type || 'none') + '")',
      });
    if (!task.plan_review || !task.plan_review.trim())
      return res.status(400).json({ error: 'Review content is empty' });

    // Step 1: replace the plan via usp_Task_Update (fires per-field audit).
    // If the reviewer ran on a higher-tier model than the task, also promote
    // Tasks.model — so the implementer uses the same caliber that designed
    // this alternative. null = leave model unchanged.
    const reviewerTier  = normalizeReviewerModel(task.plan_review_model);
    const upgradedModel = reviewerTier && shouldUpgradeModel(task.model, reviewerTier)
      ? reviewerTier
      : null;

    await db.request()
      .input('id',          sql.VarChar(8),          req.params.id)
      .input('title',       sql.NVarChar(500),     null)
      .input('description', sql.NVarChar(sql.MAX), null)
      .input('severity_id', sql.SmallInt,          null)
      .input('category',    sql.NVarChar(50),      null)
      .input('status_id',   sql.SmallInt,          null)
      .input('agent',       sql.NVarChar(60),      null)
      .input('model',       sql.NVarChar(20),      upgradedModel)
      .input('source',      sql.NVarChar(500),     null)
      .input('plan',        sql.NVarChar(sql.MAX), task.plan_review)
      .input('log_count',   sql.Int,               null)
      .input('notes',       sql.NVarChar(sql.MAX), null)
      .execute('dbo.usp_Task_Update');

    // Step 2: clear the five review columns via usp_Task_SaveReview with NULLs
    const saveRes = await db.request()
      .input('id',                   sql.VarChar(8),           req.params.id)
      .input('plan_review',          sql.NVarChar(sql.MAX), null)
      .input('plan_review_provider', sql.NVarChar(40),      null)
      .input('plan_review_model',    sql.NVarChar(80),      null)
      .input('plan_review_type',     sql.NVarChar(20),      null)
      .execute('dbo.usp_Task_SaveReview');

    res.json(rowToTask(saveRes.recordset[0]));
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// POST /api/tasks/:id/solution
// Body: { solution, provider, model, status }
// MUST be registered before /api/tasks/:id.
// ============================================================================
app.post('/api/tasks/:id/solution', async (req, res) => {
  try {
    const { solution, provider, model, status } = req.body || {};
    if (!solution || !provider || !status)
      return res.status(400).json({ error: 'solution, provider, and status are required' });
    if (!['proposed', 'verified', 'partial', 'failed'].includes(status))
      return res.status(400).json({ error: 'status must be proposed|verified|partial|failed' });

    const db = await getPool();
    const result = await db.request()
      .input('id',                sql.VarChar(8),           req.params.id)
      .input('solution',          sql.NVarChar(sql.MAX), solution)
      .input('solution_provider', sql.NVarChar(40),      provider)
      .input('solution_model',    sql.NVarChar(80),      model ?? null)
      .input('solution_status',   sql.NVarChar(20),      status)
      .execute('dbo.usp_Task_SaveSolution');

    res.json(rowToTask(result.recordset[0]));
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// PUT /api/tasks/:id/keywords
// Body: [ { keyword, kw_category? }, … ]
// MUST be registered before /api/tasks/:id.
// ============================================================================
app.put('/api/tasks/:id/keywords', async (req, res) => {
  try {
    if (!Array.isArray(req.body))
      return res.status(400).json({ error: 'Expected a JSON array of keyword objects' });

    const db = await getPool();
    const result = await db.request()
      .input('task_id',       sql.VarChar(8),           req.params.id)
      .input('keywords_json', sql.NVarChar(sql.MAX), JSON.stringify(req.body))
      .execute('dbo.usp_TaskKeywords_Replace');

    res.json(result.recordset);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// GET /api/tasks/:id/keywords
// MUST be registered before /api/tasks/:id.
// ============================================================================
app.get('/api/tasks/:id/keywords', async (req, res) => {
  try {
    const db = await getPool();
    const result = await db.request()
      .input('task_id', sql.VarChar(8), req.params.id)
      .execute('dbo.usp_TaskKeywords_GetByTask');

    res.json(result.recordset);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// PUT /api/tasks  — bulk replace (MUST be before /:id)
// Body is a JSON array — replaces entire active task set via usp_Task_BulkImport.
// ============================================================================
app.put('/api/tasks', async (req, res) => {
  try {
    if (!Array.isArray(req.body))
      return res.status(400).json({ error: 'Expected a JSON array' });
    const tasks = req.body.map(t => ({
      ...t,
      severity_id: t.severity != null ? SEVERITY_ID[t.severity] : (t.severity_id ?? 2),
      status_id:   t.status   != null ? STATUS_ID[t.status]     : (t.status_id   ?? 1),
      severity:    undefined,
      status:      undefined,
    }));
    const db     = await getPool();
    const result = await db.request()
      .input('json', sql.NVarChar(sql.MAX), JSON.stringify(tasks))
      .execute('dbo.usp_Task_BulkImport');
    res.json(result.recordset.map(rowToTask));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// PUT /api/tasks/:id  — update a single task (partial update)
// Only fields present in req.body are passed as non-null to the SP;
// absent fields pass null which the SP treats as "leave unchanged".
// ============================================================================
// `notes_append` (string) appends to notes atomically instead of replacing them;
// it cannot be combined with `notes`.
app.put('/api/tasks/:id', async (req, res) => {
  try {
    const body = req.body || {};
    const has  = key => Object.prototype.hasOwnProperty.call(body, key);
    const db   = await getPool();
    if (has('notes_append')) {
      if (has('notes')) return res.status(400).json({ error: 'Send notes or notes_append, not both' });
      if (typeof body.notes_append !== 'string' || !body.notes_append.trim())
        return res.status(400).json({ error: 'notes_append must be a non-empty string' });
      const pick = key => has(key) ? body[key] : null;
      const row = await appendNotes(db, req.params.id, body.notes_append.trim(), {
        title: pick('title'), description: pick('description'), category: pick('category'),
        agent: pick('agent'), model: pick('model'), source: pick('source'), plan: pick('plan'),
        log_count: pick('log_count'),
        severity_id: has('severity') ? SEVERITY_ID[body.severity] : null,
        status_id:   has('status')   ? STATUS_ID[body.status]     : null,
      });
      if (!row) return res.status(404).json({ error: 'Not found' });
      return res.json(rowToTask(row));
    }
    const result = await db.request()
      .input('id',          sql.VarChar(8),          req.params.id)
      .input('title',       sql.NVarChar(500),     has('title')       ? body.title       : null)
      .input('description', sql.NVarChar(sql.MAX), has('description') ? body.description : null)
      .input('severity_id', sql.SmallInt,          has('severity')    ? SEVERITY_ID[body.severity] : null)
      .input('category',    sql.NVarChar(50),      has('category')    ? body.category    : null)
      .input('status_id',   sql.SmallInt,          has('status')      ? STATUS_ID[body.status]     : null)
      .input('agent',       sql.NVarChar(60),      has('agent')       ? body.agent       : null)
      .input('model',       sql.NVarChar(20),      has('model')       ? body.model       : null)
      .input('source',      sql.NVarChar(500),     has('source')      ? body.source      : null)
      .input('plan',        sql.NVarChar(sql.MAX), has('plan')        ? body.plan        : null)
      .input('log_count',   sql.Int,               has('log_count')   ? body.log_count   : null)
      .input('notes',       sql.NVarChar(sql.MAX), has('notes')       ? body.notes       : null)
      .execute('dbo.usp_Task_Update');
    if (result.recordset.length === 0)
      return res.status(404).json({ error: 'Not found' });
    res.json(rowToTask(result.recordset[0]));
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// DELETE /api/tasks/:id
// ============================================================================
app.delete('/api/tasks/:id', async (req, res) => {
  try {
    const db = await getPool();
    await db.request()
      .input('id', sql.VarChar(8), req.params.id)
      .execute('dbo.usp_Task_Delete');
    res.sendStatus(204);
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: 'Not found' });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// GET /api/backups  — repurposed: returns the archive list
// Original response was [{name, size}]. New response is the archive rows with
// a 'name' field (task id + timestamp) for backwards compat with any consumer
// that iterates the array by name.
// ============================================================================
app.get('/api/backups', async (req, res) => {
  try {
    const db     = await getPool();
    const result = await db.request().execute('dbo.usp_Archive_GetAll');
    const rows   = result.recordset.map(row => ({
      name:            `${(row.id || '').trim()}_${row.archived_at}`,
      id:              (row.id || '').trim(),
      title:           row.title ?? '',
      status:          row.status,
      archived_at:     row.archived_at,
      archived_reason: row.archived_reason,
    }));
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// POST /api/backups/:name/restore
// Repurposed: restores a task from TasksArchive back to active Tasks.
// :name must start with the task ID (e.g. "T025_2026-05-...").
// ============================================================================
app.post('/api/backups/:name/restore', async (req, res) => {
  try {
    const db     = await getPool();
    // Extract the task ID ("T025", "T1234", ...) — IDs are VARCHAR(8) since migration 13.
    const idMatch = /^T\d{3,5}(?=_|$)/.exec(req.params.name);
    if (!idMatch) return res.status(400).json({ error: 'Invalid archive name' });
    const taskId = idMatch[0];

    await db.request()
      .input('id', sql.VarChar(8), taskId)
      .execute('dbo.usp_Task_Restore');

    res.json({ restored: taskId, tasks: 1 });
  } catch (e) {
    if (e.number === 50002) return res.status(404).json({ error: e.message });
    if (e.number === 50015) return res.status(409).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// GET /api/solutions/search
// Query params: keywords (CSV, required), category (optional),
//               match ('any'|'all', default 'any'), archived ('0'|'1', default '1')
// ============================================================================
app.get('/api/solutions/search', async (req, res) => {
  try {
    const { keywords, category, match, archived } = req.query;
    if (!keywords || !keywords.trim())
      return res.status(400).json({ error: 'keywords query param is required' });

    const db = await getPool();
    const result = await db.request()
      .input('keywords_csv',     sql.NVarChar(500), keywords)
      .input('kw_category',      sql.NVarChar(40),  category  || null)
      .input('match_mode',       sql.NVarChar(10),  match     || 'any')
      .input('include_archived', sql.Bit,           archived === '0' ? 0 : 1)
      .execute('dbo.usp_Solution_Search');

    res.json(result.recordset);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================================
// Startup — validate DB connectivity before accepting requests
// ============================================================================
async function start() {
  try {
    await getPool();
    app.listen(PORT, () => {
      console.log(`HA Task Board running at http://localhost:${PORT}`);
      startNotifier(getPool, sql);
      taskExtras.register(app, getPool, sql);
      taskGitea.register(app, getPool, sql);
    });
  } catch (err) {
    console.error('Fatal: cannot connect to SQL Server:', err.message);
    process.exit(1);
  }
}

start();
