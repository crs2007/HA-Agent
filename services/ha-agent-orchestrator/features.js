'use strict';

/**
 * features.js — on/off switches for orchestrator features, set from the board's
 * Settings screen (:3001/settings → POST :3002/api/features/:key).
 *
 * Each switch maps to the env flag the feature already reads, so .env stays the
 * default and data/features.json (gitignored) holds the overrides made in the UI.
 * apply() runs at startup, before server.js reads any flag; set() updates the
 * file and process.env together. Features read their flag at call time, so a
 * switch takes effect without a restart (the free runner is started/stopped by
 * server.js).
 */

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'data', 'features.json');

// key → env flag, how "on" is written, and the UI text.
const FEATURES = {
  free_runner: {
    env: 'FREE_RUNNER', on: '1', off: '0', defaultOn: false,
    label: 'Free-model task runner',
    description: 'Works eligible board tasks read-only with OpenRouter :free models ($0) on a timer and posts proposals for review.',
    settings: { interval_min: { env: 'FREE_RUNNER_INTERVAL_MIN', label: 'Interval (minutes)', min: 5, max: 240, default: 15 } },
  },
  warm_pool: {
    env: 'CLAUDE_CODE_WARM', on: '1', off: '0', defaultOn: false,
    label: 'Claude Code warm pool',
    description: 'Reuses a running Claude Code process (and its MCP connections) across runs. Faster starts; idle processes recycle after ~2 min.',
  },
  telemetry: {
    env: 'ORCH_TELEMETRY', on: '1', off: '0', defaultOn: true,
    label: 'Run telemetry',
    description: 'Records tool calls and MCP server spawns in the database for the console and cost reports.',
  },
};

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

function save(o) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(o, null, 2));
}

const isOn = key => {
  const f = FEATURES[key];
  const v = process.env[f.env];
  return v == null || v === '' ? f.defaultOn : v === f.on;
};

// Copy saved overrides into process.env (call once, before anything reads flags).
function apply() {
  const saved = load();
  for (const [key, s] of Object.entries(saved)) {
    const f = FEATURES[key];
    if (!f) continue;
    if (typeof s.enabled === 'boolean') process.env[f.env] = s.enabled ? f.on : f.off;
    for (const [sk, def] of Object.entries(f.settings || {}))
      if (s[sk] != null) process.env[def.env] = String(s[sk]);
  }
}

function list() {
  return Object.entries(FEATURES).map(([key, f]) => ({
    key, label: f.label, description: f.description, enabled: isOn(key),
    settings: Object.entries(f.settings || {}).map(([sk, d]) => ({
      key: sk, label: d.label, min: d.min, max: d.max,
      value: Number(process.env[d.env]) || d.default,
    })),
  }));
}

// body: { enabled?: boolean, settings?: { interval_min?: number } }
function set(key, body) {
  const f = FEATURES[key];
  if (!f) throw Object.assign(new Error(`unknown feature: ${key}`), { status: 404 });
  const saved = load();
  const s = saved[key] || {};
  if (body.enabled != null) {
    if (typeof body.enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { status: 400 });
    s.enabled = body.enabled;
    process.env[f.env] = body.enabled ? f.on : f.off;
  }
  for (const [sk, v] of Object.entries(body.settings || {})) {
    const d = (f.settings || {})[sk];
    if (!d) throw Object.assign(new Error(`unknown setting: ${sk}`), { status: 400 });
    const n = Number(v);
    if (!Number.isInteger(n) || n < d.min || n > d.max)
      throw Object.assign(new Error(`${sk} must be a whole number ${d.min}-${d.max}`), { status: 400 });
    s[sk] = n;
    process.env[d.env] = String(n);
  }
  saved[key] = s;
  save(saved);
  return list().find(x => x.key === key);
}

module.exports = { apply, list, set, isOn, FEATURES };
