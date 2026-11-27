#!/usr/bin/env bash
# Installs the app on a fresh, dedicated Debian 12 or 13 VM. Run it as root from
# the cloned repository, which becomes the install directory:
#
#   sudo apt-get install -y git
#   sudo git clone <repository url> /opt/liminal-homelab
#   cd /opt/liminal-homelab && sudo ./deploy/install.sh
#
# What it does, in order (safe to run again; nothing that exists is replaced):
#   1. installs Docker Engine and the compose plugin from Docker's apt repository
#   2. creates /etc/liminal/secret.key (encrypts credentials; back it up!)
#   3. creates a self-signed TLS certificate in /etc/liminal/tls (replace it with
#      your own any time; the app uses whatever is there)
#   4. writes .env (database password, time zone, HTTPS port)
#   5. builds the image and starts the stack
#   6. installs a daily database backup (systemd timer)
#   7. prints the address and the one-time setup token
set -euo pipefail

cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh
ETC_DIR=/etc/liminal
APP_UID=1000 # the "node" user inside the container

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run this as root (sudo ./deploy/install.sh)"
[ -f docker-compose.yml ] || die "run this from the repository (docker-compose.yml not found in $APP_DIR)"

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" != "debian" ]; then
    echo "Note: this script is written for Debian; found ${PRETTY_NAME:-unknown}. Continuing."
  fi
fi

step "Installing $BRAND_NAME in $APP_DIR"

# ---- 1. Docker -------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  step "Installing Docker Engine and the compose plugin (Docker's apt repository)"
  apt-get update -q
  apt-get install -y -q ca-certificates curl openssl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  codename="${VERSION_CODENAME:?cannot tell the Debian release: VERSION_CODENAME is missing from /etc/os-release}"
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $codename stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
else
  echo "Docker is already installed: $(docker --version)"
fi
command -v openssl >/dev/null 2>&1 || apt-get install -y -q openssl
if [ -d /run/systemd/system ]; then
  systemctl enable --now docker >/dev/null
fi
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start it (systemctl start docker) and run this script again."

# ---- 2. Secret key ---------------------------------------------------------
install -m 0755 -d "$ETC_DIR"
if [ ! -f "$ETC_DIR/secret.key" ]; then
  step "Creating the secret key $ETC_DIR/secret.key"
  (umask 077 && head -c 32 /dev/urandom | base64 > "$ETC_DIR/secret.key")
  NEW_KEY=1
else
  echo "Keeping the existing secret key $ETC_DIR/secret.key"
  NEW_KEY=0
fi
# The container runs as uid $APP_UID and reads the key through a read-only mount.
chown "$APP_UID:$APP_UID" "$ETC_DIR/secret.key"
chmod 0400 "$ETC_DIR/secret.key"

# ---- 3. TLS certificate ----------------------------------------------------
install -m 0755 -d "$ETC_DIR/tls"
if [ ! -f "$ETC_DIR/tls/cert.pem" ] || [ ! -f "$ETC_DIR/tls/key.pem" ]; then
  step "Creating a self-signed TLS certificate (replace it with your own any time)"
  host="$(hostname -f 2>/dev/null || hostname)"
  ips="$(hostname -I 2>/dev/null || true)"
  san="DNS:$host,DNS:$(hostname),DNS:localhost,IP:127.0.0.1"
  for ip in $ips; do case "$ip" in *:*) ;; *) san="$san,IP:$ip" ;; esac; done
  openssl req -x509 -newkey rsa:3072 -nodes -days 825 -sha256 \
    -subj "/CN=$host/O=$BRAND_NAME" -addext "subjectAltName=$san" \
    -keyout "$ETC_DIR/tls/key.pem" -out "$ETC_DIR/tls/cert.pem" 2>/dev/null
fi
chown "$APP_UID:$APP_UID" "$ETC_DIR/tls/key.pem" "$ETC_DIR/tls/cert.pem"
chmod 0400 "$ETC_DIR/tls/key.pem"
chmod 0444 "$ETC_DIR/tls/cert.pem"

# ---- 4. .env ---------------------------------------------------------------
if [ ! -f .env ]; then
  step "Writing .env"
  tz="$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)"
  (umask 077 && cat > .env <<EOF
# Created by deploy/install.sh. Maintenance windows use this time zone.
POSTGRES_PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)
TZ=${tz:-UTC}
LIMINAL_HTTPS_PORT=443
EOF
  )
else
  echo "Keeping the existing .env"
fi
# shellcheck disable=SC1091
. ./.env
PORT="${LIMINAL_HTTPS_PORT:-443}"
install -m 0700 -d backups

# ---- 5. Build and start ----------------------------------------------------
step "Building the image (a few minutes the first time)"
# Item 38: the image says what it was built from (Settings, This app).
LIMINAL_COMMIT="$(git rev-parse HEAD 2>/dev/null || true)"
LIMINAL_BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export LIMINAL_COMMIT LIMINAL_BUILT_AT
docker compose build --pull
step "Starting the stack"
docker compose up -d

printf 'Waiting for the app to answer'
for _ in $(seq 1 90); do
  if curl -fsSk "https://127.0.0.1:$PORT/api/v1/health" >/dev/null 2>&1; then ok=1; break; fi
  printf '.'; sleep 2
done
echo
[ "${ok:-0}" = 1 ] || die "the app did not answer on https://127.0.0.1:$PORT. Look at: docker compose logs app"
bash ./deploy/lib/record-running.sh || echo "WARNING: could not record what runs; the app shows it as not recorded"

# ---- 6. Daily backup -------------------------------------------------------
if [ -d /run/systemd/system ]; then
  step "Installing the daily database backup (03:30, keeps 14)"
  cat > /etc/systemd/system/liminal-homelab-backup.service <<EOF
[Unit]
Description=$BRAND_NAME database backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$APP_DIR
ExecStart=$APP_DIR/deploy/backup.sh
EOF
  cat > /etc/systemd/system/liminal-homelab-backup.timer <<EOF
[Unit]
Description=$BRAND_NAME database backup, daily

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now liminal-homelab-backup.timer >/dev/null
  # Item 56: the updater the app can ask to update itself behind a snapshot of its own VM (docs/self-update.md).
  bash ./deploy/self-update.sh install-units || echo "WARNING: the self-update could not be set up; update by hand"
else
  echo "No systemd: schedule deploy/backup.sh yourself (see docs/backup-restore.md)."
fi

# ---- 7. Done ---------------------------------------------------------------
fp="$(openssl x509 -in "$ETC_DIR/tls/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
addr="$(hostname -I 2>/dev/null | awk '{print $1}')"
url="https://${addr:-$(hostname)}$([ "$PORT" = 443 ] || echo ":$PORT")/"
token="$(docker compose exec -T app node server/dist/cli.js setup-token 2>/dev/null || true)"

cat <<EOF

$BRAND_NAME is running.

  Open:              $url
  TLS fingerprint:   $fp
                     (the browser warns about the self-signed certificate; compare this fingerprint)
EOF
if [ -n "$token" ]; then
  cat <<EOF
  Setup token:       $token
                     (asked for once, to create the admin account)
EOF
fi
cat <<EOF

  Install directory: $APP_DIR
  Secret key:        $ETC_DIR/secret.key
  Database backups:  $APP_DIR/backups (daily at 03:30)
EOF
if [ "$NEW_KEY" = 1 ]; then
  cat <<EOF

IMPORTANT: copy $ETC_DIR/secret.key somewhere safe, away from this VM. Every
credential is encrypted with it; a database backup is useless without it.
EOF
fi
