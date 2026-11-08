# Gitea (self-hosted Git forge)

**Runs on:** LXC 106 (`gitea`, **192.168.68.11**) on `HOME-LAB`. Debian 13, unprivileged, `nesting=1`, 4 cores, 6 GB RAM, 96 GB rootfs (resized 2026-10-29 for CI load).

| | |
|---|---|
| Web | http://192.168.68.11:3000 |
| SSH clone | `ssh://git@192.168.68.11:2222/<owner>/<repo>.git` |
| Admin | `sharon`, password = `GITEA_PASSWORD` in repo-root `.env` |
| Versions | Gitea **28.3.0** (upgraded from 1.27.3 on 2026-11-08), act_runner **0.6.1** (pinned in `.env`) |
| Data | `/opt/gitea/data` (SQLite + repos + LFS) |
| Backups | daily `gitea dump` at 03:30 → `/opt/gitea/data/backups` (last 7) + Google Drive `Backups/gitea` via rclone (30 days) |

Knowledge base: [`_bmad/bmm/knowledge/gitea-infrastructure.md`](../../_bmad/bmm/knowledge/gitea-infrastructure.md)

## Files

| File | Purpose |
|---|---|
| `docker-compose.yml` | `gitea` + `runner` (act_runner, `runner` profile) |
| `env.example` | Copied to `/opt/gitea/.env` on first run |
| `runner-config.yaml` | act_runner labels (`ubuntu-latest` → `catthehacker/ubuntu:act-latest`), capacity 2 |
| `bootstrap.sh` | Idempotent installer: Docker → Gitea → admin → runner token → runner → backup cron |
| `deploy.ps1` | Windows-side wrapper: scp → `pct push` → run `bootstrap.sh` with the `.env` admin password |

## Deploy / re-deploy

The Proxmox MCP cannot exec into LXCs, so the bootstrap runs through the Proxmox host. From any PowerShell window, run:

```powershell
powershell -ExecutionPolicy Bypass -File E:\GitHub\HA_Agent\services\gitea\deploy.ps1
```

What it does:
- Finds `scp` and `ssh` itself, even when they aren't on PATH. It looks in Windows OpenSSH, then Git for Windows.
- Converts the files to LF line endings.
- Copies them to the Proxmox host, pushes them into LXC 106 with `pct push`, and runs `bootstrap.sh`.
- You'll be asked for the **Proxmox root password twice**.

**Admin password:** the password for `sharon` is `GITEA_PASSWORD` from the repo-root `.env`, which is gitignored.
- It travels as a temporary 0600 file. `bootstrap.sh` deletes it as soon as it reads it, and the host copy is removed on exit.
- Re-running the deploy resets `sharon`'s password to the current `.env` value.
- Without a password, bootstrap falls back to a random one, prints it, and forces a change at first login.

Re-running is safe. The admin user and runner token are only created once.

## Google Drive backup (off-box copy)

The daily `gitea-dump.sh` also uploads the new dump to Google Drive `Backups/gitea/` with **rclone**. It keeps 30 days there and deletes older copies. Until the `gdrive` remote exists, the script makes the local dump only.

This is a one-time setup. The container has no browser, so the Google sign-in happens on the Windows PC:

1. **On the PC:** install rclone (`winget install Rclone.Rclone`), then run:
   ```powershell
   rclone authorize "drive" "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ"
   ```
   A browser window opens; sign in to Google and allow access. The string `eyJzY29wZSI6ImRyaXZlLmZpbGUifQ` is base64 for `{"scope":"drive.file"}`, which limits rclone to **only the files it creates**, not your whole Drive. When it finishes, it prints a JSON token. Copy all of it.
2. **In the LXC**, via `pct enter 106`:
   ```bash
   rclone config create gdrive drive scope=drive.file config_token='<paste the JSON token>'
   rclone mkdir gdrive:Backups/gitea
   /usr/local/sbin/gitea-dump.sh      # first run: should end with "uploaded gitea-dump-....zip"
   ```
3. Confirm the file appears in Google Drive under `Backups/gitea`.

Notes:
- ⚠️ The dump holds your repos **and** Gitea secrets (`app.ini` keys, and tokens in the DB). Google Drive stores them unencrypted. To encrypt them, add an rclone `crypt` remote on top of `gdrive:` and set `GITEA_BACKUP_REMOTE=<crypt-remote>:` in `/etc/cron.d/gitea-dump`. Keep the crypt password somewhere outside this box.
- To use a different folder, set `GITEA_BACKUP_REMOTE=gdrive:Some/Path` before the command in `/etc/cron.d/gitea-dump`.
- The upload log is in `/var/log/gitea-dump.log`.

## Upgrade

1. Snapshot: Proxmox MCP `create_snapshot node=HOME-LAB vmid=106 vm_type=lxc snapname=pre-gitea-<ver>`
2. Read the Gitea release notes for breaking changes (skip no minor versions blindly).
3. In the LXC: edit `GITEA_VERSION` / `ACT_RUNNER_VERSION` in `/opt/gitea/.env`, then
   `cd /opt/gitea && docker compose --profile runner pull && docker compose --profile runner up -d`
4. Verify with admin credentials (the API needs sign-in since `REQUIRE_SIGNIN_VIEW=true`):
   `curl -u sharon:<GITEA_PASSWORD> http://192.168.68.11:3000/api/v1/version`, and `/api/healthz` (no auth).

> **Runner rename:** `act_runner` 0.6.x was succeeded by **Gitea Runner** (`gitea/runner` image, `gitea-runner` binary, versions 1.0 → 5.0). We are still on `act_runner` 0.6.1; it works with Gitea 28.3.0 (runner online, verified 2026-11-08). Moving to `gitea/runner:5.x` needs Git ≥ 2.34.1, `runs-on` on every job, and `${NAME}` escaping (`$${`) in the config; see the 5.0.0 release notes.

## Optional

- **DHCP reservation:** pin 192.168.68.11 to the LXC's MAC (`BC:24:11:45:DE:BF`) in the router so the URL never moves.
- **Friendly name:** add a proxy host in Nginx Proxy Manager (LXC 104) → `http://192.168.68.11:3000`. If you do, update `GITEA_ROOT_URL`/`GITEA_DOMAIN` in `.env` and `docker compose up -d`.
- **Docker fails in the LXC** (`permission denied` on keyrings/overlay): on the Proxmox host run `pct set 106 --features nesting=1,keyctl=1 && pct reboot 106`.
