# Linux guests: setup

Debian, Ubuntu (apt) and RHEL-family (dnf: Rocky, Alma, Fedora) guests, as VMs or
LXC containers. Liminal connects over SSH with a key, as a dedicated user with
passwordless sudo.

## 1. Add the target

**Machines, Add machine**: type *Linux*, a name (the machine's), address, SSH port,
*New key for this target*, user `liminal`. The app generates a key for this machine
alone and shows the public half, with *I installed it: test the connection* below.

## 2. The user, the key and sudo

On the guest, as root (replace the key and the Liminal VM address):

```sh
useradd -m -s /bin/bash liminal
install -d -m 700 -o liminal -g liminal /home/liminal/.ssh
echo 'from="192.168.1.50" ssh-ed25519 AAAA... liminal-web01' > /home/liminal/.ssh/authorized_keys
chown liminal:liminal /home/liminal/.ssh/authorized_keys
chmod 600 /home/liminal/.ssh/authorized_keys
echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal
chmod 440 /etc/sudoers.d/liminal
```

Why full sudo and not a command list: docs/least-privilege.md. Root with the same
key also works.

## 3. Test

**Machines, Test** (on its row or its page). Confirm the host key once (compare with
`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the guest). The test checks
sudo, the package manager, free space and systemd.

## What a patch job does on Linux

1. Preflight: reachable, sudo, free space, no other package operation running,
   the safety net possible; records the running services.
2. Safety net: a snapshot or backup of the guest through Proxmox.
3. `apt-get dist-upgrade` or `dnf upgrade`, non-interactive, started detached on
   the guest (it survives a lost SSH connection and an app restart).
4. Reboot when the system says one is needed, and a check that it really came up.
5. Health: reachable, every service that ran before still runs, no newly failed
   units, plus your own checks (Machines, Checks: a URL that must answer, a port,
   a command).
6. On failure: rollback to the snapshot or backup, a second health check, and
   every version that was part of the failed run is held back (an apt pin or a
   dnf exclude) until you release it. The app does not know which package caused
   the failure, so it holds them all. Newer versions are offered as usual.

## LXC containers

The same as a VM. Snapshots of an LXC container need snapshot-capable storage
for its root disk and every mount point; bind mounts are not part of a snapshot.
