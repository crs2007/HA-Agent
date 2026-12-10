'use strict';

// Run with: node --test  (no extra deps — uses the built-in node:test runner)
const test = require('node:test');
const assert = require('node:assert');
const {
  parseHandoff, checkHandoff, parseRisk, reviewTierForRisk, tierForRosterModel,
  parseTaskId, normalizeTaskId, taskIdForHop,
} = require('./handoff');

test('parseHandoff: arrow form', () => {
  assert.deepStrictEqual(
    parseHandoff('Done.\nHANDOFF → ha-developer: implement the fix'),
    { to: 'ha-developer', task: 'implement the fix' });
});

test('parseHandoff: bracket + colon form, no arrow', () => {
  assert.deepStrictEqual(
    parseHandoff('HANDOFF [ha-reviewer]: review PR #42'),
    { to: 'ha-reviewer', task: 'review PR #42' });
});

test('parseHandoff: takes the LAST directive', () => {
  const text = 'HANDOFF → ha-reviver: scan\nmore text\nHANDOFF → ha-developer: fix it';
  assert.deepStrictEqual(parseHandoff(text), { to: 'ha-developer', task: 'fix it' });
});

test('parseHandoff: unknown agent is not a handoff', () => {
  assert.strictEqual(parseHandoff('HANDOFF → ha-bogus: do x'), null);
});

test('parseHandoff: plain text returns null', () => {
  assert.strictEqual(parseHandoff('Just a normal answer with no directive.'), null);
});

test('checkHandoff: first hop is allowed', () => {
  assert.strictEqual(checkHandoff(['ha-reviver'], 'ha-developer').ok, true);
});

test('checkHandoff: self-handoff is a loop', () => {
  const r = checkHandoff(['ha-developer'], 'ha-developer');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.looped, true);
});

test('checkHandoff: one Dev↔Reviewer round-trip is allowed (PR pipeline)', () => {
  // reviver → dev → reviewer → dev, now dev → reviewer again: edge dev→reviewer
  // has occurred once → still allowed.
  const chain = ['ha-reviver', 'ha-developer', 'ha-reviewer', 'ha-developer'];
  assert.strictEqual(checkHandoff(chain, 'ha-reviewer').ok, true);
});

test('checkHandoff: repeated ping-pong edge is blocked as a loop', () => {
  // dev→reviewer twice already; the third is a stuck loop.
  const chain = ['ha-developer', 'ha-reviewer', 'ha-developer', 'ha-reviewer', 'ha-developer'];
  const r = checkHandoff(chain, 'ha-reviewer');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.looped, true);
  assert.match(r.reason, /ping-pong/);
});

test('checkHandoff: depth cap stops a runaway chain', () => {
  const chain = ['a', 'b', 'c', 'd', 'e', 'f']; // length 6 == cap
  const r = checkHandoff(chain, 'ha-developer');
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /depth/);
});

test('risk tag after the colon still parses as a handoff', () => {
  const h = parseHandoff('HANDOFF → ha-reviewer: [risk:medium] review automation X');
  assert.strictEqual(h.to, 'ha-reviewer');
  assert.strictEqual(parseRisk(h.task), 'medium');
});

test('parseRisk: missing or unknown tag is high (safe default)', () => {
  assert.strictEqual(parseRisk('review the boiler automation'), 'high');
  assert.strictEqual(parseRisk('[risk:extreme] x'), 'high');
  assert.strictEqual(parseRisk('[ Risk : LOW ] docs only'), 'low');
});

test('reviewTierForRisk: low skips, medium sonnet tier, high opus tier', () => {
  assert.strictEqual(reviewTierForRisk('low'), null);
  assert.strictEqual(reviewTierForRisk('medium'), 'balanced');
  assert.strictEqual(reviewTierForRisk('high'), 'high');
});

test('tierForRosterModel maps config.yaml labels', () => {
  assert.strictEqual(tierForRosterModel('opus'), 'high');
  assert.strictEqual(tierForRosterModel('haiku'), 'fast');
  assert.strictEqual(tierForRosterModel('sonnet'), 'balanced');
  assert.strictEqual(tierForRosterModel(undefined), 'balanced');
});

test('parseTaskId: first board ID, whole word only', () => {
  assert.strictEqual(parseTaskId('Work T364, then T366'), 'T364');
  assert.strictEqual(parseTaskId('see T3640x'), null);
  assert.strictEqual(parseTaskId('PR #42, no task'), null);
  assert.strictEqual(parseTaskId(undefined), null);
});

test('normalizeTaskId: accepts well-formed IDs only', () => {
  assert.strictEqual(normalizeTaskId(' t364 '), 'T364');
  assert.strictEqual(normalizeTaskId('T12'), null);
  assert.strictEqual(normalizeTaskId('T364; DROP'), null);
  assert.strictEqual(normalizeTaskId(''), null);
});

test('taskIdForHop: hop prompt wins, else the chain task', () => {
  assert.strictEqual(taskIdForHop('[risk:medium] review the fix', 'T364'), 'T364');
  assert.strictEqual(taskIdForHop('review T366', 'T364'), 'T366');
  assert.strictEqual(taskIdForHop('no id', null), null);
});
