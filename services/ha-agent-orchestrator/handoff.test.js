'use strict';

// Run with: node --test  (no extra deps — uses the built-in node:test runner)
const test = require('node:test');
const assert = require('node:assert');
const { parseHandoff, checkHandoff } = require('./handoff');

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
