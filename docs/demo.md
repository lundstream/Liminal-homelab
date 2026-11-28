# The demo

The demo starts the real app against a pretend home, so you can look around without a Proxmox
host: the same pages, the same job engine and the same rollback, with made-up machines behind
them. It needs Docker and nothing else.

```sh
git clone https://github.com/lundstream/Liminal-homelab
cd Liminal-homelab
docker compose -f docker-compose.demo.yml up --build
```

Open <http://localhost:8080/> and sign in as **demo**, password **demo** (the sign-in page says
so and can fill it in). Stop it with Ctrl+C; `docker compose -f docker-compose.demo.yml down`
removes the containers. The first start builds the image from the source (well under a minute on a fast machine, see
below); later starts take seconds.

## What is in the pretend home

| Machine | What it is | Its story |
| --- | --- | --- |
| `pve` | the Proxmox VE node | its own updates are shown, not applied (Proxmox host patching is not in this version) |
| `files01` | a Debian file server | patched 16 days ago in its window, rebooted, healthy |
| `docker01` | a Debian Docker host | patched 9 days ago; two new security updates wait for the Standard ring's delay |
| `docker01 containers` | its containers: nginx-proxy, homeassistant, portainer, uptime-kuma, mosquitto | nginx-proxy updated to a new image 8 days ago; homeassistant has a new image waiting; mosquitto is stopped |
| `git01` | a Debian code forge | 6 days ago its update stopped the forge, the health check failed, the job rolled it back from the snapshot, and the versions it tried are **held back** |
| `dns01` | a DNS server in an LXC container | patched 3 days ago |
| `dc01` | a Windows Server domain controller | patched 2 days ago after the owner approved it; a new cumulative update **waits for approval** now |
| `app01` | a Windows Server application server | its updates have waited 20 days, **past the ring's deadline**; it joined its ring two days ago and the next window will patch it |
| `web-lab` | a Debian test web server | set up to fail: press **Patch now** and watch the update stop nginx, the check fail and the rollback |

There are rings with maintenance windows (the Test and Standard rings open a few hours after the
demo starts, so a visit is not interrupted; the ring *Windows servers* waits for approval and its
weekly window is open now), findings from a pretend image scan, and the activity of the last weeks on the
overview. Settings, Certificates has two made-up certificates, as if read from two addresses the owner
added: a NAS whose self-signed certificate expires in ten days, and a reverse proxy's. The demo reads no
certificate itself; these are written by its story.

## Things to try

- **Overview**: the verdict line says what needs you: an approval, a missed deadline, a rollback
  this week, held versions.
- **Patch now on web-lab**: Machines, web-lab, *Patch now* (or *Dry run* first). The job page shows
  each step live: snapshot, the packages one by one, the health check failing, the rollback, the
  check passing again. About a minute.
- **Approve dc01**: Jobs, the job waiting for approval, *Approve*; its window is open, so it runs
  at once.
- **Offer again**: git01's held versions, Overview, its update count, *Offer again*; the next job
  tries them and rolls back again, because that update still breaks the forge.
- **Installed**: search `ssl` or `Edge`; *Changed outside the app* shows htop installed by hand on
  files01, tcpdump on dns01 and Firefox and Edge updating themselves, while the history's patches
  and git01's rollback count as the app's (docs/inventory.md). After *Patch now* on a machine, its
  changes appear there as the app's, with the job.
- **Status** and the **wall view** (`/wall`), **Rings and windows**, **Findings**, **Jobs**, *Copy
  log as text* on a job.

## What the demo cannot do, on purpose

- **It cannot be pointed at a real machine.** There is no real provider in the process: every
  target is a fake one. Adding or editing a target, a credential or a trusted identity is switched
  off, and so is everything that would reach outside: mail, ntfy and Discord, a language model, a
  backup server, module addresses, a certificate address, a restart, a new password. Such a button
  answers "Switched off in the demo". The certificate watch reads nothing in the demo: its pretend
  node has no certificate, and its background check is left out.
- **It cannot lock a visitor out.** Every visitor shares the one demo account, so the second factor
  and ending other sessions are switched off ("every visitor shares one account here"), and failed
  sign-ins never delay the demo account (its password is printed on the sign-in page); the delay
  per address stays. Settings, Account and segmentation still shows the second factor (off), the
  signed-in sessions and the sign-in log, with other visitors' addresses, browsers and typed user
  names hidden; the audit log shows no address in the demo.
- **It makes no outside connection.** Before any library is loaded the app installs a guard: a
  socket to anything but its own database, a DNS lookup of any other name or any other DNS query, a
  UDP socket or a new program is refused. Building the image does download (the base images, the npm packages); the
  running demo does not. The image scan is pretend (the demo starts no Trivy), and the app's scan of
  its own image is not in the demo.
- **It cannot be turned on in a normal installation.** Only the environment variable
  `LIMINAL_DEMO=1` at start turns it on (the demo image has it built in); no setting in the app can.
  It uses only an empty database or one it made itself, and decides that before it changes anything:
  a database with any table it did not make (a real installation, also one whose setup never finished,
  or another program's) is refused and left exactly as it was. A normal start refuses the demo's
  database.
- **It answers only on this computer** (127.0.0.1). To show it to others on your network:
  `LIMINAL_DEMO_BIND=0.0.0.0 docker compose -f docker-compose.demo.yml up --build`. Another port:
  `LIMINAL_DEMO_PORT=8090` (in PowerShell set them with `$env:NAME = "value"` first).

## A public variant

For a server that strangers can reach, there is a narrower, hardened variant with its own compose file:
visitors share one account, so it keeps only what replays the pretend home, limits sign-ins and jobs per
address, has no way out to the network, and starts again from the beginning every two hours. It is
prepared, not deployed anywhere: [docs/public-demo.md](public-demo.md).

## How it is made

The pretend home is the fake providers the tests use (`server/src/providers/fake/`,
`demo-home.ts`). At every start the demo empties its database and adds the home through the same
services the UI uses; then the history is played by the real job engine against the fakes, on a
clock set back up to 20 days, so every job, log line, hold and event in it was written by the app's
own code (`server/src/demo/seed.ts`). A job a visitor starts runs on the real clock, with two
differences so it can be watched: each package takes 1.5 seconds, and every wait (a health check
retried a minute later, a reboot) lasts a tenth of its real length. The Windows machines behave like
the fakes of the Windows helper.

The database lives in memory (`tmpfs`): nothing of the demo stays on the disk, and each start tells
the same story again.

## How long it takes

Measured on the owner's workstation (Windows 11, Docker Desktop), with the base images already
pulled: building the demo image without any cache took **22 seconds**; starting it after that,
until the sign-in page answered, **6 to 7 seconds** (the database included; the story itself is
played in about 1.5 seconds). A laptop is slower; how much was not measured. A computer without the
base images also downloads `node:22-trixie-slim` and `postgres:18-alpine` the first time; on this
workstation the demo image takes 412 MB and the Postgres image 434 MB on disk.

## If it does not start

- **Git Bash on Windows, "additional privileges requested: pass --allow=fs.read=Dockerfile"**: Docker
  Compose 5 refuses the build when Git Bash entered the folder with a path like `/c/...`. Run the same
  command from PowerShell, or `cd "C:/path/to/Liminal-homelab"` first (found while writing this guide).
- **Port 8080 is taken**: `LIMINAL_DEMO_PORT=8090 docker compose -f docker-compose.demo.yml up --build`,
  then <http://localhost:8090/> (in PowerShell: `$env:LIMINAL_DEMO_PORT = "8090"` first, then the command
  without the prefix). Tried from a fresh clone: it answered on 8090 only.
- **"The demo never uses a real database"**: the app was given a database that is not empty and that
  the demo did not make. Nothing in it was changed. The compose file gives the demo its own; do not
  point `DATABASE_URL` elsewhere.
