#!/usr/bin/env bash
# Builds a NoCloud seed ISO (volume label "cidata") for one lab VM on the lab host.
# Runs on the lab host as root (docs/lab.md). The host's `local` storage has no
# "snippets" content and the lab may not change storage definitions, so the lab uses its
# own seed ISO instead of Proxmox's cloud-init drive.
#
#   make-seed.sh <name> <user-data file> <public key file>
#
# Writes /var/lib/vz/template/iso/<name>-seed.iso.
set -euo pipefail
name="$1"; userdata="$2"; keyfile="$3"
case "$name" in lab-*) ;; *) echo "lab VM names start with lab-" >&2; exit 2 ;; esac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
key="$(head -n1 "$keyfile")"
sed -e "s|__LAB_ADMIN_KEY__|$key|" -e "s|__NAME__|$name|g" "$userdata" > "$work/user-data"
printf 'instance-id: %s-1\nlocal-hostname: %s\n' "$name" "$name" > "$work/meta-data"
genisoimage -quiet -output "/var/lib/vz/template/iso/$name-seed.iso" -volid cidata -joliet -rock \
  "$work/user-data" "$work/meta-data"
echo "/var/lib/vz/template/iso/$name-seed.iso"
