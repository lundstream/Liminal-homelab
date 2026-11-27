# Installing, updating and running Liminal Homelab

The README has the short version. This is the whole of it: what you need, the install step by
step, what to do first, updating, backups and where everything is. To try the app without a Proxmox
host first, use the demo ([demo.md](demo.md)).

## Requirements

- A Proxmox VE node whose guests you want patched (the guides cover versions 8 and 9; it has run for
  real on 9.2).
- A dedicated Debian 12 or 13 VM for the app: 2 vCPU, 2 GB RAM, 20 GB disk. Dedicated, because it
  holds the keys to everything else ([trust-model.md](trust-model.md)).
- Network access from that VM to: the Proxmox API (8006) and SSH (22) of your targets, your SMTP
  server, and, while installing and updating, the internet (Debian and Docker package mirrors, Docker
  Hub, npm, GitHub for Trivy).
- A browser on your LAN. Liminal is for the LAN only: do not publish it to the internet.

## Install on a fresh Debian VM

As root on the VM (`sudo -i` first if you sign in as another user, as on a Debian cloud image):

```sh
apt-get update && apt-get install -y git
git clone https://github.com/lundstream/Liminal-homelab /opt/liminal-homelab
cd /opt/liminal-homelab
./deploy/install.sh
```

`deploy/install.sh` installs Docker from Docker's apt repository, creates the secret key, a
self-signed TLS certificate and the `.env` file, builds and starts the stack, installs a daily
database backup, and prints:

```
  Open:              https://192.168.1.50/
  TLS fingerprint:   AB:CD:...
  Setup token:       k3J...
```

1. **Copy `/etc/liminal/secret.key` somewhere safe, off the VM.** Every credential is encrypted with
   it; without it a database backup cannot be used.
2. Open the address. The browser warns about the self-signed certificate: compare the fingerprint it
   shows with the one printed, then continue. (To use your own certificate, put `cert.pem` and
   `key.pem` in `/etc/liminal/tls/` and run `docker compose restart app` in `/opt/liminal-homelab`.)
3. Enter the setup token and create the admin account (a long password; the sign-in is rate limited).
   Lost the token? `docker compose exec app node server/dist/cli.js setup-token` in
   `/opt/liminal-homelab`.
4. Follow *Next steps* on the overview. In short:
   - **Settings, Mail and notifications**: SMTP server, sender, recipients; *Send a test mail*. Or
     an ntfy topic or a Discord webhook under *Other channels*.
   - **Machines**: add the Proxmox node first ([setup-proxmox.md](setup-proxmox.md)), then the guests
     ([setup-linux.md](setup-linux.md), [setup-windows.md](setup-windows.md)) and Docker hosts
     ([setup-docker.md](setup-docker.md)). Each gets its own SSH key; the app shows the public half to
     install, then tests the connection.
   - **Patching, Rings and windows**: put machines and containers in a ring. Without a ring nothing is
     patched automatically.
   - On **Machines**, **Preflight** on one machine (or on its own page); when it says *Ready*, **Next: dry run**, and read the
     plan. Nothing is changed by either.

For a careful first run against real machines, with a rollback you cause on purpose, follow
[first-real-test.md](first-real-test.md).

The install script is safe to run again: it keeps the key, certificate and `.env` that exist and only
starts what is missing.

## Finding your way

The menu has four parts, named for what you want to do; each part's pages are in the row under it.

| Menu | Pages | For |
| --- | --- | --- |
| **Overview** | Overview, Status (and its wall view) | Is everything all right, and what needs me? |
| **Machines** | Machines, Installed software, Findings, Portals (and module pages such as Logs and Vulnerability watch) | What do I have, and how is each machine? |
| **Patching** | Jobs, Schedules and scripts, Rings and windows (and the Software module) | What will happen, when, and what happened? |
| **Settings** | Mail, patching, language model, backups, certificates, modules, this app, account, audit log | Setting it up |

- **A machine's own page** (click its name anywhere: Machines, Status, the overview, Jobs, Findings,
  Installed software, Rings) gathers everything the app knows about it: its state and why, the ring and
  next window, the safety net a job would take, pending updates with the CVEs they fix, health checks,
  backups, certificates, installed software, the schedules that include it, and its history as one
  timeline. Its buttons are the ones on its row (Patch, Checks, Preflight, Test, Edit).
- **Search**: press `/` or `Ctrl+K` on any page (or the *Search* button) and type part of a name: a
  machine or container, a package, a CVE (at least `CVE-2026-1`), a job (by its machine or the start of
  its id), a script, a schedule, a ring, or a page or setting ("mail", "token", "password"). Arrows move,
  Enter opens, Escape closes.
- Addresses from before the menu changed still work (`/targets` is the machines list).

## Every day

The overview says, in one line, whether everything is on plan or how many things need attention,
each with a link to where it is fixed. Mail (and ntfy or Discord, if set) tells you about the same
things when they happen. **Status** lists every machine and container with one state each and why
([status.md](status.md)); its wall view is made for a screen on the wall. A job page shows every step
and log line; *Copy log as text* puts the whole job on the clipboard (secrets removed) for a forum
post or an issue.

**Since yesterday evening** (on the overview) says in plain sentences what happened since 18:00 the
evening before: what was patched, what was rolled back and why, what was stopped or held back, and what
waits for your decision. The sentences are made by code from the job history, never by a language model.
Settings, Mail and notifications can send the same every morning at an hour you choose, by mail and to
the ntfy and Discord channels, only when something happened; it is off until you turn it on.

**Patching, Plan** shows the next 14 days the way the planner will go through them: each maintenance
window and what it would patch there and why (the ring's waiting days have passed, a deadline, a known
exploited vulnerability that may skip the waiting days), the scheduled scripts and installs, jobs that
wait for your approval, deadlines that pass (and whether a window before them meets them) and
certificates that expire. It is computed by the planner's own decision code from what the app knows
now, so it never promises what the planner would not do; updates that appear later are not in it, and
it assumes each planned job succeeds. Nothing on it starts or changes anything.

## Update

```sh
cd /opt/liminal-homelab
git pull
./deploy/update.sh
```

`update.sh` backs up the database, rebuilds the image, restarts the stack (the app migrates its
database when it starts) and waits until it answers, printing the old and new version. To go back,
check out the previous version (`git checkout <tag or commit>`), run `update.sh` again, and if the
database must go back too, restore the backup it made (below). It also records what runs (the image
ids and digests of the containers), and Settings, This app shows it beside the scan of the app's own
image ([status.md](status.md)).

## Backup and restore

A systemd timer backs up the database every night at 03:30 to `/opt/liminal-homelab/backups/` and
keeps 14. By hand:

```sh
/opt/liminal-homelab/deploy/backup.sh
/opt/liminal-homelab/deploy/restore.sh backups/liminal-20261120-033000.dump --yes
```

What to keep off the VM: the backups, `/etc/liminal/secret.key`, and `.env`. Details, moving to a new
VM and testing a restore: [backup-restore.md](backup-restore.md).

## Where things are

| What | Where |
| --- | --- |
| App, compose file, `.env` | `/opt/liminal-homelab` |
| Secret key (encrypts credentials) | `/etc/liminal/secret.key` |
| TLS certificate | `/etc/liminal/tls/cert.pem`, `key.pem` |
| Database backups | `/opt/liminal-homelab/backups` |
| Logs | `docker compose logs app` (in `/opt/liminal-homelab`) |
| Audit log | Settings, Audit log |
| Admin command line | `docker compose exec app node server/dist/cli.js` (`reset-password <user>`, `disable-2fa <user>` when the phone with the codes is lost, `setup-token`) |

## Documentation

| | |
| --- | --- |
| [setup-proxmox.md](setup-proxmox.md) | Proxmox user, role and API token; adding the node |
| [setup-linux.md](setup-linux.md) | Linux guests: user, SSH key, sudo |
| [setup-windows.md](setup-windows.md) | Windows Server: OpenSSH, the key, the helper |
| [setup-docker.md](setup-docker.md) | Docker hosts: socket access, compose projects |
| [least-privilege.md](least-privilege.md) | What each credential needs and why |
| [first-real-test.md](first-real-test.md) | A careful first run on real machines, and rolling back by hand |
| [troubleshooting.md](troubleshooting.md) | Connection tests, safety nets, mail, sign-in, the app itself |
| [status.md](status.md) | The Status page, the wall view, the app's own patch state, outside services, Portals |
| [inventory.md](inventory.md) | What is installed where: what is read, what is not (winget), the app's own changes and changes outside it |
| [backup-restore.md](backup-restore.md) | Backups, restore, moving to a new VM |
| [trust-model.md](trust-model.md) | Zones, executors, what a compromise would expose |
| [modules.md](modules.md) | Optional features: the manifest, what a module may do, the rules |
| [log-analysis.md](log-analysis.md) | The log analysis module: backends, what is collected and sent, privacy, findings |
| [demo.md](demo.md) | The demo: what is in it and what it refuses |
| [certificates.md](certificates.md) | The certificate watch: what is read, how, and when it warns |
| [verification-log.md](verification-log.md) | What ran on real machines and what only against fakes |
| [rebrand.md](rebrand.md) | Changing the product name |

## Development

See [CLAUDE.md](../CLAUDE.md) for the layout, commands and conventions, [plan.md](../plan.md) for the
work items and [decisions.md](../decisions.md) for every design decision. How to report a bug, propose a
change and run the tests: [CONTRIBUTING.md](../CONTRIBUTING.md). A security problem:
[SECURITY.md](../SECURITY.md), reported privately.
