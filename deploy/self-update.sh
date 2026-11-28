#!/usr/bin/env bash
# Item 56: the app updates itself behind the safety net it gives others (docs/self-update.md). This runs as root on
# the app's own VM, outside the app's container; the app only writes requests into a folder (inbox) and reads what this
# writes back (outbox). A request is untrusted text: every value is checked against a strict pattern before use, and
# nothing in it is ever run.
#
#   self-update.sh install-units   the folders and the systemd path unit that runs `process` (install.sh, update.sh)
#   self-update.sh identity        writes outbox/identity.json: this machine's SMBIOS UUID, the clone's origin, commit, version
#   self-update.sh process         handles the requests in the inbox, one at a time (the path unit runs it)
#
# Requests (key=value lines):
#   check.request    remote=<the address the owner confirmed>
#   update.request   remote, tag, commit, job, snapshot, hypervisor, node, vmid
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SU_DIR=/etc/liminal/self-update
INBOX="$SU_DIR/inbox"
OUTBOX="$SU_DIR/outbox"
LOG="$SU_DIR/self-update.log"
APP_UID=1000 # the app container's user (node)

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG" >&2; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# Text that goes into a JSON string: only plain characters, cut to a length.
clean() { printf '%s' "$1" | tr -cd 'A-Za-z0-9 .,:;_/()@+=#%-' | cut -c1-"${2:-300}"; }
# Writes a file in the outbox atomically, readable by the app.
put() { local tmp; tmp="$(mktemp "$OUTBOX/.tmp.XXXXXX")"; cat > "$tmp"; chmod 644 "$tmp"; mv "$tmp" "$OUTBOX/$1"; }

cd "$APP_DIR"
# shellcheck source=deploy/lib/brand.sh
. deploy/lib/brand.sh

product_uuid() { tr 'A-Z' 'a-z' < /sys/class/dmi/id/product_uuid 2>/dev/null | tr -cd '0-9a-f-' || true; }
origin() { git remote get-url origin 2>/dev/null || true; }
version_at() { git show "$1:package.json" 2>/dev/null | sed -n 's/^  "version": "\([0-9][0-9.]*\)".*/\1/p' | head -1; }
# a is newer than b (both X.Y.Z)
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; }

write_identity() {
  local ips
  ips="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$' | sed 's/.*/"&"/' | paste -sd, - || true)"
  put identity.json <<EOF
{"writtenAt":"$(now)","productUuid":"$(product_uuid)","origin":"$(clean "$(origin)")","commit":"$(git rev-parse HEAD)","branch":"$(clean "$(git symbolic-ref -q --short HEAD || echo detached)")","version":"$(version_at HEAD)","ips":[${ips}]}
EOF
}

status() { # state, then key=value pairs (already clean)
  local state="$1"; shift
  local extra=""
  for kv in "$@"; do extra="$extra,\"${kv%%=*}\":\"$(clean "${kv#*=}" 600)\""; done
  put status.json <<EOF
{"at":"$(now)","state":"$state"$extra}
EOF
  say "status: $state $*"
}

# Reads a request into variables, refusing anything that does not match its pattern.
declare -A REQ
read_request() {
  REQ=()
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    key="${line%%=*}"; value="${line#*=}"
    case "$key" in
      remote) [[ "$value" =~ ^[A-Za-z0-9@:/._~+-]{1,300}$ ]] ;;
      tag) [[ "$value" =~ ^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$ ]] ;;
      commit) [[ "$value" =~ ^[0-9a-f]{40}$ ]] ;;
      job|hypervisor) [[ "$value" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] ;;
      snapshot) [[ "$value" =~ ^liminal_self_[0-9a-f]{12}$ ]] ;;
      node) [[ "$value" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$ ]] ;;
      vmid) [[ "$value" =~ ^[0-9]{3,9}$ ]] ;;
      *) say "refused: unknown key in a request"; return 1 ;;
    esac || { say "refused: a bad value for $key"; return 1; }
    REQ[$key]="$value"
  done < "$1"
}

# The tags this installation may update to: vX.Y.Z, newer than the running version, a descendant of the running
# commit, and with a good signature when allowed signers are configured.
list_tags() {
  local current head signers first=1 tag obj peeled commit date sig ok
  current="$(version_at HEAD)"; head="$(git rev-parse HEAD)"
  signers="$(git config --get gpg.ssh.allowedSignersFile || true)"
  printf '['
  while read -r tag obj peeled date; do
    [[ "$tag" =~ ^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$ ]] || continue
    commit="${peeled:-$obj}"
    [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || commit="$obj"
    ok=true
    newer "${tag#v}" "$current" || ok=false
    [ "$commit" != "$head" ] && git merge-base --is-ancestor "$head" "$commit" 2>/dev/null || ok=false
    if [ -n "$signers" ]; then
      if git verify-tag "$tag" >/dev/null 2>&1; then sig=good; else sig=bad; ok=false; fi
    else
      sig=not-configured
    fi
    [ "$first" = 1 ] || printf ','
    first=0
    printf '{"tag":"%s","commit":"%s","date":"%s","signature":"%s","offered":%s,"newer":%s,"descendant":%s}' "$tag" "$commit" "$(clean "$date")" "$sig" "$ok" \
      "$(newer "${tag#v}" "$current" && echo true || echo false)" \
      "$([ "$commit" != "$head" ] && git merge-base --is-ancestor "$head" "$commit" 2>/dev/null && echo true || echo false)"
  done < <(git for-each-ref --format='%(refname:short) %(objectname) %(*objectname) %(creatordate:iso-strict)' refs/tags)
  printf ']'
}

# Found on the lab: git refuses a tag that moved ("would clobber existing tag"), which is right (a version tag should
# never move), but --quiet hid why. The answer now says it, and git's words go to the log.
FETCH_WHY=""
fetch_tags() {
  local out
  if out="$(timeout 120 git fetch --prune --prune-tags --tags origin 2>&1)"; then return 0; fi
  printf '%s\n' "$out" >> "$LOG"
  if printf '%s' "$out" | grep -q 'would clobber existing tag'; then
    FETCH_WHY="a tag now points at another commit than when this machine fetched it ($(printf '%s' "$out" | grep 'would clobber' | sed -n 's/.*] *\(v[0-9.]*\) .*/\1/p' | paste -sd, -)), and git refuses to move it: a version tag should never move. If you moved it on purpose, remove the old one on the VM with git -C $APP_DIR tag -d and the tag"
  else
    FETCH_WHY="$(printf '%s' "$out" | tail -1)"
  fi
  return 1
}

do_check() {
  local remote="${REQ[remote]:-}"
  if [ -z "$remote" ] || [ "$remote" != "$(origin)" ]; then
    put tags.json <<EOF
{"checkedAt":"$(now)","error":"The confirmed address is not this installation's origin ($(clean "$(origin)")); nothing was fetched.","tags":[]}
EOF
    return
  fi
  if ! fetch_tags; then
    put tags.json <<EOF
{"checkedAt":"$(now)","error":"Fetching the tags from $(clean "$remote") failed: $(clean "$FETCH_WHY" 500)","tags":[]}
EOF
    return
  fi
  put tags.json <<EOF
{"checkedAt":"$(now)","error":null,"origin":"$(clean "$remote")","current":{"commit":"$(git rev-parse HEAD)","version":"$(version_at HEAD)"},"signers":$([ -n "$(git config --get gpg.ssh.allowedSignersFile || true)" ] && echo true || echo false),"tags":$(list_tags)}
EOF
}

# The app's own check, from outside its container: it answers over HTTPS, runs the expected commit, and says its
# migrations are applied and its background work ran (selfCheck "ok").
health_ok() {
  local body port
  port="$(sed -n 's/^LIMINAL_HTTPS_PORT=//p' .env 2>/dev/null | head -1)"
  body="$(curl -fsSk --max-time 15 "https://127.0.0.1:${port:-443}/api/v1/health" 2>/dev/null || true)"
  [ -n "$body" ] || { HEALTH_WHY="the API does not answer"; return 1; }
  printf '%s' "$body" | grep -q "\"commit\":\"$1\"" || { HEALTH_WHY="it does not run commit ${1:0:12}"; return 1; }
  printf '%s' "$body" | grep -q '"selfCheck":"ok"' || { HEALTH_WHY="its own check says: $(printf '%s' "$body" | sed -n 's/.*"selfCheck":"\([^"]*\)".*/\1/p' | head -1)"; return 1; }
}

rollback() { # reason
  local reason="$1" pw tries=0 rc
  status rolling_back "job=${REQ[job]:-}" "reason=$reason" "snapshot=${REQ[snapshot]}" "tag=${REQ[tag]}"
  pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' .env | head -1)"
  # The previous version's own command line: the code that was known to work asks Proxmox to roll this VM back to the
  # job's snapshot and start it. It checks the VM's SMBIOS UUID against this machine's before it asks.
  while [ "$tries" -lt 30 ]; do
    tries=$((tries + 1))
    set +e
    # The password goes in docker's environment (readable by root only), never on its command line (item 58).
    DATABASE_URL="postgres://liminal:${pw}@db:5432/liminal" docker run --rm --network liminal-homelab_default \
      -e NODE_ENV=production -e DATABASE_URL \
      -e LIMINAL_SECRET_KEY_FILE=/run/secrets/liminal.key -v /etc/liminal/secret.key:/run/secrets/liminal.key:ro \
      liminal-homelab:previous node server/dist/cli.js self-rollback \
      --hypervisor "${REQ[hypervisor]}" --node "${REQ[node]}" --vmid "${REQ[vmid]}" --snapshot "${REQ[snapshot]}" \
      --uuid "$(product_uuid)" --job "${REQ[job]}" --reason "$(clean "$reason" 400)" >>"$LOG" 2>&1
    rc=$?
    set -e
    # 0: Proxmox took the rollback (this VM stops now). 3: Proxmox did not answer: try again in a minute.
    [ "$rc" = 0 ] && { say "rollback asked of Proxmox; this VM goes back to ${REQ[snapshot]}"; sleep 300; return 0; }
    [ "$rc" = 3 ] || break
    sleep 60
  done
  status rollback_failed "job=${REQ[job]:-}" "reason=$reason" "snapshot=${REQ[snapshot]}" "what=Roll the VM back by hand in Proxmox to snapshot ${REQ[snapshot]}, then start it"
  return 1
}

do_update() {
  local remote="${REQ[remote]:-}" tag="${REQ[tag]:-}" commit="${REQ[commit]:-}" from
  for k in remote tag commit job snapshot hypervisor node vmid; do [ -n "${REQ[$k]:-}" ] || { status refused "job=${REQ[job]:-}" "reason=the request has no $k"; return; }; done
  from="$(git rev-parse HEAD)"
  [ "$remote" = "$(origin)" ] || { status refused "job=${REQ[job]:-}" "reason=the confirmed address is not this installation's origin"; return; }
  fetch_tags || { status refused "job=${REQ[job]:-}" "reason=fetching the tags failed: $FETCH_WHY"; return; }
  [ "$(git rev-parse -q --verify "refs/tags/$tag^{commit}" || true)" = "$commit" ] || { status refused "job=${REQ[job]:-}" "reason=the tag $tag does not point at the commit the owner was shown"; return; }
  [ "$commit" != "$from" ] && git merge-base --is-ancestor "$from" "$commit" || { status refused "job=${REQ[job]:-}" "reason=$tag does not continue the history of the running commit"; return; }
  newer "${tag#v}" "$(version_at HEAD)" || { status refused "job=${REQ[job]:-}" "reason=$tag is not newer than the running version"; return; }
  if [ -n "$(git config --get gpg.ssh.allowedSignersFile || true)" ]; then git verify-tag "$tag" >/dev/null 2>&1 || { status refused "job=${REQ[job]:-}" "reason=the signature of $tag is not good"; return; }; fi

  status updating "job=${REQ[job]}" "tag=$tag" "from=$from" "to=$commit"
  docker tag liminal-homelab:local liminal-homelab:previous
  if git symbolic-ref -q HEAD >/dev/null; then git merge --quiet --ff-only "$commit"; else git -c advice.detachedHead=false checkout --quiet --detach "$commit"; fi
  local why=""
  ./deploy/update.sh >>"$LOG" 2>&1 || why="deploy/update.sh did not finish (see $LOG)"
  if [ -z "$why" ]; then
    sleep 20
    for i in 1 2 3; do
      HEALTH_WHY=""
      health_ok "$commit" && break
      why="the check from outside failed three times, a minute apart: $HEALTH_WHY"
      [ "$i" = 3 ] || sleep 60
    done
    health_ok "$commit" && why=""
  fi
  if [ -z "$why" ]; then
    status updated "job=${REQ[job]}" "tag=$tag" "from=$from" "to=$commit"
    write_identity
    return
  fi
  rollback "$tag failed: $why"
}

case "${1:-}" in
  install-units)
    install -d -m 755 "$SU_DIR" "$OUTBOX"
    install -d -m 770 -o "$APP_UID" -g "$APP_UID" "$INBOX"
    cat > /etc/systemd/system/liminal-homelab-self-update.path <<EOF
[Unit]
Description=$BRAND_NAME: requests from the app to update itself

[Path]
PathExistsGlob=$INBOX/*.request
MakeDirectory=false

[Install]
WantedBy=paths.target
EOF
    cat > /etc/systemd/system/liminal-homelab-self-update.service <<EOF
[Unit]
Description=$BRAND_NAME: handle a request to update itself
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$APP_DIR
ExecStart=$APP_DIR/deploy/self-update.sh process
EOF
    systemctl daemon-reload
    systemctl enable --now liminal-homelab-self-update.path >/dev/null
    write_identity
    echo "==> Self-update requests are handled by liminal-homelab-self-update.path"
    ;;
  identity)
    write_identity
    ;;
  process)
    exec 9>/run/lock/liminal-homelab-self-update.lock
    flock -n 9 || exit 0
    for f in "$INBOX"/*.request; do
      [ -e "$f" ] || [ -L "$f" ] || continue
      name="$(basename "$f")"
      # Item 58: the request is first moved (a rename, which never follows a link) into a folder only root can
      # reach, so the app cannot swap it afterwards; then only a plain file is read, and at most 4 KiB of it. A
      # link (to /proc/kcore, a pipe, a huge file) is refused without being opened.
      wd="$(mktemp -d /etc/liminal/.self-update-work.XXXXXX)"
      mv -f -- "$f" "$wd/request"
      if [ -L "$wd/request" ] || [ ! -f "$wd/request" ]; then
        rm -rf -- "$wd"; status refused "reason=a request that is not a plain file"; continue
      fi
      head -c 4096 -- "$wd/request" > "$wd/body"
      if ! read_request "$wd/body"; then rm -rf -- "$wd"; status refused "reason=a request with a value that is not allowed"; continue; fi
      rm -rf -- "$wd"
      write_identity
      case "$name" in
        check.request) do_check ;;
        update.request) do_update ;;
        identity.request) : ;;
        *) say "ignored $name" ;;
      esac
    done
    ;;
  *)
    echo "usage: self-update.sh install-units | identity | process" >&2
    exit 2
    ;;
esac
