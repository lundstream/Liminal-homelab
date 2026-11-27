# Docker hosts: setup

Liminal reaches the Docker Engine API through SSH; Docker's API port is never
opened and Portainer is not needed. Add the Docker host as a *Docker host*
target, and the VM it runs in as a *Linux* target as well if you want its
packages patched too (they are separate: one updates containers, the other the
operating system).

## 1. The user and the key

The SSH user must be able to use the Docker socket, which means membership in the
`docker` group. That is the same as root on that host; see
docs/least-privilege.md. On the Docker VM, as root:

```sh
useradd -m -s /bin/bash -G docker liminal   # or: usermod -aG docker liminal
install -d -m 700 -o liminal -g liminal /home/liminal/.ssh
echo 'from="192.168.1.50" ssh-ed25519 AAAA... liminal-docker01' > /home/liminal/.ssh/authorized_keys
chown liminal:liminal /home/liminal/.ssh/authorized_keys
chmod 600 /home/liminal/.ssh/authorized_keys
```

`AllowStreamLocalForwarding` must not be turned off in `sshd_config` (it is on by
default); if it is, Liminal falls back to `docker system dial-stdio`.

## 2. Add and test

**Machines, Add machine**: type *Docker host*, address, the key. Options:

- *Docker socket*: only if it is not `/var/run/docker.sock`.
- *Snapshot the Docker host VM before each batch*: a Proxmox snapshot of the VM
  before the first container update of a batch, kept 24 hours, as a manual
  fallback for data inside volumes (see below).
- *New containers on this host join*: a ring for containers found from now on.
  Off by default: a new container is listed but never updated until you give it
  a ring.

**Test**, confirm the host key. Discovery lists the containers within a minute.

## How a container is updated

One container at a time per host, in its ring's maintenance window:

1. Preflight: a newer image digest exists, compose files are readable, free space.
2. The container's full configuration and current image are recorded.
3. Pull, then recreate with the same configuration on the new image. A container
   from a compose project is updated through its project
   (`docker compose pull` and `up -d` for that one service).
4. Health: running, not restarting, its Docker healthcheck, your checks.
5. On failure: the previous container (kept until the new one is healthy) comes
   back, or is recreated from the recorded configuration on the recorded image;
   the new digest is held back.

Rollback restores the image and the configuration, **not data inside volumes**.
If an update migrates a database inside a volume, rolling back the image does not
undo the migration. That is what the optional host snapshot is for.

## Registries

Liminal asks registries for the current digest of each image at most every 6
hours (Settings, Patching and schedules), because Docker Hub limits anonymous
requests. Images built locally have no registry digest; exclude them with a
reason.

## The app's own containers

Liminal never updates its own containers this way (they are labelled
`homelab.liminal.self=true`). Use `deploy/update.sh`.
