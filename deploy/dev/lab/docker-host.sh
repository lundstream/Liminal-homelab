#!/usr/bin/env bash
# Item 29.3 (docs/lab.md): makes lab-docker a Docker host as docs/setup-docker.md expects, and
# starts the two test containers. Runs on lab-docker as root (sudo bash -s < docker-host.sh).
#
# Docker from Docker's own repository (as deploy/install.sh does for the app VM). Then:
#  - "web": a plain container on nginx:mainline-alpine, where that tag locally points at the
#    older nginx:1.27-alpine image, so the registry has a newer image for it: a good update.
#  - project "shop", service "app": busybox:1.37, where that tag locally points at BusyBox
#    1.36, and a command that only starts on 1.36: the real busybox:1.37 from the registry
#    is a deliberately broken update (the case item 19 ran on the dev Docker host).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null; then
  apt-get install -y -q ca-certificates curl >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -q >/dev/null
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
fi
docker --version
docker compose version

# The app's user, as docs/setup-docker.md says: member of the docker group.
id liminal >/dev/null 2>&1 || useradd -m -s /bin/bash -G docker liminal
usermod -aG docker liminal
install -d -m 700 -o liminal -g liminal /home/liminal/.ssh

docker pull -q nginx:1.27-alpine
docker tag nginx:1.27-alpine nginx:mainline-alpine
docker pull -q busybox:1.36
docker tag busybox:1.36 busybox:1.37

docker rm -f web >/dev/null 2>&1 || true
docker run -d --name web -e SITE=lab-web --label role=lab-test --restart unless-stopped -p 8080:80 nginx:mainline-alpine

install -d /opt/shop
cat > /opt/shop/compose.yaml <<'EOF'
# Item 29.3: a compose service whose configuration only starts on BusyBox 1.36.
services:
  app:
    image: busybox:1.37
    restart: unless-stopped
    environment: [SHOP=lab-shop]
    labels: [role=lab-test]
    ports: ["8081:8080"]
    command: ["sh", "-c", "busybox | head -1 | grep -q 'v1.36' && exec httpd -f -p 8080 || { echo 'this configuration only starts on BusyBox 1.36' >&2; exit 3; }"]
EOF
cd /opt/shop && docker compose -p shop up -d --pull never
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'
