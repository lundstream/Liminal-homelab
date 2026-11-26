#!/usr/bin/env bash
# Builds the answer ISO for lab-win on the lab host (docs/lab.md): autounattend.xml with the
# Administrator password filled in. The password arrives on stdin (it lives in .dev/lab/ on the
# workstation) and is written only into the ISO, which is removed after the install.
#
#   make-win-answer.sh <template> < password
set -euo pipefail
template="$1"
pw="$(cat)"
case "$pw" in *[!A-Za-z0-9_-]*) echo "the password may use only letters, digits, - and _" >&2; exit 2 ;; esac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sed "s|__ADMIN_PASSWORD__|$pw|g" "$template" > "$work/autounattend.xml"
genisoimage -quiet -output /var/lib/vz/template/iso/lab-win-answer.iso -volid LABANSWER -joliet -rock "$work/autounattend.xml"
echo /var/lib/vz/template/iso/lab-win-answer.iso
