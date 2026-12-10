# Review Risk Tiers

**Why:** an independent reviewer catches what a producer misses, but running the most expensive
model on every change spends most of the budget on changes that could not hurt anyone. Review effort
scales with **blast radius**. (Source: loop-engineering.md § Context & cost discipline, 2026-12-10.)

The **producer** (Developer, Dashboard Designer, Reviver) picks the tier and tags the handoff. The tag
goes **after the colon** so both the orchestrator and the Stop hook parse it:

```
HANDOFF → ha-reviewer: [risk:medium] T123 review new kitchen motion automation
```

**No tag = high.** When unsure, pick the higher tier. One high-risk element makes the whole change high.

## 🟢 Low: producer self-check, no reviewer run

Examples:
- Docs, knowledge files, comments, memory files
- Cosmetic dashboard changes: card layout, colours, icons, Hebrew labels, ordering
- Read-only audits and reports; board housekeeping
- Labels, categories, area assignment of a single entity, friendly names (not entity_id renames)

Self-check before closing:
- [ ] Live state pulled first (dashboards: `tools/pull_dashboard.js`) and diff is only what was intended
- [ ] Nothing outside the stated scope changed
- [ ] Board note added: what changed + "risk:low self-checked"

## 🟡 Medium: reviewer on Sonnet

Examples:
- Ordinary automations, scripts, helpers, template sensors, scenes
- Dashboard **logic** (conditional cards, templates, actions that call services)
- Notification *content* changes through the existing notifier
- ESPHome config for non-safety devices (displays, sensors)

## 🔴 High: reviewer on Opus

Examples:
- **Safety & security:** locks, alarm, doors/gates, cameras/doorbell privacy, rocket-siren (oref) alerts, Pi-hole allowlist
- **Presence & arrival** logic (`arrival_armed`, "I am Home", away modes)
- **Climate & water:** boiler / water heater, AC schedules, anything that can run unattended for hours
- **Notifier infrastructure** (`universal_notifier`, DND windows, TTS routing), not just message text
- **Deletes and renames with consumers:** entity/device removal, `entity_id` renames, helper deletion
- **Platform:** HA Core/OS/add-on upgrades, integrations, `configuration.yaml`, `secrets.yaml`, recorder
- **Infrastructure:** Proxmox VMs/LXCs, backups, network, DNS, Docker hosts, SQL Server schema
- Any change the producer could not verify against live state

## Reviewer behaviour by tier

| Tier | Who runs | Model | Checklists |
|------|----------|-------|-----------|
| low | nobody (producer self-check) | none | this file's low checklist |
| medium | `ha-reviewer` | Sonnet 5.5, effort medium | `automation-review.md` (+ `pr-review-workflow.md` for PRs) |
| high | `ha-reviewer` | Opus 5.5, effort high | full `automation-review.md` + `pr-review-workflow.md` + live-state verification |

The Reviewer may **escalate** a medium review to high (say so in the verdict) when it finds high-risk
elements the producer missed. That is a finding about the producer's tiering, so record it.
