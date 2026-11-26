#!/usr/bin/env bash
# Item 38: records what the stack's containers run, for the app's own state (Settings, This app):
# each container's service, image, image id and the image's registry digests, and the commit of
# this checkout. Written to /etc/liminal/state/running.json, which the app reads (mounted read only)
# and never writes. Run by deploy/install.sh and deploy/update.sh after they start the stack.
set -euo pipefail

cd "$(dirname "$0")/../.."
dir=/etc/liminal/state
mkdir -p "$dir"
commit="$(git rev-parse HEAD 2>/dev/null || true)"
tmp="$(mktemp "$dir/.running.XXXXXX")"
{
  printf '{"writtenAt":"%s","commit":"%s","containers":[' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$commit"
  first=1
  while read -r id; do
    [ -n "$id" ] || continue
    c="$(docker inspect --format '{"service":{{json (index .Config.Labels "com.docker.compose.service")}},"name":{{json .Name}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"started":{{json .State.StartedAt}}' "$id")"
    img="$(docker inspect --format '{{.Image}}' "$id")"
    digests="$(docker image inspect --format '{{json .RepoDigests}}' "$img")"
    [ "$first" = 1 ] || printf ','
    first=0
    printf '%s,"repoDigests":%s}' "$c" "$digests"
  done < <(docker compose ps -q)
  printf ']}\n'
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$dir/running.json"
echo "==> Recorded what runs in $dir/running.json"
