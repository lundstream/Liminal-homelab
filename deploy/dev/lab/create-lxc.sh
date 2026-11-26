#!/usr/bin/env bash
# Creates one Linux lab container (LXC) from a Proxmox template on the lab host (item 29.4,
# docs/lab.md). Runs on the lab host as root, with the same limits as create-linux-vm.sh:
# VMID 9000 to 9099, a name starting with lab-, the tag liminal-lab, the lab's 20 GB of RAM
# and 150 GB of disk (VMs and containers together). Unprivileged, root disk on local-lvm
# (LVM-thin: snapshots), DHCP on vmbr0, the lab admin's key for root (building only).
#
#   create-lxc.sh <vmid> <name> <template in local:vztmpl> <memory MB> <disk GB> <public key file>
set -euo pipefail
vmid="$1"; name="$2"; template="$3"; mem="$4"; disk="$5"; keyfile="$6"

die() { echo "refused: $*" >&2; exit 2; }
[ "$vmid" -ge 9000 ] && [ "$vmid" -le 9099 ] || die "VMID $vmid is outside 9000-9099"
case "$name" in lab-*) ;; *) die "name $name does not start with lab-" ;; esac
qm status "$vmid" >/dev/null 2>&1 && die "VMID $vmid exists already (a VM)"
pct status "$vmid" >/dev/null 2>&1 && die "VMID $vmid exists already"
[ -f "/var/lib/vz/template/cache/$template" ] || die "no template $template (pveam download local $template)"

lab_mem=0; lab_disk=0
for id in $(qm list | awk 'NR>1 && $1>=9000 && $1<=9099 {print $1}'); do
  m="$(qm config "$id" | awk '/^memory:/ {print $2}')"; lab_mem=$((lab_mem + ${m:-0}))
  d="$(qm config "$id" | grep -oE 'size=[0-9]+G' | tr -dc '0-9\n' | awk '{s+=$1} END {print s+0}')"; lab_disk=$((lab_disk + ${d:-0}))
done
for id in $(pct list | awk 'NR>1 && $1>=9000 && $1<=9099 {print $1}'); do
  m="$(pct config "$id" | awk '/^memory:/ {print $2}')"; lab_mem=$((lab_mem + ${m:-0}))
  d="$(pct config "$id" | grep -oE 'size=[0-9]+G' | tr -dc '0-9\n' | awk '{s+=$1} END {print s+0}')"; lab_disk=$((lab_disk + ${d:-0}))
done
[ $((lab_mem + mem)) -le 20480 ] || die "lab memory would be $((lab_mem + mem)) MB (> 20480)"
[ $((lab_disk + disk)) -le 150 ] || die "lab disk would be $((lab_disk + disk)) GB (> 150)"
free_mb="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
[ "$free_mb" -gt $((mem + 4096)) ] || die "only $free_mb MB available"
echo "lab before: ${lab_mem} MB, ${lab_disk} GB; available: ${free_mb} MB RAM"

pct create "$vmid" "local:vztmpl/$template" --hostname "$name" --tags liminal-lab \
  --memory "$mem" --swap 256 --cores 1 --rootfs "local-lvm:$disk" \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --unprivileged 1 --features nesting=1 \
  --ssh-public-keys "$keyfile" --timezone Europe/Stockholm \
  --description "Liminal lab container (docs/lab.md in the Liminal Homelab repository). Safe to delete with the lab."
pct start "$vmid"
echo "created and started container $vmid $name"
