---
name: ha-pr-review
description: The pull-request pipeline for Home Assistant config changes: how watchman PRs are created, the label state machine, what a reviewer must verify before approving, and how to request changes. Use when creating, working or reviewing a config PR.
version: 1.0.0
author: HA_Agent
license: MIT
metadata:
  hermes:
    tags: [Home Assistant, GitHub, Pull Requests, Review]
---

# PR Creation Workflow (Reviver)

Step-by-step process for the Reviver (Watch) agent to create draft PRs from Watchman findings.
Used for **critical, high, and medium** severity findings. Low-severity items use GitHub Issues instead.

All operations use `gh` CLI and GitHub API — no local clone needed.

## 1. Triage Findings by Severity

- [ ] Critical/High/Medium → proceed with PR creation (this workflow)
- [ ] Low → create GitHub Issue using `ha-watchman-issue.md` template instead

## 2. Check for Duplicate PRs

- [ ] Run: `gh pr list --repo {ha_config_repo} --label watchman --state open`
- [ ] Compare existing open PRs with new findings
- [ ] Skip findings that already have an open PR
- [ ] Note PRs that may have been resolved but not merged

## 3. Group Related Findings

- [ ] Identify findings with a shared root cause (e.g., same offline Zigbee device, same removed integration)
- [ ] Group related entities into a single batch PR
- [ ] Single-entity findings get their own PR

## 4. Create Branch on GitHub

For each PR (single or batch):
- [ ] Get latest commit SHA from main: `gh api repos/{ha_config_repo}/git/ref/heads/master`
- [ ] Branch naming:
  - Single entity: `watchman/{severity}/{entity-slug}` (e.g., `watchman/critical/light-office-ceiling`)
  - Batch: `watchman/{severity}/batch-{description}-{date}` (e.g., `watchman/high/batch-zigbee-offline-2026-03-24`)
- [ ] Create branch via API: `gh api repos/{ha_config_repo}/git/refs -f ref=refs/heads/{branch} -f sha={commit_sha}`

## 5. Create Diagnostic File on Branch

- [ ] Create `_watchman-fix.md` on the branch via contents API:
  ```
  gh api repos/{ha_config_repo}/contents/_watchman-fix.md \
    -X PUT \
    -f message="[watchman] Add diagnostic context for {entity_id}" \
    -f branch={branch} \
    -f content={base64_encoded_diagnostic_data}
  ```
- [ ] Diagnostic file contains: entity ID, severity, status, where referenced (files + lines), impact, MCP state data, Zigbee status, suggested fixes

## 6. Create Draft PR

- [ ] Create draft PR via `gh pr create`:
  ```
  gh pr create \
    --repo {ha_config_repo} \
    --head {branch} \
    --base master \
    --title "[watchman] {entity_id} — {brief description}" \
    --body "{PR body from ha-watchman-pr.md template}" \
    --draft
  ```
- [ ] For batch PRs, title format: `[watchman] {N} related findings — {root cause description}`

## 7. Apply Labels

- [ ] Add labels to the PR:
  ```
  gh pr edit {pr_number} \
    --repo {ha_config_repo} \
    --add-label "watchman,severity:{level},agent:reviver,status:needs-implementation"
  ```

## 8. Record PR in Summary

- [ ] Log the PR number and URL
- [ ] Include in the Watchman report summary table
- [ ] Output for Developer handoff:
  ```
  HANDOFF → ha-developer: {N} watchman PRs ready for implementation (X critical, Y high, Z medium)
  ```

# PR Review Workflow (Reviewer)

Step-by-step process for the Reviewer (Quinn-HA) agent to validate watchman PR changes.

## 1. Select PR to Review

- [ ] List PRs needing review: `gh pr list --repo {ha_config_repo} --label "status:needs-review" --state open`
- [ ] Pick a PR (prioritize by severity: critical → high → medium)
- [ ] Read PR description for full diagnostic context

## 2. Examine Changes

- [ ] View the diff: `gh pr diff {pr_number} --repo {ha_config_repo}`
- [ ] Identify all changed files and the nature of each change
- [ ] Verify `_watchman-fix.md` has been deleted (Developer should have removed it)
- [ ] Flag if `_watchman-fix.md` is still present — request changes

## 3. Run Automation Review Checklist

For each changed YAML file, verify against `automation-review.md`:
- [ ] Required fields: `alias:`, `mode:` explicitly set
- [ ] `continue_on_error: true` on non-critical action steps
- [ ] Room hold booleans considered where applicable
- [ ] Native HA constructs used (no template where built-in condition works)
- [ ] `entity_id` used over `device_id` (except Z2M device triggers)
- [ ] Notifications use `script.smart_announcement_universal_notifier`
- [ ] Template safety: `float(0)`, `int(0)` defaults, unavailable/unknown handled
- [ ] Shabbat/Holiday awareness considered for time-sensitive automations

## 4. Validate Entity References via MCP

- [ ] Extract all `entity_id` values from changed files
- [ ] Query each entity state via MCP to confirm it exists and is available
- [ ] Flag any entity references that return `unavailable`, `unknown`, or not found
- [ ] Cross-check with Zigbee health sensors if Zigbee entities are involved

## 5. Validate HA Config

- [ ] Run HA config check via MCP (homeassistant.check_config or equivalent)
- [ ] Report any configuration errors

## 6. Check for Side Effects

- [ ] Grep affected entity IDs across all config files in the repo
- [ ] Verify the fix doesn't break other automations, scripts, or dashboards that reference the same entities
- [ ] Check if any removed references are still needed elsewhere

## 7. Verify Live-Instance-First Compliance

- [ ] Confirm the Developer compared with the live HA state before making changes
- [ ] Check that no secrets.yaml, .storage/, or other excluded files are in the diff

## 8. Post Review

**If approved:**
- [ ] Approve the PR: `gh pr review {pr_number} --repo {ha_config_repo} --approve --body "{review summary}"`
- [ ] Add label: `gh pr edit {pr_number} --repo {ha_config_repo} --add-label "agent:reviewer"`
- [ ] Notify Sharon the PR is ready to merge

**If changes needed:**
- [ ] Request changes: `gh pr review {pr_number} --repo {ha_config_repo} --request-changes --body "{specific feedback}"`
- [ ] Update labels: remove `status:needs-review`, add `status:changes-requested`
  ```
  gh pr edit {pr_number} --repo {ha_config_repo} \
    --remove-label "status:needs-review" \
    --add-label "status:changes-requested"
  ```
- [ ] List specific issues with file paths and line numbers
- [ ] Output handoff:
  ```
  HANDOFF → ha-developer: PR #{pr_number} needs changes — {summary of issues}
  ```

