# Immich Infrastructure — Knowledge Base

> **Status:** Version/library facts verified live 2026-11-08 (upgraded to v3.3.6). In-container details (compose layout, hwaccel) last inspected 2026-07-18.

## Quick reference

| Property | Value |
|---|---|
| URL | `http://192.168.68.82:2283` |
| Container | LXC **105**, hostname `immich`, node `HOME-LAB` |
| Autostart | `onboot=1` |
| Resources | 4 cores, 8192 MB RAM, 2048 MB swap |
| Disk | `local-lvm:vm-105-disk-0`, **640 GB** rootfs |
| Host OS | **Ubuntu 24.04 LTS (Noble Numbat)** |
| **Install method** | **Docker Compose** at `/opt/immich/` — *not* a community-scripts native install |
| Immich version | **v3.3.6** as of 2026-11-08 (pinned in `.env`) |
| Library size | 61,755 images + 1,504 videos = **63,259 assets** (2026-11-08) |
| Photo storage | `/opt/immich/photos` (`UPLOAD_LOCATION`) |
| DB storage | `/opt/immich/postgres` (`DB_DATA_LOCATION`) |
| Timezone | `Asia/Jerusalem` |

## Install method — Docker Compose (confirmed)

Files live in `/opt/immich/`: `docker-compose.yml`, `.env`, `hwaccel.transcoding.yml`.

⚠️ **A previous session guessed "community-scripts native install" from the LXC config (`ostype=ubuntu`, `/dev/dri` GID passthrough, `nesting=1`) and was wrong.** Those signals are ambiguous. It is Docker. Do not re-derive this from LXC config — it is written down here.

Four containers (as of 2026-11-08):

| Container | Image |
|---|---|
| `immich_server` | `ghcr.io/immich-app/immich-server:v3.3.6` |
| `immich_machine_learning` | `ghcr.io/immich-app/immich-machine-learning:v3.3.6` |
| `immich_postgres` | `ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0` (VectorChord, migrated 2026-07-18) |
| `immich_redis` | `redis:6.2-alpine` |

Only `immich_server` publishes a host port (`2283`). Postgres is internal to the Docker network only.

`.env` keys: `IMMICH_VERSION`, `UPLOAD_LOCATION`, `DB_DATA_LOCATION`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE_NAME`, `IMMICH_PORT`, `TZ`. (Credentials intentionally not recorded here — read them from `/opt/immich/.env`.)

### `IMMICH_VERSION` is pinned (was a floating `release` tag)

`.env` originally used `IMMICH_VERSION=release`, which jumps to the newest major on any `docker compose pull` (irreversible DB migrations). It is now pinned (`v3.3.6`). **Keep it pinned** — bump it deliberately per upgrade.

### Upgrade procedure (routine minor/patch)

1. `create_snapshot` on LXC 105 (`pre-immich-X-Y-Z`).
2. In the LXC shell: `cd /opt/immich`, `sed -i 's/^IMMICH_VERSION=.*/IMMICH_VERSION=vX.Y.Z/' .env`.
3. Pull **one service at a time** — ghcr.io rate-limits parallel layer pulls (`error from registry: retry-after … allowed: 44000/minute`, hit twice on 2026-11-08). Rerun on error; layers resume from cache:
   ```sh
   export COMPOSE_PARALLEL_LIMIT=1
   docker compose pull immich-server
   docker compose pull immich-machine-learning
   docker compose up -d
   ```
4. Verify with `immich_ping` + `immich_assets_statistics`. Delete the snapshot after a day or two.
5. Optional: `MACHINE_LEARNING_MODEL_REVISION=v2` in `.env` enables the newer ML models (becomes default in a later release).

## Host OS is irrelevant to Immich's version

Because this is Docker, the **Debian Bookworm → Trixie migration does not apply**. That requirement is specific to community-scripts *native* installs. Immich's containers ship their own base OS, so Ubuntu 24.04 Noble on the host imposes no ceiling on the Immich version. No dist-upgrade is needed — which also removes the `/dev/dri` GID-renumbering risk that a host OS upgrade would carry.

## Hardware acceleration

LXC-level passthrough (Proxmox config):

```
dev0 = /dev/dri/renderD128, gid=993    # render group — OpenVINO ML + transcoding
dev1 = /dev/dri/card1,      gid=44     # video group
features = nesting=1                    # required for Docker inside LXC
lxc.apparmor.profile = unconfined
lxc.cap.drop =                          # empty
```

Container-level mapping is in `/opt/immich/hwaccel.transcoding.yml`. The GIDs are hardcoded in the LXC config — if the host OS is ever upgraded, re-check `getent group render video` and update `dev0`/`dev1`, or hardware transcoding and ML break silently.

## Backup reality — read before planning any backup

**A full `vzdump` of this container does not fit on existing storage.** Both the photo library (`/opt/immich/photos`) and the database (`/opt/immich/postgres`) sit on the 640 GB container rootfs with no bind mount to separate storage.

| Storage | Type | Usage | Can hold vzdump? |
|---|---|---|---|
| `local-lvm` | lvmthin | 402 GB / 1.67 TB | No (block storage) |
| `local` | dir | 6.14 GB / 93.93 GB | Yes, but **far too small** |

Supported pattern:

1. **LVM-thin snapshot** — instant, near-free (1.27 TB free on `local-lvm`), rolls back container *and* photos together. Correct tool for upgrade rollback.
2. **Off-box `pg_dump`** — small, and covers what migrations actually endanger. A snapshot of a *running* container is only crash-consistent for Postgres, so the logical dump closes that gap.

⚠️ A thin snapshot is **not disaster recovery** — same physical disk. For real DR, add a NAS or Proxmox Backup Server target. Node had **zero backups** configured as of 2026-07-18.

Docker-native DB dump (no `psql` on the host — it only exists inside the container):

```sh
docker exec -t immich_postgres pg_dumpall --clean --if-exists -U immich > /root/immich-pre-v3.sql
```

## Version history & upgrade traps

| Date | Event |
|---|---|
| ~2026-05-01 | Images pulled; running v2.7.5 |
| 2026-07-18 | Snapshot `pre-immich-v3` created (first ever on this container). Step A: VectorChord swap (`pre-vectorchord`); Step B: v2.7.5 → v3.0.3 (`pre-immich-3-0-3`). |
| 2026-10-03 | v3.0.3 → v3.2.4 (snapshot `pre-immich-3-2-4`). |
| 2026-11-08 | v3.2.4 → v3.3.6 (snapshot `pre-immich-3-3-6`). Verified: 63,259 assets. v3.3.6 = ML-container onnxruntime telemetry disabled; v3.3.5 = security fix. v3.4.0 still rc — stay on stable. |

### pgvecto.rs → VectorChord (required for v3)

Current image `tensorchord/pgvecto-rs:pg14-v0.2.0` is the deprecated extension. Replacement for pg14:

```
ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0
```

This image bundles VectorChord **plus** pgvector and pgvecto.rs, so it can read existing backups from either extension.

- When switching images, **delete the old `command:` and `healthcheck:` lines** from the postgres service — the new image incorporates them. Leaving a stale `command:` that sets `shared_preload_libraries='vectors.so'` is the #1 cause of the post-upgrade failure in immich discussion #29577.
- **v3.0.1+ requires both `vchord.so` and `vectors.so` preloaded.** The official image handles this; only hand-rolled configs break.
- Startup reindex is normal — logs appear stuck at `Reindexing clip_index` / `Reindexing face_index`. At 62k assets expect minutes, not hours (the "very slow" warning applies above 100k). **Do not interrupt.**
- Optional `DB_STORAGE_TYPE: 'HDD'` if the underlying storage is spinning rust.
- **One-way:** after migrating you cannot downgrade below Immich 1.133.0.

### Concrete compose change (verified against the live 2026-07-18 file)

The `database:` service carried the stock *old* Immich block — a digest-pinned pgvecto.rs image, a `healthcheck:`, and a `command:` forcing `shared_preload_libraries=vectors.so` plus a `vectors` search_path. **All three go away**; the new image supplies them. The `shared_buffers` / `max_wal_size` / `wal_compression` tuning in that `command:` was stock old-Immich defaults, not local customization, so dropping it is correct — the new image sets its own.

Replace the whole `database:` service with:

```yaml
  database:
    container_name: immich_postgres
    image: ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_USER: ${DB_USERNAME}
      POSTGRES_DB: ${DB_DATABASE_NAME}
      POSTGRES_INITDB_ARGS: '--data-checksums'
    volumes:
      - ${DB_DATA_LOCATION}:/var/lib/postgresql/data
    shm_size: 128mb
    restart: always
```

Add `DB_STORAGE_TYPE: 'HDD'` to `environment:` only if the underlying storage is spinning disk.

### Two-step upgrade order (do not combine)

Decoupled so a failure identifies its own cause:

- **Step A** — swap only the Postgres image, stay pinned on `IMMICH_VERSION=v2.7.5`. v2.7.5 already supports VectorChord (added in 1.133.0) and auto-migrates on startup because `DB_VECTOR_EXTENSION` is unset. Verify smart search before proceeding.
- **Step B** — set `IMMICH_VERSION=v3.0.3`, pull, up.

Post-Step-A extension check:

```sh
docker exec -it immich_postgres psql -U immich -d immich -c "SELECT extname, extversion FROM pg_extension;"
docker exec -it immich_postgres psql -U immich -d immich -c "SHOW shared_preload_libraries;"
```

### Other v3 traps

- **Major versions are client-locked.** A v2 server will not talk to a v3 mobile app and vice versa. With a family of 5 on mobile, update everyone's app *before* cutting over or phones stop syncing.
- **v3 API breaking changes** (relevant to the `immich` MCP server, which may itself need updating): `/api/server/theme` and `/search/random` removed, asset `duration` changed from seconds to **milliseconds**, `deviceId`/`deviceAssetId` removed, star-rating minimum now 1, album owner moved to the `album_user` table, OAuth requires secure requests.

## Access notes

- **No LXC exec via MCP.** The proxmox MCP's `execute_vm_command` is qemu-guest-agent only — works on VMs (HA 102), not containers. Use `pct enter 105` from the Proxmox shell.
- **No SSH key configured** on 192.168.68.82 (port 22 open, returns `Permission denied (publickey,password)`). Installing a key would allow remote inspection without console access.

## Enabled features (as of v2.7.5 — not re-audited since)

Smart search, facial recognition, duplicate detection, map + reverse geocoding, trash, sidecar, password login.
Not enabled: OAuth, email, external import, config file.

## Verification via `immich` MCP

```
immich_ping                 # version + connectivity
immich_assets_statistics    # must not drop (63,259 total on 2026-11-08; grows with uploads)
immich_capabilities         # SmartSearch, FacialRecognition, DuplicateDetection
immich_search_smart         # real test that vector embeddings survived
immich_albums_list / immich_people_list
```

## Rollback

```
rollback_snapshot node='HOME-LAB' vmid='105' snapname='pre-immich-3-3-6' vm_type='lxc'
```

Existing snapshots (2026-11-08): `pre-immich-v3`, `pre-vectorchord`, `pre-immich-3-0-3`, `pre-immich-3-2-4`, `pre-immich-3-3-6`. The older ones are stale rollback points and could be pruned.

Delete the snapshot once an upgrade is confirmed good, so the thin pool stops accumulating divergence.
