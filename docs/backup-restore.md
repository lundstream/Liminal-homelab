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

The app stops, the database is replaced by the backup, the app starts and
migrates it if the backup is from an older version. The secret key must be the
one that was in use when the backup was made.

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
