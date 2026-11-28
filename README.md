# Liminal Homelab

[Svenska](README.sv.md)

Liminal Homelab keeps the machines in your homelab patched without you watching: Proxmox VMs and
LXC containers, Linux and Windows guests, Docker containers. Patching never changes a machine
without a verified safety net: a snapshot or a verified backup first, a check of the machine
afterwards, and if the check fails it rolls the machine back by itself and holds back the versions
that were part of the failed run. A script or an install on a machine that cannot have a safety net
runs only after you approved running it without one, and a domain controller with other domain
controllers is not rolled back automatically. What it does not promise:
[docs/known-limitations.md](docs/known-limitations.md).

![A real rollback on a lab Proxmox node: 126 updates installed, the health check fails, the VM is rolled back to its snapshot and checked again](docs/competition/screens/real/B7-rollback-night.gif)

*Recorded on a real Proxmox VE 9 node (the lab, [docs/lab.md](docs/lab.md)): a Debian 13 VM gets 126
updates and a reboot, a health check that fails on purpose, and the app rolls the VM back to the
snapshot it took first and checks it again. Sped up: one frame for every 4 seconds of a 4 minute job. The
whole of such a run on video, from adding the check to Proxmox's task list, uncut and with captions in Swedish:
sped up to 86 seconds, and at twice the speed in 3 minutes: [docs/competition/video](docs/competition/video/).*

![The Status page on the same lab: one state per machine and why, problems first](docs/competition/screens/real/R45-status-dark.png)

## Try the demo

The real app against a pretend home, with nothing to configure and no outside connection. You need
Docker:

```sh
git clone https://github.com/lundstream/Liminal-homelab
cd Liminal-homelab
docker compose -f docker-compose.demo.yml up --build
```

Open <http://localhost:8080/> and sign in as `demo`, password `demo`. On *Machines*, press *Patch*
on `web-lab`, then *Patch now*, and watch its update fail the health check and roll back. Every page
says it is the demo; it cannot be pointed at a real machine and answers only on your own computer.
On Windows, run the commands in PowerShell: from Git Bash, Docker Compose refuses to build in a
`/c/...` folder. What is in it and what it refuses: [docs/demo.md](docs/demo.md). A variant made to be
put on a server of your own for strangers to try (prepared, deployed nowhere): [docs/public-demo.md](docs/public-demo.md).

## Install it for real

You need a Proxmox VE node and a dedicated Debian 12 or 13 VM for the app (2 vCPU, 2 GB RAM, 20 GB
disk). Dedicated, because it holds the keys to everything else ([docs/trust-model.md](docs/trust-model.md)).
It is for your LAN only: do not publish it to the internet. As root on that VM (`sudo -i` first if you
sign in as another user):

```sh
apt-get update && apt-get install -y git
git clone https://github.com/lundstream/Liminal-homelab /opt/liminal-homelab
cd /opt/liminal-homelab
./deploy/install.sh
```

The script installs Docker from Docker's repository, makes the secret key, a self-signed certificate
and the settings, starts the app and prints its address, the certificate's fingerprint and a setup
token. Then:

1. Copy `/etc/liminal/secret.key` somewhere safe, off the VM: every credential is encrypted with it.
2. Open the address, compare the browser's certificate fingerprint with the one printed, enter the
   setup token and create your account.
3. Add your Proxmox node with its own API token ([docs/setup-proxmox.md](docs/setup-proxmox.md)),
   then the guests ([docs/setup-linux.md](docs/setup-linux.md), [docs/setup-windows.md](docs/setup-windows.md))
   and Docker hosts ([docs/setup-docker.md](docs/setup-docker.md)). Each gets its own SSH key; the app
   shows the public half to install and tests the connection.
4. On *Machines*, press *Preflight* on one machine; when it says *Ready*, press *Next: dry run* and read
   the plan (nothing is changed). Put machines in a ring under *Patching, Rings and windows*
   (when, how long to wait, approve or not); without a ring nothing is patched by itself.

For a careful first run with a rollback you cause on purpose, follow
[docs/first-real-test.md](docs/first-real-test.md). Updating the app, backups, and where everything is:
[docs/install.md](docs/install.md).

## Finding your way

The menu has four parts: *Overview* (is everything all right, and what happened since yesterday evening),
*Machines* (each machine's own page with everything the app knows about it, the installed software, the
findings), *Patching* (the plan for the next 14 days, the jobs, schedules and rings) and *Settings*. Press
`/` anywhere to search for a machine, a package, a CVE, a job or a setting. More:
[docs/install.md](docs/install.md#finding-your-way).

## What undo means, by kind of machine

| Machine | Safety net before a change | When the check fails afterwards |
| --- | --- | --- |
| Proxmox VM or LXC container on storage that can snapshot (LVM-thin, ZFS, Ceph, qcow2) | a Proxmox snapshot without RAM state | rolled back to the snapshot, started, checked again |
| Proxmox VM on storage that cannot snapshot (LVM-thick, raw files) | a backup with vzdump, checked to exist on the backup storage | the backup is restored, the VM started and checked again |
| Windows VM on Proxmox | a snapshot, as for any VM; Windows Update runs through a small helper task on the VM | rolled back to the snapshot |
| Docker container | the previous image and the container's configuration are kept | the previous image and configuration are put back; data in volumes is not rolled back |
| A machine that is not a Proxmox guest | none | a patch job stops before changing anything |
| The Proxmox node itself | | not in this version: its updates are shown, not applied |
| The app itself, in a Proxmox VM it reaches with its own token (experimental) | a snapshot of its own VM | Proxmox rolls the VM back, at the request of the version that worked ([docs/self-update.md](docs/self-update.md)); two ways back still need you to roll back by hand ([docs/known-limitations.md](docs/known-limitations.md)) |

After a rollback, the versions that were part of the failed run are held back, so the next run does not
try them again; newer versions are offered as usual. The app does not know which package caused the
failure: when one run installed 126 updates and the check failed, all 126 versions are held, and you can
offer them again yourself. Snapshots are deleted 24 hours after a good job and kept 7 days after a
rollback.

## What has run on real machines, and what only against fakes

Real, on a lab Proxmox VE 9.2 node with Debian 13, Ubuntu 24.04, AlmaLinux 9 and Windows Server 2025
VMs: snapshots, rollbacks and the app deleting its own snapshots; a verified backup as the safety net
and its restore, also from a Proxmox Backup Server; an LXC container rolled back; apt and dnf with a
reboot and a failing health check rolled back; Windows Update through the helper with a reboot, and a
rollback after a failed install; Docker container updates, a broken one rolled back; the planner's
windows, approvals and missed deadlines; scheduled Linux and PowerShell scripts with a secret, a
failing one rolled back; package installs on Linux, zip and winget installs on Windows, detected by a
registry value or a command; backup status from a Proxmox Backup Server, a failed verify and a server
that does not answer; ntfy; reports written by a local language model; mail into a mail catcher; which
CVEs pending updates fix, from Debian's tracker and Microsoft's update guide, with the known exploited
ones; certificate expiry read from a Proxmox node, the app itself and an address added by hand; what
is installed where, read from dpkg, rpm and the Windows registry; the planner's 14-day plan and a real
maintenance window that did what it showed; a second factor with codes computed as an authenticator app
does, and wrong passwords from another address that did not keep the owner out; the app updating
itself from a version tag, and a version that failed its check rolled back by Proxmox; restoring the app's
own database from a backup, where a cut backup, one from a newer version, one the app cannot start on and
a restore stopped halfway each left the app on its working database. Since the second outside review: a
patch whose snapshot Proxmox refused (the VM locked), which ended before anything changed; a job approved
for a window that closed before its first change (the app frozen the moment it started the job, thawed
after the window), which ended without changing the machine; and the restore's new guards (a job claimed
just before the stop, a failing query, two restores at once, the machine dying between the renames, going
back that fails), each moment made to happen on the lab's app VM.

Only against fakes so far: clusters and migration, Fedora and RHEL themselves (dnf ran on AlmaLinux),
Windows Server 2019 and 2022, a domain with several domain controllers, mail through a public
provider, Discord, hosted language models, Ubuntu's security notices in the vulnerability watch (only
recorded answers), a Proxmox node whose API is down, the log analysis on a VM's journal, Windows event
logs or a real node's task failures (the model was real, the logs were made up), the QR code scanned by a
phone, a self-update when Proxmox does not answer, with the database outside the VM or in an installation
that is not a Proxmox guest, signed version tags, the public demo variant on a real server (it ran only on
a workstation), and the job engine's guards against waiting for the wrong ring's window, against two
writers changing a job at once, against a runner that dies between two writes, and against a machine
relinked, moved or deleted under its job, and a sign-in that began before the second factor went on
(shown in tests, with the races made on purpose). Every check, with dates
and screenshots:
[docs/verification-log.md](docs/verification-log.md). The app labels what is built but untried on its
own overview.

## Modules

Optional features, each switched on in *Settings, Modules* and off by default
([docs/modules.md](docs/modules.md)):

| Module | What it does |
| --- | --- |
| Software installation | apt or dnf packages, library scripts, zip packages and winget installs, versioned, on a schedule, inside the same safety chain |
| Vulnerability watch | new CVEs each week and those known to be exploited (the NVD and CISA), the CVEs found on your machines, and which CVEs each pending update fixes (Debian's tracker, Ubuntu's notices, Microsoft's update guide), the known exploited marked; a ring can let those skip its waiting days |
| Reports | a daily or weekly report written by a language model you choose, checked sentence by sentence against the facts it may use |
| Log analysis | warnings and errors of chosen machines, read by a language model |
| Outside services | whether GitHub and Cloudflare are up, from their public status feeds |

A module that needs the internet says which addresses before it is switched on, and fetches nothing
until you confirm each one.

## Security model

The app connects out; nothing on your machines connects to it. Each machine gets its own SSH key, the
Proxmox token gets a role with only the privileges a snapshot, a backup and a rollback need (and, in a
cluster, a migration), Windows
gets a local administrator and one helper task, and the backup server's token may only read. Every
credential is sealed with a key that lives outside the database, the app is meant
for one dedicated VM on your LAN, and every action is audited with who did it. Sign-in can ask for a
second factor (codes from an authenticator app); setting it up asks for the password. The code is asked
again before anything that adds or changes a connection, stores a secret, adds code to run on your
machines, updates the app or turns the second factor off. The signed-in sessions and every sign-in
attempt are listed. Wrong passwords slow down strangers without keeping out a browser, or an address,
you signed in from before; a new browser on an address you never signed in from can be held off for as
long as someone keeps guessing your password. A lost phone: a recovery code signs you in, and with the
codes lost too, the machine's own console turns the second factor off. Zones keep credentials
apart if you want that. What a compromise of the app would expose, and why:
[docs/trust-model.md](docs/trust-model.md). Found a security problem? Please report it privately:
[SECURITY.md](SECURITY.md).

## Licence

GNU Affero General Public License version 3 ([LICENSE](LICENSE)). Free to use at home and at work.
Paid extras may come later as optional modules for things mostly companies need; the core stays free
and open source. In plain words: [docs/licensing.md](docs/licensing.md).

## Contributing

Bug reports and ideas are welcome as GitHub issues. How to run the tests and propose a change:
[CONTRIBUTING.md](CONTRIBUTING.md).

## How it was made

The whole app, its tests and its documentation were written by an AI model (Claude, in Claude Code)
under a person's direction: the owner wrote the briefs and made the calls, the model wrote the code
and ran the tests on a lab the owner lent it. The briefs are in [docs/](docs/) (`brief.md`,
`brief-amendment.md`, `brief-continuation-1.md` to `brief-continuation-8.md`), every design decision
with its reason in [decisions.md](decisions.md), and the story of how it was built, what went wrong and
how it was found, in Swedish, in [docs/competition/process.md](docs/competition/process.md).
