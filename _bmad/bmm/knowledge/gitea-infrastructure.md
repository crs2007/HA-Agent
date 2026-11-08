# Gitea Infrastructure — Knowledge Base

> **Status:** Verified live 2026-11-08 — Gitea upgraded 1.27.3 → **28.3.0** (snapshot `pre-gitea-28-3-0-20261108`); healthz passes, runner `gitea-lxc106` online, `sharon/Home-Assistant_Config` reachable. A CI workflow run on 28.x has not been exercised yet.

Self-hosted Git forge, intended to replace GitHub. **Phase 1 (this doc) = hosting only.** Repos, agents, checklists, hermes and the orchestrator still use GitHub (`gh` CLI / GitHub MCP) until the Phase 2 cutover.

## Quick reference

| Property | Value |
|---|---|
| URL | `http://192.168.68.11:3000` |
| SSH | `ssh://git@192.168.68.11:2222/<owner>/<repo>.git` |
| Container | LXC **106**, hostname `gitea`, node `HOME-LAB` |
| Autostart | `onboot=1` |
| Resources | 4 cores, 6144 MB RAM, 1024 MB swap (resized 2026-10-29 for CI; snapshot `pre-ci-resize-20261029`) |
| Disk | `local-lvm`, **96 GB** rootfs |
| Host OS | Debian 13 (trixie), unprivileged, `nesting=1` |
| Install method | Docker Compose at `/opt/gitea/` (source: `services/gitea/` in this repo) |
| Versions | Gitea **28.3.0**, act_runner **0.6.1** (pinned in `/opt/gitea/.env`) |
| Database | SQLite, inside `/opt/gitea/data/gitea/gitea.db` |
| Admin user | `sharon`, password = `GITEA_PASSWORD` in repo-root `.env` |
| MAC | `BC:24:11:45:DE:BF` (DHCP; reservation recommended) |
| Timezone | `Asia/Jerusalem` |

## Stack

| Container | Image | Ports |
|---|---|---|
| `gitea` | `gitea/gitea:28.3.0` | 3000 (HTTP), 2222→22 (SSH) |
| `gitea-runner` | `gitea/act_runner:0.6.1` | none; uses the host Docker socket |

Key settings are set through `GITEA__section__KEY` env vars in `docker-compose.yml`, not by hand-editing `app.ini`:
- `INSTALL_LOCK=true`, so there is no web install wizard.
- `DISABLE_REGISTRATION=true` and `REQUIRE_SIGNIN_VIEW=true`: private, and only the admin creates users.
- `actions.ENABLED=true` and `DEFAULT_ACTIONS_URL=github`, so `uses: actions/checkout@v4` resolves from GitHub.

## Actions runner

- Registers to `http://gitea:3000` over the compose network. Job containers clone via `ROOT_URL` (the LAN IP), so **`ROOT_URL` must stay LAN-reachable**.
- Labels: `ubuntu-latest` and `ubuntu-24.04` map to `catthehacker/ubuntu:act-*`. Capacity is 1.
- Workflows go in `.gitea/workflows/*.yml`. `.github/workflows/` is also picked up if `.gitea/` is absent.
- The token is in `.env` (`GITEA_RUNNER_REGISTRATION_TOKEN`) and the registration state is in `/opt/gitea/runner-data/.runner`. To re-register, delete `.runner`, blank the token in `.env`, and re-run `bootstrap.sh`.

## Backups

- **Daily:** `/etc/cron.d/gitea-dump` runs `/usr/local/sbin/gitea-dump.sh` every day at 03:30. It writes to `/opt/gitea/data/backups/gitea-dump-*.zip`, keeps the last 7, and logs to `/var/log/gitea-dump.log`.
- **Off-box copy (Google Drive):** after each dump, the same script runs `rclone copy` of the newest zip to `gdrive:Backups/gitea` and prunes files there older than 30 days.
  - The remote name `gdrive` uses `scope=drive.file`, so rclone only sees the files it created. Its config is in `/root/.config/rclone/rclone.conf` inside the LXC.
  - If the remote isn't configured, the script only writes the local dump and logs "not configured". The `gdrive` remote was configured and verified on 2026-11-08: a 100 MiB dump uploaded to `Backups/gitea` in about 14 s (manual `rclone copy`). The nightly 03:30 cron upload has not been observed yet. Check `/var/log/gitea-dump.log` after the first run.
  - One-time OAuth setup: run `rclone authorize` on the PC; steps are in `services/gitea/README.md` → "Google Drive backup".
  - Dumps are **unencrypted** on Drive. An optional rclone `crypt` remote can be set via `GITEA_BACKUP_REMOTE`.
- **Snapshots:** take an LVM-thin snapshot before every upgrade, using `create_snapshot vm_type=lxc`.
- **Restore:** unzip the dump. It contains `gitea-db.sql` / the repos / `app.ini`. Follow the Gitea "Backup and Restore" docs.

## Access notes

- The Proxmox MCP **cannot exec into the LXC**. Use `pct enter 106` from the Proxmox shell, or `pct exec 106 -- <cmd>`.
- Proxmox root SSH is password-only (no key from the Windows PC). The deploy steps in `services/gitea/README.md` prompt for the password.
- The CLI inside the container must run as the `git` user: `docker exec -u git gitea gitea <cmd>`.

## MCP verification

```
mcp__proxmox__get_containers                       → 106 gitea RUNNING
mcp__proxmox__get_container_ip node=HOME-LAB vmid=106 → 192.168.68.11
curl http://192.168.68.11:3000/api/healthz          → {"status":"pass",...}
curl -u sharon:<pw> http://192.168.68.11:3000/api/v1/version → {"version":"28.3.0"}  (needs sign-in)
GET /api/v1/admin/runners (admin token)            → runner gitea-lxc106 online
```

## Upgrade notes (1.27.3 → 28.x)

- 28.0 breaking changes reviewed: `[server] DOMAIN` is ignored (domain comes from `ROOT_URL`, which we set); registration off by default (we disable it already); completed Actions runs expire after 400 days (`[actions] RUN_RETENTION_DAYS=0` keeps all); stricter workflow `if:`/`fail-fast`; new egress rules for migrations/mirrors/webhooks (matters for the Phase 2 push-mirror to GitHub); Git ≥ 2.25 (bundled in the image).
- `act_runner` was renamed **Gitea Runner** (`gitea/runner`, `gitea-runner`, v1.0 → 5.0). We deliberately stayed on `act_runner` 0.6.1, which works with 28.3.0. Migrate later via the 5.0.0 notes (Git ≥ 2.34.1, `runs-on` required, `$${` escaping).
- The official CLI is now `gt` (needs Gitea 28+); relevant to the Phase 2 `gh` swap, alongside `tea` / `gitea-mcp`.

## Rollback

`mcp__proxmox__rollback_snapshot node=HOME-LAB vmid=106 snapname=<snap> vm_type=lxc`

## Phase 2: GitHub → Gitea cutover (not done yet)

**Done (2026-10-02):** the HA config repo now lives on Gitea as `sharon/Home-Assistant_Config` (private), cloned at `E:\GitHub\Home-Assistant_Config`. `_bmad/bmm/config.yaml` sets `ha_config_repo` to that and adds `ha_config_git_host`. The GitHub repo `crs2007/Home-Assistant_Config` was empty (no commit was ever pushed), so there was nothing to migrate. It still needs deleting by hand: the `gh` token has no `delete_repo` scope, so run `gh auth refresh -h github.com -s delete_repo`, then `gh repo delete crs2007/Home-Assistant_Config --yes`. The first commit is a filtered snapshot of the live `\\192.168.68.166\config`; its `.gitignore` keeps out secrets, `.storage`, databases, `zigbee2mqtt` and HACS files. Until the `gh` → `tea` swap below happens, the agents' PR pipeline can't run against this repo.

These places still point at GitHub:
- `gh` commands in the checklists `pr-creation-workflow.md`, `pr-review-workflow.md` and `reviver-workflow.md`, in the agents `ha-developer.md` and `ha-reviewer.md`, and in the hermes skills.
- GitHub MCP in `hermes/config/mcp-servers.yaml`, `services/ha-agent-orchestrator/mcp-manager.js` / `agents.js`, and `.claude/settings.json`.
- The `footer.js` bug-report URL and the `ha-changelog.html` link.
- `.github/workflows/bug-fix-plan.yml`.

Plan:
- Migrate the repos with Gitea's GitHub migrator, which keeps issues, PRs and labels.
- Push-mirror back to GitHub as an off-site copy.
- Swap `gh` for `tea` or the official `gitea-mcp`.
- Rotate the GitHub PAT in `.claude/settings.local.json`.
