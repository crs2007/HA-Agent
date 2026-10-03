# Homer Infrastructure — Knowledge Base

> **Status:** LXC 107 created 2026-10-03 (running, IP 192.168.68.40). Config tested locally (nginx:alpine + Playwright, 21/22 probes up). **Pending first `deploy.ps1` run** (needs the Proxmox root password). Update this line to "Verified live <date>" once `http://192.168.68.40/` loads.

Static start page linking every home-lab service, with a live up/down dot per card. Source: `services/homer/` (see its README for add/deploy/upgrade steps).

## Quick reference

| Property | Value |
|---|---|
| URL | `http://192.168.68.40/` (port 80) |
| Container | LXC **107**, hostname `homer`, node `HOME-LAB` |
| Autostart | `onboot=1` |
| Resources | 1 core, 512 MB RAM, 256 MB swap |
| Disk | `local-lvm`, 4 GB rootfs |
| Host OS | Debian 13 (trixie), unprivileged, `nesting=1` |
| Install method | Native nginx + Homer release zip (no Docker) |
| Version | Homer **v26.08.3** (sha256-pinned in `bootstrap.sh`) |
| Paths | `/opt/homer/www` → `/opt/homer/releases/<ver>`; config at `www/assets/config.yml`; site at `/etc/nginx/sites-available/homer` |
| MAC | `BC:24:11:38:1C:03` (DHCP; reservation recommended) |

## Health probes

Each card's `endpoint: /ping/<id>` points at nginx on the same origin, which proxies to the service. Homer's own Ping is a CORS fetch and fails against apps that send no CORS headers.
- Any upstream answer below 500 counts as up. nginx returns a 3xx or 4xx as a 204.
- Unreachable gives 502/504 (red).
- An unknown id gives 410.
- ⚠️ Locations MUST be exact-match with no trailing slash. A prefix location ending in `/` makes nginx send a 301, which the error_page rule masks as up. Every card read online before this was fixed.

## Covered services (2026-10-03)

| Group | Services |
|---|---|
| Home Automation | HA (VM 102), SLZB-06M .189, SLZB-06 .188, Keep Scanner (Pi .167:8099) |
| Cameras & Media | Frigate (LXC 100 :5000), Immich (LXC 105 :2283), Portainer (LXC 100 :9443) |
| Network & Infra | Proxmox :8006, Pi-hole (LXC 101), NPM (LXC 104 :81), Gitea (LXC 106 :3000), Router .1 |
| AI & Agents | Tix :3001, Hermes :9119, Voicebox :17600/:17601 (PC .246), Ollama (LXC 103 :11434) |
| Projects | Hebrew Cookbook :8080, School Hours Schedule :5173, OmniVoice :3900 (PC .246) |
| Devices | AWTRIX 3 .143, Spray (ESPHome) .146, ESPHome integration page in HA |

## Known gaps

- **School Hours Schedule** shows offline from the LAN. Its compose binds `127.0.0.1:5173`, the web bundle bakes in `VITE_GATEWAY_URL=http://localhost:6100`, and CORS allows only localhost. Making it LAN-reachable means rebinding web + gateway, rebuilding the web image with the LAN gateway URL, and widening CORS. That hasn't been done.
- **OmniVoice** is LAN-exposed through `ports: !override ["3900:3900"]` in the untracked local `VoiceStudio/deploy/docker-compose.maayan.yml`. Bring it up with both `-f` files and `--profile cpu`. Using the base file alone reverts it to loopback.
- Windows PC services depend on the PC being on. If it's off, those cards show red.
