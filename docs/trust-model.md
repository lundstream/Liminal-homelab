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
- None of this happens under an active job (item 63 and the review of item 67):
  a machine's address, port, credential, SSH key, zone or guest link, and a
  credential's key, token, user name or zone, stay as they are while a job for a
  machine that uses them is queued, waiting for approval or running, because its
  safety net and rollback depend on them.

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
| Inventory, state, findings, job history, audit log, sign-in log | Postgres | database backups |
| Admin password | Postgres | scrypt hash |
| Second factor secret | Postgres | AES-256-GCM like the keys above (`user:<id>:totp`) |
| Recovery codes | Postgres | only an HMAC-SHA256 of each, keyed from `secret.key` |
| Sessions | Postgres | only a SHA-256 of each cookie |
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
With the second factor on, a stolen session cookie can still start jobs on the
machines the app already knows (with the scripts and packages already there), but
it cannot add or change a connection, point a secret somewhere else, add code that
runs on the machines, update the app or turn the second factor off without a
current code (see Signing in, below). With it off, a stolen session cannot turn it
on for its own phone either: setting it up asks for the password.

## Signing in

The web UI is the way to every key the app holds, so signing in is guarded in
layers. All of it uses Node's own cryptography; no library was added.

- **The session.** A random 256-bit token in a cookie that scripts cannot read
  (HttpOnly), sent only to the app itself (SameSite=Strict) and only over HTTPS
  in production (Secure). The database keeps only its SHA-256. A session ends after
  24 hours without use and after 7 days in any case. Every change also needs the
  `X-Liminal: 1` header, which a form on another site cannot send. Settings,
  Account and segmentation lists the signed-in sessions (when, from which address,
  which browser, which one is this one): end one, or every other one. Changing the
  password, or turning the second factor on, ends every other session; turning it
  on does so in the same transaction, and a sign-in makes its session only after
  reading the account again, locked, in the transaction that makes it: a sign-in
  that began before the password changed or the second factor went on is refused
  and starts again (item 65).
- **The second factor.** Optional, and recommended. Time-based one-time codes
  (RFC 6238: HMAC-SHA1, six digits, 30-second steps), so any authenticator app
  works. It is set up from Settings, Account and segmentation, after the password
  (item 58), with a QR code; the key is shown once (also as text and as the `otpauth://` address) and switched on
  only after a current code was typed. The key is sealed like every other secret.
  A code is accepted for the step before and after the current one (a phone's clock
  a little off) and never twice: the last step used is stored, and a code of that
  step or an earlier one is refused. Ten recovery codes are shown once; each signs
  in once; only an HMAC of each, keyed from `secret.key`, is stored.
  The code is asked only after the right password: a wrong password gets exactly the
  same answer whether the second factor is on or not, so an attacker learns nothing
  about it before the password is right. A correct password waits five minutes for
  its code, from the same address, for at most five wrong codes. Every password and
  every code counts as a try before it is checked, so requests sent at the same
  moment cannot all slip past the limits (found in item 58's review: 61 codes sent at
  once were all tested). Setting the second factor up asks for the password, as a
  password change does: whoever sets it up decides who can sign in from then on.
- **Asked again (step-up).** With the second factor on, these ask for a code again:
  adding or changing a target or a credential (an address, a
  key, a token, a trusted host key, a zone or the guest a machine's snapshots act
  on), every setting that stores a secret (mail, notification channels, the
  language model, the backup server, module addresses, secret parameters of
  schedules), new code that runs on the machines (a new script or script version, a
  new software package or package version: item 58; a health check, which runs a
  command on the machine after every job or calls an address: item 65), updating the app itself and
  the address it updates from, new recovery codes, and turning the second factor
  off. Running what is already there (Patch now, a script's Run now, a schedule) is
  daily work and asks for nothing more than the session. A
  code entered for this counts five minutes, on that session only. The list is one
  table (`server/src/auth/step-up.ts`). A request that seals a new secret while it
  is not on that table is refused by the secret store itself, and a test fails
  when a place that seals a secret is added without being accounted for. Removing
  a secret or a connection is not on the list: it cannot send a secret anywhere.
- **Slowing down guessing.** Five failed sign-ins from one address stop that
  address for 15 minutes. A browser that has signed in successfully gets a signed,
  long-lived device cookie (OWASP's "device cookies"); it is not a session and opens
  nothing. Failures from browsers without one are counted per user name: five
  free, then a delay that doubles from 30 seconds and stops at five minutes after
  each failure. A browser with a device cookie for that user name is not delayed by
  them at all; it has a budget of its own (10 failures in 15 minutes, then it counts
  as one without a cookie for 15 minutes). Since item 58 an address the user name
  signed in from before (the sign-in log, 90 days) is not delayed by the name's count
  either (its own limit of five per address stays), so a new browser at home gets in. What this does not cover, found in item
  58's review: someone who fails again each time a delay ends keeps the name delayed
  for as long as they keep at it, so a new browser on an address you never signed in
  from can be held off; sign in from a browser or an address you used before, or
  restart the app on its console (the counts are in memory). A delay is
  answered (429 with Retry-After) before the password is checked. The counts are
  in memory: a restart clears them.
- **The sign-in log.** Every attempt: when, the user name as typed (at most 64
  characters), the address, the browser (shortened), and how it ended (signed in,
  with a recovery code, password right and no code given, wrong password, wrong
  code, unknown user name, delayed; a delayed one at most once a minute per
  address and name). Kept 90 days, shown newest first in Settings, Account and
  segmentation. "Password right, no code given" at a time the owner did not sign in
  means the password is known to someone.
- **Recovery from the console only.** When the phone and the recovery codes are
  both lost, nothing on the web turns the second factor off. On the app's VM:
  `docker compose exec app node server/dist/cli.js disable-2fa <user>` turns it
  off, ends every session of that user and writes the audit log; the password
  stays (`reset-password <user>` is the same for a forgotten password). Whoever has
  a shell on the VM holds `secret.key` anyway, so this gives nobody more than they
  already have.
- **In the demo** every visitor shares one account: the second factor and ending
  other sessions are switched off, there is no delay per user name (the password
  is public), and other visitors' addresses, browsers and typed user names are
  hidden in the sessions, the sign-in log and the audit log. The administration
  command line in the demo image refuses every command before it opens a database
  (item 65).
- **Secrets in what the app writes.** The setup token is never written to the log:
  the start says where to print it on the machine. An address that can carry a user
  name and password or a signature (an HTTP health check) is shown, audited, named
  in job logs and exported without its user part and with its query values replaced;
  only the stored check keeps it whole (item 65).

What it does not cover: there is one admin account and no roles; a code phished
in real time (someone who relays the password and the code at once) is not
stopped, as with every one-time code; passkeys (WebAuthn) are not built.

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
