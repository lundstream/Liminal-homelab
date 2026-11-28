# Backup and restore of Liminal itself

Everything Liminal knows is in its Postgres database, except the key that
encrypts the credentials in it.

| What | Where | Needed for |
| --- | --- | --- |
| Database backups | `/opt/liminal-homelab/backups/liminal-*.dump` | everything: targets, rings, history, findings, settings |
| Secret key | `/etc/liminal/secret.key` | decrypting the stored credentials (SSH keys, API tokens, the SMTP password) |
| `.env` | `/opt/liminal-homelab/.env` | the database password, time zone and port |
| TLS certificate | `/etc/liminal/tls/` | only if it is your own; a self-signed one can be made again |

Keep copies of the backups and the secret key **off the VM**, and not in the same
place as each other if you can: together they open every credential.

## Automatic backups

`deploy/install.sh` installs a systemd timer that runs `deploy/backup.sh` every
night at 03:30 and keeps the newest 14. Check it:

```sh
systemctl list-timers liminal-homelab-backup.timer
journalctl -u liminal-homelab-backup.service -n 20
```

Change the time with `systemctl edit liminal-homelab-backup.timer`, the number
kept with `Environment=KEEP=30` in `systemctl edit liminal-homelab-backup.service`.
To copy backups off the VM, point any backup tool you already use (PBS client,
restic, rsync to a NAS) at `/opt/liminal-homelab/backups/`.

## A backup by hand

```sh
/opt/liminal-homelab/deploy/backup.sh
```

It writes `backups/liminal-YYYYmmdd-HHMMSS.dump` (Postgres custom format), checks
that the file can be read back, and removes the oldest beyond the newest 14.
`deploy/update.sh` makes one before every update.

## Restore on the same VM

```sh
cd /opt/liminal-homelab
./deploy/backup.sh                                          # the current state, in case
./deploy/restore.sh backups/liminal-20261120-033000.dump --yes
```

The database that works is never removed before its replacement has been shown
to work. In order:

1. The backup is loaded into a new database next to the current one, while the
   app keeps running. A backup that does not load (a truncated or damaged file)
   is refused here, and so is a backup made by a newer version of the app than
   the code on the VM (update the code first, then restore). In both cases
   nothing has changed and the script says why.
2. The app stops for a moment, the two databases swap names, and the app starts
   on the restored one. It migrates it if the backup is from an older version.
3. The script waits for the app's own check (`/api/v1/health`, `selfCheck`: the
   API answers, every migration is applied, the database is not from a newer
   version, the background work runs). When it says ok, the old database is
   dropped. When it does not, the app is put back on the old database, started
   again, and the script says what the check said. If the script is interrupted
   after the swap, it puts the old database back on its way out; once it has
   begun going back, a second Ctrl-C or a dropped SSH session does not stop it.

Jobs are never cut off or carried on by a restore. While a job runs or waits
for its next step (Jobs in the app), the restore refuses and says so: wait until
it has finished. A backup made while a job was in the middle (the nightly backup
runs at 03:30, inside the default windows) holds that job half done: in the
restored copy it is stopped, saying the restore stopped it and to check the
machine, with its safety net kept for a week; a job that had not started is
cancelled. When there is no database at all (left by an older version of this
script after a failed restore), the restored copy simply becomes it.

The restore needs room for a second copy of the database while it runs (the
database is small: a few MB on the lab after a week). A database named
`liminal_before_restore` left behind means a restore was stopped in a way the
script could not handle (the VM lost power during it): the script then refuses
to run and says how to look at it, since it may hold the only copy of the data
from before. The secret key must be the one that was in use when the backup was
made.

## Move to a new VM

1. On the new Debian VM, before installing: put the old key in place.

   ```sh
   install -d -m 755 /etc/liminal
   install -m 400 secret.key /etc/liminal/secret.key   # the copy you kept
   ```

2. Install as in the README (`deploy/install.sh` keeps a key it finds).
3. Copy the newest backup to `/opt/liminal-homelab/backups/` and restore it with
   `deploy/restore.sh ... --yes`.
4. The machines it manages may see a new source address: update `from="..."` on the keys of your
   targets and the Windows firewall rule if you limited them to the old VM.

## If the secret key is lost

The database backup still restores everything except the stored secrets. Each
credential then has to be entered again (Machines, Credentials): new SSH keys
installed on the targets, the Proxmox token secret, the SMTP password. Generate a
new key first: `head -c 32 /dev/urandom | base64 > /etc/liminal/secret.key`, then
`chown 1000:1000` and `chmod 400` it, and restart the app.

## Test a restore

Once in a while, restore the newest backup on a scratch VM (the steps above) and
open it: the targets, rings and job history should all be there. A backup that
was never restored is a hope, not a backup.

How the restore itself is tested: `deploy/dev/install-test/restore-checks.sh`
(part of the install test) restores a truncated dump, a dump from a newer
version, a dump the app cannot start on (also with TERM twice while it goes
back), a restore interrupted after the swap, a good backup, a backup while a job
runs (refused), a backup that caught a job in the middle, and a restore with no
database at all, and checks each time which data the app runs on and that its
own check says ok. It ran for real on the lab's app VM too
(docs/verification-log.md, items 59 and 62).

## Updating itself, and its rollback

The self-update of item 56 (docs/self-update.md) takes a Proxmox snapshot of the
app's whole VM, database included, before it changes anything, and rolls the VM
back to it when the new version fails its check. The working database is never
dropped or replaced there: it is part of the snapshot. When the rollback cannot
be asked for, the snapshot is kept and named, so the database from before is
still there. A database outside the VM is refused by its preflight, because a
snapshot of the VM would not bring it back. After a rollback, the old version
also checks that the database is not newer than itself (`selfCheck`).
