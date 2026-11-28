#!/usr/bin/env bash
# Updates the app to the code in this directory. The documented update path:
#
#   cd /opt/liminal-homelab
#   sudo git pull          # or unpack a newer release over this directory
#   sudo ./deploy/update.sh
#
# It backs up the database first, rebuilds the image, restarts the stack (the
# app applies database migrations when it starts) and waits until the app runs
# the new commit and its own check says ok (item 64c). When it does not, the
# script ends with an error and prints the commands that put the previous
# version back; it never rolls back by itself.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh
[ -f .env ] || { echo "ERROR: .env not found; run deploy/install.sh first"; exit 1; }
# shellcheck disable=SC1091
. ./.env
PORT="${LIMINAL_HTTPS_PORT:-443}"
# Up to this many seconds for the new version to run and pass its own check (it says "starting" for its first 90).
WAIT="${UPDATE_WAIT:-240}"

health() { curl -fsSk --max-time 10 "https://127.0.0.1:$PORT$1" 2>/dev/null || true; }
field() { printf '%s' "$2" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" | head -1; }
# Versions before the API moved to /api/v1 answer on /api/health.
body="$(health /api/v1/health)"
[ -n "$body" ] || body="$(health /api/health)"
before="$(field version "$body")"
before_commit="$(field commit "$body")"
echo "==> Backing up the database first"
./deploy/backup.sh
backup="$(find backups -maxdepth 1 -name 'liminal-*.dump' | sort | tail -n 1)"
echo "==> Building the image"
# Item 38: the image says what it was built from (Settings, This app).
LIMINAL_COMMIT="$(git rev-parse HEAD 2>/dev/null || true)"
LIMINAL_BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export LIMINAL_COMMIT LIMINAL_BUILT_AT
docker compose build --pull
echo "==> Restarting"
docker compose up -d

# Item 64c (the review of b7083fc): an answer is not enough. The update is accepted only when the app runs the commit
# that was built and its own check (selfCheck: migrations applied, the database not from a newer version, the
# background work running) says ok.
why="the API does not answer"
for _ in $(seq 1 $((WAIT / 2))); do
  body="$(health /api/v1/health)"
  if [ -n "$body" ]; then
    after="$(field version "$body")"
    commit="$(field commit "$body")"
    check="$(field selfCheck "$body")"
    if [ -n "$LIMINAL_COMMIT" ] && [ "$commit" != "$LIMINAL_COMMIT" ]; then
      why="it runs commit ${commit:-unknown}, not ${LIMINAL_COMMIT}"
    elif [ "$check" != ok ]; then
      why="its own check says: ${check:-nothing}"
    else
      echo "$BRAND_NAME updated: ${before:-unknown} -> ${after:-unknown} (commit ${commit:-not recorded}); its own check says ok"
      bash ./deploy/lib/record-running.sh || echo "WARNING: could not record what runs; the app shows it as not recorded"
      # Item 56: the updater the app can ask to update itself (docs/self-update.md), installed or refreshed.
      if [ -d /run/systemd/system ]; then bash ./deploy/self-update.sh install-units || echo "WARNING: the self-update could not be set up"; fi
      # Each build leaves layers behind; on the README's 20 GB VM ten updates left 3.9 GB of
      # build cache (found on the lab). Only images nothing uses and cache older than a day go.
      echo "==> Removing old build layers and unused images"
      docker image prune -f >/dev/null 2>&1 || true
      docker builder prune -f --filter until=24h >/dev/null 2>&1 || true
      exit 0
    fi
  fi
  sleep 2
done

echo "ERROR: the update was not accepted: after ${WAIT} s, $why."
echo "The app may be running in a state that does not work. Look at: docker compose logs app"
echo ""
echo "To put the previous version back:"
echo "  cd $(pwd)"
if [ -n "$before_commit" ]; then
  echo "  sudo git checkout $before_commit"
else
  echo "  sudo git log --oneline -5          # find the commit that ran before, then:"
  echo "  sudo git checkout <that commit>"
fi
echo "  sudo ./deploy/update.sh"
if [ -n "$backup" ]; then
  echo "If the previous version's own check then says the database is from a newer version, put back the backup"
  echo "made just before this update:"
  echo "  sudo ./deploy/restore.sh $backup --yes"
fi
echo "Later, to follow the branch again: sudo git checkout main && sudo git pull"
exit 1
