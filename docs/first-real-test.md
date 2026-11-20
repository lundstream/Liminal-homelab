# The first real test

A careful first run against real machines: one Proxmox node and one Windows
Server guest that nothing depends on. It goes from nothing to one real patch job,
says what to look for at each step, and how to undo everything by hand. Allow an
hour; most of it is Windows Update.

Choose the guest well:

- **Not critical**: a test or spare Windows Server VM, not a domain controller and
  not the Proxmox Backup Server.
- **On snapshot-capable storage** (ZFS, LVM-thin, Ceph, qcow2). Check: the VM's
  *Snapshots* tab in Proxmox has a working *Take Snapshot* button.
- **With pending updates**, so the patch job has something to do.
- **Your own snapshot first.** Before you start, take a snapshot by hand in
  Proxmox (VM, Snapshots, Take Snapshot, name `before-first-test`). It is your
  way back whatever happens.

Set up mail first (Settings, Mail and notifications, *Send a test mail*) so you
also see what the app tells you.

## 1. Proxmox: role and token

On the node, as root:

```sh
pveum user add liminal@pve --comment "Liminal Homelab"
pveum role add LiminalPatch -privs "Sys.Audit VM.Audit VM.Snapshot VM.Snapshot.Rollback VM.Backup VM.PowerMgmt Datastore.Audit Datastore.AllocateSpace VM.GuestAgent.Audit VM.Migrate"
pveum acl modify / -user liminal@pve -role LiminalPatch
pveum user token add liminal@pve patch --privsep 0
```

(Proxmox VE 8: `VM.Monitor` instead of `VM.GuestAgent.Audit`.) Copy the token
secret it prints.

In Liminal: **Targets, Credentials, Add credential**, type *Proxmox API token*,
id `liminal@pve!patch`, the secret. Then **Targets, Add target**: *Proxmox node*,
the node's address, the token, SSH key *None (inventory only)* (nothing in this
test needs SSH to the node).

**Look for**, after *Test*: a request to confirm the TLS certificate. Compare its
fingerprint with `openssl x509 -in /etc/pve/local/pve-ssl.pem -noout -fingerprint
-sha256` on the node, then confirm. The test then lists each check; *API
privileges* must be OK. A missing privilege is named; fix the role and test again.

## 2. Inventory

Within a minute the overview shows the node and its guests with their VMIDs.

**Look for**: your test VM in the tree, *running*. Its IP address appears when
the QEMU guest agent runs in the VM; that is how the Windows target will be
matched to it.

## 3. Windows: OpenSSH Server

In an elevated PowerShell on the Windows guest:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service -Name sshd -StartupType Automatic
Start-Service sshd
Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Format-List Enabled, Direction, Action
```

**Look for**: `sshd` running (`Get-Service sshd`), the firewall rule enabled.
Limit the rule to the Liminal VM if you like:
`Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -RemoteAddress 192.168.1.50`.

## 4. Windows: the key, with the right permissions

In Liminal: **Targets, Add target**: *Windows*, the guest's address, *New key for
this target*, user: an account in the local Administrators group (for example
`Administrator`). The app shows the public key. On the guest, elevated:

```powershell
$key = 'ssh-ed25519 AAAA... liminal-win-test'   # paste the public key from the app
Add-Content -Path C:\ProgramData\ssh\administrators_authorized_keys -Value $key
icacls.exe C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'
icacls.exe C:\ProgramData\ssh\administrators_authorized_keys
```

**Look for**: the last command lists exactly two entries, `BUILTIN\Administrators`
and `NT AUTHORITY\SYSTEM`. Any other entry (Users, Authenticated Users, your own
account) and sshd silently ignores the file: the connection test then fails with
*key not accepted*. Administrators' keys in `C:\Users\<name>\.ssh\authorized_keys`
are ignored too; only this file counts for an administrator.

## 5. Connection test

**Targets, the Windows target, Test.** Confirm the SSH host key: compare with
`ssh-keygen -lf C:\ProgramData\ssh\ssh_host_ed25519_key.pub` on the guest (or
`Get-Content C:\ProgramData\ssh\ssh_host_ed25519_key.pub` and compare the key).

**Look for**:

| Check | Expected |
| --- | --- |
| SSH | OK, with the host key |
| PowerShell | OK, version 5.1, the Windows version and build |
| Administrator | OK: the account is an administrator |
| Windows Update service | not disabled |
| Scheduled tasks | available |
| Windows helper | warning: not installed yet (next step) |

Back on the overview, the Windows target sits under its VM. If it does not,
Targets, Edit, *Runs in Proxmox guest*: pick the VM. Without that link there is no
safety net and a patch job stops before changing anything.

## 6. The helper

**Targets, the Windows target, Helper.** The dialog shows exactly what will be
installed (folder, scheduled task, the scripts). *Install* starts a job.

**Look for**, on the job page: three steps, *Check*, *Install*, *Verify*, all
succeeded. On the guest: `C:\ProgramData\LiminalHelper\` and the scheduled task
`\Liminal\LiminalHelper` (Task Scheduler, on demand, no trigger).

If a step fails, the job log has the exact PowerShell call, the exit code and
everything PowerShell printed. **Copy log as text** and keep it for the report.

## 7. Dry run

**Targets, the Windows target, Patch, Dry run now.** It checks and plans; it
changes nothing.

**Look for**, in the preflight and the plan:

- Reachable, free space on C: at least 5 GB, the helper version.
- *Safety net*: "Snapshot of qemu NNN on <node> is possible". If it says a backup
  will be taken instead, the VM's disks cannot snapshot; pick another VM for this
  test.
- *No reboot pending*: a warning if one already is (fine).
- The plan: the KB numbers to install, the snapshot, a reboot if needed, the
  health checks, and what happens on failure.

## 8. One real patch job

Put the VM's console open in Proxmox so you can watch. Then **Patch, Patch now**.

**Look for**, step by step on the job page:

1. **Preflight**: the same lines as the dry run.
2. **Safety net**: "Creating snapshot liminal_... (without RAM state)" and
   "verified". In Proxmox, the VM's Snapshots tab shows `liminal_...` next to your
   own `before-first-test`. Every Proxmox API call is in the log.
3. **Apply**: "Handed to the Windows helper", then the helper's own lines:
   which updates it selected, each installed or failed with its result code.
   This is the long part (minutes to an hour). The app polls every 20 seconds; it
   survives a lost connection or a restart of the app.
4. **Reboot**, if needed: the job waits for the machine to go down and come
   back, and checks the uptime really reset.
5. **Health**: reachable, every automatic service that ran before still runs,
   plus any checks you added.
6. **Cleanup**: the safety-net snapshot is kept 24 hours, then deleted.

When it ends *succeeded*, the target's pending updates are re-read.

If health fails, the job rolls back to `liminal_...` by itself, checks health
again, and you get a mail. The KBs that failed are held back.

## Rolling back by hand

If anything looks wrong, or you simply want the machine as it was:

**From the Proxmox UI**: the VM, *Snapshots*, select `before-first-test` (or the
job's `liminal_...`), *Rollback*. Start the VM if it is stopped.

**From the node's shell**:

```sh
qm listsnapshot 105
qm rollback 105 before-first-test
qm start 105            # if it is not running
# LXC containers: pct listsnapshot / pct rollback / pct start
```

**From a backup**, if a backup was the safety net: the VM, *Backup*, select it,
*Restore* (or `qmrestore <archive> 105 --force` on the node). This replaces the
VM's disks with the backup.

**Removing the helper** (optional): elevated, on the guest,
`powershell -ExecutionPolicy Bypass -File uninstall.ps1` from
`deploy/windows/helper/` in the repository.

**Removing what Liminal set up**: delete the targets in Liminal; on the guest,
remove the key line from `administrators_authorized_keys`; on the node,
`pveum user delete liminal@pve` (removes the token too) and
`pveum role delete LiminalPatch`. Delete your `before-first-test` snapshot when you
no longer need it.

## Reporting back

For each step that did something unexpected: the job page's **Copy log as text**
(secrets are removed), plus a screenshot of the connection test if that is where
it went wrong.
