'use strict';

/**
 * task-extras.js — due dates, templates/recurrence, saved views, search,
 * history, per-task agent cost and analytics. Routes live under /api/x/ so
 * they never collide with /api/tasks/:id.
 */

const RECURRENCE_MS = 15 * 60 * 1000;
const SEVERITY_ID   = { low: 1, medium: 2, high: 3, critical: 4 };
const ISO_DATE      = /^\d{4}-\d{2}-\d{2}$/;
const TASK_ID       = /^T\d{3,5}$/;
const STATUSES      = ['open', 'in-progress', 'planned', 'done', 'dismissed', 'ignored', 'archived'];

// Run-cost columns of chat.AgentRuns (migration 18), summed per group. Tokens
// and duration default to 0; cost_usd stays NULL when no run in the group had
// a cost, so "unknown" is not reported as "$0".
const COST_COLS = ['duration_ms', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'cost_usd'];
const COST_SUMS = COST_COLS.map(c => c === 'cost_usd'
  ? 'CAST(SUM(cost_usd) AS DECIMAL(12,4)) AS cost_usd'
  : `ISNULL(SUM(CAST(${c} AS BIGINT)), 0) AS ${c}`).join(',\n             ');

// Make user text literal inside a LIKE pattern.
const likePattern = q => `%${String(q).replace(/[[%_]/g, '[$&]')}%`;

function register(app, getPool, sql) {
  // Wraps a handler: SQL THROWs map to 4xx, anything else to 500.
  const route = (method, path, fn) => app[method](path, async (req, res) => {
    try {
      const out = await fn(req, await getPool());
      if (out === undefined) res.sendStatus(204);
      else res.json(out);
    } catch (e) {
      const code = e.status || (e.number === 50002 ? 404 : e.number >= 50000 || e.number === 547 ? 400 : 500);
      res.status(code).json({ error: e.message });
    }
  });
  const bad = message => Object.assign(new Error(message), { status: 400 });
  const rows = async request => (await request).recordset;
  const date = v => {
    if (v === null || v === undefined || v === '') return null;
    if (!ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) throw bad('Date must be YYYY-MM-DD');
    return v;
  };

  // ── Due dates ──────────────────────────────────────────────────────────────
  route('get', '/api/x/due', (req, db) => rows(db.request().query(
    'SELECT task_id, CONVERT(CHAR(10), due_date, 23) AS due_date FROM dbo.TaskDue')));

  route('put', '/api/x/due/:id', async (req, db) => {
    await db.request()
      .input('task_id',  sql.VarChar(8), req.params.id)
      .input('due_date', sql.VarChar(10), date(req.body?.due_date))
      .execute('dbo.usp_TaskDue_Set');
  });

  // ── Templates and recurrence ───────────────────────────────────────────────
  route('get', '/api/x/templates', (req, db) => rows(db.request().query(`
    SELECT t.template_id, t.title, t.description, s.name AS severity, t.category, t.agent, t.[plan],
           t.repeat_every, CONVERT(CHAR(10), t.next_run, 23) AS next_run, t.last_task_id
    FROM dbo.TaskTemplates t JOIN dbo._Severity s ON s.id = t.severity_id
    ORDER BY t.title`)));

  const saveTemplate = async (req, db) => {
    const b = req.body || {};
    const r = await db.request()
      .input('template_id',  sql.Int,                req.params.id ? Number(req.params.id) : null)
      .input('title',        sql.NVarChar(500),      b.title ?? '')
      .input('description',  sql.NVarChar(sql.MAX),  b.description || null)
      .input('severity_id',  sql.SmallInt,           SEVERITY_ID[b.severity] ?? 2)
      .input('category',     sql.NVarChar(50),       b.category || 'automation')
      .input('agent',        sql.NVarChar(60),       b.agent || 'unassigned')
      .input('plan',         sql.NVarChar(sql.MAX),  b.plan || null)
      .input('repeat_every', sql.VarChar(7),         b.repeat_every || null)
      .input('next_run',     sql.VarChar(10),        date(b.next_run))
      .execute('dbo.usp_Template_Save');
    await runRecurrence();   // a schedule that is due today files its task now
    return r.recordset[0];
  };
  route('post', '/api/x/templates', saveTemplate);
  route('put', '/api/x/templates/:id', saveTemplate);
  route('delete', '/api/x/templates/:id', async (req, db) => {
    await db.request().input('template_id', sql.Int, Number(req.params.id)).execute('dbo.usp_Template_Delete');
  });

  async function runRecurrence() {
    try {
      const db = await getPool();
      await db.request().execute('dbo.usp_Recurrence_RunDue');
    } catch (e) {
      console.error('Recurrence:', e.message);
    }
  }

  // ── Saved views ────────────────────────────────────────────────────────────
  route('get', '/api/x/views', async (req, db) =>
    (await rows(db.request().query('SELECT name, filters FROM dbo.SavedViews ORDER BY name')))
      .map(v => ({ name: v.name, filters: JSON.parse(v.filters) })));

  route('put', '/api/x/views/:name', async (req, db) => {
    const name = req.params.name.trim();
    if (!name || name.length > 60) throw bad('View name must be 1-60 characters');
    const f = req.body?.filters;
    await db.request()
      .input('name',    sql.NVarChar(60),      name)
      .input('filters', sql.NVarChar(sql.MAX), f ? JSON.stringify(f) : null)
      .execute('dbo.usp_SavedView_Save');
  });

  // ── Search across active and archived tasks ────────────────────────────────
  route('get', '/api/x/search', (req, db) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) throw bad('Search needs at least 2 characters');
    return rows(db.request().input('q', sql.NVarChar(200), likePattern(q.slice(0, 90))).query(`
      WITH all_tasks AS (
        SELECT id, title, description, [plan], notes, solution, [source], status_id, agent, updated_at,
               CAST(0 AS BIT) AS archived FROM dbo.Tasks
        UNION ALL
        SELECT id, title, description, [plan], notes, solution, [source], status_id, agent, updated_at,
               CAST(1 AS BIT) FROM dbo.TasksArchive a
        WHERE NOT EXISTS (SELECT 1 FROM dbo.Tasks t WHERE t.id = a.id)
      )
      SELECT TOP (100) x.id, x.title, s.name AS status, x.agent, x.archived,
             CONCAT_WS(', ',
               IIF(x.id LIKE @q, 'id', NULL),           IIF(x.title LIKE @q, 'title', NULL),
               IIF(x.description LIKE @q, 'description', NULL), IIF(x.[plan] LIKE @q, 'plan', NULL),
               IIF(x.notes LIKE @q, 'notes', NULL),     IIF(x.solution LIKE @q, 'solution', NULL),
               IIF(x.[source] LIKE @q, 'source', NULL), IIF(k.hit = 1, 'keyword', NULL)) AS matched
      FROM all_tasks x
      JOIN dbo._Status s ON s.id = x.status_id
      OUTER APPLY (SELECT TOP (1) 1 AS hit FROM dbo.TaskKeywords w
                   WHERE w.task_id = x.id AND w.keyword LIKE @q) k
      WHERE x.id LIKE @q OR x.title LIKE @q OR x.description LIKE @q OR x.[plan] LIKE @q
         OR x.notes LIKE @q OR x.solution LIKE @q OR x.[source] LIKE @q OR k.hit = 1
      ORDER BY x.archived, x.updated_at DESC`));
  });

  // ── History and agent cost for one task ────────────────────────────────────
  route('get', '/api/x/history/:id', async (req, db) =>
    (await db.request().input('task_id', sql.VarChar(8), req.params.id)
      .execute('dbo.usp_Audit_GetByTaskId')).recordset);

  // A run belongs to a task by chat.AgentRuns.task_id (migration 18, set by the
  // orchestrator). Older runs have no task_id, so for those only, a run still
  // counts when its prompt mentions the ID. cost_usd is the CLI's estimate and
  // is NULL for runs without one (pre-18 runs, non-claude-code providers).
  route('get', '/api/x/cost/:id', async (req, db) => {
    if (!TASK_ID.test(req.params.id)) throw bad('Invalid task ID');
    const r = await db.request().input('id', sql.VarChar(8), req.params.id).query(`
      SELECT run_id, agent, duration_ms, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens, cost_usd,
             IIF(task_id = @id, 'task_id', 'prompt') AS matched_by
      INTO #r FROM chat.AgentRuns
      WHERE task_id = @id
         OR (task_id IS NULL AND CONCAT(prompt, N' ') LIKE N'%' + @id + N'[^0-9]%');

      SELECT COUNT(*) AS runs,
             SUM(IIF(matched_by = 'task_id', 1, 0)) AS runs_by_task_id,
             SUM(IIF(matched_by = 'prompt', 1, 0))  AS runs_by_prompt,
             SUM(IIF(cost_usd IS NULL, 0, 1))       AS runs_with_cost,
             ${COST_SUMS}
      FROM #r;

      SELECT agent, COUNT(*) AS runs, ${COST_SUMS}
      FROM #r GROUP BY agent ORDER BY agent;

      DROP TABLE #r;`);
    const [[total], agents] = r.recordsets;
    return { task_id: req.params.id, ...total, agents };
  });

  // Cost per finished task: every task with task_id-tagged runs, newest first.
  //   ?status=done (default) | any status name | all   ?since=YYYY-MM-DD
  //   ?limit=100 (max 500). summary covers every matching task, not just the page.
  // "Finished at" is the task's last update, as in /api/x/analytics.
  route('get', '/api/x/cost', async (req, db) => {
    const status = String(req.query.status || 'done').toLowerCase();
    if (status !== 'all' && !STATUSES.includes(status)) throw bad(`status must be all or one of: ${STATUSES.join(', ')}`);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 500);
    const r = await db.request()
      .input('status', sql.NVarChar(20), status === 'all' ? null : status)
      .input('since',  sql.VarChar(10),  date(req.query.since))
      .input('limit',  sql.Int,          limit)
      .query(`
      WITH tasks AS (
        SELECT id, title, status_id, agent, updated_at FROM dbo.Tasks
        UNION ALL
        SELECT id, title, status_id, agent, updated_at FROM (
          SELECT a.*, ROW_NUMBER() OVER (PARTITION BY a.id ORDER BY a.archived_at DESC) AS rn
          FROM dbo.TasksArchive a
          WHERE a.archived_reason <> 'deleted' AND NOT EXISTS (SELECT 1 FROM dbo.Tasks t WHERE t.id = a.id)
        ) a WHERE a.rn = 1
      ), runs AS (
        SELECT task_id, COUNT(*) AS runs, SUM(IIF(cost_usd IS NULL, 0, 1)) AS runs_with_cost,
               ${COST_SUMS}
        FROM chat.AgentRuns WHERE task_id IS NOT NULL GROUP BY task_id
      )
      SELECT x.id AS task_id, x.title, s.name AS status, x.agent, x.updated_at AS finished_at,
             runs.runs, runs.runs_with_cost, ${COST_COLS.map(c => 'runs.' + c).join(', ')}
      INTO #c
      FROM tasks x
      JOIN runs ON runs.task_id = x.id
      JOIN dbo._Status s ON s.id = x.status_id
      WHERE (@status IS NULL OR s.name = @status)
        AND (@since IS NULL OR x.updated_at >= CAST(@since AS DATE));

      SELECT TOP (@limit) * FROM #c ORDER BY finished_at DESC;

      SELECT COUNT(*) AS tasks,
             SUM(IIF(runs_with_cost > 0, 1, 0)) AS tasks_with_cost,
             SUM(runs) AS runs,
             CAST(ISNULL(SUM(cost_usd), 0) AS DECIMAL(12,4)) AS cost_usd,
             CAST(AVG(IIF(runs_with_cost > 0, cost_usd, NULL)) AS DECIMAL(12,4)) AS avg_cost_usd_per_task
      FROM #c;

      DROP TABLE #c;`);
    const [tasks, [summary]] = r.recordsets;
    return { status, since: req.query.since || null, limit, summary, tasks };
  });

  // ── Analytics ──────────────────────────────────────────────────────────────
  route('get', '/api/x/analytics', async (req, db) => {
    const r = await db.request().query(`
      SELECT id, status_id, agent, created_at, updated_at INTO #all FROM (
        SELECT id, status_id, agent, created_at, updated_at FROM dbo.Tasks
        UNION ALL
        SELECT id, status_id, agent, created_at, updated_at FROM dbo.TasksArchive a
        WHERE a.archived_reason <> 'deleted' AND NOT EXISTS (SELECT 1 FROM dbo.Tasks t WHERE t.id = a.id)
      ) u;

      -- last 8 weeks (week starts Sunday)
      WITH n AS (SELECT v.n FROM (VALUES (7),(6),(5),(4),(3),(2),(1),(0)) v(n)),
      w AS (SELECT DATEADD(DAY, -7 * n.n - (DATEDIFF(DAY, '19000107', CAST(SYSUTCDATETIME() AS DATE)) % 7),
                           CAST(SYSUTCDATETIME() AS DATE)) AS start FROM n)
      SELECT CONVERT(CHAR(10), w.start, 23) AS week,
             (SELECT COUNT(*) FROM #all a WHERE a.created_at >= w.start AND a.created_at < DATEADD(DAY, 7, w.start)) AS created,
             (SELECT COUNT(*) FROM #all a WHERE a.status_id = 4
                AND a.updated_at >= w.start AND a.updated_at < DATEADD(DAY, 7, w.start)) AS done
      FROM w ORDER BY w.start;

      SELECT agent,
             SUM(IIF(status_id = 4, 1, 0)) AS done,
             SUM(IIF(status_id IN (1,2,3), 1, 0)) AS active,
             CAST(AVG(IIF(status_id = 4, DATEDIFF(HOUR, created_at, updated_at) / 24.0, NULL)) AS DECIMAL(9,1)) AS avg_days_to_done
      FROM #all GROUP BY agent ORDER BY agent;

      SELECT agent, COUNT(*) AS runs,
             SUM(CAST(ISNULL(input_tokens, 0) + ISNULL(output_tokens, 0) AS BIGINT)) AS tokens,
             CAST(AVG(duration_ms / 1000.0) AS DECIMAL(9,1)) AS avg_seconds,
             SUM(IIF(verdict = 'down', 1, 0)) AS thumbs_down,
             SUM(CAST(ISNULL(cache_read_tokens, 0) + ISNULL(cache_write_tokens, 0) AS BIGINT)) AS cache_tokens,
             CAST(SUM(cost_usd) AS DECIMAL(12,4)) AS cost_usd
      FROM chat.AgentRuns GROUP BY agent ORDER BY agent;

      SELECT COUNT(*) AS reviewer_send_backs FROM chat.Handoffs
      WHERE from_agent = 'ha-reviewer' AND to_agent = 'ha-developer';

      -- Cost per finished (done) task: runs tagged with task_id that carry a
      -- cost. Per agent = what that agent's runs spent on the done tasks it
      -- worked on; overall = all agents together per done task.
      SELECT DISTINCT id INTO #done FROM #all WHERE status_id = 4;
      SELECT r.agent, COUNT(DISTINCT r.task_id) AS finished_tasks, COUNT(*) AS runs,
             CAST(SUM(r.cost_usd) AS DECIMAL(12,4)) AS cost_usd,
             CAST(SUM(r.cost_usd) / COUNT(DISTINCT r.task_id) AS DECIMAL(12,4)) AS cost_usd_per_task
      FROM chat.AgentRuns r JOIN #done d ON d.id = r.task_id
      WHERE r.cost_usd IS NOT NULL
      GROUP BY r.agent ORDER BY r.agent;

      SELECT COUNT(DISTINCT r.task_id) AS finished_tasks, COUNT(*) AS runs,
             CAST(ISNULL(SUM(r.cost_usd), 0) AS DECIMAL(12,4)) AS cost_usd,
             CAST(SUM(r.cost_usd) / NULLIF(COUNT(DISTINCT r.task_id), 0) AS DECIMAL(12,4)) AS cost_usd_per_task
      FROM chat.AgentRuns r JOIN #done d ON d.id = r.task_id
      WHERE r.cost_usd IS NOT NULL;

      DROP TABLE #done;
      DROP TABLE #all;`);
    const [weeks, agents, runs, handoffs, finishedByAgent, [finished]] = r.recordsets;
    return {
      weeks, agents, runs, ...handoffs[0],
      cost_per_finished_task: { ...finished, by_agent: finishedByAgent },
    };
  });

  runRecurrence();
  setInterval(runRecurrence, RECURRENCE_MS);
}

module.exports = { register, likePattern };
