# What is installed where

The **Installed** page lists the packages and programs on every managed machine, with their
versions, and keeps what changed between two collections. Search a name across all machines
(where is it installed, in which version), see the names whose machines differ, and see what
changed that the app did not do itself. From a package you get to its pending update on that
machine and to the CVEs that update fixes, when the vulnerability watch knows them (item 47).

It is read only. No agent, nothing installed on the machines, no extra connection: the list is
read by the state collection that already runs (every 60 minutes by default, and before and after
every patch job), in the same SSH session.

## What is read, and how

| Machine | Source | Command |
| --- | --- | --- |
| Debian, Ubuntu, Proxmox VE node (with an SSH key) | dpkg's database | `dpkg-query -W -f='${db:Status-Abbrev}\t${Package}\t${Version}\t${Architecture}\t${source:Package}\n'` |
| RHEL family (Rocky, Alma, Fedora: dnf) | the rpm database | `rpm -qa --qf '%{NAME}\t%\|EPOCH?{%{EPOCH}:}:{}\|%{VERSION}-%{RELEASE}\t%{ARCH}\t%{SOURCERPM}\n'` |
| Windows | the uninstall entries in the registry | `HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall` (64-bit view) and `HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall` (32-bit view): DisplayName, DisplayVersion, Publisher, InstallDate |

- **Linux**: every package dpkg counts as installed (packages removed but not purged, `rc`, are
  left out), with its architecture and source package; on rpm systems the version is written as
  dnf writes it (`epoch:version-release`, the epoch only when there is one), and a package with
  several versions installed (kernels) is listed once per version. Neither command needs root.
- **Windows**: the entries that Programs and Features shows: without a DisplayName, with
  `SystemComponent=1`, or with a `ParentKeyName` (an update of another entry) they are left out.
  The registry view is shown as the architecture (x64 or x86). Reading HKLM needs no elevation.
- **Bounded**: at most 20 000 entries per machine (a Debian server has about 400 to 1500), each
  field cut at a fixed length. A longer list, or output cut off by the SSH output limit, is stored
  as incomplete, and then nothing missing from it is taken as removed.
- **Failures**: a list that cannot be read (an error, or an empty answer from a machine that had a
  list) keeps the last list as it was and shows the error under Installed, Machines. It never makes
  the state collection fail, and a failed state collection changes nothing here.

## What is not read

- **What winget reports.** `winget list` would contact winget's sources on the internet from the
  machine, and it needs the App Installer registered for the signed-in user, which the app's
  administrator account over SSH often does not have. The uninstall entries are what winget itself
  lists as installed for desktop programs; what it would add is its package ids and newer versions.
  So winget is not asked, and the page says so. This may come back later as an option that never
  blocks the collection.
- **Per-user installs** (the HKCU uninstall entries of each user, for example Visual Studio Code's
  user installer) and **Store and MSIX apps**.
- **Docker hosts**: their containers are on the host's page under Machines; add the machine itself as a Linux
  target to see its packages.
- **A Proxmox node without an SSH key** (inventory only, D-179).
- Software that no package manager knows: snaps, flatpaks, pip, npm, programs copied by hand.

## Storage and history

- The current list per machine (`installed_packages`), the changes between two collections
  (`installed_changes`: added, removed, or a version changed, with the collection that saw it and
  the one before), and per machine when its list was read (`installed_scans`). Never a full copy
  per collection.
- The first list of a machine is its starting point: what is in it counts as there before, not as
  a change.
- Changes are kept for 400 days; older ones are dropped at that machine's next collection.

## The app's own changes, and changes outside it

A change counts as **the app's** when a job of the app explains it; everything else happened
**outside the app**: a program installed by hand, an update that installed itself (Edge, Firefox),
unattended-upgrades. A job explains a change when it changed the machine (its install or rollback
step ran) between the two collections that saw the change, and:

1. **A rollback**: the job restored a snapshot or backup, so the whole machine went back; every
   change in that time is the app's.
2. **A Linux patch job** installs everything apt or dnf offers, and the app reads the list right
   before and right after it: every change between those two readings is the job's (the ones its
   plan named, and what the full upgrade needed besides).
3. **A Windows patch job** installs updates by KB number, which are not uninstall entries. Windows
   Update also updates some Microsoft programs, so a change to an entry whose publisher is Microsoft
   in that time counts as the job's; anything else is outside.
4. **A software install or removal** (the Software module) explains a change of the package it
   named: on Linux the package itself, and the packages added with an install (dependencies) or
   removed with a removal; on Windows an entry named like the winget id (`Mozilla.Firefox` and
   "Mozilla Firefox (x64 en-US)") or like the package's name in the Software module. For a zip or
   script install whose entry is not named like the package, an entry added or changed by an install
   (removed by a removal) in that time is taken as the job's: the weakest rule, and said so in the
   change ("its entry is not named like it").
5. **A plain script** is the owner's own code: what it changes counts as outside the app.

A job explains changes only up to the first collection after its change ended (exact also when
times are equal), so a change made by hand the hour after a patch is outside again. Each change of
the app links to its job.

Limits, stated plainly: a software job does not read the list afterwards, so its time is the hour
between two collections, and something installed by hand in that same hour that looks like a
dependency (Linux) or like its entry (a zip without a matching name) is counted as the app's. A
Linux patch job's time is the few minutes it runs.

## The page

- **Search**: part of a name, any case. Each name with its versions side by side and the machines
  that have each, and the pending update where one waits.
- **A name** (click it): every machine with it, the version, the architecture or publisher, the
  pending update on that machine with what it fixes (the CVEs, those known to be exploited, the
  source and when it was fetched), the machines of the same kind without it, and its changes.
  Windows programs have no pending update of their own: Windows updates are KB numbers.
- **Versions that differ**: names on more than one machine whose machines do not all have the
  same versions, the most varied first.
- **Changed outside the app**: at each machine's last collection, and in the last 7 or 30 days or
  everything kept; optionally with the app's own changes beside them.
- **Machines**: where each list comes from, how many entries, when it was read, what changed at
  its last collection, and each machine's whole list.

Outside changes are not a reason on the Status page and not a line on the overview: on a machine
where unattended-upgrades or a person installs software they happen every day, and the Status page
and the overview's verdict are for what needs the owner. They are on this page.

## Verified

- The Linux script ran for real in a throwaway `debian:trixie` container (no network): its dpkg
  output is the test fixture `server/src/providers/fixtures/debian-installed.txt`, 78 packages.
- The Windows registry script ran for real on a Windows 11 workstation in Windows PowerShell 5.1
  and PowerShell 7, through the app's own PowerShell bootstrap, read only (a test that runs on
  Windows).
- On the lab (27 November, item 49): lab-linux read from dpkg, lab-win from the registry and an
  AlmaLinux 9 guest from rpm over the app's own connections, each count equal to the one read from
  outside; changes made by root outside the app (with apt, with dnf, a registry entry) shown as
  outside; the app's winget install and removal and its patches shown as the app's, with their jobs;
  a rollback by root by hand shown as outside. The page in both themes at 1360 and 390 px.
- Only against fixtures and the fake homelab: a list cut at its limit, a machine whose list cannot
  be read, a Proxmox node with an SSH key, a Windows patch that changes a Microsoft program. Every
  check: docs/verification-log.md.
