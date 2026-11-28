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
# changed. Only then the app stops for a moment, the two databases swap names in
# one transaction and the app starts on the restored one. When it passes its own
# health check, the old database is dropped. When it does not, the app goes back
# to the old one and this script says so. If the script is interrupted, it puts
# the old database back on its way out; if it is killed, running it again says
# what it found and how to go on (item 64b). One restore runs at a time.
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

# Item 64b: one restore at a time on this machine. A second one would load, swap and drop under the first.
LOCK="${RESTORE_LOCK:-/run/lock/liminal-homelab-restore.lock}"
mkdir -p "$(dirname "$LOCK")"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "ERROR: another restore is running on this machine (it holds $LOCK). Nothing was changed: wait until it has ended."
  exit 1
fi

sql() { docker compose exec -T db psql -U liminal -d postgres -q -v ON_ERROR_STOP=1 -c "$1"; }
# Several statements in one transaction: all of them happen, or none (item 64b: two renames are never split).
sql_tx() {
  local args=() s
  for s in "$@"; do args+=(-c "$s"); done
  docker compose exec -T db psql -U liminal -d postgres -q -1 -v ON_ERROR_STOP=1 "${args[@]}"
}
value() { docker compose exec -T db psql -U liminal -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"; }
exists() { [ "$(value postgres "SELECT 1 FROM pg_database WHERE datname = '$1'")" = "1" ]; }
# What a restore wrote on a database when it made or renamed it (COMMENT ON DATABASE), or nothing.
note_of() { value postgres "SELECT coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = '$1'" 2>/dev/null || true; }
note() { sql "COMMENT ON DATABASE $1 IS '$(printf '%s' "$2" | tr -cd 'A-Za-z0-9 .,:/_()-')'" > /dev/null; }
app_running() { [ -n "$(docker compose ps --status running -q app 2>/dev/null)" ]; }
# Nobody may be connected to a database that is renamed or dropped: only the ones named are cut off, so the running
# app keeps its own connections while a leftover copy, or the old database after a good restore, is dropped.
disconnect() {
  local names
  names="$(printf "'%s'," "$@")"
  sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (${names%,}) AND pid <> pg_backend_pid();" > /dev/null
}
# Jobs that are running or waiting for their next step in the app's database: a swap would cut them off halfway.
# Item 64a: a query that fails is a reason to stop, never "none" (prints nothing and returns non-zero then).
busy_jobs() {
  # Item 67 (the session's review): "is there a database" is a query too, and one that fails is no "no".
  local n
  n="$(value postgres "SELECT count(*) FROM pg_database WHERE datname = '$DB'")" || return 1
  [ "$n" = 1 ] || { echo 0; return 0; }
  value "$DB" "SELECT count(*) FROM jobs WHERE status IN ('running', 'waiting')"
}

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

# ---- what an earlier restore left behind (item 64b) -----------------------------------------------------------------
say_db() { # name, what it is when it has no note
  local n
  n="$(note_of "$1")"
  echo "  $1: ${n:-$2}"
}
if exists "$OLD"; then
  echo "ERROR: an earlier restore did not finish: it was stopped after it had renamed the app's database away. Nothing"
  echo "was changed now. What it left:"
  say_db "$OLD" "the database the app had before that restore; it may be the only copy of that data"
  if exists "$DB"; then say_db "$DB" "the app's database now (no note: look at it)"; else echo "  there is no database named $DB"; fi
  if exists "$NEW"; then say_db "$NEW" "a copy that restore loaded and never swapped in"; fi
  if exists "$FAILED"; then say_db "$FAILED" "the copy of a restore whose check failed"; fi
  if app_running; then echo "The app is running."; else echo "The app is stopped."; fi
  echo ""
  if exists "$DB"; then
    echo "To go back to the database from before that restore (one transaction: both renames, or neither):"
    echo "  docker compose stop app"
    echo "  docker compose exec db psql -U liminal -d postgres -1 -c 'ALTER DATABASE $DB RENAME TO $FAILED' -c 'ALTER DATABASE $OLD RENAME TO $DB'"
    echo "  docker compose start app"
    echo "To keep what $DB holds now instead, when the app runs well on it:"
    echo "  docker compose start app"
    echo "  docker compose exec db dropdb -U liminal $OLD"
  else
    echo "There is no database named $DB, so $OLD is the one the app had. Put it back and start the app:"
    echo "  docker compose exec db psql -U liminal -d postgres -c 'ALTER DATABASE $OLD RENAME TO $DB'"
    echo "  docker compose start app"
  fi
  echo "Then run the restore again if you still want it."
  exit 1
fi
if exists "$NEW"; then
  n="$(note_of "$NEW")"
  echo "Found $NEW${n:+ ($n)}: a copy an earlier restore loaded and never swapped in. The app's database"
  echo "$DB was not touched by it. It is made again now."
fi
if exists "$FAILED"; then
  n="$(note_of "$FAILED")"
  echo "Found $FAILED${n:+ ($n)}: the copy of an earlier restore whose check failed, after the app went"
  echo "back to its own database. It is dropped now."
fi
if ! app_running; then
  echo "The app is not running now. It is started again when the restore swaps the databases; if the restore stops"
  echo "before that, start it yourself: docker compose start app"
fi

# ---- before anything changes -------------------------------------------------------------------------------------
docker compose exec -T db pg_restore --list < "$file" > /dev/null || { echo "ERROR: $file is not a readable backup. Nothing was changed."; exit 1; }
known="$(newest_known)"
[ -n "$known" ] || { echo "ERROR: could not read which migrations this code has (server/drizzle/meta/_journal.json). Nothing was changed."; exit 1; }
# Item 62 (the review): a swap stops the app, and a job in the middle of a change would be cut off on its machine.
if ! busy="$(busy_jobs)"; then
  echo "ERROR: could not read which jobs are running in $DB, so a restore could cut one off. Nothing was changed."
  exit 1
fi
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
note "$NEW" "Loaded by deploy/restore.sh from $file at $(date -u '+%Y-%m-%d %H:%M UTC'), not swapped in yet"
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
# Before the app is stopped nothing has changed. While it is stopped and before the swap, a failure or an
# interruption starts it again on its own database; after the swap, it puts the old database back.
phase=before
# The app is started again on its database and the loaded copy dropped: the restore stopped before the swap.
undo_stop() {
  set +e
  trap '' INT TERM HUP
  docker compose start app
  if exists "$NEW"; then disconnect "$NEW"; sql "DROP DATABASE $NEW"; fi
}
go_back() {
  set +e
  # Item 62 (the review): going back must finish. A second Ctrl-C, or a dropped SSH session, would otherwise cut it off
  # and leave the app stopped, or with no database named $DB at all.
  trap '' INT TERM HUP
  phase=back
  echo "Going back to the database the app had before the restore"
  docker compose stop app
  disconnect "$DB" "$NEW" "$OLD" "$FAILED"
  local had=yes rc=0
  if exists "$OLD"; then
    # Item 64b: both renames in one transaction, so a crash here never leaves the app without a database of its name.
    if exists "$DB"; then
      sql_tx "ALTER DATABASE $DB RENAME TO $FAILED" "ALTER DATABASE $OLD RENAME TO $DB" || rc=$?
    else
      sql "ALTER DATABASE $OLD RENAME TO $DB" || rc=$?
    fi
    if [ "$rc" != 0 ]; then
      echo "ERROR: going back failed: the databases could not be renamed. Both copies are kept, nothing was dropped:"
      say_db "$OLD" "the database the app had before the restore"
      if exists "$DB"; then say_db "$DB" "the restored copy, whose check failed"; fi
      echo "The app is stopped. To go back by hand (one transaction):"
      echo "  docker compose exec db psql -U liminal -d postgres -1 -c 'ALTER DATABASE $DB RENAME TO $FAILED' -c 'ALTER DATABASE $OLD RENAME TO $DB'"
      echo "  docker compose start app"
      return 1
    fi
  elif exists "$DB"; then
    # There was no database before the restore (the swap only renamed the copy): nothing to go back to, so it stays.
    had=no
  fi
  if exists "$NEW"; then sql "DROP DATABASE $NEW"; fi
  docker compose start app
  if [ "$had" = no ]; then
    echo "There was no database before the restore, so the restored copy stays as $DB. Look at: docker compose logs app"
  elif healthy; then
    if exists "$FAILED"; then disconnect "$FAILED"; sql "DROP DATABASE $FAILED"; fi
    sql "COMMENT ON DATABASE $DB IS NULL" > /dev/null
    echo "$BRAND_NAME runs again on the database it had before. The backup was NOT restored; $file is unchanged."
  else
    echo "WARNING: $BRAND_NAME does not pass its own check on the database it had either ($HEALTH_WHY)."
    if exists "$FAILED"; then echo "Both copies are kept: $DB (the database it had) and $FAILED (the restored copy)."; fi
    echo "Look at: docker compose logs app"
  fi
}
# shellcheck disable=SC2317  # run by the trap below
on_exit() {
  local code=$?
  # An interruption right after the swap committed, before the phase was set: it is a swapped state.
  if [ "$phase" = stopped ] && exists "$OLD"; then phase=swapping; fi
  if [ "$phase" = stopped ]; then
    echo "The restore was interrupted before the swap, while the app was stopped. Nothing was changed: the app is started"
    echo "again on its own database."
    undo_stop
    exit 1
  fi
  if [ "$phase" = swapping ]; then
    echo "The restore was interrupted after the app was stopped."
    go_back
    exit 1
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT TERM HUP

if ! busy="$(busy_jobs)" || [ "$busy" != 0 ]; then
  sql "DROP DATABASE $NEW" || true
  echo "ERROR: ${busy:+$busy }job(s) started while the backup was loading, or the jobs could not be read. Nothing was changed;"
  echo "restore again when they have finished."
  exit 1
fi
echo "Stopping the app"
phase=stopped
docker compose stop app
# Item 64a: the last look at the jobs, with the app (and its job runner) stopped, so nothing can be claimed after it. A
# job claimed in the moment before the stop is caught here; a query that fails stops the restore too.
if ! busy="$(busy_jobs)" || [ "$busy" != 0 ]; then
  phase=refused
  undo_stop
  echo "ERROR: ${busy:+$busy }job(s) were running when the app stopped, or the jobs could not be read. Nothing was"
  echo "changed: the app was started again on its own database, and its jobs go on. Restore again when they have finished."
  exit 1
fi
disconnect "$DB" "$NEW"
if exists "$DB"; then
  note "$DB" "The database the app had before a restore of $file at $(date -u '+%Y-%m-%d %H:%M UTC')"
  # Item 64b: one transaction. A crash between two separate renames left no database named $DB. When it fails,
  # nothing was renamed, and the app is started again on its own database (phase "stopped").
  sql_tx "ALTER DATABASE $DB RENAME TO $OLD" "ALTER DATABASE $NEW RENAME TO $DB"
else
  # Item 62 (the review): nothing to keep (the old restore.sh could leave this behind): the backup becomes the database.
  echo "There is no database named $DB now: the restored copy becomes it."
  sql "ALTER DATABASE $NEW RENAME TO $DB"
fi
phase=swapping
note "$DB" "Restored by deploy/restore.sh from $file at $(date -u '+%Y-%m-%d %H:%M UTC'), its check not passed yet"
echo "Starting the app on the restored database"
docker compose start app
if healthy; then
  phase=finished
  sql "COMMENT ON DATABASE $DB IS NULL" > /dev/null || true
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
