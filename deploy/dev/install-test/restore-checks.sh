#!/usr/bin/env bash
# Item 59b (D-221): deploy/restore.sh never leaves the app without a working database. Runs in /opt/liminal-homelab
# after an install (deploy/dev/install-test/run.sh calls it after its own restore). Each case checks what the restore
# did, which data the app runs on afterwards, that the app's own check says ok, and which databases are left.
# On the restore.sh of main 4d22fac it fails at the first case: the truncated dump left no database and the app stopped.
set -euo pipefail
cd /opt/liminal-homelab

psql_q() { docker compose exec -T db psql -U liminal -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"; }
marker() { psql_q liminal "SELECT value FROM settings WHERE key = 'test.marker';" 2>/dev/null || echo "<no database>"; }
set_marker() { psql_q "$1" "INSERT INTO settings (key, value) VALUES ('test.marker', '\"$2\"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" > /dev/null; }
self_ok() { curl -fsSk --max-time 10 https://127.0.0.1/api/v1/health 2>/dev/null | grep -q '"selfCheck":"ok"'; }
wait_ok() { for _ in $(seq 1 60); do self_ok && return 0; sleep 3; done; return 1; }
dbs() { psql_q postgres "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE datname LIKE 'liminal%'"; }
fail() { echo "RESTORE CHECK FAILED: $*"; docker compose ps; exit 1; }
expect_b() {
  [ "$(marker)" = '"state-B"' ] || fail "$1: the app's data is $(marker), not state-B"
  wait_ok || fail "$1: the app's own check is not ok"
  [ "$(dbs)" = "liminal" ] || fail "$1: databases left: $(dbs)"
  echo "ok: $1: the app runs on the data it had (state-B), its own check says ok, no other database left"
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
if ./deploy/restore.sh backups/truncated.dump --yes; then fail "a truncated dump was restored"; fi
expect_b "truncated dump"

echo "== 2. a dump made by a newer version: a migration this code does not know"
variant backups/newer.dump "CREATE TABLE from_a_newer_version (id int); INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('from-a-newer-version', (extract(epoch from now()) * 1000)::bigint + 86400000); UPDATE settings SET value = '\"state-newer\"'::jsonb WHERE key = 'test.marker';"
if ./deploy/restore.sh backups/newer.dump --yes; then fail "a dump from a newer version was restored"; fi
expect_b "dump from a newer version"

echo "== 3. a dump that loads, but the app cannot start on it (its newest migration's record taken out)"
variant backups/broken.dump "DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations); UPDATE settings SET value = '\"state-broken\"'::jsonb WHERE key = 'test.marker';"
if HEALTH_WAIT=60 ./deploy/restore.sh backups/broken.dump --yes; then fail "a dump the app cannot start on was kept"; fi
expect_b "dump the app cannot start on"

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
./deploy/restore.sh "$good" --yes
[ "$(marker)" = '"state-A"' ] || fail "good backup: the app's data is $(marker), not state-A"
wait_ok || fail "good backup: the app's own check is not ok"
[ "$(dbs)" = "liminal" ] || fail "good backup: databases left: $(dbs)"
echo "ok: good backup: state-A is back, its own check says ok, the old database dropped"

rm -f backups/truncated.dump backups/newer.dump backups/broken.dump
psql_q liminal "DELETE FROM settings WHERE key IN ('test.padding', 'test.marker');" > /dev/null
echo "ALL RESTORE CHECKS PASSED"
