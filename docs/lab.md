# The lab host

The first real test (docs/first-real-test.md, scenarios A to E) ran on one dedicated lab
hypervisor that the owner lent for it (docs/brief-continuation-4.md). This file records
what the host was before anything was created, what the lab added to it, and how to reset
a scenario or remove the whole lab. It holds no secrets: the token secret, passwords and
private keys live only under `.dev/lab/` on the owner's workstation (git-ignored).

## 1. The host as found (2026-11-25, before anything was created)

Read only, over `ssh liminal-lab` (root), with `hostname`, `pveversion -v`, `pvecm status`,
`pvesh get /cluster/status`, `pvesm status`, `/etc/pve/storage.cfg`, `free`, `df`, `lvs`,
`lsblk`, `qm list`, `pct list`.

| What | Found |
| --- | --- |
| Machine | Lenovo ThinkPad P1 Gen 3, Intel Core i7-10750H (6 cores, 12 threads), 32 GB RAM, 512 GB NVMe |
| Host name | `pve-p1` (`pve-p1.home.arpa`), 192.168.1.12 on `vmbr0` |
| Proxmox VE | 9.2.26 (`proxmox-ve` 9.2.0), kernel 7.0.14-28-pve, EFI with Secure Boot |
| Cluster | **none**: `pvecm status` says `/etc/pve/corosync.conf` does not exist; `/cluster/status` lists only the node itself |
| Time zone | Europe/Stockholm |
| Free memory | 27 GB free, 28 GB available of 31 GB; swap 7 GB unused |
| Root file system | 47 GB, 6.3 GB used, 39 GB free |

### Storages

| Storage | Type | Content | Size, free | Can snapshot a VM disk |
| --- | --- | --- | --- | --- |
| `local` | directory `/var/lib/vz` | backup, iso, vztmpl, import | 47 GB, 40 GB free | not for VM disks: it does not take disk images (`images` is not in its content). Used by the lab only for ISO and cloud images |
| `local-lvm` | LVM-thin, pool `pve/data` | rootdir, images | 395 GB, 395 GB free (0 % used) | **yes** (LVM-thin snapshots). Every lab disk is here |

### Existing guests and backups: protected, never touched

| What | Found | How the lab treats it |
| --- | --- | --- |
| VMs (`qm list`) | none | nothing to protect, and nothing outside VMIDs 9000 to 9099 is ever touched |
| Containers (`pct list`) | none | as above |
| Backups on `local` (`pvesm list local --content backup`, names only) | none | never listed again, never pruned or read |
| Proxmox Backup Server on this host | `proxmox-backup-server` 4.2.10 installed and running, datastore `backup` on a 4 TB USB disk (WD40EFRX, `/dev/sda1`, mounted at `/mnt/datastore/backup`). It is **not** a storage in Proxmox VE (`storage.cfg` has only `local` and `local-lvm`) | **protected**: not read, not listed, not added as a storage, the USB disk never touched. The app never sees it |
| Bridge `vmbr1` | no ports, no address, comment "isolerad restore-test" | the owner's isolated restore-test network: not used by the lab |
| Users and tokens | only `root@pam`, no API tokens | the lab adds `liminal@pve` and its token (section 2) |

The node is not in a cluster, so the lab went ahead.

## 2. What the lab created on the host

Everything here is removed by section 5. Nothing was installed with apt on the host:
`genisoimage` and `qemu-img`, the only tools the lab needed there, were already present.

### Proxmox users and roles

| What | How it was made | Used by |
| --- | --- | --- |
| User `liminal@pve`, role `LiminalPatch`, ACL `/` | exactly as docs/first-real-test.md, "The Proxmox token", for Proxmox VE 9 (`VM.GuestAgent.Audit`): Sys.Audit, VM.Audit, VM.Snapshot, VM.Snapshot.Rollback, VM.Backup, VM.PowerMgmt, Datastore.Audit, Datastore.AllocateSpace, VM.GuestAgent.Audit, and since item 29 SDN.Use (D-180) | the app, and only the app |
| Token `liminal@pve!patch`, privilege separation off | `pveum user token add liminal@pve patch --privsep 0`; the secret went straight into `.dev/lab/proxmox-token.json` on the workstation and was typed into the app's credential form from there | the app |
| User `lab-viewer@pve`, built-in role `PVEAuditor` on `/` | read only; password in `.dev/lab/pve-viewer.json` | screenshots of the Proxmox UI (snapshots, task list) for the "Capture" points; never by the app |

### Files on the host

| Path | What |
| --- | --- |
| `/var/lib/vz/import/debian-13-genericcloud-amd64-20250814-2204.qcow2` | Debian 13.0 cloud image of 2025-08-14 (cloud.debian.org), SHA-512 checked against Debian's `SHA512SUMS`: the base of `lab-linux` |
| `/var/lib/vz/import/debian-13-genericcloud-amd64-latest.qcow2` | the current Debian 13 cloud image (13.8 on 2026-11-25), SHA-512 checked: the base of `lab-app` |
| `/var/lib/vz/import/old.sha512`, `latest.sha512` | the checksum lines used |
| `/var/lib/vz/template/iso/lab-app-seed.iso`, `lab-linux-seed.iso` | NoCloud seed ISOs (user-data with the lab admin's public key) built by `deploy/dev/lab/make-seed.sh`; ejected after the first boot |
| `/var/lib/vz/template/iso/WindowsServer2025-eval-26100.32230-en-us.iso` | Windows Server 2025 evaluation, from Microsoft's Evaluation Center (the English ISO link on https://www.microsoft.com/en-us/evalcenter/download-windows-server-2025, shown on the page without a form or sign-in on 2026-11-25) |
| `/var/lib/vz/template/iso/virtio-win-0.1.302.iso` | VirtIO drivers and guest tools, the "stable" ISO named in the virtio-win README (fedorapeople.org) |
| `/root/liminal-lab/` | the lab's scripts (`seed/`: copies of `deploy/dev/lab/*`) and download logs |

### Guests

All on `local-lvm` (LVM-thin, snapshots), tag `liminal-lab`, bridge `vmbr0` with an address
from the LAN's DHCP (read through the QEMU guest agent: no scanning). Each has a lab admin
user `labadmin` with the key `.dev/lab/lab_admin_ed25519` and passwordless sudo, made by
cloud-init, for building and checking; the app never uses it. cloud-init is switched off
after the first boot (`/etc/cloud/cloud-init.disabled`), so a later boot or a rollback never
regenerates host keys.

| VMID | Name | What | CPU, RAM, disk | Address |
| --- | --- | --- | --- | --- |
| 9001 | `lab-app` | runs the app: current Debian 13 (13.8), brought up to date at first boot, the app installed with `deploy/install.sh` from the branch `item-16` exactly as the README says, on the README's size | 2 vCPU, 2 GB, 20 GB | 192.168.1.220 |
| 9002 | `lab-linux` | the disposable Linux VM of scenarios A, B and D: Debian 13.0 from the 2025-08-14 image, **not** upgraded (126 upgrades pending, among them a kernel), QEMU guest agent installed, `apt-daily` and `apt-daily-upgrade` timers disabled so nothing installs updates by itself before or between the scenarios | 2 vCPU, 2 GB, 20 GB | 192.168.1.219 |
| 9003 | `lab-win` | the disposable Windows VM of scenarios C and E: Windows Server 2025 Standard Evaluation (Desktop Experience), build 26100.32230 from the January 2026 evaluation ISO, installed unattended (`deploy/dev/lab/lab-win.autounattend.xml`, SeaBIOS, VirtIO SCSI and network with the drivers loaded during setup), VirtIO guest tools with the QEMU guest agent at the first logon, automatic updates off by policy (`NoAutoUpdate`) so the cumulative updates since January stay pending; the app's helper installs through the Windows Update API, which the policy does not block | 4 vCPU, 6 GB, 60 GB | 192.168.1.189 |

The lab's budget: at most 20 GB of RAM and 150 GB of disk in total. With the three VMs the
lab uses 10 GB of RAM and 100 GB of thin-provisioned disk, plus about 10 GB of images and
ISOs on `local`. At the end of item 28, with every snapshot, `local-lvm` (0 % used before the
lab) was 8.3 % used: about 33 GB written. LVM warns on every rollback that the "sum of all thin
volume sizes" exceeds the pool: that counts each snapshot at its full size, not what it
holds.

`lab-win` has no lab admin user: it is reached from outside only through the QEMU guest agent
(`qm guest exec 9003 ...` as root on the host), and its Administrator password (set by the
answer file) is in `.dev/lab/win-admin.json`. The answer ISO `lab-win-answer.iso`, the only
place the password was written on the host, is removed after the install. Neither ISO from
the internet has a checksum published next to it (Microsoft's page names none; Fedora's
`CHECKSUM` file covers only the RPMs), so both were fetched over HTTPS from the official
locations and their SHA-256 recorded: Windows
`7b052573ba7894c9924e3e87ba732ccd354d18cb75a883efa9b900ea125bfd51`, VirtIO
`303f7ae40dad495d6ae474fdc571df58958a4dbc5c37a522d80f9a203867949d`. Windows Setup also left
a copy of the answer file with the password in plain text (`C:\Windows\Panther\unattend-original.xml`);
it was deleted before any snapshot of lab-win was taken.

`deploy/dev/lab/create-linux-vm.sh` and `create-win-vm.sh` refuse a VMID outside 9000 to
9099, a name without `lab-`, and anything that would take the lab past the budget; they
check free memory and free space on `local-lvm` before creating.

### On lab-app

| What | Where |
| --- | --- |
| The code | `/opt/liminal-homelab`, branch `main` since the close of item 34 (before: `item-16`, then `next`; `next` again during items 35 to 43, 44 to 51 and 52 to 58, and `main` from each close; in item 56 also two lab-only test versions, gone with the rollback to `before-56`), cloned from the local bare repository `/srv/git/liminal-homelab.git` (its `origin`). No GitHub credentials anywhere in the lab: the code arrives as a git bundle over SSH (section 4) |
| The app | as the README describes: Docker from Docker's repository, `/etc/liminal/secret.key` (a copy, as the README's step 1 asks, in `.dev/lab/lab-app-secret.key` on the workstation), the self-signed certificate in `/etc/liminal/tls/`, `.env`, the daily backup timer |
| The admin | user `owner`, created on the setup page; password in `.dev/lab/lab.json` |
| Mail catcher | container `lab-mailcatcher` (`axllent/mailpit:v1.33.0`, the image the dev environment already pins) on the app's compose network `liminal-homelab_default`; the app sends to `lab-mailcatcher:1025` without TLS or login (Settings, Mail and notifications); its inbox listens on 127.0.0.1:8025 of lab-app only. No mail leaves the lab: the owner's SMTP credentials were not available, so every mail of the test went to this catcher |
| Path to the owner's model server (item 33) | `socat` from Debian (`apt install socat`, listed as a small tool) and a transient unit `lab-ollama-relay` (`systemd-run`) relaying 172.18.0.1:11434 (the gateway of the app's compose network, reachable from the app's containers) to 127.0.0.1:11434, where an SSH session opened *from the workstation* (`ssh -R 127.0.0.1:11434:127.0.0.1:11434 lab-app`) forwards to the workstation's own Ollama (192.168.1.100, the owner's LAN Ollama). The workstation's firewall does not let lab-app in, so the workstation opens the path, and it exists only while that session runs; nothing on the owner's machines was changed. Settings, Language model points at `http://172.18.0.1:11434`. Stopped at the end of item 33 (`sudo systemctl stop lab-ollama-relay`, the SSH session closed); socat stays installed |

### Snapshots taken by hand

| VM | Snapshot | When |
| --- | --- | --- |
| 9002 `lab-linux` | `before-test` | taken again at the close of item 67 (28 November, 04:14) after rolling back to the one of item 62 (01:43), itself taken again at the close of item 58 (27 November, 11:06), after rolling back to the one of item 51 (06:38), itself taken after rolling back to the one of item 43, itself taken after rolling back to the one of item 34, itself taken (D-195) right after rolling back to the first one (scenario A step 3, 2026-11-25 21:55), so the same starting point: the `liminal` user, its sudo rule and the app's key in place, 125 upgradable packages (126 updates in the app: the new kernel adds one package), the apt timers off, no RAM state |
| 9003 `lab-win` | `before-test` | taken again at the close of item 67 (28 November, 04:14) after rolling back to the one of item 62 (01:43), itself taken again at the close of item 58 (27 November, 11:06), after rolling back to the one of item 51 (06:38), itself taken after rolling back to the one of item 43, itself taken after rolling back to the one of item 34, itself taken right after rolling back to the first one (after scenario C step 2, D-168, 2026-11-25 23:25): OpenSSH limited to lab-app, the app's key in place, updates pending (5 in the app at the close), no helper yet, no RAM state. Taken at 22:49 (Swedish time), lab-linux's at 22:49 too, lab-app's right after |
| 9001 `lab-app` | `before-test` | taken last at the close of item 67 (28 November, 04:14): the app on `main` f2fd8ea, tidied as section 4 says; before that at the close of item 58 (27 November, 11:07): the app on `main` (ba358ff, the merge of `next` after its gate c8-close), tidied as section 4 says, lab-linux and lab-win at their new `before-test` and collected; file systems frozen by the guest agent, no RAM state. The first one (end of item 28, the code of `item-16`) was replaced |

The app's own `liminal_…` snapshots come and go with its jobs (kept 24 hours after success,
7 days after trouble, then deleted by the app).

### Added in item 29 (brief continuation 5, 26 November)

Item 29 ran the website's promises on real machines: the planner, a backup as the safety net,
Docker, and an LXC container. It added the following. **All of it except the role's `SDN.Use` was
removed again on 26 November at 10:44** (Swedish time), once no later item needed it (D-193): the
three targets deleted in the app through its UI first (so nothing reported them unreachable; their
jobs went with them, their logs and pictures are in docs/competition/screens/real), Settings,
*Backup storage for guests that cannot snapshot* emptied, then as root: `qm destroy 9004` and `9005`
and `pct destroy 9006` (`--purge`, with their snapshots and disks), the protected backup's marker,
`pvesm remove lab-nosnap` and `lab-backup` and their folders, the LXC template, the two seed ISOs and
the three script copies in `/root/liminal-lab/seed`. `SDN.Use` stays in the role: the guide's role
has it now. The tables below say what was there.

| What | How it was made | Why |
| --- | --- | --- |
| Storage `lab-nosnap` | `pvesm add dir lab-nosnap --path /var/lib/lab-nosnap --content images --nodes pve-p1` (a new definition; the existing `local` and `local-lvm` were not changed) | a raw disk on a directory storage cannot be snapshotted, so the app must use a backup |
| Storage `lab-backup` | `pvesm add dir lab-backup --path /var/lib/lab-backup --content backup --prune-backups keep-last=3 --nodes pve-p1` | the backup storage the app writes its safety-net backups to (Settings, *Backup storage for guests that cannot snapshot* = `lab-backup`), so it never writes to `local`. Proxmox keeps the last three backups of each guest; protected ones are never pruned |
| Role `LiminalPatch` + `SDN.Use` | `pveum role modify LiminalPatch -append 1 -privs "SDN.Use"`, the line the corrected guide and the app's preflight give (D-180) | Proxmox VE 9 refused the restore without it |
| `/var/lib/vz/template/cache/debian-13-standard_13.6-1_amd64.tar.zst` | `pveam download local debian-13-standard_13.6-1_amd64.tar.zst` (pveam checked its checksum) | the template of `lab-lxc` |
| `/var/lib/vz/template/iso/lab-nosnap-seed.iso`, `lab-docker-seed.iso` | `make-seed.sh` with `deploy/dev/lab/lab-guest.user-data`; ejected after the first boot | NoCloud seeds |
| `/root/liminal-lab/seed/create-lxc.sh`, `lab-guest.user-data`, `docker-host.sh` | copies of `deploy/dev/lab/` | the scripts that built them |

| VMID | Name | What | CPU, RAM, disk | Address |
| --- | --- | --- | --- | --- |
| 9004 | `lab-nosnap` | Debian 13.0 (the image of 2025-08-14, 125 upgrades pending), its disk **raw on `lab-nosnap`**: no snapshot possible, so the app's safety net is a verified backup to `lab-backup` | 1 vCPU, 1 GB, 4 GB | 192.168.1.172 |
| 9005 | `lab-docker` | current Debian 13 with Docker CE 29.10.1 from Docker's repository (`deploy/dev/lab/docker-host.sh`); the container `web` (nginx, `nginx:mainline-alpine` pointing at the older 1.27 image, so a good update waits) and the compose project `shop` in `/opt/shop` (service `app`, `busybox:1.37` pointing at BusyBox 1.36 with a command that only starts on 1.36, so the real 1.37 is a broken update); the app's user `liminal` in the `docker` group | 2 vCPU, 2 GB, 12 GB on `local-lvm` | 192.168.1.173 |
| 9006 | `lab-lxc` | an unprivileged LXC container from Proxmox's Debian 13.6 template (67 upgrades pending), `sudo` installed, the app's user `liminal` | 1 core, 512 MB, 4 GB on `local-lvm` | 192.168.1.167 |

`lab-nosnap` cannot have a snapshot, so its starting point is a **protected backup** made by root
(`vzdump-qemu-9004-2026_11_26-08_10_46.vma.zst` on `lab-backup`, notes "lab-nosnap before-test");
to go back to it: `qm stop 9004; qmrestore /var/lib/lab-backup/dump/vzdump-qemu-9004-2026_11_26-08_10_46.vma.zst 9004 --force; qm start 9004`.
`lab-lxc` has a `before-test` snapshot (user, sudo rule and the app's key in place, 67 updates
pending). In the app: targets `lab-nosnap`, `lab-docker` (Docker host, with *Snapshot the Docker
host VM before each batch*) and `lab-lxc`, each added through the target form with its own key
(`lab-docker`'s limited to the app VM with `from=`), each host key compared from inside before
it was trusted. The lab admin reaches `lab-nosnap` and `lab-docker` as `labadmin` and `lab-lxc`
as root, with the lab key (`.dev/lab/ssh_config`).

Every `vzdump` (the app's and root's) also sends Proxmox's own notification to the node's
default target (`mail-to-root`); that is the host's configuration, unchanged.

### Added in item 39 (brief continuation 6, 27 November)

A Proxmox Backup Server for the lab only, so the app's backup status could be read from a real server.
The host's own Proxmox Backup Server and its USB datastore were not touched, listed or used. **All of
it was removed again on 27 November at 01:37** (Swedish time), at the close of item 43: in the app
first (Settings, Backups, *Remove*; its portal link removed; the vanished guest removed from the
inventory), then as root: `pvesm remove lab-pbs` (its password file went with it),
`qm stop 9010; qm destroy 9010 --purge --destroy-unreferenced-disks 1` (the backup of lab-linux was
on that VM's disk), and `rm /var/lib/vz/template/iso/lab-pbs-seed.iso /root/liminal-lab/seed/lab-pbs.user-data`.
On the workstation the two token secrets were deleted from `.dev/lab/`. The table says what was there.

| What | How it was made |
| --- | --- |
| VM 9010 `lab-pbs` | `create-linux-vm.sh 9010 lab-pbs debian-13-genericcloud-amd64-latest.qcow2 2048 16 local-lvm 2` with the seed `lab-pbs-seed.iso` (`deploy/dev/lab/lab-pbs.user-data`): 2 vCPU, 2 GB, 16 GB on `local-lvm`, tag `liminal-lab`, 192.168.1.188 by DHCP; the lab admin by key. Proxmox Backup Server 4.2.14 from `http://download.proxmox.com/debian/pbs` (trixie, pbs-no-subscription) with the host's own public `/usr/share/keyrings/proxmox-archive-keyring.gpg` copied in. Inside: the datastore `lab-store` (`/srv/lab-store`), the users `lab-pve@pbs` (token `pve`, role DatastoreBackup) and `liminal@pbs` (token `status`, role DatastoreAudit), each role on the user and the token; the secrets in `.dev/lab/pbs-token-*.json` only |
| Storage `lab-pbs` on the host | `pvesm add pbs lab-pbs --server 192.168.1.188 --datastore lab-store --username 'lab-pve@pbs!pve' --password <secret> --fingerprint <lab-pbs's> --content backup` (a new definition; `local`, `local-lvm` and everything else unchanged) |
| One backup | `vzdump 9002 --storage lab-pbs --mode snapshot`, then `proxmox-backup-manager verify lab-store` inside lab-pbs (0 errors). Proxmox's own notification of it went to the host's default target, unchanged |
| Files | `/var/lib/vz/template/iso/lab-pbs-seed.iso`, `/root/liminal-lab/seed/lab-pbs.user-data` |

### Added in items 44 to 51 (brief continuation 7, 27 and 28 November)

| What | Made | Removed |
| --- | --- | --- |
| VM 9020 `lab-fresh` (item 46): `make-seed.sh lab-fresh lab-fresh.user-data lab_admin_ed25519.pub`, then `create-linux-vm.sh 9020 lab-fresh debian-13-genericcloud-amd64-latest.qcow2 2048 20 local-lvm 2`; Debian 13.8, 192.168.1.168 by DHCP; a snapshot `fresh` before the install; the app installed twice by the README (D-208) | 27 November, 02:56 local | 27 November, 03:09 local: `qm destroy 9020 --purge --destroy-unreferenced-disks 1`, and `rm /var/lib/vz/template/iso/lab-fresh-seed.iso /root/liminal-lab/seed/lab-fresh.user-data` |

| Item 48, images: `deploy/dev/lab/fetch-images-c7.sh` copied to `/root/liminal-lab/seed/` and run as root: Ubuntu 24.04's cloud image of 2026-08-14 and AlmaLinux 9.8's GenericCloud image of 2026-08-10 in `/var/lib/vz/import`, each checked against the checksum file published beside it (kept next to it) | 27 November, 04:37 local | 27 November, 05:26 (Ubuntu) and 05:44 (AlmaLinux, the script and its log) |
| VM 9021 `lab-ubuntu` (item 48): `make-seed.sh lab-ubuntu lab-ubuntu.user-data lab_admin_ed25519.pub`, `create-linux-vm.sh 9021 lab-ubuntu ubuntu-noble-20260814.qcow2 2048 12 local-lvm 2`; Ubuntu 24.04.4, unattended-upgrades off, 192.168.1.222; a snapshot `before-test`; later Docker from Ubuntu's `docker.io` and a container `web` for the Docker host cases | 27 November, 04:38 local | 27 November, 05:26 local: `qm destroy 9021 --purge --destroy-unreferenced-disks 1`, the seed ISO and the user-data copy |
| VM 9022 `lab-dnf` (item 48): `make-seed.sh lab-dnf lab-dnf.user-data lab_admin_ed25519.pub` with a host key made on the workstation in the seed (AlmaLinux's guest agent refuses `guest-exec`), `create-linux-vm.sh 9022 lab-dnf AlmaLinux-9-GenericCloud-9.8-20260810.x86_64.qcow2 2048 12 local-lvm 2`; AlmaLinux 9.8, `dnf-makecache.timer` off, 192.168.1.184; a snapshot `before-test`. Kept past item 48 for item 49's rpm run | 27 November, 04:51 local | 27 November, 05:44 local: `qm destroy 9022 --purge --destroy-unreferenced-disks 1`, the seed ISO; on the workstation its host key pair and user-data |
| VM 9010 `lab-pbs` (item 48, as in item 39): `create-linux-vm.sh 9010 lab-pbs debian-13-genericcloud-amd64-latest.qcow2 2048 16 local-lvm 2` with `lab-pbs.user-data`, then `.dev/lab/pbs-setup.sh` (Proxmox Backup Server from Proxmox's repository, the datastore `lab-store`, the users `lab-pve@pbs` with DatastoreBackup and `liminal@pbs` with DatastoreAudit), 192.168.1.158; the storage `lab-pbs` on the host (`pvesm add pbs lab-pbs --server 192.168.1.158 --datastore lab-store --username 'lab-pve@pbs!pve' --password <secret> --fingerprint <lab-pbs's> --content backup`) | 27 November, 05:04 local | 27 November, 05:26 local: `pvesm remove lab-pbs` (its password file went with it), then `qm destroy 9010 --purge --destroy-unreferenced-disks 1` (the backups were on its disk), the seed ISO and the user-data copy; on the workstation the token secrets, the fingerprint and the ACL notes |
| VM 9023 `lab-nosnap` (item 48): the storage `lab-nosnap` again (`pvesm add dir lab-nosnap --path /var/lib/lab-nosnap --content images --nodes pve-p1`), `make-seed.sh lab-nosnap lab-guest.user-data lab_admin_ed25519.pub`, `create-linux-vm.sh 9023 lab-nosnap debian-13-genericcloud-amd64-20250814-2204.qcow2 1024 4 lab-nosnap 1`; Debian 13.0 with its disk raw on that storage, 192.168.1.223 | 27 November, 05:06 local | 27 November, 05:26 local: `qm destroy 9023 --purge --destroy-unreferenced-disks 1`, `pvesm remove lab-nosnap`, `rm -rf /var/lib/lab-nosnap`, the seed ISO and `lab-guest.user-data` |
| In the app on lab-app (item 48): the targets `lab-ubuntu` (first Linux, then Docker host), `lab-dnf` and `lab-nosnap`; the script `scenario-w` (two versions), the packages `Scenario W registry`, `Scenario W command` and `sl`, seven schedules; Settings, Backups (lab-pbs) and *Backup storage for guests that cannot snapshot* = `lab-pbs`; the helper on lab-win | 27 November, from 04:12 local | 27 November, 05:24 and 05:43 local, in the app: the schedules deleted, the script and packages archived (kept for their jobs' history, not offered), the targets deleted, Settings, Backups *Remove*, the storage setting emptied, the four vanished guests removed from the inventory. The helper and the scripts' markers on lab-win go with its rollback to `before-test` at the close |

lab-linux was rolled back to its `before-test` after item 46 (its key file held lab-fresh's key), and again in item 49
(the `sl` test of item 48 had left its dependency libncurses6).

### Added in items 52 to 58 (brief continuation 8, 27 November)

No guest, storage or package was added to the host. What was made, and where it went:

| What | Made | Removed or kept |
| --- | --- | --- |
| Item 54: the ring "Lab nightly" set to automatic, no waiting days, a window every day at 09:05 for an hour, lab-linux its member, for a real maintenance window; the morning message on for 09:00 | 27 November, 08:49 local | lab-linux taken out of the ring at the close (the ring stays, without members, with that window); the morning message off at the close (the rollback of lab-app to `before-56` had brought it back on) |
| Item 55 and 58: the second factor on and off again (twice), its key in `.dev/lab/totp.json` while the runs lasted; wrong passwords sent from lab-linux to lab-app | 09:12, 09:43 and 10:56 local | off; the key file deleted after each run; the sign-in log keeps the attempts; lab-linux's side went with its rollback |
| Item 56: the updater of `deploy/self-update.sh` on lab-app (`/etc/liminal/self-update`, the units `liminal-homelab-self-update.path` and `.service`), installed by the README's update | 27 November, with the deploy of 1627249, before 09:13 local | **kept**: it is part of the app; every update by hand installs it |
| Item 56: a snapshot `before-56` of lab-app, taken as root before the tests | 09:13 local | deleted at the close (`qm delsnapshot 9001 before-56`) |
| Item 56: two lab-only commits tagged v0.1.1 and v0.1.2 in lab-app's own repository `/srv/git/liminal-homelab.git` (brought as a git bundle; never on the workstation or GitHub); the app's snapshots `liminal_self_*` of VM 9001; the address of its versions confirmed in the app | 09:29 to 09:38 local | the tags, branches and the confirmation went with lab-app's rollback to `before-56`; the two snapshots deleted as root |
| The release gate's and the recording's jobs on lab-linux, with the app's `liminal_…` snapshots | 07:40, 09:08, 10:51 local | the app deletes those snapshots when their time is up |

### Added in items 59 to 62 (brief continuation 9, 27 and 28 November)

No guest, storage or package was added to the host.

| What | Made | Removed or kept |
| --- | --- | --- |
| Item 59b: a snapshot `before-59b` of lab-app (`qm snapshot 9001 before-59b`), then `next` 3c09c90 deployed and the restore checks run on the lab's database (a truncated dump, one from a newer version, one the app cannot start on, an interrupted restore, a good backup) | 27 November, 23:52 to 23:55 local | lab-app rolled back to `before-59b` (main ba358ff again) and the snapshot deleted (`qm delsnapshot 9001 before-59b`), 23:55 |
| Item 62: the gates c9-close and c9-close2 (scenario B on lab-linux, the app's `liminal_…` snapshots of its jobs) | 28 November, 00:56 to 01:16 local | the app deletes its snapshots when their time is up; lab-linux rolled back to `before-test` at the close |
| Item 62: a snapshot `before-62` of lab-app after the second gate, then the ten restore checks on its database | 28 November, 01:16 to 01:20 local | lab-app rolled back to `before-62` and the snapshot deleted, 01:20 |
| Item 62: the console of lab-win read once (`screendump /tmp/lab-screen.png` through `qm monitor`, as `scripts/lab.mjs console` does) and Enter sent to its recovery screen (`qm sendkey 9003 ret`) | 28 November, 01:40 local | `/tmp/lab-screen.png` removed from the host, 01:47 |
| Item 62: new `before-test` of 9001, 9002 and 9003, replacing those of the close of item 58 | 28 November, 01:43 local | kept: the lab's starting point |

### Added in items 63 to 67 (brief continuation 10, 28 November)

No guest, storage or package was added to the host.

| What | Made | Removed or kept |
| --- | --- | --- |
| Item 64: a snapshot `before-64` of lab-app (`qm snapshot 9001 before-64`), then `next` c82a63e deployed and the fifteen restore checks run on the lab's database | 28 November, 03:20 to 03:27 local | lab-app rolled back to `before-64` (main b88e523 again) and the snapshot deleted (`qm delsnapshot 9001 before-64`), 03:28 |
| Item 67: the gate `c10-close` (scenario B on lab-linux, the app's `liminal_…` snapshot of its job) | 28 November, 03:45 to 03:50 local | the app deletes its snapshot when its time is up; lab-linux rolled back to `before-test` at the close |
| Item 67: lab-linux locked by root for a patch whose snapshot fails (`qm set 9002 --lock backup`) | 03:50 local | unlocked at once after the job (`qm unlock 9002`), 03:51 |
| Item 67: the ring "Lab c10 window" (approve mode, a window every day, last set to 03:41 for 15 minutes) with lab-linux in it; the app's container frozen with `docker pause` for a minute and thawed (`docker unpause`) | 03:51 to 03:56 local | lab-linux taken out of the ring at once; the ring kept without members, like the rings of earlier items |
| Item 67: a snapshot `before-67` of lab-app, then the restore checks with the restore.sh before the review's fix and with the fixed one | 03:56 to 04:08 local | lab-app rolled back to `before-67` and the snapshot deleted (`qm delsnapshot 9001 before-67`), 04:08 |

## 3. Reaching the lab from the workstation

Everything below runs on the owner's workstation from the repository folder, with the files in
`.dev/lab/` (git-ignored).

| What | How |
| --- | --- |
| The app in a browser | https://192.168.1.220/ , user `owner`, password in `.dev/lab/lab.json`. The browser warns about the self-signed certificate: its SHA-256 fingerprint is `A2:E7:8D:64:62:8E:62:5B:C6:3F:BE:3C:19:54:BD:B5:05:07:CF:C3:91:A8:9E:1A:06:C3:07:91:2E:4A:A7:63` (also `node scripts/lab.mjs cert` prints it) |
| The lab's mail | `ssh -F .dev/lab/ssh_config -L 8025:127.0.0.1:8025 lab-app`, then http://127.0.0.1:8025/ ; or `node scripts/lab.mjs mails` |
| A shell on lab-app or lab-linux (lab admin, sudo) | `ssh -F .dev/lab/ssh_config lab-app` or `lab-linux` |
| lab-win | the Proxmox console, or as root on the host `qm guest exec 9003 -- powershell -Command "..."`; Administrator's password in `.dev/lab/win-admin.json` |
| The Proxmox UI, read only | https://192.168.1.12:8006/ , user `lab-viewer`, realm *Proxmox VE authentication server*, password in `.dev/lab/pve-viewer.json` |
| A new version on lab-app | commit, then `node scripts/lab.mjs deploy` from the branch checked out on the workstation: a git bundle over SSH into `/srv/git/liminal-homelab.git`, then `git checkout <that branch>`, `git pull` and `./deploy/update.sh` in `/opt/liminal-homelab`, as the README's "Update" says. Since the close of item 34 lab-app follows `main`; work happens on a branch that reaches main only through the gate (`node scripts/lab.mjs gate <label>`, D-178) |

## 4. Resetting a scenario

### How the lab was left (2026-11-28, close of item 67)

All three VMs are running, each at a `before-test` taken at the very end (28 November, 04:14:30 to 04:14:34
Swedish time). lab-linux and lab-win were rolled back to their earlier `before-test` first (lab-win started
normally this time: its guest agent answered within seconds), collected through the app on `main` (f2fd8ea, the
merge of `next` after its gate c10-close: lab-linux 126 pending, 47 security, none held; lab-win 5 pending, none
held), and left there; lab-linux's apt timers are off, it has no marker and no lock. lab-app was rolled back twice
to a snapshot of its own during items 64 and 67 (`before-64`, `before-67`, both deleted), then given `main` with the
README's update, whose new check accepted it (the commit runs, its own check ok). Items 63 to 67 added nothing to
the host itself (section 2, *Added in items 63 to 67*). As checked through the app's API at the end: every machine
in no ring (the rings "Lab nightly", "Lab windows" and the new "Lab c10 window" without members), *Software
installation* and *Reports* on, the three modules that fetch from the internet off, the second factor off, the
morning message off, no active job. The app's `liminal_…` snapshots of earlier sessions are still on 9002 (20) and
9003 (11), as the paragraph after the table says; the one of this session's gate (on 9002) is known to the app and
deleted when its time is up. The rest of this section, written at the close of item 62, still holds. At the close of
item 62: all three at a `before-test` of 01:43, lab-app on `main` b88e523. Earlier, at the close of item 51:
everything items 46 and 48 added to the host (lab-fresh,
lab-ubuntu, lab-dnf, lab-nosnap, lab-pbs, the storages `lab-pbs` and `lab-nosnap`, their seeds and
images) was removed before (section 2); nothing else that this session made remains on the host.

| VM | State | In the app |
| --- | --- | --- |
| 9001 `lab-app` | `main` (f2fd8ea, the merge of `next` after its gate c10-close), deployed with the README's update, which also installs the updater of item 56; modules *Software installation* and *Reports* on, *Vulnerability watch*, *Log analysis* and *Outside services* off, no module address confirmed; the second factor off, the morning message off, no address confirmed for the app's own updates; `before-test` taken right after (section 2) | targets `pve-p1` (inventory only, D-179), `lab-linux`, `lab-win`, none in a ring, so nothing is patched by itself (the rings "Lab nightly", "Lab windows" and "Lab c10 window" are there without members); no backup server (Settings, Backups empty), no ntfy or Discord channel, Portals: the node and the app's own address, not on the wall view; the script `scenario-d` (its schedule pinned to v1, which passed last), the packages `Scenario E` and `7-Zip` and the five schedules of item 28, all *Only when you click Run now*; Reports: schedule off, and Settings, Language model names the owner's model behind the relay of item 33, which is closed; Settings, This app: the last scan of its own image, 52 high and none with a fix |
| 9002 `lab-linux` | at `before-test`: 125 upgradable packages, the apt timers off, no marker | 126 updates pending (47 security), none held, no health check; its installed list read from dpkg (item 49) |
| 9003 `lab-win` | at `before-test`: OpenSSH and the app's key, no helper | 5 updates pending (2 security), none held: KB890830, held since item 27, was offered again during item 36. Windows Update's list changes on its own between collections; its installed list read from the registry (item 49) |

The overview says what the tests left (at the close of item 62, as warnings): "2 machines healthy again after
4 updates were rolled back this week" (lab-linux: the closing gates' scenario B; lab-win: item 48's failing
PowerShell script), "2 machines without a ring", and "2
machines have a known exploited vulnerability waiting": the fixes the vulnerability watch stored in
item 47 stay on the pending updates after the module was switched off (source and fetch time shown).
Item 48's script and packages are archived, its schedules deleted. The app's
own `liminal_…` snapshots from the tests are still on 9002 and 9003. The app deletes those it knows when
their time is up (24 hours after a success, 7 days after trouble, D-194); one that is already gone counts
as deleted, and a deletion that fails shows on the overview (D-183). **It does not know most of them**
(found in item 62): each time lab-app was rolled back to its own `before-test`, the jobs made since, and
the record of their snapshots, went with it, so the snapshots those jobs took on 9002 and 9003 stay until
someone deletes them by hand. On 28 November lab-linux had 21 of them (25 to 27 November) and lab-win 4.
They are only the lab's and harmless (thin snapshots, the pool about 11 % used); to remove them, as root
on the host, for each name `qm listsnapshot 9002` (or 9003) shows that starts with `liminal_`:
`qm delsnapshot 9002 <name>`. Keep `before-test`.

### Starting a scenario again

Each VM's `before-test` is the starting point of its scenarios. In the Proxmox UI: the VM,
**Snapshots**, `before-test`, **Rollback**, then **Start**; or as root on the host:

```sh
qm stop 9002; qm rollback 9002 before-test && qm start 9002   # lab-linux: scenarios A, B, D
qm stop 9003; qm rollback 9003 before-test && qm start 9003   # lab-win: scenarios C, E
qm stop 9001; qm rollback 9001 before-test && qm start 9001   # lab-app: the app as left
```

Rolling back lab-app forgets what the app did since (jobs, holds, deleted snapshots); it is
only needed to reset the app itself. lab-linux and lab-win need no app rollback.

lab-win may start in the Windows recovery screen ("Choose an option") after a rollback: the snapshot has
no RAM state, so to Windows the start looks like one after a crash (found at the close of item 62, after
earlier rollbacks had started normally). *Continue* is selected; press Enter in the Proxmox console, or as
root on the host `qm sendkey 9003 ret`. Windows then starts normally.

Then in the app:

- **A or B again**: the Overview, lab-linux's update count, **Collect now** (the 126 updates
  show again). If an earlier B left versions held back: in the same dialog **Offer all N
  again**. For B, the marker and the check as the guide says, then **Patch now**.
- **D again**: the script `scenario-d` and the schedule `scenario D` exist. To see the
  scheduled run again: the schedule, **Edit**, *Version (pinned)* v1, *When* *Once* a few
  minutes ahead, **Save** (a changed version starts a dry run first). For the failing
  version: **Edit**, v2, *Run now only*, **Save**, then **Run now** once its dry run has
  passed.
- **C again**: the helper is not in `before-test`: **Helper**, **Install**, then
  **Preflight**, **Patch**. Five updates are pending at the close of item 43 (Windows Update's
  list changes on its own), and none is held: KB890830, the removal tool that hung in item 27 and
  was rolled back (D-172), was offered again in item 36, so the job tries it as well. If it hangs
  again, the app stops it and rolls back as before; the version is then held, and the next run
  installs the others (about 35 minutes with the reboot).
- **E again**: as C, then the packages `Scenario E` and `7-Zip` and their schedules exist;
  **Run now** on each schedule.

## 5. Removing the whole lab

As root on the host (`ssh liminal-lab`), in this order:

```sh
for id in 9001 9002 9003; do qm stop $id; qm destroy $id --purge --destroy-unreferenced-disks 1; done
rm -f /var/lib/vz/import/debian-13-genericcloud-amd64-20250814-2204.qcow2 \
      /var/lib/vz/import/debian-13-genericcloud-amd64-latest.qcow2 \
      /var/lib/vz/import/old.sha512 /var/lib/vz/import/latest.sha512 \
      /var/lib/vz/template/iso/lab-app-seed.iso /var/lib/vz/template/iso/lab-linux-seed.iso \
      /var/lib/vz/template/iso/WindowsServer2025-eval-26100.32230-en-us.iso \
      /var/lib/vz/template/iso/virtio-win-0.1.302.iso
pveum user delete liminal@pve        # removes its token too
pveum user delete lab-viewer@pve
pveum role delete LiminalPatch
rm -rf /root/liminal-lab
```

What item 29 added (9004 to 9006, the storages `lab-nosnap` and `lab-backup` with their folders,
the LXC template, two seed ISOs, the protected backup) was already removed on 26 November
(section 2, D-193). Nothing else on the host was changed: no packages, no network, no other
guest; the only storage definitions touched are the two the lab itself added in item 29 and
removed again.

Then revoke this workstation's root access. On the host, `/root/.ssh/authorized_keys` is a
link to `/etc/pve/priv/authorized_keys`: edit the file it points to, and keep a second root
session open until you have checked that your own key still works. Two lines there carry the
comment `claude-code-lab` (2026-11-26): `SHA256:8nqoZMfQciYhtLU4Q9WoVKGvZAa8XB2OLzp6FIrC6Ow`
is the key the `liminal-lab` alias used (`~/.ssh/liminal_lab.pub` on the workstation);
`SHA256:9Jgoa1BF9uA08fUHwQw1EYQqrBQgDKfFwG8aDVOK6GE` was there too and was never used by these
sessions. Remove both if both were made for Claude:

```sh
grep -n claude-code-lab /etc/pve/priv/authorized_keys              # the two lines
grep -v claude-code-lab /etc/pve/priv/authorized_keys > /root/ak.new
cat /root/ak.new > /etc/pve/priv/authorized_keys && rm /root/ak.new  # writes in place, keeps the link
```

On the workstation, delete the `Host liminal-lab` block from `~/.ssh/config`,
`~/.ssh/liminal_lab` and `~/.ssh/liminal_lab.pub`, and the folder `.dev/lab/` of the
repository (it holds the lab's token secret, passwords and keys).

