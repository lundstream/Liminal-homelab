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
| User `liminal@pve`, role `LiminalPatch`, ACL `/` | exactly as docs/first-real-test.md, "The Proxmox token", for Proxmox VE 9 (`VM.GuestAgent.Audit`): Sys.Audit, VM.Audit, VM.Snapshot, VM.Snapshot.Rollback, VM.Backup, VM.PowerMgmt, Datastore.Audit, Datastore.AllocateSpace, VM.GuestAgent.Audit | the app, and only the app |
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
ISOs on `local`.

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
| The code | `/opt/liminal-homelab`, branch `item-16`, cloned from the local bare repository `/srv/git/liminal-homelab.git` (its `origin`). No GitHub credentials anywhere in the lab: the code arrives as a git bundle over SSH (section 4) |
| The app | as the README describes: Docker from Docker's repository, `/etc/liminal/secret.key` (a copy, as the README's step 1 asks, in `.dev/lab/lab-app-secret.key` on the workstation), the self-signed certificate in `/etc/liminal/tls/`, `.env`, the daily backup timer |
| The admin | user `owner`, created on the setup page; password in `.dev/lab/lab.json` |
| Mail catcher | container `lab-mailcatcher` (`axllent/mailpit:v1.33.0`, the image the dev environment already pins) on the app's compose network `liminal-homelab_default`; the app sends to `lab-mailcatcher:1025` without TLS or login (Settings, Mail and notifications); its inbox listens on 127.0.0.1:8025 of lab-app only. No mail leaves the lab: the owner's SMTP credentials were not available, so every mail of the test went to this catcher |

### Snapshots taken by hand

| VM | Snapshot | When |
| --- | --- | --- |
| 9002 `lab-linux` | `before-test` | scenario A step 3: the `liminal` user, its sudo rule and the app's key in place, 125 updates pending, no RAM state (2026-11-25 21:55) |
| 9003 `lab-win` | `before-test` | after scenario C step 2 (D-168): OpenSSH limited to lab-app, the app's key in place, 5 updates pending, no helper yet, no RAM state (2026-11-25 23:25) |

The app's own `liminal_…` snapshots come and go with its jobs (kept 24 hours after success,
7 days after trouble, then deleted by the app).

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
| A new version of the branch on lab-app | commit on `item-16`, then `node scripts/lab.mjs deploy`: a git bundle over SSH into `/srv/git/liminal-homelab.git`, then `git pull` and `./deploy/update.sh` in `/opt/liminal-homelab`, as the README's "Update" says |

## 4. Resetting a scenario

Each VM's `before-test` is the starting point of its scenarios. In the Proxmox UI: the VM,
**Snapshots**, `before-test`, **Rollback**, then **Start**; or as root on the host:

```sh
qm rollback 9002 before-test && qm start 9002   # lab-linux: scenarios A, B, D
qm rollback 9003 before-test && qm start 9003   # lab-win: scenarios C, E
```

Then in the app:

- **A or B again**: the Overview, lab-linux's update count, **Collect now** (the 125 updates
  show again). If an earlier B left versions held back: in the same dialog **Offer all N
  again**. For B, the marker and the check as the guide says, then **Patch now**.
- **D again**: the script `scenario-d` and the schedule `scenario D` exist. To see the
  scheduled run again: the schedule, **Edit**, *Version (pinned)* v1, *When* *Once* a few
  minutes ahead, **Save** (a changed version starts a dry run first). For the failing
  version: **Edit**, v2, *Run now only*, **Save**, then **Run now** once its dry run has
  passed.
- **C again**: the helper is not in `before-test`: **Helper**, **Install**, then
  **Preflight**, **Patch**. The updates in the snapshot are the five (six with the day's
  Defender definitions) of the first run.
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

Nothing else on the host was changed: no packages, no storage, no network, no other guest.
Then revoke this workstation's root access: on the host, remove the workstation's key line
(the one whose comment or fingerprint matches `~/.ssh/liminal_lab.pub` on the workstation)
from `/root/.ssh/authorized_keys`; on the workstation, delete the `Host liminal-lab` block
from `~/.ssh/config`, `~/.ssh/liminal_lab*`, and the folder `.dev/lab/` of the repository
(it holds the lab's token secret, passwords and keys).

