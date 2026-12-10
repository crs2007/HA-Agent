'use strict';

// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const { turnCost } = require('./claude-cli');

test('turnCost: cumulative session totals become per-turn costs', () => {
  assert.deepStrictEqual(turnCost(0, 0.5), { cost: 0.5, total: 0.5 });
  assert.deepStrictEqual(turnCost(0.5, 0.75), { cost: 0.25, total: 0.75 });
});

test('turnCost: a reset session reports its new total as the turn cost', () => {
  assert.deepStrictEqual(turnCost(0.75, 0.2), { cost: 0.2, total: 0.2 });
});

test('turnCost: a zeroed (crashed) total is unknown, keeps the old total', () => {
  assert.deepStrictEqual(turnCost(0.75, 0), { cost: null, total: 0.75 });
  assert.deepStrictEqual(turnCost(0.75, NaN), { cost: null, total: 0.75 });
});
