# Gitea (self-hosted Git forge)

**Runs on:** LXC 106 (`gitea`, **192.168.68.11**) on `HOME-LAB`. Debian 13, unprivileged, `nesting=1`, 2 cores, 2 GB RAM, 32 GB rootfs.

| | |
|---|---|
| Web | http://192.168.68.11:3000 |
| SSH clone | `ssh://git@192.168.68.11:2222/<owner>/<repo>.git` |
| Admin | `sharon` (random password printed by bootstrap, must change on first login) |
| Versions | Gitea **1.27.3**, act_runner **0.6.1** (pinned in `.env`) |
| Data | `/opt/gitea/data` (SQLite + repos + LFS) |
| Backups | weekly `gitea dump` Sunday 03:30 → `/opt/gitea/data/backups` (last 4) + Google Drive `Backups/gitea` via rclone (~8 weeks) |

Knowledge base: [`_bmad/bmm/knowledge/gitea-infrastructure.md`](../../_bmad/bmm/knowledge/gitea-infrastructure.md)

## Files

| File | Purpose |
|---|---|
| `docker-compose.yml` | `gitea` + `runner` (act_runner, `runner` profile) |
| `env.example` | Copied to `/opt/gitea/.env` on first run |
| `runner-config.yaml` | act_runner labels (`ubuntu-latest` → `catthehacker/ubuntu:act-latest`), capacity 1 |
| `bootstrap.sh` | Idempotent installer: Docker → Gitea → admin → runner token → runner → backup cron |

## Deploy / re-deploy

The Proxmox MCP cannot exec into LXCs, so the bootstrap runs through the Proxmox host. From PowerShell in the repo root (you'll be asked for the Proxmox root password twice):

```powershell
scp -r services/gitea root@192.168.68.180:/root/gitea-src
ssh -t root@192.168.68.180 'pct exec 106 -- mkdir -p /root/gitea; for f in docker-compose.yml env.example runner-config.yaml bootstrap.sh; do sed -i "s/\r$//" /root/gitea-src/$f; pct push 106 /root/gitea-src/$f /root/gitea/$f; done; pct exec 106 -- bash /root/gitea/bootstrap.sh'
```

Or, from the Proxmox web UI shell: `pct enter 106`, then run `bash /root/gitea/bootstrap.sh` (files must already be pushed).

**Save the admin password** it prints. Re-running is safe: the admin user and runner token are only created once.

## Google Drive backup (off-box copy)

The weekly `gitea-dump.sh` also uploads the new dump to Google Drive `Backups/gitea/` with **rclone**. It keeps about 8 weeks there and deletes older copies. Until the `gdrive` remote exists, the script makes the local dump only.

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
4. Verify `curl http://192.168.68.11:3000/api/v1/version`.

## Optional

- **DHCP reservation:** pin 192.168.68.11 to the LXC's MAC (`BC:24:11:45:DE:BF`) in the router so the URL never moves.
- **Friendly name:** add a proxy host in Nginx Proxy Manager (LXC 104) → `http://192.168.68.11:3000`. If you do, update `GITEA_ROOT_URL`/`GITEA_DOMAIN` in `.env` and `docker compose up -d`.
- **Docker fails in the LXC** (`permission denied` on keyrings/overlay): on the Proxmox host run `pct set 106 --features nesting=1,keyctl=1 && pct reboot 106`.
