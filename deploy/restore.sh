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
# Nobody may be connected to a database that is renamed or dropped: only the ones named are cut off, so the running
# app keeps its own connections while a leftover copy, or the old database after a good restore, is dropped.
disconnect() {
  local names
  names="$(printf "'%s'," "$@")"
  sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (${names%,}) AND pid <> pg_backend_pid();" > /dev/null
}
# Jobs that are running or waiting for their next step in a database: a swap would cut them off halfway.
busy_jobs() { value "$1" "SELECT count(*) FROM jobs WHERE status IN ('running', 'waiting')" 2>/dev/null || echo 0; }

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
  if exists "$DB"; then
    echo "If the app runs well on its current database and you no longer need it:"
    echo "  docker compose exec db dropdb -U liminal $OLD"
  else
    echo "There is no database named $DB now, so this is the one the app had. Put it back and start the app:"
    echo "  docker compose exec db psql -U liminal -d postgres -c 'ALTER DATABASE $OLD RENAME TO $DB'"
    echo "  docker compose start app"
  fi
  exit 1
fi
known="$(newest_known)"
[ -n "$known" ] || { echo "ERROR: could not read which migrations this code has (server/drizzle/meta/_journal.json). Nothing was changed."; exit 1; }
# Item 62 (the review): a swap stops the app, and a job in the middle of a change would be cut off on its machine.
busy="$(busy_jobs "$DB")"
if [ "$busy" != 0 ]; then
  echo "ERROR: $busy job(s) are running or waiting for their next step. A restore now would cut them off halfway, on"
  echo "their machines. Nothing was changed. Wait until they have finished (Jobs in the app), then restore."
  exit 1
fi

# A half-loaded copy from an interrupted run is never data anyone needs: it is made again.
if exists "$NEW"; then disconnect "$NEW"; sql "DROP DATABASE $NEW"; fi
if exists "$FAILED"; then disconnect "$FAILED"; sql "DROP DATABASE $FAILED"; fi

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
# Item 62 (the review): a nightly backup often catches a job in the middle (the backup runs inside the default
# windows). Restored as it is, the job would carry on at once from a step its machine has long left behind. It is
# stopped in the copy before the app sees it, its safety net kept for a week; a job that had not started is cancelled.
stopped="$(value "$NEW" "SELECT count(*) FROM jobs WHERE status IN ('queued', 'running', 'waiting')")"
if [ "$stopped" != 0 ]; then
  docker compose exec -T db psql -U liminal -d "$NEW" -q -1 -v ON_ERROR_STOP=1 \
    -c "UPDATE job_steps SET status = 'failed', finished_at = now(), error = 'Stopped by a restore of the database: the backup was made while this step ran. Check the machine.' WHERE status = 'running' AND job_id IN (SELECT id FROM jobs WHERE status IN ('running', 'waiting'))" \
    -c "UPDATE job_steps SET status = 'skipped' WHERE status = 'pending' AND job_id IN (SELECT id FROM jobs WHERE status IN ('queued', 'running', 'waiting'))" \
    -c "UPDATE safety_nets SET expires_at = greatest(expires_at, now() + interval '7 days') WHERE deleted_at IS NULL AND job_id IN (SELECT id FROM jobs WHERE status IN ('running', 'waiting'))" \
    -c "UPDATE jobs SET status = CASE WHEN started_at IS NULL THEN 'cancelled' ELSE 'stopped' END, finished_at = now(), lease_owner = NULL, lease_until = NULL, summary = CASE WHEN started_at IS NULL THEN 'Cancelled by a restore of the database: it had not started when the backup was made' ELSE 'Stopped by a restore of the database: the backup was made while it ran, so its machine may be in another state. Check the machine; its safety net is kept for a week' END WHERE status IN ('queued', 'running', 'waiting')"
  echo "$stopped job(s) were in progress when the backup was made: stopped (or, not started, cancelled) in the restored copy."
fi

# ---- the swap ------------------------------------------------------------------------------------------------------
# From here until the end, a failure or an interruption puts the old database back and starts the app on it.
phase=swapping
go_back() {
  set +e
  # Item 62 (the review): going back must finish. A second Ctrl-C, or a dropped SSH session, would otherwise cut it off
  # and leave the app stopped, or with no database named $DB at all.
  trap '' INT TERM HUP
  phase=back
  echo "Going back to the database the app had before the restore"
  docker compose stop app
  disconnect "$DB" "$NEW" "$OLD" "$FAILED"
  local had=yes
  if exists "$OLD"; then
    if exists "$DB"; then sql "ALTER DATABASE $DB RENAME TO $FAILED"; fi
    sql "ALTER DATABASE $OLD RENAME TO $DB"
  elif exists "$DB"; then
    # There was no database before the restore (the swap only renamed the copy): nothing to go back to, so it stays.
    had=no
  fi
  if exists "$FAILED"; then sql "DROP DATABASE $FAILED"; fi
  if exists "$NEW"; then sql "DROP DATABASE $NEW"; fi
  docker compose start app
  if [ "$had" = no ]; then
    echo "There was no database before the restore, so the restored copy stays as $DB. Look at: docker compose logs app"
  elif healthy; then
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

busy="$(busy_jobs "$DB")"
if [ "$busy" != 0 ]; then
  phase=refused
  sql "DROP DATABASE $NEW" || true
  echo "ERROR: a job started while the backup was loading. Nothing was changed; restore again when it has finished."
  exit 1
fi
echo "Stopping the app"
docker compose stop app
disconnect "$DB" "$NEW"
if exists "$DB"; then
  sql "ALTER DATABASE $DB RENAME TO $OLD"
else
  # Item 62 (the review): nothing to keep (the old restore.sh could leave this behind): the backup becomes the database.
  echo "There is no database named $DB now: the restored copy becomes it."
fi
sql "ALTER DATABASE $NEW RENAME TO $DB"
echo "Starting the app on the restored database"
docker compose start app
if healthy; then
  phase=finished
  if exists "$OLD"; then
    disconnect "$OLD"
    sql "DROP DATABASE $OLD" || echo "WARNING: the database from before the restore is still there as $OLD; drop it with: docker compose exec db dropdb -U liminal $OLD"
  fi
  echo "$BRAND_NAME is running again with the restored data (its own check says ok)."
  exit 0
fi
echo "ERROR: the app did not pass its own check on the restored database: $HEALTH_WHY."
go_back
exit 1
