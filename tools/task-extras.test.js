'use strict';
// Run: node --test tools/task-extras.test.js
// Exercises the cost routes against a stub pool (no database): input
// validation, parameters passed to SQL, and the response shape.
const test   = require('node:test');
const assert = require('node:assert');
const { register } = require('./task-extras');

// Minimal stand-in for the mssql module: types are only passed through.
const sql = new Proxy({ MAX: -1 }, { get: (t, k) => (k in t ? t[k] : () => k) });

function setup(recordsets) {
  const calls = [];
  const pool = {
    request() {
      const inputs = {};
      const r = {
        input(name, type, value) { inputs[name] = value; return r; },
        execute: async () => ({ recordset: [], recordsets: [] }),   // recurrence runner
        query: async text => { calls.push({ text, inputs }); return { recordsets, recordset: recordsets[0] }; },
      };
      return r;
    },
  };
  const routes = {};
  const app = new Proxy({}, { get: (_, method) => (path, h) => { routes[`${method} ${path}`] = h; } });
  const realSetInterval = global.setInterval;
  global.setInterval = () => 0;
  try { register(app, async () => pool, sql); } finally { global.setInterval = realSetInterval; }

  const call = (key, params = {}, query = {}) => new Promise(resolve => {
    let status = 200;
    routes[key]({ params, query }, {
      status(c) { status = c; return this; },
      json(body) { resolve({ status, body }); },
      sendStatus(c) { resolve({ status: c }); },
    });
  });
  return { call, calls };
}

test('cost/:id rejects a malformed task ID', async () => {
  const { call, calls } = setup([]);
  const r = await call('get /api/x/cost/:id', { id: 'X1; --' });
  assert.equal(r.status, 400);
  assert.equal(calls.length, 0);
});

test('cost/:id matches by task_id with a prompt fallback for untagged runs', async () => {
  const total  = { runs: 3, runs_by_task_id: 2, runs_by_prompt: 1, runs_with_cost: 2, cost_usd: 1.25 };
  const agents = [{ agent: 'ha-developer', runs: 3, cost_usd: 1.25 }];
  const { call, calls } = setup([[total], agents]);
  const r = await call('get /api/x/cost/:id', { id: 'T364' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { task_id: 'T364', ...total, agents });
  assert.equal(calls[0].inputs.id, 'T364');
  assert.match(calls[0].text, /task_id = @id\s+OR \(task_id IS NULL AND/);
  assert.match(calls[0].text, /CAST\(SUM\(cost_usd\) AS DECIMAL\(12,4\)\) AS cost_usd/);
});

test('cost rollup defaults to done tasks and validates its filters', async () => {
  const summary = { tasks: 1, tasks_with_cost: 1, runs: 2, cost_usd: 0.5, avg_cost_usd_per_task: 0.5 };
  const tasks   = [{ task_id: 'T366', status: 'done', cost_usd: 0.5 }];
  const { call, calls } = setup([tasks, [summary]]);

  const r = await call('get /api/x/cost', {}, {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'done', since: null, limit: 100, summary, tasks });
  assert.deepEqual(calls[0].inputs, { status: 'done', since: null, limit: 100 });
  // No duplicate task_id column in SELECT ... INTO #c (runs.* would add one).
  assert.doesNotMatch(calls[0].text, /runs\.\*/);

  const all = await call('get /api/x/cost', {}, { status: 'all', since: '2026-12-01', limit: '9999' });
  assert.equal(all.status, 200);
  assert.deepEqual(calls[1].inputs, { status: null, since: '2026-12-01', limit: 500 });

  assert.equal((await call('get /api/x/cost', {}, { status: 'nope' })).status, 400);
  assert.equal((await call('get /api/x/cost', {}, { since: '12/01/2026' })).status, 400);
  assert.equal(calls.length, 2);
});

test('analytics reports cost per finished task, overall and per agent', async () => {
  const finished = { finished_tasks: 2, runs: 5, cost_usd: 3, cost_usd_per_task: 1.5 };
  const byAgent  = [{ agent: 'ha-developer', finished_tasks: 2, runs: 4, cost_usd: 2.5, cost_usd_per_task: 1.25 }];
  const { call } = setup([[], [], [], [{ reviewer_send_backs: 1 }], byAgent, [finished]]);
  const r = await call('get /api/x/analytics');
  assert.equal(r.status, 200);
  assert.equal(r.body.reviewer_send_backs, 1);
  assert.deepEqual(r.body.cost_per_finished_task, { ...finished, by_agent: byAgent });
});
