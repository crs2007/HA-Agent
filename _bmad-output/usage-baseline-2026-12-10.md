# Claude Code usage baseline — 2026-12-10

Measured with `node tools/usage-report.js` over all retained transcripts (~30 days, ~2026-11-01 → 2026-12-10).
Relative cost units (base input = 1, cache read 0.1, cache write 1.25, output 5) — the shape of the bill, not dollars.
Re-measure on **2026-12-17** with `node tools/usage-report.js --since 2026-12-11`.

## Overall

| Metric | Value | @razamit (for comparison) |
|---|---|---|
| Re-read / new input / output | **63% / 22% / 15%** | 32% / 35% / 32% |
| Opus 5.5 share of cost | **86%** (14,189 of ~17,200 calls) | — |

## Per project

| Project | Share | Sessions | Re-read/New/Out | Opus | >200K sessions (cost) | Start ctx (median) | Peak median / p90 |
|---|---|---|---|---|---|---|---|
| School-Hours-Schedule | 69% | 222 | 64/21/15 | 91% | 25 (72%) | 53K | 261K / 444K |
| HA_Agent | 21% | 94 | 64/23/13 | 81% | 20 (68%) | 63K | 129K / 259K |
| Hebrew-Handwriting | 9% | 49 | 60/21/19 | 61% | 4 (58%) | 55K | 150K / 263K |
| others | ~2% | 14 | — | — | — | 43–63K | — |

## Costliest sessions

| Share | Calls | Peak | Project | Topic |
|---|---|---|---|---|
| 14% | 1,146 | 848K | School-Hours-Schedule | skill-driven loop run (2026-11-15) |
| 6% | 416 | 748K | School-Hours-Schedule | oss-scanner investigation |
| 4% | 467 | 527K | School-Hours-Schedule | Google Cloud copy |
| 3% | 283 | 651K | HA_Agent | Echo Show 5 jailbreak / panel |
| 3% | 258 | 510K | School-Hours-Schedule | Gauntlet Loop builder |

## Diagnosis

1. **Model default** — `~/.claude/settings.json` had `"model": "opus"` and Opus 5.5 at `effortLevel: high`.
2. **No session cap** — `autoCompactWindow: 1000000`; sessions grew to 500–850K and nothing stopped them.
   Sessions above 200K are 58–72% of each project's cost.
3. **Start floor ~45K in every project** — user-level overhead (system prompt, connectors, user skills/plugins).
   HA_Agent adds ~10–20K on top (11 MCP servers, 54 project skills, 13 KB MEMORY.md index, CLAUDE.md).
4. **Caching works** — uncached input is ~0; the problem is context *size* × *number of calls*, not cache misses.

## Changes applied 2026-12-10

See `_bmad/bmm/knowledge/loop-engineering.md` § "Context & cost discipline".

## Verification — fresh session 2026-12-10

| Check | Result |
|---|---|
| Status line | ✅ `statusline.js` renders `Sonnet 5.5 · ctx 41K · $0.43` from sample input |
| Default model | ⚠️ `~/.claude/settings.json` reads `"model": "opus"` again (an alias, so likely re-set via `/model opus`); this session ran on Opus 5.5 |
| Per-model effort / `autoCompactWindow` | ✅ Opus high, Sonnet medium, Haiku low; 300K for all 5.x models |
| Starting context, HA_Agent (first call, from transcript) | **55.8K** (median was 63K; target 35–45K), VS Code extension on Opus |
| Orchestrator warm pool | ✅ fixed in 1ca00a7: the warm-up asked for `ha_search_entities`, which ha-mcp renamed to `ha_search`. First run 18s (warm-up included), reused run 6s; it used to time out at 150s and fall back to one-shot |

Remaining start-context levers: the deferred-tool name list (ha-mcp ~100, github ~50, proxmox ~40), ~90 skill descriptions (BMAD + plugins), and the MEMORY.md index.
