'use strict';

/**
 * task-gitea.js — two-way sync between Gitea issues and board tasks.
 *
 * Gitea → board: POST /api/gitea/webhook (needs GITEA_WEBHOOK_SECRET).
 *   opened → new task; closed → task done; reopened → task open.
 * Board → Gitea: a task reaching done/dismissed closes its issue
 *   (needs GITEA_URL and GITEA_TOKEN).
 * A task is linked to its issue by source = "gitea:<owner>/<repo>#<n>".
 * Each direction stays off while its variables are unset.
 */

const crypto = require('crypto');

const POLL_MS  = 60000;
const SOURCE   = /^gitea:([\w.-]+)\/([\w.-]+)#(\d+)$/;
const CLOSING  = new Set(['done', 'dismissed']);
const FINISHED = new Set(['done', 'dismissed', 'ignored', 'archived']);

function validSignature(secret, rawBody, signature) {
  if (!rawBody || !/^[0-9a-f]{64}$/i.test(signature || '')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

// What to do for one issue event, given the linked task (or undefined).
function plan(action, task) {
  if (!task) return action === 'opened' || action === 'reopened' ? 'create' : null;
  if (action === 'closed')   return !task.archived && !FINISHED.has(task.status) ? 'done' : null;
  if (action === 'reopened') return task.archived ? 'restore' : FINISHED.has(task.status) ? 'open' : null;
  return null;
}

function register(app, getPool, sql, env = process.env) {
  const { GITEA_WEBHOOK_SECRET: secret, GITEA_URL: url, GITEA_TOKEN: token } = env;

  const findTask = async (db, source) => (await db.request().input('source', sql.NVarChar(500), source).query(`
    SELECT TOP (1) x.id, s.name AS status, x.archived FROM (
      SELECT id, status_id, [source], CAST(0 AS BIT) AS archived FROM dbo.Tasks
      UNION ALL SELECT id, status_id, [source], CAST(1 AS BIT) FROM dbo.TasksArchive
    ) x JOIN dbo._Status s ON s.id = x.status_id
    WHERE x.[source] = @source ORDER BY x.archived`)).recordset[0];

  const setStatus = (db, id, statusId) => db.request()
    .input('id', sql.VarChar(8), id).input('status_id', sql.SmallInt, statusId)
    .execute('dbo.usp_Task_Update');

  // Deliveries are handled one at a time so a redelivery cannot create twins.
  let queue = Promise.resolve();

  async function handle({ action, issue, repository }) {
    const source = `gitea:${repository.full_name}#${issue.number}`;
    if (!SOURCE.test(source)) return null;
    const db   = await getPool();
    const task = await findTask(db, source);
    const step = plan(action, task);
    if (step === 'create') {
      await db.request()
        .input('title',       sql.NVarChar(500),     String(issue.title || source).slice(0, 500))
        .input('description', sql.NVarChar(sql.MAX), issue.body || null)
        .input('category',    sql.NVarChar(50),      'config')
        .input('source',      sql.NVarChar(500),     source)
        .execute('dbo.usp_Task_Insert');
    } else if (step === 'done') {
      await setStatus(db, task.id, 4);
    } else if (step === 'open' || step === 'restore') {
      if (step === 'restore') {
        await db.request().input('id', sql.VarChar(8), task.id).execute('dbo.usp_Task_Restore');
      }
      await setStatus(db, task.id, 1);
    }
    return step;
  }

  app.post('/api/gitea/webhook', async (req, res) => {
    if (!secret) return res.status(503).json({ error: 'Gitea sync is not configured' });
    if (!validSignature(secret, req.rawBody, req.get('X-Gitea-Signature')))
      return res.status(401).json({ error: 'Bad signature' });
    if (req.get('X-Gitea-Event') !== 'issues' || !req.body?.issue || !req.body?.repository)
      return res.json({ ignored: true });
    try {
      const run = queue.then(() => handle(req.body));
      queue = run.catch(() => {});
      res.json({ action: await run });
    } catch (e) {
      console.error('Gitea webhook:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  if (!url || !token) {
    console.log(`Gitea sync: inbound ${secret ? 'enabled' : 'disabled'}, outbound disabled`);
    return;
  }

  // Outbound: follow status changes in the audit table, like task-notifier.js.
  let cursor = null;
  async function poll() {
    const db = await getPool();
    if (cursor === null) {
      const r = await db.request().query('SELECT ISNULL(MAX(audit_id), 0) AS id FROM dbo.TasksAudit');
      cursor = String(r.recordset[0].id);
      return;
    }
    const { recordset } = await db.request().input('cursor', sql.BigInt, cursor).query(`
      SELECT TOP (200) a.audit_id, a.new_value, COALESCE(t.[source], x.[source]) AS source
      FROM dbo.TasksAudit a
      LEFT JOIN dbo.Tasks        t ON t.id = a.task_id
      LEFT JOIN dbo.TasksArchive x ON x.id = a.task_id
      WHERE a.audit_id > @cursor AND a.field_name = 'status'
      ORDER BY a.audit_id`);
    for (const row of recordset) {
      const m = SOURCE.exec(row.source || '');
      if (m && CLOSING.has(row.new_value)) {
        const res = await fetch(`${url.replace(/\/$/, '')}/api/v1/repos/${m[1]}/${m[2]}/issues/${m[3]}`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `token ${token}` },
          body:    JSON.stringify({ state: 'closed' }),
          signal:  AbortSignal.timeout(10000),
        });
        // A deleted issue must not block the queue; other failures are retried.
        if (!res.ok && res.status !== 404) throw new Error(`Gitea returned HTTP ${res.status}`);
      }
      cursor = String(row.audit_id);
    }
  }
  const tick = () => poll()
    .catch(e => console.error('Gitea sync:', e.message))
    .finally(() => setTimeout(tick, POLL_MS));
  tick();
  console.log(`Gitea sync: inbound ${secret ? 'enabled' : 'disabled'}, outbound enabled`);
}

module.exports = { register, validSignature, plan };
