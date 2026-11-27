#!/usr/bin/env bash
# Item 48b (docs/lab.md): the official cloud images of an Ubuntu and a dnf guest, each checked against
# the checksum file published next to it. Runs on the lab host as root; writes only to /var/lib/vz/import.
set -euo pipefail
cd /var/lib/vz/import

# Ubuntu 24.04 LTS, the release build of 2026-08-14 (cloud-images.ubuntu.com).
u=https://cloud-images.ubuntu.com/releases/noble/release-20260814
curl -fsSL -o ubuntu-noble-20260814.SHA256SUMS "$u/SHA256SUMS"
curl -fsSL -o ubuntu-noble-20260814.img "$u/ubuntu-24.04-server-cloudimg-amd64.img"
want=$(awk '$2 == "*ubuntu-24.04-server-cloudimg-amd64.img" {print $1}' ubuntu-noble-20260814.SHA256SUMS)
got=$(sha256sum ubuntu-noble-20260814.img | awk '{print $1}')
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "ubuntu checksum mismatch: $want $got"; exit 1; }
mv ubuntu-noble-20260814.img ubuntu-noble-20260814.qcow2   # Proxmox imports qcow2 by its name
echo "ubuntu ok $got"

# AlmaLinux 9.8, the GenericCloud build of 2026-08-10 (vault.almalinux.org, the project's archive).
a=https://vault.almalinux.org/9.8/cloud/x86_64/images
f=AlmaLinux-9-GenericCloud-9.8-20260810.x86_64.qcow2
curl -fsSL -o alma-9.8-20260810.CHECKSUM "$a/CHECKSUM"
curl -fsSL -o "$f" "$a/$f"
# The CHECKSUM file has "hash  name" lines (found when the first form, "SHA256 (name) = hash", matched nothing).
want=$(awk -v f="$f" '$2 == f {print $1}' alma-9.8-20260810.CHECKSUM)
got=$(sha256sum "$f" | awk '{print $1}')
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "alma checksum mismatch: $want $got"; exit 1; }
echo "alma ok $got"
