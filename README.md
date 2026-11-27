# Liminal Homelab

## Try the demo

The real app against a pretend home, with nothing to configure and no outside connection. Needs Docker:

```sh
git clone https://github.com/lundstream/Liminal-homelab
cd Liminal-homelab
docker compose -f docker-compose.demo.yml up --build
```

Open <http://localhost:8080/> and sign in as `demo`, password `demo`. Press *Patch now* on
`web-lab` and watch its update fail the health check and roll back. Every page says it is the demo;
it cannot be pointed at a real machine. What is in it and what it refuses: docs/demo.md.

## What it is

Keeps a homelab patched without you watching it. Liminal connects out to your
Proxmox node, Linux and Windows guests and Docker hosts over SSH and the Proxmox
API, takes a snapshot or verified backup before every change, checks health
afterwards and rolls back by itself when something breaks. Nothing is installed
on the machines it manages (Windows gets one small helper, see below), nothing
on them connects back to it, and nothing leaves your network except what you
configure: your mail server and, if you use log analysis with a model outside
your network, that model.

- **Inventory**: Proxmox nodes, VMs, LXC containers, Docker containers, matched
  to the machines you add.
- **State and findings**: pending updates, reboots, end-of-life systems, image
  vulnerabilities (Trivy, bundled), security updates.
- **Rings and policy**: delay, deadline, maintenance window, automatic or
  approval, per ring. Every target starts with a dry run.
- **Patching with a safety net**: Linux (apt, dnf) and Windows guests, Docker
  containers. Snapshot or backup first, health check after, rollback on failure,
  the failed version held back.
- **Backup status** (optional): the newest backup of each guest on a Proxmox Backup Server, its age
  and whether it was verified, read only through a token that can only list backups.
- **Mail**: rollbacks, stopped jobs, approvals, unreachable targets and missed
  deadlines at once; a short weekly summary. The same events can also go to ntfy or a Discord
  webhook (Settings, Mail and notifications, *Other channels*; docs/troubleshooting.md).
- **Log analysis** (optional module, off by default): daily warnings and errors of
  chosen machines, reduced to patterns and read by a language model you choose
  (Ollama, an OpenAI-compatible endpoint, or Anthropic); findings and mail.

- **Scheduled jobs**: scripts from a versioned library and, with the Software module,
  installs (apt or dnf, a zip package or winget on Windows), on a schedule, inside the same
  safety chain.

Not in this version: patching the Proxmox nodes themselves. Node updates are shown, not
applied. What has run on real machines and what only against fakes:
docs/verification-log.md.

## Requirements

- A dedicated Debian 12 or 13 VM: 2 vCPU, 2 GB RAM, 20 GB disk. Dedicated,
  because it holds the keys to everything else (see docs/trust-model.md).
- Network access from that VM to: the Proxmox API (8006) and SSH (22) of your
  targets, your SMTP server, and, while installing and updating, the internet
  (Debian and Docker package mirrors, Docker Hub, npm, GitHub for Trivy).
- A browser on your LAN. Liminal is for the LAN only: do not publish it to the
  internet.

## Install on a fresh Debian VM

As root (or with sudo) on the VM:

```sh
apt-get update && apt-get install -y git
git clone https://github.com/lundstream/Liminal-homelab /opt/liminal-homelab
cd /opt/liminal-homelab
./deploy/install.sh
```

`deploy/install.sh` installs Docker from Docker's apt repository, creates the
secret key, a self-signed TLS certificate and the `.env` file, builds and starts
the stack, installs a daily database backup, and prints:

```
  Open:              https://192.168.1.50/
  TLS fingerprint:   AB:CD:...
  Setup token:       k3J...
```

1. **Copy `/etc/liminal/secret.key` somewhere safe, off the VM.** Every
   credential is encrypted with it; without it a database backup cannot be
   used.
2. Open the address. The browser warns about the self-signed certificate:
   compare the fingerprint it shows with the one printed, then continue.
   (To use your own certificate, put `cert.pem` and `key.pem` in
   `/etc/liminal/tls/` and run `docker compose restart app`.)
3. Enter the setup token and create the admin account (a long password; the
   sign-in is rate limited). Lost the token? `docker compose exec app node
   server/dist/cli.js setup-token`.
4. Follow *Next steps* on the overview. In short:
   - **Settings, Mail**: SMTP server, sender, recipients; *Send a test mail*.
   - **Targets**: add the Proxmox node first (docs/setup-proxmox.md), then the
     guests (docs/setup-linux.md, docs/setup-windows.md) and Docker hosts
     (docs/setup-docker.md). Each gets its own SSH key; the app shows the public
     half to install, then tests the connection.
   - **Rings**: put targets and containers in a ring. Without a ring nothing is
     patched automatically.
   - Run a **dry run** on one machine and read its plan.

For a careful first run against real machines, follow docs/first-real-test.md.

The install script is safe to run again: it keeps the key, certificate and
`.env` that exist and only starts what is missing.

## Every day

The overview says, in one line, whether everything is on plan or how many things
need attention, each with a link to where it is fixed. Mail tells you about the
same things when they happen. **Status** lists every machine and container with one state each
and why (docs/status.md); its wall view is made for a screen on the wall. A job page shows every
step and log line; *Copy log
as text* puts the whole job on the clipboard (secrets removed) for a forum post or
an issue.

## Update

```sh
cd /opt/liminal-homelab
git pull
./deploy/update.sh
```

`update.sh` backs up the database, rebuilds the image, restarts the stack (the
app migrates its database when it starts) and waits until it answers, printing
the old and new version. To go back, check out the previous version
(`git checkout <tag or commit>`), run `update.sh` again, and if the database must
go back too, restore the backup it made (below). It also records what runs (the image ids and
digests of the containers), and Settings, This app shows it beside the scan of the app's own image
(docs/status.md).

## Backup and restore

A systemd timer backs up the database every night at 03:30 to
`/opt/liminal-homelab/backups/` and keeps 14. By hand:

```sh
/opt/liminal-homelab/deploy/backup.sh
/opt/liminal-homelab/deploy/restore.sh backups/liminal-20261120-033000.dump --yes
```

What to keep off the VM: the backups, `/etc/liminal/secret.key`, and `.env`.
Details, moving to a new VM and testing a restore: docs/backup-restore.md.

## Where things are

| What | Where |
| --- | --- |
| App, compose file, `.env` | `/opt/liminal-homelab` |
| Secret key (encrypts credentials) | `/etc/liminal/secret.key` |
| TLS certificate | `/etc/liminal/tls/cert.pem`, `key.pem` |
| Database backups | `/opt/liminal-homelab/backups` |
| Logs | `docker compose logs app` (in `/opt/liminal-homelab`) |
| Audit log | Settings, Audit log |
| Admin command line | `docker compose exec app node server/dist/cli.js` (`reset-password <user>`, `setup-token`) |

## Documentation

| | |
| --- | --- |
| docs/setup-proxmox.md | Proxmox user, role and API token; adding the node |
| docs/setup-linux.md | Linux guests: user, SSH key, sudo |
| docs/setup-windows.md | Windows Server: OpenSSH, the key, the helper |
| docs/setup-docker.md | Docker hosts: socket access, compose projects |
| docs/least-privilege.md | What each credential needs and why |
| docs/first-real-test.md | A careful first run on real machines, and rolling back by hand |
| docs/troubleshooting.md | Connection tests, safety nets, mail, sign-in, the app itself |
| docs/status.md | The Status page, the wall view, the app's own patch state, outside services, Portals |
| docs/backup-restore.md | Backups, restore, moving to a new VM |
| docs/trust-model.md | Zones, executors, what a compromise would expose |
| docs/modules.md | Optional features: the manifest, what a module may do, the rules |
| docs/log-analysis.md | The log analysis module: backends, what is collected and sent, privacy, findings |
| docs/rebrand.md | Changing the product name |

## Development

See CLAUDE.md for the layout, commands and conventions, plan.md for the work
items and decisions.md for every design decision. How to report a bug, propose a
change and run the tests: CONTRIBUTING.md. A security problem: SECURITY.md, and
report it privately.

## Licence

Copyright (C) 2026 PostLiminal Systems

This program is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free Software
Foundation, version 3.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with
this program, in the file LICENSE. If not, see <https://www.gnu.org/licenses/>.

What this means in plain words, and what is planned: docs/licensing.md.
