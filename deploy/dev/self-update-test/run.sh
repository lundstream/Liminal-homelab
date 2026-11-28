#!/usr/bin/env bash
# Item 58: the updater's inbox against what the app's container could put there, run for real in a throwaway
# Debian container (root, as on the app's VM):
#
#   docker run --rm -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/self-update-test/run.sh
#
# A request that is a link (to /proc/kcore, to a root-only file), a named pipe, and a huge file are each refused
# without being followed, without blocking and without being read past 4 KiB; nothing is left behind. Item 64d: a
# refused update names its job. SELF_UPDATE_SH=<path> checks another self-update.sh (the one of b7083fc wrote its
# refusal without the job). Ends with ALL SELF-UPDATE INBOX CHECKS PASSED.
set -euo pipefail

SU_SH=/src/deploy/self-update.sh
if [ -n "${SELF_UPDATE_SH:-}" ]; then
  mkdir -p /tmp/su-app
  cp -r /src/deploy /src/brand.json /tmp/su-app/
  cp "$SELF_UPDATE_SH" /tmp/su-app/deploy/self-update.sh
  SU_SH=/tmp/su-app/deploy/self-update.sh
fi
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
  timeout 30 bash "$SU_SH" process >/dev/null 2>&1 || fail "$1: the updater did not finish (exit $?)"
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
if grep -nE -- '-e[[:space:]]+"?DATABASE_URL=' "$SU_SH"; then fail "DATABASE_URL with a value on a command line"; fi
echo "ok: the rollback passes DATABASE_URL through the environment"

# Item 64d: a well-formed update request that is refused (here: the address is not this installation's origin) writes
# its state with the job's id, so the job stops with the reason instead of timing out an hour later.
mkdir -p /tmp/stub-bin
printf '#!/bin/sh\ncase "$*" in\n  "remote get-url origin") echo /srv/git/liminal-homelab.git ;;\n  "rev-parse HEAD") echo 3333333333333333333333333333333333333333 ;;\n  *) exit 0 ;;\nesac\n' > /tmp/stub-bin/git
chmod +x /tmp/stub-bin/git
JOB=0f1e2d3c-4b5a-4968-8776-655443322110
printf 'remote=/srv/git/someone-else.git\ntag=v0.1.1\ncommit=%s\njob=%s\nsnapshot=liminal_self_0123456789ab\nhypervisor=%s\nnode=pve-p1\nvmid=9001\n' \
  4444444444444444444444444444444444444444 "$JOB" 5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d > "$SU/inbox/update.request"
PATH="/tmp/stub-bin:$PATH" run "an update request for another address"
grep -q "\"job\":\"$JOB\"" "$SU/outbox/status.json" || { cat "$SU/outbox/status.json"; fail "the refusal does not name its job"; }
echo "ok: the refusal names its job"
# Every state the updater writes for an update names the job (the code, read: refusals, rolling back, its failure).
if sed -n '/^rollback() {/,/^case /p' "$SU_SH" | grep -E 'status (refused|rolling_back|rollback_failed|updating|updated) ' | grep -v 'job='; then
  fail "a state written for an update without its job"
fi
echo "ok: every state written for an update names its job"

echo "ALL SELF-UPDATE INBOX CHECKS PASSED"
