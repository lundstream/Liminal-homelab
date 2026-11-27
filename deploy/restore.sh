#!/usr/bin/env bash
# Restores a database backup made by deploy/backup.sh, replacing everything in
# the current database.
#
#   sudo /opt/liminal-homelab/deploy/restore.sh backups/liminal-20261120-033000.dump --yes
#
# The database that works is never removed before its replacement has been shown
# to work (item 59b, D-221). The backup is loaded into a new database next to the
# current one while the app keeps running; a backup that does not load, or that
# was made by a newer version than this code, is refused there and nothing has
# changed. Only then the app stops for a moment, the two databases swap names and
# the app starts on the restored one. When it passes its own health check, the
# old database is dropped. When it does not, the app goes back to the old one and
# this script says so. If the script is interrupted after the swap, it puts the
# old database back on its way out.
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

DB=liminal
NEW=liminal_restore
OLD=liminal_before_restore
FAILED=liminal_failed_restore
# shellcheck disable=SC1091
[ -f .env ] && . ./.env
PORT="${LIMINAL_HTTPS_PORT:-443}"
# Up to this many seconds for the app's own check to say "ok" after a start.
HEALTH_WAIT="${HEALTH_WAIT:-240}"

sql() { docker compose exec -T db psql -U liminal -d postgres -q -v ON_ERROR_STOP=1 -c "$1"; }
value() { docker compose exec -T db psql -U liminal -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"; }
exists() { [ "$(value postgres "SELECT 1 FROM pg_database WHERE datname = '$1'")" = "1" ]; }
# Nobody may be connected to a database that is renamed or dropped.
disconnect() { sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$DB', '$NEW', '$OLD', '$FAILED') AND pid <> pg_backend_pid();" > /dev/null; }

# The app's own check (/api/v1/health, selfCheck): "ok" only when the API answers, every migration of this version is
# applied, the database is not from a newer version, and the background work has run. Sets HEALTH_WHY otherwise.
HEALTH_WHY=""
healthy() {
  local body
  for _ in $(seq 1 $((HEALTH_WAIT / 3))); do
    body="$(curl -fsSk --max-time 10 "https://127.0.0.1:$PORT/api/v1/health" 2>/dev/null || true)"
    if printf '%s' "$body" | grep -q '"selfCheck":"ok"'; then return 0; fi
    if [ -n "$body" ]; then
      HEALTH_WHY="its own check says: $(printf '%s' "$body" | sed -n 's/.*"selfCheck":"\([^"]*\)".*/\1/p' | head -1)"
    else
      HEALTH_WHY="the API does not answer"
    fi
    sleep 3
  done
  return 1
}

# The newest migration this code knows: from the running app's image (the code that will run), or the checkout.
newest_known() {
  local journal
  journal="$(docker compose exec -T app cat /app/server/drizzle/meta/_journal.json 2>/dev/null || cat server/drizzle/meta/_journal.json)"
  printf '%s' "$journal" | grep -o '"when": *[0-9]*' | grep -o '[0-9]*$' | sort -n | tail -n 1
}

# ---- before anything changes -------------------------------------------------------------------------------------
docker compose exec -T db pg_restore --list < "$file" > /dev/null || { echo "ERROR: $file is not a readable backup. Nothing was changed."; exit 1; }
if exists "$OLD"; then
  echo "ERROR: a database named $OLD is left from an earlier restore that did not finish, and it may be the only copy"
  echo "of the data from before it. Nothing was changed. Look at it before anything else, for example:"
  echo "  docker compose exec db psql -U liminal -d $OLD -c 'SELECT count(*) FROM targets'"
  echo "If the app runs well on its current database and you no longer need it:"
  echo "  docker compose exec db dropdb -U liminal $OLD"
  exit 1
fi
known="$(newest_known)"
[ -n "$known" ] || { echo "ERROR: could not read which migrations this code has (server/drizzle/meta/_journal.json). Nothing was changed."; exit 1; }

# A half-loaded copy from an interrupted run is never data anyone needs: it is made again.
if exists "$NEW"; then disconnect; sql "DROP DATABASE $NEW"; fi
if exists "$FAILED"; then disconnect; sql "DROP DATABASE $FAILED"; fi

echo "Loading $file into a new database next to the current one (the app keeps running)"
sql "CREATE DATABASE $NEW OWNER liminal"
if ! docker compose exec -T db pg_restore -U liminal -d "$NEW" --no-owner --exit-on-error < "$file"; then
  sql "DROP DATABASE $NEW" || true
  echo "ERROR: $file could not be loaded (pg_restore's own words are above). Nothing was changed:"
  echo "$BRAND_NAME runs on the database it had."
  exit 1
fi
# A backup from a newer version has migrations this code does not know: the old code on a newer schema is refused.
newest="$(value "$NEW" "SELECT coalesce(max(created_at), 0) FROM drizzle.__drizzle_migrations" 2>/dev/null || true)"
if [ -z "$newest" ]; then
  sql "DROP DATABASE $NEW" || true
  echo "ERROR: $file has no migration table, so it is not a backup of $BRAND_NAME's database. Nothing was changed."
  exit 1
fi
if [ "$newest" -gt "$known" ]; then
  sql "DROP DATABASE $NEW" || true
  echo "ERROR: $file was made by a newer version of $BRAND_NAME than the code here (its newest migration is"
  echo "$(date -u -d "@$((newest / 1000))" '+%Y-%m-%d %H:%M UTC'), this code's is $(date -u -d "@$((known / 1000))" '+%Y-%m-%d %H:%M UTC'))."
  echo "Nothing was changed. Update the code first (git pull, deploy/update.sh), then restore it."
  exit 1
fi

# ---- the swap ------------------------------------------------------------------------------------------------------
# From here until the end, a failure or an interruption puts the old database back and starts the app on it.
phase=swapping
go_back() {
  set +e
  echo "Going back to the database the app had before the restore"
  docker compose stop app
  disconnect
  if exists "$OLD"; then
    if exists "$DB"; then sql "ALTER DATABASE $DB RENAME TO $FAILED"; fi
    sql "ALTER DATABASE $OLD RENAME TO $DB"
  fi
  if exists "$FAILED"; then sql "DROP DATABASE $FAILED"; fi
  if exists "$NEW"; then sql "DROP DATABASE $NEW"; fi
  docker compose start app
  if healthy; then
    echo "$BRAND_NAME runs again on the database it had before. The backup was NOT restored; $file is unchanged."
  else
    echo "WARNING: $BRAND_NAME does not pass its own check on the database it had either ($HEALTH_WHY)."
    echo "Look at: docker compose logs app"
  fi
}
# shellcheck disable=SC2317  # run by the trap below
on_exit() {
  local code=$?
  if [ "$phase" = swapping ]; then
    echo "The restore was interrupted after the app was stopped."
    go_back
    exit 1
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT TERM HUP

echo "Stopping the app"
docker compose stop app
disconnect
sql "ALTER DATABASE $DB RENAME TO $OLD"
sql "ALTER DATABASE $NEW RENAME TO $DB"
echo "Starting the app on the restored database"
docker compose start app
if healthy; then
  phase=finished
  disconnect
  sql "DROP DATABASE $OLD" || echo "WARNING: the database from before the restore is still there as $OLD; drop it with: docker compose exec db dropdb -U liminal $OLD"
  echo "$BRAND_NAME is running again with the restored data (its own check says ok)."
  exit 0
fi
phase=back
echo "ERROR: the app did not pass its own check on the restored database: $HEALTH_WHY."
go_back
exit 1
