'use strict';
// Run: node --test tools/task-gitea.test.js
const test   = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { validSignature, plan } = require('./task-gitea');

test('accepts only a correct HMAC', () => {
  const body = Buffer.from('{"a":1}');
  const sig  = crypto.createHmac('sha256', 's').update(body).digest('hex');
  assert.equal(validSignature('s', body, sig), true);
  assert.equal(validSignature('other', body, sig), false);
  assert.equal(validSignature('s', Buffer.from('{"a":2}'), sig), false);
  assert.equal(validSignature('s', body, ''), false);
  assert.equal(validSignature('s', undefined, sig), false);
});

test('maps issue events to task steps', () => {
  const open = { status: 'open', archived: false };
  const done = { status: 'done', archived: false };
  assert.equal(plan('opened', undefined), 'create');
  assert.equal(plan('opened', open), null);              // redelivery
  assert.equal(plan('closed', undefined), null);
  assert.equal(plan('closed', open), 'done');
  assert.equal(plan('closed', done), null);              // echo of our own close
  assert.equal(plan('reopened', done), 'open');
  assert.equal(plan('reopened', { status: 'done', archived: true }), 'restore');
  assert.equal(plan('edited', open), null);
});
