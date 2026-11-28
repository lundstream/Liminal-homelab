# Known limitations

What the app does not promise, and what to do about it. Each of these was reported by an outside review on 28 November
2026 (brief continuation 10, item 66) and checked against the code; they are written down here instead of being fixed,
because a proper fix is a larger change than is safe this close to a release. For each: what can happen, when, how
likely it is in a home, what you see, and what to do.

The promise the app does make about safety nets, exactly: **patching never changes a machine without a verified
safety net** (a Proxmox snapshot, or a backup that completed and was found on its storage), and a failed health check
afterwards leads to a rollback and a second check. Since this version that is also checked right before the first
change, whatever an interrupted run left behind. Three things are outside that promise, on purpose, and each is said
where it applies: items 3, 4 and 5 below.

The promise about maintenance windows, exactly: **no job begins to change a machine outside its window**, and a job
that has begun is allowed to finish, with its health check and rollback, even after the window has closed.

## 1. A remote action cannot be taken back by a lost lease

**What can happen.** A job is driven by one runner at a time, which holds a lease on it. If the app dies, or its
database is away for more than five minutes, after a runner has sent an action to a machine (a reboot, an install, a
snapshot) and before it saved that it did, the next runner starts that step again. A reboot can then be issued twice,
an install run twice, or a snapshot asked for again under the same name. Taking over a lease cannot undo what was
already sent.

**When.** Only when the app stops in the seconds between sending an action and recording it: a crash, a power cut, a
restart of the app's VM, or the database out of reach for longer than the lease.

**How likely in a home.** Rare. The window is a few seconds per job, and the app is rarely restarted in the middle of a
job.

**What you see.** On the job page, the step says *continuing (attempt 2)*. A machine rebooted twice in a row, or an
install whose log shows it ran again (apt, dnf and Windows Update skip what is already installed). A snapshot asked for
twice fails the second time, and the job ends there, before anything else changes.

**What to do.** Usually nothing. If the job ended *failed* or *stopped*, look at the machine and run the job again.
Since this version a runner that finds, when it saves a step's notes, that another runner holds the job stops driving
it at once, so two runners never go on side by side. A full fix needs an operation id stored before each remote action
and a check of the machine when a job is taken over; it is not built.

## 2. The self-update has two ways back that do not work by themselves (experimental)

The self-update (Settings, This app, *Update this app*, [self-update.md](self-update.md)) is **experimental**. The
update by hand (`deploy/update.sh`) is not affected.

**What can happen (a).** The new version migrates the database in a way the previous version cannot read (a column of
the machines or credentials it needs renamed or removed). When the new version fails its check, the updater asks the
*previous* version to request the rollback from Proxmox; it cannot read the Proxmox connection it needs, so no rollback
is asked for. The snapshot of the VM is there, but the automatic way back does not work.

**What can happen (b).** The updater's check from outside passes, and the job's own check a minute later, in the new
version, fails (its background work stopped, or it runs another commit). The job fails and nobody asks for the
rollback: the VM stays on the new version.

**When.** (a) only with a release whose migration changes those tables in a way older code cannot read; none so far
does. (b) only when the new version breaks in the minutes between the two checks.

**How likely in a home.** Low, but this is the one path where the app changes itself, so it is labelled experimental.

**What you see.** (a) The job ends *failed*: "The new version failed and the rollback could not be asked for ... Roll
the VM back by hand in Proxmox to snapshot liminal_self_..., then start it", and the same on Settings, This app. (b) The
job ends *failed*: "Its own check: ... Nothing asked for a rollback: the snapshot liminal_self_... is kept for a week."
In both cases the snapshot is kept for a week.

**What to do.** Roll the app's VM back to that snapshot yourself. In the Proxmox web interface: the app's VM,
*Snapshots*, the snapshot named in the job, *Rollback*, then *Start*. Or as root on the Proxmox node (`<vmid>` and the
name are in the job):

```sh
qm rollback <vmid> liminal_self_<id>
qm start <vmid>
```

The snapshot holds the whole VM, database included, so the app is back exactly as it was before the update. When it
starts again, the update's job finds itself at its snapshot and stops ("... or the VM was rolled back to it by hand.
Nothing more was done and the update was not handed over"): it does not try the version again. If you
would rather go forward, update by hand on the VM instead (`cd /opt/liminal-homelab && sudo ./deploy/update.sh`, which
now accepts an update only when the app runs the new commit and its own check says ok).

## 3. Installing the Windows helper has no safety net

**What can happen.** Installing or updating the helper (a machine's page, *Helper*, *Install*) writes the helper's files
to `C:\ProgramData\LiminalHelper` and registers its scheduled task, with no snapshot, no backup and no rollback. A
failed install can leave part of it on the machine.

**When.** Every install or update of the helper, which you start yourself.

**How likely in a home.** A failure is unlikely, and what it can leave behind is only the helper's own folder and task.

**What you see.** The dialog and the job's plan say so before it runs ("No safety net for this one"; *Safety net*:
None). A failed install shows the PowerShell call, its exit code and its output in the job log.

**What to do.** Install it again, or run `uninstall.ps1` from `deploy/windows/helper` as an administrator on the
machine, which removes both.

## 4. A script or an install on a machine that cannot have a safety net, when you allow it

**What can happen.** A script or a software install on a machine with no safety net (not linked to a Proxmox guest, or
its guest cannot be snapshotted or backed up) runs without one, and nothing is rolled back if it fails. Patching never
does this.

**When.** Only after you allowed it: you approved that job (the approval says "approving runs it without a snapshot if
it has no snapshot path"), the schedule allows running without a snapshot, or you switched the safety net off for the
schedule. Without that, such a job waits for your approval.

**How likely in a home.** Only by your choice.

**What you see.** The approval and the plan's *Safety net* line ("None: ..."), and if it fails, a mail that says "There
was no safety net, so nothing was rolled back: look at the machine."

**What to do.** Link the machine to its Proxmox guest (its page, *Edit*) so it gets a safety net, or keep such jobs to
what you would be content to fix by hand.

## 5. A domain controller with other domain controllers is not rolled back automatically

**What can happen.** When an update fails its health check on a domain controller that has other domain controllers in
its domain, the job stops and leaves the change on the machine. This is deliberate: restoring a domain controller's
snapshot next to other domain controllers can cause a USN rollback, which damages the domain.

**When.** Only on a domain controller with peers (a single domain controller is rolled back as usual). This has run
only against the fakes, not on a real domain (docs/verification-log.md).

**How likely in a home.** Only in a home with two or more domain controllers.

**What you see.** A mail at once, and the job page: "It was not rolled back automatically ... Decide in the job view:
fix forward, or roll back with the snapshot (...)". The snapshot is kept for a week.

**What to do.** Decide: fix the failing service on the domain controller, or roll it back to the snapshot named in the
job and then follow Microsoft's guidance for a restored domain controller.

## 6. A restore that goes back drops the restored copy, even if a job started in it

**What can happen.** A restore swaps the backup in and starts the app on it, then waits up to four minutes for the
app's own check. If the check fails (or the restore is interrupted) the script goes back to the database from before and
drops the restored copy. If the app, running on the restored copy in those minutes, had already started a job that
changed a machine, that job's record goes with the copy.

**When.** Only when a restore fails its check, or is interrupted, while a maintenance window is open and a machine is
due, and the app got as far as starting a job on the restored data in those few minutes.

**How likely in a home.** Very unlikely: a restore is rare, a failed one rarer, and the planner looks every five
minutes. Found by the review of this session; it was so before as well.

**What you see.** The restore says it went back. The job is not in the app's job list; its snapshot (`liminal_...`) is
on the machine in Proxmox and is not deleted by the app.

**What to do.** Restore when no window is open, or switch the machines' rings off for the time of the restore. After a
restore that went back, look in Proxmox for a `liminal_...` snapshot the app does not list, and check that machine.
