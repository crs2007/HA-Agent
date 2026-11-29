'use strict';
// Run: node --test tools/task-notifier.test.js
const test   = require('node:test');
const assert = require('node:assert');
const { buildMessage, eventLine } = require('./task-notifier');

const row = o => ({ task_id: 'T001', title: 'x', severity: 'high', action: 'UPDATE', field_name: null, new_value: null, ...o });

test('notifies on urgent insert, plan ready, urgent done', () => {
  assert.equal(eventLine(row({ action: 'INSERT' })), 'New high: T001 x');
  assert.equal(eventLine(row({ field_name: 'status', new_value: 'planned', severity: 'low' })), 'Plan ready: T001 x');
  assert.equal(eventLine(row({ field_name: 'status', new_value: 'done', severity: 'critical' })), 'Done (critical): T001 x');
});

test('stays quiet on everything else', () => {
  assert.equal(buildMessage([
    row({ action: 'INSERT', severity: 'medium' }),
    row({ field_name: 'status', new_value: 'done', severity: 'low' }),
    row({ field_name: 'notes', new_value: 'planned' }),
    row({ action: 'ARCHIVE' }),
  ]), null);
});

test('batches and caps a burst', () => {
  const m = buildMessage(Array.from({ length: 12 }, (_, i) => row({ action: 'INSERT', task_id: `T${100 + i}` })));
  assert.equal(m.title, 'Task board: 12 updates');
  assert.equal(m.message.split('\n').length, 9);
  assert.match(m.message, /and 4 more$/);
});
