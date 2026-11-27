#!/usr/bin/env bash
# Updates the app to the code in this directory. The documented update path:
#
#   cd /opt/liminal-homelab
#   sudo git pull          # or unpack a newer release over this directory
#   sudo ./deploy/update.sh
#
# It backs up the database first, rebuilds the image, restarts the stack (the
# app applies database migrations when it starts) and waits until it answers.
# To go back: check out the previous version, run this script again, and if the
# database must go back too, restore the backup it made (deploy/restore.sh).
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh
[ -f .env ] || { echo "ERROR: .env not found; run deploy/install.sh first"; exit 1; }
# shellcheck disable=SC1091
. ./.env
PORT="${LIMINAL_HTTPS_PORT:-443}"

version_of() { curl -fsSk "https://127.0.0.1:$PORT$1" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true; }
# Versions before the API moved to /api/v1 answer on /api/health.
before="$(version_of /api/v1/health)"
[ -n "$before" ] || before="$(version_of /api/health)"
echo "==> Backing up the database first"
./deploy/backup.sh
echo "==> Building the image"
# Item 38: the image says what it was built from (Settings, This app).
LIMINAL_COMMIT="$(git rev-parse HEAD 2>/dev/null || true)"
LIMINAL_BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export LIMINAL_COMMIT LIMINAL_BUILT_AT
docker compose build --pull
echo "==> Restarting"
docker compose up -d

for _ in $(seq 1 90); do
  after="$(version_of /api/v1/health)"
  if [ -n "$after" ]; then
    echo "$BRAND_NAME updated: ${before:-unknown} -> $after"
    bash ./deploy/lib/record-running.sh || echo "WARNING: could not record what runs; the app shows it as not recorded"
    # Item 56: the updater the app can ask to update itself (docs/self-update.md), installed or refreshed.
    if [ -d /run/systemd/system ]; then bash ./deploy/self-update.sh install-units || echo "WARNING: the self-update could not be set up"; fi
    # Each build leaves layers behind; on the README's 20 GB VM ten updates left 3.9 GB of
    # build cache (found on the lab). Only images nothing uses and cache older than a day go.
    echo "==> Removing old build layers and unused images"
    docker image prune -f >/dev/null 2>&1 || true
    docker builder prune -f --filter until=24h >/dev/null 2>&1 || true
    exit 0
  fi
  sleep 2
done
echo "The app did not answer after the update. Look at: docker compose logs app"
exit 1
