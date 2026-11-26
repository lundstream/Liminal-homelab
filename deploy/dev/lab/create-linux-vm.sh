#!/usr/bin/env bash
# Creates one Linux lab VM from a Debian cloud image on the lab host (docs/lab.md).
# Runs on the lab host as root. Refuses anything outside the lab's limits
# (docs/brief-continuation-4.md): VMID 9000 to 9099, a name starting with lab-, the tag
# liminal-lab, and the lab's total of 20 GB RAM and 150 GB disk (VMs and containers).
#
#   create-linux-vm.sh <vmid> <name> <image in /var/lib/vz/import> <memory MB> <disk GB> [storage] [cores]
#
# storage: local-lvm (LVM-thin, snapshots; the default) or a storage the lab created
# itself, such as lab-nosnap (a directory storage; the disk is raw there, so Proxmox cannot
# snapshot it and a backup has to be the safety net: item 29).
set -euo pipefail
vmid="$1"; name="$2"; image="$3"; mem="$4"; disk="$5"; storage="${6:-local-lvm}"; cores="${7:-2}"

die() { echo "refused: $*" >&2; exit 2; }
[ "$vmid" -ge 9000 ] && [ "$vmid" -le 9099 ] || die "VMID $vmid is outside 9000-9099"
case "$name" in lab-*) ;; *) die "name $name does not start with lab-" ;; esac
case "$storage" in local-lvm|lab-*) ;; *) die "storage $storage is neither local-lvm nor one the lab made" ;; esac
qm status "$vmid" >/dev/null 2>&1 && die "VMID $vmid exists already"
pct status "$vmid" >/dev/null 2>&1 && die "VMID $vmid exists already (a container)"
[ -f "/var/lib/vz/import/$image" ] || die "no image /var/lib/vz/import/$image"
[ -f "/var/lib/vz/template/iso/$name-seed.iso" ] || die "no seed ISO for $name (make-seed.sh first)"

# The lab's budget: every lab VM's and container's memory and disk, plus this one.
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
free_gb="$(pvesm status --storage "$storage" | awk 'NR==2 {print int($6/1024/1024)}')"
[ "$free_gb" -gt $((disk + 10)) ] || die "only $free_gb GB free on $storage"
echo "lab before: ${lab_mem} MB, ${lab_disk} GB; available: ${free_mb} MB RAM, ${free_gb} GB on $storage"

opts="discard=on,iothread=1,ssd=1"
[ "$storage" = local-lvm ] || opts="$opts,format=raw"
qm create "$vmid" --name "$name" --tags liminal-lab --ostype l26 \
  --memory "$mem" --cores "$cores" --cpu host --scsihw virtio-scsi-single \
  --net0 virtio,bridge=vmbr0 --agent enabled=1 --serial0 socket \
  --scsi0 "$storage:0,import-from=local:import/$image,$opts" \
  --ide2 "local:iso/$name-seed.iso,media=cdrom" --boot order=scsi0 \
  --description "Liminal lab VM (docs/lab.md in the Liminal Homelab repository). Safe to delete with the lab."
qm disk resize "$vmid" scsi0 "${disk}G"
qm start "$vmid"
echo "created and started $vmid $name on $storage"
