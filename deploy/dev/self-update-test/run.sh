#!/usr/bin/env bash
# Item 58: the updater's inbox against what the app's container could put there, run for real in a throwaway
# Debian container (root, as on the app's VM):
#
#   docker run --rm -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/self-update-test/run.sh
#
# A request that is a link (to /proc/kcore, to a root-only file), a named pipe, and a huge file are each refused
# without being followed, without blocking and without being read past 4 KiB; nothing is left behind. Ends with
# ALL SELF-UPDATE INBOX CHECKS PASSED.
set -euo pipefail

SU=/etc/liminal/self-update
mkdir -p "$SU/inbox" "$SU/outbox" /run/lock
chown 1000 "$SU/inbox"
fail() { echo "FAILED: $*" >&2; exit 1; }
state() { sed -n 's/.*"state":"\([^"]*\)".*/\1/p' "$SU/outbox/status.json"; }
reason() { sed -n 's/.*"reason":"\([^"]*\)".*/\1/p' "$SU/outbox/status.json"; }
run() { # name
  rm -f "$SU/outbox/status.json"
  local t0 t1
  t0=$(date +%s)
  timeout 30 bash /src/deploy/self-update.sh process >/dev/null 2>&1 || fail "$1: the updater did not finish (exit $?)"
  t1=$(date +%s)
  [ $((t1 - t0)) -le 10 ] || fail "$1: took $((t1 - t0)) s"
  [ "$(state)" = refused ] || fail "$1: state $(state), not refused"
  [ -z "$(ls -A "$SU/inbox")" ] || fail "$1: the inbox is not empty"
  ! ls -d /etc/liminal/.self-update-work.* >/dev/null 2>&1 || fail "$1: a work folder was left behind"
  echo "ok: $1: refused ($(reason))"
}

# A link to the kernel's memory, read as root, would copy it into a file.
ln -s /proc/kcore "$SU/inbox/update.request"
run "a link to /proc/kcore"

# A link to a root-only file whose first line would pass as a request value.
printf 'remote=/srv/git/secret\n' > /root/secret.request
chmod 600 /root/secret.request
ln -s /root/secret.request "$SU/inbox/check.request"
run "a link to a root-only file"
[ -f /root/secret.request ] || fail "the file the link pointed to was moved or removed"

# A named pipe nobody writes to would block the unit for good while it holds the lock.
mkfifo "$SU/inbox/check.request"
run "a named pipe"

# A huge file: read only up to 4 KiB, then refused for its content.
head -c 64M /dev/zero | tr '\0' 'a' > "$SU/inbox/update.request"
run "a 64 MiB file"

# The password never goes on docker's command line in the rollback (it is in the environment only).
if grep -nE -- '-e[[:space:]]+"?DATABASE_URL=' /src/deploy/self-update.sh; then fail "DATABASE_URL with a value on a command line"; fi
echo "ok: the rollback passes DATABASE_URL through the environment"

echo "ALL SELF-UPDATE INBOX CHECKS PASSED"
