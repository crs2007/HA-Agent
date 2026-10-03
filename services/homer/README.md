# Homer (home-lab start page)

**Runs on:** LXC 107 (`homer`, **192.168.68.40**) on `HOME-LAB`. Debian 13, unprivileged, `nesting=1`, 1 core, 512 MB RAM, 4 GB rootfs.

| | |
|---|---|
| Web | http://192.168.68.40/ |
| Version | [Homer](https://github.com/bastienwirtz/homer) **v26.08.3** (release zip, sha256-pinned in `bootstrap.sh`) |
| Server | Native nginx (no Docker), web root `/opt/homer/www` → `/opt/homer/releases/<ver>` |

Knowledge base: [`_bmad/bmm/knowledge/homer-infrastructure.md`](../../_bmad/bmm/knowledge/homer-infrastructure.md)

## Files

| File | Purpose |
|---|---|
| `config.yml` | The dashboard itself: groups, cards, links. Installed to `/opt/homer/www/assets/config.yml` |
| `nginx.conf` | nginx site: serves Homer and exposes `/ping/<id>`, the same-origin health probes |
| `bootstrap.sh` | Idempotent installer that runs inside the LXC: nginx → Homer release → config + site → verify |
| `deploy.ps1` | Windows wrapper: scp → `pct push` → run `bootstrap.sh` (no secrets) |

## Why the `/ping/<id>` probes

Homer's `type: Ping` card checks a service by running a CORS `fetch()` in the browser. Most home-lab apps don't send CORS headers, so a direct ping always shows **offline**. Instead, each card sets `endpoint: "/ping/<id>"`, which goes to nginx on the same origin. nginx proxies the request to the service:

- **Up:** any upstream answer below 500. 2xx passes through; 3xx and 401/403/404/405 become a 204, which covers login redirects and auth walls.
- **Down:** connection refused or a timeout gives 502/504, shown as a red dot.
- **Unknown id:** returns 410, so a typo can't read as up.

Use **exact-match** locations (`location = /ping/<id>`) with no trailing slash. Homer requests `/ping/<id>` with no slash. A prefix location ending in `/` makes nginx answer with a 301, and the error_page rule would turn that 301 into a false "up".

## Add / change a service

1. Add a card to `config.yml` with `type: Ping`, `url:` (the link) and `endpoint: "/ping/<id>"`.
2. Add `location = /ping/<id> { proxy_pass http://<ip>:<port>/; }` inside the `/ping/` block in `nginx.conf`.
3. Deploy (below). Logos come from the [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) CDN (`https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/<name>.svg`). Otherwise use a Font Awesome 7 `icon:`.

## Deploy / re-deploy

The Proxmox MCP cannot exec into LXCs, so the bootstrap runs through the Proxmox host. You'll be asked for the **Proxmox root password twice**.

```powershell
powershell -ExecutionPolicy Bypass -File E:\GitHub\HA_Agent\services\homer\deploy.ps1
```

Re-running is safe and takes a few seconds. It is also the way to push `config.yml` changes.

## Upgrade Homer

1. Read the [release notes](https://github.com/bastienwirtz/homer/releases) for config changes.
2. Edit `HOMER_VERSION` and `HOMER_SHA256` in `bootstrap.sh`. The sha256 is the `digest` of `homer.zip` on the release page.
3. Run `deploy.ps1`. The previous release stays in `/opt/homer/releases/` for rollback. Repoint the `/opt/homer/www` symlink to roll back.

## Test locally (no LXC)

```bash
unzip homer.zip -d www && cp config.yml www/assets/
sed 's#/opt/homer/www#/usr/share/nginx/html#' nginx.conf > default.conf
docker run --rm -p 127.0.0.1:18090:80 -v "$PWD/www:/usr/share/nginx/html:ro" \
  -v "$PWD/default.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine
```
