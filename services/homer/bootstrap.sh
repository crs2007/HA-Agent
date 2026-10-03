#!/usr/bin/env bash
# Homer bootstrap for LXC 107 (Debian 13). Idempotent — safe to re-run.
#
# Run as root INSIDE the LXC, from the directory holding this repo's services/homer files:
#   bash bootstrap.sh
#
# What it does:
#   1. Installs nginx + unzip (apt)
#   2. Downloads the pinned Homer release zip (sha256-verified) into /opt/homer/releases/<ver>
#      and points /opt/homer/www at it
#   3. Installs config.yml into the web root and the nginx site, reloads nginx
#   4. Verifies / and /assets/config.yml answer 200
set -euo pipefail

HOMER_VERSION="${HOMER_VERSION:-v26.08.3}"
HOMER_SHA256="${HOMER_SHA256:-c5183d2ca2c596d56a44e98e8068084576b54ee2e7502f553dd52168999bc858}"

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR=/opt/homer
REL_DIR="${APP_DIR}/releases/${HOMER_VERSION}"

# pct exec passes the host's LANG (en_US.UTF-8), which the template lacks -> perl/apt locale spam
export LC_ALL=C.UTF-8 LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive

log() { printf '\n==> %s\n' "$*"; }

# --- 1. Packages -----------------------------------------------------------
if ! command -v nginx >/dev/null 2>&1 || ! command -v unzip >/dev/null 2>&1; then
  log "Installing nginx + unzip"
  apt-get update -q
  apt-get install -y -q nginx unzip curl ca-certificates
  systemctl enable nginx
else
  log "nginx already installed: $(nginx -v 2>&1)"
fi

# --- 2. Homer release ------------------------------------------------------
if [ ! -f "${REL_DIR}/index.html" ]; then
  log "Downloading Homer ${HOMER_VERSION}"
  tmp="$(mktemp -d)"
  trap 'rm -rf "${tmp}"' EXIT
  curl -fsSL -o "${tmp}/homer.zip" \
    "https://github.com/bastienwirtz/homer/releases/download/${HOMER_VERSION}/homer.zip"
  echo "${HOMER_SHA256}  ${tmp}/homer.zip" | sha256sum -c -
  install -d "${REL_DIR}"
  unzip -q -o "${tmp}/homer.zip" -d "${REL_DIR}"
else
  log "Homer ${HOMER_VERSION} already present"
fi
ln -sfn "${REL_DIR}" "${APP_DIR}/www"

# --- 3. Config + nginx site ------------------------------------------------
log "Installing config.yml and nginx site"
install -m 0644 "${SRC_DIR}/config.yml" "${REL_DIR}/assets/config.yml"
install -m 0644 "${SRC_DIR}/config.yml" "${APP_DIR}/config.yml"   # copy kept outside the release dir
install -m 0644 "${SRC_DIR}/nginx.conf" /etc/nginx/sites-available/homer
ln -sfn /etc/nginx/sites-available/homer /etc/nginx/sites-enabled/homer
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx || systemctl restart nginx

# --- 4. Verify -------------------------------------------------------------
# `systemctl reload` returns before the new workers take over (old ones may still serve
# Debian's default site for a moment), so retry for up to ~10 s before failing.
log "Verifying"
for path in / /assets/config.yml; do
  for _ in $(seq 1 20); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1${path}")"
    [ "${code}" = "200" ] && break
    sleep 0.5
  done
  echo "  ${path} -> ${code}"
  [ "${code}" = "200" ] || { echo "FAILED: ${path} returned ${code}" >&2; exit 1; }
done

# Old releases: keep the current one plus one previous
ls -1dt "${APP_DIR}"/releases/* 2>/dev/null | tail -n +3 | xargs -r rm -rf

ip="$(hostname -I | awk '{print $1}')"
log "Done. Homer ${HOMER_VERSION}: http://${ip}/"
