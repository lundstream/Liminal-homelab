# The first real test

Three scenarios on disposable machines, in this order:

- **A.** A Linux VM on Proxmox: snapshot, patch, health check, success.
- **B.** The same VM with a health check that fails on purpose, so the automatic
  rollback runs.
- **C.** A Windows Server VM: helper install, patch, reboot, health check.

**Before each scenario, run the preflight and a dry run.** Targets, the target's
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
pveum role add LiminalPatch -privs "Sys.Audit VM.Audit VM.Snapshot VM.Snapshot.Rollback VM.Backup VM.PowerMgmt Datastore.Audit Datastore.AllocateSpace VM.GuestAgent.Audit"
pveum acl modify / -user liminal@pve -role LiminalPatch
pveum user token add liminal@pve patch --privsep 0
```

On Proxmox VE 8, write `VM.Monitor` instead of `VM.GuestAgent.Audit`. The last
command prints the token secret once; copy it.

In the app:

1. **Targets**, tab **Credentials**, **Add credential**. Type *Proxmox API token*,
   Name `proxmox token`, Token id `liminal@pve!patch`, Token secret: the secret.
   **Save**.
2. Tab **Targets**, **Add target**. Type *Proxmox node*, Name `pve` (or your
   node's name), Address: the node's IP address, API token: `proxmox token`, SSH
   key for the node: *None (inventory only, no host patching)*. **Save**.
3. On the new row, **Test**. It stops at *Confirm identity* with the TLS
   certificate's fingerprint. Compare it with the Proxmox UI: the node, **System**,
   **Certificates**, `pve-ssl.pem`, *Fingerprint*. If they match, **Trust and
   continue**.

**You should see:** *Connected*, with *API*, *Token privileges* and *Nodes* ticked. A warning *Optional privileges* (VM.Migrate, only for clusters) is fine.
Within a minute the Overview lists the node and its guests with their numbers.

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

1. **Targets**, **Add target**. Type *Linux*, Name: the VM's name, Address: its
   IP address, SSH key: *New key for this target (recommended)*, SSH user on the
   target: `liminal`. Leave *Runs in Proxmox guest* on *Match automatically*.
   **Save**.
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
Overview, the target appears under its VM in the tree.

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
| Package manager free | ticked |
| Free space on /, /var, /boot | ticked (1 GB, 1 GB, 150 MB) |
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
*dry run*. The *Plan* lists the updates (name, from, to), the safety net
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
5. **Health check**: reachable, every service that ran before still runs, no newly
   failed systemd units.
6. *Roll back* and *Health check after rollback*: skipped (not needed).
7. **Clean up**: "The safety net is kept for 24 hours, then deleted".

The job ends *succeeded*: "Installed N updates; healthy". Stop the recording.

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
  (the app notices it is gone and does not try to delete it again). In the app, open
  the target's update count on the Overview and **Collect now**: the updates show
  as pending again, with the dates they were first seen.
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
again and marked *held back*.

### 4. Afterwards

- The exact version that was rolled back is held: no automatic job tries it again;
  a newer version would be offered. To try it again: the target's updates on the
  Overview, **Offer again**.
- Remove the check: the target's row, **Checks**, **Remove**.
- In the VM: `sudo rm /var/tmp/before-patch` and
  `sudo systemctl start apt-daily.timer apt-daily-upgrade.timer`.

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
- A `before-test` snapshot taken by hand.

### 1. OpenSSH Server, on the VM

In an administrator PowerShell on the VM (replace `192.168.1.50` with the address
of the VM this app runs on):

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service -Name sshd -StartupType Automatic
Start-Service sshd
New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -RemoteAddress 192.168.1.50 -ErrorAction SilentlyContinue
Get-Service sshd
```

The last line shows *Running*.

### 2. Add the target and authorize the key

1. **Targets**, **Add target**. Type *Windows*, Name: the VM's name, Address: its
   IP address, SSH key: *New key for this target (recommended)*, SSH user on the
   target: an account in the local Administrators group, for example
   `Administrator`. **Save**.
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

**If it fails:** *Authentication failed* is nearly always the file's permissions
(run the `icacls` lines again) or a key put in the user's own
`.ssh\authorized_keys`, which Windows ignores for administrators.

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
   works: the updates it found, downloading, installing, each one's result. This is
   the long part: from ten minutes to an hour. The job polls every 20 seconds.
3. **Reboot**: most Windows updates need one. "The updates require a reboot", the
   console shows Windows restarting, the job waits and then logs "Back after N s".
4. **Health check**: reachable, and every automatic service that ran before the
   update runs again.
5. **Clean up**: the snapshot is kept for 24 hours.

The job ends *succeeded*: "Installed N updates, rebooted; healthy".

**Capture:** the job page during *Apply updates* (the helper's lines), the console
during the reboot, the finished job page, and *Settings, Windows Update* on the VM
afterwards.

**If it fails:** a failed install names the helper job id, the result code of every
update and two files on the VM (`C:\ProgramData\LiminalHelper\logs\<job>.log` and
`done\<job>.result.json`); keep both and the job's **Copy log as text**. If the
health check fails after the reboot, the job rolls back to `liminal_…` by itself
and mails you; the KBs it tried are held back. To put the VM back by hand: Proxmox,
the VM, **Snapshots**, `before-test`, **Rollback**, **Start**.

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
- Delete your `before-test` snapshots when you no longer need them.

## What to send back

For every step that did something unexpected: the job page's **Copy log as text**
(secrets are removed), and a screenshot of the preflight if that is where it went
wrong. For the demo: the recordings of the A, B and C jobs, and the B rollback mail.
