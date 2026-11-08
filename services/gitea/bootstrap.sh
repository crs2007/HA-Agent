#!/usr/bin/env bash
# Gitea bootstrap for LXC 106 (Debian 13). Idempotent — safe to re-run.
#
# Run as root INSIDE the LXC, from the directory holding this repo's services/gitea files:
#   bash bootstrap.sh
#
# What it does:
#   1. Installs Docker Engine + compose plugin (official apt repo)
#   2. Syncs compose files to /opt/gitea, creates .env from env.example if missing
#   3. Starts Gitea and waits for /api/healthz
#   4. Creates admin user 'sharon' (random password, must change on first login) if absent
#   5. Generates a runner registration token into .env and starts act_runner
#   6. Installs daily `gitea dump` cron (keeps last 7 locally, 30 days on Google Drive)
#   7. Installs weekly (Sun 04:15) filtered Docker prune cron for CI cache/images
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR=/opt/gitea
ADMIN_USER="${ADMIN_USER:-sharon}"
ADMIN_EMAIL="${ADMIN_EMAIL:-sharon@gitea.local}"
# Admin password: $GITEA_ADMIN_PASSWORD, or an "admin-password" file next to this script
# (pushed by deploy.ps1 from the repo .env GITEA_PASSWORD; deleted as soon as it is read).
if [ -z "${GITEA_ADMIN_PASSWORD:-}" ] && [ -f "${SRC_DIR}/admin-password" ]; then
  GITEA_ADMIN_PASSWORD="$(tr -d '\r\n' < "${SRC_DIR}/admin-password")"
  rm -f "${SRC_DIR}/admin-password"
fi

log() { printf '\n==> %s\n' "$*"; }

# --- 1. Docker -------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  log "Installing Docker Engine"
  apt-get update -q
  apt-get install -y -q ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  codename="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian ${codename} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
  systemctl enable --now docker
else
  log "Docker already installed: $(docker --version)"
fi

# --- 2. Files --------------------------------------------------------------
log "Syncing files to ${APP_DIR}"
install -d "${APP_DIR}" "${APP_DIR}/data" "${APP_DIR}/runner-data"
if [ "${SRC_DIR}" != "${APP_DIR}" ]; then
  install -m 0644 "${SRC_DIR}/docker-compose.yml" "${SRC_DIR}/runner-config.yaml" "${SRC_DIR}/env.example" "${APP_DIR}/"
  install -m 0755 "${SRC_DIR}/bootstrap.sh" "${APP_DIR}/"
fi
[ -f "${APP_DIR}/.env" ] || install -m 0600 "${APP_DIR}/env.example" "${APP_DIR}/.env"
chown 1000:1000 "${APP_DIR}/data"
cd "${APP_DIR}"

# --- 3. Gitea --------------------------------------------------------------
log "Starting Gitea"
docker compose up -d gitea
for i in $(seq 1 60); do
  if curl -fsS http://localhost:3000/api/healthz >/dev/null 2>&1; then break; fi
  [ "$i" = 60 ] && { echo "Gitea did not become healthy"; docker compose logs --tail 50 gitea; exit 1; }
  sleep 2
done
echo "Gitea healthy: $(curl -fsS http://localhost:3000/api/v1/version)"

gitea_cli() { docker exec -u git gitea gitea "$@"; }

# --- 4. Admin --------------------------------------------------------------
if gitea_cli admin user list --admin | awk 'NR>1 {print $2}' | grep -qx "${ADMIN_USER}"; then
  if [ -n "${GITEA_ADMIN_PASSWORD:-}" ]; then
    log "Admin '${ADMIN_USER}' exists — setting password from GITEA_PASSWORD"
    gitea_cli admin user change-password --username "${ADMIN_USER}" \
      --password "${GITEA_ADMIN_PASSWORD}" --must-change-password=false
  else
    log "Admin '${ADMIN_USER}' already exists"
  fi
elif [ -n "${GITEA_ADMIN_PASSWORD:-}" ]; then
  log "Creating admin '${ADMIN_USER}' with password from GITEA_PASSWORD"
  gitea_cli admin user create --admin --username "${ADMIN_USER}" --email "${ADMIN_EMAIL}" \
    --password "${GITEA_ADMIN_PASSWORD}" --must-change-password=false
else
  log "Creating admin '${ADMIN_USER}' — NOTE THE PASSWORD BELOW (must change on first login)"
  gitea_cli admin user create --admin --username "${ADMIN_USER}" --email "${ADMIN_EMAIL}" \
    --random-password --must-change-password
fi

# --- 5. Runner -------------------------------------------------------------
if ! grep -qE '^GITEA_RUNNER_REGISTRATION_TOKEN=.+' .env; then
  log "Generating runner registration token"
  token="$(gitea_cli actions generate-runner-token | tail -n1 | tr -d '[:space:]')"
  sed -i "s|^GITEA_RUNNER_REGISTRATION_TOKEN=.*|GITEA_RUNNER_REGISTRATION_TOKEN=${token}|" .env
fi
log "Starting act_runner"
# --force-recreate: compose won't notice runner-config.yaml changes, and `install` swaps the
# file's inode so the old bind mount would keep serving the stale config
docker compose --profile runner up -d --force-recreate runner

# --- 6. Backups ------------------------------------------------------------
log "Installing daily gitea dump cron (+ rclone for off-box copy)"
command -v cron >/dev/null 2>&1 && command -v rclone >/dev/null 2>&1 || apt-get install -y -q cron rclone
cat > /usr/local/sbin/gitea-dump.sh <<'EOF'
#!/usr/bin/env bash
# Daily Gitea dump -> /opt/gitea/data/backups (/data/backups in the container), keep last 7 locally.
# Off-box: if an rclone remote named "gdrive" is configured (see README "Google Drive backup"),
# upload the new dump to gdrive:$REMOTE_DIR and prune copies older than 30 days.
set -euo pipefail
LOCAL=/opt/gitea/data/backups
REMOTE="${GITEA_BACKUP_REMOTE:-gdrive:Backups/gitea}"

docker exec -u git -w /data/backups gitea gitea dump -c /data/gitea/conf/app.ini --type zip
ls -1t "$LOCAL"/gitea-dump-*.zip 2>/dev/null | tail -n +8 | xargs -r rm -f

if rclone listremotes 2>/dev/null | grep -qx "${REMOTE%%:*}:"; then
  latest="$(ls -1t "$LOCAL"/gitea-dump-*.zip | head -n1)"
  rclone copy "$latest" "$REMOTE" --log-level INFO
  rclone delete "$REMOTE" --min-age 30d --include 'gitea-dump-*.zip' --log-level INFO
  echo "$(date -Is) uploaded $(basename "$latest") to $REMOTE"
else
  echo "$(date -Is) rclone remote '${REMOTE%%:*}' not configured — local dump only"
fi
EOF
chmod 0755 /usr/local/sbin/gitea-dump.sh
install -d -o 1000 -g 1000 "${APP_DIR}/data/backups"
echo "30 3 * * * root /usr/local/sbin/gitea-dump.sh >> /var/log/gitea-dump.log 2>&1" > /etc/cron.d/gitea-dump

# --- 7. CI disk hygiene ----------------------------------------------------
# CI image builds fill the Docker cache. Weekly filtered prune keeps a warm build cache
# (full `system prune -af` would make every next build cold). Never touches volumes.
log "Installing weekly Docker prune cron"
cat > /usr/local/sbin/docker-ci-prune.sh <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
echo "$(date -Is) before: $(df -h / | awk 'NR==2 {print $5" used, "$4" free"}')"
docker container prune -f --filter until=24h
docker image prune -af --filter until=72h
docker builder prune -f --filter until=168h --keep-storage 15GB
echo "$(date -Is) after:  $(df -h / | awk 'NR==2 {print $5" used, "$4" free"}')"
EOF
chmod 0755 /usr/local/sbin/docker-ci-prune.sh
echo "15 4 * * 0 root /usr/local/sbin/docker-ci-prune.sh >> /var/log/docker-ci-prune.log 2>&1" > /etc/cron.d/docker-ci-prune

log "Done."
docker compose --profile runner ps
echo
echo "Web:  $(grep ^GITEA_ROOT_URL= .env | cut -d= -f2-)"
echo "SSH:  ssh://git@$(grep ^GITEA_DOMAIN= .env | cut -d= -f2-):$(grep ^GITEA_SSH_PORT= .env | cut -d= -f2-)/<owner>/<repo>.git"
