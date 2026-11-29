'use strict';

/**
 * task-notifier.js — pushes task-board events to a Home Assistant webhook.
 *
 * Watches dbo.TasksAudit, so changes from every write path (REST, mssql MCP,
 * SQL) are seen. Disabled unless TASK_NOTIFY_WEBHOOK_URL is set.
 *
 * The cursor is in memory: it starts at the newest audit row, so events that
 * happen while the server is down are not replayed.
 */

const POLL_MS   = 30000;
const MAX_LINES = 8;
const URGENT    = new Set(['high', 'critical']);

// Audit row (joined with title + severity) → notification line, or null.
function eventLine(r) {
  const urgent = URGENT.has(r.severity);
  let what = null;
  if (r.action === 'INSERT' && urgent)                               what = `New ${r.severity}`;
  else if (r.field_name === 'status' && r.new_value === 'planned')   what = 'Plan ready';
  else if (r.field_name === 'status' && r.new_value === 'done' && urgent) what = `Done (${r.severity})`;
  return what && `${what}: ${r.task_id} ${r.title ?? ''}`.trim();
}

// One notification per poll, however many events it holds. null = nothing to send.
function buildMessage(rows) {
  const lines = [...new Set(rows.map(eventLine).filter(Boolean))];
  if (lines.length === 0) return null;
  const extra = lines.length - MAX_LINES;
  return {
    title:   lines.length === 1 ? 'Task board' : `Task board: ${lines.length} updates`,
    message: lines.slice(0, MAX_LINES).join('\n') + (extra > 0 ? `\n…and ${extra} more` : ''),
  };
}

function startNotifier(getPool, sql, url = process.env.TASK_NOTIFY_WEBHOOK_URL) {
  if (!url) {
    console.log('Task notifications disabled (TASK_NOTIFY_WEBHOOK_URL not set)');
    return;
  }
  let cursor = null;

  async function poll() {
    const db = await getPool();
    if (cursor === null) {
      const r = await db.request().query('SELECT ISNULL(MAX(audit_id), 0) AS id FROM dbo.TasksAudit');
      cursor = String(r.recordset[0].id);
      return;
    }
    const { recordset } = await db.request()
      .input('cursor', sql.BigInt, cursor)
      .query(`
        SELECT TOP (500) a.audit_id, a.task_id, a.action, a.field_name, a.new_value,
               COALESCE(t.title, x.title) AS title, s.name AS severity
        FROM dbo.TasksAudit a
        LEFT JOIN dbo.Tasks        t ON t.id = a.task_id
        LEFT JOIN dbo.TasksArchive x ON x.id = a.task_id
        LEFT JOIN dbo._Severity    s ON s.id = COALESCE(t.severity_id, x.severity_id)
        WHERE a.audit_id > @cursor
        ORDER BY a.audit_id`);
    if (recordset.length === 0) return;

    const body = buildMessage(recordset);
    if (body) {
      const res = await fetch(url, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
        signal:  AbortSignal.timeout(10000),
      });
      // Throwing leaves the cursor in place, so the batch is retried.
      if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);
    }
    cursor = String(recordset[recordset.length - 1].audit_id);
  }

  // Chained timeouts: a slow poll never overlaps the next one.
  const tick = () => poll()
    .catch(e => console.error('Task notifier:', e.message))
    .finally(() => setTimeout(tick, POLL_MS));
  tick();
  console.log('Task notifications enabled');
}

module.exports = { startNotifier, buildMessage, eventLine };
