'use strict';

/**
 * handoff.js — parse agent-to-agent handoff directives and detect loops.
 *
 * Agents signal a handoff with the CLAUDE.md convention, emitted as the last line
 * of their reply:
 *     HANDOFF → ha-developer: implement the fix for the offline sensor
 * The orchestrator parses that, appends it to the conversation's in-memory handoff
 * chain, and (when auto-chaining is on) continues by running the target agent on
 * the task text. Loop detection runs whether or not auto-chaining is enabled, so a
 * would-be loop is still recorded and surfaced to Sharon.
 *
 * Why not "agent already in the chain = loop"? The PR pipeline legitimately
 * ping-pongs Developer ↔ Reviewer (changes-requested → re-review). So a loop is
 * the *unproductive* repetition, not any revisit:
 *   - self-handoff (A → A),
 *   - the same directed edge (from → to) repeated too many times (stuck bouncing),
 *   - the chain exceeding a hard depth cap (runaway / divergent fan-out).
 */

// Roster the orchestrator will route to. Mirrors config.yaml custom_agents; an
// unknown target is treated as prose, not a handoff (no silent misroute).
const KNOWN_AGENTS = [
  'ha-developer', 'ha-reviewer', 'ha-reviver',
  'ha-dashboard-designer', 'ha-task-manager',
];

// Hard stop on chain length even if no exact cycle is seen (guards slow loops).
const MAX_HANDOFF_DEPTH = 6;
// How many times the SAME from→to edge may occur before it's a ping-pong loop.
// 2 allows one full round-trip (e.g. Dev→Reviewer→Dev→Reviewer) then stops.
const MAX_EDGE_REPEAT = 2;

// "HANDOFF → ha-developer: do the thing". Arrow is optional and may be →, ->, or
// nothing; the separator before the task may be :, -, or –. Case-insensitive.
const HANDOFF_RE = /HANDOFF\s*(?:→|->)?\s*\[?\s*(ha-[a-z0-9-]+?)\s*\]?\s*[:\-–]\s*(.+)/i;

/**
 * Extract the operative handoff from an agent's reply, or null if there is none.
 * Scans bottom-up: the final directive wins if the model mentions several.
 */
function parseHandoff(text) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(HANDOFF_RE);
    if (!m) continue;
    const to = m[1].toLowerCase();
    if (!KNOWN_AGENTS.includes(to)) return null; // unknown target → not a handoff
    const task = m[2].trim();
    if (!task) return null;
    return { to, task };
  }
  return null;
}

/**
 * Decide whether handing off to `to` may proceed, given the chain so far.
 *
 * @param {string[]} chain ordered agents already in the thread, oldest→newest;
 *                         the last element is the agent handing off now (`from`).
 * @param {string}   to    proposed next agent.
 * @returns {{ ok:boolean, looped:boolean, depth:number, reason:string }}
 */
function checkHandoff(chain, to) {
  const from = chain.length ? chain[chain.length - 1] : null;
  const depth = chain.length;

  if (to === from) {
    return loop(depth, `self-handoff: ${to} handed off to itself`);
  }
  if (depth >= MAX_HANDOFF_DEPTH) {
    return loop(depth, `handoff depth ${depth} reached the cap of ${MAX_HANDOFF_DEPTH} — stopping`);
  }
  // Count prior occurrences of the exact adjacent edge from→to in the chain.
  let edge = 0;
  for (let i = 0; i + 1 < chain.length; i++) {
    if (chain[i] === from && chain[i + 1] === to) edge++;
  }
  if (edge >= MAX_EDGE_REPEAT) {
    return loop(depth,
      `ping-pong loop: ${from} → ${to} already happened ${edge}× (chain: ${chain.join(' → ')})`);
  }
  return { ok: true, looped: false, depth, reason: '' };
}

function loop(depth, reason) {
  return { ok: false, looped: true, depth, reason };
}

// Risk-tiered review (_bmad/bmm/checklists/review-risk-tiers.md). The tag goes
// AFTER the colon so HANDOFF_RE (and the Stop hook's regex) still match:
//   HANDOFF → ha-reviewer: [risk:medium] review automation X
const RISK_RE = /\[\s*risk\s*:\s*(low|medium|high)\s*\]/i;

/** 'low' | 'medium' | 'high' — a missing/unknown tag is treated as 'high' (safe default). */
function parseRisk(task) {
  const m = String(task || '').match(RISK_RE);
  return m ? m[1].toLowerCase() : 'high';
}

/**
 * Model tier for a reviewer run at the given risk: 'high' (opus), 'balanced'
 * (sonnet), or null = no reviewer run (low risk: producer self-check only).
 */
function reviewTierForRisk(risk) {
  if (risk === 'low') return null;
  if (risk === 'medium') return 'balanced';
  return 'high';
}

/** Roster model label (config.yaml: opus|sonnet|haiku) → provider tier name. */
function tierForRosterModel(label) {
  const l = String(label || '').toLowerCase();
  if (l.includes('opus')) return 'high';
  if (l.includes('haiku')) return 'fast';
  return 'balanced';
}

// Board task a run works on (chat.AgentRuns.task_id → cost per finished task).
// Board IDs are T + 3-5 digits (VARCHAR(8)); \b keeps T3640 from matching T364.
const TASK_ID_RE = /\bT\d{3,5}\b/;

/** First board task ID mentioned in the text (e.g. 'T364'), or null. */
function parseTaskId(text) {
  const m = String(text || '').match(TASK_ID_RE);
  return m ? m[0] : null;
}

/** An explicitly supplied task ID (e.g. ?task=t364) if well formed, else null. */
function normalizeTaskId(v) {
  const s = String(v || '').trim().toUpperCase();
  return /^T\d{3,5}$/.test(s) ? s : null;
}

/**
 * Task ID to record for one hop of a chain: the hop's own prompt wins (a
 * handoff may move to a different task); otherwise the chain's task, so a
 * reviewer hop whose handoff text omits the ID is still costed to the task.
 */
function taskIdForHop(hopPrompt, chainTaskId) {
  return parseTaskId(hopPrompt) || chainTaskId || null;
}

module.exports = {
  parseHandoff, checkHandoff, parseRisk, reviewTierForRisk, tierForRosterModel,
  parseTaskId, normalizeTaskId, taskIdForHop,
  KNOWN_AGENTS, MAX_HANDOFF_DEPTH, MAX_EDGE_REPEAT, HANDOFF_RE, RISK_RE, TASK_ID_RE,
};
