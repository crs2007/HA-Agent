#!/usr/bin/env node
// usage-report.js — read-only Claude Code spend analysis from local session transcripts.
//
// Scans ~/.claude/projects/**/*.jsonl, dedupes API calls by message.id, and reports where the
// (relative) cost goes: re-reading cached context vs new input vs output, per project / model /
// session. Inspired by @razamit's thread (2026-12-09): cost = area under the context curve.
//
// Usage:
//   node tools/usage-report.js                      # all projects, all retained history (~30 days)
//   node tools/usage-report.js --since 2026-12-11   # only calls on/after this date
//   node tools/usage-report.js --project HA-Agent   # filter project dirs (substring, case-insensitive)
//   node tools/usage-report.js --top 10 --json      # more sessions / machine-readable output
//
// Weights are RELATIVE prices (base input = 1): cache read 0.1, cache write 1.25, output 5.
// They model the shape of the bill, not dollars. Transcripts are kept ~30 days (cleanupPeriodDays).

const fs = require('fs');
const path = require('path');
const os = require('os');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};
const SINCE = opt('--since', null);
const PROJECT = (opt('--project', '') || '').toLowerCase();
const TOP = parseInt(opt('--top', '6'), 10);
const JSON_OUT = args.includes('--json');
const ROOT = opt('--root', path.join(os.homedir(), '.claude', 'projects'));
const W = { in: 1, cw: 1.25, cr: 0.1, out: 5 };

function walk(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walk(p));
    else if (p.endsWith('.jsonl')) out.push(p);
  }
  return out;
}
const q = (sorted, r) => (sorted.length ? sorted[Math.floor((sorted.length - 1) * r)] : 0);
const K = (n) => `${Math.round(n / 1000)}K`;
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(0)}%` : '-');

const projects = [];
const byModel = {};
const sessions = [];
let grand = 0;

// On case-insensitive Windows, "e--GitHub-X" and "E--GitHub-X" are the same dir; dedupe by real path.
const seenDirs = new Set();
for (const proj of fs.readdirSync(ROOT)) {
  if (PROJECT && !proj.toLowerCase().includes(PROJECT)) continue;
  const dir = path.join(ROOT, proj);
  let real;
  try { real = fs.realpathSync.native(dir).toLowerCase(); } catch { continue; }
  if (seenDirs.has(real) || !fs.statSync(dir).isDirectory()) continue;
  seenDirs.add(real);

  const P = { proj, sessions: 0, calls: 0, cr: 0, nw: 0, out: 0, opus: 0, big: 0, bigCost: 0, starts: [], peaks: [] };
  for (const f of walk(dir)) {
    const seen = new Set();
    const S = { proj, file: path.relative(dir, f), sub: /subagents|[\\/]agent-|^agent-/.test(path.relative(dir, f)),
      calls: 0, start: -1, peak: 0, cr: 0, cost: 0, firstTs: null, lastTs: null, title: '' };
    let lines;
    try { lines = fs.readFileSync(f, 'utf8').split('\n'); } catch { continue; }
    for (const line of lines) {
      if (!S.title && line.includes('"type":"user"')) {
        try {
          const j = JSON.parse(line); const c = j.message && j.message.content;
          const t = typeof c === 'string' ? c : (Array.isArray(c) ? (c.find((x) => x.type === 'text') || {}).text : '');
          if (t && !t.startsWith('<')) S.title = t.replace(/\s+/g, ' ').slice(0, 80);
        } catch { /* ignore */ }
      }
      if (!line.includes('"usage"')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const m = j.message; if (!m || !m.usage) continue;
      if (SINCE && j.timestamp && j.timestamp.slice(0, 10) < SINCE) continue;
      const id = m.id || j.uuid; if (seen.has(id)) continue; seen.add(id);
      const u = m.usage;
      const i = u.input_tokens || 0, cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0, o = u.output_tokens || 0;
      const ctx = i + cw + cr;
      if (S.start < 0) S.start = ctx;
      S.peak = Math.max(S.peak, ctx); S.calls++; S.cr += cr * W.cr;
      const cost = i * W.in + cw * W.cw + cr * W.cr + o * W.out;
      S.cost += cost; P.cr += cr * W.cr; P.nw += i * W.in + cw * W.cw; P.out += o * W.out; P.calls++;
      const model = m.model || '?';
      byModel[model] = byModel[model] || { calls: 0, cost: 0 };
      byModel[model].calls++; byModel[model].cost += cost;
      if (model.includes('opus')) P.opus += cost;
      if (j.timestamp) { S.firstTs = S.firstTs || j.timestamp; S.lastTs = j.timestamp; }
    }
    if (!S.calls) continue;
    sessions.push(S); P.sessions++;
    if (!S.sub) { P.starts.push(S.start); P.peaks.push(S.peak); }
    if (S.peak > 200000) { P.big++; P.bigCost += S.cost; }
  }
  P.total = P.cr + P.nw + P.out;
  if (P.total) { projects.push(P); grand += P.total; }
}

projects.sort((a, b) => b.total - a.total);
sessions.sort((a, b) => b.cost - a.cost);
for (const P of projects) { P.starts.sort((a, b) => a - b); P.peaks.sort((a, b) => a - b); }

const tot = projects.reduce((a, P) => ({ cr: a.cr + P.cr, nw: a.nw + P.nw, out: a.out + P.out }), { cr: 0, nw: 0, out: 0 });

if (JSON_OUT) {
  console.log(JSON.stringify({
    since: SINCE, weights: W,
    overall: { reread: tot.cr / grand, newInput: tot.nw / grand, output: tot.out / grand },
    projects: projects.map((P) => ({ project: P.proj, sessions: P.sessions, calls: P.calls, share: P.total / grand,
      reread: P.cr / P.total, newInput: P.nw / P.total, output: P.out / P.total, opusShare: P.opus / P.total,
      over200k: P.big, over200kCostShare: P.bigCost / P.total, medianStart: q(P.starts, 0.5), medianPeak: q(P.peaks, 0.5), p90Peak: q(P.peaks, 0.9) })),
    models: Object.fromEntries(Object.entries(byModel).map(([k, v]) => [k, { calls: v.calls, share: v.cost / grand }])),
    top: sessions.slice(0, TOP).map((S) => ({ project: S.proj, file: S.file, share: S.cost / grand, calls: S.calls, peak: S.peak, rereadShare: S.cr / S.cost, from: S.firstTs, to: S.lastTs, title: S.title })),
  }, null, 2));
  process.exit(0);
}

if (!grand) { console.log('No usage found.'); process.exit(0); }
console.log(`Claude Code usage report${SINCE ? ` (since ${SINCE})` : ' (all retained transcripts)'} — relative cost units\n`);
console.log(`Overall split: re-read ${pct(tot.cr, grand)} | new input ${pct(tot.nw, grand)} | output ${pct(tot.out, grand)}\n`);
console.log('Project'.padEnd(40), 'Share  Sess  Calls  Reread/New/Out  Opus  >200K(cost)  StartMed  PeakMed/P90');
for (const P of projects) {
  console.log(
    P.proj.slice(0, 39).padEnd(40),
    pct(P.total, grand).padStart(5), String(P.sessions).padStart(5), String(P.calls).padStart(6),
    `  ${pct(P.cr, P.total)}/${pct(P.nw, P.total)}/${pct(P.out, P.total)}`.padEnd(16),
    pct(P.opus, P.total).padStart(5), `  ${P.big} (${pct(P.bigCost, P.total)})`.padEnd(13),
    K(q(P.starts, 0.5)).padStart(8), `  ${K(q(P.peaks, 0.5))}/${K(q(P.peaks, 0.9))}`,
  );
}
console.log('\nBy model:');
for (const [k, v] of Object.entries(byModel).sort((a, b) => b[1].cost - a[1].cost)) {
  console.log(`  ${k.padEnd(28)} ${String(v.calls).padStart(6)} calls  ${pct(v.cost, grand).padStart(4)}`);
}
console.log(`\nTop ${TOP} costliest sessions:`);
for (const S of sessions.slice(0, TOP)) {
  console.log(`  ${pct(S.cost, grand).padStart(4)}  ${String(S.calls).padStart(4)} calls  peak ${K(S.peak).padStart(5)}  reread ${pct(S.cr, S.cost).padStart(4)}  ${(S.firstTs || '').slice(0, 10)}  ${S.proj.slice(0, 24)}  ${S.title}`);
}
