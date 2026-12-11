'use strict';

/**
 * openrouter-models.js — the FREE OpenRouter model catalog and a selector that
 * picks the best free model for a board task from the task and model properties.
 *
 *   isFreeModel(id)          → true only for a `:free` id priced at $0 in the live catalog
 *   freeModels()             → [{ id, name, context, tools, reasoning, vision, sizeB, … }]
 *   profileForTask(task)     → 'code' | 'long-code' | 'reasoning' | 'vision' | 'fast'
 *   selectModels(task, cfg)  → { profile, models:[id…], ranked:[{id,score,why}] }
 *   recordOutcome(id, kind)  → local success/failure stats that feed the ranking
 *   keyStatus()              → today's free-request counter from GET /api/v1/key
 *
 * Catalog: GET https://openrouter.ai/api/v1/models (cached 6 h). A model counts
 * as free only if its id ends in `:free` AND pricing.prompt, pricing.completion
 * and pricing.request are all "0" — both checks, so neither alone can leak a
 * paid model through.
 */

const fs = require('fs');
const path = require('path');

const BASE = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';
const CACHE_MS = 6 * 60 * 60 * 1000;
const STATS_FILE = path.join(__dirname, 'data', 'free-model-stats.json');

let cache = { at: 0, models: [] };

const isZero = v => v === undefined || v === null || Number(v) === 0;

function normalize(m) {
  const params = m.supported_parameters || [];
  const mods = (m.architecture && m.architecture.input_modalities) || [];
  const size = String(m.id + ' ' + (m.name || '')).toLowerCase().match(/(\d+(?:\.\d+)?)b\b/);
  return {
    id: m.id,
    name: m.name || m.id,
    context: m.context_length || m.top_provider?.context_length || 0,
    maxOut: m.top_provider?.max_completion_tokens || null,
    tools: params.includes('tools'),
    reasoning: params.includes('reasoning') || params.includes('include_reasoning'),
    vision: mods.includes('image'),
    sizeB: size ? Number(size[1]) : null,
    expires: m.expiration_date || null,
    description: (m.description || '').slice(0, 400),
  };
}

async function fetchJson(url) {
  const headers = process.env.OPENROUTER_API_KEY ? { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } : {};
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

async function freeModels({ refresh = false } = {}) {
  if (!refresh && cache.models.length && Date.now() - cache.at < CACHE_MS) return cache.models;
  const j = await fetchJson(`${BASE}/models`);
  const today = new Date().toISOString().slice(0, 10);
  const models = (j.data || [])
    .filter(m => /:free$/.test(m.id)
      && m.pricing && isZero(m.pricing.prompt) && isZero(m.pricing.completion) && isZero(m.pricing.request))
    .filter(m => !m.expiration_date || m.expiration_date > today)
    .map(normalize);
  cache = { at: Date.now(), models };
  return models;
}

async function isFreeModel(id) {
  if (!/:free$/.test(id || '')) return false;
  const models = await freeModels();
  return models.some(m => m.id === id);
}

// ── Task → profile ───────────────────────────────────────────────────────────
const RX = {
  vision: /\b(camera|snapshot|screenshot|image|photo|picture)\b/i,
  dashboard: /\b(dashboard|lovelace|card|mushroom|view)\b/i,
  code: /\b(automation|script|yaml|template|jinja|blueprint|config|esphome|fix|bug|error|trigger)\b/i,
  reasoning: /\b(investigat|why|root cause|diagnos|analy[sz]|unavailable|flaky|intermittent|health|watchman|audit|compare)\w*/i,
};

function profileForTask(task) {
  const cat = String(task.category || '').toLowerCase();
  const text = `${task.title || ''}\n${task.description || ''}`;
  if (RX.vision.test(text) && /\b(look at|analy|read|see)\w*/i.test(text)) return 'vision';
  if (cat === 'dashboard' || RX.dashboard.test(task.title || '')) return 'long-code';
  if (['investigation', 'health', 'watchman', 'research'].includes(cat) || RX.reasoning.test(task.title || '')) return 'reasoning';
  if (['automation', 'script', 'fix', 'config', 'bug'].includes(cat) || RX.code.test(text)) return 'code';
  if (text.length < 300) return 'fast';
  return 'reasoning';
}

// ── Scoring ──────────────────────────────────────────────────────────────────
function loadStats() {
  try { return JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); } catch { return {}; }
}

function recordOutcome(id, kind) {
  // kind: success | failed | fabricated | rate_limited | error
  const s = loadStats();
  const e = s[id] || (s[id] = { success: 0, failed: 0, fabricated: 0, rate_limited: 0, error: 0 });
  e[kind] = (e[kind] || 0) + 1;
  e.last = new Date().toISOString();
  try {
    fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(s, null, 2));
  } catch (err) { console.warn('[openrouter-models] stats not saved:', err.message); }
}

const matchAny = (id, list) => (list || []).some(p => id.toLowerCase().includes(String(p).toLowerCase()));

function scoreModel(m, profile, stats) {
  const why = [];
  let score = 0;
  const ctxK = m.context / 1024;
  // Context: everything gets some credit; long-code needs a lot (Lovelace YAML).
  const ctxScore = Math.min(Math.log2(Math.max(ctxK, 8) / 8), 5);   // 8K→0 … 256K→5
  score += profile === 'long-code' ? ctxScore * 1.6 : ctxScore * 0.8;
  why.push(`ctx ${Math.round(ctxK)}K`);

  const id = m.id.toLowerCase();
  const isCoder = /coder|code|devstral|codestral|kimi-dev/.test(id);
  if (profile === 'code' || profile === 'long-code') {
    if (isCoder) { score += 4; why.push('coder'); }
    if (m.reasoning) { score += 1; why.push('reasoning'); }
  }
  if (profile === 'reasoning') {
    if (m.reasoning) { score += 4; why.push('reasoning'); }
    if (/r1|think|reason|qwq/.test(id)) { score += 1.5; why.push('thinking-family'); }
  }
  if (profile === 'vision') {
    if (m.vision) { score += 6; why.push('vision'); } else score -= 10;
  }

  // Size: bigger is usually better at agentic tool use; 'fast' prefers small.
  if (m.sizeB) {
    const s = Math.log2(Math.max(m.sizeB, 1));                // 8B→3, 70B→6.1, 400B→8.6
    score += profile === 'fast' ? (6 - Math.min(s, 6)) * 0.6 : Math.min(s, 9) * 0.5;
    why.push(`${m.sizeB}B`);
  } else if (profile !== 'fast') {
    score += 2.5;   // unknown size: frontier-ish free endpoints rarely publish it
  }

  // Our own track record with this model (Laplace-smoothed).
  const st = stats[m.id];
  if (st) {
    const good = st.success || 0;
    const bad = (st.failed || 0) + 2 * (st.fabricated || 0) + (st.error || 0);
    const rate = (good + 1) / (good + bad + 2);               // 0..1, 0.5 = no info
    score += (rate - 0.5) * 8;
    score -= Math.min(st.rate_limited || 0, 10) * 0.15;
    why.push(`track ${good}✓/${bad}✗`);
  }
  return { id: m.id, score: Math.round(score * 100) / 100, why: why.join(', ') };
}

async function selectModels(task, cfg = {}) {
  const profile = cfg.profile || profileForTask(task);
  const minCtx = (cfg.min_context_k || 32) * 1024;
  let pool = (await freeModels())
    .filter(m => m.tools)                       // the runner is an agent: tool calling is mandatory
    .filter(m => m.context >= minCtx)
    .filter(m => !matchAny(m.id, cfg.deny));
  if (cfg.allow && cfg.allow.length) {
    const allowed = pool.filter(m => matchAny(m.id, cfg.allow));
    if (allowed.length) pool = allowed;
  }
  const stats = loadStats();
  const ranked = pool.map(m => scoreModel(m, profile, stats)).sort((a, b) => b.score - a.score);
  return { profile, models: ranked.slice(0, cfg.max_models || 3).map(r => r.id), ranked };
}

// Free-model daily counter (OpenRouter: 50/day, or 1000/day after ≥$10 of
// credits ever purchased; 20/min regardless). null if the key call fails.
async function keyStatus() {
  try {
    const j = await fetchJson(`${BASE}/key`);
    const d = j.data || {};
    return {
      isFreeTier: !!d.is_free_tier,
      usageDaily: d.usage_daily ?? null,
      free: d.free_model_daily_requests || null,   // { used, limit, remaining }
    };
  } catch (e) {
    console.warn('[openrouter-models] key status unavailable:', e.message);
    return null;
  }
}

module.exports = { freeModels, isFreeModel, profileForTask, selectModels, recordOutcome, keyStatus, scoreModel };
