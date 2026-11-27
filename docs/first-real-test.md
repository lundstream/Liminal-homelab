# The first real test

Five scenarios on disposable machines, in this order:

- **A.** A Linux VM on Proxmox: snapshot, patch, health check, success.
- **B.** The same VM with a health check that fails on purpose, so the automatic
  rollback runs.
- **C.** A Windows Server VM: helper install, patch, reboot, health check.
- **D.** The Linux VM again: a script from the library, on a schedule, with a secret
  parameter; then a version that fails, rolled back to the snapshot.
- **E.** The Windows VM again: a zip package and a winget package, installed, run
  again (nothing to do), removed.

All five run on `main`: the scheduled jobs of D and E (item 16) were merged into it on 26
November 2026, after scenario B had passed on a lab with that code (the release gate,
docs/brief-continuation-5.md). Every change reaches `main` the same way.

**Before each scenario, run the preflight and a dry run.** Machines, the machine's
row, **Preflight**: it reads only and changes nothing, and every line it cannot
pass says what to change and where. Fix those first. Then **Patch**, **Dry run
now: check and show the plan**: it runs the job's own checks and writes the plan,
and also changes nothing. Only then patch for real.

Everything you need is in this file. Allow about an hour for A and B together and
an hour for C (Windows Update is slow).

## Before you start (once)

**Disposable machines only.** Use VMs that nothing depends on: not a domain
controller, not the Proxmox Backup Server, not the VM that runs this app. You will
roll them back and break them on purpose.

**Your own way back.** In each scenario you take a snapshot by hand in Proxmox at
the point this guide says: the VM, **Snapshots**, **Take Snapshot**, name
`before-test`, *Include RAM* off. Whatever happens, that snapshot puts the VM back.

**Record the screen** if you want the demo: start the recording before you click
*Patch now* and stop it when the job page says it has finished. The job page
updates by itself; you never need to reload it.

**Mail.** Settings, **Mail and notifications**: fill in your SMTP server, then
**Send a test mail**. A rollback (scenario B) is mailed at once, so you see what
the app tells you.

### The Proxmox token (once)

In a shell on the Proxmox node, as root:

```sh
pveum user add liminal@pve --comment "Homelab patching"
pveum role add LiminalPatch -privs "Sys.Audit VM.Audit VM.Snapshot VM.Snapshot.Rollback VM.Backup VM.PowerMgmt Datastore.Audit Datastore.AllocateSpace SDN.Use VM.GuestAgent.Audit"
pveum acl modify / -user liminal@pve -role LiminalPatch
pveum user token add liminal@pve patch --privsep 0
```

On Proxmox VE 8, write `VM.Monitor` instead of `VM.GuestAgent.Audit`. The last
command prints the token secret once; copy it.

`SDN.Use` lets the app restore a backup over a guest whose storage cannot snapshot: Proxmox
VE 8 and later check it on the guest's network bridge. A role made from an earlier version of
this guide lacks it, and the connection test then names it; add it with
`pveum role modify LiminalPatch -append 1 -privs "SDN.Use"`.

In the app:

1. **Machines**, tab **Credentials**, **Add credential**. Type *Proxmox API token*,
   Name `proxmox token`, Token id `liminal@pve!patch`, Token secret: the secret.
   **Save**.
2. Tab **Machines**, **Add machine**. Type *Proxmox node*, Name `pve` (or your
   node's name), Address: the node's IP address, API token: `proxmox token`, SSH
   key for the node: *None (inventory only, no host patching)*. The form's button
   is **Add machine**.
3. The connection test opens by itself (later: the row's **Test**). It stops at
   *Confirm identity* with the TLS certificate's fingerprint. Compare it with the
   Proxmox UI: the node, **System**, **Certificates**, `pve-ssl.pem`, *Fingerprint*
   (or in the node's shell: `openssl x509 -in /etc/pve/local/pve-ssl.pem -noout
   -fingerprint -sha256`). If they match, **Trust and continue**.

**You should see:** *Connected*, with *API*, *Token privileges* and *Nodes* ticked. Two
warnings are fine: *Optional privileges* ("Missing VM.Migrate (moving guests between the
nodes of a cluster; not used on a single node)") and *SSH* (no key: inventory only).
Right after the test the Overview lists the node and its guests with their numbers.

**If it fails:** *Token privileges* names each missing privilege; run the
`pveum role modify LiminalPatch -append 1 -privs "<the missing ones>"` command it
shows and test again. A timeout means the app cannot reach port 8006 on the node.

---

## Scenario A: a Linux VM, patched for real

### Prerequisites

- A Debian 12 or 13 (or Ubuntu) VM on Proxmox, running, that nothing depends on.
- Its disks on storage that can snapshot: LVM-thin, ZFS, Ceph RBD, or qcow2 on a
  directory. Check: in Proxmox, the VM, **Snapshots**, **Take Snapshot** works
  (that is also your `before-test` snapshot).
- The QEMU guest agent, so the VM's IP address is known and snapshots freeze the
  file systems. In the VM: `sudo apt install -y qemu-guest-agent`. In Proxmox: the
  VM, **Options**, **QEMU Guest Agent**, *Use QEMU Guest Agent* on; then shut the VM
  down and start it again (a reboot from inside is not enough).
- Pending updates. In the VM: `sudo apt update && apt list --upgradable`. A VM
  that has not been updated for a few weeks always lists some. If yours lists
  nothing, make a VM that is behind: install Debian from the DVD image of an earlier
  point release (cdimage.debian.org, *archive*, for example `debian-13.0.0-amd64-DVD-1.iso`)
  and answer *No* to "Use a network mirror?" during the installation, so it installs
  the older packages from the image. Do not update it afterwards.

### 1. A user for the app, on the VM

In the VM, as a user with sudo:

```sh
sudo useradd -m -s /bin/bash liminal
sudo install -d -m 700 -o liminal -g liminal /home/liminal/.ssh
echo 'liminal ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/liminal
sudo chmod 440 /etc/sudoers.d/liminal
```

The key comes next, from the app.

### 2. Add the target

1. **Machines**, **Add machine**. Type *Linux*, Name: the VM's name, Address: its
   IP address, SSH key: *New key for this machine (recommended)*, SSH user on the
   machine: `liminal`. **Add machine**. (The link to the Proxmox VM is made
   automatically by the VM's address; *Runs in Proxmox guest* is in the target's
   **Edit** form, for the rare case it does not match.)
2. A dialog *Install the key for <name>* shows the public key. **Copy** it, and in
   the VM:

   ```sh
   echo 'ssh-ed25519 AAAA... (the key you copied)' | sudo tee /home/liminal/.ssh/authorized_keys
   sudo chown liminal:liminal /home/liminal/.ssh/authorized_keys
   sudo chmod 600 /home/liminal/.ssh/authorized_keys
   ```

3. Back in the app: **I installed it: test the connection**. It stops at *Confirm
   identity* with the SSH host key. Compare it in the VM:
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. If it matches, **Trust and
   continue**.

**You should see:** *Connected*, with *SSH*, *Operating system*, *Package manager*
(apt), *Root access* (Passwordless sudo works) and *systemd* ticked. On the
Overview, the target appears under its VM in the tree right away (a VM created after
the app last looked at the node is found during this test).

**If it fails:** *Authentication failed* means the key line or its permissions are
wrong (check the three commands above, and that the user is `liminal`). *Root
access* failing means the sudoers file is missing. If the target does not appear
under its VM, **Edit**, *Runs in Proxmox guest*: choose the VM by number and name,
**Save**: without that link there is no safety net and every patch job stops
before it changes anything.

### 3. Your snapshot

Now, with the user and the key in place and the updates still pending, take the
snapshot by hand: Proxmox, the VM, **Snapshots**, **Take Snapshot**, name
`before-test`, *Include RAM* off. Scenario B rolls back to exactly this point to get
the same updates pending again.

### 4. Preflight

On the target's row, **Preflight**.

**You should see:** *Ready for a patch job*, and under *Ready to patch*:

| Line | Expected |
| --- | --- |
| sudo for the patch commands | ticked: sh, apt-get, systemctl, systemd-run, journalctl |
| Package manager free | ticked: "No package operation running, no lock held" (Debian's idle unattended-upgrades helper does not count) |
| Free space on / | ticked (1 GB needed); also lines for /var (1 GB) and /boot (150 MB) when they are separate file systems |
| Reboot possible | ticked: systemctl reboot (kvm) |
| Token privileges for the guest | ticked, on `/vms/<number>` |
| Token privileges on the node | ticked: Sys.Audit |
| Snapshot possible | ticked |
| Free space on <storage> | ticked, or a warning if the storage is nearly full |
| Backup storage | ticked or a warning; only a fallback while snapshots work |
| QEMU guest agent | ticked |

**Capture:** a screenshot of the preflight dialog.

**If a line fails:** each one has a *Change:* line saying what to change and
where. Do that, then **Run again**.

### 5. Dry run

**Next: dry run** in the preflight dialog (or **Patch**, **Dry run now: check and
show the plan**). The job page opens.

**You should see:** the job finishes in seconds as *succeeded*, *Dry run:
preflight passed; the plan is ready*. Only *Preflight* ran; every other step says
*dry run*. Its log starts with "Collecting the pending updates now": every patch job
reads the pending updates afresh (a dry run refreshes the package lists at most every 6
hours, as the hourly collection does; it installs nothing). The *Plan* lists the
updates (name, from, to, security), the safety net
("Proxmox snapshot of qemu <number> on <node> without RAM state"), how updates are
applied, the reboot rule, the health checks and what happens on failure.

**Capture:** the plan.

### 6. Patch for real

Have the VM's **Snapshots** tab open in Proxmox in another window. Start the screen
recording. **Patch**, **Patch now**.

**You should see**, on the job page, without reloading: the header says
"Running: <step>" with a *live* badge and how long the job has run; the step that
runs is highlighted, with its newest log line under it and its own elapsed time;
the log on the right follows along (scroll up to read, it stops following until you
scroll back down). Step by step:

1. **Preflight**: the same lines as the dry run.
2. **Safety net**: "Creating snapshot liminal_… of qemu <number> on <node>
   (without RAM state)", then "verified". The snapshot name and the time it was
   taken appear on their own line near the top. In Proxmox, the Snapshots tab shows
   `liminal_…` next to your `before-test`.
3. **Apply updates**: apt's own output, line by line, as it runs: "Get:", "Unpacking
   …", "Setting up …". The job reads it every 3 seconds at first, then every 10.
4. **Reboot**: only if an update needs it (a new kernel, for example). The job
   waits for the VM to go down and come back and checks that the uptime reset.
5. **Health check**: reachable, every *enabled* service that ran before still runs
   ("N enabled services that ran before still run": services you or the system enabled,
   such as ssh or nginx; login sessions and services that start on demand are not
   counted), no newly failed systemd units.
6. *Roll back* and *Health check after rollback*: skipped (not needed).
7. **Clean up**: "The safety net is kept for 24 hours, then deleted".

The job ends *succeeded*: "Installed N updates; healthy" ("..., rebooted; healthy" when
it rebooted). Stop the recording. (On the lab, 126 updates of a Debian 13.0 VM, a kernel
among them, took 1 min 22 s including the reboot.)

**Capture:** the finished job page; the Proxmox Snapshots tab with `liminal_…`; in
the VM, `apt list --upgradable` (now empty, or only what was held back).

**If it fails:** the failed step is marked and its error is shown in full. **Copy
log as text** on the job page copies the whole job (steps, errors, every log line,
secrets removed); keep it. If the job stopped in *Preflight* or *Safety net*,
nothing on the VM changed. If it failed after *Apply updates*, the job rolled back
on its own (scenario B shows what that looks like). To put the VM back by hand:
Proxmox, the VM, **Snapshots**, `before-test`, **Rollback**, then **Start**.

---

## Scenario B: the same VM, a health check that fails on purpose

The point is to see the automatic rollback do its work. You add a health check
that passes now and fails as soon as any package has been installed. It only
reads, so it cannot harm the VM, and after the rollback it passes again.

### Prerequisites

- Scenario A done on this VM.
- The same updates pending again. Scenario A installed them, so put the VM back to
  before A: Proxmox, the VM, **Snapshots**, `before-test`, **Rollback**, then
  **Start**. If the VM's disks are on ZFS, Proxmox only rolls back to the newest
  snapshot: first select the `liminal_…` snapshot from scenario A and **Remove** it
  (the app notices it is gone and does not try to delete it again). In the app, click
  the target's update count on the Overview (it may still read "up to date") and
  **Collect now**: the updates show as pending again, with the dates they were first
  seen.
- Unattended upgrades off for the test, so nothing else installs a package between
  the marker and the job: in the VM, `sudo systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer`
  (they start again at the next boot).

### 1. The marker and the check

In the VM, just before you start the job:

```sh
sudo touch /var/tmp/before-patch
test /var/lib/dpkg/status -ot /var/tmp/before-patch; echo $?
```

The second line prints `0`: the package database is older than the marker. Any
package installed after this moment makes the same test print `1`.

In the app: the target's row, **Checks**. Kind *Command exit code*, Command (runs
on the target): `test /var/lib/dpkg/status -ot /var/tmp/before-patch`, Expected
exit code: `0`. **Add check**, **Done**.

### 2. Preflight and dry run

**Preflight**: as in A, ready. **Patch**, **Dry run now**: the plan's health line
now also lists "command check".

### 3. Patch for real

Start the recording. **Patch**, **Patch now**.

**You should see:**

1. *Preflight*, *Safety net* (snapshot `liminal_…`, its name and time on their own
   line), *Apply updates*: as in A.
2. **Health check**: "FAILED: Command test /var/lib/dpkg/status -ot …: exit 1,
   expected 0". The job waits a minute and checks again, three times in all,
   because services can take a moment to settle after an update. Allow about three
   minutes here.
3. The health check is then marked as failed, with "Unhealthy: Command …".
4. **Roll back**: "Rolling back because the health check failed", "Rolling back
   qemu <number> to snapshot liminal_…", and the Proxmox calls. In Proxmox, the
   VM's **Tasks** show *VM <number> - Rollback*, and the VM is started again.
5. **Health check after rollback**: the job waits for the VM, then "ok: Command …":
   the snapshot brought back the package database from before the marker.
6. **Clean up**: the snapshot is kept for 7 days after trouble.

The header then reads "Rolled back: <name> is back in its earlier state and
healthy", and says in a sentence what failed, which snapshot it went back to and
when that snapshot was taken. The three steps that tell the story are marked *What
went wrong* (the health check, with the failed check), *What the app did* (the
rollback) and *Checked again* (the check after it). The job ends *rolled back*:
"Rolled back after a failed health check; healthy again". A mail arrives: "<name>:
update rolled back".

**Capture:** the finished job page (the failed health check, the rollback and the
check after it, one under the other); the mail; Proxmox's Tasks list with the
rollback; then on the Overview the target's update count: the update is pending
again and marked *held back*. The **Status** page says, on the VM's row, first how it is
now: *Healthy*; then, marked *Last job*: *An update was rolled back after the health check
failed; it passed its check again*, with *details* for the check itself (*Command test
/var/lib/dpkg/status -ot /var/tmp/before-patch: exit 1, expected 0*) and a link to the job,
and the versions held back. Its **Open the wall view** lists the VM as healthy, with the
rollback and its time beside its name.

### 4. Afterwards

- Every version that was part of the run is held (126 in this scenario): the app
  does not know which package made the check fail, so no automatic job tries any
  of them again; a newer version would be offered. To try them again: the
  target's updates on the Overview, **Offer again** (or **Offer all N again**).
- Remove the check: the target's row, **Checks**, **Remove**.
- In the VM: `sudo rm /var/tmp/before-patch` and
  `sudo systemctl start apt-daily.timer apt-daily-upgrade.timer`. Starting them runs the
  upgrade they missed at once: unattended-upgrades then installs whatever it may install
  within minutes, without the app (on the lab, all 125 updates in three minutes). If you
  want to run B again, start them only when you are done.

**If it fails:** if the job ended *succeeded* instead, the check passed after the
update: something changed `/var/lib/dpkg/status` before the marker was made, or
nothing was installed. Make the marker again right before *Patch now*. If the job
says *still unhealthy after rollback*, the VM did not come back as it was; roll it
back by hand to `before-test` (Proxmox, the VM, **Snapshots**, **Rollback**,
**Start**) and keep the job's **Copy log as text**.

---

## Scenario C: a Windows Server VM

### Prerequisites

- A Windows Server 2019, 2022 or 2025 VM on Proxmox, not a domain controller, on
  storage that can snapshot, with pending Windows updates (*Settings, Windows
  Update, Check for updates* lists something; an install that is a month or more
  behind always has some).
- The QEMU guest agent: the VirtIO guest tools installed in Windows (they include
  the agent), and in Proxmox, the VM, **Options**, **QEMU Guest Agent** on, then a
  full shutdown and start.
- 5 GB free on C:.
- Your `before-test` snapshot comes after step 2 below, not now: sshd makes its host keys
  when it first starts (step 1), so a snapshot from before that gives the VM new host
  keys after every rollback, and the app then stops on "Host key changed".

### 1. OpenSSH Server, on the VM

In an administrator PowerShell on the VM (replace `192.168.1.50` with the address
of the VM this app runs on):

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service -Name sshd -StartupType Automatic
Start-Service sshd
if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null }
Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -Profile Any -RemoteAddress 192.168.1.50
Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Get-NetFirewallAddressFilter | Select-Object RemoteAddress
Get-Service sshd
```

The last two lines show the app VM's address as the only *RemoteAddress*, and *Running*.
Windows Server 2025 comes with OpenSSH Server and its firewall rule already in place, but the
rule applies only to the *Private* network profile, and a freshly installed server puts its
network in *Public*: SSH is then unreachable. `-Profile Any -RemoteAddress ...` makes the rule
apply on every profile, for the app's VM only (found on the lab: an earlier version of this
guide only tried to create the rule, which did nothing there).

### 2. Add the target and authorize the key

1. **Machines**, **Add machine**. Type *Windows*, Name: the VM's name, Address: its
   IP address, SSH key: *New key for this machine (recommended)*, SSH user on the
   target: an account in the local Administrators group, for example
   `Administrator`. **Add machine**.
2. The dialog shows the public key. **Copy** it. In the administrator PowerShell:

   ```powershell
   $key = 'ssh-ed25519 AAAA... (the key you copied)'
   Add-Content -Path C:\ProgramData\ssh\administrators_authorized_keys -Value $key
   icacls.exe C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'
   icacls.exe C:\ProgramData\ssh\administrators_authorized_keys
   ```

   The last command must list exactly two entries: `BUILTIN\Administrators` and
   `NT AUTHORITY\SYSTEM`. With any other entry, sshd ignores the file without a
   word.
3. **I installed it: test the connection**. Confirm the host key: compare with
   `ssh-keygen -lf C:\ProgramData\ssh\ssh_host_ed25519_key.pub` on the VM, then
   **Trust and continue**.

**You should see:** *SSH*, *PowerShell* (5.1, the Windows version and build),
*Administrator*, *Windows Update service* (not disabled) and *Scheduled tasks*
ticked; *Windows helper* is a warning: not installed yet. On the Overview the target
sits under its VM.

**Your snapshot:** now, with OpenSSH limited to the app's VM, the key in place and the
updates still pending, take `before-test` by hand (Proxmox, the VM, **Snapshots**, **Take
Snapshot**, *Include RAM* off), as in scenario A step 3.

**If it fails:** *Authentication failed* is nearly always the file's permissions
(run the `icacls` lines again) or a key put in the user's own
`.ssh\authorized_keys`, which Windows ignores for administrators. *Timed out
connecting* is the firewall: run step 1's `Set-NetFirewallRule` line again. *Host key
changed* after you rolled the VM back to a snapshot from before step 1 is expected:
compare the new key on the VM as above, then **Replace the trusted identity**.

### 3. Install the helper

Windows does not allow installing updates from a remote session, so a small helper
runs them on the VM. It has no network listener, makes no connections of its own
and stores no passwords.

The target's row, **Helper**. The dialog shows the folder, the scheduled task and
both scripts. **Install**. A job page opens.

**You should see:** three steps, *Check the installed helper*, *Install the helper*, *Verify the helper*, all succeeded. On
the VM: the folder `C:\ProgramData\LiminalHelper` and, in Task Scheduler, the task
`\Liminal\LiminalHelper` (on demand, no trigger, runs as SYSTEM).

**Capture:** the helper job page.

**If it fails:** the failed step shows the exact PowerShell call, its exit code and
everything PowerShell printed. **Copy log as text** and keep it.

### 4. Preflight and dry run

**Preflight**: *Windows helper* (the version), *Helper task* (Ready), *Windows
Update service* (the Windows Update API answers), *Free space on C:*, and the
same Proxmox lines as in A.

**Patch**, **Dry run now**: the plan lists the KB numbers to install, the snapshot,
"Windows Update through the SYSTEM helper", the reboot rule and the health checks.

### 5. Patch for real

Open the VM's console in Proxmox so you see the reboot. Start the recording.
**Patch**, **Patch now**.

**You should see:**

1. *Preflight*, *Safety net* (snapshot `liminal_…`, its name and time on their own
   line).
2. **Apply updates**: "Handed to the Windows helper", then the helper's lines as it
   works: the updates it selected, "Installing N update(s)", and when Windows Update is
   done each one's result. This is the long part: from ten minutes to an hour (on the
   lab, a month of Server 2025 updates took about 9 minutes to download and 30 to
   install). The job polls every 20 seconds. While Windows installs, the log may show
   nothing new for a long time; Windows Update reports the results only at the end.
3. **Reboot**: most Windows updates need one. "The updates require a reboot", the
   console shows Windows restarting, the job waits and then logs "Back after N s".
4. **Health check**: reachable, and every automatic service that ran before the
   update and starts with the machine runs again ("Automatic (Delayed Start)" and
   trigger-started services are not counted: Windows starts them minutes later or on
   demand).
5. **Clean up**: the snapshot is kept for 24 hours.

The job ends *succeeded*: "Installed N updates, rebooted; healthy".

**Capture:** the job page during *Apply updates* (the helper's lines), the console
during the reboot, the finished job page, and *Settings, Windows Update* on the VM
afterwards.

**If it fails:** a failed install names the helper job id, the result code of every
update and two files on the VM (`C:\ProgramData\LiminalHelper\logs\<job>.log` and
`done\<job>.result.json`); keep both and the job's **Copy log as text**. If the
health check fails after the reboot, the job rolls back to `liminal_…` by itself
and mails you; the KBs it tried are held back. If one update fails, the whole job
counts as failed and rolls back, the others included (on the lab: Windows' own Malicious
Software Removal Tool, KB890830, hung after its scan; to try again without it, release
the other KBs with **Offer again** and leave that one held). To put the VM back by hand:
Proxmox, the VM, **Snapshots**, `before-test`, **Rollback**, **Start**.

## Scenario D: a scheduled script on the Linux VM

What it shows: a script from the library runs on a schedule as root inside the safety
chain, a secret parameter never shows up anywhere, and a version that fails is rolled
back by a real Proxmox snapshot. It first ran for real on 25 November 2026 on a lab's
Debian 13 VM, and the same with a PowerShell script on Windows Server 2025 on 27 November
(docs/verification-log.md).

### Prerequisites

- Scenario A done: the Linux VM is a target, linked to its Proxmox VM, with your
  `before-test` snapshot. Roll it back to `before-test` first if B left it changed.
- The app is up to date with `main` (the menu **Patching** has **Schedules and scripts**). If it is older, on the
  app VM, as root:

  ```sh
  cd /opt/liminal-homelab
  ./deploy/update.sh
  ```

- The VM's sudo rule allows `sh` (the one from scenario A allows everything).

### 1. The script

**Patching**, **Schedules and scripts**, **Script library**, **New script**:

- Name `scenario-d`, Language *Shell (Linux, as root)*.
- Script:

  ```sh
  #!/bin/sh
  set -eu
  echo "hello $WHO"
  echo "token: $API_TOKEN"
  echo "token length ${#API_TOKEN}"
  df -h /
  touch /var/tmp/scenario-d-ran
  ```

- Parameters: **Add a parameter** `WHO`, default `scenario D`; **Add a parameter**
  `API_TOKEN`, tick *secret* and *required*, no default.
- Expected exit codes `0`, time limit `120`. **Save as v1**.

### 2. The schedule

On the script's row, **Schedule…**. The form opens with the script and v1 chosen.

- Name `scenario D`.
- *On which machines*: *Machines*, tick the VM. The script's parameters appear above it
  once a machine is ticked.
- `API_TOKEN`: `scenario-d-secret-4711` (it is sealed; you will not see it again).
  `WHO` shows its default as a hint; leave it empty.
- *When*: *Once*, today, about 10 minutes from now (the app's time zone is shown under
  the next run).
- *Safety*: leave the safety net on.

**You should see:** under the machines, "This machine, right now:" with the VM, and
the next run time. **Save and dry run**. The schedule page opens; the history shows
"Dry run after saving". Open its job: the plan shows the script, the parameters as
`WHO = "scenario D"` and `API_TOKEN = (secret, hidden)`, the snapshot, the health
checks. Nothing ran on the VM.

### 3. At the time

Wait for the time. The schedule's history gets a "Scheduled" run with one job.

**You should see:** *Safety net* (snapshot `liminal_…`), **Run scenario-d v1** with
the script's output (`hello scenario D`, `token: [secret]`, `token length 22`, the
`df` lines), *Health check*, *Clean up*. The job ends "scenario-d v1 exited 0 after N s;
healthy". On the VM, `ls -l /var/tmp/scenario-d-ran` shows the file.

**Check the secret:** on the job page, **Copy log as text**, and search it for
`4711`: it is not there. On the VM:

```sh
sudo sh -c 'p=4711; s="scenario-d-secret-$p"; journalctl --no-pager | grep -c -- "$s"; grep -rlF -- "$s" /var/lib/liminal-jobs /tmp /var/tmp /var/log /root /home /etc'
```

prints `0` and no file name: the secret is in no log, no journal and no file, and the
job's folder is gone. (The pattern is put together when the command runs, because sudo
writes every command line it runs into the journal: `sudo grep 4711 ...` would leave
"4711" there itself.)

### 4. A version that fails, rolled back

**Script library**, the script, **New version…**. Change the last line to:

```sh
touch /var/tmp/scenario-d-v2
exit 3
```

**Save as v2**. Open the schedule, **Edit**, *Version (pinned)*: v2, *When*: *Run now
only*. **Save**: a new dry run starts (a new version always starts with one). When it
has succeeded, **Run now**.

**You should see:** the run step fails with "scenario-d exited with 3, expected 0",
then *Roll back* to `liminal_…`, the guest starting, and *Health check after rollback*.
The job ends "Rolled back after scenario-d exited with 3 ...; healthy again", and the
rollback is mailed. On the VM: `/var/tmp/scenario-d-v2` does **not** exist (the
snapshot was taken before it was written), and `/var/tmp/scenario-d-ran` does.

**Capture:** the schedule form with the machine list, the dry run's plan, the v1 job,
the v2 rollback job, the rollback mail, and `ls -l /var/tmp/scenario-d*` on the VM.

**If it fails:** **Copy log as text** of the job. A preflight that stops on
*Interpreter* or *Time limit* says what to install. If the run never starts at the
time, open the schedule: its history says why (another job active on the machine, a
missed run while the app was stopped). Put the VM back with `before-test`.

## Scenario E: zip and winget installs on the Windows VM

What it shows: software installed as SYSTEM through the helper, by a zip package and by
winget, a second run that does nothing, and a removal. It first ran for real on 26 November
2026 on a lab's Windows Server 2025 (docs/verification-log.md); detection rules by registry
value and by command ran there for real on 27 November.

### Prerequisites

- Scenario C done: the Windows VM is a target with the helper, linked to its Proxmox
  VM, with your `before-test` snapshot.
- The app is up to date with `main` (scenario D, step "Prerequisites").
- **The helper current**: the app ships helper 1.1.3. If scenario C ran on an older
  build, the VM's row, **Preflight**: *Windows helper* says "Version 1.0.0 installed,
  1.1.3 expected" (or an older 1.1). The row, **Helper**, **Install**: the job ends with
  version 1.1.3. If C ran on the current build, it is already 1.1.3.
- **The Software module on**: **Settings**, **Modules**, *Software installation*, on,
  then **Restart** (the app is back within a minute). The menu **Patching** now has **Software**.
- For the winget part: winget on the VM. Windows Server 2025 has it; on 2019 and 2022
  install App Installer for all users first, or skip the winget part. The VM's
  **Preflight** has a line *winget (software installs)*: it names the winget it found,
  or says why winget installs will not start there.

### 1. A zip package to install

On your own Windows workstation (not the VM), in PowerShell:

```powershell
New-Item -ItemType Directory -Force C:\temp\scenario-e | Out-Null
@'
@echo off
mkdir "%ProgramFiles%\ScenarioE" 2>nul
echo installed by scenario E> "%ProgramFiles%\ScenarioE\hello.txt"
'@ | Set-Content -Encoding ASCII C:\temp\scenario-e\install.cmd
@'
@echo off
rmdir /s /q "%ProgramFiles%\ScenarioE"
'@ | Set-Content -Encoding ASCII C:\temp\scenario-e\uninstall.cmd
Compress-Archive -Path C:\temp\scenario-e\*.cmd -DestinationPath C:\temp\scenario-e.zip -Force
Get-FileHash C:\temp\scenario-e.zip
```

Keep the SHA-256 the last line prints.

### 2. Add it

**Patching**, **Software**, **Add a package**:

- Name `Scenario E`, *Windows: a zip package*.
- *Zip file*: `C:\temp\scenario-e.zip`. The form shows its size and SHA-256: compare
  with the one from step 1.
- Install command `install.cmd`, uninstall command `uninstall.cmd`.
- *Already installed when*: *a file exists*, `C:\Program Files\ScenarioE\hello.txt`.
- **Save**. Then **Pick machines and a schedule**: *Machines*, tick the VM; *When*:
  *Run now only*. **Save and dry run**.

**You should see:** the dry run's plan with the file name, its size and SHA-256, the
command, "installed when C:\Program Files\ScenarioE\hello.txt exists", *Now*: "does not
exist"; *Windows helper for this job* with version 1.1.3. (A registry rule instead of the
file shows its rule and current answer the same way, for example "value Version does not
exist"; a command rule is shown, but the command runs only in a real run, never in a dry run.)

### 3. Install, again, remove

1. On the schedule, **Run now**. **You should see:** *Safety net*, then **Install
   Scenario E**: "Copying ... over SFTP", the helper's lines "Attachment ... verified
   (SHA-256 ...)", "Extracted 2 file(s)", "Running as SYSTEM ...: install.cmd",
   "After: ... exists"; *Health check*. It ends "Installed scenario-e.zip (...);
   healthy". On the VM: `Get-Content 'C:\Program Files\ScenarioE\hello.txt'` prints
   "installed by scenario E", and `Get-ChildItem C:\ProgramData\LiminalHelper\running,
   C:\ProgramData\LiminalHelper\inbox` lists nothing (cleaned up).
2. **Run now** again. **You should see:** "Already installed: C:\Program
   Files\ScenarioE\hello.txt exists; nothing to do", and no snapshot taken.
3. **Patching**, **Software**, the package, **Remove from…**: the form opens with *Uninstall*; tick
   the VM, *Run now only*, **Save and dry run**, then **Run now**. It ends "Removed
   ...". On the VM the folder `C:\Program Files\ScenarioE` is gone.

### 4. winget

**Patching**, **Software**, **Add a package**: Name `7-Zip`, *Windows: winget*, winget id
`7zip.7zip`. **Save**, **Pick machines and a schedule**, the VM, *Run now only*,
**Save and dry run**.

**You should see:** in the dry run's plan the exact command (`winget install --id
"7zip.7zip" --exact --silent --scope machine ...`) and a *winget* line with the version
and where winget.exe is (inside the App Installer package folder: winget is not on the
path for SYSTEM). **Run now**: it ends "Installed 7zip.7zip (7zip.7zip is installed);
healthy", and `C:\Program Files\7-Zip\7z.exe` exists on the VM. **Run now** again:
"Nothing to do: 7zip.7zip is installed". **Remove from…**, as above: removed.

If winget is missing or the Windows build is too old, the dry run stops in preflight
with "winget: ..." and what to do; nothing runs. That is a result too: capture it.

**Capture:** the Add a package form with the SHA-256, each dry run's plan, each job
page, and on the VM the file, the empty helper folders, and Apps & features with 7-Zip.

**If it fails:** **Copy log as text** of the job, and from the VM
`C:\ProgramData\LiminalHelper\logs\<job id>-action.log` and
`C:\ProgramData\LiminalHelper\done\<job id>-action.result.json`. An SFTP error when
copying the zip names the path it tried; keep it. A failed install with the safety net
on rolls the VM back to `liminal_…` by itself. To put the VM back by hand:
`before-test`.

---

## Beyond the five scenarios

On the lab (26 November 2026) these also ran for real; the steps and results are in
docs/verification-log.md, the pictures in docs/competition/screens/real/:

- **A ring doing its job by itself**: an automatic ring made and ran a job in its window
  with nobody clicking; a ring in approval mode made a job that waited, mailed, and ran
  when approved. A job that runs past its window is finished and says so.
- **A backup as the safety net** for a VM whose disk cannot snapshot: Settings, Patching and
  schedules, *Backup storage for guests that cannot snapshot*. The token needs `SDN.Use` for the
  restore (the role above has it); the target's Preflight says so if it is missing.
- **Docker**: a good image update, and a broken one rolled back to the previous image with
  its configuration, for a plain container and a compose service.
- **An LXC container** as a Linux target: a real snapshot and rollback.

---

## Undoing everything

- **A VM**: Proxmox, the VM, **Snapshots**, `before-test`, **Rollback**, then
  **Start** if it is stopped. From the node's shell:
  `qm rollback <number> before-test` and `qm start <number>`.
- **A backup as the safety net** (only when the storage cannot snapshot): Proxmox,
  the VM, **Backup**, the backup, **Restore**. This replaces the VM's disks.
- **The helper**: in an administrator PowerShell on the VM:
  `Unregister-ScheduledTask -TaskName LiminalHelper -TaskPath '\Liminal\' -Confirm:$false`
  and `Remove-Item -Recurse -Force C:\ProgramData\LiminalHelper`.
- **What the app was given**: delete the targets in the app; on Linux,
  `sudo userdel -r liminal` and `sudo rm /etc/sudoers.d/liminal`; on Windows, remove
  the key line from `C:\ProgramData\ssh\administrators_authorized_keys`; on the
  node, `pveum user delete liminal@pve` (removes the token) and
  `pveum role delete LiminalPatch`.
- **Scenarios D and E**: delete the schedules (the schedule, **Delete**; their jobs stay
  in the history), archive the script and the packages, and switch the Software module
  off again (**Settings**, **Modules**, off, **Restart**). On the VMs, `before-test`
  puts everything back.
- **Back to main**: on the app VM, as root, `cd /opt/liminal-homelab`, `git checkout
  main`, `./deploy/update.sh`. The tables item 16 added stay in the database unused; to
  remove them too, restore the backup `update.sh` made before the switch
  (docs/backup-restore.md).
- Delete your `before-test` snapshots when you no longer need them.

## What to send back

For every step that did something unexpected: the job page's **Copy log as text**
(secrets are removed), and a screenshot of the preflight if that is where it went
wrong. For the demo: the recordings of the A, B and C jobs, and the B rollback mail.
For D and E: the job logs, the rollback mail of D, and the two helper files of every
Windows job that surprised you.
