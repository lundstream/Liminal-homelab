# Trust model

This page describes what Liminal Homelab trusts, what it holds, and what an
attacker would gain by compromising it or one part of your network. It also
describes how to place it in a segmented network.

## Principles

1. **Agentless and outbound only.** The core connects out to targets (SSH, the
   Proxmox API, the Docker API over SSH). Managed machines never initiate a
   connection to the core. The only inbound connections the core accepts are the
   admin web UI and, in a later version, enrolled relays over mutual TLS. No
   feature may require a target to reach the core.
2. **Nothing is trusted silently.** Every SSH host key and every Proxmox TLS
   certificate is shown to the owner on first contact and pinned once confirmed.
   A changed identity stops all connections to that host until it is confirmed
   again.
3. **Credentials never cross zones.** See below. There is no setting to turn this
   off.
4. **One key per target by default.** When the core generates an SSH key while you
   add a target, the key belongs to that target alone. A stolen key opens one
   machine, not all of them. Shared keys are possible, but only on purpose.

## Zones

A zone is a group of targets and the credentials used for them, for example a
tier: T0 (hypervisor, backup, domain controller), T1 (servers), T2 (lab).

- Every target and every credential belongs to exactly one zone.
- A new installation has one zone, `Default`. While it is the only zone, the UI
  shows nothing about zones. Creating a second zone (Settings > Segmentation)
  shows zone selection on targets, credentials, rings and job history.
- A zone has a name, a description and an optional tier label.

### The no-crossing rule

A credential is only ever used against targets in its own zone.

- It is enforced in one place in the core (`credentialForUse` in
  `server/src/services/credentials.ts`), the only function that returns secret
  material, on every use. A blocked use is written to the audit log
  (`zone.violation_blocked`).
- Binding a credential from another zone to a target is refused when the target
  is saved.
- Moving a target to another zone is an explicit, audited action. Its credential
  bindings break and it must pass a new connection test before anything runs
  against it.
- Moving a credential to another zone is an explicit, audited action. Every target
  in the old zone that used it loses the binding.

## Executors

An executor is the component that actually opens connections to the targets of
a zone and runs job steps. Each zone names its executor.

- Today there is one implementation: the core itself.
- Core logic (inventory, state collection, jobs, modules) calls the executor
  interface and does not know which implementation is behind it. Providers and
  transports are only reachable through the executor; an automated test checks
  that no other code imports them, and a second, fake executor in the tests proves
  that every target operation goes through the zone's executor.
- What core passes to an executor is a reference: the target and the ids of its
  credentials. Never secret material.
- The credential store records which executor holds each secret. Today that is
  always the core. The schema and the interface already allow a credential whose
  private half exists only on a remote executor; the core then holds only the
  public key and metadata.
- A job that selects targets in several zones is split per zone, and each part
  runs on that zone's executor. The audit log and job history record the zone and
  the executor of every step.

A later version adds relays: the same software in a small role, placed inside a
zone as that zone's executor, connecting outbound to the core over mutual TLS,
holding only its own zone's credentials and generating its own SSH keys so the
core only ever sees the public half.

## What the core holds

| Data | Where | Protection |
| --- | --- | --- |
| SSH private keys, Proxmox API token secrets, SMTP password, AI API keys | Postgres | AES-256-GCM, key in `/etc/liminal/secret.key` on the VM, outside the database; each ciphertext bound to its row |
| Public keys, pinned host keys and certificate fingerprints | Postgres | public data |
| Inventory, state, findings, job history, audit log | Postgres | database backups |
| Admin password | Postgres | scrypt hash |
| Proxmox host configuration backups (item 10) | data volume | the VM's disk |

## What a compromise would expose

**The core (the VM, its root, or the app process).** An attacker gets every secret
the core holds for every zone the core serves: SSH keys with root or sudo on the
targets, Proxmox API tokens with snapshot, backup and power rights. In practice
that is control of every managed machine in those zones. This is why the core
runs on its own small VM, accepts no inbound connections from target networks,
and why per-target keys and the least-privilege Proxmox role matter: they limit
what each secret can do, not whether the core holds it. A future relay changes
this: the core would hold no secrets for a zone served by a relay.

**The database alone (a stolen backup).** Without `/etc/liminal/secret.key` the
secrets cannot be decrypted. The attacker learns the inventory, addresses, user
names and findings. Keep database backups and the key file apart.

**One target.** The attacker gains nothing from the core: targets never connect
to it and hold no core credentials. With per-target keys, the authorized key on
that machine opens nothing else. They can lie in what the core reads (package
lists, logs); the core treats that as data and never executes it.

**One zone (a machine or network segment in it).** As for one target, for each
machine taken. Credentials of other zones are never sent into that zone, because
the core only uses a zone's own credentials against it.

**The admin web session.** Full control of the core's actions, but not the raw
secrets: the UI never returns private keys or token secrets after saving them.

## Recommended network layout

```
          admin PC                 management network (VLAN 10)
             |                     +---------------------------+
             | HTTPS 443           |  Liminal VM (core)         |
             +-------------------->|  one interface, VLAN 10    |
                                   +-------------+-------------+
                                                 | outbound only
                         firewall (allow core -> targets, deny the reverse)
                 +--------------+----------------+---------------+
                 |              |                |               |
           Proxmox API     SSH 22 to         SSH 22 to       SSH 22 to
           8006, SSH 22    T1 servers        T2 lab          Docker hosts
           (T0)            (VLAN 20)         (VLAN 30)       (VLAN 20)
```

- Put the core in its own management network. Allow outbound from the core to the
  targets on the ports above (22, 8006, and 443 to the internet for image and
  package metadata if you scan images). Allow the admin UI (443) only from the
  admin's network.
- Allow nothing inbound from target networks to the core.
- Restrict each authorized key with `from="<core IP>"` (docs/least-privilege.md).

**Warning: do not give one machine a network interface in every VLAN.** A core
with an interface in each target network bridges your segments: whoever takes it
reaches every network directly, and the firewall between your VLANs no longer
sees the traffic. Route through the firewall instead.

**A future relay** must be a separate small VM or an unprivileged container with a
single interface in its own VLAN, reaching the core through the firewall over
mutual TLS. It must never be a second interface on the core.
