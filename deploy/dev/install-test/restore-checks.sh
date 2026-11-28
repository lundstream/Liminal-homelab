#!/usr/bin/env bash
# Item 59b (D-221): deploy/restore.sh never leaves the app without a working database. Runs in /opt/liminal-homelab
# after an install (deploy/dev/install-test/run.sh calls it after its own restore). Each case checks what the restore
# did, which data the app runs on afterwards, that the app's own check says ok, and which databases are left.
# On the restore.sh of main 4d22fac it fails at the first case: the truncated dump left no database and the app stopped.
# Cases 3b, 6, 7, 8 and the kept connection in case 1 came from the review of item 62; KEEP_GOING=1 records each failure
# and goes on (later cases may then fail because of an earlier one), to see which an older restore.sh fails.
set -euo pipefail
cd /opt/liminal-homelab
FAILURES=0

psql_q() { docker compose exec -T db psql -U liminal -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"; }
marker() { psql_q liminal "SELECT value FROM settings WHERE key = 'test.marker';" 2>/dev/null || echo "<no database>"; }
set_marker() { psql_q "$1" "INSERT INTO settings (key, value) VALUES ('test.marker', '\"$2\"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" > /dev/null; }
self_ok() { curl -fsSk --max-time 10 https://127.0.0.1/api/v1/health 2>/dev/null | grep -q '"selfCheck":"ok"'; }
wait_ok() { for _ in $(seq 1 60); do self_ok && return 0; sleep 3; done; return 1; }
dbs() { psql_q postgres "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE datname LIKE 'liminal%'"; }
fail() {
  echo "RESTORE CHECK FAILED: $*"
  docker compose ps
  FAILURES=$((FAILURES + 1))
  [ "${KEEP_GOING:-0}" = 1 ] || exit 1
}
expect_b() {
  local f=$FAILURES
  [ "$(marker)" = '"state-B"' ] || fail "$1: the app's data is $(marker), not state-B"
  wait_ok || fail "$1: the app's own check is not ok"
  [ "$(dbs)" = "liminal" ] || fail "$1: databases left: $(dbs)"
  [ "$f" = "$FAILURES" ] && echo "ok: $1: the app runs on the data it had (state-B), its own check says ok, no other database left"
  return 0
}
# A copy of a dump with a change made in SQL, dumped as backup.sh does.
variant() {
  local out="$1" change="$2"
  docker compose exec -T db createdb -U liminal liminal_variant
  docker compose exec -T db pg_restore -U liminal -d liminal_variant --no-owner < "$good"
  psql_q liminal_variant "$change" > /dev/null
  docker compose exec -T db pg_dump -U liminal -d liminal_variant -Fc > "$out"
  docker compose exec -T db dropdb -U liminal liminal_variant
}

echo "== a good backup of state A, then the data moves on to state B"
wait_ok || fail "the app is not healthy before the checks"
set_marker liminal state-A
# A fresh install's dump is nearly all table definitions; a lived-in one is mostly data (job logs). About 1 MB of data
# that does not compress, so a cut near the end lands in the data and leaves the table of contents whole.
psql_q liminal "INSERT INTO settings (key, value) SELECT 'test.padding', to_jsonb(string_agg(md5(i::text), '')) FROM generate_series(1, 30000) i ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" > /dev/null
./deploy/backup.sh
good="$(ls -1 backups/liminal-*.dump | tail -n 1)"
set_marker liminal state-B

echo "== 1. a truncated dump: its table of contents reads, its data does not"
# The table of contents comes first and the data after it: cut from the end until the table still reads.
size="$(stat -c %s "$good")"
cut_ok=""
for pct in 95 90 85 80 75 70 65 60; do
  head -c $((size * pct / 100)) "$good" > backups/truncated.dump
  if docker compose exec -T db pg_restore --list < backups/truncated.dump > /dev/null 2>&1; then cut_ok="$pct"; break; fi
done
[ -n "$cut_ok" ] || fail "no cut of the dump kept its table of contents readable"
echo "the dump cut to $cut_ok % of its $size bytes: its table of contents reads"
# Item 62 (the review): a copy left by an earlier run is dropped without cutting the running app's own connections.
psql_q postgres "CREATE DATABASE liminal_restore OWNER liminal" > /dev/null
docker compose exec -d db psql -U liminal -d liminal -c "SELECT pg_sleep(45) AS app_connection_kept"
sleep 1
if ./deploy/restore.sh backups/truncated.dump --yes; then fail "a truncated dump was restored"; fi
if [ "$(psql_q postgres "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%app_connection_kept%' AND pid <> pg_backend_pid()")" = 1 ]; then
  echo "ok: the leftover copy was dropped, and a connection to the app's database was not cut"
else
  fail "dropping the leftover copy cut a connection to the running app's database"
fi
expect_b "truncated dump"

echo "== 2. a dump made by a newer version: a migration this code does not know"
variant backups/newer.dump "CREATE TABLE from_a_newer_version (id int); INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('from-a-newer-version', (extract(epoch from now()) * 1000)::bigint + 86400000); UPDATE settings SET value = '\"state-newer\"'::jsonb WHERE key = 'test.marker';"
if ./deploy/restore.sh backups/newer.dump --yes; then fail "a dump from a newer version was restored"; fi
expect_b "dump from a newer version"

echo "== 3. a dump that loads, but the app cannot start on it (its newest migration's record taken out)"
variant backups/broken.dump "DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations); UPDATE settings SET value = '\"state-broken\"'::jsonb WHERE key = 'test.marker';"
if HEALTH_WAIT=60 ./deploy/restore.sh backups/broken.dump --yes; then fail "a dump the app cannot start on was kept"; fi
expect_b "dump the app cannot start on"

echo "== 3b. the same, with TERM twice while it goes back (a second Ctrl-C, a dropped SSH session)"
HEALTH_WAIT=60 ./deploy/restore.sh backups/broken.dump --yes > /tmp/goingback.log 2>&1 &
pid=$!
for _ in $(seq 1 600); do grep -q 'Going back' /tmp/goingback.log && break; sleep 0.2; done
grep -q 'Going back' /tmp/goingback.log || { kill "$pid" || true; cat /tmp/goingback.log; fail "it never went back"; }
kill -TERM "$pid" || true
sleep 0.5
kill -TERM "$pid" || true
if wait "$pid"; then fail "a restore that went back said it succeeded"; fi
cat /tmp/goingback.log
expect_b "TERM twice while going back"

echo "== 4. a restore interrupted after the swap (TERM while it waits for the app's check)"
./deploy/restore.sh "$good" --yes > /tmp/interrupted.log 2>&1 &
pid=$!
for _ in $(seq 1 100); do
  case "$(dbs)" in *liminal_before_restore*) break ;; esac
  sleep 0.2
done
case "$(dbs)" in *liminal_before_restore*) ;; *) kill "$pid" || true; cat /tmp/interrupted.log; fail "the swap was not seen" ;; esac
kill -TERM "$pid"
if wait "$pid"; then fail "an interrupted restore said it succeeded"; fi
cat /tmp/interrupted.log
grep -q 'interrupted after the app was stopped' /tmp/interrupted.log || fail "the interrupted restore did not say so"
expect_b "interrupted restore"

echo "== 5. the good backup"
./deploy/restore.sh "$good" --yes || fail "the good backup was not restored"
[ "$(marker)" = '"state-A"' ] || fail "good backup: the app's data is $(marker), not state-A"
wait_ok || fail "good backup: the app's own check is not ok"
[ "$(dbs)" = "liminal" ] || fail "good backup: databases left: $(dbs)"
echo "ok: good backup: state-A is back, its own check says ok, the old database dropped"

# Item 62 (the review): a pretend machine and a job in the middle of a change, as a nightly backup can catch one.
# Its lease is far ahead, so the running app does not take it over while the case lasts.
busy_sql="INSERT INTO targets (name, kind, address, zone_id) SELECT 'restore-test', 'linux', 'fake:restore-test', id FROM zones WHERE is_default LIMIT 1; INSERT INTO jobs (type, status, target_id, zone_id, executor, trigger, started_at, lease_owner, lease_until) SELECT 'patch', 'running', t.id, t.zone_id, 'core', 'manual', now(), 'another-runner', now() + interval '1 day' FROM targets t WHERE t.name = 'restore-test'; INSERT INTO job_steps (job_id, seq, key, title, status) SELECT j.id, 0, 'apply', 'Install updates', 'running' FROM jobs j JOIN targets t ON t.id = j.target_id WHERE t.name = 'restore-test'; INSERT INTO job_steps (job_id, seq, key, title, status) SELECT j.id, 1, 'health', 'Health check', 'pending' FROM jobs j JOIN targets t ON t.id = j.target_id WHERE t.name = 'restore-test';"
job_of() { psql_q liminal "SELECT j.status || ' | ' || coalesce(j.summary, '') FROM jobs j JOIN targets t ON t.id = j.target_id WHERE t.name = 'restore-test'"; }

echo "== 6. a running job in the app now: refused, since the swap would cut it off on its machine"
f=$FAILURES
psql_q liminal "$busy_sql" > /dev/null
if ./deploy/restore.sh "$good" --yes > /tmp/busy.log 2>&1; then cat /tmp/busy.log; fail "a restore ran over a running job"; fi
cat /tmp/busy.log
grep -q 'running or waiting for their next step' /tmp/busy.log || fail "the refusal did not say why"
case "$(job_of)" in running*) ;; *) fail "the running job is now: $(job_of)" ;; esac
[ "$(marker)" = '"state-A"' ] || fail "busy: the app's data is $(marker)"
[ "$(dbs)" = "liminal" ] || fail "busy: databases left: $(dbs)"
psql_q liminal "DELETE FROM targets WHERE name = 'restore-test';" > /dev/null
[ "$f" = "$FAILURES" ] && echo "ok: refused while a job runs; nothing changed"

echo "== 7. a backup that caught a job in the middle: the job is stopped in the restored copy, not carried on"
f=$FAILURES
variant backups/busy.dump "$busy_sql"
./deploy/restore.sh backups/busy.dump --yes || fail "the backup with a job in it was not restored"
case "$(job_of)" in "stopped | Stopped by a restore"*) ;; *) fail "the restored job is: $(job_of)" ;; esac
[ "$(psql_q liminal "SELECT string_agg(s.status, ',' ORDER BY s.seq) FROM job_steps s JOIN jobs j ON j.id = s.job_id JOIN targets t ON t.id = j.target_id WHERE t.name = 'restore-test'")" = "failed,skipped" ] \
  || fail "its steps were not ended"
wait_ok || fail "busy copy: the app's own check is not ok"
psql_q liminal "DELETE FROM targets WHERE name = 'restore-test';" > /dev/null
[ "$f" = "$FAILURES" ] && echo "ok: the job the backup caught is stopped, with why, and not carried on"

echo "== 8. no database at all (what the old restore.sh left after a failed load): the backup becomes it"
f=$FAILURES
docker compose stop app
psql_q postgres "DROP DATABASE liminal WITH (FORCE)" > /dev/null
./deploy/restore.sh "$good" --yes || fail "no database: the backup was not restored"
[ "$(marker)" = '"state-A"' ] || fail "no database: the app's data is $(marker), not state-A"
wait_ok || fail "no database: the app's own check is not ok"
[ "$(dbs)" = "liminal" ] || fail "no database: databases left: $(dbs)"
[ "$f" = "$FAILURES" ] && echo "ok: restored with no database before it"

# ---- Item 64 (brief continuation 10, the second outside review): cases 9 to 13 ------------------------------------
# A stand-in for docker on the PATH runs the real one, and at the moment a case names does what happens there: the job
# runner claims a job just before the app stops, the jobs query fails, a load is slow, the machine dies in the middle
# of the swap, a rename fails while going back. RESTORE_HOOK names the case; nothing else changes for the script.
HOOKS=/tmp/restore-hooks
mkdir -p "$HOOKS"
cat > "$HOOKS/docker" <<'EOF'
#!/bin/sh
REAL=/usr/bin/docker
case "${RESTORE_HOOK:-}:$*" in
  "claim-before-stop:compose stop app")
    "$REAL" compose exec -T db psql -U liminal -d liminal -q -c "$RESTORE_HOOK_SQL" ;;
  "claim-then-blip:compose stop app")
    "$REAL" compose exec -T db psql -U liminal -d liminal -q -c "$RESTORE_HOOK_SQL"; : > /tmp/restore-hooks/blip ;;
  "claim-then-blip:"*psql*)
    if [ -e /tmp/restore-hooks/blip ]; then rm -f /tmp/restore-hooks/blip; echo "Error response from daemon: container is restarting (made to fail by the test)" >&2; exit 1; fi ;;
  "jobs-query-fails:"*"FROM jobs WHERE status IN ('running', 'waiting')"*)
    echo "psql: error: server closed the connection unexpectedly (made to fail by the test)" >&2; exit 2 ;;
  "slow-load:"*"pg_restore -U liminal -d liminal_restore"*)
    sleep 12 ;;
  "crash-in-swap:"*"RENAME TO liminal_before_restore"*)
    "$REAL" "$@"; rc=$?; kill -KILL "$PPID"; exit "$rc" ;;
  "goback-fails:"*"RENAME TO liminal_failed_restore"*)
    echo "ERROR: could not rename the database (made to fail by the test)" >&2; exit 1 ;;
esac
exec "$REAL" "$@"
EOF
chmod +x "$HOOKS/docker"
hooked() { PATH="$HOOKS:$PATH" "$@"; }
# After a case that failed on an older restore.sh: back to one database named liminal and a running app, whatever it
# left, so the next case starts from a known state (KEEP_GOING=1).
recover() {
  docker compose stop app > /dev/null 2>&1 || true
  if [ -z "$(psql_q postgres "SELECT 1 FROM pg_database WHERE datname = 'liminal'")" ] && [ -n "$(psql_q postgres "SELECT 1 FROM pg_database WHERE datname = 'liminal_before_restore'")" ]; then
    psql_q postgres "ALTER DATABASE liminal_before_restore RENAME TO liminal" > /dev/null
  fi
  for d in liminal_before_restore liminal_restore liminal_failed_restore; do psql_q postgres "DROP DATABASE IF EXISTS $d WITH (FORCE)" > /dev/null; done
  docker compose start app > /dev/null 2>&1 || true
  wait_ok || true
}
expect_c() { # the app runs on state-C (the data before the case), its own check ok, only liminal left
  local f=$FAILURES
  [ "$(marker)" = '"state-C"' ] || fail "$1: the app's data is $(marker), not state-C"
  wait_ok || fail "$1: the app's own check is not ok"
  [ "$(dbs)" = "liminal" ] || fail "$1: databases left: $(dbs)"
  [ "$f" = "$FAILURES" ] && echo "ok: $1: the app runs on the data it had (state-C), its own check says ok, no other database left"
  return 0
}

echo "== 9. the runner claims a job in the moment before the app stops (64a): refused, the job and its data stay"
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=claim-before-stop RESTORE_HOOK_SQL="$busy_sql" hooked ./deploy/restore.sh "$good" --yes > /tmp/claim.log 2>&1 && fail "a restore swapped over a job claimed just before the stop"
cat /tmp/claim.log
case "$(job_of)" in running*) ;; *) fail "the claimed job is now: $(job_of)" ;; esac
grep -q 'were running when the app stopped' /tmp/claim.log || fail "the refusal did not say why"
expect_c "a job claimed before the stop"
psql_q liminal "DELETE FROM targets WHERE name = 'restore-test';" > /dev/null || true
[ "$f" = "$FAILURES" ] || recover

echo "== 10. the query for running jobs fails (64a): a reason to stop, never \"none\""
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=jobs-query-fails hooked ./deploy/restore.sh "$good" --yes > /tmp/queryfails.log 2>&1 && fail "a restore went on when it could not read the jobs"
cat /tmp/queryfails.log
grep -q 'could not read which jobs are running' /tmp/queryfails.log || fail "the refusal did not say why"
expect_c "a failing jobs query"
[ "$f" = "$FAILURES" ] || recover

echo "== 11. two restores at once (64b): the second one is refused, the first one finishes"
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=slow-load hooked ./deploy/restore.sh "$good" --yes > /tmp/first.log 2>&1 &
pid=$!
for _ in $(seq 1 100); do grep -q 'Loading' /tmp/first.log && break; sleep 0.2; done
if ./deploy/restore.sh "$good" --yes > /tmp/second.log 2>&1; then fail "a second restore ran beside the first"; fi
cat /tmp/second.log
grep -q 'another restore is running' /tmp/second.log || fail "the second restore did not say why"
wait "$pid" || { cat /tmp/first.log; fail "the first restore did not finish"; }
[ "$(marker)" = '"state-A"' ] || fail "two restores: the app's data is $(marker), not state-A"
wait_ok || fail "two restores: the app's own check is not ok"
[ "$(dbs)" = "liminal" ] || fail "two restores: databases left: $(dbs)"
[ "$f" = "$FAILURES" ] && echo "ok: the second restore was refused, the first one restored state-A" || recover

echo "== 12. the machine dies in the middle of the swap (64b): a database named liminal is always there, and the next run says what it found"
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=crash-in-swap hooked ./deploy/restore.sh "$good" --yes > /tmp/crash.log 2>&1 && fail "the restore was not killed"
cat /tmp/crash.log
[ -n "$(psql_q postgres "SELECT 1 FROM pg_database WHERE datname = 'liminal'")" ] || fail "after a crash in the swap there is no database named liminal"
echo "databases after the crash: $(dbs)"
if ./deploy/restore.sh "$good" --yes > /tmp/after-crash.log 2>&1; then fail "a restore ran over what a crashed one left"; fi
cat /tmp/after-crash.log
grep -q 'an earlier restore did not finish' /tmp/after-crash.log || fail "the next run did not say what it found"
grep -q 'liminal_before_restore: The database the app had before a restore' /tmp/after-crash.log || fail "the next run did not say what liminal_before_restore is"
grep -q 'The app is stopped' /tmp/after-crash.log || fail "the next run did not say the app is stopped"
# The owner follows what it printed, here going back to the data from before.
cmd="$(grep -m1 "psql -U liminal -d postgres -1 -c 'ALTER DATABASE liminal RENAME TO liminal_failed_restore'" /tmp/after-crash.log | sed -e 's/^ *//' -e 's/compose exec db/compose exec -T db/' || true)"
[ -n "$cmd" ] || fail "the next run did not print the command that goes back"
eval "$cmd" && docker compose start app > /dev/null && psql_q postgres "DROP DATABASE liminal_failed_restore WITH (FORCE)" > /dev/null || fail "the printed commands did not go back"
expect_c "after a crash in the swap, going back as printed"
[ "$f" = "$FAILURES" ] || recover

echo "== 13. going back fails (64b): both copies are kept, nothing is dropped, and it says how to go on"
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=goback-fails HEALTH_WAIT=60 hooked ./deploy/restore.sh backups/broken.dump --yes > /tmp/goback-fails.log 2>&1 && fail "a restore whose going back failed said it succeeded"
cat /tmp/goback-fails.log
grep -q 'going back failed' /tmp/goback-fails.log || fail "it did not say that going back failed"
[ "$(dbs)" = "liminal,liminal_before_restore" ] || fail "going back failed: databases left: $(dbs)"
[ "$(psql_q liminal_before_restore "SELECT value FROM settings WHERE key = 'test.marker'")" = '"state-C"' ] || fail "the copy from before is not state-C"
cmd="$(grep -m1 "psql -U liminal -d postgres -1 -c 'ALTER DATABASE liminal RENAME TO liminal_failed_restore'" /tmp/goback-fails.log | sed -e 's/^ *//' -e 's/compose exec db/compose exec -T db/' || true)"
[ -n "$cmd" ] || fail "it did not print the command that goes back"
eval "$cmd" && docker compose start app > /dev/null && psql_q postgres "DROP DATABASE liminal_failed_restore WITH (FORCE)" > /dev/null || fail "the printed commands did not go back"
expect_c "going back by hand as printed"
[ "$f" = "$FAILURES" ] || recover

echo "== 14. a job claimed before the stop, then the next query fails once (item 67, the session's review): refused"
f=$FAILURES
set_marker liminal state-C
RESTORE_HOOK=claim-then-blip RESTORE_HOOK_SQL="$busy_sql" hooked ./deploy/restore.sh "$good" --yes > /tmp/blip.log 2>&1 && fail "a restore swapped over a claimed job after a failed query"
cat /tmp/blip.log
case "$(job_of)" in running*) ;; *) fail "the claimed job is now: $(job_of)" ;; esac
expect_c "a failed query right after the stop"
psql_q liminal "DELETE FROM targets WHERE name = 'restore-test';" > /dev/null || true
[ "$f" = "$FAILURES" ] || recover
set_marker liminal state-A

rm -f backups/truncated.dump backups/newer.dump backups/broken.dump backups/busy.dump
psql_q liminal "DELETE FROM settings WHERE key IN ('test.padding', 'test.marker');" > /dev/null || true
if [ "$FAILURES" != 0 ]; then echo "RESTORE CHECKS: $FAILURES FAILED"; exit 1; fi
echo "ALL RESTORE CHECKS PASSED"
