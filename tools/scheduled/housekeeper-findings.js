#!/usr/bin/env node
'use strict';

/**
 * housekeeper-findings.js — Deterministic findings collector for the weekly
 * "Housekeeper -> Tix board" sweep.
 *
 * HA-Housekeeper exposes its findings only through the admin websocket command
 * `ha_housekeeper/inventory` (the counter sensors hold totals, not the list), and
 * ha-mcp has no generic websocket tool. This script fetches the last scan
 * snapshot, drops findings Sharon already silenced (ignored / kept on purpose /
 * snoozed), and groups the rest by ROOT CAUSE so the agent opens one board task
 * per cause instead of one per referencing object.
 *
 * Holds no judgment: it gathers facts and prints JSON. Severity mapping, board
 * dedup and task creation are the agent's job.
 *
 * READ-ONLY. Only the allowlisted websocket commands below are ever sent. It must
 * never call plan_*, ignore, mark_* or *_set commands.
 *
 * Usage:
 *   node tools/scheduled/housekeeper-findings.js            # compact JSON
 *   node tools/scheduled/housekeeper-findings.js --pretty   # indented
 *   node tools/scheduled/housekeeper-findings.js --scan     # run a fresh scan first
 *   node tools/scheduled/housekeeper-findings.js --raw      # dump raw snapshot (debug)
 *
 * Config: HASS_TOKEN from env, else tools/scheduled/.env, else repo .env.
 * Exit 1 = auth failure / integration missing / empty snapshot (fail-fast).
 */

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PRETTY = process.argv.includes('--pretty');
const FRESH_SCAN = process.argv.includes('--scan');
const RAW = process.argv.includes('--raw');
const HA_URL = process.env.HA_WS_URL || 'ws://homeassistant.local:8123/api/websocket';
const TIMEOUT_MS = 90000; // a fresh scan can take a while

// Defense in depth: nothing outside this list can ever be sent.
const ALLOWED_COMMANDS = new Set(['ha_housekeeper/inventory', 'ha_housekeeper/scan', 'ha_housekeeper/status']);

function loadEnv() {
  const cfg = {};
  for (const file of [path.join(__dirname, '.env'), path.join(__dirname, '..', '..', '.env')]) {
    if (!fs.existsSync(file)) continue;
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      if (!(key in cfg)) cfg[key] = val;
    }
  }
  return { ...cfg, ...process.env };
}

function fail(msg) {
  console.error(`housekeeper-findings: ${msg}`);
  process.exit(1);
}

function wsCall(token, type, extra = {}) {
  if (!ALLOWED_COMMANDS.has(type)) fail(`refusing non-allowlisted command "${type}"`);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(HA_URL);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error(`timeout after ${TIMEOUT_MS}ms`)); }, TIMEOUT_MS);
    const done = (fn, v) => { clearTimeout(timer); ws.close(); fn(v); };
    ws.on('error', (e) => done(reject, e));
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      if (msg.type === 'auth_required') return ws.send(JSON.stringify({ type: 'auth', access_token: token }));
      if (msg.type === 'auth_invalid') return done(reject, new Error('HA auth failed (invalid HASS_TOKEN)'));
      if (msg.type === 'auth_ok') return ws.send(JSON.stringify({ id: 1, type, ...extra }));
      if (msg.type === 'result' && msg.id === 1) {
        if (msg.success) done(resolve, msg.result);
        else done(reject, new Error(`${type}: ${msg.error?.code || 'error'} ${msg.error?.message || ''}`.trim()));
      }
    });
  });
}

const str = (v) => (v == null ? '' : String(v));

// Snapshot schema (Housekeeper 1.6): each finding has rule_id ("automation.missing_entity"),
// classification (broken_reference | unused | problem | ...), object_id (the object that HAS the
// issue), optional affected_object (the missing thing a broken reference points at) and
// evidence[] (with .location = path inside the object's config).
function isIgnored(f) {
  return f.ignored === true || f.ignore_info != null || f.ignored_by != null;
}

function main(snapshot) {
  const all = Array.isArray(snapshot?.findings) ? snapshot.findings : null;
  if (!all || all.length === 0) fail('snapshot has no findings (empty scan, or integration not scanned yet). Run with --scan.');

  const active = all.filter((f) => !isIgnored(f));
  const countsByClassification = {};
  const countsByRule = {};
  const groups = new Map();

  for (const f of active) {
    const cls = str(f.classification || 'unknown');
    const rule = str(f.rule_id || 'unknown');
    countsByClassification[cls] = (countsByClassification[cls] || 0) + 1;
    countsByRule[rule] = (countsByRule[rule] || 0) + 1;

    // Broken refs share a root cause when they point at the same missing thing; every
    // other class is one group per object.
    const rootId = cls === 'broken_reference' && f.affected_object ? str(f.affected_object) : str(f.object_id);
    const dedupKey = `hk:${cls}:${rootId}`;
    let g = groups.get(dedupKey);
    if (!g) {
      g = { dedup_key: dedupKey, classification: cls, root_id: rootId, rules: [], impact: f.impact || null, affected: [] };
      groups.set(dedupKey, g);
    }
    if (!g.rules.includes(rule)) g.rules.push(rule);
    const locations = (f.evidence || []).map((e) => e.location).filter(Boolean);
    const days = (f.evidence || []).map((e) => e.days).find((d) => d != null);
    const entry = { object_id: f.object_id ?? null, rule, locations, days: days ?? null };
    // The snapshot repeats a finding once per reference site; collapse identical rows.
    const sig = JSON.stringify(entry);
    if (!g.affected.some((x) => JSON.stringify(x) === sig)) g.affected.push(entry);
  }

  const out = {
    scanned_at: snapshot.meta?.scanned_at || null,
    preliminary: snapshot.meta?.preliminary ?? null,
    unchecked_sources: snapshot.meta?.unchecked || [],
    total_findings: all.length,
    ignored_excluded: all.length - active.length,
    counts_by_classification: countsByClassification,
    counts_by_rule: countsByRule,
    group_count: groups.size,
    groups: [...groups.values()].sort((a, b) => b.affected.length - a.affected.length),
  };
  console.log(JSON.stringify(out, null, PRETTY ? 2 : 0));
}

(async () => {
  const token = loadEnv().HASS_TOKEN;
  if (!token) fail('HASS_TOKEN not set (env, tools/scheduled/.env or repo .env).');
  try {
    if (FRESH_SCAN) await wsCall(token, 'ha_housekeeper/scan');
    const snapshot = await wsCall(token, 'ha_housekeeper/inventory');
    if (RAW) { console.log(JSON.stringify(snapshot, null, 2)); return; }
    main(snapshot?.snapshot || snapshot);
  } catch (e) {
    fail(e.message);
  }
})();
