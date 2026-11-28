#!/usr/bin/env bash
# Item 64c (brief continuation 10): deploy/update.sh accepts an update only when the app runs the commit that was
# built and its own check says ok; otherwise it ends with an error and prints the commands that put the previous
# version back. Runs the real update.sh in a throwaway Debian container, with docker, git and curl replaced by stubs
# (nothing is built or started):
#
#   docker run --rm -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/update-check/run.sh
#
# UPDATE_SH=<path> checks another update.sh (the one of b7083fc printed "updated" and exited 0 in cases 2 and 3).
# Ends with ALL UPDATE CHECKS PASSED.
set -euo pipefail

W=/tmp/update-check
rm -rf "$W"
mkdir -p "$W/app/backups" "$W/bin" "$W/state"
cp -r /src/deploy /src/brand.json "$W/app/"
[ -z "${UPDATE_SH:-}" ] || cp "$UPDATE_SH" "$W/app/deploy/update.sh"
printf 'LIMINAL_HTTPS_PORT=443\nPOSTGRES_PASSWORD=not-used\n' > "$W/app/.env"
NEW=1111111111111111111111111111111111111111
OLD=2222222222222222222222222222222222222222

# git: the checkout is at $NEW.
cat > "$W/bin/git" <<'EOF'
#!/bin/sh
[ "$1 $2" = "rev-parse HEAD" ] && { echo "$STUB_HEAD"; exit 0; }
exit 0
EOF
# docker: a dump that reads back, a build and a start that only mark the state.
cat > "$W/bin/docker" <<'EOF'
#!/bin/sh
case "$*" in
  *pg_dump*) printf 'PGDMP-not-really' ;;
  *"compose up -d"*) : > "$STUB_STATE/up" ;;
esac
exit 0
EOF
# curl: the old version answers until the stack was started again; then the answers in $STUB_STATE/after, one per call
# (the last one repeats).
cat > "$W/bin/curl" <<'EOF'
#!/bin/sh
if [ ! -e "$STUB_STATE/up" ]; then cat "$STUB_STATE/before"; exit 0; fi
n=$(cat "$STUB_STATE/calls" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$STUB_STATE/calls"
total=$(wc -l < "$STUB_STATE/after")
[ "$n" -le "$total" ] || n=$total
sed -n "${n}p" "$STUB_STATE/after"
EOF
chmod +x "$W/bin/"*

fail() { echo "UPDATE CHECK FAILED: $*" >&2; exit 1; }
health() { printf '{"ok":true,"version":"%s","commit":"%s","selfCheck":"%s"}' "$1" "$2" "$3"; }
run_update() { # name, then the answers after the restart, one per line
  local name="$1"; shift
  rm -f "$W/state/up" "$W/state/calls"
  health 0.1.0 "$OLD" ok > "$W/state/before"
  printf '%s\n' "$@" > "$W/state/after"
  set +e
  (cd "$W/app" && PATH="$W/bin:$PATH" STUB_HEAD="$NEW" STUB_STATE="$W/state" UPDATE_WAIT=8 bash ./deploy/update.sh) > "$W/out.txt" 2>&1
  code=$?
  set -e
  echo "-- $name: exit $code"
  sed 's/^/   | /' "$W/out.txt"
}

run_update "1. the new commit, its own check ok" "$(health 0.1.1 "$NEW" ok)"
[ "$code" = 0 ] || fail "a good update was not accepted"
grep -q 'updated: 0.1.0 -> 0.1.1' "$W/out.txt" || fail "a good update did not say so"
echo "ok: 1. accepted"

run_update "2. the new commit answers, but its own check fails" "$(health 0.1.1 "$NEW" 'failing: 41 of 42 migrations applied')"
[ "$code" != 0 ] || fail "an update whose own check fails was accepted"
grep -q 'its own check says: failing: 41 of 42 migrations applied' "$W/out.txt" || fail "it did not say why"
grep -q "sudo git checkout $OLD" "$W/out.txt" || fail "it did not print the commit to go back to"
grep -q 'sudo ./deploy/update.sh' "$W/out.txt" || fail "it did not print the update to run after it"
grep -q 'sudo ./deploy/restore.sh backups/liminal-.*\.dump --yes' "$W/out.txt" || fail "it did not name the backup made first"
if grep -q 'updated:' "$W/out.txt"; then fail "it said it updated"; fi
echo "ok: 2. refused, with the commands that go back"

run_update "3. the old commit still answers, its own check ok" "$(health 0.1.0 "$OLD" ok)"
[ "$code" != 0 ] || fail "an update that does not run the new commit was accepted"
grep -q "it runs commit $OLD, not $NEW" "$W/out.txt" || fail "it did not say which commit runs"
echo "ok: 3. refused: not the new commit"

run_update "4. starting first, then ok" "$(health 0.1.1 "$NEW" starting)" "$(health 0.1.1 "$NEW" starting)" "$(health 0.1.1 "$NEW" ok)"
[ "$code" = 0 ] || fail "an update that became ok while it waited was not accepted"
echo "ok: 4. waited for its own check, then accepted"

echo "ALL UPDATE CHECKS PASSED"
