#!/usr/bin/env bash
# Runs deploy/install.sh, backup.sh, restore.sh and update.sh inside a fresh,
# privileged debian:trixie container (no systemd, so dockerd is started by hand
# after the first run, as systemd would on a VM). The repository is mounted at /src.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
log() { printf '\n######## %s\n' "$*"; }

log "copy the repository to /opt/liminal-homelab"
apt-get update -q >/dev/null
apt-get install -y -q curl ca-certificates >/dev/null
mkdir -p /opt/liminal-homelab
tar -C /src --exclude=./node_modules --exclude=./server/node_modules --exclude=./web/node_modules \
  --exclude=./.dev --exclude=./.git --exclude=./.env --exclude=./server/dist --exclude=./web/dist --exclude=./backups \
  -cf - . | tar -C /opt/liminal-homelab -xf -
cd /opt/liminal-homelab
# Item 64: RESTORE_SH_FROM=<file> runs everything with another restore.sh (an older one, to see which cases it fails;
# with KEEP_GOING=1 the restore checks go on after a failure).
if [ -n "${RESTORE_SH_FROM:-}" ]; then cp "$RESTORE_SH_FROM" deploy/restore.sh; echo "restore.sh replaced by $RESTORE_SH_FROM"; fi

log "first run: installs Docker, then stops because nothing starts it here"
if ./deploy/install.sh; then echo "UNEXPECTED: first run succeeded without a running dockerd"; fi
docker --version
docker compose version

log "start dockerd (systemd does this on a VM)"
(dockerd > /var/log/dockerd.log 2>&1 &)
for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info --format 'dockerd {{.ServerVersion}}'

log "second run: full install"
./deploy/install.sh

log "checks after install"
ls -la /etc/liminal /etc/liminal/tls
stat -c '%n %U:%G %a' /etc/liminal/secret.key /etc/liminal/tls/key.pem /etc/liminal/tls/cert.pem
cat .env | sed 's/POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=<set>/'
curl -fsSk https://127.0.0.1/api/v1/health; echo
docker compose ps --format '{{.Service}} {{.State}} {{.Status}}'

log "third run: idempotent, keeps key, certificate and .env"
sum_before="$(sha256sum /etc/liminal/secret.key .env /etc/liminal/tls/cert.pem)"
./deploy/install.sh > /tmp/third-run.log
sum_after="$(sha256sum /etc/liminal/secret.key .env /etc/liminal/tls/cert.pem)"
[ "$sum_before" = "$sum_after" ] && echo "key, .env and certificate unchanged" || { echo "CHANGED"; exit 1; }

log "write something, back up, change it, restore, check it is back"
docker compose exec -T db psql -U liminal -d liminal -q -c "INSERT INTO settings (key, value) VALUES ('test.marker', '\"before-backup\"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;"
./deploy/backup.sh
backup="$(ls -1 backups/liminal-*.dump | tail -n 1)"
docker compose exec -T db psql -U liminal -d liminal -q -c "UPDATE settings SET value = '\"after-backup\"'::jsonb WHERE key = 'test.marker';"
if ./deploy/restore.sh "$backup"; then echo "UNEXPECTED: restore ran without --yes"; exit 1; fi
./deploy/restore.sh "$backup" --yes
marker="$(docker compose exec -T db psql -U liminal -d liminal -tA -c "SELECT value FROM settings WHERE key = 'test.marker';")"
echo "marker after restore: $marker"
[ "$marker" = '"before-backup"' ] || { echo "RESTORE FAILED"; exit 1; }

log "restore never leaves the app without a working database (item 59b)"
bash ./deploy/dev/install-test/restore-checks.sh

log "update path"
./deploy/update.sh
ls -1 backups

log "setup token still available (no admin yet)"
docker compose exec -T app node server/dist/cli.js setup-token | sed 's/./x/g'

log "ALL INSTALL CHECKS PASSED"
