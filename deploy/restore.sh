#!/usr/bin/env bash
# Restores a database backup made by deploy/backup.sh, replacing everything in
# the current database. The app is stopped while it runs and started after.
#
#   sudo /opt/liminal-homelab/deploy/restore.sh backups/liminal-20261120-033000.dump --yes
#
# The secret key in /etc/liminal/secret.key must be the one that was in use when
# the backup was made, or the stored credentials cannot be decrypted (targets
# then need their credentials entered again).
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh

file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "usage: $0 <backup file> --yes"
  exit 2
fi
if [ "${2:-}" != "--yes" ]; then
  echo "This replaces ALL data of $BRAND_NAME with the contents of $file."
  echo "Make a backup of the current state first (deploy/backup.sh), then run again with --yes."
  exit 1
fi
# Read the file before anything is stopped.
docker compose exec -T db pg_restore --list < "$file" > /dev/null || { echo "ERROR: $file is not a readable backup"; exit 1; }

echo "Stopping the app"
docker compose stop app
echo "Restoring $file"
docker compose exec -T db psql -U liminal -d postgres -q -v ON_ERROR_STOP=1 \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'liminal' AND pid <> pg_backend_pid();" > /dev/null
docker compose exec -T db dropdb -U liminal liminal
docker compose exec -T db createdb -U liminal -O liminal liminal
docker compose exec -T db pg_restore -U liminal -d liminal --no-owner --exit-on-error < "$file"
echo "Starting the app"
docker compose start app

# shellcheck disable=SC1091
[ -f .env ] && . ./.env
PORT="${LIMINAL_HTTPS_PORT:-443}"
for _ in $(seq 1 60); do
  if curl -fsSk "https://127.0.0.1:$PORT/api/v1/health" >/dev/null 2>&1; then
    echo "$BRAND_NAME is running again with the restored data."
    exit 0
  fi
  sleep 2
done
echo "The app did not answer after the restore. Look at: docker compose logs app"
exit 1
