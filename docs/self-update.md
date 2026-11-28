# Updating the app itself

**Experimental.** Two ways back do not work by themselves yet: when a new version leaves the database unreadable for
the previous one, the rollback cannot be asked for; and when the job's own check fails after the updater's check from
outside passed, nobody asks for it. In both the snapshot is there and the job names it: roll the VM back to it in
Proxmox ([known-limitations.md](known-limitations.md), item 2, has the commands). The update by hand is not affected.

The app updates the machines it looks after behind a safety net: a snapshot first, the update, a health check, and a
rollback when the check fails. Since item 56 it can update itself the same way, when it runs in a Proxmox guest that
it can reach with its own least-privilege token. Everywhere else it says so and offers no automatic update; the update
by hand ([install.md](install.md), *Update*) is unchanged.

## How a new version reaches the machine

1. **A git tag that you create** on the repository the installation was cloned from (its `origin`), named like
   `v1.2.3`. The app never invents a version and nothing is published by anyone else.
2. **The address is confirmed by you, in the app** (Settings, This app, *Updates*), like every address the app
   fetches from: until it is confirmed, nothing is fetched. The address shown is the clone's own `origin`, read on the
   machine; the app cannot point it anywhere else.
3. **The machine fetches the tags itself** (`git fetch --tags`, as root on the VM, by `deploy/self-update.sh`), and a
   tag is offered only when it is **verified**: its name is `vX.Y.Z` and newer than the running version, and its commit
   is a descendant of the commit that runs now (`git merge-base --is-ancestor`), so it continues this installation's
   history and cannot be an unrelated or older tree. When you configure allowed signers for git
   (`gpg.ssh.allowedSignersFile`), the tag must also carry a good signature (`git verify-tag`); the page says which
   applies. The commit you are shown is the commit that is installed: the update request names it, and the machine
   refuses to install a tag whose commit is any other.

## What a self-update job does

| Step | What happens | Who does it |
| --- | --- | --- |
| Preflight | Finds the app's own VM: the guest on a connected Proxmox node whose SMBIOS UUID (`smbios1` in its configuration) equals this machine's (`/sys/class/dmi/id/product_uuid`, read by root on the VM and handed to the app). No match, no update. Checks the token's rights on that VM, that its disks can snapshot, that the database runs in the same VM, that the updater on the VM answers, that the tag is still verified | the app |
| Safety net | A Proxmox snapshot of its own VM, `liminal_self_<job>`, without RAM state; the guest agent freezes the file systems first | the app, with its token |
| Hand over | Writes the update request (tag, commit, job, snapshot) and waits | the app |
| Update | Fetches, verifies again, keeps the running image as `liminal-homelab:previous`, checks out the tag's commit, runs `deploy/update.sh` | `deploy/self-update.sh`, root on the VM |
| Check from the outside in | Over HTTPS on the VM: the API answers, it runs the expected commit, every migration of that version is applied, and the background work has run in the last minutes; three tries a minute apart | `deploy/self-update.sh` |
| On failure | Writes the reason into the snapshot's description and asks Proxmox to roll the VM back to it and start it, with the token, through the previous image's command line (`self-rollback`): the code that was known to work | the previous version |
| After | The new version (or, after a rollback, the old one again) finishes the job: success, or "rolled back: why", read from the snapshot's description | the app |

## What can go wrong, and what happens then

Thought through before the code was written (item 56, D-218).

- **The app dies in the middle.** The job is persisted like every other; it resumes at its step when the app is back.
  Before the snapshot: nothing changed, the job continues. During the snapshot: the job notes the snapshot's name
  before it asks Proxmox, and on resume it looks for it: there, it goes on; not there, it takes it. During the update:
  the updater runs as root on the VM, outside the app, and does not need the app to finish; its result is in its own
  status file, which the app reads when it is back.
- **The update fails its check, the database in the same VM.** The rollback brings back the disk of the whole VM as it
  was at the snapshot: the old code, the old image and the database before the new version migrated it. Nothing is
  mixed. Jobs and changes made between the snapshot and the rollback are lost; there are none, because the app does
  nothing else while it updates itself (the planner and the schedules wait for the job).
- **The database outside the VM** (a `DATABASE_URL` that points elsewhere). A snapshot of the VM would bring back the
  old code but not the old database, and the old code might then meet a schema migrated forward. So the preflight
  refuses: a self-update needs the database in the same VM (the installation the README makes). Such an installation
  is updated by hand, with a backup of the database first.
- **The snapshot cannot be taken** (storage without snapshots, a missing right, Proxmox says no): the job stops before
  anything changed, and says why. There is no fallback to a backup for the app itself: restoring a backup over the VM
  that is doing the restore cannot work.
- **Proxmox cannot be reached** when the job starts: the preflight fails, nothing changes. When it cannot be reached
  after a failed update: the rollback cannot be asked for. The updater then tries again every minute for 30 minutes,
  writes "rollback failed: roll the VM back by hand to snapshot liminal_self_…" to its status file and leaves the
  snapshot. The app is then the new, failing version; the snapshot is in Proxmox, named, with the reason in its
  description. This is the case where you act by hand: Proxmox, the VM, Snapshots, the named one, Rollback, then Start.
- **The new version runs but cannot start the job engine.** The check from outside sees no recent background work and
  rolls back; the job is finished by the old version after the rollback.
- **The rollback succeeds but the old version does not come back healthy.** The updater checks it again after the
  rollback and writes the result; the job says so ("rolled back, but still not healthy") and the snapshot is kept for 7
  days, as for any job that went wrong.
- **A tag that moved** (deleted and made again on another commit): git refuses to move a tag it already fetched, and the
  page says which one and why. A version tag should never move; if you moved it on purpose, remove the old one on the VM
  (`git -C /opt/liminal-homelab tag -d v1.2.3`) and look again. Found on the lab.
- **A version that does not continue the running commit** (a tag on another branch, or on a commit before the running
  one) is not offered, and the page says so. Found on the lab, as designed.
- **Two update requests, or a request while a job runs.** The updater takes a lock and handles one request at a time; the
  app makes one self-update job at a time. Since item 58 (found by its review) a self-update is refused while any job runs
  or waits, and while one is queued or running no other job starts and none can be made, from any page or the planner:
  the rollback brings back the database of the snapshot, so a job running beside it would go back to an earlier step on
  a machine it had already changed. A job made before and not started yet waits until the update is done.

## What it can never do

- **Update anything but itself.** The job type acts only on the VM whose SMBIOS UUID is this machine's, checked again
  before the snapshot and by the rollback command before it asks Proxmox; a VMID from anywhere else is refused. The
  updater updates only its own clone in `/opt/liminal-homelab`.
- **Install something other than the verified tag.** The request carries the tag and its commit; the updater fetches only
  from the clone's own `origin`, only when that address equals the one you confirmed, and installs the commit only when
  the tag still points at it and it descends from the running commit.
- **Be started by a machine it manages.** The request is a file the app writes into a folder only the app's container and
  root on the VM can reach (and a local user with the container's user id, 1000: keep the app's VM for the app alone);
  the API to start it needs your session, and (item 55) a second factor when one is on. Even a request written by hand
  installs only a verified tag of the confirmed origin. The updater first moves a request (a rename, which never follows a
  link) into a folder only root can reach, then reads it only if it is a plain file, and at most 4 KiB of it: a link to
  `/proc/kcore`, a named pipe or a huge file is refused without being opened (item 58,
  `deploy/dev/self-update-test/run.sh` tries each in a Debian container). The database password the rollback needs goes
  to Docker through its environment, never on a command line.
