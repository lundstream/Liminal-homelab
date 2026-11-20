#!/usr/bin/env bash
# Backs up the app's database to backups/liminal-YYYYmmdd-HHMMSS.dump (pg_dump
# custom format), checks that the file can be read back, and keeps the newest
# $KEEP backups (default 14). Run from anywhere, as root or a docker-group user:
#
#   sudo /opt/liminal-homelab/deploy/backup.sh
#
# The secret key (/etc/liminal/secret.key) is NOT in the backup. Keep a copy of
# it elsewhere: without it, the credentials in a backup cannot be decrypted.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh
KEEP="${KEEP:-14}"

install -m 0700 -d backups
name="backups/liminal-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U liminal -d liminal -Fc > "$name.part"
# A dump that pg_restore cannot list is not a backup.
docker compose exec -T db pg_restore --list < "$name.part" > /dev/null
mv "$name.part" "$name"
chmod 0600 "$name"

# Keep the newest $KEEP. The names carry the time, so they sort by age.
shopt -s nullglob
all=(backups/liminal-*.dump)
mapfile -t old < <(printf '%s\n' "${all[@]}" | sort -r | tail -n +"$((KEEP + 1))")
for f in "${old[@]}"; do [ -n "$f" ] && rm -f -- "$f"; done

echo "$BRAND_NAME: database backup written to $(pwd)/$name ($(du -h "$name" | cut -f1)); keeping the newest $KEEP."
